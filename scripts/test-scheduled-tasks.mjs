import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 541 (Léo : « ajoute tâche planifiée comme ChatGPT et Claude » ; PC éteint : « la lancer au démarrage ») : le
 * calcul des heures prévues (heure locale), la règle « une seule fois même si plusieurs heures ont été manquées », la
 * vérification de ce que l'écran envoie, et le planificateur (fichier, lancement, notification, erreur réelle).
 */
const nodeRequire = createRequire(import.meta.url)
const shared = loadTsModule('shared/scheduledTasks.ts')
const atomicFile = loadTsModule('electron/services/atomicFile.ts', { fs: nodeRequire('fs'), 'fs/promises': nodeRequire('fs/promises'), path: nodeRequire('path') })
const sharedPath = '../../shared/scheduledTasks'

function loadService(dataRoot) {
  return loadTsModule('electron/services/scheduledTasks.ts', {
    crypto: nodeRequire('crypto'),
    path: nodeRequire('path'),
    './dataLocation': { getDataRoot: () => dataRoot },
    './atomicFile': atomicFile,
    [sharedPath]: shared
  })
}

// Dimanche 29 novembre 2026, 10:00 (heure locale).
const at = (d, h = 10, m = 0) => new Date(2026, 10, d, h, m)

test('étape 541 : dernière et prochaine heure prévue — tous les jours, en semaine, chaque semaine, une fois', () => {
  const daily = { frequency: 'daily', time: '08:00' }
  assert.equal(shared.lastSlot(daily, at(29)).getTime(), at(29, 8).getTime())
  assert.equal(shared.nextSlot(daily, at(29)).getTime(), at(30, 8).getTime())
  assert.equal(shared.lastSlot(daily, at(29, 7, 59)).getTime(), at(28, 8).getTime(), 'avant 8 h : celle d’hier')
  // Dimanche 29 : la dernière heure « en semaine » est vendredi 27, la prochaine lundi 30.
  const weekdays = { frequency: 'weekdays', time: '18:00' }
  assert.equal(shared.lastSlot(weekdays, at(29)).getTime(), at(27, 18).getTime())
  assert.equal(shared.nextSlot(weekdays, at(29)).getTime(), at(30, 18).getTime())
  const monday = { frequency: 'weekly', weekday: 1, time: '07:30' }
  assert.equal(shared.lastSlot(monday, at(29)).getTime(), at(23, 7, 30).getTime())
  assert.equal(shared.nextSlot(monday, at(29)).getTime(), at(30, 7, 30).getTime())
  const once = { frequency: 'once', date: '2026-12-01', time: '09:15' }
  assert.equal(shared.lastSlot(once, at(29)), null)
  assert.equal(shared.nextSlot(once, at(29)).getTime(), new Date(2026, 11, 1, 9, 15).getTime())
  assert.equal(shared.nextSlot(once, new Date(2026, 11, 2)), null, 'une seule fois : plus jamais après')
})

test('étape 541 : à lancer — une seule fois même si plusieurs jours ont été manqués, jamais avant la création/modification', () => {
  const task = { id: 'a', title: 'Nouvelles', prompt: 'Résume', enabled: true, schedule: { frequency: 'daily', time: '08:00' }, since: at(20).toISOString() }
  // PC éteint du 25 au 29 : à l'allumage, UNE heure due (celle d'aujourd'hui), pas cinq.
  assert.equal(shared.dueSlot({ ...task, lastSlot: at(24, 8).toISOString() }, at(29)).getTime(), at(29, 8).getTime())
  assert.equal(shared.dueSlot({ ...task, lastSlot: at(29, 8).toISOString() }, at(29)), null, 'déjà lancée')
  // Créée (ou modifiée) à 9 h pour 8 h : rien aujourd'hui, demain 8 h.
  assert.equal(shared.dueSlot({ ...task, since: at(29, 9).toISOString() }, at(29)), null)
  assert.equal(shared.dueSlot({ ...task, since: at(29, 9).toISOString() }, at(30, 8, 1)).getTime(), at(30, 8).getTime())
  assert.equal(shared.dueSlot({ ...task, enabled: false }, at(29)), null, 'désactivée')
})

test('étape 541 : ce que l’écran envoie est revérifié — heure, jour, date réelle, longueurs, identifiant', () => {
  const ok = { title: ' Nouvelles ', prompt: 'Résume', enabled: true, schedule: { frequency: 'daily', time: '08:00' } }
  assert.deepEqual(shared.parseTaskDraft(ok), { ...ok, title: 'Nouvelles' })
  const bad = [
    { ...ok, title: '' },
    { ...ok, prompt: 'x'.repeat(shared.TASK_PROMPT_MAX + 1) },
    { ...ok, schedule: { frequency: 'daily', time: '25:00' } },
    { ...ok, schedule: { frequency: 'weekly', time: '08:00', weekday: 7 } },
    { ...ok, schedule: { frequency: 'once', time: '08:00', date: '2026-02-31' } },
    { ...ok, schedule: { frequency: 'hourly', time: '08:00' } },
    { ...ok, enabled: 'true' },
    { ...ok, id: '../profile' }
  ]
  for (const draft of bad) assert.equal(shared.parseTaskDraft(draft), null, JSON.stringify(draft))
})

test('étape 541 : le planificateur lance la tâche due une fois, écrit le résultat, notifie ; une erreur garde son vrai message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-taches-'))
  let service
  try {
    service = loadService(dir)
    let now = at(28, 12)
    await service.saveScheduledTask({ title: 'Nouvelles', prompt: 'Résume les nouvelles', enabled: true, schedule: { frequency: 'daily', time: '08:00' } }, now)
    await service.saveScheduledTask({ title: 'Panne', prompt: 'Échoue', enabled: true, schedule: { frequency: 'daily', time: '09:00' } }, now)
    const runs = []
    const notes = []
    service.startScheduledTasks(
      {
        runPrompt: async (task) => {
          runs.push(task.title)
          if (task.title === 'Panne') throw new Error('Ollama ne répond pas.')
          return 'Voici les nouvelles.'
        },
        writeResult: async () => 'conv-1',
        notify: (task, text, ok, conversationId) => notes.push({ title: task.title, text, ok, conversationId }),
        onChanged: () => {},
        now: () => now
      },
      1e9
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(runs, [], 'rien avant l’heure (créées à 12 h, 8 h et 9 h déjà passées)')
    // Le lendemain à 10 h, Jaris rallumé : les deux partent, une fois chacune, dans l'ordre des heures.
    now = at(29, 10)
    await service.checkScheduledTasks()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(runs, ['Nouvelles', 'Panne'])
    await service.checkScheduledTasks()
    assert.deepEqual(runs, ['Nouvelles', 'Panne'], 'pas relancées')
    assert.deepEqual(notes, [
      { title: 'Nouvelles', text: 'Voici les nouvelles.', ok: true, conversationId: 'conv-1' },
      { title: 'Panne', text: 'Ollama ne répond pas.', ok: false, conversationId: undefined }
    ])
    const stored = JSON.parse(readFileSync(join(dir, 'scheduled-tasks.json'), 'utf8'))
    assert.equal(stored[0].conversationId, 'conv-1')
    assert.equal(stored[0].lastSlot, at(29, 8).toISOString())
    assert.equal(stored[1].lastRun.ok, false)
    assert.equal(stored[1].lastRun.error, 'Ollama ne répond pas.')
    // Changer l'heure repart de maintenant : 7 h (déjà passée) ne relance rien aujourd'hui.
    await service.saveScheduledTask({ id: stored[0].id, title: 'Nouvelles', prompt: 'Résume', enabled: true, schedule: { frequency: 'daily', time: '07:00' } }, now)
    await service.checkScheduledTasks()
    assert.deepEqual(runs, ['Nouvelles', 'Panne'])
  } finally {
    service?.stopScheduledTasks()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('étape 541 : une tâche planifiée n’a que des outils sans risque (liste blanche) ; le fichier suit « Déplacer »', () => {
  const access = loadTsModule('electron/services/scheduledTaskAccess.ts')
  assert.deepEqual([...access.SCHEDULED_TASK_TOOLS].sort(), ['get_system_stats', 'read_web_page', 'recall_memory', 'remember', 'search_web'])
  for (const tool of ['type_text', 'click', 'open_app', 'look_at_screen', 'shutdown_pc', 'run_command']) {
    assert.equal(access.SCHEDULED_TASK_TOOLS.has(tool), false, tool)
  }
  const storage = readFileSync(new URL('../electron/services/storageRoot.ts', import.meta.url), 'utf8')
  assert.match(storage, /'scheduled-tasks\.json',/)
  assert.match(storage, /'scheduled-tasks\.json': 'merge-reminders'/)
})

// Étape 543 : ce que Jaris reconnaît comme « qui se répète », et l'heure dite à sa façon.
test('étape 543 : une demande qui se répète, une heure dite librement', () => {
  for (const yes of ['Crée une tâche planifiée pour la météo', 'tous les jours à 8 h', 'chaque lundi matin', 'du lundi au vendredi à 18 h', 'every morning at 7', 'Tous les matins, dis-moi la météo']) {
    assert.equal(shared.asksForRecurringTask(yes), true, yes)
  }
  for (const no of ['rappelle-moi dans 20 minutes', 'à 18 h, rappelle-moi le linge', 'tout le monde est là', 'chaque fois que tu veux']) {
    assert.equal(shared.asksForRecurringTask(no), false, no)
  }
  assert.deepEqual(['8', '8h', '8 h 30', '08:05', '18h00', '7.45', '23:59'].map(shared.normalizeTaskTime), ['08:00', '08:00', '08:30', '08:05', '18:00', '07:45', '23:59'])
  for (const bad of ['24:00', '8h75', 'midi', '', undefined]) assert.equal(shared.normalizeTaskTime(bad), null, String(bad))
  assert.equal(shared.scheduleLabel({ schedule: { frequency: 'daily', time: '08:00' } }), 'Tous les jours à 08:00')
})
