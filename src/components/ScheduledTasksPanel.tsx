import { useEffect, useState } from 'react'
import { nextSlot, TASK_FREQUENCIES, TASK_PROMPT_MAX, TASK_TITLE_MAX, type ScheduledTask, type ScheduledTasksView, type TaskDraft, type TaskFrequency } from '../../shared/scheduledTasks'
import type { MessageKey } from '../../shared/i18n'
import { ipcErrorMessage } from '../lib/ipcError'
import { currentLocale, t } from '@/lib/i18n'
import { Toggle } from './SettingsLayout'

/**
 * Étape 541 (Léo, prototype validé : « ajoute tâche planifiée comme ChatGPT et Claude ») : la page des tâches
 * planifiées — la liste (nom, quand, consigne, dernier lancement, prochaine fois, interrupteur) et le formulaire pour en
 * créer ou en modifier une. Le planificateur et les vérifications sont côté main (scheduledTasks.ts).
 */

const FREQUENCY_LABEL: Record<TaskFrequency, MessageKey> = {
  daily: 'scheduled.freq.daily',
  weekdays: 'scheduled.freq.weekdays',
  weekly: 'scheduled.freq.weekly',
  once: 'scheduled.freq.once'
}

/** Lundi d'abord (0 = dimanche pour Date.getDay). */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]

function weekdayName(day: number): string {
  // Un dimanche connu (4 janvier 2026), décalé du bon nombre de jours (0 = dimanche, comme Date.getDay).
  const date = new Date(2026, 0, 4 + day)
  return new Intl.DateTimeFormat(currentLocale(), { weekday: 'long' }).format(date)
}

function formatTime(time: string): string {
  const [h, m] = time.split(':').map(Number)
  const date = new Date(2026, 0, 1, h, m)
  return new Intl.DateTimeFormat(currentLocale(), { hour: '2-digit', minute: '2-digit' }).format(date)
}

function formatDate(date: string): string {
  const [y, mo, d] = date.split('-').map(Number)
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'long' }).format(new Date(y, mo - 1, d))
}

function formatMoment(iso: string | Date): string {
  const date = typeof iso === 'string' ? new Date(iso) : iso
  return new Intl.DateTimeFormat(currentLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date)
}

/** « Tous les jours à 08:00 », « Chaque lundi à 07:30 »… */
export function scheduleLabel(task: Pick<ScheduledTask, 'schedule'>): string {
  const { schedule } = task
  const time = formatTime(schedule.time)
  if (schedule.frequency === 'weekly') return t('scheduled.when.weekly', { weekday: weekdayName(schedule.weekday ?? 1), time })
  if (schedule.frequency === 'once') return t('scheduled.when.once', { date: formatDate(schedule.date ?? ''), time })
  return t(schedule.frequency === 'daily' ? 'scheduled.when.daily' : 'scheduled.when.weekdays', { time })
}

function todayText(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function emptyDraft(): TaskDraft {
  return { title: '', prompt: '', schedule: { frequency: 'daily', time: '08:00' }, enabled: true }
}

export default function ScheduledTasksPanel({ onOpenResult }: { onOpenResult?: (conversationId: string) => void }): JSX.Element {
  const [view, setView] = useState<ScheduledTasksView | null>(null)
  const [draft, setDraft] = useState<TaskDraft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void window.jaris
      .scheduledTasksList()
      .then((next) => alive && setView(next))
      .catch((err: unknown) => alive && setError(ipcErrorMessage(err)))
    const unsubscribe = window.jaris.onScheduledTasksChanged?.((next) => setView(next))
    return () => {
      alive = false
      unsubscribe?.()
    }
  }, [])

  const act = (action: () => Promise<ScheduledTasksView>): void => {
    setError(null)
    void action()
      .then(setView)
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
  }

  const save = (): void => {
    if (!draft) return
    setSaving(true)
    setError(null)
    window.jaris
      .scheduledTasksSave(draft)
      .then((next) => {
        setView(next)
        setDraft(null)
      })
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
      .finally(() => setSaving(false))
  }

  const setSchedule = (change: Partial<TaskDraft['schedule']>): void =>
    setDraft((current) => (current ? { ...current, schedule: { ...current.schedule, ...change } } : current))

  const setFrequency = (frequency: TaskFrequency): void => {
    const { time } = draft?.schedule ?? { time: '08:00' }
    setDraft((current) =>
      current
        ? {
            ...current,
            schedule: {
              frequency,
              time,
              ...(frequency === 'weekly' ? { weekday: current.schedule.weekday ?? 1 } : {}),
              ...(frequency === 'once' ? { date: current.schedule.date ?? todayText() } : {})
            }
          }
        : current
    )
  }

  const form = draft && (
    <section className="tasks-page__form" aria-label={draft.id ? t('scheduled.edit') : t('scheduled.new')}>
      <label className="tasks-page__field">
        <span>{t('scheduled.field.title')}</span>
        <input
          className="tasks-page__input"
          value={draft.title}
          maxLength={TASK_TITLE_MAX}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          autoFocus
        />
      </label>
      <label className="tasks-page__field">
        <span>{t('scheduled.field.prompt')}</span>
        <textarea
          className="tasks-page__input tasks-page__textarea"
          value={draft.prompt}
          maxLength={TASK_PROMPT_MAX}
          rows={3}
          onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
        />
      </label>
      <div className="tasks-page__row">
        <label className="tasks-page__field">
          <span>{t('scheduled.field.frequency')}</span>
          <select className="options-menu__select" value={draft.schedule.frequency} onChange={(e) => setFrequency(e.target.value as TaskFrequency)}>
            {TASK_FREQUENCIES.map((frequency) => (
              <option key={frequency} value={frequency}>
                {t(FREQUENCY_LABEL[frequency])}
              </option>
            ))}
          </select>
        </label>
        {draft.schedule.frequency === 'weekly' && (
          <label className="tasks-page__field">
            <span>{t('scheduled.field.weekday')}</span>
            <select className="options-menu__select" value={draft.schedule.weekday ?? 1} onChange={(e) => setSchedule({ weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((day) => (
                <option key={day} value={day}>
                  {weekdayName(day)}
                </option>
              ))}
            </select>
          </label>
        )}
        {draft.schedule.frequency === 'once' && (
          <label className="tasks-page__field">
            <span>{t('scheduled.field.date')}</span>
            <input className="tasks-page__input" type="date" value={draft.schedule.date ?? ''} onChange={(e) => setSchedule({ date: e.target.value })} />
          </label>
        )}
        <label className="tasks-page__field">
          <span>{t('scheduled.field.time')}</span>
          <input className="tasks-page__input" type="time" value={draft.schedule.time} onChange={(e) => setSchedule({ time: e.target.value })} />
        </label>
      </div>
      <div className="tasks-page__actions">
        <button className="options-menu__action" onClick={() => setDraft(null)}>
          {t('scheduled.cancel')}
        </button>
        <button className="tasks-page__primary" onClick={save} disabled={saving || !draft.title.trim() || !draft.prompt.trim()}>
          {t('scheduled.save')}
        </button>
      </div>
    </section>
  )

  return (
    <div className="tasks-page">
      <div className="tasks-page__inner">
        <div className="tasks-page__head">
          <h1 className="tasks-page__title">{t('scheduled.title')}</h1>
          {!draft && (
            <button className="tasks-page__primary" onClick={() => setDraft(emptyDraft())}>
              + {t('scheduled.new')}
            </button>
          )}
        </div>
        {error && (
          <p className="tasks-page__error" role="alert">
            {error}
          </p>
        )}
        {draft && !draft.id && form}
        {view && view.tasks.length === 0 && !draft && <p className="tasks-page__empty">{t('scheduled.empty')}</p>}
        {view?.tasks.map((task) =>
          draft?.id === task.id ? (
            <div key={task.id}>{form}</div>
          ) : (
            <article key={task.id} className="tasks-page__task">
              <div className="tasks-page__task-main">
                <div className="tasks-page__task-title">{task.title}</div>
                <div className="tasks-page__task-when">{scheduleLabel(task)}</div>
                <div className="tasks-page__task-prompt">{task.prompt}</div>
                <div className="tasks-page__task-status">
                  {view.running === task.id ? (
                    <span>{t('scheduled.running')}</span>
                  ) : task.lastRun ? (
                    task.lastRun.ok ? (
                      <span>
                        {t('scheduled.lastOk', { when: formatMoment(task.lastRun.at) })}
                        {task.conversationId && onOpenResult && (
                          <>
                            {' · '}
                            <button className="tasks-page__link" onClick={() => onOpenResult(task.conversationId!)}>
                              {t('scheduled.openResult')}
                            </button>
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="tasks-page__task-error">{t('scheduled.lastError', { when: formatMoment(task.lastRun.at), error: task.lastRun.error ?? '' })}</span>
                    )
                  ) : null}
                  {task.enabled && view.running !== task.id && (() => {
                    const next = nextSlot(task.schedule, new Date())
                    return next ? <span>{t('scheduled.next', { when: formatMoment(next) })}</span> : null
                  })()}
                </div>
                <div className="tasks-page__task-actions">
                  <button className="tasks-page__link" disabled={view.running !== null} onClick={() => act(() => window.jaris.scheduledTasksRunNow(task.id))}>
                    {t('scheduled.runNow')}
                  </button>
                  <button className="tasks-page__link" onClick={() => setDraft({ id: task.id, title: task.title, prompt: task.prompt, schedule: task.schedule, enabled: task.enabled })}>
                    {t('scheduled.edit')}
                  </button>
                  {confirmDelete === task.id ? (
                    <>
                      <span>{t('scheduled.confirmDelete')}</span>
                      <button className="tasks-page__link tasks-page__link--danger" onClick={() => act(() => window.jaris.scheduledTasksDelete(task.id))}>
                        {t('scheduled.delete')}
                      </button>
                      <button className="tasks-page__link" onClick={() => setConfirmDelete(null)}>
                        {t('scheduled.cancel')}
                      </button>
                    </>
                  ) : (
                    <button className="tasks-page__link" onClick={() => setConfirmDelete(task.id)}>
                      {t('scheduled.delete')}
                    </button>
                  )}
                </div>
              </div>
              <Toggle
                label={t('scheduled.enabled')}
                checked={task.enabled}
                onChange={(enabled) =>
                  act(() => window.jaris.scheduledTasksSave({ id: task.id, title: task.title, prompt: task.prompt, schedule: task.schedule, enabled }))
                }
              />
            </article>
          )
        )}
        <p className="tasks-page__note">{t('scheduled.note')}</p>
      </div>
    </div>
  )
}
