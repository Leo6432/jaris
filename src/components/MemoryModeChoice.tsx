import { useEffect, useState } from 'react'
import type { MemoryMode } from '../../shared/ipc'
import type { MessageKey } from '../../shared/i18n'
import { t } from '@/lib/i18n'
import { ipcErrorMessage } from '@/lib/ipcError'

const MEMORY_MODES: readonly MemoryMode[] = ['fast', 'balanced', 'models']
const LABEL: Record<MemoryMode, MessageKey> = { fast: 'memory.fast', balanced: 'memory.balanced', models: 'memory.models' }

/**
 * Étape 534 (Léo : « choisir la RAM à ajouter, ou juste 100 % VRAM pour être plus rapide, ou plus lent mais plus de
 * modèles », puis « à l'installation il doit demander ») : trois choix, gardés dans le profil (`memoryMode`) et lus
 * par le choix des modèles (computeModelPicks). Le même composant à l'installation (CapacityScan) et dans Options →
 * Modèles. `onChanged` relit les modèles prévus, qui changent avec ce réglage. Léo : pas de petits textes
 * d'explication (« Le plus rapide » = carte graphique seule ; « Équilibré » = Faible et Moyen sur la carte, Élevé,
 * Vision et Code peuvent déborder sur la RAM ; « Le plus de modèles » = carte + RAM pour tous les rôles).
 */
export default function MemoryModeChoice({
  onChanged,
  sameModes
}: {
  onChanged?: () => void
  /** Étape 537 : les choix qui donnent les mêmes modèles sur ce PC (MyModelPicks.sameMemoryModes). */
  sameModes?: MemoryMode[][]
}): JSX.Element {
  const [mode, setMode] = useState<MemoryMode | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    // Tolérant comme ErrorReportsPrompt : un pont sans getProfile (ancien preload, faux pont de test) ne fait jamais
    // tomber l'écran d'installation — Équilibré, le comportement par défaut.
    Promise.resolve()
      .then(() => window.jaris.getProfile())
      .then((profile) => alive && setMode(profile?.memoryMode ?? 'balanced'))
      .catch(() => alive && setMode('balanced'))
    return () => {
      alive = false
    }
  }, [])

  const choose = (next: MemoryMode): void => {
    if (next === mode || saving) return
    const previous = mode
    setMode(next)
    setSaving(true)
    setError(null)
    window.jaris
      .patchProfile({ memoryMode: next })
      .then(() => onChanged?.())
      .catch((err: unknown) => {
        setMode(previous)
        setError(ipcErrorMessage(err))
      })
      .finally(() => setSaving(false))
  }

  return (
    <section className="memory-mode" aria-labelledby="memory-mode-title">
      <h3 id="memory-mode-title" className="memory-mode__title">
        {t('memory.title')}
      </h3>
      <div className="memory-mode__options" role="radiogroup" aria-labelledby="memory-mode-title">
        {MEMORY_MODES.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={mode === id}
            disabled={mode === null}
            className={`memory-mode__option${mode === id ? ' memory-mode__option--selected' : ''}`}
            onClick={() => choose(id)}
          >
            <span className="memory-mode__name">{t(LABEL[id])}</span>
          </button>
        ))}
      </div>
      {sameLines(sameModes).map((line) => (
        <p key={line} className="memory-mode__same">
          {line}
        </p>
      ))}
      {error && (
        <p className="memory-mode__error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

/** Étape 537 : « les 3 choix… » ou « « A » et « B »… », dans l'ordre des boutons. */
function sameLines(groups: MemoryMode[][] | undefined): string[] {
  return (groups ?? []).map((group) =>
    group.length >= MEMORY_MODES.length
      ? t('memory.sameAll')
      : t('memory.samePair', { a: t(LABEL[group[0]]), b: t(LABEL[group[1]]) })
  )
}
