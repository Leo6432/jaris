import { useState, type CSSProperties } from 'react'
import type { ContextUsage } from '../../shared/ipc'
import type { MessageKey } from '../../shared/i18n'
import { formatContext } from '../../shared/modelContexts'
import { OPEN_CONTEXT_SETTINGS, formatTokens, useContextSettings } from '@/lib/contextSettings'
import { formatModelName } from '@/lib/formatModelName'
import { usePickerPanel } from '@/lib/usePickerPanel'
import { formatPercent, t } from '@/lib/i18n'

/**
 * Étape 609 (Léo : « ajoute un truc pour voir le contexte, comme Claude ») : un anneau à côté du choix de modèle, qui se
 * remplit avec la conversation ; un clic montre ce qui prend la place. Remplace le compteur retiré à l'étape 301, à sa
 * demande. L'état n'est gardé nulle part : `usage` vient du dernier message affiché, il change donc toujours avec le fil.
 */
interface Props {
  /** Chat ; `app` : application du mode Code ; `agent` : travail sur un dépôt ou un dossier. Chacun a sa limite. */
  mode: 'chat' | 'app' | 'agent'
  usage: ContextUsage | null
}

const PARTS: { key: keyof ContextUsage['parts']; label: MessageKey }[] = [
  { key: 'instructions', label: 'context.part.instructions' },
  { key: 'conversation', label: 'context.part.conversation' },
  { key: 'documents', label: 'context.part.documents' },
  { key: 'reply', label: 'context.part.reply' }
]
/** Presque plein : l'anneau passe en ambre. */
const NEARLY_FULL = 0.8
const RADIUS = 7
const CIRCLE = 2 * Math.PI * RADIUS

export default function ContextGauge({ mode, usage }: Props): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const { settings, reload } = useContextSettings()
  const { rootRef, panelRef, panelStyle } = usePickerPanel(open, setOpen, [settings, usage])

  const model = usage?.model ?? (mode === 'chat' ? settings?.chatModel : settings?.codeModel)
  const entry = settings?.models.find((candidate) => candidate.model === model)
  const limit = entry?.limits[mode]
  // Un long document peut dépasser la taille automatique : la fenêtre ouverte pour lui devient alors la limite montrée.
  const max = usage && (limit === undefined || (usage.used > limit && entry?.chosen === null)) ? usage.window : limit
  if (!model || !max) return null

  const used = usage?.used ?? 0
  const share = Math.min(1, used / max)
  // « 0 % » avec quelque chose dedans serait faux.
  const shown = formatPercent(used > 0 ? Math.max(0.01, Math.round(share * 100) / 100) : 0)
  const parts = PARTS.map((part) => ({ ...part, tokens: usage?.parts[part.key] ?? 0 })).filter((part) => part.tokens > 0)

  return (
    <div className="effort-picker context-gauge" ref={rootRef}>
      <button
        type="button"
        className={`effort-picker__trigger context-gauge__trigger${open ? ' effort-picker__trigger--open' : ''}`}
        onClick={() => {
          if (!open) reload()
          setOpen(!open)
        }}
        title={t('context.gauge', { percent: shown })}
        aria-label={t('context.gauge', { percent: shown })}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg className={`context-gauge__ring${share >= NEARLY_FULL ? ' context-gauge__ring--high' : ''}`} viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
          <circle cx="9" cy="9" r={RADIUS} />
          {used > 0 && <circle className="context-gauge__fill" cx="9" cy="9" r={RADIUS} strokeDasharray={`${Math.max(share, 0.03) * CIRCLE} ${CIRCLE}`} />}
        </svg>
        <span className="context-gauge__percent">{shown}</span>
      </button>

      {open && (
        <div ref={panelRef} className="effort-picker__panel context-gauge__panel" role="dialog" aria-label={t('context.title')} style={panelStyle}>
          <div className="context-gauge__head">
            <span className="context-gauge__title">{t('context.title')}</span>
            <span className="context-gauge__model">{formatModelName(model, { quant: false })}</span>
          </div>
          <div className="context-gauge__numbers">
            <span>
              <strong>{formatTokens(used)}</strong> / {formatContext(max)}
            </span>
            <span className={share >= NEARLY_FULL ? 'context-gauge__share context-gauge__share--high' : 'context-gauge__share'}>{shown}</span>
          </div>
          <div className="context-gauge__bar" aria-hidden="true">
            {parts.map((part) => (
              <span key={part.key} className={`context-gauge__segment context-gauge__color--${part.key}`} style={{ '--share': Math.min(1, part.tokens / Math.max(max, used)) } as CSSProperties} />
            ))}
          </div>
          {parts.length > 0 ? (
            <ul className="context-gauge__parts">
              {parts.map((part) => (
                <li key={part.key}>
                  <span className={`context-gauge__dot context-gauge__color--${part.key}`} aria-hidden="true" />
                  <span>{t(part.label)}</span>
                  <span className="context-gauge__tokens">{formatTokens(part.tokens)}</span>
                </li>
              ))}
              <li>
                <span className="context-gauge__dot" aria-hidden="true" />
                <span>{t('context.part.free')}</span>
                <span className="context-gauge__tokens">{formatTokens(Math.max(0, max - used))}</span>
              </li>
            </ul>
          ) : (
            <p className="context-gauge__note">{t('context.pending')}</p>
          )}
          {mode !== 'app' && <p className="context-gauge__note">{t('context.full')}</p>}
          <button
            type="button"
            className="context-gauge__adjust"
            onClick={() => {
              setOpen(false)
              window.dispatchEvent(new CustomEvent(OPEN_CONTEXT_SETTINGS))
            }}
          >
            {t('context.adjust')}
          </button>
        </div>
      )}
    </div>
  )
}
