import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import type { PhoneAccessStatus, PhonePairing } from '../../shared/ipc'
import { formatRecentDate } from '@/lib/formatRecentDate'
import { SettingGroup, SettingRow, Toggle } from './SettingsLayout'
import { t } from '@/lib/i18n'
import { ipcErrorMessage } from '@/lib/ipcError'

/** « 12345678 » -> « 1234 5678 » : plus facile à recopier sur un téléphone. */
export function formatPairingCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code
}

function minutesLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 60_000))
}

/**
 * Options → Téléphone (étape 214, Léo : « on va faire parler depuis son téléphone », partout, confidentiel,
 * sans appli à installer à côté). Tailscale est embarqué dans Jaris : la seule démarche est de se connecter
 * une fois à un compte Tailscale gratuit, puis d'autoriser l'adresse web de Jaris. Chaque étape dit ce qu'il
 * faut faire, dans l'ordre, au lieu d'un écran de configuration à deviner.
 */
export default function PhoneAccessSettings({ autoPair = false }: { autoPair?: boolean } = {}): JSX.Element {
  const [status, setStatus] = useState<PhoneAccessStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [pairing, setPairing] = useState<PhonePairing | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const [error, setError] = useState<string | null>(null)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)

  const loadStatus = (): void => {
    setStatusError(null)
    window.jaris
      .getPhoneAccess()
      .then(setStatus)
      .catch((err: unknown) => setStatusError(ipcErrorMessage(err)))
  }

  useEffect(() => {
    loadStatus()
    return window.jaris.onPhoneAccessChanged((next) => setStatus(next))
  }, [])

  // Le code expire au bout de 10 minutes : le compte à rebours le dit, puis le QR disparaît.
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [pairing])
  useEffect(() => {
    if (pairing && now >= pairing.expiresAt) setPairing(null)
  }, [now, pairing])

  // Un téléphone vient de se connecter avec le code affiché : on ferme le code, le travail est fait.
  const deviceCount = status?.devices.length ?? 0
  const [devicesAtPairing, setDevicesAtPairing] = useState(0)
  useEffect(() => {
    if (pairing && deviceCount > devicesAtPairing) setPairing(null)
  }, [deviceCount, devicesAtPairing, pairing])

  useEffect(() => {
    if (!pairing) {
      setQr(null)
      return
    }
    void QRCode.toDataURL(pairing.link, { margin: 1, width: 220, color: { dark: '#01040a', light: '#e6f7ff' } }).then(setQr)
  }, [pairing])

  const run = async (action: () => Promise<PhoneAccessStatus | void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      if (next) setStatus(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const showPairing = (): void =>
    void run(async () => {
      setDevicesAtPairing(deviceCount)
      const pairing = await window.jaris.createPhonePairing()
      // APRÈS la création du code : pris avant, le moindre délai faisait afficher « 11 min » au lieu de 10.
      setNow(Date.now())
      setPairing(pairing)
    })

  // Étape 586 : ouvert par le bouton « Téléphone » de la barre de gauche, le QR code s'affiche tout seul dès que l'accès
  // est prêt (une seule fois : « Nouveau code » reste au choix de la personne).
  const autoPaired = useRef(false)
  useEffect(() => {
    if (!autoPair || autoPaired.current || status?.state !== 'ready') return
    autoPaired.current = true
    showPairing()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPair, status?.state])

  // Lecture impossible : le vrai message et « Réessayer », jamais un onglet vide pour toujours.
  if (!status)
    return (
      <div className="options-menu__section">
        {statusError && (
          <div className="phone-access__step phone-access__step--error" role="alert">
            <p>{statusError}</p>
            <button className="options-menu__action" onClick={loadStatus}>
              {t('common.retry')}
            </button>
          </div>
        )}
      </div>
    )

  const enabled = status.state !== 'off' && status.state !== 'unsupported'

  return (
    <div className="options-menu__section phone-access">
      <SettingGroup
        title={t('phone.group')}
      >
        <SettingRow
          label={t('phone.access')}
          description={status.state === 'unsupported' ? status.message : undefined}
        >
          <Toggle
            label={t('phone.access')}
            checked={enabled}
            disabled={busy || status.state === 'unsupported'}
            onChange={(next) => {
              setPairing(null)
              void run(() => window.jaris.setPhoneAccessEnabled(next))
            }}
          />
        </SettingRow>
        <p className="phone-access__safety">
          {t('phone.safety')}
        </p>
      </SettingGroup>

      {status.state === 'starting' && <p className="phone-access__step">{status.message ?? t('phone.starting')}</p>}

      {status.state === 'login' && (
        <div className="phone-access__step phone-access__step--action">
          <strong>{t('phone.step1')}</strong>
          <p>{t('phone.step1.hint')}</p>
          <button className="options-menu__action" onClick={() => void run(() => window.jaris.openPhoneAccessLink())}>
            {t('phone.step1.open')}
          </button>
        </div>
      )}

      {status.state === 'enable_funnel' && (
        <div className="phone-access__step phone-access__step--action">
          <strong>{t('phone.step2')}</strong>
          <p>{t('phone.step2.hint')}</p>
          {status.actionUrl ? (
            <button className="options-menu__action" onClick={() => void run(() => window.jaris.openPhoneAccessLink())}>
              {t('phone.step2.open')}
            </button>
          ) : (
            status.message && <p>{status.message}</p>
          )}
        </div>
      )}

      {status.state === 'error' && (
        <div className="phone-access__step phone-access__step--error">
          <strong>{t('phone.error')}</strong>
          <p>{status.message}</p>
          <button className="options-menu__action" disabled={busy} onClick={() => void run(() => window.jaris.setPhoneAccessEnabled(true))}>
            {t('common.retry')}
          </button>
        </div>
      )}

      {status.state === 'ready' && (
        <SettingGroup title={t('phone.connect')}>
          {status.message && <p className="phone-access__step phone-access__step--error">{status.message}</p>}
          <SettingRow label={t('phone.address')} description={<span className="phone-access__address">{status.address}</span>}>
            <button className="options-menu__action" disabled={busy} onClick={showPairing}>
              {pairing ? t('phone.newCode') : t('phone.connect')}
            </button>
          </SettingRow>
          {pairing && (
            <div className="phone-access__pairing">
              {qr && <img className="phone-access__qr" src={qr} alt={t('phone.qr.alt')} />}
              <div className="phone-access__pairing-text">
                <ol>
                  <li>{t('phone.pair.scan')}</li>
                  <li>{t('phone.pair.homeScreen')}</li>
                </ol>
                <p>
                  {t('phone.pair.code')}
                  <span className="phone-access__code">{formatPairingCode(pairing.code)}</span>
                </p>
                <p className="phone-access__expiry">{t('phone.pair.expiry', { minutes: minutesLeft(pairing.expiresAt, now) })}</p>
              </div>
            </div>
          )}
        </SettingGroup>
      )}

      {/* Étape 544 (Léo : « pourquoi ça met connecter ton téléphone, et en bas téléphones connectés, déconnecter ? ») :
          la liste des téléphones et « Se déconnecter de Tailscale » n'ont de sens qu'une fois Tailscale connecté — prêt,
          ou à la dernière étape (Funnel). Pendant le démarrage, la connexion ou une erreur, rien à lister ni à déconnecter. */}
      {enabled && (status.state === 'ready' || status.state === 'enable_funnel') && (
        <SettingGroup title={t('phone.devices')}>
          {status.devices.length === 0 ? (
            <p className="phone-access__empty">{t('phone.devices.none')}</p>
          ) : (
            status.devices.map((device) => (
              // Les dates telles que formatRecentDate les écrit : « Verbunden: 12. März » garde sa majuscule (toLowerCase()
              // écrivait « märz » en allemand) ; le texte les présente en « libellé : valeur », donc sans en changer la casse.
              <SettingRow key={device.id} label={device.name} description={t('phone.device.meta', { created: formatRecentDate(Date.parse(device.createdAt)), seen: formatRecentDate(Date.parse(device.lastSeenAt)) })}>
                <button className="options-menu__action" disabled={busy} onClick={() => void run(() => window.jaris.removePhoneDevice(device.id))}>
                  {t('phone.device.disconnect')}
                </button>
              </SettingRow>
            ))
          )}
          <SettingRow
            label={t('phone.logout')}
          >
            {confirmLogout ? (
              <span className="phone-access__confirm">
                <button
                  className="options-menu__action options-menu__action--danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirmLogout(false)
                    setPairing(null)
                    void run(() => window.jaris.logoutPhoneAccess())
                  }}
                >
                  {t('common.confirm')}
                </button>
                <button className="options-menu__action" onClick={() => setConfirmLogout(false)}>
                  {t('common.cancel')}
                </button>
              </span>
            ) : (
              <button className="options-menu__action" disabled={busy} onClick={() => setConfirmLogout(true)}>
                {t('common.logout')}
              </button>
            )}
          </SettingRow>
        </SettingGroup>
      )}

      {error && <p className="options-menu__error">{error}</p>}
    </div>
  )
}
