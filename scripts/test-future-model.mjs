import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 614 (Léo : « tu vas mettre Futur Jaris, juste que le modèle arrive bientôt, il est à combien d'entraînement sur
 * 100, et le benchmark, et on l'actualise tout seul »). Ce qui est vérifié ici : le petit fichier public vient d'Internet,
 * donc il est revérifié champ par champ et ne peut rien afficher d'inventé ; une lecture qui échoue garde le dernier état
 * connu et le dit ; et Jaris ne lit ce fichier que quand la page le demande, jamais plus d'une fois par minute.
 */
const future = loadTsModule('shared/futureModel.ts')
const NOW = 1_800_000_000_000

const file = (more = {}) => ({
  modele: 'Jaris', parametres: 990_723_072, avancement: 0.123, jetons: 2_435_400_000, prevu_jetons: 19_800_000_000, maj: 1_799_999_700,
  examens: [
    { avancement: 0.02, note: 6.1, niveaux: [7, 7, 7, 4] },
    { avancement: 0.12, note: 24.5, niveaux: [30, 25, 28, 15] }
  ],
  ...more
})

test('le fichier public est revérifié champ par champ ; sans la bonne forme, rien n’est affiché', () => {
  const model = future.readFutureModel(file(), NOW)
  assert.deepEqual(model, {
    progress: 0.123, parameters: 990_723_072, updatedAt: 1_799_999_700_000,
    exams: [{ progress: 0.02, score: 6.1, levels: [7, 7, 7, 4] }, { progress: 0.12, score: 24.5, levels: [30, 25, 28, 15] }]
  })
  for (const bad of [null, 'texte', [], {}, file({ modele: 'Autre' }), file({ avancement: 1.2 }), file({ avancement: -0.1 }), file({ avancement: '12' }), file({ examens: 'non' })]) {
    assert.equal(future.readFutureModel(bad, NOW), null)
  }
  // Un examen abîmé (note hors de 0 à 100, trois niveaux au lieu de quatre, texte) est ignoré, pas affiché de travers.
  const odd = future.readFutureModel(file({ examens: [{ avancement: 0.5, note: 140, niveaux: [1, 2, 3, 4] }, { avancement: 0.5, note: 40, niveaux: [1, 2, 3] }, { avancement: 0.5, note: 40, niveaux: [1, 2, '3', 4] }, null, { avancement: 0.3, note: 12, niveaux: [1, 2, 3, 4] }] }), NOW)
  assert.deepEqual(odd.exams, [{ progress: 0.3, score: 12, levels: [1, 2, 3, 4] }])
  // Toujours dans l'ordre de l'entraînement, même si le fichier les donne en désordre.
  assert.deepEqual(future.readFutureModel(file({ examens: [...file().examens].reverse() }), NOW).exams.map((e) => e.progress), [0.02, 0.12])
  // Une date dans le futur, ou absente, n'est pas affichée ; une taille absurde non plus.
  assert.equal(future.readFutureModel(file({ maj: NOW / 1000 + 10 * 86_400 }), NOW).updatedAt, null)
  assert.equal(future.readFutureModel(file({ maj: 'hier' }), NOW).updatedAt, null)
  assert.equal(future.readFutureModel(file({ parametres: 0 }), NOW).parameters, null)
  // Avant tout entraînement : un vrai « pas encore commencé », pas une erreur.
  assert.deepEqual(future.readFutureModel(file({ avancement: 0, examens: [], parametres: 0 }), NOW), { progress: 0, parameters: null, updatedAt: 1_799_999_700_000, exams: [] })
})

test('des mois d’examens : la courbe garde 240 points bien répartis, le premier et le dernier compris', () => {
  const examens = Array.from({ length: 5000 }, (_, i) => ({ avancement: i / 5000, note: i / 100, niveaux: [1, 1, 1, 1] }))
  const { exams } = future.readFutureModel(file({ examens }), NOW)
  assert.equal(exams.length, future.FUTURE_EXAMS_SHOWN)
  assert.equal(exams[0].progress, 0)
  assert.equal(exams.at(-1).score, 49.99)
})

test('le niveau monte-t-il ? des moyennes, pas une seule note (un ou deux points bougent au hasard des questions)', () => {
  const exams = (scores) => scores.map((score, i) => ({ progress: i / 100, score, levels: [0, 0, 0, 0] }))
  assert.equal(future.levelTrend(exams([3])), null)
  assert.equal(future.levelTrend(exams([3, 9])).direction, 'up')
  assert.equal(future.levelTrend(exams([5, 6, 5, 6, 5, 7])).direction, 'flat')
  const down = future.levelTrend(exams([9, 10, 9, 5, 6, 5]))
  assert.equal(down.direction, 'down')
  assert.ok(Math.abs(down.first - 28 / 3) < 1e-9 && Math.abs(down.now - 16 / 3) < 1e-9)
  assert.equal(future.levelTrend(exams([2, 3, 4, 9, 10, 7])).direction, 'up', 'une mauvaise note au milieu d’une montée ne fait pas dire « baisse »')
})

// ---- La lecture ----------------------------------------------------------------------------------------------------

function loadService(answer) {
  const service = loadTsModule('electron/services/futureModel.ts', { '../../shared/futureModel': future })
  const calls = []
  service.setFutureFetchForTests(async (url, init) => {
    calls.push({ url, init })
    return answer(calls.length)
  })
  return { service, calls }
}
const ok = (body) => ({ ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })

test('la page demande : le fichier public est lu à son adresse, sans rien envoyer, et pas plus d’une fois par minute', async () => {
  const { service, calls } = loadService(() => ok(file({ maj: Math.round(Date.now() / 1000) - 300 })))
  const [first, same] = await Promise.all([service.futureModelView(), service.futureModelView()])
  assert.equal(calls.length, 1, 'deux demandes en même temps : une seule lecture')
  assert.equal(first, same)
  assert.deepEqual([first.failed, first.model.progress, first.model.exams.length], [false, 0.123, 2])
  assert.equal(calls[0].url, 'https://huggingface.co/datasets/Jaris53/jaris-suivi/resolve/main/suivi.json')
  assert.equal(calls[0].url, future.FUTURE_MODEL_URL)
  // Une simple lecture : ni corps, ni identifiant, ni jeton, et un délai pour ne jamais rester bloqué.
  assert.deepEqual(Object.keys(calls[0].init).sort(), ['headers', 'redirect', 'signal'])
  assert.deepEqual(calls[0].init.headers, { Accept: 'application/json' })
  assert.ok(calls[0].init.signal instanceof AbortSignal)
  await service.futureModelView()
  assert.equal(calls.length, 1, 'relu il y a moins d’une minute : pas de nouvelle lecture')
})

test('une lecture qui échoue garde le dernier état connu, et le dit', async () => {
  const answers = [
    () => ok(file()),
    () => { throw new TypeError('fetch failed') },
    () => ({ ok: false, status: 503, text: async () => 'en panne' }),
    () => ok('<html>pas du JSON</html>'),
    () => ok({ modele: 'Jaris', avancement: 7 }),
    () => ok('x'.repeat(future.FUTURE_MAX_BYTES + 1)),
    () => ok(file({ avancement: 0.5 }))
  ]
  const { service, calls } = loadService((n) => answers[n - 1]())
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  try {
    assert.equal((await service.futureModelView()).model.progress, 0.123)
    for (let i = 0; i < 5; i++) {
      now += service.FUTURE_FRESH_MS + 1
      const view = await service.futureModelView()
      assert.deepEqual([view.failed, view.model.progress], [true, 0.123], `échec ${i + 1} : l’ancien état reste`)
    }
    now += service.FUTURE_FRESH_MS + 1
    const back = await service.futureModelView()
    assert.deepEqual([back.failed, back.model.progress], [false, 0.5], 'Internet revenu : l’alerte s’efface')
    assert.equal(calls.length, 7)
  } finally {
    Date.now = realNow
  }
  // Jamais rien lu, et pas d'Internet : aucun modèle inventé.
  const never = loadService(() => { throw new TypeError('fetch failed') })
  assert.deepEqual(await never.service.futureModelView(), { model: null, failed: true })
})
