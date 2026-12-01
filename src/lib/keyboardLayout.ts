import type { LayoutLookup } from '../../shared/shortcuts'

/**
 * Étape 547 (audit) : la disposition du clavier de Windows (AZERTY, QWERTZ…), lue par Chromium. Relue à chaque
 * enregistrement d'un raccourci et quand la fenêtre revient au premier plan (Léo peut changer de clavier entre-temps).
 */
interface KeyboardLayoutApi {
  getLayoutMap?: () => Promise<{ get(code: string): string | undefined }>
}

let layout: { get(code: string): string | undefined } | null = null

export function refreshKeyboardLayout(): void {
  const keyboard = (navigator as Navigator & { keyboard?: KeyboardLayoutApi }).keyboard
  void keyboard
    ?.getLayoutMap?.()
    .then((map) => {
      layout = map
    })
    .catch(() => {})
}

export const keyboardLayout: LayoutLookup = (code) => layout?.get(code)
