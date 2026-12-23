import { useCallback, useEffect, useState } from 'react'
import type { ContextSettings } from '../../shared/ipc'
import { formatDecimal } from './i18n'

/** La jauge demande à App d'ouvrir Options → Modèles, sur le réglage du contexte. */
export const OPEN_CONTEXT_SETTINGS = 'jaris:open-context-settings'

/** Des tokens en « 850 », « 12,4k » ou « 61k » : 1k = 1 024, comme les tailles proposées (32 768 = « 32k »). */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return formatDecimal(tokens, 0)
  const thousands = tokens / 1024
  return `${thousands < 100 ? formatDecimal(thousands) : formatDecimal(thousands, 0)}k`
}

/** Les contextes permis sur ce PC, relus quand un choix de modèle ou de contexte change (`null` : pas encore lus). */
export function useContextSettings(): { settings: ContextSettings | null; setSettings: (next: ContextSettings) => void; reload: () => void } {
  const [settings, setSettings] = useState<ContextSettings | null>(null)
  const reload = useCallback(() => {
    // Tolérant : un pont sans ce canal n'empêche rien d'autre à l'écran.
    void Promise.resolve()
      .then(() => window.jaris.getContextSettings())
      .then((next) => next && setSettings(next))
      .catch(() => {})
  }, [])
  useEffect(() => {
    reload()
    return window.jaris.onModelChoiceChanged?.(reload)
  }, [reload])
  return { settings, setSettings, reload }
}
