import { createWriteStream } from 'fs'
import { mkdir, stat, unlink } from 'fs/promises'
import { once } from 'events'
import { dirname } from 'path'
import { formatBytes } from '../../shared/formatBytes'
import { t } from '../../shared/i18n'

/**
 * Téléchargement de gros fichiers (installeurs), avec avancement au fil de l'eau (étape 98).
 *
 * Écrit après un retour de Léo : "quand on demande une mise à jour on ne sait pas quand c'est terminé et
 * des fois c'est bloqué et ça fait rien". Les trois téléchargements d'installeur de Jaris partageaient
 * exactement les deux mêmes défauts, mesurés pour de vrai avant d'écrire ce fichier (requête HTTP réelle
 * sur chaque fichier, pas une estimation) :
 *
 * 1. **Un délai TOTAL fixe, choisi sans jamais mesurer la taille du fichier.**
 *    - Jaris-Setup : 98 Mo avec un plafond de 120 s -> exige 7 Mbit/s SOUTENUS du début à la fin.
 *    - OllamaSetup (bouton "Mettre à jour") : 1,5 Go avec un plafond de 30 s -> 400 Mbit/s. Impossible.
 *    - OllamaSetup (premier lancement) : 1,5 Go avec un plafond de 120 s -> 100 Mbit/s. Impossible aussi.
 *    Un téléchargement qui avance parfaitement mais lentement était donc coupé en pleine réussite — et sur
 *    les deux derniers, il ne pouvait littéralement jamais aboutir. Remplacé par un délai d'INACTIVITÉ :
 *    seule l'absence totale de nouvelles données pendant une minute interrompt, ce qui n'a plus aucun
 *    rapport avec la taille du fichier ni avec le débit de la connexion. C'est la leçon déjà tirée pour
 *    l'installeur Docker Desktop (taille vérifiée par une requête HEAD avant de choisir un délai), mais
 *    appliquée cette fois d'une façon qui n'aura plus jamais besoin d'être recalculée quand un installeur
 *    grossira.
 * 2. **Aucun signe de vie.** Le fichier entier était chargé en mémoire (`await response.arrayBuffer()`)
 *    puis écrit d'un bloc : impossible de savoir où en est le téléchargement, et 1,5 Go en RAM au passage.
 *    Ici, le fichier est écrit au fur et à mesure et chaque paquet reçu met à jour l'avancement.
 *
 * Troisième défaut corrigé au passage : un téléchargement TRONQUÉ (connexion coupée à mi-chemin) produisait
 * un .exe incomplet, écrit sur le disque et lancé comme si de rien n'était — un installeur tronqué ne fait
 * rien de visible, exactement le "ça fait rien" décrit par Léo. La taille reçue est maintenant comparée à
 * celle annoncée par le serveur, et le fichier partiel est effacé plutôt que laissé en place.
 */
export interface DownloadProgress {
  receivedBytes: number
  /** Taille annoncée par le serveur (`Content-Length`), `null` s'il ne l'annonce pas. */
  totalBytes: number | null
  /** 0-100, `null` tant que la taille totale est inconnue (pas de barre possible dans ce cas). */
  percent: number | null
}

export interface DownloadOptions {
  onProgress?: (progress: DownloadProgress) => void
  /** Délai d'attente de la RÉPONSE initiale du serveur (pas du fichier entier). */
  connectTimeoutMs?: number
  /** Délai sans le moindre octet reçu avant d'abandonner — jamais un délai total, voir l'entête. */
  stallTimeoutMs?: number
}

export const CONNECT_TIMEOUT_MS = 30_000
export const STALL_TIMEOUT_MS = 60_000
/** Un évènement d'avancement au plus toutes les 200 ms : sur 1,5 Go, un par paquet inonderait l'IPC. */
const PROGRESS_INTERVAL_MS = 200

/** Erreur dont le message est DÉJÀ rédigé pour Léo : à afficher tel quel, jamais à réhabiller. */
export class DownloadError extends Error {}

/**
 * Transforme l'échec brut en une phrase lisible par quelqu'un qui n'est pas développeur. Séparée et
 * exportée pour être testable directement : les messages d'erreur de Jaris sont affichés TELS QUELS
 * (plus aucun modèle ne les reformule depuis le court-circuit d'assistant.ts), donc leur contenu compte
 * autant que le code qui les produit.
 */
export function describeDownloadFailure(
  error: unknown,
  context: { receivedBytes: number; totalBytes: number | null; stalledAfterMs: number | null }
): string {
  const { receivedBytes, stalledAfterMs } = context
  const seconds = stalledAfterMs === null ? 0 : Math.round(stalledAfterMs / 1000)

  if (stalledAfterMs !== null) {
    return receivedBytes === 0
      ? t('dl.noAnswer', { seconds })
      : t('dl.stalled', { received: formatBytes(receivedBytes), seconds })
  }

  const code = (error as { code?: string } | null)?.code
  if (code === 'ENOSPC') {
    return t('dl.diskFull')
  }
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    return t('dl.writeRefused')
  }

  const message = error instanceof Error ? error.message : String(error)
  // Étape 346 : une coupure d'internet en plein téléchargement arrivait en anglais (« terminated », « fetch failed »).
  const causeCode = (error as { cause?: { code?: string } } | null)?.cause?.code ?? code ?? ''
  if (message === 'terminated' || ['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE', 'ECONNABORTED'].includes(causeCode)) {
    return receivedBytes > 0 ? t('dl.cutAfter', { received: formatBytes(receivedBytes) }) : t('dl.unreachable')
  }
  if ((error as { name?: string } | null)?.name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(causeCode)) {
    return t('dl.serverSilent')
  }
  // Message exact de fetch quand la connexion ne s'établit pas du tout — incompréhensible tel quel.
  if (message === 'fetch failed') {
    return t('dl.unreachable')
  }
  if ((error as { name?: string } | null)?.name === 'AbortError') {
    return receivedBytes === 0
      ? t('dl.abortedBeforeStart')
      : t('dl.abortedAfter', { received: formatBytes(receivedBytes) })
  }
  return t('dl.failed', { error: message })
}

/**
 * Étape 576 (Sentry : « Download interrupted after 3 MB » cinq fois sur un PC en Turquie, « after 210 MB » sur un autre
 * en Arabie saoudite) : une coupure faisait tout recommencer de zéro à l'essai suivant, à la main. Maintenant, une
 * coupure (connexion muette, interrompue, fichier arrivé incomplet, serveur en erreur 5xx) relance la demande TOUTE
 * SEULE, en reprenant là où elle s'était arrêtée (en-tête `Range`). Le nombre d'essais compte les échecs d'affilée SANS
 * nouvel octet reçu (règle de l'inactivité) : un téléchargement qui avance, même par à-coups, n'est jamais abandonné.
 */
export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000]

class RetryableFailure extends Error {
  constructor(readonly original: unknown) {
    super('retryable')
  }
}

const NETWORK_CODES = ['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE', 'ECONNABORTED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']

/** Une coupure de réseau (à réessayer), pas un disque plein ni un accès refusé (inutile de réessayer). */
function isNetworkFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  const code = (err as { cause?: { code?: string }; code?: string } | null)?.cause?.code ?? (err as { code?: string } | null)?.code ?? ''
  const name = (err as { name?: string } | null)?.name
  return message === 'terminated' || message === 'fetch failed' || name === 'TimeoutError' || NETWORK_CODES.includes(code)
}

/**
 * Télécharge `url` vers `destination` et renvoie le nombre d'octets réellement écrits. Lève une
 * `DownloadError` (message déjà rédigé pour l'utilisateur) en cas d'échec, après avoir effacé le fichier
 * partiel : l'appelant n'a jamais à se demander si ce qui est sur le disque est complet ou non.
 */
export async function downloadToFile(
  url: string,
  destination: string,
  options: DownloadOptions & { retryDelaysMs?: readonly number[] } = {}
): Promise<number> {
  const { onProgress, connectTimeoutMs = CONNECT_TIMEOUT_MS, stallTimeoutMs = STALL_TIMEOUT_MS, retryDelaysMs = RETRY_DELAYS_MS } = options

  let receivedBytes = 0
  let totalBytes: number | null = null
  let stalledAfterMs: number | null = null
  let lastReport = 0

  const report = (): void => {
    onProgress?.({
      receivedBytes,
      totalBytes,
      percent: totalBytes === null ? null : Math.min(100, Math.round((receivedBytes / totalBytes) * 100))
    })
  }

  /** Un essai : reprend à `receivedBytes` (0 au premier). Lève RetryableFailure pour une coupure. */
  const attempt = async (): Promise<void> => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = null
    stalledAfterMs = null
    /** (Ré)arme le chien de garde : chaque paquet reçu repousse l'échéance, un fichier qui avance n'expire jamais. */
    const arm = (ms: number): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        stalledAfterMs = ms
        controller.abort()
      }, ms)
    }
    try {
      arm(connectTimeoutMs)
      const resumeFrom = receivedBytes
      let response: Response
      try {
        response = await fetch(url, { signal: controller.signal, headers: resumeFrom > 0 ? { Range: `bytes=${resumeFrom}-` } : undefined })
      } catch (err) {
        throw stalledAfterMs !== null || isNetworkFailure(err) ? new RetryableFailure(err) : err
      }
      // 206 = la suite du fichier ; 200 = le serveur renvoie tout depuis le début (reprise impossible) : on recommence.
      const resumed = resumeFrom > 0 && response.status === 206
      if (!response.ok) {
        const failure = new DownloadError(t('dl.httpStatus', { status: response.status }))
        throw response.status >= 500 ? new RetryableFailure(failure) : failure
      }
      if (!response.body) throw new DownloadError(t('dl.noBody'))
      if (resumed) {
        const range = /bytes (\d+)-\d+\/(\d+|\*)/.exec(response.headers.get('content-range') ?? '')
        if (!range || Number(range[1]) !== resumeFrom) {
          receivedBytes = 0
          throw new RetryableFailure(new Error('bad range'))
        }
        if (range[2] !== '*') totalBytes = Number(range[2])
      } else {
        receivedBytes = 0
        const announced = Number(response.headers.get('content-length'))
        totalBytes = Number.isFinite(announced) && announced > 0 ? announced : null
      }
      report()

      const file = createWriteStream(destination, { flags: resumed ? 'a' : 'w' })
      let streamError: Error | null = null
      file.on('error', (error) => {
        streamError = error
        controller.abort()
      })
      const reader = response.body.getReader()
      try {
        arm(stallTimeoutMs)
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          arm(stallTimeoutMs)
          receivedBytes += value.byteLength
          // `write` renvoie false quand le tampon est plein : sans attendre 'drain', un fichier d'1,5 Go
          // s'accumulerait en mémoire au lieu de partir sur le disque — exactement ce qu'on voulait éviter.
          if (!file.write(value)) await once(file, 'drain')
          if (streamError) throw streamError
          const now = Date.now()
          if (now - lastReport >= PROGRESS_INTERVAL_MS) {
            lastReport = now
            report()
          }
        }
        await new Promise<void>((resolve, reject) => file.end((error?: Error | null) => (error ? reject(error) : resolve())))
        if (streamError) throw streamError
      } catch (err) {
        if (streamError) {
          file.destroy()
          throw streamError
        }
        // Coupure : ce qui a été reçu est d'abord ÉCRIT (un `destroy` jetterait les derniers morceaux encore en
        // mémoire), puis la reprise part de la taille réelle du fichier sur le disque — la seule source de vérité.
        await new Promise<void>((resolve) => file.end(() => resolve()))
        receivedBytes = await stat(destination).then((info) => info.size).catch(() => 0)
        throw stalledAfterMs !== null || isNetworkFailure(err) ? new RetryableFailure(err) : err
      }
      report()
      if (totalBytes !== null && receivedBytes !== totalBytes) {
        const failure = new DownloadError(t('dl.incomplete', { received: formatBytes(receivedBytes), total: formatBytes(totalBytes) }))
        // Plus d'octets qu'annoncé : recommencer ne changerait rien, et la suite ne collerait pas.
        if (receivedBytes > totalBytes) throw failure
        throw new RetryableFailure(failure)
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  try {
    // Une nouvelle racine choisie dans « Déplacer » n'a pas encore de dossier downloads.
    // Créer le parent avant la requête évite qu'un WriteStream émette ENOENT sans listener
    // (exception non interceptée dans le processus principal Electron).
    await mkdir(dirname(destination), { recursive: true })
    let failuresWithoutProgress = 0
    for (;;) {
      const before = receivedBytes
      try {
        await attempt()
        return receivedBytes
      } catch (err) {
        if (!(err instanceof RetryableFailure)) throw err
        failuresWithoutProgress = receivedBytes > before ? 0 : failuresWithoutProgress + 1
        if (failuresWithoutProgress >= retryDelaysMs.length) throw err.original
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[failuresWithoutProgress]))
      }
    }
  } catch (err) {
    // Jamais laisser un fichier partiel derrière soi : un installeur tronqué se lance sans rien faire.
    await unlink(destination).catch(() => undefined)
    throw err instanceof DownloadError
      ? err
      : new DownloadError(describeDownloadFailure(err, { receivedBytes, totalBytes, stalledAfterMs }))
  }
}
