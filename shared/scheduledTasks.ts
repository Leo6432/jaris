/**
 * Étape 541 (Léo, prototype validé : « ajoute tâche planifiée comme ChatGPT et Claude ») : une consigne que Jaris traite
 * tout seul à une heure prévue, dont le résultat arrive dans une conversation du Chat et en notification. Partagé entre
 * le main (planificateur, electron/services/scheduledTasks.ts) et l'écran (ScheduledTasksPanel.tsx).
 *
 * Heures locales du PC. Une tâche manquée (PC éteint, Jaris fermé) est lancée UNE fois au démarrage suivant, puis reprend
 * son rythme (choix de Léo : « la lancer au démarrage »).
 */

import { currentLocale, t, type MessageKey } from './i18n'

export type TaskFrequency = 'daily' | 'weekdays' | 'weekly' | 'once'
export const TASK_FREQUENCIES: readonly TaskFrequency[] = ['daily', 'weekdays', 'weekly', 'once']

export interface TaskSchedule {
  frequency: TaskFrequency
  /** Heure locale « HH:MM ». */
  time: string
  /** Chaque semaine : jour de la semaine, 0 = dimanche … 6 = samedi (Date.getDay). */
  weekday?: number
  /** Une seule fois : date locale « AAAA-MM-JJ ». */
  date?: string
}

export interface TaskRun {
  /** Fin du lancement (ISO). */
  at: string
  ok: boolean
  /** Le message d'erreur réel, quand le lancement a échoué. */
  error?: string
}

export interface ScheduledTask {
  id: string
  title: string
  prompt: string
  schedule: TaskSchedule
  enabled: boolean
  /**
   * Création ou dernière modification (ISO) : seules les heures prévues APRÈS comptent. Sans ça, mettre à 7 h une tâche
   * à 9 h la lançait aussitôt (7 h d'aujourd'hui, déjà passée, jamais lancée).
   */
  since: string
  /** L'heure prévue (ISO) du dernier lancement, notée AVANT de lancer : un plantage ne la relance jamais en boucle. */
  lastSlot?: string
  lastRun?: TaskRun
  /** La conversation du Chat où arrivent les résultats (créée au premier lancement). */
  conversationId?: string
}

/** Ce que l'écran reçoit : les tâches et celle qui tourne en ce moment. */
export interface ScheduledTasksView {
  tasks: ScheduledTask[]
  running: string | null
}

export const TASK_TITLE_MAX = 80
export const TASK_PROMPT_MAX = 4000

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function atTime(day: Date, time: string): Date {
  const [, h, m] = TIME.exec(time) ?? []
  const d = new Date(day)
  d.setHours(Number(h), Number(m), 0, 0)
  return d
}

function dateFrom(text: string): Date | null {
  const match = DATE.exec(text)
  if (!match) return null
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  // 2026-02-31 devient le 3 mars : refusé.
  return d.getFullYear() === Number(match[1]) && d.getMonth() === Number(match[2]) - 1 && d.getDate() === Number(match[3]) ? d : null
}

function runsOn(schedule: TaskSchedule, day: Date): boolean {
  const weekday = day.getDay()
  if (schedule.frequency === 'daily') return true
  if (schedule.frequency === 'weekdays') return weekday >= 1 && weekday <= 5
  if (schedule.frequency === 'weekly') return weekday === schedule.weekday
  return false
}

/** La dernière heure prévue à `now` ou avant (null : jamais encore). */
export function lastSlot(schedule: TaskSchedule, now: Date): Date | null {
  if (!TIME.test(schedule.time)) return null
  if (schedule.frequency === 'once') {
    const day = schedule.date ? dateFrom(schedule.date) : null
    if (!day) return null
    const slot = atTime(day, schedule.time)
    return slot.getTime() <= now.getTime() ? slot : null
  }
  for (let back = 0; back <= 7; back++) {
    const day = new Date(now)
    day.setDate(now.getDate() - back)
    if (!runsOn(schedule, day)) continue
    const slot = atTime(day, schedule.time)
    if (slot.getTime() <= now.getTime()) return slot
  }
  return null
}

/** La prochaine heure prévue après `now` (null : plus jamais). */
export function nextSlot(schedule: TaskSchedule, now: Date): Date | null {
  if (!TIME.test(schedule.time)) return null
  if (schedule.frequency === 'once') {
    const day = schedule.date ? dateFrom(schedule.date) : null
    if (!day) return null
    const slot = atTime(day, schedule.time)
    return slot.getTime() > now.getTime() ? slot : null
  }
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = new Date(now)
    day.setDate(now.getDate() + ahead)
    if (!runsOn(schedule, day)) continue
    const slot = atTime(day, schedule.time)
    if (slot.getTime() > now.getTime()) return slot
  }
  return null
}

/**
 * L'heure prévue à lancer maintenant, ou null. Une tâche active dont la dernière heure prévue est passée, postérieure à
 * sa création/modification, et pas encore lancée — une seule fois, même si plusieurs heures ont été manquées.
 */
export function dueSlot(task: ScheduledTask, now: Date): Date | null {
  if (!task.enabled) return null
  const slot = lastSlot(task.schedule, now)
  if (!slot) return null
  if (slot.getTime() <= Date.parse(task.since)) return null
  if (task.lastSlot && slot.getTime() <= Date.parse(task.lastSlot)) return null
  return slot
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max ? trimmed : null
}

/** Ce que l'écran envoie pour créer ou modifier une tâche, revérifié côté main (jamais cru tel quel). */
export interface TaskDraft {
  id?: string
  title: string
  prompt: string
  schedule: TaskSchedule
  enabled: boolean
}

export function parseSchedule(value: unknown): TaskSchedule | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (!TASK_FREQUENCIES.includes(v.frequency as TaskFrequency)) return null
  if (typeof v.time !== 'string' || !TIME.test(v.time)) return null
  const schedule: TaskSchedule = { frequency: v.frequency as TaskFrequency, time: v.time }
  if (schedule.frequency === 'weekly') {
    if (!Number.isInteger(v.weekday) || (v.weekday as number) < 0 || (v.weekday as number) > 6) return null
    schedule.weekday = v.weekday as number
  }
  if (schedule.frequency === 'once') {
    if (typeof v.date !== 'string' || !dateFrom(v.date)) return null
    schedule.date = v.date
  }
  return schedule
}

/**
 * Étape 547 (audit) : un petit modèle écrit parfois le jour en toutes lettres (« lundi », « monday ») ou 7 pour dimanche.
 * Ramené à 0 (dimanche) … 6 (samedi) ; sinon laissé tel quel, et le refus dira qu'il manque le jour.
 */
const WEEKDAY_NAMES = [
  ['dimanche', 'sunday'],
  ['lundi', 'monday'],
  ['mardi', 'tuesday'],
  ['mercredi', 'wednesday'],
  ['jeudi', 'thursday'],
  ['vendredi', 'friday'],
  ['samedi', 'saturday']
]
export function toolWeekday(value: unknown): unknown {
  const number = Number(value)
  if (Number.isInteger(number)) return number === 7 ? 0 : number
  const name = String(value).trim().toLowerCase()
  const index = WEEKDAY_NAMES.findIndex((names) => names.includes(name))
  return index >= 0 ? index : value
}

/**
 * Étape 547 (audit) : POURQUOI une tâche est refusée, champ par champ — jamais « il faut un nom, une consigne et une
 * heure » quand les trois sont là (un jour de semaine manquant, une date mal écrite, un rythme inconnu…). `null` : rien
 * à redire. Même ordre de vérification que parseTaskDraft, qui reste la seule source de ce qui est accepté.
 */
export function taskDraftProblem(value: unknown): MessageKey | null {
  if (parseTaskDraft(value)) return null
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  if (!text(v.title, TASK_TITLE_MAX)) return 'scheduled.error.title'
  if (!text(v.prompt, TASK_PROMPT_MAX)) return 'scheduled.error.prompt'
  const schedule = (v.schedule && typeof v.schedule === 'object' ? v.schedule : {}) as Record<string, unknown>
  if (!TASK_FREQUENCIES.includes(schedule.frequency as TaskFrequency)) return 'scheduled.error.frequency'
  if (typeof schedule.time !== 'string' || !TIME.test(schedule.time)) return 'scheduled.error.time'
  if (schedule.frequency === 'weekly' && !(Number.isInteger(schedule.weekday) && (schedule.weekday as number) >= 0 && (schedule.weekday as number) <= 6)) return 'scheduled.error.weekday'
  if (schedule.frequency === 'once' && !(typeof schedule.date === 'string' && dateFrom(schedule.date))) return 'scheduled.error.date'
  return 'scheduled.error.invalid'
}

/**
 * Étape 547 (audit) : une tâche « une seule fois » dont le moment est déjà passé serait acceptée, confirmée… et ne
 * partirait jamais (dueSlot ne regarde que l'après-création). Vrai = à refuser.
 */
export function onceInPast(schedule: TaskSchedule, now: Date): boolean {
  if (schedule.frequency !== 'once' || !schedule.date) return false
  const day = dateFrom(schedule.date)
  const time = TIME.exec(schedule.time)
  if (!day || !time) return false
  day.setHours(Number(time[1]), Number(time[2]), 0, 0)
  return day.getTime() <= now.getTime()
}

export function parseTaskDraft(value: unknown): TaskDraft | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const title = text(v.title, TASK_TITLE_MAX)
  const prompt = text(v.prompt, TASK_PROMPT_MAX)
  const schedule = parseSchedule(v.schedule)
  if (!title || !prompt || !schedule || typeof v.enabled !== 'boolean') return null
  if (v.id !== undefined && (typeof v.id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(v.id))) return null
  return { ...(typeof v.id === 'string' ? { id: v.id } : {}), title, prompt, schedule, enabled: v.enabled }
}

/** Une tâche relue du fichier : abîmée = écartée (les autres restent). */
export function parseStoredTask(value: unknown): ScheduledTask | null {
  const draft = parseTaskDraft(value)
  if (!draft?.id) return null
  const v = value as Record<string, unknown>
  if (typeof v.since !== 'string' || Number.isNaN(Date.parse(v.since))) return null
  const task: ScheduledTask = { ...(draft as TaskDraft & { id: string }), since: v.since }
  if (typeof v.lastSlot === 'string' && !Number.isNaN(Date.parse(v.lastSlot))) task.lastSlot = v.lastSlot
  const run = v.lastRun as Record<string, unknown> | undefined
  if (run && typeof run.at === 'string' && typeof run.ok === 'boolean') {
    task.lastRun = { at: run.at, ok: run.ok, ...(typeof run.error === 'string' ? { error: run.error } : {}) }
  }
  if (typeof v.conversationId === 'string') task.conversationId = v.conversationId
  return task
}

/** Le nom d'un jour (0 = dimanche, comme Date.getDay), dans la langue de Jaris. */
export function weekdayName(day: number): string {
  // Un dimanche connu (4 janvier 2026), décalé du bon nombre de jours.
  return new Intl.DateTimeFormat(currentLocale(), { weekday: 'long' }).format(new Date(2026, 0, 4 + day))
}

function formatTime(time: string): string {
  const [h, m] = time.split(':').map(Number)
  return new Intl.DateTimeFormat(currentLocale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(2026, 0, 1, h, m))
}

function formatDate(date: string): string {
  const [y, mo, d] = date.split('-').map(Number)
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'long' }).format(new Date(y, mo - 1, d))
}

/**
 * « Tous les jours à 08:00 », « Chaque lundi à 07:30 »… — une seule écriture pour la page des tâches ET la réponse de
 * Jaris quand il en crée une (étape 543).
 */
export function scheduleLabel(task: Pick<ScheduledTask, 'schedule'>): string {
  const { schedule } = task
  const time = formatTime(schedule.time)
  if (schedule.frequency === 'weekly') return t('scheduled.when.weekly', { weekday: weekdayName(schedule.weekday ?? 1), time })
  if (schedule.frequency === 'once') return t('scheduled.when.once', { date: formatDate(schedule.date ?? ''), time })
  return t(schedule.frequency === 'daily' ? 'scheduled.when.daily' : 'scheduled.when.weekdays', { time })
}

/** « 8 h », « 8h30 », « 8:05 », « 18 » → « 08:00 », « 08:30 », « 08:05 », « 18:00 » ; `null` si ce n'est pas une heure. */
export function normalizeTaskTime(value: unknown): string | null {
  const match = /^\s*([01]?\d|2[0-3])\s*(?:[:hH.]\s*([0-5]\d)?)?\s*$/.exec(String(value ?? ''))
  if (!match) return null
  return `${match[1].padStart(2, '0')}:${match[2] ?? '00'}`
}

/**
 * Étape 543 (Léo : « crée-moi une tâche planifiée tous les jours… » → Jaris a programmé un rappel UNIQUE en disant
 * qu'il se répéterait) : la demande parle de quelque chose qui se répète, ou nomme une tâche planifiée. Un PATRON
 * (« tous les… », « chaque… », « du lundi au vendredi »), pas une phrase précise.
 *
 * Étape 547 (audit) : cherché dans la CONSIGNE seulement — jamais dans un texte cité (« … », "…"), ni dans ce que la
 * personne dit d'elle-même (« le médicament que je prends tous les jours » ; « que tu… » reste : c'est la consigne
 * donnée à Jaris), ni après une négation (« pas tous les
 * jours », « sauf le lundi ») ; « tache planifiee » sans accents compte ; « le Daily Show » ne compte pas.
 */
export function asksForRecurringTask(request: string): boolean {
  const instruction = request
    .replace(/«[^»]*»|"[^"]*"|“[^”]*”/g, ' ')
    .replace(/\bqu(?:e\s+|['’]\s*)(?:je|j['’]|il|elle|on|nous|ils|elles)(?![\p{L}])[^,.;!?]*/giu, ' ')
    .replace(/(?<![\p{L}])(?:pas|plus|jamais|sauf|non|not|except)\s+(?:tous|toutes|chaque|every|daily)(?![\p{L}])/giu, ' ')
  return (
    /(?<![\p{L}])(t[âa]ches?\s+planifi[ée]e?s?|tous\s+les\s+(jours|matins|soirs|midis|lundis|mardis|mercredis|jeudis|vendredis|samedis|dimanches|semaines)|toutes\s+les\s+semaines|chaque\s+(jour|matin|soir|midi|semaine|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)|du\s+lundi\s+au\s+vendredi|every\s+(day|morning|evening|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|scheduled\s+task)(?![\p{L}])/iu.test(
      instruction
    ) || /(?<![\p{L}])(daily|weekdays)(?![\p{L}])/u.test(instruction)
  )
}
