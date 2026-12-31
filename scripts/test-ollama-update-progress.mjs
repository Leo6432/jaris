import { withI18n } from './i18n-test-module.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { jarisLocalDirFor } from './jaris-local-dir-fake.mjs'
import { unpackSpaceFor } from './unpack-space-fake.mjs'
import { zipArchiveFor } from './zip-archive-fake.mjs'
import { loadTsModule } from './load-ts-module.mjs'

const rendererRecovery = loadTsModule('electron/services/rendererRecovery.ts')

/**
 * Étape 336 — l'Ollama de Jaris (ollamaEngine.ts) et le bouton d'Options qui l'installe ou le met à jour
 * (updateOllama, dependencyServices.ts). Les deux modules RÉELS sont chargés ensemble, sur un vrai dossier
 * temporaire ; seuls internet, le serveur Ollama et les programmes Windows (tar.exe, PowerShell, taskkill) sont
 * simulés par une fausse machine qui sait quelle version d'Ollama tourne.
 *
 * Ce qui est verrouillé :
 *  - passer de l'Ollama de Windows à celui de Jaris, avec l'avancement réel du téléchargement (étape 112 :
 *    1,6 Go sans signe de vie se lit comme un blocage) ;
 *  - une mise à jour qui démarre la nouvelle version, vérifie son numéro, et efface l'ancienne seulement après ;
 *  - une nouvelle version qui ne démarre pas : retour à l'ancienne, rien de perdu ;
 *  - un fichier dont l'empreinte ne correspond pas : rien n'est installé ni lancé.
 */
const projectRoot = fileURLToPath(new URL('..', import.meta.url))

function compile(relativePath) {
  return ts.transpileModule(readFileSync(join(projectRoot, relativePath), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
}

/**
 * Horloge rapide : les attentes de quelques secondes (serveur qui démarre, port qui se libère) passent en un
 * tour de boucle, sinon un démarrage raté coûterait 30 vraies secondes au test.
 */
function fastClock() {
  let now = 0
  const timers = new Map()
  let next = 1
  return {
    setTimeout: (fn, ms = 0) => {
      const id = next++
      timers.set(id, true)
      setImmediate(() => {
        if (!timers.delete(id)) return
        now += ms
        fn()
      })
      return { unref() {}, id }
    },
    clearTimeout: (handle) => timers.delete(handle?.id),
    Date: class extends Date {
      static now() {
        return now
      }
    }
  }
}

const ZIP_CONTENT = {
  '0.40.4': 'paquet officiel 0.40.4',
  '0.40.5': 'paquet officiel 0.40.5'
}
const sha = (text) => createHash('sha256').update(text).digest('hex')

/**
 * La fausse machine : `running` est la version d'Ollama qui répond sur le port de Jaris, `broken` les versions qui
 * ne démarrent jamais, `latest` la dernière publiée sur GitHub.
 */
// Étape 593 : `reuseRoot` = le même disque au lancement SUIVANT de Jaris (services neufs, plus aucun Ollama en route).
function setupMachine({ latest = '0.40.5', installed = null, broken = [], corrupt = false, windowsOllama = false, tarError = null, free = undefined, exitCodes = {}, reuseRoot = null } = {}) {
  const root = reuseRoot ?? mkdtempSync(join(tmpdir(), 'jaris-ollama-engine-'))
  const localAppData = join(root, 'local')
  const machine = { root, localAppData, latest, broken, running: null, downloads: [], spawns: [], host: 'http://127.0.0.1:11434' }
  const engineDir = join(localAppData, 'Jaris', 'ollama-engine')
  mkdirSync(engineDir, { recursive: true })
  if (installed) {
    mkdirSync(join(engineDir, 'versions', installed), { recursive: true })
    writeFileSync(join(engineDir, 'versions', installed, 'ollama.exe'), `ollama ${installed}`)
    writeFileSync(join(engineDir, 'current.json'), JSON.stringify({ version: installed }))
    machine.running = installed
  }
  const engineUrl = 'http://127.0.0.1:11435'

  machine.fetch = async (url) => {
    url = String(url)
    // Étape 564 : un Ollama de Windows qui répond (installé à part, avant celui de Jaris).
    if (windowsOllama && url.startsWith('http://127.0.0.1:11434')) return { ok: true, json: async () => ({ models: [] }) }
    if (url.startsWith(engineUrl)) {
      if (!machine.running) throw new Error('connexion refusée')
      if (url.endsWith('/api/version')) return { ok: true, json: async () => ({ version: machine.running }) }
      return { ok: true, json: async () => ({ models: [] }) }
    }
    if (url.includes('api.github.com/repos/ollama/ollama/releases/latest')) {
      return { ok: true, json: async () => ({ tag_name: `v${machine.latest}` }) }
    }
    if (url.endsWith('/sha256sum.txt')) {
      const version = /\/v([^/]+)\/sha256sum\.txt$/.exec(url)[1]
      return { ok: true, text: async () => `${'0'.repeat(64)}  ./ollama-windows-arm64.zip\n${sha(ZIP_CONTENT[version])}  ./ollama-windows-amd64.zip\n` }
    }
    throw new Error(`connexion refusée : ${url}`)
  }

  const fakeProcess = { platform: 'win32', env: { ...process.env, LOCALAPPDATA: localAppData, SystemRoot: 'C:\\Windows' } }

  const childProcess = {
    execFile: (_file, args, _opts, cb) => {
      // Étape 564 : tar.exe qui échoue (disque plein, antivirus) avec sa vraie sortie, une ligne par fichier.
      if (tarError) return cb(new Error(tarError))
      // tar.exe -xf <zip> -C <dossier> : le paquet contient ollama.exe à sa racine.
      const zip = args[1]
      const destination = args[3]
      writeFileSync(join(destination, 'ollama.exe'), readFileSync(zip, 'utf8'))
      cb(null)
    },
    execSync: (command) => {
      if (/taskkill \/pid/.test(command)) machine.running = null
      return ''
    },
    exec: (_command, _opts, cb) => cb?.(null, { stdout: '', stderr: '' }),
    spawn: (file, _args, options = {}) => {
      const handlers = {}
      const proc = { pid: 4242, unref() {}, on: (event, cb) => ((handlers[event] = cb), proc) }
      const exe = options.env?.JARIS_OLLAMA_EXE
      if (exe) {
        const version = /versions[\\/]([^\\/]+)[\\/]ollama\.exe$/.exec(exe)[1]
        machine.spawns.push({ version, env: options.env })
        // Étape 568 : un Ollama qui s'arrête tout de suite (bibliothèque bloquée, manquante…) avec son code de sortie.
        if (version in exitCodes) setImmediate(() => handlers.exit?.(exitCodes[version]))
        else if (!machine.broken.includes(version)) machine.running = version
      } else if (file === 'powershell.exe') {
        // Arrêt des restes d'un lancement précédent (stopStrayEngines).
        machine.running = null
        setImmediate(() => handlers.close?.(0))
      }
      return proc
    }
  }

  const clock = fastClock()
  const wrap = (relativePath, requireShim) => {
    const exports = {}
    vm.runInThisContext(`(function (exports, module, require, process, setTimeout, clearTimeout, Date, fetch) { ${compile(relativePath)} })`)(
      exports,
      { exports },
      withI18n((id) => (id === './jarisLocalDir' ? jarisLocalDirFor(fakeProcess) : id === './modelSharing' ? { shareModels: async () => false } : requireShim(id))),
      fakeProcess,
      clock.setTimeout,
      clock.clearTimeout,
      clock.Date,
      machine.fetch
    )
    return exports
  }

  const engine = wrap('electron/services/ollamaEngine.ts', (id) => {
    if (id === 'child_process') return childProcess
    if (id === './download') {
      return {
        downloadToFile: async (url, destination, options) => {
          machine.downloads.push(url)
          const version = /\/v([^/]+)\/ollama-windows-amd64\.zip$/.exec(url)[1]
          const content = corrupt ? 'fichier abîmé en route' : ZIP_CONTENT[version]
          const total = 1_610_612_736
          for (const percent of [0, 50, 100]) options?.onProgress?.({ receivedBytes: Math.round(total * (percent / 100)), totalBytes: total, percent })
          writeFileSync(destination, content)
          return content.length
        }
      }
    }
    if (id === './ollamaModelsVariable') return { countOllamaModels: async () => 0 }
    if (id === './systemResources') return { detectRamGb: () => 16, promptCacheGb: () => 1, CONTEXT_CHECKPOINTS: 4 }
    if (id === './unpackSpace') return unpackSpaceFor(free)
    if (id === './zipArchive') return zipArchiveFor(childProcess)
    if (id === 'os') return { homedir: () => join(root, 'home') }
    if (id === 'fs') return nodeFs
    if (id === 'fs/promises') return fsPromises
    if (id === 'crypto' || id === 'path') return id === 'crypto' ? { createHash } : { join }
    throw new Error(`module non simulé (ollamaEngine) : ${id}`)
  })

  // Étape 576 : le vrai stopProgramsIn.ts, avec le faux child_process de la machine simulée.
  const stopPrograms = wrap('electron/services/stopProgramsIn.ts', (id) => {
    if (id === 'child_process') return childProcess
    if (id === 'fs/promises') return fsPromises
    throw new Error(`module non simulé (stopProgramsIn) : ${id}`)
  })
  const services = wrap('electron/services/dependencyServices.ts', (id) => {
    if (id === './ollamaEngine') return engine
    if (id === './stopProgramsIn') return stopPrograms
    if (id === 'child_process') return childProcess
    if (id === 'fs') return { mkdirSync: () => {} }
    if (id === 'fs/promises') return { rm: fsPromises.rm, rmdir: async () => {} }
    if (id === 'path') return { join, basename: (p) => p.split('/').pop(), dirname: (p) => p.split('/').slice(0, -1).join('/') }
    if (id === 'util') return { promisify: () => async () => ({ stdout: '', stderr: '' }) }
    if (id.endsWith('/storageRoot')) return { downloadsDir: () => root, getStorageRoot: () => null }
    if (id.endsWith('/config')) {
      return {
        config: { ollama: { get host() { return machine.host }, get localHost() { return machine.host } } },
        setOllamaHost: (host) => (machine.host = host),
        WINDOWS_OLLAMA_HOST: 'http://127.0.0.1:11434'
      }
    }
    if (id.endsWith('/appLauncher')) return { didAppLaunch: () => true, openApp: async () => '' }
    if (id.endsWith('/download')) return { downloadToFile: async () => 0 }
    if (id.endsWith('/formatBytes')) return { formatBytes: (n) => `${n} o` }
    // Étape 568 : le code de sortie d'Ollama écrit comme Windows (0xC0000135), avec le vrai module.
    if (id === './rendererRecovery') return rendererRecovery
    if (id === './smartAppControl') return { explainIfAppControlBlocks: async (message) => message }
    throw new Error(`module non simulé (dependencyServices) : ${id}`)
  })

  machine.engineDir = engineDir
  machine.current = () => JSON.parse(readFileSync(join(engineDir, 'current.json'), 'utf8')).version
  machine.versions = () => (existsSync(join(engineDir, 'versions')) ? nodeFs.readdirSync(join(engineDir, 'versions')).sort() : [])
  machine.cleanup = () => rmSync(root, { recursive: true, force: true })
  return { machine, services, engine }
}

test("Ollama de Windows → Ollama de Jaris : avancement réel, bascule sans redémarrer Jaris", async () => {
  const { machine, services } = setupMachine({ latest: '0.40.5' })
  const recu = []
  const result = await services.updateOllama((progress) => recu.push(progress))

  assert.equal(result.success, true, result.message)
  assert.match(result.message, /0\.40\.5/)
  assert.deepEqual(recu.filter((p) => p.phase === 'download').map((p) => p.percent), [0, 50, 100])
  assert.equal(recu.at(-1).phase, 'install', 'la fin du téléchargement doit être annoncée')
  assert.equal(machine.current(), '0.40.5')
  assert.equal(machine.running, '0.40.5')
  assert.equal(machine.host, 'http://127.0.0.1:11435', "Jaris doit interroger son propre Ollama, sur son propre port")
  assert.equal(machine.spawns[0].env.OLLAMA_HOST, '127.0.0.1:11435')
  assert.ok(machine.spawns[0].env.OLLAMA_MODELS, 'le dossier des modèles doit être passé au moteur')
  assert.equal(services.getOllamaVersionStatus().embedded, true)
  assert.deepEqual(machine.versions(), ['0.40.5'])
  assert.ok(!existsSync(join(machine.engineDir, 'download', 'ollama-0.40.5.zip')), 'le paquet de 1,6 Go doit être effacé après usage')
  machine.cleanup()
})

test('mise à jour : la nouvelle version démarre, son numéro est vérifié, puis seulement l’ancienne est effacée', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.4', latest: '0.40.5' })
  await services.ensureOllamaRunning(() => {})
  const result = await services.updateOllama()

  assert.equal(result.success, true, result.message)
  assert.equal(machine.running, '0.40.5')
  assert.equal(machine.current(), '0.40.5')
  assert.deepEqual(machine.versions(), ['0.40.5'])
  assert.equal(services.getOllamaVersionStatus().outdated, false)
  machine.cleanup()
})

test('une nouvelle version qui ne démarre pas : retour à l’ancienne, rien de perdu', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.4', latest: '0.40.5', broken: ['0.40.5'] })
  await services.ensureOllamaRunning(() => {})
  const result = await services.updateOllama()

  assert.equal(result.success, false)
  assert.match(result.message, /0\.40\.5/)
  assert.equal(machine.current(), '0.40.4', 'la version qui marchait doit rester notée en service')
  assert.equal(machine.running, '0.40.4', 'la version qui marchait doit tourner de nouveau')
  assert.deepEqual(machine.versions(), ['0.40.4'], 'la version qui ne démarre pas est effacée, jamais l’autre')
  machine.cleanup()
})

test('un fichier dont l’empreinte ne correspond pas : rien n’est installé ni arrêté', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.4', latest: '0.40.5', corrupt: true })
  await services.ensureOllamaRunning(() => {})
  const spawnsBefore = machine.spawns.length
  const result = await services.updateOllama()

  assert.equal(result.success, false)
  assert.match(result.message, /0\.40\.5/)
  assert.equal(machine.running, '0.40.4', 'le serveur en service ne doit même pas être arrêté')
  assert.equal(machine.spawns.length, spawnsBefore)
  assert.deepEqual(machine.versions(), ['0.40.4'])
  assert.equal(machine.current(), '0.40.4')
  machine.cleanup()
})

test('déjà à jour : aucun téléchargement', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.5', latest: '0.40.5' })
  await services.ensureOllamaRunning(() => {})
  const result = await services.updateOllama()
  assert.equal(result.success, true)
  assert.deepEqual(machine.downloads, [])
  machine.cleanup()
})

test('premier lancement : Jaris installe son Ollama et le démarre', async () => {
  const { machine, services } = setupMachine({ latest: '0.40.5' })
  assert.equal(await services.isOllamaInstalled(), false)
  const messages = []
  assert.equal(await services.installOllamaSilently((message) => messages.push(message)), true, messages.join(' | '))
  assert.equal(await services.isOllamaInstalled(), true)
  assert.equal(machine.running, '0.40.5')
  assert.ok(messages.some((m) => /1610612736 o/.test(m)), `taille du téléchargement absente : ${messages.join(' | ')}`)
  machine.cleanup()
})

test('jamais une version qui ressemble à un chemin', async () => {
  const { machine, engine } = setupMachine()
  for (const bad of ['../../Windows', '0.40', 'v0.40.5', '0.40.5/../x']) assert.equal(engine.isValidEngineVersion(bad), false, bad)
  assert.equal(engine.isValidEngineVersion('0.40.4-rc1'), true)
  assert.equal(engine.checksumFor('abc  ./ollama-windows-amd64.zip'), null, 'une empreinte mal formée ne vaut rien')
  machine.cleanup()
})

test('aucun téléchargement du dépôt ne se fait en silence', () => {
  // Garde pour la suite : c'est précisément l'oubli d'un `onProgress` sur UN seul appel (le plus lourd) qui a
  // produit le blocage apparent de l'étape 112. Un futur téléchargement ajouté sans avancement se lirait pareil.
  const fichiers = globSync('electron/**/*.ts', { cwd: projectRoot })
  const appels = []
  for (const fichier of fichiers) {
    const source = ts.transpileModule(readFileSync(join(projectRoot, fichier), 'utf8'), {
      compilerOptions: { removeComments: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    }).outputText
    // La définition elle-même (download.ts) n'est pas un appel.
    for (const match of source.matchAll(/downloadToFile\(([\s\S]{0,400}?)\)\s*[;\n]/g)) {
      if (fichier.endsWith('download.ts')) continue
      appels.push({ fichier, args: match[1] })
    }
  }
  assert.ok(appels.length >= 3, `motif de détection des téléchargements en panne : ${appels.length} appel(s)`)
  const muets = appels.filter((appel) => !appel.args.includes('onProgress')).map((appel) => appel.fichier)
  assert.deepEqual(muets, [], `téléchargement(s) sans le moindre signe de vie : ${muets.join(', ')}`)
})

// Étape 564 (Léo, capture d'un utilisateur du Store) : la sortie de tar.exe telle qu'elle s'affichait, une ligne par fichier.
const TAR_WALL = [
  'Command failed: C:\\Windows\\System32\\tar.exe -xf C:\\Users\\Vuk\\Jaris\\ollama-engine\\download\\ollama-0.40.5.zip -C C:\\Users\\Vuk\\Jaris\\ollama-engine\\versions\\0.40.5.partial',
  ...Array.from({ length: 40 }, (_, i) => `tar.exe: lib/ollama/ggml-cpu-${i}.dll: Can't create '\\\\?\\C:\\Users\\Vuk\\Jaris\\ollama-engine\\versions\\0.40.5.partial\\lib\\ollama\\ggml-cpu-${i}.dll'`),
  'tar.exe: lib/ollama/ggml-base.dll: Write failed',
  'tar.exe: Error exit delayed from previous errors.'
].join('\n')

test('étape 564 : Windows refuse d’écrire (place libre) → une phrase qui nomme le dossier et l’antivirus, jamais le mur de tar.exe', async () => {
  const { machine, services } = setupMachine({ latest: '0.40.5', tarError: TAR_WALL, free: async () => 40 * 1024 ** 3 })
  const messages = []
  assert.equal(await services.installOllamaSilently((message) => messages.push(message)), false)
  const shown = messages.at(-1)
  assert.match(shown, /Windows a refusé d'écrire les fichiers d'Ollama dans .*ollama-engine, très souvent à cause de l'antivirus/)
  assert.doesNotMatch(shown, /Command failed|partial/)
  assert.ok(shown.length < 500, `message trop long (${shown.length} caractères) : ${shown}`)
  assert.match(shown, /Détail : lib\/ollama\/ggml-cpu-0\.dll: Can't create$/, 'une seule ligne de détail, sans le chemin complet')
  assert.ok(existsSync(join(machine.engineDir, 'download', 'ollama-0.40.5.zip')), 'le paquet vérifié est gardé pour le prochain essai')
  assert.deepEqual(machine.versions(), [], 'rien de décompressé à moitié ne reste')
  machine.cleanup()
})

test('étape 564 : écran des modèles sans Ollama (installation ratée au premier lancement) → réinstallé, pas « redémarre ton PC »', async () => {
  const { machine, services } = setupMachine({ latest: '0.40.5' })
  const lines = []
  await services.ensureOllamaInstalled((line) => lines.push(line))
  assert.equal(await services.isOllamaInstalled(), true)
  assert.equal(machine.running, '0.40.5')
  assert.ok(lines.some((line) => /1610612736 o/.test(line)), `avancement absent : ${lines.join(' | ')}`)
  // Déjà installé : rien n'est retéléchargé.
  await services.ensureOllamaInstalled(() => {})
  assert.equal(machine.downloads.length, 1)
  machine.cleanup()
})

test('étape 564 : la réinstallation qui échoue remonte sa vraie raison ; un Ollama de Windows qui répond n’est pas remplacé', async () => {
  const broken = setupMachine({ latest: '0.40.5', corrupt: true })
  await assert.rejects(broken.services.ensureOllamaInstalled(() => {}), /Ollama n'a pas pu s'installer\. Le fichier d'Ollama 0\.40\.5 reçu ne correspond pas/)
  broken.machine.cleanup()
  const windows = setupMachine({ latest: '0.40.5', windowsOllama: true })
  await windows.services.ensureOllamaInstalled(() => {})
  assert.deepEqual(windows.machine.downloads, [])
  windows.machine.cleanup()
})

test('étape 568 : Ollama qui s’arrête au lancement → échec TOUT DE SUITE, avec son code de sortie écrit comme Windows', async () => {
  const { machine, services } = setupMachine({ latest: '0.40.5', exitCodes: { '0.40.5': -1073741515 } })
  const messages = []
  assert.equal(await services.installOllamaSilently((message) => messages.push(message)), false)
  const shown = messages.at(-1)
  assert.match(shown, /L'Ollama de Jaris ne démarre pas\. Ollama s'est arrêté juste après son lancement \(code 0xC0000135\)\./)
  assert.ok(!messages.some((m) => /Démarrage d'Ollama… \d+ s/.test(m)), 'aucune attente pour un Ollama déjà arrêté')
  machine.cleanup()
})

test('étape 568 : Ollama qui tourne sans répondre → attendu en disant le temps écoulé, puis la vraie raison', async () => {
  const { machine, services } = setupMachine({ latest: '0.40.5', broken: ['0.40.5'] })
  const messages = []
  assert.equal(await services.installOllamaSilently((message) => messages.push(message)), false)
  const ticks = messages.filter((m) => /^Démarrage d'Ollama… \d+ s$/.test(m))
  assert.ok(ticks.length >= 10, `signes de vie : ${ticks.length}`)
  assert.equal(ticks[0], "Démarrage d'Ollama… 10 s")
  assert.match(messages.at(-1), /ne démarre pas\. Il tourne mais ne répond toujours pas après 180 s\./)
  machine.cleanup()
})

// Étape 593 (Léo : « quand tu mets à jour Jaris, ça met à jour Ollama, pour n'avoir qu'un truc à mettre à jour », puis
// « B ») : Jaris télécharge le nouvel Ollama en arrière-plan sans rien couper, et le prend à son lancement suivant.
test('étape 593 : nouvelle version téléchargée en arrière-plan — rien n’est coupé, rien ne bascule pendant que Jaris tourne', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.4', latest: '0.40.5' })
  await services.ensureOllamaRunning(() => {})
  const spawns = machine.spawns.length
  assert.deepEqual(await services.prepareOllamaUpdate(), { ready: '0.40.5' })
  assert.equal(machine.running, '0.40.4', 'le serveur en service continue de répondre')
  assert.equal(machine.current(), '0.40.4', 'current.json n’est pas touché')
  assert.equal(machine.spawns.length, spawns, 'aucun serveur relancé')
  assert.deepEqual(machine.versions(), ['0.40.4', '0.40.5'])
  const status = services.getOllamaVersionStatus()
  assert.deepEqual([status.current, status.outdated, status.ready, status.autoFailed], ['0.40.4', true, '0.40.5', false])
  // Une vérification suivante, ou un « Retester la configuration », ne retélécharge rien et ne bascule pas.
  assert.deepEqual(await services.prepareOllamaUpdate(), { ready: '0.40.5' })
  await services.ensureOllamaRunning(() => {})
  assert.equal(machine.downloads.length, 1, 'un seul téléchargement de 1,6 Go')
  assert.equal(machine.running, '0.40.4')
  assert.equal(machine.spawns.length, spawns)
  machine.cleanup()
})

test('étape 593 : au lancement suivant de Jaris, la version téléchargée prend le relais et l’ancienne est effacée', async () => {
  const first = setupMachine({ installed: '0.40.4', latest: '0.40.5' })
  await first.services.ensureOllamaRunning(() => {})
  await first.services.prepareOllamaUpdate()
  const { machine, services } = setupMachine({ latest: '0.40.5', reuseRoot: first.machine.root })
  await services.ensureOllamaRunning(() => {})
  assert.equal(machine.running, '0.40.5')
  assert.equal(machine.current(), '0.40.5')
  assert.deepEqual(machine.versions(), ['0.40.5'])
  assert.deepEqual(machine.spawns.map((entry) => entry.version), ['0.40.5'], 'lancée directement, sans passer par l’ancienne')
  await services.recheckOllamaVersion()
  const status = services.getOllamaVersionStatus()
  assert.deepEqual([status.current, status.outdated, status.ready], ['0.40.5', false, null])
  assert.equal(await services.prepareOllamaUpdate(), null, 'à jour : rien à télécharger')
  machine.cleanup()
})

test('étape 593 : la version téléchargée ne démarre pas — retour à celle qui marchait, jamais retéléchargée', async () => {
  const first = setupMachine({ installed: '0.40.4', latest: '0.40.5' })
  await first.services.ensureOllamaRunning(() => {})
  await first.services.prepareOllamaUpdate()
  const { machine, services } = setupMachine({ latest: '0.40.5', broken: ['0.40.5'], reuseRoot: first.machine.root })
  const lines = []
  await services.ensureOllamaRunning((line) => lines.push(line))
  assert.equal(machine.running, '0.40.4', 'Jaris ne reste jamais sans Ollama')
  assert.equal(machine.current(), '0.40.4')
  assert.deepEqual(machine.versions(), ['0.40.4'], 'la version fautive est effacée, jamais l’autre')
  assert.ok(lines.some((line) => /ne (démarre|répond)/i.test(line) || /0\.40\.5/.test(line)), `la raison est dite : ${lines.join(' | ')}`)
  await services.recheckOllamaVersion()
  assert.equal(services.getOllamaVersionStatus().autoFailed, true, 'l’écran reprend son bandeau et son bouton')
  assert.equal(await services.prepareOllamaUpdate(), null, 'pas de nouveau téléchargement de la version qui échoue')
  assert.equal(machine.downloads.length, 0)
  // Une version PLUS récente sera essayée normalement.
  machine.latest = '0.40.6'
  ZIP_CONTENT['0.40.6'] = 'paquet officiel 0.40.6'
  assert.deepEqual(await services.prepareOllamaUpdate(), { ready: '0.40.6' })
  machine.cleanup()
})

test('étape 593 : le bouton « Mettre à jour » se sert de la version déjà téléchargée ; échec du téléchargement = vraie raison', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.4', latest: '0.40.5' })
  await services.ensureOllamaRunning(() => {})
  await services.prepareOllamaUpdate()
  const result = await services.updateOllama()
  assert.equal(result.success, true, result.message)
  assert.equal(machine.running, '0.40.5')
  assert.equal(machine.downloads.length, 1, 'pas de second téléchargement')
  machine.cleanup()

  const bad = setupMachine({ installed: '0.40.4', latest: '0.40.5', corrupt: true })
  await bad.services.ensureOllamaRunning(() => {})
  const failed = await bad.services.prepareOllamaUpdate()
  assert.match(failed.error, /0\.40\.5/)
  assert.equal(bad.machine.running, '0.40.4')
  // Étape 594 : un premier raté (Internet coupé) ne dérange personne ; au deuxième de suite, l'écran prévient.
  assert.equal(bad.services.getOllamaVersionStatus().autoFailed, false)
  assert.match((await bad.services.prepareOllamaUpdate()).error, /0\.40\.5/, 'retenté à la vérification suivante')
  assert.equal(bad.services.getOllamaVersionStatus().autoFailed, true)
  // Jaris qui utilise l'Ollama de Windows : rien d'automatique (il ne le met pas à jour tout seul).
  const windows = setupMachine({ latest: '0.40.5', windowsOllama: true })
  assert.equal(await windows.services.prepareOllamaUpdate(), null)
  bad.machine.cleanup()
  windows.machine.cleanup()
})

// Étape 594 (Léo : « et s'il éteint son PC avant qu'il désinstalle ? ») : PC éteint au milieu d'une bascule — la nouvelle
// version est notée dans current.json, l'ancienne est encore sur le disque.
test('étape 594 : PC éteint avant l’effacement de l’ancienne version — effacée au lancement suivant, une fois la nouvelle démarrée', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.5', latest: '0.40.5' })
  mkdirSync(join(machine.engineDir, 'versions', '0.40.4'), { recursive: true })
  writeFileSync(join(machine.engineDir, 'versions', '0.40.4', 'ollama.exe'), 'ollama 0.40.4')
  mkdirSync(join(machine.engineDir, 'versions', '0.40.6.partial'), { recursive: true })
  machine.running = null
  await services.ensureOllamaRunning(() => {})
  assert.equal(machine.running, '0.40.5')
  assert.deepEqual(machine.versions(), ['0.40.5'], 'l’ancienne version et le reste d’un téléchargement coupé sont effacés')
  machine.cleanup()
})

test('étape 594 : PC éteint pendant la bascule vers une version qui ne démarre pas — Jaris repart sur l’ancienne, encore là', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.5', latest: '0.40.5', broken: ['0.40.5'] })
  mkdirSync(join(machine.engineDir, 'versions', '0.40.4'), { recursive: true })
  writeFileSync(join(machine.engineDir, 'versions', '0.40.4', 'ollama.exe'), 'ollama 0.40.4')
  machine.running = null
  await services.ensureOllamaRunning(() => {})
  assert.equal(machine.running, '0.40.4', 'jamais sans Ollama tant qu’une version qui marche est sur le disque')
  assert.equal(machine.current(), '0.40.4')
  assert.deepEqual(machine.versions(), ['0.40.4'])
  assert.equal(await services.prepareOllamaUpdate(), null, 'la version fautive n’est pas retéléchargée')
  machine.cleanup()
})

test('étape 594 : une version téléchargée pour le prochain lancement n’est pas effacée par le ménage', async () => {
  const { machine, services } = setupMachine({ installed: '0.40.4', latest: '0.40.5' })
  await services.ensureOllamaRunning(() => {})
  await services.prepareOllamaUpdate()
  // Relance du serveur en cours de session (« Retester la configuration » après un arrêt d'Ollama).
  machine.running = null
  await services.ensureOllamaRunning(() => {})
  assert.deepEqual(machine.versions(), ['0.40.4', '0.40.5'])
  assert.equal(machine.running, '0.40.4')
  machine.cleanup()
})
