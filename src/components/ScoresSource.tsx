import { currentLocale, t } from '@/lib/i18n'
import { SCORES_SOURCE } from '../../shared/modelScores'

/**
 * Étape 555 : d'où viennent les notes qui choisissent les modèles (Artificial Analysis), avec un lien — toujours visible
 * sous « Mes modèles » et sous le Classement, jamais seulement en infobulle.
 */
/** Étape 556 : la date des notes, écrite à la façon de la langue de Jaris (« 4 décembre 2026 »). */
export function scoresDate(): string {
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${SCORES_SOURCE.readOn}T12:00:00Z`))
}

export function ScoresSource(): JSX.Element {
  const date = scoresDate()
  return (
    <p className="scores-source">
      {t('scores.source', { source: SCORES_SOURCE.name, date })}{' '}
      <a href={SCORES_SOURCE.url} target="_blank" rel="noreferrer">
        {t('scores.source.link')}
      </a>
    </p>
  )
}
