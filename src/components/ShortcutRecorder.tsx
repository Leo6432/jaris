import { useEffect, useRef, useState } from 'react'
import { acceleratorFromKeys, shortcutLabel, type ShortcutKind } from '../../shared/shortcuts'
import { ipcErrorMessage } from '../lib/ipcError'
import { keyboardLayout, refreshKeyboardLayout } from '../lib/keyboardLayout'
import { t } from '@/lib/i18n'

/**
 * Étape 542 (Léo : « utilise pas … plus …, juste ça enregistre : on fait le raccourci qu'on veut et c'est bon ») : une
 * case. Un clic, Jaris attend les touches, la combinaison est enregistrée dès qu'elle est complète (Ctrl/Alt/Win + une
 * touche, ou une touche F/pavé numérique seule). Échap ou un clic ailleurs annule ; la croix retire le raccourci.
 * Le main revérifie tout (forme, doublon, déjà pris par une autre application) et renvoie la vraie raison d'un refus.
 */
export default function ShortcutRecorder({
  kind,
  value,
  label,
  onSaved
}: {
  kind: ShortcutKind
  value: string | null
  label: string
  onSaved: () => void
}): JSX.Element {
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const names = { ctrl: t('shortcut.ctrl'), shift: t('shortcut.shift'), numpad: t('shortcut.numpad'), space: t('shortcut.space') }

  // Pendant l'enregistrement, Jaris rend ses raccourcis à Windows : sinon appuyer sur le raccourci déjà choisi le
  // déclencherait au lieu de l'enregistrer. Toujours rendus en quittant (démontage compris).
  useEffect(() => {
    if (!recording) return undefined
    refreshKeyboardLayout()
    window.jaris.setShortcutRecording(true)
    return () => window.jaris.setShortcutRecording(false)
  }, [recording])

  const save = (accelerator: string | null): void => {
    setSaving(true)
    setError(null)
    window.jaris
      .setShortcut(kind, accelerator)
      .then(() => onSaved())
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
      .finally(() => setSaving(false))
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!recording) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setRecording(false)
      return
    }
    const accelerator = acceleratorFromKeys(event.nativeEvent, keyboardLayout)
    if (!accelerator) return
    setRecording(false)
    save(accelerator)
  }

  return (
    <div className="shortcut-recorder">
      <div className="shortcut-recorder__controls">
        <button
          ref={buttonRef}
          type="button"
          className={`shortcut-recorder__key${recording ? ' shortcut-recorder__key--recording' : ''}${!value && !recording ? ' shortcut-recorder__key--empty' : ''}`}
          aria-label={label}
          aria-pressed={recording}
          disabled={saving}
          onClick={() => {
            setError(null)
            setRecording((current) => !current)
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setRecording(false)}
        >
          {recording ? (
            <>
              <span className="shortcut-recorder__dot" aria-hidden="true" />
              {t('shortcut.recording')}
            </>
          ) : value ? (
            shortcutLabel(value, names)
          ) : (
            t('shortcut.choose')
          )}
        </button>
        {value && !recording && (
          <button
            type="button"
            className="shortcut-recorder__remove"
            onClick={() => save(null)}
            disabled={saving}
            title={t('shortcut.remove')}
            aria-label={t('shortcut.remove')}
          >
            ✕
          </button>
        )}
      </div>
      {error && (
        <p className="shortcut-recorder__error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
