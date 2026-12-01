import { randomUUID } from 'crypto'
import { join } from 'path'
import { UNREADABLE_DATA_DIR, readJsonDataFile, writeFileAtomic } from './atomicFile'
import { getDataRoot } from './dataLocation'
import { t } from '../../shared/i18n'
import { dueSlot, onceInPast, parseStoredTask, type ScheduledTask, type TaskDraft } from '../../shared/scheduledTasks'

/**
 * Étape 541 (Léo : « ajoute tâche planifiée comme ChatGPT et Claude » ; « PC éteint : la lancer au démarrage ») : les
 * tâches planifiées, gardées dans `scheduled-tasks.json` (OWNED_ENTRIES), et le planificateur qui les lance.
 *
 * Toutes les 30 s, chaque tâche dont l'heure prévue est passée et pas encore lancée part — une seule à la fois, une
 * seule fois même si plusieurs heures ont été manquées (dueSlot, shared/scheduledTasks.ts). L'heure lancée est notée
 * AVANT le lancement : un plantage ou une fermeture pendant la réponse ne la relance pas en boucle.
 */
export const SCHEDULED_TASKS_FILE = 'scheduled-tasks.json'
const storePath = join(getDataRoot(), SCHEDULED_TASKS_FILE)
const unreadableDir = join(getDataRoot(), UNREADABLE_DATA_DIR)

let writeChain: Promise<unknown> = Promise.resolve()
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task)
  writeChain = run.catch(() => undefined)
  return run
}

async function readTasks(): Promise<ScheduledTask[]> {
  const read = await readJsonDataFile(
    storePath,
    (value) => (Array.isArray(value) ? value.map(parseStoredTask).filter((task): task is ScheduledTask => task !== null) : null),
    unreadableDir,
    'scheduled-tasks'
  )
  return read.status === 'ok' ? read.value : []
}

async function writeTasks(tasks: ScheduledTask[]): Promise<void> {
  await writeFileAtomic(storePath, JSON.stringify(tasks, null, 2))
}

export function listScheduledTasks(): Promise<ScheduledTask[]> {
  return exclusive(readTasks)
}

/** Change une tâche relue juste avant (jamais une copie gardée de l'écran). Absente : rien. */
function updateTask(id: string, change: (task: ScheduledTask) => ScheduledTask): Promise<ScheduledTask | null> {
  return exclusive(async () => {
    const tasks = await readTasks()
    const index = tasks.findIndex((task) => task.id === id)
    if (index < 0) return null
    tasks[index] = change(tasks[index])
    await writeTasks(tasks)
    return tasks[index]
  })
}

/**
 * Crée ou modifie une tâche. Changer son heure ou la réactiver repart de maintenant (`since`) : une heure déjà passée
 * aujourd'hui ne la lance pas aussitôt.
 */
export function saveScheduledTask(draft: TaskDraft, now: Date = new Date()): Promise<ScheduledTask[]> {
  return exclusive(async () => {
    const tasks = await readTasks()
    const existing = draft.id ? tasks.find((task) => task.id === draft.id) : undefined
    if (draft.id && !existing) throw new Error(t('scheduled.error.notFound'))
    // Étape 547 (audit) : « une seule fois » à un moment déjà passé ne partirait jamais. Refusé à la création, ou quand
    // son moment change ; une tâche passée déjà lancée peut encore être renommée.
    const momentChanged = !existing || JSON.stringify(existing.schedule) !== JSON.stringify(draft.schedule) || (!existing.enabled && draft.enabled)
    if (draft.enabled && momentChanged && onceInPast(draft.schedule, now)) throw new Error(t('scheduled.error.past'))
    if (existing) {
      const rescheduled = JSON.stringify(existing.schedule) !== JSON.stringify(draft.schedule) || (!existing.enabled && draft.enabled)
      Object.assign(existing, { title: draft.title, prompt: draft.prompt, schedule: draft.schedule, enabled: draft.enabled })
      if (rescheduled) existing.since = now.toISOString()
    } else {
      tasks.push({ id: randomUUID(), title: draft.title, prompt: draft.prompt, schedule: draft.schedule, enabled: draft.enabled, since: now.toISOString() })
    }
    await writeTasks(tasks)
    // Étape 543 : une tâche créée par Jaris (outil create_scheduled_task) apparaît aussi sur la page déjà ouverte.
    environment?.onChanged()
    return tasks
  })
}

export function deleteScheduledTask(id: string): Promise<ScheduledTask[]> {
  return exclusive(async () => {
    const tasks = (await readTasks()).filter((task) => task.id !== id)
    await writeTasks(tasks)
    return tasks
  })
}

export interface ScheduledTaskEnvironment {
  /** Fait traiter la consigne par Jaris (converse, outils sans risque seulement) et rend sa réponse. */
  runPrompt: (task: ScheduledTask) => Promise<string>
  /** Écrit l'échange dans la conversation de la tâche (créée au besoin) et rend son identifiant. */
  writeResult: (task: ScheduledTask, reply: string) => Promise<string>
  /** Notification Windows : le résultat, ou le vrai message d'erreur. */
  notify: (task: ScheduledTask, text: string, ok: boolean, conversationId: string | undefined) => void
  /** La liste a changé (lancement en cours ou fini) : l'écran la relit. */
  onChanged: () => void
  now?: () => Date
}

let environment: ScheduledTaskEnvironment | null = null
let running: string | null = null
let timer: ReturnType<typeof setInterval> | null = null
/**
 * Étape 547 (audit) : l'heure déjà tentée de chaque tâche, en mémoire. Si l'écriture de `lastSlot` échoue (disque
 * plein, fichier tenu par un antivirus), la tâche n'est pas retentée — ni notifiée en erreur — toutes les 30 s.
 */
const attemptedSlots = new Map<string, string>()
/** Étape 547 (audit) : « Déplacer » les données en cours — rien ne se lance (Ollama est arrêté, le dossier change). */
let paused = false

export function pauseScheduledTasks(pause: boolean): void {
  paused = pause
}

/** La tâche en train de tourner (son identifiant), pour l'écran. */
export function runningScheduledTask(): string | null {
  return running
}

async function runTask(task: ScheduledTask, slot: Date | null): Promise<void> {
  const env = environment
  if (!env) return
  running = task.id
  env.onChanged()
  let ok = true
  let text: string
  let conversationId = task.conversationId
  try {
    // L'heure prévue d'abord : jamais relancée en boucle, même si la suite échoue ou si Jaris est fermé pendant.
    if (slot) attemptedSlots.set(task.id, slot.toISOString())
    if (slot) await updateTask(task.id, (current) => ({ ...current, lastSlot: slot.toISOString() }))
    const reply = await env.runPrompt(task)
    conversationId = await env.writeResult(task, reply)
    text = reply
  } catch (err) {
    ok = false
    text = err instanceof Error ? err.message : String(err)
  }
  const at = (env.now?.() ?? new Date()).toISOString()
  await updateTask(task.id, (current) => ({
    ...current,
    lastRun: ok ? { at, ok } : { at, ok, error: text },
    ...(conversationId ? { conversationId } : {})
  })).catch((err) => console.error('[jaris] Tâche planifiée non mise à jour :', err))
  running = null
  env.notify(task, text, ok, conversationId)
  env.onChanged()
}

/** Une vérification : lance la plus ancienne tâche due (une seule à la fois). */
export async function checkScheduledTasks(): Promise<void> {
  if (!environment || running || paused) return
  const now = environment.now?.() ?? new Date()
  const due = (await listScheduledTasks())
    .map((task) => ({ task, slot: dueSlot(task, now) }))
    .filter((entry): entry is { task: ScheduledTask; slot: Date } => entry.slot !== null)
    .sort((a, b) => a.slot.getTime() - b.slot.getTime())
  for (const { task } of due) {
    if (running || paused || !environment) return
    // Étape 547 (audit) : relue juste avant de partir — la tâche précédente a pu durer des minutes, pendant lesquelles
    // celle-ci a été supprimée, désactivée ou modifiée (sa consigne d'avant ne doit pas partir).
    const fresh = (await listScheduledTasks()).find((candidate) => candidate.id === task.id)
    const slot = fresh ? dueSlot(fresh, environment.now?.() ?? new Date()) : null
    if (!fresh || !slot || attemptedSlots.get(fresh.id) === slot.toISOString()) continue
    await runTask(fresh, slot)
  }
}

/** « Lancer maintenant » : sans toucher à l'heure prévue suivante. */
export async function runScheduledTaskNow(id: string): Promise<void> {
  if (!environment) throw new Error(t('scheduled.error.notReady'))
  if (running || paused) throw new Error(t('scheduled.error.busy'))
  const task = (await listScheduledTasks()).find((candidate) => candidate.id === id)
  if (!task) throw new Error(t('scheduled.error.notFound'))
  void runTask(task, null)
}

/** Démarre le planificateur : une vérification tout de suite (tâches manquées pendant que le PC était éteint), puis toutes les 30 s. */
export function startScheduledTasks(env: ScheduledTaskEnvironment, intervalMs = 30_000): void {
  environment = env
  if (timer) clearInterval(timer)
  timer = setInterval(() => void checkScheduledTasks().catch((err) => console.error('[jaris] Tâches planifiées :', err)), intervalMs)
  // Ne retient jamais un processus à lui seul (Jaris tourne de toute façon tant que sa fenêtre ou l'icône existe).
  timer.unref?.()
  void checkScheduledTasks().catch((err) => console.error('[jaris] Tâches planifiées :', err))
}

export function stopScheduledTasks(): void {
  if (timer) clearInterval(timer)
  timer = null
  environment = null
}
