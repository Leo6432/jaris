/**
 * Étape 588 — la souris de Jaris pendant qu'il pilote l'écran (comme celle de Skydive et de Freefall) et les
 * garde-fous qui vont avec. Comme pilotWindows.ts : les fenêtres appartiennent à main.ts (pilotCursor.ts), qui
 * enregistre ici ses gestes ; computerUse.ts ne fait que les demander. Sans gestes enregistrés (tests), la souris ne
 * s'affiche pas, et une action qui demande l'accord est REFUSÉE : jamais un envoi faute de réponse.
 */
export interface PilotCompanionHooks {
  /** La flèche glisse jusqu'à ce point de l'écran (pixels réels si `physical`) ; résolu une fois arrivée. */
  pointAt: (x: number, y: number, physical: boolean) => Promise<void>
  /** Une question « Oui / Non » dans le widget (en haut de l'écran s'il n'est pas affiché) ; `true` seulement sur un « Oui » de Léo. */
  confirm: (question: string, yes: string, no: string, signal?: AbortSignal) => Promise<boolean>
  /** Début et fin d'une tâche : la souris apparaît, Échap deux fois arrête tout (`onStop`) ; puis tout disparaît. */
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

/** Fenêtre de la question : assez large pour une question sur deux lignes et ses deux boutons. */
export const CONFIRM_WIDTH = 380
export const CONFIRM_HEIGHT = 112
/** Écart entre le bas du widget et la question. */
const CONFIRM_GAP = 6

interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Où mettre la question (Léo : « la popup en haut, sur le widget ») : centrée juste sous le widget s'il est à
 * l'écran, sinon en haut au centre de l'écran (là où le widget se trouve d'habitude) ; toujours dans la zone visible.
 */
export function placeConfirm(widget: Box | null, area: Box): { x: number; y: number } {
  const centerX = widget ? widget.x + widget.width / 2 : area.x + area.width / 2
  const top = widget ? widget.y + widget.height + CONFIRM_GAP : area.y + CONFIRM_GAP
  const x = Math.min(Math.max(Math.round(centerX - CONFIRM_WIDTH / 2), area.x), area.x + area.width - CONFIRM_WIDTH)
  const y = Math.min(Math.max(Math.round(top), area.y), area.y + area.height - CONFIRM_HEIGHT)
  return { x, y }
}
