import { ChildProcessByStdio, spawn } from 'child_process'
import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { createInterface } from 'readline'
import { join } from 'path'
import type { Readable, Writable } from 'stream'
import { config } from '../config'
import { pythonScriptsDir } from '../paths'
import { resolvePythonBin } from './pythonRuntime'
import { voiceModelsEnv } from './jarisLocalDir'
import type { AudioInputDevice } from '../../shared/ipc'
import { t } from '../../shared/i18n'

type VoiceServerProcess = ChildProcessByStdio<Writable, Readable, Readable>

type VoiceServerEvent =
  | { event: 'ready' }
  | { event: 'wake' }
  | { event: 'transcript'; text: string }
  | { event: 'log'; message: string }
  | { event: 'error'; message: string }
  | { event: 'fatal'; message: string }
  | { event: 'mic_status'; available: boolean; message?: string }
  | { event: 'mic_test_started' }
  | { event: 'mic_test_level'; level: number }
  | { event: 'capture_level'; level: number }
  | { event: 'mic_test_done'; detected: boolean; silentStream?: boolean }
  | { event: 'wake_test_heard'; text: string; matched: boolean; tooShort: boolean; peak: number }
  | { event: 'file_transcript'; id: string; text?: string; error?: string }

const voiceServerScript = (): string => join(pythonScriptsDir(), 'voice_server.py')

/**
 * Où en est l'écoute vocale (étape 188) : un test micro envoyé à un sidecar qui charge encore ou qui s'est
 * arrêté n'obtient jamais de réponse — l'écran restait alors muet, comme si le micro n'entendait rien.
 */
export type VoiceListeningStatus =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'ready' }
  /**
   * Étape 346 : programme d'écoute lancé, mais aucun micro ne s'ouvre (débranché, coupé dans Windows). Il reste en vie
   * pour les messages vocaux du téléphone et réessaie tout seul : le micro revenu, l'état repasse à 'ready'.
   */
  | { state: 'noMic'; message: string }
  | { state: 'failed'; message: string }

/**
 * Pourquoi un test (micro ou mot « Jaris ») ne peut pas tourner maintenant, en une phrase pour Léo ; `null`
 * quand l'écoute est prête. Le vrai message d'erreur est relayé tel quel, jamais remplacé par un générique.
 */
export function listeningUnavailableReason(status: VoiceListeningStatus): string | null {
  switch (status.state) {
    case 'ready':
      return null
    case 'loading':
      return t('voice.starting')
    case 'noMic':
      return status.message ? `${t('voice.noMic')} (${status.message})` : t('voice.noMic')
    case 'failed':
      return t('voice.startFailed', { message: status.message ?? '' })
    case 'off':
      return t('voice.notRunning')
  }
}

/**
 * Sidecar Python persistant : écoute continue du micro, détection du mot
 * d'activation "Jaris" (ou déclenchement manuel, voir triggerWake) et transcription
 * (Parakeet v3, en RAM — étape 158) dans un seul process. Émet 'wake', 'transcript' (text: string),
 * 'log', 'error', 'micTestLevel' (level: number), 'micTestDone' (detected: boolean) et 'status'
 * (VoiceListeningStatus, à chaque changement d'état — étape 325).
 */
/**
 * Étape 293 (24 langues) : le programme d'écoute (python/voice_server.py) écrit ses messages en français. Ceux qui
 * arrivent à l'écran (liste « la voix ne fonctionne pas », progression) sont traduits ICI, à leur arrivée, d'après leur
 * forme connue — le sidecar reste inchangé, et un message inconnu (détail technique d'une exception) passe tel quel.
 */
const SIDECAR_MESSAGES: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^dépendance Python manquante ou inutilisable \((.*)\)\./su, (m) => t('voice.py.missingDep', { detail: m[1] })],
  [/^Chargement de la transcription\b/u, () => t('voice.py.loadingStt')],
  [/^échec de chargement de la transcription \(Parakeet v3\) : (.*)$/su, (m) => t('voice.py.sttFailed', { detail: m[1] })],
  [/^Ouverture du microphone/u, () => t('voice.py.openingMic')],
  [/^impossible d'ouvrir le micro : (.*)$/su, (m) => t('voice.py.micFailed', { detail: m[1] })],
  [/^Ce micro n'accepte pas 16 kHz directement, ré-échantillonnage depuis (\d+) Hz/u, (m) => t('voice.py.resampling', { rate: m[1] })],
  [/^Test du mot Jaris : transcription impossible \((.*)\)$/su, (m) => t('voice.py.wakeTestFailed', { detail: m[1] })],
  [/^Écoute du mot Jaris impossible : (.*)$/su, (m) => t('voice.py.wakeFailed', { detail: m[1] })],
  [/^aucun micro ne renvoie de son$/u, () => t('voice.noMic')]
]

export function translateSidecarMessage(message: string): string {
  for (const [pattern, translate] of SIDECAR_MESSAGES) {
    const match = message.match(pattern)
    if (match) return translate(match)
  }
  return message
}

export class VoiceClient extends EventEmitter {
  private proc: VoiceServerProcess | null = null
  private ready: Promise<void> | null = null
  private status: VoiceListeningStatus = { state: 'off' }

  getStatus(): VoiceListeningStatus {
    return this.status
  }

  /**
   * Étape 325 : chaque changement d'état est annoncé ('status') — « Parler à Jaris » montre pourquoi l'écoute ne peut
   * pas démarrer, et cette raison doit s'effacer d'elle-même dès que l'écoute redevient possible (fin du chargement).
   */
  private setStatus(status: VoiceListeningStatus): void {
    this.status = status
    this.emit('status', status)
  }

  /**
   * @param inputDeviceIndex Index PortAudio choisi dans Options → Voix (voir Profile.audioInputDeviceIndex),
   * prioritaire sur MIC_INPUT_DEVICE (.env) s'il est fourni. `undefined`/`null` = retombe sur .env.
   * @param wakewordEnabled Options → Activation (étape 81, Profile.activationWakeWordEnabled) : `false`
   * passe `--wakeword-disabled` à voice_server.py, qui ne transcrit alors plus chaque phrase entendue en
   * attendant le mot "Jaris" (étape 179) — rien à calculer pour un utilisateur qui préfère la touche "+"/l'orbe.
   */
  start(inputDeviceIndex?: number | null, wakewordEnabled = true, inputDeviceName?: string | null): Promise<void> {
    if (this.ready) return this.ready

    this.setStatus({ state: 'loading' })
    this.ready = new Promise((resolveReady, rejectReady) => {
      // Transcription : Parakeet v3, version épinglée dans voice_server.py (étape 158) — plus de réglage à passer.
      const args = ['-u', voiceServerScript()]
      if (inputDeviceIndex !== undefined && inputDeviceIndex !== null) {
        args.push('--input-device', String(inputDeviceIndex))
      } else if (config.voice.inputDevice !== '') {
        args.push('--input-device', config.voice.inputDevice)
      }
      // Étape 346 : le NOM du micro choisi — son numéro change dès qu'on branche un casque ou un autre micro.
      if (inputDeviceName) {
        args.push('--input-device-name', inputDeviceName)
      }
      if (!wakewordEnabled) {
        args.push('--wakeword-disabled')
      }

      const proc = spawn(resolvePythonBin(), args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: voiceModelsEnv() })
      this.proc = proc
      // Un sidecar (re)démarré repart en écoute : l'état voulu est réappliqué tout de suite (lu par voice_server.py
      // dès qu'il a fini de charger, les lignes attendent dans le tube d'ici là).
      if (this.wakePaused) proc.stdin.write('pause-wake\n')

      let settled = false
      const rl = createInterface({ input: proc.stdout })
      rl.on('line', (line) => {
        let payload: VoiceServerEvent
        try {
          payload = JSON.parse(line)
        } catch {
          return
        }

        switch (payload.event) {
          case 'ready':
            settled = true
            if (this.proc === proc) this.setStatus({ state: 'ready' })
            resolveReady()
            break
          case 'fatal': {
            settled = true
            const message = translateSidecarMessage(payload.message)
            if (this.proc === proc) this.setStatus({ state: 'failed', message })
            rejectReady(new Error(message))
            break
          }
          case 'mic_status':
            // Étape 346 : micro perdu (débranché) ou retrouvé — l'écoute dit pourquoi elle n'entend rien, puis repart seule.
            if (this.proc !== proc || this.status.state === 'failed' || this.status.state === 'off') break
            this.setStatus(payload.available ? { state: 'ready' } : { state: 'noMic', message: translateSidecarMessage(payload.message ?? '') })
            break
          case 'wake':
            this.emit('wake')
            break
          case 'transcript':
            this.emit('transcript', payload.text)
            break
          case 'log':
            this.emit('log', translateSidecarMessage(payload.message))
            break
          case 'error':
            this.emit('error', new Error(translateSidecarMessage(payload.message)))
            break
          case 'mic_test_started':
            this.emit('micTestStarted')
            break
          case 'mic_test_level':
            this.emit('micTestLevel', payload.level)
            break
          case 'capture_level':
            this.emit('captureLevel', payload.level)
            break
          case 'mic_test_done':
            this.emit('micTestDone', { detected: payload.detected, silentStream: payload.silentStream === true })
            break
          case 'wake_test_heard':
            this.emit('wakeTestHeard', { text: payload.text, matched: payload.matched, tooShort: payload.tooShort, peak: payload.peak })
            break
          case 'file_transcript': {
            const pending = this.fileTranscripts.get(payload.id)
            if (pending) {
              this.fileTranscripts.delete(payload.id)
              if (payload.error) pending.reject(new Error(payload.error))
              else pending.resolve(payload.text ?? '')
            }
            break
          }
        }
      })

      proc.stderr.on('data', (chunk: Buffer) => {
        console.error('[voice_server]', chunk.toString())
      })

      proc.on('exit', (code) => {
        const reason = settled ? t('voice.stopped', { code: String(code) }) : t('voice.stoppedEarly', { code: String(code) })
        // Relecture croisée : un message vocal du téléphone en cours de transcription attendait 2 minutes une réponse qui
        // ne viendrait plus jamais. Il échoue tout de suite, avec la vraie raison.
        this.rejectFileTranscripts(proc, reason)
        // Un arrêt voulu (stop) a déjà détaché ce process : son statut n'a plus à changer.
        if (this.proc === proc && this.status.state !== 'failed') this.setStatus({ state: 'failed', message: reason })
        // Seulement s'il est encore le programme en cours : un nouveau, lancé juste après un arrêt, reste en place.
        if (this.proc === proc) {
          this.proc = null
          this.ready = null
        }
        if (!settled) rejectReady(new Error(t('voice.stoppedEarly', { code: String(code) })))
      })

      proc.on('error', (err) => {
        this.rejectFileTranscripts(proc, err.message)
        if (this.proc === proc) this.setStatus({ state: 'failed', message: err.message })
        if (!settled) rejectReady(err)
      })
    })

    return this.ready
  }

  stop(): void {
    const proc = this.proc
    proc?.kill()
    this.proc = null
    this.ready = null
    if (proc) this.rejectFileTranscripts(proc, t('voice.listeningStopped'))
    this.setStatus({ state: 'off' })
  }

  private wakePaused = false
  private fileTranscripts = new Map<string, { resolve: (text: string) => void; reject: (err: Error) => void; proc: VoiceServerProcess }>()

  /** Les transcriptions demandées à `proc` ne recevront jamais de réponse : elles échouent maintenant, avec la raison. */
  private rejectFileTranscripts(proc: VoiceServerProcess, reason: string): void {
    for (const [id, pending] of this.fileTranscripts) {
      if (pending.proc !== proc) continue
      this.fileTranscripts.delete(id)
      pending.reject(new Error(t('voice.transcriptionInterrupted', { reason })))
    }
  }

  /**
   * Transcrit un fichier WAV 16 kHz mono (message vocal du téléphone, étape 214) avec le modèle déjà chargé
   * pour le micro : aucune seconde copie du modèle en mémoire. Le chemin est écrit par Jaris lui-même.
   */
  transcribeFile(path: string, timeoutMs = 120_000): Promise<string> {
    // Sans micro (étape 346), le programme d'écoute tourne quand même : les messages du téléphone restent transcrits.
    const reason = this.status.state === 'noMic' ? null : listeningUnavailableReason(this.status)
    const proc = this.proc
    if (reason || !proc) return Promise.reject(new Error(reason ?? t('voice.notRunningPc')))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fileTranscripts.delete(id)
        reject(new Error(t('voice.transcriptionTimeout')))
      }, timeoutMs)
      this.fileTranscripts.set(id, {
        resolve: (text) => {
          clearTimeout(timer)
          resolve(text)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
        proc
      })
      proc.stdin.write(`transcribe-file ${JSON.stringify({ id, path })}\n`)
    })
  }

  /**
   * Étape 183 (Léo : « le détecteur de voix doit être actif que quand on est en vocal, et pas chat ni code ni
   * option ») : en pause, le sidecar ne transcrit plus rien en attendant « Jaris » — le micro reste ouvert (tests
   * d'Options, touche « + »), mais plus aucune phrase entendue n'est analysée.
   */
  setWakePaused(paused: boolean): void {
    if (paused === this.wakePaused) return
    this.wakePaused = paused
    this.proc?.stdin.write(paused ? 'pause-wake\n' : 'resume-wake\n')
  }

  /**
   * Force un déclenchement manuel (touche "+"), comme si le mot d'activation "Jaris" avait été détecté. Étape 542 :
   * `patient` (« Montrer à Jaris ») — l'écoute attend que la voix commence (PATIENT_START_MS, voice_server.py) au lieu
   * de conclure après 0,9 s de silence.
   */
  triggerWake(patient = false): void {
    this.proc?.stdin.write(patient ? 'trigger-patient\n' : 'trigger\n')
  }

  /** Démarre le test micro sur le micro actuellement ouvert par le sidecar : reste actif jusqu'à stopTestMic() (voir mic_test_* dans voice_server.py). */
  testMic(): void {
    this.proc?.stdin.write('test-mic\n')
  }

  /** Arrête un test micro démarré par testMic(). */
  stopTestMic(): void {
    this.proc?.stdin.write('stop-mic-test\n')
  }

  /** Étape 180 : chaque phrase entendue est renvoyée telle que comprise ('wakeTestHeard'), sans réveiller Jaris. */
  testWakeWord(): void {
    this.proc?.stdin.write('test-wake\n')
  }

  stopTestWakeWord(): void {
    this.proc?.stdin.write('stop-test-wake\n')
  }
}

/**
 * Liste les micros détectés par PortAudio, via un process Python séparé et jetable (--list-devices) :
 * n'ouvre aucun micro et ne charge aucun modèle, donc n'entre jamais en conflit avec le sidecar déjà en
 * écoute (VoiceClient ci-dessus). Utilisé pour peupler le sélecteur de micro dans Options → Voix.
 */
export function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn(resolvePythonBin(), ['-u', voiceServerScript(), '--list-devices'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: voiceModelsEnv()
    })

    let stdout = ''
    // setEncoding plutôt que `chunk.toString()` : un caractère accentué (2 octets en UTF-8) peut tomber À
    // CHEVAL sur deux morceaux du flux, et décoder chaque morceau séparément casse alors ce caractère en deux
    // "�" — exactement le symptôme corrigé côté Python juste à côté, mais pour une raison différente. Node
    // garde ici l'octet incomplet pour le morceau suivant (StringDecoder interne). Les noms de micros
    // Windows sont justement pleins d'accents ("Microphone (Réseau)"), et c'est cette liste qu'on lit.
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      console.error('[voice_server --list-devices]', chunk.toString())
    })

    proc.on('error', reject)
    proc.on('close', () => {
      try {
        const payload = JSON.parse(stdout.trim()) as { devices?: AudioInputDevice[]; error?: string }
        if (payload.error) {
          reject(new Error(payload.error))
        } else {
          resolve(payload.devices ?? [])
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  })
}
