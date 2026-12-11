import { useState } from 'react'
import { usePickerPanel } from '@/lib/usePickerPanel'
import { t } from '@/lib/i18n'
import { IMAGE_FORMATS, imageFormatSpec, type ImageFormat } from '../../shared/imageModel'
import type { MessageKey } from '../../shared/i18n'

/**
 * Étape 577 (Léo, captures de Gemini : « améliore le design d'image un peu comme Gemini ») : le bouton « Format » du
 * champ — carré, portrait, paysage, et leurs versions allongées. Même panneau que les autres sélecteurs du champ
 * (classes `effort-picker__*`, placement par usePickerPanel).
 */
const FORMAT_NAMES: Record<ImageFormat, MessageKey> = {
  square: 'image.format.square',
  portrait: 'image.format.portrait',
  landscape: 'image.format.landscape',
  tall: 'image.format.tall',
  wide: 'image.format.wide'
}

/** Un petit rectangle aux proportions du format : se lit sans texte. */
export function FormatShape({ format }: { format: ImageFormat }): JSX.Element {
  const spec = imageFormatSpec(format)
  const scale = 14 / Math.max(spec.width, spec.height)
  const w = Math.round(spec.width * scale)
  const h = Math.round(spec.height * scale)
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="format-shape">
      <rect x={(16 - w) / 2} y={(16 - h) / 2} width={w} height={h} rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  )
}

interface Props {
  value: ImageFormat
  onChange: (format: ImageFormat) => void
  disabled?: boolean
}

export default function ImageFormatPicker({ value, onChange, disabled = false }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const { rootRef, panelRef, panelStyle } = usePickerPanel(open, setOpen)
  const current = imageFormatSpec(value)
  return (
    <div className="effort-picker format-picker" ref={rootRef}>
      <button
        type="button"
        className={`effort-picker__trigger${open ? ' effort-picker__trigger--open' : ''}`}
        onClick={() => setOpen(!open)}
        disabled={disabled}
        title={t('image.format.name')}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <FormatShape format={value} />
        <span className="effort-picker__model">{current.ratio}</span>
      </button>
      {open && (
        <div ref={panelRef} className="effort-picker__panel format-picker__panel" role="menu" aria-label={t('image.format.name')} style={panelStyle}>
          <div className="effort-picker__list-head">{t('image.format.name')}</div>
          {IMAGE_FORMATS.map((format) => (
            <button
              key={format.id}
              type="button"
              role="menuitemradio"
              aria-checked={format.id === value}
              className={`effort-picker__option format-picker__option${format.id === value ? ' format-picker__option--active' : ''}`}
              onClick={() => {
                onChange(format.id)
                setOpen(false)
              }}
            >
              <FormatShape format={format.id} />
              <span className="format-picker__label">{t(FORMAT_NAMES[format.id])}</span>
              <span className="format-picker__ratio">{format.ratio}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
