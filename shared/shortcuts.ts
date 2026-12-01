/**
 * Étape 542 (Léo : « dans les options, Déclencher l'écoute, pouvoir choisir le raccourci… juste ça enregistre, on fait le
 * raccourci qu'on veut et c'est bon ») : les raccourcis réglables de Jaris, au format des « accelerators » d'Electron
 * (`Control+Alt+J`). Partagé entre l'écran (l'enregistreur d'Options) et le main (globalShortcut).
 *
 * - « Parler à Jaris » : la touche + du pavé numérique tant que rien n'est changé (Léo : « enlève la ligne Touche + du
 *   pavé numérique, on a mis Parler à Jaris » ; par défaut « + du pavé numérique ») ; peut être changé ou retiré.
 * - « Montrer à Jaris » (entourer une zone de l'écran) : aucun au départ (choix de Léo : pas de raccourci par défaut).
 */

export const DEFAULT_TALK_SHORTCUT = 'numadd'

export type ShortcutKind = 'talk' | 'show'

const MODIFIERS = ['Control', 'Alt', 'Shift', 'Super'] as const
type Modifier = (typeof MODIFIERS)[number]

/** Touches acceptées après les modificateurs, par leur `KeyboardEvent.code` (indépendant de la disposition du clavier pour les chiffres et le pavé). */
const NAMED_CODES: Record<string, string> = {
  Space: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  Delete: 'Delete',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec'
}

function keyFromCode(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return letter[1]
  const digit = /^Digit([0-9])$/.exec(code)
  if (digit) return digit[1]
  const numpad = /^Numpad([0-9])$/.exec(code)
  if (numpad) return `num${numpad[1]}`
  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code)
  if (fn) return `F${fn[1]}`
  return NAMED_CODES[code] ?? null
}

/** Une touche qui peut servir seule (sans Ctrl, Alt…) : elle ne gêne pas la frappe d'un texte. */
function standalone(key: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key) || key.startsWith('num')
}

/**
 * Étape 547 (audit) : la lettre que porte une touche dans la disposition du clavier (`navigator.keyboard.getLayoutMap`).
 * `KeyboardEvent.code` donne la POSITION d'une touche sur un clavier QWERTY : sur un clavier AZERTY, appuyer sur A
 * enregistrait « Q », et M (code `Semicolon`) ne s'enregistrait pas du tout — alors que Windows, lui, réserve la LETTRE.
 * Absente (lecture impossible) : la position, comme avant.
 */
export type LayoutLookup = (code: string) => string | undefined

function layoutLetter(code: string, layout: LayoutLookup | undefined): string | null {
  const letter = layout?.(code)
  return letter && /^[a-z]$/i.test(letter) ? letter.toUpperCase() : null
}

export interface KeyPress {
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/**
 * Le raccourci correspondant à une pression de touches, ou `null` tant qu'il n'est pas complet (seulement Ctrl ou Maj
 * enfoncé) ou s'il gênerait la frappe (une lettre seule, Maj + lettre). Une lettre seule volée à toutes les
 * applications rendrait le PC inutilisable.
 */
export function acceleratorFromKeys(press: KeyPress, layout?: LayoutLookup): string | null {
  const key = layoutLetter(press.code, layout) ?? keyFromCode(press.code)
  if (!key) return null
  const modifiers: Modifier[] = []
  if (press.ctrlKey) modifiers.push('Control')
  if (press.altKey) modifiers.push('Alt')
  if (press.shiftKey) modifiers.push('Shift')
  if (press.metaKey) modifiers.push('Super')
  const strong = modifiers.some((m) => m !== 'Shift')
  if (!strong && !standalone(key)) return null
  return [...modifiers, key].join('+')
}

/** Un raccourci relu du profil ou reçu de l'écran : remis en forme, ou `null` s'il n'a pas une forme valide. */
export function parseAccelerator(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40) return null
  const parts = value.split('+')
  const key = parts.pop()
  if (!key || !keyFromCode(codeForKey(key))) return null
  const modifiers = parts as string[]
  if (new Set(modifiers).size !== modifiers.length || !modifiers.every((m) => (MODIFIERS as readonly string[]).includes(m))) return null
  const ordered = MODIFIERS.filter((m) => modifiers.includes(m))
  const strong = ordered.some((m) => m !== 'Shift')
  if (!strong && !standalone(key)) return null
  return [...ordered, key].join('+')
}

/** Le `code` d'une touche écrite dans un raccourci (pour revérifier qu'elle est dans la liste acceptée). */
function codeForKey(key: string): string {
  if (/^[A-Z]$/.test(key)) return `Key${key}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  const numpad = /^num([0-9])$/.exec(key)
  if (numpad) return `Numpad${numpad[1]}`
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key
  return Object.entries(NAMED_CODES).find(([, name]) => name === key)?.[0] ?? ''
}

/** Les noms affichés des touches qui changent avec la langue (Maj/Shift…), fournis par l'écran. */
export interface ShortcutNames {
  ctrl: string
  shift: string
  numpad: string
  space: string
}

/** « Ctrl+Maj+E », « Ctrl+Alt+J », « Win+num5 » → lisible : le pavé numérique est nommé. */
export function shortcutLabel(accelerator: string, names: ShortcutNames): string {
  return accelerator
    .split('+')
    .map((part) => {
      if (part === 'Control') return names.ctrl
      if (part === 'Shift') return names.shift
      if (part === 'Super') return 'Win'
      if (part === 'Space') return names.space
      const numpad = /^num(.+)$/.exec(part)
      if (numpad) {
        const symbol = { add: '+', sub: '−', mult: '×', div: '÷', dec: ',' }[numpad[1]] ?? numpad[1]
        return `${symbol} (${names.numpad})`
      }
      return part
    })
    .join('+')
}

/**
 * Le raccourci « Parler à Jaris » en vigueur : celui choisi, aucun si retiré, la touche + du pavé numérique sinon. Un
 * profil qui avait décoché l'ancienne ligne « touche + » sans jamais choisir de raccourci reste sans raccourci. Seule
 * source de cette règle (main, écran de Jaris ET Options).
 */
export function effectiveTalkShortcut(
  profile: { talkShortcut?: string | null; activationKeyEnabled?: boolean } | null | undefined
): string | null {
  if (!profile) return DEFAULT_TALK_SHORTCUT
  if (profile.talkShortcut === undefined) return profile.activationKeyEnabled === false ? null : DEFAULT_TALK_SHORTCUT
  return parseAccelerator(profile.talkShortcut)
}

/** Le raccourci « Montrer à Jaris » en vigueur : aucun tant que Léo n'en a pas choisi un. */
export function effectiveShowShortcut(profile: { showShortcut?: string | null } | null | undefined): string | null {
  return parseAccelerator(profile?.showShortcut ?? null)
}
