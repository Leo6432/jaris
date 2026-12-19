import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 593 (Léo : « on n'est pas prévenu quand il y a une mise à jour sur le Microsoft Store, et quand il faut mettre à
 * jour Ollama ») : Jaris ne vérifiait qu'au lancement et ne prévenait que dans la grande fenêtre. La surveillance
 * (updateWatch.ts) refait la vérification toutes les quelques heures et prévient par notification, une fois par
 * version.
 */
const { createUpdateWatch, UPDATE_RECHECK_MS } = loadTsModule('electron/services/updateWatch.ts')

function setup({ app = { status: null, error: null }, visible = false } = {}) {
  const state = { app, visible, notes: [], shown: [], errors: [], ollamaChecks: 0, timer: null, ollama: null, prepares: 0, prepare: { ready: '0.40.24' } }
  const watch = createUpdateWatch({
    checkApp: async () => {
      if (state.app instanceof Error) throw state.app
      return state.app
    },
    checkOllama: async () => {
      state.ollamaChecks += 1
      if (state.ollama) watch.ollamaStatus(state.ollama)
    },
    prepareOllama: async () => {
      state.prepares += 1
      if (state.prepare instanceof Error) throw state.prepare
      return state.prepare
    },
    notify: (kind, current, latest) => state.notes.push(`${kind} ${current} -> ${latest}`),
    bannerVisible: () => state.visible,
    onAppStatus: (status) => state.shown.push(status.latest),
    onError: (kind, error) => state.errors.push(`${kind}: ${error}`),
    setInterval: (run, ms) => { state.timer = { run, ms } }
  })
  return { state, watch }
}
const outdated = (latest, current = '0.105.2') => ({ status: { current, latest, outdated: true }, error: null })

test('la vérification est refaite toutes les quelques heures, pas seulement au lancement', async () => {
  const { state, watch } = setup({ app: { status: { current: '0.105.2', latest: '0.105.2', outdated: false }, error: null } })
  watch.start()
  assert.equal(state.timer.ms, UPDATE_RECHECK_MS)
  assert.ok(UPDATE_RECHECK_MS >= 60 * 60_000 && UPDATE_RECHECK_MS <= 12 * 60 * 60_000, 'ni trop souvent (GitHub, Store), ni une fois par jour')
  await state.timer.run()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.notes, [], 'à jour : personne n’est dérangé')
  assert.deepEqual(state.shown, ['0.105.2'], 'l’écran reçoit quand même l’état relu')
  // Une version sort PENDANT que Jaris tourne : la passe suivante prévient.
  state.app = outdated('0.106.0')
  await watch.recheck()
  assert.deepEqual(state.notes, ['app 0.105.2 -> 0.106.0'])
  assert.equal(state.ollamaChecks, 2, 'Ollama est revérifié à chaque passe')
})

test('une notification par version : jamais deux fois la même, une plus récente prévient de nouveau', async () => {
  const { state, watch } = setup({ app: outdated('0.106.0') })
  await watch.recheck()
  await watch.recheck()
  watch.appStatus({ current: '0.105.2', latest: '0.106.0', outdated: true })
  assert.deepEqual(state.notes, ['app 0.105.2 -> 0.106.0'])
  state.app = outdated('0.107.0')
  await watch.recheck()
  assert.deepEqual(state.notes, ['app 0.105.2 -> 0.106.0', 'app 0.105.2 -> 0.107.0'])
})

test('grande fenêtre devant : le bandeau suffit ; fenêtre refermée sans mise à jour : la notification passe', async () => {
  const { state, watch } = setup({ app: outdated('0.106.0'), visible: true })
  await watch.recheck()
  assert.deepEqual(state.notes, [])
  assert.deepEqual(state.shown, ['0.106.0'], 'le bandeau reçoit l’état')
  state.visible = false
  await watch.recheck()
  assert.deepEqual(state.notes, ['app 0.105.2 -> 0.106.0'])
})

test('l’Ollama de Jaris se met à jour tout seul : téléchargé une fois par version, personne n’est dérangé', async () => {
  const { state, watch } = setup()
  watch.ollamaStatus(null)
  watch.ollamaStatus({ current: '0.40.21', latest: null, outdated: false, embedded: true })
  watch.ollamaStatus({ current: '0.40.21', latest: '0.40.21', outdated: false, embedded: true })
  assert.equal(state.prepares, 0, 'à jour : rien à télécharger')
  state.ollama = { current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true }
  await watch.recheck()
  await watch.recheck()
  assert.equal(state.prepares, 1, 'un seul téléchargement de 1,6 Go par version')
  // Téléchargée : elle attend le prochain lancement de Jaris — toujours rien à annoncer.
  watch.ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true, ready: '0.40.24' })
  assert.deepEqual(state.notes, [])
  // Une version plus récente sort : nouveau téléchargement.
  watch.ollamaStatus({ current: '0.40.21', latest: '0.40.25', outdated: true, embedded: true })
  assert.equal(state.prepares, 2)
  assert.deepEqual(state.notes, [])
})

test('Ollama : prévenu seulement si la mise à jour automatique échoue, ou pour l’Ollama de Windows', async () => {
  const { state, watch } = setup()
  state.prepare = { error: 'Pas assez de place sur le disque C:.' }
  watch.ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.errors, ['ollama: Pas assez de place sur le disque C:.'], 'la vraie raison est gardée')
  // Le service rediffuse alors l'état avec « autoFailed » : la notification passe, sans nouveau téléchargement.
  watch.ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true, autoFailed: true })
  watch.ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true, autoFailed: true })
  assert.deepEqual(state.notes, ['ollama 0.40.21 -> 0.40.24'])
  assert.equal(state.prepares, 1)

  const windows = setup()
  windows.watch.ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: false })
  assert.equal(windows.state.prepares, 0, 'Jaris ne met pas à jour tout seul l’Ollama de Windows')
  assert.deepEqual(windows.state.notes, ['ollama 0.40.21 -> 0.40.24'])
})

test('vérification impossible : personne n’est dérangé, la vraie raison est gardée, la suivante repart', async () => {
  const { state, watch } = setup({ app: { status: null, error: 'Le Microsoft Store n’a pas répondu.' } })
  await watch.recheck()
  state.app = new Error('réseau coupé')
  await watch.recheck()
  assert.deepEqual(state.notes, [])
  assert.deepEqual(state.errors, ['app: Le Microsoft Store n’a pas répondu.', 'app: réseau coupé'])
  assert.equal(state.ollamaChecks, 2, 'un échec côté Jaris n’empêche pas de vérifier Ollama')
  state.app = outdated('0.106.0')
  await watch.recheck()
  assert.deepEqual(state.notes, ['app 0.105.2 -> 0.106.0'])
})

test('branchement : démarrage, passes périodiques, bouton d’Options et écran suivent le même état', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const path = (await import('node:path')).default
  const root = fileURLToPath(new URL('..', import.meta.url))
  const read = (...parts) => readFileSync(path.join(root, ...parts), 'utf8')
  const main = read('electron', 'main.ts')
  assert.match(main, /updateWatch\.start\(\)/)
  assert.match(main, /prepareOllama: \(\) => prepareOllamaUpdate\(\)/)
  assert.match(main, /onOllamaVersionStatus\(\(status\) => updateWatch\.ollamaStatus\(status\)\)/)
  assert.match(main, /checkAppFreshness\(\)\.then\(/)
  assert.match(main, /broadcast\(IPC_CHANNELS\.appVersionStatusChanged, result\.status\)/, 'le bouton d’Options met le bandeau à jour')
  assert.match(read('electron', 'preload.ts'), /onAppVersionStatus: .*IPC_CHANNELS\.appVersionStatusChanged/)
  const app = read('src', 'App.tsx')
  assert.match(app, /window\.jaris\.onOllamaVersionStatus\(setOllamaVersionStatus\)/)
  assert.match(app, /window\.jaris\.onAppVersionStatus\(setAppVersionStatus\)/)
})
