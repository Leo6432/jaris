import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { bricks, eraseJaris, FORMER_DOWNLOADS, JARIS_HUB_MODELS, PARENT_IS_ROOT, ROOT_SUBDIRS, TEMPORARY } from '../installer/erase-jaris.mjs'
import { jarisLocalDirFor } from './jaris-local-dir-fake.mjs'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller ») — version .exe. Vrais fichiers et
 * vrais liens ; le désinstalleur lui-même est vérifié sur un vrai Windows par la CI (scripts/ci-uninstall.ps1).
 */
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const link = (target, at) => {
  mkdirSync(dirname(at), { recursive: true })
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
}
const put = (file, content = 'x') => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}
const present = (file) => {
  try {
    lstatSync(file)
    return true
  } catch {
    return false
  }
}
/** Tout ce qui reste (fichiers, liens et dossiers vides), en chemins relatifs. */
const everything = (dir, base = dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    const inside = entry.isDirectory() ? everything(full, base) : []
    return inside.length ? inside : [path.relative(base, full).replaceAll('\\', '/')]
  })

const STORE = 'Packages/Moulard.Jaris_5g9va5hqem6jc/LocalCache'

/** Un PC où Jaris a servi. `moved` : ses dossiers lourds sont sur l'autre disque, derrière des jonctions. */
function pc({ moved = false, rootName = 'D/Jaris-data', program = 'C/Programs/Jaris' } = {}) {
  const base = mkdtempSync(join(os.tmpdir(), 'jaris-exe-'))
  const places = {
    profile: join(base, 'C/Users/x'),
    local: join(base, 'C/Users/x/AppData/Local'),
    roaming: join(base, 'C/Users/x/AppData/Roaming'),
    temp: join(base, 'C/Users/x/AppData/Local/Temp'),
    programDir: join(base, program),
    programFiles: join(base, 'C/Program Files'),
    env: {}
  }
  const root = join(base, rootName)
  const userData = join(places.roaming, 'Jaris')
  put(join(places.programDir, 'Jaris.exe'))
  put(join(places.programDir, 'resources/uninstall/erase-jaris.mjs'))
  put(join(places.temp, 'jaris-note-abc/note.txt'))
  put(join(places.temp, 'jaris-code-workspaces/moi__projet/a.txt'))
  put(join(places.temp, 'autre-logiciel.tmp'))
  put(join(places.local, 'jaris-updater/installer.exe'))
  put(join(places.profile, '.ollama/id_ed25519'))
  const content = {
    'ollama-models': 'blobs/sha256-a',
    'python-runtime': 'tools/python.exe',
    'huggingface-cache': `hub/${JARIS_HUB_MODELS[0]}/blobs/a`,
    'supertonic-cache': 'onnx/a.onnx',
    'image-generation': 'moteur/sd.exe',
    'ollama-engine': 'versions/0.40.25/ollama.exe'
  }
  for (const { link: at, subdir } of bricks(places)) {
    if (!content[subdir]) continue
    put(join(moved ? join(root, subdir) : at, content[subdir]))
    if (moved) link(join(root, subdir), at)
  }
  put(join(places.profile, '.cache/huggingface/hub/version.txt'))
  put(join(places.profile, '.cache/huggingface/xet/chunk'))
  if (moved) {
    put(join(root, 'jaris-data/conversations/1.json'))
    put(join(root, 'electron/Local State'))
    put(join(root, 'downloads/Jaris-Setup-0.98.0.exe'))
    put(join(userData, 'storage-location.json'), JSON.stringify({ root }))
  } else {
    put(join(userData, 'conversations/1.json'))
    put(join(userData, 'Local State'))
  }
  const calls = { stopped: [], startup: [], variable: null, variableRemoved: false }
  const machine = {
    stopProgramsIn: (dirs) => calls.stopped.push(...dirs),
    removeStartupEntry: (exe) => calls.startup.push(exe),
    readModelsVariable: () => calls.variable ?? '',
    removeModelsVariable: () => (calls.variableRemoved = true)
  }
  const PROGRAM = [`${program}/Jaris.exe`, `${program}/resources/uninstall/erase-jaris.mjs`]
  return {
    base, places, root, userData, calls, machine, PROGRAM,
    erase: () => eraseJaris(places, machine),
    /** Ce qui reste sur les deux disques, à part le programme (le désinstalleur s'en charge) et les dossiers de Windows. */
    left: () =>
      everything(base)
        .filter((file) => !PROGRAM.includes(file) && file !== 'C/Users/x/AppData/Roaming' && file !== 'D')
        .sort(),
    end: () => rmSync(base, { recursive: true, force: true })
  }
}
const OTHERS = 'C/Users/x/AppData/Local/Temp/autre-logiciel.tmp'

test('installation habituelle : conversations, modèles, moteurs, voix, clé, copie de l’installeur… plus rien', async () => {
  const t = pc()
  const result = await t.erase()
  assert.deepEqual(result, { left: [], parentIsRoot: false })
  assert.deepEqual(t.left(), [OTHERS], 'seul le fichier d’un autre logiciel reste')
  assert.deepEqual(t.calls.startup, [join(t.places.programDir, 'Jaris.exe')])
  assert.ok(t.calls.stopped.includes(join(t.places.local, 'Jaris')))
  assert.ok(!t.calls.stopped.includes(t.places.programDir), 'le désinstalleur peut tourner depuis ce dossier : jamais arrêté')
  t.end()
})

test('dossier déplacé sur un autre disque : la racine et toutes les jonctions partent', async () => {
  const t = pc({ moved: true })
  t.calls.variable = join(t.root, 'ollama-models')
  const result = await t.erase()
  assert.deepEqual(result, { left: [], parentIsRoot: false })
  assert.deepEqual(t.left(), [OTHERS])
  assert.ok(!present(t.root), 'la racine vide aussi')
  assert.ok(t.calls.variableRemoved, 'la variable de Windows qui menait à ses modèles aussi')
  assert.ok(t.calls.stopped.includes(join(t.root, 'ollama-engine')), 'son Ollama est arrêté là où il tourne vraiment')
  t.end()
})

test('programme rangé dans la racine : elle est laissée au désinstalleur, qui la retire une fois vide', async () => {
  const t = pc({ moved: true, rootName: 'D/Jaris', program: 'D/Jaris/Jaris' })
  assert.deepEqual(await t.erase(), { left: [], parentIsRoot: true })
  assert.deepEqual(t.left(), [OTHERS])
  assert.deepEqual(readdirSync(t.root), ['Jaris'], 'il n’y a plus que le programme')
  assert.match(read('installer/jaris.nsh'), new RegExp(`\\$R0 == ${PARENT_IS_ROOT}\\r?\\n\\s+StrCpy \\$jarisParentIsRoot "1"`))
  t.end()
})

test('le dossier choisi contenait déjà des fichiers : seuls ceux de Jaris partent', async () => {
  const t = pc({ moved: true, rootName: 'D' })
  put(join(t.root, 'Photos/vacances.jpg'))
  put(join(t.root, 'downloads/film.mkv'))
  await t.erase()
  assert.deepEqual(t.left(), [OTHERS, 'D/Photos/vacances.jpg', 'D/downloads/film.mkv'])
  t.end()
})

test('un Ollama installé à part garde son programme et ses modèles, jonctions comprises', async () => {
  for (const moved of [false, true]) {
    const t = pc({ moved })
    if (moved) {
      put(join(t.root, 'ollama-app/ollama.exe'))
      link(join(t.root, 'ollama-app'), join(t.places.local, 'Programs/Ollama'))
      t.calls.variable = join(t.root, 'ollama-models')
    } else put(join(t.places.local, 'Programs/Ollama/ollama.exe'))
    await t.erase()
    assert.ok(existsSync(join(t.places.profile, '.ollama/models/blobs/sha256-a')), 'ses modèles se lisent toujours')
    assert.ok(existsSync(join(t.places.profile, '.ollama/id_ed25519')))
    assert.ok(existsSync(join(t.places.local, 'Programs/Ollama/ollama.exe')))
    assert.ok(!t.calls.variableRemoved)
    assert.ok(!t.calls.stopped.some((dir) => /ollama-(app|models)$/.test(dir)), 'et il n’est pas arrêté')
    if (moved) assert.deepEqual(readdirSync(t.root).sort(), ['ollama-app', 'ollama-models'], 'tout le reste est parti')
    assert.ok(!present(join(t.places.local, 'Jaris')))
    t.end()
  }
})

test('les modèles Hugging Face d’un autre logiciel restent lisibles au même endroit', async () => {
  for (const moved of [false, true]) {
    const t = pc({ moved })
    const hub = join(t.places.profile, '.cache/huggingface/hub')
    put(join(hub, 'models--autre--logiciel/blobs/a'))
    put(join(hub, `.locks/${JARIS_HUB_MODELS[0]}/a.lock`))
    await t.erase()
    assert.ok(existsSync(join(hub, 'models--autre--logiciel/blobs/a')))
    assert.ok(existsSync(join(hub, '../xet/chunk')), 'le cache commun lui sert encore')
    for (const gone of [JARIS_HUB_MODELS[0], `.locks/${JARIS_HUB_MODELS[0]}`]) assert.ok(!present(join(hub, gone)), gone)
    if (moved) assert.deepEqual(readdirSync(t.root), ['huggingface-cache'])
    t.end()
  }
})

test('le jeton Hugging Face de l’utilisateur n’est jamais effacé', async () => {
  const t = pc()
  put(join(t.places.profile, '.cache/huggingface/token'), 'hf_x')
  await t.erase()
  assert.deepEqual(readdirSync(join(t.places.profile, '.cache/huggingface')), ['token'])
  t.end()
})

test('la version Store se sert du même dossier : il lui reste ; un dossier à elle ne protège pas le nôtre', async () => {
  const shared = pc({ moved: true })
  put(join(shared.places.local, STORE, 'Roaming/Jaris/storage-location.json'), JSON.stringify({ root: shared.root }))
  await shared.erase()
  assert.ok(existsSync(join(shared.root, 'jaris-data/conversations/1.json')))
  assert.ok(existsSync(join(shared.places.profile, '.ollama/models/blobs/sha256-a')))
  assert.ok(existsSync(join(shared.places.profile, `.cache/huggingface/hub/${JARIS_HUB_MODELS[0]}/blobs/a`)))
  assert.ok(!present(join(shared.places.local, 'Jaris')), 'les raccourcis du .exe, eux, partent')
  assert.ok(!present(shared.userData))
  shared.end()

  const apart = pc({ moved: true })
  put(join(apart.places.local, STORE, 'Jaris/jaris-data/profile.json'))
  await apart.erase()
  assert.ok(!present(apart.root))
  assert.ok(existsSync(join(apart.places.local, STORE, 'Jaris/jaris-data/profile.json')), 'celui du Store n’est jamais touché')
  apart.end()

  const unsure = pc({ moved: true })
  mkdirSync(join(unsure.places.local, STORE), { recursive: true })
  await unsure.erase()
  assert.ok(existsSync(join(unsure.root, 'jaris-data')), 'dans le doute, gardé')
  unsure.end()
})

test('une jonction posée par l’utilisateur, ou par un autre Jaris, n’est pas retirée ; une jonction morte de Jaris, si', async () => {
  const t = pc()
  const models = join(t.places.profile, '.ollama/models')
  rmSync(models, { recursive: true })
  put(join(t.base, 'E/mes-modeles/blobs/a'))
  link(join(t.base, 'E/mes-modeles'), models)
  await t.erase()
  assert.ok(existsSync(join(models, 'blobs/a')))
  t.end()

  // La sienne, morte pour l'instant (dossier absent) : ce n'est pas un raccourci de Jaris, qui porte le nom de la brique.
  const own = pc()
  const place = join(own.places.profile, '.ollama/models')
  rmSync(place, { recursive: true })
  link(join(own.base, 'E/mes-modeles'), place)
  await own.erase()
  assert.ok(present(place))
  own.end()

  const dead = pc({ moved: true })
  rmSync(dead.root, { recursive: true })
  await dead.erase()
  assert.ok(!present(join(dead.places.profile, '.ollama')) && !present(join(dead.places.profile, '.cache')))
  dead.end()
})

test('un dossier impossible à effacer est dit, et n’empêche pas d’effacer le reste', async () => {
  const t = pc()
  const updater = join(t.places.local, 'jaris-updater')
  t.machine.remove = (file, options) =>
    file === updater ? Promise.reject(Object.assign(new Error('occupé'), { code: 'EBUSY' })) : fsPromises.rm(file, options)
  assert.deepEqual((await t.erase()).left, [`${updater} (EBUSY)`])
  assert.deepEqual(t.left(), [OTHERS, 'C/Users/x/AppData/Local/jaris-updater/installer.exe'])
  t.end()
})

test('les listes recopiées du reste de Jaris sont à jour', () => {
  const places = { profile: join('C', 'x'), local: join('C', 'x', 'L') }
  const saved = { USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA }
  Object.assign(process.env, { USERPROFILE: places.profile, LOCALAPPDATA: places.local })
  try {
    const { classicBricks } = loadTsModule('electron/services/modelsLocation.ts', {
      child_process: {}, fs, 'fs/promises': fsPromises, os, path,
      './jarisLocalDir': jarisLocalDirFor({ windowsStore: false, env: { LOCALAPPDATA: places.local } })
    })
    const real = [...classicBricks()].map(({ link: at, subdir }) => ({ link: at, subdir }))
    assert.deepEqual(JSON.parse(JSON.stringify(real)), bricks(places))
    // Chaque dossier de la racine est effacé : les briques, et ceux que storageRoot.ts y range.
    const storage = read('electron/services/storageRoot.ts')
    const listed = /export const ROOT_SUBDIRS = \[([^\]]+)\]/.exec(storage)[1]
    const names = [...listed.matchAll(/'([a-z-]+)'/g)].map((match) => match[1])
    const constants = ['DATA_SUBDIR', 'ELECTRON_SUBDIR', 'DOWNLOADS_SUBDIR'].map((name) => new RegExp(`export const ${name} = '([^']+)'`).exec(storage)[1])
    const expected = new Set([...names, ...constants, ...real.map((brick) => brick.subdir)])
    expected.delete('huggingface-cache') // à part : il peut contenir les modèles d'autres logiciels
    assert.deepEqual([...expected].sort(), [...ROOT_SUBDIRS].sort())
    assert.ok(storage.includes(`FORMER_DOWNLOADS = ${FORMER_DOWNLOADS}`), 'FORMER_DOWNLOADS')
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const layout = read('electron/services/storeLayout.ts')
  for (const model of JARIS_HUB_MODELS) assert.ok(layout.includes(model), model)
  assert.equal(JARIS_HUB_MODELS.length, /JARIS_HUB_MODELS = \[([^\]]+)\]/.exec(layout)[1].split(',').length)
  assert.ok(read('electron/services/storageRoot.ts').includes("STORE_PACKAGE_FAMILY = 'Moulard.Jaris_5g9va5hqem6jc'"))
  // Chaque dossier temporaire que Jaris crée est reconnu.
  for (const file of fs.readdirSync(new URL('../electron/services', import.meta.url)).map((name) => `electron/services/${name}`).concat('electron/main.ts')) {
    if (!file.endsWith('.ts')) continue
    for (const [, name] of read(file).matchAll(/join\(tmpdir\(\), ['`]([^'`$]+)/g)) assert.match(name, TEMPORARY, `${file} : ${name}`)
  }
})

test('le désinstalleur lance ce ménage, jamais pendant une mise à jour', () => {
  const nsh = read('installer/jaris.nsh').replaceAll('\r\n', '\n')
  const macro = /!macro customUnInstall\n([\s\S]*?)!macroend/.exec(nsh)[1]
  assert.match(macro, /\$\{GetOptions\} \$R0 "\/KEEP_APP_DATA" \$R1\n\s+\$\{If\} \$\{Errors\}\n\s+\$\{AndIfNot\} \$\{isUpdated\}\n/)
  assert.match(macro, /resources\\uninstall\\erase-jaris\.mjs" --tout-effacer'/)
  assert.match(read('installer/erase-jaris.mjs'), /argv\[2\] === '--tout-effacer'/)
  assert.match(read('electron-builder.yml'), /- from: installer\/erase-jaris\.mjs\r?\n\s+to: uninstall\/erase-jaris\.mjs/)
  assert.equal([...nsh.matchAll(/LangString jarisUninstallText \$\{LANG_\w+\} "[^"]{60,}"/g)].length, 26, 'prévenu dans chaque langue de l’installeur')
})
