import { useEffect, useState } from 'react'
import type { CatalogModel, ModelCatalog, ModelRole } from '../../shared/ipc'
import type { MessageKey } from '../../shared/i18n'
import { formatModelName } from '../lib/formatModelName'
import { formatDecimal, t } from '@/lib/i18n'
import { ipcErrorMessage } from '@/lib/ipcError'

/**
 * Étape 587 (un utilisateur : « est-il possible d'ajouter le libre choix du modèle ? je voudrais utiliser Qwen » ; Léo :
 * « à la place de Le plus rapide / Équilibré / Le plus de modèles, mets juste Recommandé ou Personnalisé », puis « tout
 * le catalogue, avec un petit badge pour ceux qui peuvent tourner sur son PC, mais il peut même les trop gros »).
 * Recommandé : Jaris choisit (l'ancien Équilibré). Personnalisé : un modèle par rôle, parmi TOUT le catalogue de Jaris
 * (Vision : ceux qui lisent les images), chacun avec ce qu'il donne sur CE PC. Même composant à l'installation
 * (CapacityScan) et dans Options → Modèles ; `onChanged` relit les modèles prévus.
 */
const ROLES: { key: ModelRole; label: MessageKey }[] = [
  { key: 'flash', label: 'role.flash' },
  { key: 'medium', label: 'role.medium' },
  { key: 'large', label: 'role.large' },
  { key: 'vision', label: 'role.vision' },
  { key: 'code', label: 'app.mode.code' }
]

const FIT_LABEL: Record<CatalogModel['fit'], MessageKey> = { gpu: 'models.fit.gpu', ram: 'models.fit.ram', none: 'models.fit.none' }

const FITS: CatalogModel['fit'][] = ['gpu', 'ram', 'none']

function optionLabel(entry: CatalogModel): string {
  return `${formatModelName(entry.model)} · ${t('unit.gb', { value: formatDecimal(entry.needGb) })}`
}

export default function ModelSelection({ onChanged }: { onChanged?: () => void }): JSX.Element {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    // Tolérant comme l'ancien choix de mémoire : un pont sans ce canal (faux pont de test) n'empêche rien d'autre.
    Promise.resolve()
      .then(() => window.jaris.getModelCatalog())
      .then((next) => alive && next && setCatalog(next))
      .catch((err: unknown) => alive && setError(ipcErrorMessage(err)))
    return () => {
      alive = false
    }
  }, [])

  const save = (choice: ModelCatalog['choice'], custom: ModelCatalog['custom']): void => {
    if (!catalog || saving) return
    const previous = catalog
    setCatalog({ ...catalog, choice, custom })
    setSaving(true)
    setError(null)
    window.jaris
      .setModelSelection(choice, custom)
      .then((next) => {
        setCatalog(next)
        onChanged?.()
      })
      .catch((err: unknown) => {
        setCatalog(previous)
        setError(ipcErrorMessage(err))
      })
      .finally(() => setSaving(false))
  }

  const choice = catalog?.choice ?? 'recommended'

  return (
    <section className="memory-mode model-selection" aria-labelledby="model-selection-title">
      <h3 id="model-selection-title" className="memory-mode__title">
        {t('models.choice.title')}
      </h3>
      <div className="memory-mode__options" role="radiogroup" aria-labelledby="model-selection-title">
        {(['recommended', 'custom'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={choice === id}
            disabled={catalog === null}
            className={`memory-mode__option${choice === id ? ' memory-mode__option--selected' : ''}`}
            onClick={() => id !== choice && catalog && save(id, catalog.custom)}
          >
            <span className="memory-mode__name">{t(id === 'recommended' ? 'models.choice.recommended' : 'models.choice.custom')}</span>
          </button>
        ))}
      </div>

      {catalog && choice === 'custom' && (
        <div className="model-selection__roles">
          {ROLES.map(({ key, label }) => {
            const options = catalog.models.filter((m) => key !== 'vision' || m.readsImages)
            const chosen = catalog.custom[key] ?? ''
            const entry = options.find((m) => m.model === chosen) ?? options.find((m) => m.model === catalog.recommended[key])
            return (
              <label key={key} className="model-selection__role">
                <span className="model-selection__role-name">{t(label)}</span>
                <select
                  className="model-selection__select"
                  value={chosen}
                  disabled={saving}
                  onChange={(event) => {
                    const custom = { ...catalog.custom }
                    if (event.target.value) custom[key] = event.target.value
                    else delete custom[key]
                    save('custom', custom)
                  }}
                >
                  <option value="">{t('models.choice.auto', { model: formatModelName(catalog.recommended[key]) })}</option>
                  {FITS.map((fit) => {
                    const group = options.filter((m) => m.fit === fit)
                    return group.length === 0 ? null : (
                      <optgroup key={fit} label={t(FIT_LABEL[fit])}>
                        {group.map((m) => (
                          <option key={m.model} value={m.model}>
                            {optionLabel(m)}
                          </option>
                        ))}
                      </optgroup>
                    )
                  })}
                </select>
                {entry && <span className={`model-selection__badge model-selection__badge--${entry.fit}`}>{t(FIT_LABEL[entry.fit])}</span>}
              </label>
            )
          })}
        </div>
      )}

      {error && (
        <p className="memory-mode__error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
