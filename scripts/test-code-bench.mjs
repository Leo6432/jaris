import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { TASKS } from './code-bench/tasks.mjs'
import { grade, materialize, writeFiles } from './code-bench/lib.mjs'

/**
 * Étape 590 — le banc de mesure du mode Code doit lui-même être juste : pour CHAQUE tâche, les tests cachés échouent
 * sur le dépôt de départ (sinon la tâche est « réussie » sans rien faire) et passent avec la solution de référence
 * (sinon elle est infaisable, et ferait baisser la note de n'importe quel harness).
 */
const root = mkdtempSync(join(tmpdir(), 'jaris-code-bench-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

test('au moins 20 tâches, chacune complète', () => {
  const names = Object.keys(TASKS)
  assert.ok(names.length >= 20, `${names.length} tâches`)
  for (const name of names) {
    const task = TASKS[name]
    assert.ok(task.prompt.trim().length > 20, `${name} : demande`)
    assert.ok(task.files['package.json'], `${name} : package.json`)
    assert.ok(Object.keys(task.hidden).every((path) => path.startsWith('test/')), `${name} : tests cachés dans test/`)
    assert.ok(Object.keys(task.solution).length > 0, `${name} : solution`)
    // La demande ne dit pas de lancer les tests : c'est au harness d'y penser (boucle « teste et corrige »).
    assert.doesNotMatch(task.prompt, /npm test/, `${name} : la demande ne souffle pas « npm test »`)
  }
})

for (const [name, task] of Object.entries(TASKS)) {
  test(`tâche ${name} : les tests cachés échouent au départ et passent avec la solution`, { concurrency: true }, async () => {
    const before = join(root, `${name}-avant`)
    materialize(task, before)
    const start = await grade(task, before)
    assert.equal(start.solved, false, `${name} : déjà réussie sans rien faire`)

    const after = join(root, `${name}-apres`)
    materialize(task, after)
    writeFiles(after, task.solution)
    const done = await grade(task, after)
    assert.equal(done.solved, true, `${name} : la solution de référence échoue\n${done.output.slice(-1500)}`)
  })
}
