/**
 * Étape 588 — l'orbe-souris de Jaris pendant qu'il pilote l'écran (comme le compagnon de Skydive et de Freefall) et
 * les garde-fous qui vont avec. Comme pilotWindows.ts : les fenêtres appartiennent à main.ts (pilotCursor.ts), qui
 * enregistre ici ses gestes ; computerUse.ts ne fait que les demander. Sans gestes enregistrés (tests), l'orbe ne
 * s'affiche pas, et une action qui demande l'accord est REFUSÉE : jamais un envoi faute de réponse.
 */
export interface PilotCompanionHooks {
  /** L'orbe glisse jusqu'à ce point de l'écran (pixels réels si `physical`) ; résolu une fois arrivée. */
  pointAt: (x: number, y: number, physical: boolean) => Promise<void>
  /** Une bulle « Oui / Non » à côté de l'orbe ; `true` seulement sur un « Oui » de Léo. */
  confirm: (question: string, yes: string, no: string, signal?: AbortSignal) => Promise<boolean>
  /** Début et fin d'une tâche : l'orbe apparaît, Échap deux fois arrête tout (`onStop`) ; puis tout disparaît. */
  begin: (onStop: () => void) => void
  end: () => void
  /** Secondes depuis le dernier geste au clavier ou à la souris sur le PC (de Léo ou de Jaris), `null` si inconnu. */
  idleSeconds: () => number | null
  /** Un geste de Jaris lui-même (touche Échap comprise) : ne doit pas compter comme l'Échap de Léo. */
  ownInput: <T>(gesture: () => Promise<T>) => Promise<T>
}

let hooks: PilotCompanionHooks | null = null

export function setPilotCompanionHooks(next: PilotCompanionHooks | null): void {
  hooks = next
}

export function pilotCompanion(): PilotCompanionHooks | null {
  return hooks
}

/**
 * Léo a repris la main : un geste à lui (souris, clavier) depuis la dernière action de Jaris. `idle` = secondes sans
 * geste sur le PC ; `sinceOwnMs` = temps écoulé depuis la dernière action de Jaris (ou le début de la tâche). Marge
 * d'une seconde et demie : Windows compte l'inactivité à la seconde près.
 */
export function userTookOver(idle: number | null, sinceOwnMs: number): boolean {
  if (idle === null) return false
  return idle + 1.5 < sinceOwnMs / 1000
}
