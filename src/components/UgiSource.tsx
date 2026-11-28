import { currentLocale, t } from '@/lib/i18n'
import { UGI_LEADERBOARD_URL, UGI_SNAPSHOT_DATE } from '../../shared/ugiSource'

/**
 * Étape 533 : d'où viennent les notes de départ (UGI), avec un lien vers le classement. Sa licence (Apache 2.0) demande
 * de citer la source : visible sous « Mes modèles » et sous le Classement, jamais seulement en infobulle.
 */
export function UgiSource(): JSX.Element {
  const date = new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${UGI_SNAPSHOT_DATE}T12:00:00Z`))
  return (
    <p className="ugi-source">
      {t('ugi.source', { date })}{' '}
      <a href={UGI_LEADERBOARD_URL} target="_blank" rel="noreferrer">
        {t('ugi.source.link')}
      </a>
    </p>
  )
}
