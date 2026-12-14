import { useEffect, useRef } from 'react'
import PhoneAccessSettings from './PhoneAccessSettings'
import { t } from '@/lib/i18n'

/**
 * Étape 586 (Léo : « pour le téléphone, on doit aller dans Options et se connecter, mais si tu ne connais pas, tu ne
 * peux pas : fais en sorte qu'on puisse se connecter au téléphone sans aller dans Options »). Un bouton « Téléphone »
 * dans la barre de gauche ouvre cette fenêtre : les MÊMES réglages qu'Options → Jaris partout (une seule source), qui
 * affichent tout de suite le QR code à scanner quand l'accès est prêt, ou l'étape à faire sinon.
 */
export default function PhoneDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panelRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="phone-dialog__backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={panelRef} className="phone-dialog" role="dialog" aria-modal="true" aria-labelledby="phone-dialog-title" tabIndex={-1}>
        <div className="phone-dialog__head">
          <h2 id="phone-dialog-title" className="phone-dialog__title">
            {t('phone.dialog.title')}
          </h2>
          <button type="button" className="phone-dialog__close" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <p className="phone-dialog__lead">{t('phone.dialog.lead')}</p>
        <div className="phone-dialog__body">
          <PhoneAccessSettings autoPair />
        </div>
      </div>
    </div>
  )
}
