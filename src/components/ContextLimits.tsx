import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { ContextStepChoice, ModelContextSetting } from '../../shared/ipc'
import { formatContext } from '../../shared/modelContexts'
import { useContextSettings } from '@/lib/contextSettings'
import { formatModelName } from '@/lib/formatModelName'
import { ipcErrorMessage } from '@/lib/ipcError'
import { formatDecimal, t } from '@/lib/i18n'

/**
 * Étape 609 (Léo : « dans paramètres, choisir le contexte max de chaque modèle, mais fais un truc stylé, et ça doit voir le
 * matériel de l'utilisateur ») : une barre par taille de contexte, haute comme la mémoire qu'elle demande — verte tant
 * qu'elle tient sur la carte graphique (le trait), ambre quand elle déborde sur la RAM. Une taille que CE PC ne peut pas
 * tenir n'est jamais proposée : une seule ligne dit ce qui manque.
 */
/** Insécable : « 98,8 » et « Go » ne se séparent jamais d'une ligne à l'autre. */
const gb = (value: number): string => t('unit.gb', { value: formatDecimal(value) }).replace(/ /g, '\u00a0')

function ModelRow({ entry, gpuGb, busy, onChoose }: { entry: ModelContextSetting; gpuGb: number; busy: boolean; onChoose: (tokens: number | null) => void }): JSX.Element {
  const usable = entry.steps.filter((step) => step.tokens <= entry.largest)
  const locked = entry.steps.slice(usable.length)
  const current = entry.chosen ?? entry.automatic
  const index = Math.max(0, usable.findIndex((step) => step.tokens === current))
  const selected = usable[index]
  const name = formatModelName(entry.model, { quant: false })
  const tallest = Math.max(...usable.map((step) => step.gb), gpuGb)
  const height = (step: ContextStepChoice): number => step.gb / tallest
  const choose = (step: ContextStepChoice): void => onChoose(step.tokens === entry.automatic ? null : step.tokens)

  const onKey = (event: React.KeyboardEvent): void => {
    const move = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0
    const next = usable[index + move]
    if (!move) return
    event.preventDefault()
    if (next && !busy) choose(next)
  }

  return (
    <li className="context-limits__model">
      <div className="context-limits__head">
        <div className="context-limits__names">
          <span className="context-limits__name">{name}</span>
          {entry.usedIn.length > 0 && <span className="context-limits__roles">{entry.usedIn.join(' · ')}</span>}
        </div>
        <div className="context-limits__value">
          {entry.chosen !== null && (
            <button type="button" className="context-limits__auto" disabled={busy} onClick={() => onChoose(null)}>
              {t('context.settings.backToAuto')}
            </button>
          )}
          <span className="context-limits__tokens">{formatContext(selected.tokens)}</span>
          <span className={`context-limits__gb context-limits__gb--${selected.fit}`}>{gb(selected.gb)}</span>
        </div>
      </div>
      <div
        className="context-limits__bars"
        role="slider"
        tabIndex={0}
        aria-label={t('context.settings.model', { model: name })}
        aria-valuemin={0}
        aria-valuemax={usable.length - 1}
        aria-valuenow={index}
        aria-valuetext={`${formatContext(selected.tokens)}, ${gb(selected.gb)}`}
        onKeyDown={onKey}
        style={{ '--card': gpuGb > 0 ? gpuGb / tallest : 0 } as CSSProperties}
      >
        {usable.map((step, i) => (
          <button
            key={step.tokens}
            type="button"
            tabIndex={-1}
            disabled={busy}
            className={`context-limits__step context-limits__step--${step.fit}${i <= index ? ' context-limits__step--in' : ''}${i === index ? ' context-limits__step--current' : ''}`}
            onClick={() => choose(step)}
            aria-label={`${formatContext(step.tokens)}, ${gb(step.gb)}`}
          >
            <span className="context-limits__step-gb">
              {/* Fenêtre étroite : le nombre seul (index.css), l'unité reste écrite au-dessus et dans la légende. */}
              <span className="context-limits__step-full">{gb(step.gb)}</span>
              <span className="context-limits__step-short">{formatDecimal(step.gb)}</span>
            </span>
            <span className="context-limits__well">
              <span className="context-limits__bar" style={{ '--height': height(step) } as CSSProperties} />
            </span>
            <span className="context-limits__step-tokens">{formatContext(step.tokens)}</span>
            <span className="context-limits__step-auto">{step.tokens === entry.automatic ? t('picker.auto') : ''}</span>
          </button>
        ))}
        {gpuGb > 0 && <span className="context-limits__card" aria-hidden="true" />}
      </div>
      {locked.length > 0 && (
        <p className="context-limits__locked">
          {t('context.settings.locked', { size: formatContext(locked[locked.length - 1].tokens), memory: gb(locked[locked.length - 1].gb) })}
        </p>
      )}
    </li>
  )
}

export default function ContextLimits({ reveal = false }: { reveal?: boolean }): JSX.Element | null {
  const { settings, setSettings } = useContextSettings()
  const [saving, setSaving] = useState(false)
  const [others, setOthers] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  // Ouvert depuis la jauge : on arrive directement ici, pas en haut de la page.
  const ready = settings !== null
  useEffect(() => {
    if (reveal && ready) rootRef.current?.scrollIntoView({ block: 'start' })
  }, [reveal, ready])

  if (!settings) return null

  const choose = (model: string, tokens: number | null): void => {
    if (saving) return
    const previous = settings
    // Réponse immédiate : la barre suit le clic, le main confirme (ou l'ancien réglage revient).
    setSettings({ ...settings, models: settings.models.map((entry) => (entry.model === model ? { ...entry, chosen: tokens } : entry)) })
    setSaving(true)
    setError(null)
    window.jaris
      .setContextMax(model, tokens)
      .then(setSettings)
      .catch((err: unknown) => {
        setSettings(previous)
        setError(ipcErrorMessage(err))
      })
      .finally(() => setSaving(false))
  }

  const inUse = settings.models.filter((entry) => entry.usedIn.length > 0)
  const rest = settings.models.filter((entry) => entry.usedIn.length === 0)

  return (
    <div className="context-limits" ref={rootRef}>
      <div className="context-limits__legend">
        {settings.gpuGb > 0 && (
          <span>
            <i className="context-limits__swatch context-limits__swatch--gpu" aria-hidden="true" />
            {t('models.fit.gpu')}
          </span>
        )}
        <span>
          <i className="context-limits__swatch context-limits__swatch--ram" aria-hidden="true" />
          {t('models.fit.ram')}
        </span>
        {settings.gpuGb > 0 && (
          <span>
            <i className="context-limits__swatch context-limits__swatch--card" aria-hidden="true" />
            {t('context.settings.card', { memory: gb(settings.gpuGb) })}
          </span>
        )}
      </div>
      <ul className="context-limits__models">
        {(others ? [...inUse, ...rest] : inUse).map((entry) => (
          <ModelRow key={entry.model} entry={entry} gpuGb={settings.gpuGb} busy={saving} onChoose={(tokens) => choose(entry.model, tokens)} />
        ))}
      </ul>
      {error && (
        <p className="memory-mode__error" role="alert">
          {error}
        </p>
      )}
      {rest.length > 0 && (
        <button type="button" className="options-menu__action context-limits__more" aria-expanded={others} onClick={() => setOthers(!others)}>
          {t(others ? 'context.settings.hideOthers' : 'context.settings.others')}
        </button>
      )}
    </div>
  )
}
