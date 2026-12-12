import { app } from 'electron'
import * as Sentry from '@sentry/electron/main'
import { homedir, hostname, userInfo } from 'os'
import { join } from 'path'
import { getDataRoot } from './dataLocation'
import { readFileWithRetriesSync, writeFileAtomicSync } from './atomicFile'
import { ERROR_REPORTS_DSN, PRIVATE_DATA_COLLECTION, scrubErrorEvent, type ErrorReportsState } from '../../shared/errorReports'

/**
 * Étape 527 (Léo : « on va faire un tableau de bord avec tout… et tu vas m'expliquer comment changer les politiques ») :
 * rapports d'erreurs envoyés à Sentry (organisation de Léo, serveurs en Allemagne), SEULEMENT si la personne a dit oui.
 * - Le choix vit dans son propre petit fichier (ERROR_REPORTS_FILE, dans OWNED_ENTRIES), lu de façon synchrone au
 *   démarrage : Sentry doit démarrer avant les fenêtres pour voir aussi les plantages.
 * - Sans « oui » : Sentry n'est jamais démarré, rien ne part.
 * - Avant chaque envoi : scrubErrorEvent (shared/errorReports.ts) retire le nom du PC, le nom d'utilisateur des chemins,
 *   les adresses mail, l'utilisateur, la requête et le fil des dernières actions (il peut contenir du texte de Léo).
 *   Ni capture d'écran, ni variables du programme, ni en-têtes : PRIVATE_DATA_COLLECTION coupe tout ce que Sentry
 *   collecte par défaut.
 */
export const ERROR_REPORTS_FILE = 'rapports-erreurs.json'

let started = false

function filePath(): string {
  return join(getDataRoot(), ERROR_REPORTS_FILE)
}

/** Le choix enregistré : `asked` faux tant que la question n'a jamais été posée. Jamais d'erreur : illisible = pas demandé. */
export function readErrorReportsState(): ErrorReportsState {
  try {
    const raw = readFileWithRetriesSync(filePath())
    if (raw === null) return { asked: false, enabled: false }
    const parsed = JSON.parse(raw) as { enabled?: unknown }
    return { asked: true, enabled: parsed.enabled === true }
  } catch {
    return { asked: false, enabled: false }
  }
}

/** Ce qui identifie la personne dans un texte, à effacer : son dossier, son nom d'utilisateur Windows, le nom du PC. */
function privateWords(): string[] {
  const words: string[] = []
  try {
    words.push(homedir())
  } catch {
    /* rien */
  }
  try {
    words.push(userInfo().username)
  } catch {
    /* rien */
  }
  try {
    words.push(hostname())
  } catch {
    /* rien */
  }
  return words.filter((w) => w && w.length >= 3)
}

/**
 * Démarre Sentry dans le main — seulement avec l'accord. Appelé tout en haut de main.ts (avant `ready`, comme Sentry
 * le demande pour voir les plantages et les fenêtres), puis quand la personne dit oui. Un « oui » donné en cours de
 * route couvre le main tout de suite ; les fenêtres, au démarrage suivant.
 */
export function startErrorReports(): void {
  if (started || !readErrorReportsState().enabled) return
  started = true
  try {
    const words = privateWords()
    Sentry.init({
      dsn: ERROR_REPORTS_DSN,
      release: `jaris@${app.getVersion()}`,
      environment: process.windowsStore === true ? 'store' : 'installeur',
      dataCollection: PRIVATE_DATA_COLLECTION,
      attachScreenshot: false,
      maxBreadcrumbs: 0,
      // Le nom du PC n'est jamais lu (Sentry le met par défaut dans chaque rapport).
      includeServerName: false,
      beforeSend: (event, hint) => {
        // Aucune pièce jointe : lors d'un plantage natif, Sentry joint un « minidump », un extrait de la MÉMOIRE du
        // programme (il peut contenir le texte d'une conversation). Le rapport part quand même (processus, raison).
        // Relu dans @sentry/core 11.16 (client.js) : le même `hint` va de beforeSend à l'envoi.
        hint.attachments = []
        return scrubErrorEvent(event as unknown as Record<string, unknown>, words) as unknown as typeof event
      }
    })
  } catch (err) {
    started = false
    console.error('[jaris] Rapports d’erreurs non démarrés :', err)
  }
}

/** Enregistre le choix ; « oui » démarre tout de suite, « non » coupe tout de suite (rien ne part plus). */
export async function setErrorReports(enabled: boolean): Promise<ErrorReportsState> {
  writeFileAtomicSync(filePath(), JSON.stringify({ enabled, at: new Date().toISOString() }))
  if (enabled) startErrorReports()
  else if (started) {
    await Sentry.close().catch(() => false)
    started = false
  }
  return readErrorReportsState()
}

/**
 * Étape 565 : une page de Jaris qui plante (rendererRecovery.ts). Sentry signale déjà le plantage, mais sans rien pour
 * en trouver la cause (l'extrait de mémoire n'est jamais envoyé) : ici, la raison de Chromium, le code de sortie de
 * Windows, l'écran ouvert et ce que Jaris a fait (rechargée ou abandon). Rien de privé. Seulement avec l'accord.
 */
export function reportRendererGone(info: { reason: string; exitCode: string; screen: string; page: string; outcome: string }): void {
  if (!started) return
  try {
    Sentry.captureMessage(`Page de Jaris plantée (${info.reason}, ${info.exitCode})`, {
      level: 'error',
      tags: {
        'renderer.reason': info.reason,
        'renderer.exit_code': info.exitCode,
        'renderer.recovery': info.outcome,
        'jaris.page': info.page,
        'jaris.screen': info.screen
      }
    })
  } catch {
    /* un rapport qui ne part pas ne doit rien casser */
  }
}

/**
 * Étape 566 (Léo : « les bugs sont souvent pendant l'installation ») : un échec de l'installation (Ollama, Python, modèles)
 * est montré à Léo puis rattrapé par Jaris — Sentry ne le voyait donc jamais (le disque plein d'un utilisateur du Store,
 * étape 564, n'y est pas arrivé). Avec l'accord, il part aussi : l'étape et le message, nettoyés comme tout le reste
 * (scrubErrorEvent : dossier personnel, nom d'utilisateur, nom du PC, adresses mail). Un même problème est regroupé par
 * étape dans Sentry.
 */
export function reportSetupFailure(step: string, message: string): void {
  if (!started) return
  try {
    Sentry.captureMessage(`Installation (${step}) : ${message.slice(0, 500)}`, {
      level: 'error',
      tags: { 'jaris.setup_step': step },
      fingerprint: ['jaris-setup-failure', step]
    })
  } catch {
    /* un rapport qui ne part pas ne doit rien casser */
  }
}

/**
 * Étape 570 (Léo : « même si ça bloque, ça explique et on est signalé par Sentry ? ») : la voix qui ne démarre pas (le
 * programme Python de l'écoute s'arrête — par exemple un module bloqué par le Contrôle intelligent des applications)
 * était seulement affichée à l'écran, rattrapée par Jaris : Sentry ne la voyait jamais. Avec l'accord, elle part aussi,
 * regroupée en un seul problème, message nettoyé comme le reste.
 */
export function reportVoiceStartFailure(message: string): void {
  if (!started) return
  try {
    Sentry.captureMessage(`Voix : ${message.slice(0, 500)}`, {
      level: 'error',
      tags: { 'jaris.voice': 'start' },
      fingerprint: ['jaris-voice-start']
    })
  } catch {
    /* un rapport qui ne part pas ne doit rien casser */
  }
}

/**
 * Étape 578 (Léo, FLUX 3 : « 0xC0000409 — arrêt brutal, sans message du moteur ») : un moteur d'image ou de vidéo qui
 * s'arrête net ne laisse qu'une ligne à l'écran, et la carte graphique de Léo ne se simule pas ici (le même dessin passe
 * sur un Vulkan logiciel). Avec l'accord, la FIN de la sortie du moteur part avec le nom de la carte : de quoi trouver la
 * vraie cause sans demander à Léo de lire un journal. Pas la demande de Léo : sd-cli ne l'écrit pas sans `-v`, et toute
 * ligne qui la contiendrait est retirée avant (engineLogTail). Nettoyé comme le reste (scrubErrorEvent).
 */
export function reportEngineFailure(report: { kind: 'image' | 'video'; message: string; exitCode: string; logTail: string[]; gpu: string; vramGb: string }): void {
  if (!started) return
  try {
    Sentry.captureMessage(`Moteur ${report.kind} : ${report.message.slice(0, 300)}`, {
      level: 'error',
      tags: { 'engine.kind': report.kind, 'engine.exit_code': report.exitCode, 'gpu.name': report.gpu, 'gpu.vram_gb': report.vramGb },
      contexts: { engine: { log: report.logTail.join('\n').slice(-12000) } },
      fingerprint: ['jaris-engine-failure', report.kind, report.exitCode]
    })
  } catch {
    /* un rapport qui ne part pas ne doit rien casser */
  }
}

export function errorReportsRunning(): boolean {
  return started
}
