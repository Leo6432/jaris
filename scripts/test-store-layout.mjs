import assert from 'node:assert/strict'
import * as child_process from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { jarisLocalDirFor } from './jaris-local-dir-fake.mjs'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller ») — version Microsoft Store. Windows
 * n'efface que le dossier privé du paquet : tout doit y être, et rien ne doit rester ailleurs, surtout pas une jonction
 * morte dans ~/.ollama ou ~/.cache. Mais ce qui n'est pas à Jaris (Ollama personnel, modèles d'autres logiciels) reste à
 * son propriétaire. Vrais fichiers, vrais liens ; la même chose est vérifiée sur un vrai Windows par
 * scripts/ci-uninstall.ps1.
 */
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const atomicFile = loadTsModule('electron/services/atomicFile.ts', { fs, 'fs/promises': fsPromises, path })
const { shareModels } = loadTsModule('electron/services/modelSharing.ts', { 'fs/promises': fsPromises, path })
const modelsLocation = loadTsModule('electron/services/modelsLocation.ts', {
  child_process: {},
  fs,
  'fs/promises': fsPromises,
  os,
  path,
  './jarisLocalDir': jarisLocalDirFor({ windowsStore: true, env: { LOCALAPPDATA: 'L' } })
})
const engineModules = () => ({
  crypto, os, path, fs,
  child_process: {},
  'fs/promises': fsPromises,
  './jarisLocalDir': { jarisLocalDir: () => 'R', ollamaModelsLink: () => 'inutilisé' },
  './modelSharing': { shareModels },
  './systemResources': { detectRamGb: () => 16, promptCacheGb: (ram) => ram / 16, CONTEXT_CHECKPOINTS: 4 },
  './download': {},
  './ollamaModelsVariable': {},
  './unpackSpace': {},
  './zipArchive': {}
})
// Le nom long du dossier temporaire : sous Windows, la CI donne un nom court (`RUNNER~1`) que realpath développe.
const tempDir = (prefix) => fs.realpathSync.native(mkdtempSync(prefix))
const BLOB = `sha256-${'a'.repeat(64)}`
const link = (target, at) => {
  mkdirSync(dirname(at), { recursive: true })
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
}
const put = (file, content = 'x') => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}
const isLink = (file) => {
  try {
    return lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

/** Un PC où une version Store d'avant avait tout rangé dans `Jaris`, avec ses jonctions, puis l'a rejoint le paquet. */
function setup({ personal = false, adopted = true, hub = [] } = {}) {
  const base = tempDir(join(os.tmpdir(), 'jaris-store-'))
  const profile = join(base, 'user')
  const old = join(base, 'user', 'Jaris')
  const root = adopted ? join(base, 'paquet', 'Jaris') : old
  mkdirSync(profile, { recursive: true })
  put(join(root, 'ollama-models', 'blobs', BLOB), 'poids')
  put(join(root, 'ollama-models', 'manifests', 'registry.ollama.ai', 'library', 'qwen', '8b'), '{}')
  for (const name of ['models--istupakov--parakeet-tdt-0.6b-v3-onnx', ...hub]) put(join(root, 'huggingface-cache', 'hub', name, 'blobs', 'b'), name)
  put(join(root, 'supertonic-cache', 'onnx', 'v.onnx'))
  for (const name of ['python-runtime', 'image-generation', 'ollama-engine']) put(join(root, name, 'f'))
  for (const name of ['ollama-app', 'ollama-data']) mkdirSync(join(old, name), { recursive: true })
  const exe = join(old, 'ollama-app', 'ollama.exe')
  if (personal) put(exe, 'programme')
  const local = join(base, 'local')
  const env = { ...process.env }
  // Les emplacements habituels de Windows : ceux que lit classicBricks().
  process.env.USERPROFILE = profile
  process.env.LOCALAPPDATA = local
  const links = Object.fromEntries(modelsLocation.classicBricks(join(profile, '.jaris')).map((b) => [b.subdir, b.link]))
  for (const [subdir, at] of Object.entries(links)) link(join(old, subdir), at)
  const layout = loadTsModule('electron/services/storeLayout.ts', { fs, 'fs/promises': fsPromises, os, path, './modelsLocation': modelsLocation, './modelSharing': { shareModels } })
  const deps = (over = {}) => ({ profile, personalOllama: [join(links['ollama-app'], 'ollama.exe')], share: shareModels, ...over })
  return {
    base, profile, old, root, links, layout, deps,
    settle: (over) => layout.settleStoreLayout(root, deps(over)),
    done: () => {
      for (const name of ['USERPROFILE', 'LOCALAPPDATA']) {
        if (env[name] === undefined) delete process.env[name]
        else process.env[name] = env[name]
      }
      rmSync(base, { recursive: true, force: true })
    }
  }
}

test('la reprise au démarrage emporte chaque dossier que Jaris utilise', () => {
  const home = tempDir(join(os.tmpdir(), 'jaris-store-'))
  const { ROOT_SUBDIRS } = loadTsModule('electron/services/storageRoot.ts', {
    electron: { app: { isPackaged: false, getPath: () => home, setPath: () => {} } },
    fs, os, path,
    '../../shared/codeConversations': loadTsModule('shared/codeConversations.ts'),
    '../../shared/conversationsData': loadTsModule('shared/conversationsData.ts'),
    './atomicFile': atomicFile
  })
  const used = [...modelsLocation.storeBricks('R').map((b) => b.subdir), 'electron', 'jaris-data', 'ollama-home']
  assert.deepEqual([...ROOT_SUBDIRS].sort(), used.sort(), 'un dossier ajouté à bricks() doit aussi être dans ROOT_SUBDIRS')
  assert.equal(ROOT_SUBDIRS[0], 'electron', 'le dossier tenu ouvert par un autre Jaris fait renoncer en premier')
  assert.equal(ROOT_SUBDIRS.at(-1), 'jaris-data')
  rmSync(home, { recursive: true, force: true })
})

test('plus aucune jonction, plus rien de Jaris hors du paquet', async () => {
  const pc = setup()
  put(join(pc.profile, '.ollama', 'id_ed25519'), 'clé')
  await pc.settle()
  for (const [subdir, at] of Object.entries(pc.links)) assert.ok(!existsSync(at) && !isLink(at), `${subdir} : ${at}`)
  assert.deepEqual(readdirSync(pc.profile), [], '~/.ollama, ~/.cache et ~/.jaris disparaissent avec leur contenu ; Jaris vide aussi')
  assert.equal(readFileSync(join(pc.root, 'ollama-home', '.ollama', 'id_ed25519'), 'utf8'), 'clé')
  assert.equal(readFileSync(join(pc.root, 'ollama-models', 'blobs', BLOB), 'utf8'), 'poids', 'Jaris garde ses modèles')
  const before = readdirSync(pc.root)
  await pc.settle()
  assert.deepEqual(readdirSync(pc.root), before, 'une deuxième fois : rien à faire')
  pc.done()
})

test('un Ollama personnel garde son programme, sa clé et ses modèles, sans dépendre du dossier de Jaris', async () => {
  const pc = setup({ personal: true })
  put(join(pc.profile, '.ollama', 'id_ed25519'), 'clé')
  await pc.settle()
  assert.equal(readFileSync(join(pc.links['ollama-app'], 'ollama.exe'), 'utf8'), 'programme')
  assert.ok(existsSync(join(pc.profile, '.ollama', 'id_ed25519')))
  const theirs = pc.links['ollama-models']
  assert.ok(!isLink(theirs), 'un vrai dossier, plus une jonction')
  assert.equal(statSync(join(theirs, 'blobs', BLOB)).ino, statSync(join(pc.root, 'ollama-models', 'blobs', BLOB)).ino, 'aucun octet recopié')
  // Désinstallation : Windows efface le paquet, l'Ollama personnel continue.
  rmSync(pc.root, { recursive: true })
  assert.equal(readFileSync(join(theirs, 'blobs', BLOB), 'utf8'), 'poids')
  assert.ok(existsSync(join(theirs, 'manifests', 'registry.ollama.ai', 'library', 'qwen', '8b')))
  pc.done()
})

test('partage impossible (autre disque) : une jonction qui mène quelque part reste, une jonction morte est retirée', async () => {
  const refuse = { share: async () => false }
  const outside = setup({ personal: true, adopted: false })
  await outside.settle(refuse)
  assert.ok(isLink(outside.links['ollama-models']), 'l’Ollama personnel lit encore ses modèles à travers elle')
  assert.ok(existsSync(join(outside.links['ollama-models'], 'blobs', BLOB)))
  outside.done()
  const moved = setup({ personal: true })
  await moved.settle(refuse)
  assert.ok(!isLink(moved.links['ollama-models']), 'morte, elle empêcherait Ollama de démarrer')
  assert.ok(!existsSync(`${moved.links['ollama-models']}.jaris-rendu`))
  moved.done()
})

test('les modèles Hugging Face d’un autre logiciel retournent dans leur dossier', async () => {
  const other = 'models--openai--whisper-tiny'
  const pc = setup({ hub: [other] })
  await pc.settle()
  const cache = pc.links['huggingface-cache']
  assert.ok(!isLink(cache))
  assert.deepEqual(readdirSync(join(cache, 'hub')), [other])
  assert.deepEqual(readdirSync(join(pc.root, 'huggingface-cache', 'hub')), ['models--istupakov--parakeet-tdt-0.6b-v3-onnx'])
  pc.done()
})

test('remplacement coupé entre le retrait de la jonction et son dossier : terminé au démarrage suivant', async () => {
  const pc = setup({ personal: true })
  const at = pc.links['ollama-models']
  fs.unlinkSync(at)
  put(join(`${at}.jaris-rendu`, 'blobs', BLOB), 'poids')
  await pc.settle()
  assert.equal(readFileSync(join(at, 'blobs', BLOB), 'utf8'), 'poids')
  pc.done()
})

test('une jonction de l’utilisateur, ou vers un dossier laissé à un autre logiciel, n’est jamais touchée', async () => {
  const pc = setup()
  const [voice, models] = [pc.links['supertonic-cache'], pc.links['ollama-models']]
  for (const at of [voice, models]) fs.unlinkSync(at)
  put(join(pc.base, 'mes-voix', 'a'))
  link(join(pc.base, 'mes-voix'), voice)
  put(join(pc.base, 'E', 'ollama-models', 'a'))
  link(join(pc.base, 'E', 'ollama-models'), models)
  await pc.settle()
  assert.ok(isLink(voice) && isLink(models))
  assert.ok(existsSync(join(pc.base, 'E', 'ollama-models', 'a')))
  pc.done()
})

test('un moteur jamais rangé dans la racine (place insuffisante, à l’époque) la rejoint', async () => {
  const pc = setup()
  const at = pc.links['image-generation']
  fs.unlinkSync(at)
  rmSync(join(pc.root, 'image-generation'), { recursive: true })
  put(join(at, 'models', 'flux.gguf'), 'dessin')
  await pc.settle()
  assert.equal(readFileSync(join(pc.root, 'image-generation', 'models', 'flux.gguf'), 'utf8'), 'dessin')
  assert.ok(!existsSync(join(pc.profile, '.jaris')))
  pc.done()
})

test('les modèles que Jaris reconnaît comme siens sont ceux que sa voix télécharge', () => {
  const { JARIS_HUB_MODELS } = loadTsModule('electron/services/storeLayout.ts', { fs, 'fs/promises': fsPromises, os, path, './modelsLocation': modelsLocation, './modelSharing': { shareModels } })
  const python = read('python/voice_server.py')
  const current = /^STT_REPO = "([^"]+)"/m.exec(python)[1]
  const former = /^OLD_STT_CACHE_DIR = "([^"]+)"/m.exec(python)[1]
  assert.deepEqual([...JARIS_HUB_MODELS], [`models--${current.replace('/', '--')}`, former])
})

test('shareModels : au premier refus, tout ce qui a été créé est retiré, et l’original n’a pas bougé', async () => {
  const base = tempDir(join(os.tmpdir(), 'jaris-share-'))
  const [from, to] = [join(base, 'a'), join(base, 'b')]
  const second = `sha256-${'b'.repeat(64)}`
  put(join(from, 'blobs', BLOB), 'un')
  put(join(from, 'blobs', second), 'deux')
  put(join(from, 'blobs', `${second}-partial`), 'téléchargement en cours')
  put(join(from, 'manifests', 'h', 'n', 'm', 't'), '{}')
  assert.equal(await shareModels(from, to), true)
  assert.deepEqual(readdirSync(join(to, 'blobs')).sort(), [BLOB, second], 'jamais un morceau incomplet')
  assert.notEqual(statSync(join(to, 'manifests', 'h', 'n', 'm', 't')).ino, statSync(join(from, 'manifests', 'h', 'n', 'm', 't')).ino, 'une fiche est réécrite sur place par Ollama : copiée')
  // Dossier chiffré par Windows : le lien se crée, mais ne se relit pas.
  const unreadable = loadTsModule('electron/services/modelSharing.ts', {
    'fs/promises': { ...fsPromises, open: async (file, flags) => (String(file).endsWith(second) ? Promise.reject(new Error('UNKNOWN: unknown error, open')) : fsPromises.open(file, flags)) },
    path
  })
  const refused = join(base, 'c')
  assert.equal(await unreadable.shareModels(from, refused), false)
  assert.deepEqual(readdirSync(join(refused, 'blobs')), [])
  assert.equal(readFileSync(join(from, 'blobs', second), 'utf8'), 'deux')
  rmSync(base, { recursive: true, force: true })
})

test('voix : ses modèles dans la racine de Jaris, quels que soient les réglages Hugging Face de l’utilisateur', () => {
  const dir = jarisLocalDirFor({ windowsStore: true, env: { LOCALAPPDATA: 'L' } })
  const root = dir.jarisLocalDir()
  const env = dir.voiceModelsEnv({ PATH: 'p', HF_HUB_CACHE: 'D:\\hf', HUGGINGFACE_HUB_CACHE: 'D:\\hf', HF_XET_CACHE: 'x', HF_ASSETS_CACHE: 'x', HUGGINGFACE_ASSETS_CACHE: 'x', HF_HOME: 'D:\\hf' }, true)
  assert.deepEqual(env, { PATH: 'p', HF_HOME: join(root, 'huggingface-cache'), SUPERTONIC_CACHE_DIR: join(root, 'supertonic-cache') })
  const same = { PATH: 'p' }
  assert.equal(dir.voiceModelsEnv(same, false), same, 'installeur habituel : inchangé')
  for (const file of ['voiceClient.ts', 'ttsClient.ts']) {
    const source = read(`electron/services/${file}`)
    const spawns = source.match(/resolvePythonBin\(\)/g).length
    assert.equal(source.match(/env: voiceModelsEnv\(\)/g)?.length, spawns, `${file} : chaque programme de voix reçoit ces dossiers`)
  }
})

test('Ollama de Jaris (version Store) : ses modèles dans son dossier, ceux d’un Ollama personnel partagés une seule fois', async () => {
  const base = tempDir(join(os.tmpdir(), 'jaris-models-'))
  const [mine, theirs] = [join(base, 'Jaris', 'ollama-models'), join(base, 'user', '.ollama', 'models')]
  const count = async (dir) => (existsSync(join(dir, 'blobs')) ? readdirSync(join(dir, 'blobs')).length : 0)
  const { engineModelsDir } = loadTsModule('electron/services/ollamaEngine.ts', engineModules())
  const where = (over = {}) => engineModelsDir({ defaultDir: mine, variable: undefined, personalDir: theirs, count, share: shareModels, ...over })
  const real = (dir) => fs.realpathSync(dir)

  assert.equal(await where(), real(mine), 'pas d’Ollama personnel : le dossier de Jaris, créé')
  put(join(theirs, 'blobs', BLOB), 'poids')
  assert.equal(await where({ share: async () => false }), real(theirs), 'autre disque : son dossier sert tel quel')
  assert.equal(await where(), real(mine))
  assert.equal(readFileSync(join(mine, 'blobs', BLOB), 'utf8'), 'poids')
  // Supprimé dans Jaris : il ne revient pas au démarrage suivant.
  rmSync(join(mine, 'blobs', BLOB))
  assert.equal(await where(), real(mine))
  assert.equal(await count(mine), 0)
  assert.equal(await count(theirs), 1, 'et l’Ollama personnel garde le sien')
  rmSync(base, { recursive: true, force: true })
})

test('la clé de l’Ollama de Jaris (version Store) ne va pas dans ~/.ollama', () => {
  const run = (store) => {
    const before = process.windowsStore
    process.windowsStore = store
    try {
      return loadTsModule('electron/services/ollamaEngine.ts', engineModules()).engineEnv('M', {}).USERPROFILE
    } finally {
      if (before === undefined) delete process.windowsStore
      else process.windowsStore = before
    }
  }
  assert.equal(run(true), join('R', 'ollama-home'))
  assert.equal(run(undefined), undefined)
})

/** « Tout ranger dans l'appli » : le vrai déplacement, d'un dossier hors du paquet vers celui du paquet. */
function setupBringIn({ personal = false } = {}) {
  const base = tempDir(join(os.tmpdir(), 'jaris-dedans-'))
  const old = join(base, 'D', 'Jaris')
  const target = join(base, 'paquet', 'Jaris')
  const profile = join(base, 'user')
  put(join(old, 'jaris-data', 'profile.json'), '{"name":"Léo"}')
  put(join(old, 'electron', 'Local State'), 'clé')
  put(join(old, 'ollama-models', 'blobs', BLOB), 'poids')
  put(join(old, 'python-runtime', 'python.exe'), 'python')
  put(join(old, 'downloads', 'x.exe'))
  const env = { USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA }
  process.env.USERPROFILE = profile
  process.env.LOCALAPPDATA = join(base, 'local')
  if (personal) {
    put(join(base, 'local', 'Programs', 'Ollama', 'ollama.exe'))
    link(join(old, 'ollama-models'), join(profile, '.ollama', 'models'))
  }
  let root = old
  const paths = { exe: 'C:\\x\\Jaris.exe', userData: join(old, 'electron') }
  const app = { isPackaged: true, getPath: (name) => paths[name], getVersion: () => '0.115.0' }
  const storageRoot = { DATA_SUBDIR: 'jaris-data', DOWNLOADS_SUBDIR: 'jaris-downloads', removeDownloadsSync: (dir) => rmSync(join(dir, 'downloads'), { recursive: true, force: true }), getStorageRoot: () => root, classicJarisUses: () => false, storeRootOutsidePackage: () => (root === target ? null : root) }
  const jarisLocalDir = { jarisLocalDir: () => root }
  const models = loadTsModule('electron/services/modelsLocation.ts', { child_process: { spawn: () => assert.fail('aucune jonction') }, fs, 'fs/promises': fsPromises, os, path, './jarisLocalDir': jarisLocalDir })
  const [platform, store] = [Object.getOwnPropertyDescriptor(process, 'platform'), process.windowsStore]
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  process.windowsStore = true
  const relocation = loadTsModule('electron/services/relocation.ts', {
    electron: { app }, fs, 'fs/promises': fsPromises, path,
    './storageRoot': storageRoot,
    './modelsLocation': models,
    './storeLayout': loadTsModule('electron/services/storeLayout.ts', { fs, 'fs/promises': fsPromises, os, path, './modelsLocation': models, './modelSharing': { shareModels } }),
    './download': { downloadToFile: () => assert.fail('le programme du Store ne se télécharge pas') },
    '../../shared/formatBytes': loadTsModule('shared/formatBytes.ts'),
    './dataLocation': {
      getDataRoot: () => join(root, 'jaris-data'),
      copyDataTo: async (to) => fsPromises.cp(join(old, 'jaris-data'), join(to, 'jaris-data'), { recursive: true }),
      removeDeletedSinceCopy: async () => {},
      removeOldData: async () => rmSync(join(old, 'jaris-data'), { recursive: true }),
      switchStorageRoot: (to) => (root = to)
    }
  })
  return {
    old, target, profile, relocation,
    root: () => root,
    done: () => {
      Object.defineProperty(process, 'platform', platform)
      if (store === undefined) delete process.windowsStore
      else process.windowsStore = store
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(base, { recursive: true, force: true })
    }
  }
}

test('« Tout ranger dans l’appli » : un dossier resté sur un autre disque est recopié dans le paquet, puis effacé', async () => {
  const pc = setupBringIn()
  try {
    const result = await pc.relocation.relocateEverything(pc.target, { onProgress: () => {} })
    assert.equal(pc.root(), pc.target)
    assert.equal(result.programInstaller, null)
    assert.deepEqual(result.leftovers, [])
    assert.equal(readFileSync(join(pc.target, 'ollama-models', 'blobs', BLOB), 'utf8'), 'poids')
    assert.equal(readFileSync(join(pc.target, 'python-runtime', 'python.exe'), 'utf8'), 'python')
    assert.equal(readFileSync(join(pc.target, 'jaris-data', 'profile.json'), 'utf8'), '{"name":"Léo"}')
    // Le dossier de Chromium, encore ouvert, part au démarrage suivant (storageRoot.ts).
    assert.deepEqual(readdirSync(pc.old), ['electron'])
    assert.equal((await pc.relocation.getStorageStatus()).outsidePackage, false)
  } finally {
    pc.done()
  }
})

test('« Tout ranger dans l’appli » : les modèles que lit un Ollama personnel lui restent', async () => {
  const pc = setupBringIn({ personal: true })
  try {
    await pc.relocation.relocateEverything(pc.target, { onProgress: () => {} })
    assert.equal(readFileSync(join(pc.target, 'ollama-models', 'blobs', BLOB), 'utf8'), 'poids')
    assert.equal(readFileSync(join(pc.profile, '.ollama', 'models', 'blobs', BLOB), 'utf8'), 'poids')
  } finally {
    pc.done()
  }
})

// Le moteur démarre avec le dossier d'utilisateur de Jaris, par PowerShell : la vraie commande, avec Node à la place d'Ollama.
test('sous Windows, Ollama reçoit bien le dossier où écrire sa clé', { skip: process.platform !== 'win32' }, async () => {
  const dir = tempDir(join(os.tmpdir(), 'jaris-cle-'))
  const home = join(dir, 'Dossier de Jaris é', 'ollama-home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(dir, 'serve.js'), "require('fs').writeFileSync('recu.txt', process.env.USERPROFILE)")
  const engine = loadTsModule('electron/services/ollamaEngine.ts', {
    ...engineModules(),
    child_process: { ...child_process, spawn: (exe, args, options) => child_process.spawn(exe, args, { ...options, cwd: dir }) }
  })
  const proc = engine.spawnEngine(process.execPath, { ...process.env, USERPROFILE: home })
  const code = await new Promise((resolve) => proc.on('close', resolve))
  assert.equal(code, 0)
  assert.equal(readFileSync(join(dir, 'recu.txt'), 'utf8'), home)
  rmSync(dir, { recursive: true, force: true })
})
