import { useEffect } from 'react'
import { CHANGELOG, LATEST_CHANGELOG_VERSION } from '../lib/changelog'
import { currentLocale, t } from '../lib/i18n'

/**
 * Étape 546 : la page « Nouveautés » — chaque mise à jour présentée par une image, son titre et ce qui change.
 * L'ouvrir marque la dernière version comme vue (la pastille du bouton disparaît).
 */
export default function ChangelogPanel({ onSeen }: { onSeen: () => void }): JSX.Element {
  useEffect(() => {
    onSeen()
    // Une seule fois à l'ouverture de la page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const formatDate = (date: string): string =>
    new Intl.DateTimeFormat(currentLocale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${date}T12:00:00`))

  return (
    <div className="changelog-page">
      <div className="changelog-page__inner">
        <h1 className="changelog-page__title">{t('changelog.title')}</h1>
        {CHANGELOG.map((entry) => (
          <article key={entry.version} className="changelog-entry" aria-labelledby={`changelog-${entry.version}`}>
            <img className="changelog-entry__image" src={entry.image} alt="" draggable={false} />
            <div className="changelog-entry__body">
              <div className="changelog-entry__meta">
                <span className="changelog-entry__version">{t('changelog.version', { version: entry.version })}</span>
                {entry.version === LATEST_CHANGELOG_VERSION && <span className="changelog-entry__latest">{t('changelog.latest')}</span>}
                <time className="changelog-entry__date" dateTime={entry.date}>
                  {formatDate(entry.date)}
                </time>
              </div>
              <h2 className="changelog-entry__title" id={`changelog-${entry.version}`}>
                {t(entry.title)}
              </h2>
              <ul className="changelog-entry__items">
                {entry.items.map((item) => (
                  <li key={item}>{t(item)}</li>
                ))}
              </ul>
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
