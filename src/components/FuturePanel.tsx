import { useEffect, useState } from 'react'
import { FUTURE_REFRESH_MS, levelTrend, type FutureExam, type FutureView } from '../../shared/futureModel'
import type { MessageKey } from '../../shared/i18n'
import { currentLocale, formatDecimal, t } from '@/lib/i18n'

/**
 * Étape 614 (Léo : « tu vas mettre dans le harness Futur Jaris, juste que le modèle arrive bientôt, il est à combien
 * d'entraînement sur 100, et le benchmark, et on l'actualise tout seul ») : la page qui remplace « Machine ». Elle ne
 * fait que lire : le processus principal relit un petit fichier public (futureModel.ts) à l'ouverture de la page, puis
 * toutes les 10 minutes tant qu'elle reste ouverte. Aucun bouton : il n'y a rien à lancer.
 */

const LEVEL_LABEL: MessageKey[] = ['future.level.french', 'future.level.reading', 'future.level.knowledge', 'future.level.code']

/**
 * L'entraînement sur 100 : une décimale de plus tant qu'il est tout petit, pour qu'il ne reste pas à « 0 ». Étape 615 :
 * « 100 » seulement quand il est VRAIMENT fini — arrondi, 99,5 s'affichait déjà « 100 sur 100 ».
 */
export function progressOutOf100(progress: number): string {
  const value = progress >= 1 ? 100 : Math.min(progress * 100, 99)
  return formatDecimal(value, value > 0 && value < 10 ? (value < 1 ? 2 : 1) : 0)
}

/** « il y a 5 minutes », « hier » : écrit par le système dans la langue de Jaris. */
export function formatAgo(then: number, now = Date.now()): string {
  const seconds = Math.max(0, (now - then) / 1000)
  const relative = new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' })
  if (seconds < 90) return relative.format(0, 'minute')
  if (seconds < 90 * 60) return relative.format(-Math.round(seconds / 60), 'minute')
  if (seconds < 36 * 3600) return relative.format(-Math.round(seconds / 3600), 'hour')
  return relative.format(-Math.round(seconds / 86_400), 'day')
}

/** La courbe de la note : un point par examen, placé selon l'avancement de l'entraînement. L'échelle suit les notes vues. */
function LevelChart({ exams, label }: { exams: FutureExam[]; label: string }): JSX.Element | null {
  if (exams.length < 2) return null
  const width = 600
  const height = 140
  const pad = 8
  const scores = exams.map((e) => e.score)
  const low = Math.max(0, Math.floor(Math.min(...scores) - 2))
  const high = Math.min(100, Math.ceil(Math.max(...scores) + 2))
  const start = exams[0].progress
  const span = Math.max(1e-9, exams[exams.length - 1].progress - start)
  const x = (e: FutureExam): number => pad + ((e.progress - start) / span) * (width - 2 * pad)
  const y = (e: FutureExam): number => height - pad - ((e.score - low) / Math.max(1e-6, high - low)) * (height - 2 * pad)
  const last = exams[exams.length - 1]
  return (
    <svg className="future-page__chart" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline className="future-page__chart-line" points={exams.map((e) => `${x(e).toFixed(1)},${y(e).toFixed(1)}`).join(' ')} fill="none" vectorEffect="non-scaling-stroke" />
      <circle className="future-page__chart-dot" cx={x(last)} cy={y(last)} r="4" />
    </svg>
  )
}

export default function FuturePanel(): JSX.Element {
  const [view, setView] = useState<FutureView | null>(null)

  useEffect(() => {
    let alive = true
    const read = (): void => {
      void window.jaris
        .futureModelGet()
        .then((next) => alive && next && setView(next))
        // Le main n'a pas pu répondre : on garde ce qui était affiché, et on le dit.
        .catch(() => alive && setView((current) => ({ model: current?.model ?? null, failed: true })))
    }
    read()
    const timer = setInterval(read, FUTURE_REFRESH_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  const model = view?.model ?? null
  const lastExam = model?.exams[model.exams.length - 1] ?? null
  const trend = model ? levelTrend(model.exams) : null
  const since = trend ? t('future.level.since', { first: formatDecimal(trend.first), now: formatDecimal(trend.now) }) : ''
  const started = model !== null && (model.progress > 0 || model.exams.length > 0)

  return (
    <div className="future-page">
      <div className="future-page__inner">
        <h1 className="future-page__title">{t('future.title')}</h1>

        <section className="future-page__card" aria-live="polite">
          <p className="future-page__status">
            <span className="future-page__dot" aria-hidden="true" />
            {t('future.soon')}
          </p>
          {model && (
            <>
              <p className="future-page__label">{t('future.training')}</p>
              <p className="future-page__score">{t('future.outOf', { score: progressOutOf100(model.progress) })}</p>
              <div
                className="future-page__bar"
                role="progressbar"
                aria-label={t('future.training')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={model.progress >= 1 ? 100 : Math.min(99, Math.round(model.progress * 100))}
              >
                <span style={{ width: `${Math.max(0.5, model.progress * 100)}%` }} />
              </div>
              {!started && <p className="future-page__note">{t('future.notStarted')}</p>}
              {started && model.updatedAt !== null && <p className="future-page__note">{t('future.updated', { when: formatAgo(model.updatedAt) })}</p>}
            </>
          )}
          {view?.failed && (
            <p className="future-page__note future-page__note--warn" role="alert">
              {t('future.noNews')}
            </p>
          )}
        </section>

        {model && (
          <section className="future-page__card">
            <h2 className="future-page__heading">{t('future.level.title')}</h2>
            {lastExam ? (
              <>
                <p className="future-page__score">{t('future.outOf', { score: formatDecimal(lastExam.score) })}</p>
                <LevelChart exams={model.exams} label={since} />
                <ul className="future-page__levels">
                  {lastExam.levels.map((value, i) => (
                    <li key={LEVEL_LABEL[i]}>
                      <span className="future-page__level-name">{t(LEVEL_LABEL[i])}</span>
                      <span className="future-page__level-bar" aria-hidden="true">
                        <span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
                      </span>
                      <span className="future-page__level-value">{formatDecimal(value)}</span>
                    </li>
                  ))}
                </ul>
                {trend && <p className="future-page__note">{since}</p>}
              </>
            ) : (
              <p className="future-page__note">{t('future.level.none')}</p>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
