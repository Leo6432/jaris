import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import type { JarisEmotion, MicTestDonePayload, SoundCue, VoiceReplyPayload, WakeTestHeardPayload } from '../../shared/ipc'
import { VoiceClient, listeningUnavailableReason } from './voiceClient'
import { synthesizeSpeech } from './tts'
import { appendConversationEntry, getActiveConversationId } from './conversationStore'
import { LOOKUP_TOOLS, converse, stripMarkdownForVoice } from './assistant'
import { VOICE_CONTEXT_MAX_AGE_MS, clearSessionHistory, getSessionHistory, pushSessionExchange } from './conversationSession'
import { cancelMemoryExtraction, extractMemoryFromExchange } from './memoryExtractor'
import { getProfile } from './profileStore'
import { getModelGpuStatus } from './hardwareScan'
import { checkGpuTempSafety } from './resourceMonitor'
import { buildLexicon, correctTranscript } from './transcriptCorrector'
import { installedAppNames } from './appLauncher'
import { listMemoryTitles } from './memoryStore'
import { appendJournal, formatElapsed } from './requestJournal'
import { activityFromLog, formatActivity, thinkingActivity } from '../../shared/voiceActivity'
import { t } from '../../shared/i18n'
import { IMAGE_VOICE_SYSTEM_PROMPT, describeImage } from './vision'
import { config } from '../config'

/** Retour à idle après une erreur (pas d'audio en cours, donc pas besoin d'attendre une fin de lecture). */
const ERROR_IDLE_DELAY_MS = 2500
/** Petit délai pour laisser l'expression "happy" s'afficher un instant une fois la phrase terminée. */
const IDLE_SETTLE_DELAY_MS = 400
/**
 * Filet de sécurité si le renderer ne prévient jamais que la lecture audio est finie (fenêtre fermée,
 * lecture bloquée...) : évite de rester bloqué indéfiniment sur "happy". Étape 413 : ce filet était fixé à 20 s,
 * si bien qu'une longue réponse repassait en « repos » (et rouvrait l'écoute du nom) en pleine phrase. Il vaut
 * maintenant la DURÉE RÉELLE du son, plus cette marge (démarrage de la lecture), jamais moins de 20 s.
 */
const AUDIO_FALLBACK_MIN_MS = 20000
const AUDIO_FALLBACK_MARGIN_MS = 5000
/** Son illisible : durée estimée d'après le texte, au débit le plus lent d'une voix (~10 caractères par seconde). */
const SPOKEN_CHARS_PER_SECOND = 10

/** Durée d'un WAV en millisecondes, lue dans ses en-têtes (`fmt ` puis `data`) ; `null` si ce n'est pas un WAV lisible. */
export function wavDurationMs(audio: Uint8Array): number | null {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  const tag = (at: number): string => String.fromCharCode(audio[at], audio[at + 1], audio[at + 2], audio[at + 3])
  if (audio.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  let byteRate = 0
  for (let at = 12; at + 8 <= audio.byteLength; ) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    if (id === 'fmt ' && at + 20 <= audio.byteLength) byteRate = view.getUint32(at + 16, true)
    if (id === 'data') {
      if (!byteRate) return null
      // Une taille de données absente ou fausse (écrite en flux) : ce qui suit réellement dans le fichier.
      const bytes = Math.min(size, audio.byteLength - at - 8)
      return (bytes / byteRate) * 1000
    }
    at += 8 + size + (size % 2)
  }
  return null
}

/** Combien attendre la fin de lecture avant de repasser au repos de toute façon. */
export function speechFallbackIdleMs(audio: Uint8Array, text: string): number {
  const spoken = wavDurationMs(audio) ?? (text.length / SPOKEN_CHARS_PER_SECOND) * 1000
  return Math.max(AUDIO_FALLBACK_MIN_MS, Math.ceil(spoken) + AUDIO_FALLBACK_MARGIN_MS)
}

/** Laisse le temps à Jaris de dire l'avertissement d'arrêt (this.speak) avant de vraiment fermer l'appli. */
const SHUTDOWN_DELAY_MS = 4000

/** Distance d'édition entre deux mots, pour repérer les mots proches phonétiquement de "arobase". */
function levenshteinDistance(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = 0; i <= a.length; i++) dp[i][0] = i
  for (let j = 0; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1])
    }
  }
  return dp[a.length][b.length]
}

const AROBASE_VARIANTS = ['arobase', 'arrobase']

const EMAIL_PROVIDERS = [
  'gmail',
  'outlook',
  'hotmail',
  'yahoo',
  'icloud',
  'live',
  'laposte',
  'orange',
  'free',
  'wanadoo',
  'sfr',
  'protonmail',
  'gmx',
  'aol'
]
const EMAIL_DOMAIN_PATTERN = new RegExp(
  `\\b([\\w-]+(?:\\.[\\w-]+)*)\\.(${EMAIL_PROVIDERS.join('|')})\\.(com|fr|net|org|be|ch|ca|co)\\b`,
  'gi'
)

/**
 * Certains modèles de transcription reconnaissent la ponctuation dictée ("point" -> ".") mais
 * confondent parfois "arobase" avec "point" et transforment tout en points ("jean.dupont.gmail.com"
 * au lieu de "jean.dupont@gmail.com") : impossible à corriger mot par mot puisque le "@" a déjà disparu
 * de la transcription. On détecte plutôt le motif "texte.fournisseur-mail.extension" et on remet le @
 * au bon endroit, juste avant le nom du fournisseur.
 */
function fixSpokenEmailAt(text: string): string {
  return text.replace(EMAIL_DOMAIN_PATTERN, (match, localPart: string, provider: string, tld: string) =>
    match.includes('@') ? match : `${localPart}@${provider}.${tld}`
  )
}

/** Graphies de « arobase » vues dans les transcriptions (étape 346 : une liste fermée, plus une distance large). */
const AROBASE_SPELLINGS = new Set(['arobase', 'arrobase', 'arobas', 'arrobas', 'robase', 'arobaz', 'arrobaz', 'arobaze', 'arobace', 'rubaze'])

function looksLikeArobase(word: string): boolean {
  const cleaned = word.toLowerCase()
  if (AROBASE_SPELLINGS.has(cleaned)) return true
  return cleaned.length >= 6 && cleaned.length <= 9 && AROBASE_VARIANTS.some((variant) => levenshteinDistance(cleaned, variant) <= 1)
}

/** Le mot qui suit « arobase » continue-t-il une adresse ? Un fournisseur, un domaine (« exemple.fr »), ou « point » après. */
function continuesAddress(next: string | undefined, afterNext: string | undefined): boolean {
  if (!next) return false
  const bare = next.toLowerCase().replace(/[,;:!?]+$/, '')
  return EMAIL_PROVIDERS.includes(bare.split('.')[0]) || /^[\w-]+\.[a-z]{2,}/.test(bare) || /^(?:point|\.)$/i.test(afterNext ?? '')
}

/**
 * La transcription du mot "arobase" varie parfois d'une fois sur l'autre (rubaze, arobaz...) plutôt que de donner le
 * symbole. Étape 346 : seulement DANS une adresse — avant, tout mot de 5 à 9 lettres « assez proche » devenait « @ » :
 * « la cuisine arabe », « un arbre », « c'est probable », « une grosse » perdaient un mot à la voix.
 */
export function normalizeSpokenSymbols(text: string): string {
  const parts = fixSpokenEmailAt(text).split(/(\s+)/)
  const words = parts.map((part, index) => ({ part, index })).filter(({ part }) => part && !/^\s+$/.test(part))
  for (let i = 0; i < words.length; i++) {
    if (looksLikeArobase(words[i].part) && continuesAddress(words[i + 1]?.part, words[i + 2]?.part)) parts[words[i].index] = '@'
  }
  return parts.join('')
}

/**
 * Étape 346 : « tu m'entends ? », « allô », « Jaris » seul — dits pendant que Jaris réfléchit, ce sont des vérifications,
 * pas une suite à la question : la réflexion continue, sans repartir de zéro.
 */
const PRESENCE_CHECK =
  /^(?:(?:jaris|allo|allô|hé|eh|hey|ho|oh)[\s,!?.]*)*(?:tu m['’]entends|tu es (?:toujours )?l[àa]|t['’]es (?:toujours )?l[àa]|tu m['’]écoutes|tu m['’]ecoutes)?(?:[\s,!?.]*jaris)?[\s,!?.]*$/i

export function isPresenceCheck(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && PRESENCE_CHECK.test(trimmed)
}

/** Au-delà de ce temps de réflexion, une nouvelle phrase est une nouvelle demande, plus une suite à fusionner. */
const MERGE_WINDOW_MS = 15_000
/** « J'écoute » sans aucune phrase reçue (micro muet, programme d'écoute bloqué) : retour au repos. */
const LISTENING_WATCHDOG_MS = 45_000
/**
 * Étape 346 : après « + », le programme d'écoute répond « wake » en une fraction de seconde. Sans réponse (micro
 * débranché entre-temps, programme figé), le widget restait déplié pour rien : retour au repos au bout de ce délai.
 */
const WAKE_ACK_MS = 4_000

/**
 * Orchestre le cycle complet : déclenchement (mot d'activation "Jaris" ou manuel) -> capture -> transcription ->
 * réflexion (Ollama, avec outils : ouvrir une appli, programmer un rappel) ->
 * réponse parlée. Les rappels qui se déclenchent tout seuls passent par le
 * même canal de réponse (announceReminder -> speak).
 */
export class VoicePipeline extends EventEmitter {
  private voice = new VoiceClient()
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * true tant qu'une phrase est en train d'être traitée (réflexion Ollama + réponse parlée) : le sidecar
   * Python écoute le mot d'activation en continu, indépendamment de ce que fait Electron, donc une nouvelle
   * phrase peut être captée pendant ce temps. Une phrase captée PENDANT LA RÉFLEXION (ex: "en fait le
   * ethereum" juste après "quel est le prix du bitcoin") n'a souvent aucun sens toute seule : elle est
   * fusionnée avec la phrase en cours et la réflexion recommence avec le tout, pour ne donner qu'UNE seule
   * réponse combinant les deux plutôt que deux réponses séparées. Une phrase captée pendant que la réponse
   * précédente est déjà en train d'être dite, elle, ne peut plus être fusionnée avec une réponse déjà
   * donnée : elle démarre son propre nouvel échange juste après (voir la fin de runTranscript).
   */
  private busy = false
  private pendingAdditions: string[] = []
  /** Étape 542 : la zone de l'écran montrée à Jaris (base64), lue avec la prochaine phrase puis oubliée. */
  private shownImage: string | null = null
  /**
   * Étape 346 : phrases arrivées pendant la réflexion mais qui ne s'y fusionnent pas (réflexion déjà longue, ou action
   * déjà faite sur le PC) — traitées comme nouvelles demandes une fois la réponse en cours donnée. Avant, tout était
   * fusionné et RELANCÉ depuis le début : un rappel déjà posé l'était une seconde fois.
   */
  private queuedRequests: string[] = []
  /** Début de la réflexion en cours, et vrai dès qu'un outil qui agit sur le PC y a tourné (pas une lecture). */
  private turnStartedAt = 0
  private effectfulToolRan = false
  /** Étape 346 : Jaris parle — l'écoute du nom est coupée, pour qu'il ne se réveille pas en s'entendant dire « Jaris ». */
  private speaking = false
  private listeningWatchdog: ReturnType<typeof setTimeout> | null = null
  private abortController: AbortController | null = null
  /** Étape 589 : Léo a cliqué sur l'orbe pour arrêter — la réflexion en cours s'arrête sans rien dire ni relancer. */
  private stopRequested = false
  /** Étape 252 : ce que Jaris fait pendant qu'il réfléchit, affiché sous la phrase entendue (voiceActivity.ts). */
  private activity: { text: string; since: number; timer: ReturnType<typeof setInterval> } | null = null
  /**
   * true tant que la fenêtre de réglages est sur l'onglet Chat ou Code (voir setListeningSuspended, appelé
   * depuis main.ts sur IPC_CHANNELS.setActiveMode) : le sidecar Python continue d'écouter en continu (le
   * mot d'activation ne s'arrête pas côté audio), mais Jaris ignore tout ce qu'il capte tant que ce drapeau
   * est actif, à la demande explicite de Léo — pas de raison que Jaris réagisse à la voix pendant qu'il est
   * en train d'écrire dans un autre mode.
   */
  private suspended = false
  /**
   * Étape 328 : arrêté avant d'avoir démarré (remplacé par un redémarrage pendant que main.ts lisait encore le
   * profil), il ne doit plus lancer son moteur : sinon un second micro restait ouvert, que plus rien n'arrêtait.
   */
  private stopped = false
  private everReady = false

  /**
   * @param inputDeviceIndex Voir VoiceClient.start — micro choisi dans Options → Voix, prioritaire sur .env.
   * @param wakewordEnabled Options → Activation (étape 81) : `false` désactive l'écoute du mot "Jaris"
   * côté sidecar Python (voir VoiceClient.start) — la touche "+" et le clic sur l'orbe restent
   * disponibles quoi qu'il arrive, ce drapeau ne concerne QUE l'écoute passive du micro.
   */
  async start(inputDeviceIndex?: number | null, wakewordEnabled = true, inputDeviceName?: string | null): Promise<void> {
    if (this.stopped) return
    this.voice.on('wake', () => {
      this.clearWakeAck()
      if (this.suspended) return
      this.clearIdleTimer()
      this.setEmotion('listening')
      this.armListeningWatchdog()
    })
    this.voice.on('transcript', (text: string) => {
      this.clearListeningWatchdog()
      // Étape 346 : une phrase arrivée alors que l'écoute vient d'être suspendue (passage au Chat pendant que Jaris
      // écoutait) — ignorée, mais l'émotion repasse au repos : avant, « J'écoute » restait affiché pour toujours, et
      // la grande zone invisible du widget déplié continuait de capter les clics en haut de l'écran.
      if (this.suspended) {
        if (!this.busy) {
          this.scheduleIdle(0)
          this.setShownImage(null)
        }
        return
      }
      const addition = normalizeSpokenSymbols(text.trim())
      if (!addition) {
        if (!this.busy) void this.runTranscript('')
        return
      }
      if (this.busy && isPresenceCheck(addition)) {
        this.emit('log', `Vérification de présence pendant la réflexion, sans relancer : « ${addition} »`)
        // Étape 547 (audit) : le mot d'activation avait mis « J'écoute » — Jaris réfléchit toujours.
        this.setEmotion('thinking', false)
        return
      }
      if (this.busy && (this.effectfulToolRan || Date.now() - this.turnStartedAt > MERGE_WINDOW_MS)) {
        this.queuedRequests.push(addition)
        this.emit('log', `Phrase captée pendant la réflexion, gardée pour juste après la réponse : « ${addition} »`)
        this.setEmotion('thinking', false)
        return
      }
      if (this.busy) {
        this.pendingAdditions.push(addition)
        this.emit('log', `Phrase captée pendant la réflexion, fusion avec la question en cours : « ${addition} »`)
        // Annule la réflexion en cours s'il y en a une : elle repart tout de suite avec la phrase
        // fusionnée, au lieu de finir de répondre à une question probablement dépassée puis de répondre
        // une seconde fois séparément (voir runTranscript).
        this.abortController?.abort()
        this.setEmotion('thinking')
        return
      }
      void this.runTranscript(addition)
    })
    this.voice.on('log', (message: string) => this.emit('log', message))
    this.voice.on('error', (err: Error) => {
      this.emit('log', `Erreur pipeline vocal : ${err.message}`)
      // Étape 505 : écrite aussi dans le journal des demandes (le fichier que Léo ouvre) — avant, le « Oups ! » de l'orbe
      // n'y laissait aucune trace, la vraie raison n'était visible nulle part.
      void appendJournal(['', `Voix — erreur de l'écoute : ${err.message}`])
      this.setEmotion('surprised')
      this.scheduleIdle(ERROR_IDLE_DELAY_MS)
      // Étape 545 (audit) : l'écoute a échoué, la phrase sur la zone montrée ne viendra pas.
      if (!this.busy) this.setShownImage(null)
    })
    this.voice.on('micTestStarted', () => this.emit('micTestStarted'))
    this.voice.on('micTestLevel', (level: number) => this.emit('micTestLevel', level))
    // Étape 434 : niveau de la voix pendant l'écoute de la demande, pour les barres du widget.
    this.voice.on('captureLevel', (level: number) => this.emit('captureLevel', level))
    this.voice.on('micTestDone', (done: MicTestDonePayload) => this.emit('micTestDone', done))
    this.voice.on('wakeTestHeard', (heard: WakeTestHeardPayload) => this.emit('wakeTestHeard', heard))
    // Étape 325 : la raison affichée près de « Parler à Jaris » suit l'état réel (effacée quand l'écoute est prête).
    // Étape 346 : un programme d'écoute arrêté ou en échec pendant « J'écoute » ramène au repos.
    this.voice.on('status', (status: { state: string }) => {
      this.emit('listeningStatus', this.listeningUnavailable())
      const reason = this.listeningUnavailable()
      // Étape 346 : un programme d'écoute qui s'arrête tout seul APRÈS avoir marché (plantage) est relancé par main.ts.
      // Un échec au démarrage (dépendance manquante) ne l'est pas : il échouerait pareil, en boucle.
      if (status?.state === 'ready' || status?.state === 'noMic') this.everReady = true
      else if (status?.state === 'failed' && this.everReady && !this.stopped) this.emit('crashed')
      if (reason !== null && !this.busy) {
        this.clearListeningWatchdog()
        this.scheduleIdle(0)
      }
    })

    await this.voice.start(inputDeviceIndex, wakewordEnabled, inputDeviceName)
    this.setEmotion('idle')
  }

  stop(): void {
    this.stopped = true
    this.clearIdleTimer()
    this.clearWakeAck()
    this.clearListeningWatchdog()
    this.voice.stop()
  }

  /** Étape 214 : transcrit un message vocal du téléphone avec le modèle déjà chargé pour le micro. */
  transcribeFile(path: string): Promise<string> {
    return this.voice.transcribeFile(path)
  }

  /** Étape 542 : « Montrer à Jaris » (ou `null` : retirée, utilisée, ou phrase vide). Annoncé par 'shownImage'. */
  setShownImage(base64: string | null): void {
    if (this.shownImage === base64) return
    this.shownImage = base64
    this.emit('shownImage', base64)
  }

  triggerWake(patient = false): void {
    this.clearWakeAck()
    this.wakeAck = setTimeout(() => {
      this.wakeAck = null
      if (this.busy) return
      this.emit('log', "Aucune réponse du programme d'écoute après « + » : retour au repos.")
      this.scheduleIdle(0)
    }, WAKE_ACK_MS)
    this.voice.triggerWake(patient)
  }

  private wakeAck: ReturnType<typeof setTimeout> | null = null

  private clearWakeAck(): void {
    if (this.wakeAck) clearTimeout(this.wakeAck)
    this.wakeAck = null
  }

  /**
   * Étape 325 : pourquoi l'écoute ne peut pas démarrer maintenant (chargement, échec, arrêt), `null` si elle le peut —
   * vérifié AVANT de déplier le widget ou d'envoyer « trigger » au programme d'écoute, qui sinon n'y répond pas.
   */
  listeningUnavailable(): string | null {
    return listeningUnavailableReason(this.voice.getStatus())
  }

  /**
   * Suspend/reprend la réaction à la voix (voir le drapeau `suspended` ci-dessus) sans jamais arrêter le
   * sidecar Python lui-même : redémarrer tout le pipeline audio à chaque changement d'onglet serait lent et
   * inutile, alors qu'ignorer les évènements 'wake'/'transcript' déjà reçus est instantané.
   */
  setListeningSuspended(suspended: boolean): void {
    this.suspended = suspended
    // Étape 183 : ignorer ne suffisait pas — le sidecar transcrivait toujours chaque phrase entendue en Chat,
    // Code et Options. Il ne le fait plus du tout tant que l'écoute est suspendue.
    this.applyWakePause()
    // Étape 346 : suspendue en pleine écoute, plus rien n'arrivera — retour au repos tout de suite.
    if (suspended && !this.busy) {
      this.clearListeningWatchdog()
      this.scheduleIdle(0)
    }
  }

  /** L'écoute du nom est coupée en Chat/Code/Options ET pendant que Jaris parle (étape 346). */
  private applyWakePause(): void {
    this.voice.setWakePaused(this.suspended || this.speaking)
  }

  private setSpeaking(speaking: boolean): void {
    if (this.speaking === speaking) return
    this.speaking = speaking
    this.applyWakePause()
  }

  private armListeningWatchdog(): void {
    this.clearListeningWatchdog()
    this.listeningWatchdog = setTimeout(() => {
      this.listeningWatchdog = null
      if (!this.busy) {
        this.emit('log', "Aucune phrase reçue après « J'écoute » : retour au repos.")
        this.scheduleIdle(0)
      }
    }, LISTENING_WATCHDOG_MS)
  }

  private clearListeningWatchdog(): void {
    if (this.listeningWatchdog) clearTimeout(this.listeningWatchdog)
    this.listeningWatchdog = null
  }

  /**
   * Démarre le test micro, actif jusqu'à stopTestMic() (voir 'micTestStarted'/'micTestLevel'/'micTestDone').
   * Renvoie pourquoi il ne peut pas tourner (écoute en chargement ou arrêtée), `null` s'il est lancé.
   */
  testMic(): string | null {
    const reason = listeningUnavailableReason(this.voice.getStatus())
    if (reason === null) this.voice.testMic()
    return reason
  }

  /** Arrête un test micro démarré par testMic(). */
  stopTestMic(): void {
    this.voice.stopTestMic()
  }

  /** Test du mot « Jaris » (étape 180), voir VoiceClient.testWakeWord. Même garde que testMic (étape 188). */
  testWakeWord(): string | null {
    const reason = listeningUnavailableReason(this.voice.getStatus())
    if (reason === null) this.voice.testWakeWord()
    return reason
  }

  stopTestWakeWord(): void {
    this.voice.stopTestWakeWord()
  }

  /**
   * Vide le contexte court terme en mémoire (étape 47 : partagé avec le mode Chat, voir
   * conversationSession.ts), en plus du fichier conversation-history.json effacé séparément (voir
   * clearConversationHistory) : sans ça, supprimer l'historique depuis le menu Options n'empêcherait pas
   * Jaris de continuer à se souvenir des derniers échanges déjà chargés en mémoire depuis le démarrage en
   * cours.
   */
  clearHistory(): void {
    clearSessionHistory()
  }

  /**
   * Étape 589 (Léo : « quand on clique sur l'orbe, il doit s'arrêter s'il est en train de bosser, ou écouter s'il ne
   * fait rien ») : arrête ce que Jaris fait — sa réflexion (outils et pilotage d'écran compris, par le même signal
   * d'annulation), les phrases gardées pour après, et sa voix (l'écran coupe le son quand l'orbe repasse au repos).
   * `false` quand il n'y avait rien à arrêter : le clic sert alors à écouter.
   */
  stopCurrent(): boolean {
    if (this.busy) {
      this.stopRequested = true
      this.pendingAdditions = []
      this.queuedRequests = []
      this.abortController?.abort()
      this.stopActivity()
      this.emit('log', t('voice.stoppedByClick'))
      this.clearIdleTimer()
      this.setEmotion('idle', false)
      return true
    }
    if (this.speaking) {
      this.clearIdleTimer()
      this.setEmotion('idle', false)
      return true
    }
    return false
  }

  /** Le renderer prévient dès que la lecture audio de la réponse est terminée : c'est le vrai signal pour repasser en idle, pas une estimation. */
  notifyAudioEnded(): void {
    this.scheduleIdle(IDLE_SETTLE_DELAY_MS)
  }

  /**
   * Public : un rappel programmé depuis le mode Chat (étape 30) doit être annoncé à voix haute exactement
   * comme un rappel programmé à la voix — c'est le même Jaris, l'utilisateur n'a aucune raison de rater un
   * rappel juste parce qu'il l'a demandé au clavier (voir le branchement dans main.ts).
   */
  async announceReminder(message: string): Promise<void> {
    this.clearIdleTimer()
    this.setEmotion('thinking')
    await this.speak(t('reminder.spoken', { message }))
  }

  /**
   * Traite une phrase. Si une nouvelle phrase arrive pendant la réflexion Ollama, elle est fusionnée avec
   * ce qui précède et la réflexion recommence avec le tout (boucle `while`) : une seule réponse est donnée
   * à la fin, jamais deux. Une fois la réponse donnée, si une phrase est arrivée entre-temps (pendant la
   * synthèse/lecture audio, trop tard pour être fusionnée avec une réponse déjà émise), elle démarre son
   * propre nouvel échange, enchaîné automatiquement sans que l'utilisateur ait besoin de redire le mot
   * d'activation.
   */
  private async runTranscript(firstPart: string): Promise<void> {
    this.busy = true
    this.stopRequested = false
    // Nouvelle demande : la mémoire automatique de l'échange précédent ne doit pas occuper Ollama devant la correction
    // et la réponse (vu en vrai : environ une minute d'attente). Son échange sera relu à la prochaine réponse.
    cancelMemoryExtraction()
    let parts = firstPart ? [firstPart] : []

    while (true) {
      const combined = parts.join('. ').trim()
      if (combined) this.emit('transcript', combined)

      if (!combined) {
        // Étape 542 : une zone montrée sans phrase dite ne reste pas en attente pour une demande future sans rapport.
        this.setShownImage(null)
        await this.speak(t('voice.heardNothing'))
        break
      }

      // "listening" (mis par le handler 'wake') reste affiché jusqu'ici, le temps réel de la capture +
      // transcription côté sidecar : "thinking" n'apparaît qu'à partir du moment où on a vraiment une
      // phrase à traiter, pas dès le déclenchement.
      this.setEmotion('thinking')

      // Sécurité thermique GPU vérifiée avant même d'appeler le LLM (pas dans converse) : si la requête
      // doit être annulée, inutile de charger encore plus un GPU déjà chaud avec un appel d'inférence.
      // Ce relevé est réutilisé plus bas dans converse() (passé en paramètre) au lieu d'en relancer un
      // second : un seul `nvidia-smi` par question, pas deux.
      const live = await getModelGpuStatus()
      const gpuStatus = checkGpuTempSafety(live.tempC)
      if (gpuStatus.action === 'abort' || gpuStatus.action === 'shutdown') {
        this.emit('log', t('chat.gpuSafety', { message: gpuStatus.message ?? '' }))
        await this.speak(gpuStatus.message as string, combined)
        // Délai pour laisser l'avertissement être dit avant de fermer réellement l'appli (voir main.ts,
        // qui écoute cet évènement pour faire un vrai app.quit()).
        if (gpuStatus.action === 'shutdown') setTimeout(() => this.emit('shutdown'), SHUTDOWN_DELAY_MS)
        break
      }

      const controller = new AbortController()
      this.abortController = controller
      this.turnStartedAt = Date.now()
      this.effectfulToolRan = false
      this.startActivity()

      let reply = ''
      let aborted = false
      let generatedImage: string | undefined
      let shownUsed = false
      // Étape 207 : la phrase telle que Jaris va la traiter — corrigée si le correcteur est actif et a trouvé
      // un mot mal compris, sinon exactement ce qui a été entendu.
      let question = combined
      try {
        const profile = await getProfile()
        if (profile?.voiceCorrectionEnabled !== false) {
          // Étape 507 : plus de modèle — la liste des mots que Jaris connaît (applications du menu Démarrer, son nom, le
          // prénom de Léo, les titres des notes). La liste des applications est gardée 5 minutes par appLauncher.ts.
          const correctionStart = Date.now()
          const [apps, notes] = await Promise.all([installedAppNames(), listMemoryTitles().catch(() => [] as string[])])
          const corrected = correctTranscript(combined, buildLexicon({ apps, userName: profile?.name ?? null, notes }))
          // Étape 245 : écrit juste avant l'entrée de la demande dans le journal, pour compter ce temps-là aussi.
          void appendJournal([
            '',
            `Voix — correction par la liste de mots : ${formatElapsed(Date.now() - correctionStart)}` +
              (corrected.changed ? ` (« ${combined} » → « ${corrected.text} »)` : ' (rien à corriger)')
          ])
          if (corrected.changed) {
            question = corrected.text
            // L'écran montre la phrase corrigée, comme la dictée d'Apple remplace le mot mal compris.
            this.emit('transcript', question)
            console.info(`[correcteur] « ${combined} » → « ${question} »`)
          }
        }
        // Étape 47 : session partagée avec le mode Chat (conversationSession.ts), relue à chaque tour plutôt
        // que gardée dans une copie locale — un échange écrit dans l'autre canal juste avant est donc déjà
        // visible ici, sans avoir à redémarrer Jaris ni changer d'onglet dans un ordre précis.
        // Étape 253 : à la voix, seuls les échanges récents (VOICE_CONTEXT_MAX_AGE_MS) — pas la recette d'il y a 3 h.
        const history = await getSessionHistory({ maxAgeMs: VOICE_CONTEXT_MAX_AGE_MS })
        // Étape 542 (« Montrer à Jaris ») : une zone de l'écran entourée juste avant — la phrase dite porte sur elle.
        // Même chemin que l'image jointe du Chat (chatSession.ts) : le modèle de vision répond, sa réponse est dite.
        const shown = this.shownImage
        if (shown) {
          // Étape 545 (audit) : la zone sert à CETTE phrase, réussie ou non. Posé avant l'appel : si le modèle de vision
          // échouait, la zone restait en attente et détournait toutes les demandes vocales suivantes vers la vision.
          shownUsed = true
          this.emit('log', t('chat.readingImage'))
          reply = stripMarkdownForVoice(
            await describeImage(shown, question, profile?.visionModel ?? config.ollama.visionModel, IMAGE_VOICE_SYSTEM_PROMPT, controller.signal)
          )
        } else reply = await converse(
          question,
          profile?.name ?? null,
          // Passe par main.ts (fireReminder) : notification Windows en plus de la voix, comme depuis le Chat.
          (message) => this.emit('reminder', message),
          (message) => {
            this.emit('log', message)
            this.noteActivity(message)
            // Étape 346 : un outil qui agit sur le PC a tourné — une phrase de plus ne relancera plus tout.
            const tool = /^Outil appelé : ([a-z_]+)\(/.exec(message)?.[1]
            if (tool && !LOOKUP_TOOLS.has(tool)) this.effectfulToolRan = true
          },
          history,
          controller.signal,
          live,
          'voice',
          undefined,
          (cue) => this.emit('soundCue', cue),
          (image) => {
            // Étape 173 : pas de Chat à l'écran en voix, l'image s'ouvre dans la visionneuse de Windows (main.ts).
            generatedImage = image.fileName
            this.emit('image', image.path)
          }
        )
        if (gpuStatus.action === 'warn') reply = `${gpuStatus.message} ${reply}`
      } catch (err) {
        if (controller.signal.aborted) {
          // Une phrase supplémentaire est arrivée pendant la réflexion : inutile de dire une erreur pour
          // une question de toute façon dépassée, on va la fusionner et recommencer juste en dessous.
          aborted = true
        } else {
          const detail = err instanceof Error ? err.message : String(err)
          this.emit('log', `Erreur Ollama : ${detail}`)
          // Même logique que côté Chat (chatSession.ts) : le détail est déjà clair et actionnable, mieux
          // vaut le dire à voix haute que cacher la vraie cause derrière un message toujours identique.
          reply = t('chat.cannotThink', { detail })
        }
      } finally {
        if (this.abortController === controller) this.abortController = null
        this.stopActivity()
      }

      // Étape 589 : arrêté d'un clic sur l'orbe — ni réponse, ni erreur, ni relance.
      if (this.stopRequested) break

      // Une phrase est arrivée pendant la réflexion (annulation ci-dessus) ou pile au moment où la réponse
      // était prête (rare mais possible) : dans les deux cas, on la fusionne et on recommence, plutôt que
      // de répondre à côté ou de répondre deux fois.
      if (aborted || this.pendingAdditions.length > 0) {
        parts = [...parts, ...this.pendingAdditions]
        this.pendingAdditions = []
        this.emit('log', `Réflexion relancée avec la question fusionnée : « ${parts.join('. ')} »`)
        continue
      }

      if (shownUsed) this.setShownImage(null)
      pushSessionExchange(question, reply)

      // En arrière-plan, sans attendre : la mémoire longue durée s'enrichit toute seule à partir de la
      // conversation, sans compter sur le fait que l'utilisateur pense à dire "retiens que..." à chaque
      // fois. Ne retarde jamais la réponse déjà en train d'être dite (this.speak juste après).
      // Étape 328 : rangé sous sa conversation, pour que supprimer une AUTRE conversation ne l'efface pas de la file.
      const memoryLog = (message: string): void => void this.emit('log', message)
      void getActiveConversationId().then(
        (conversationId) => extractMemoryFromExchange(question, reply, memoryLog, conversationId),
        () => extractMemoryFromExchange(question, reply, memoryLog)
      )

      await this.speak(reply, question, generatedImage)
      break
    }

    // Étape 545 (audit) : quelle que soit la sortie (réponse, erreur, sécurité GPU, phrase vide), la zone montrée ne
    // reste jamais en attente pour une demande future sans rapport. Gardée seulement pendant une phrase fusionnée.
    this.setShownImage(null)
    this.busy = false
    if (this.stopRequested) {
      this.stopRequested = false
      return
    }

    // Une phrase captée pendant la synthèse/lecture audio de la réponse qui vient d'être donnée : trop
    // tard pour la fusionner avec une réponse déjà dite, elle démarre son propre nouvel échange à la
    // suite, automatiquement. Étape 346 : comme celles gardées pendant une longue réflexion (queuedRequests).
    if (this.queuedRequests.length > 0 || this.pendingAdditions.length > 0) {
      const queued = [...this.queuedRequests, ...this.pendingAdditions].join('. ')
      this.queuedRequests = []
      this.pendingAdditions = []
      this.emit('log', `Phrase captée trop tard pour être fusionnée (réponse déjà donnée), nouvel échange : « ${queued} »`)
      void this.runTranscript(queued)
    }
  }

  /** Affiche « Je réfléchis… 0 s », puis réaffiche chaque seconde : le compteur prouve que Jaris n'est pas figé. */
  private startActivity(): void {
    this.stopActivity()
    const since = Date.now()
    const timer = setInterval(() => {
      if (this.activity) this.emit('activity', formatActivity(this.activity.text, Date.now() - this.activity.since))
    }, 1000)
    const thinking = thinkingActivity()
    this.activity = { text: thinking, since, timer }
    this.emit('activity', formatActivity(thinking, 0))
  }

  /** Une ligne du journal qui dit quelque chose de neuf (outil, étape du pilotage) remplace l'activité affichée. */
  private noteActivity(line: string): void {
    const text = activityFromLog(line)
    if (!text || !this.activity) return
    this.activity.text = text
    this.emit('activity', formatActivity(text, Date.now() - this.activity.since))
  }

  private stopActivity(): void {
    if (!this.activity) return
    clearInterval(this.activity.timer)
    this.activity = null
    this.emit('activity', null)
  }

  private async speak(reply: string, transcript = '', image?: string): Promise<void> {
    try {
      const audio = await synthesizeSpeech(reply)
      // Étape 589 : arrêté pendant que la voix se préparait — rien n'est dit.
      if (this.stopRequested) return
      const audioBuffer = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer

      const payload: VoiceReplyPayload = { transcript, reply, audio: audioBuffer }
      // Étape 346 : l'écoute du nom est coupée pendant que Jaris parle (sa propre voix dit parfois « Jaris »). Reprise
      // au retour au repos, juste après la fin de la lecture (notifyAudioEnded) ou par le filet (durée du son + marge).
      this.setSpeaking(true)
      this.emit('reply', payload)
      this.setEmotion('happy')

      if (transcript) {
        await appendConversationEntry({
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          transcript,
          reply,
          ...(image ? { image } : {})
        })
        // Étape 346 : le Chat (s'il est ouvert) montre aussi ce qui a été dit à voix haute (main.ts).
        this.emit('exchange', { transcript, reply })
      }

      this.scheduleIdle(speechFallbackIdleMs(audio, reply))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.emit('log', `Erreur de synthèse vocale : ${message}`)
      // Étape 505 (Léo : « je demande des questions, ça fait toujours Oups, et dans Demandes je vois les réponses ») : la
      // réponse était donnée, c'est la lecture à voix haute qui échouait — sans laisser sa raison dans le journal.
      void appendJournal(['', `Voix — lecture à voix haute impossible : ${message}`])
      this.setEmotion('surprised')
      this.scheduleIdle(ERROR_IDLE_DELAY_MS)
    }
  }

  /**
   * Étape 31 : les cues "ambiants" (écoute/réflexion/succès/échec) suivent directement les transitions
   * d'émotion déjà en place ici depuis longtemps — pas de nouveaux points d'appel, juste ce mapping. Les
   * cues d'outil (clic/scan) sont différents : ils viennent de converse() (onSoundCue, voir runTranscript
   * plus bas), pas d'ici, puisque cette méthode ne sait rien des outils appelés.
   */
  private setEmotion(emotion: JarisEmotion, withCue = true): void {
    if (emotion === 'idle') this.setSpeaking(false)
    this.emit('emotion', emotion)
    const cue: Partial<Record<JarisEmotion, SoundCue>> = { listening: 'listening', thinking: 'thinking', happy: 'success', surprised: 'error' }
    if (withCue && cue[emotion]) this.emit('soundCue', cue[emotion])
  }

  /**
   * Étape 547 (audit) : une seule règle pour « l'écoute ou le rappel est fini » — si Jaris réfléchit encore à une
   * demande, l'orbe REVIENT à « réfléchit » (sans rejouer son son) au lieu de passer au repos : un rappel qui sonnait
   * pendant la réflexion repliait le widget alors que Jaris travaillait encore.
   */
  private backToCurrentState(): void {
    if (this.busy) this.setEmotion('thinking', false)
    else this.setEmotion('idle')
  }

  private scheduleIdle(delayMs: number): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => this.backToCurrentState(), delayMs)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }
}
