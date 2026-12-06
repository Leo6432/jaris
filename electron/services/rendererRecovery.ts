/**
 * Étape 565 (Léo : « quand je clique de partout, ça bloque ou ça fait écran noir », puis un rapport Sentry « fatal,
 * renderer, exit.reason = crashed » sur sa machine, version Store) : la page de Jaris (le processus « renderer » de
 * Chromium) plantait, et rien ne la relançait — la fenêtre restait noire jusqu'à ce que Léo ferme Jaris.
 *
 * Ici : une page de Jaris qui plante est rechargée aussitôt (ses données sont sur le disque : conversations, profil).
 * Trois plantages en une minute = on arrête de recharger (une boucle sans fin n'aide personne) et Léo est prévenu.
 * Chaque plantage est noté avec ce qui aide à trouver la cause sans rien de privé : la raison donnée par Chromium, le
 * code de sortie de Windows (en hexadécimal, comme dans la documentation de Microsoft) et l'écran qui était ouvert.
 * L'extrait de mémoire du plantage, lui, n'est jamais envoyé (errorReports.ts) : il peut contenir une conversation.
 */

export interface RendererGoneDetails {
  reason: string
  exitCode: number
}

export type RecoveryOutcome = 'ignored' | 'reloaded' | 'gave-up'

/** Au-delà de RELOAD_LIMIT plantages dans RELOAD_WINDOW_MS, la page n'est plus rechargée. */
export const RELOAD_LIMIT = 3
export const RELOAD_WINDOW_MS = 60_000

/** Raisons de Chromium qui ne sont pas un plantage (une page fermée normalement, ou volontairement). */
const NOT_A_CRASH = new Set(['clean-exit'])

/**
 * Le code de sortie tel que Windows l'écrit : -1073741819 → « 0xC0000005 » (accès mémoire interdit), -536870904 →
 * « 0xE0000008 » (mémoire épuisée). Un petit code positif reste en décimal.
 */
export function exitCodeLabel(exitCode: number): string {
  if (!Number.isFinite(exitCode)) return String(exitCode)
  if (exitCode >= 0 && exitCode < 256) return String(exitCode)
  return `0x${(exitCode >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
}

export interface RendererRecoveryDeps {
  now: () => number
  reload: () => void
  /** Noté à chaque plantage (journal, rapport d'erreurs si Léo l'a accepté). */
  report: (info: { reason: string; exitCode: string; outcome: RecoveryOutcome }) => void
  /** Plantages à répétition : Léo est prévenu (la page n'est plus rechargée). */
  giveUp: () => void
}

/** Le gardien d'UNE page : appelé à chaque `render-process-gone` de cette page. */
export function createRendererRecovery(deps: RendererRecoveryDeps): (details: RendererGoneDetails) => RecoveryOutcome {
  let recent: number[] = []
  let gaveUp = false
  return (details) => {
    if (NOT_A_CRASH.has(details.reason)) return 'ignored'
    const now = deps.now()
    recent = [...recent.filter((at) => now - at < RELOAD_WINDOW_MS), now]
    const outcome: RecoveryOutcome = gaveUp || recent.length > RELOAD_LIMIT ? 'gave-up' : 'reloaded'
    deps.report({ reason: details.reason, exitCode: exitCodeLabel(details.exitCode), outcome })
    if (outcome === 'reloaded') {
      deps.reload()
    } else if (!gaveUp) {
      gaveUp = true
      deps.giveUp()
    }
    return outcome
  }
}
