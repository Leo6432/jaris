import { currentLocale, t } from '@/lib/i18n'
import { SCORES_SOURCE, TABLE_UPDATED } from '../../shared/modelScores'

/**
 * Étape 555 : d'où viennent les notes qui choisissent les modèles (Artificial Analysis), avec un lien — toujours visible
 * sous « Mes modèles » et sous le Classement, jamais seulement en infobulle.
 */
/** Une date « AAAA-MM-JJ » écrite à la façon de la langue de Jaris (« 4 décembre 2026 »). */
function longDate(day: string): string {
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`))
}

/** Étape 556 : la date de la dernière modification du tableau (notes ou vitesses publiées), en haut du Classement. */
export function tableUpdatedDate(): string {
  return longDate(TABLE_UPDATED.on)
}

export function ScoresSource(): JSX.Element {
  const date = longDate(SCORES_SOURCE.readOn)
  return (
    <p className="scores-source">
      {t('scores.source', { source: SCORES_SOURCE.name, date })}{' '}
      <a href={SCORES_SOURCE.url} target="_blank" rel="noreferrer">
        {t('scores.source.link')}
      </a>
    </p>
  )
}
