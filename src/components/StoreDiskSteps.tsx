import { t } from '@/lib/i18n'

/**
 * Étape 621 : dans la version Store, c'est Windows qui change Jaris de disque, avec toutes ses données (Paramètres →
 * Applications → Déplacer) — le seul endroit qu'il efface aussi à la désinstallation. Les étapes d'abord, puis le bouton :
 * il ferme Jaris, qui ne doit pas tourner pendant ce temps-là.
 */
export default function StoreDiskSteps({ onOpen, busy }: { onOpen: () => void; busy: boolean }): JSX.Element {
  return (
    <div className="store-disk" role="group" aria-label={t('setup.disk.change')}>
      <p className="store-disk__intro">{t('storeDisk.intro')}</p>
      <ol>
        <li>{t('storeDisk.step1')}</li>
        <li>{t('storeDisk.step2')}</li>
        <li>{t('storeDisk.step3')}</li>
      </ol>
      <button type="button" className="store-disk__open" onClick={onOpen} disabled={busy}>
        {t('storeDisk.open')}
      </button>
    </div>
  )
}
