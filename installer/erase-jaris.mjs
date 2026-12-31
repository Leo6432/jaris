/**
 * Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller ») — version installée par le .exe.
 * Lancé par le désinstalleur (installer/jaris.nsh, customUnInstall) avec le Node de Jaris.exe, AVANT que le programme ne
 * soit effacé, et jamais pendant une mise à jour. Efface tout ce que Jaris a mis sur le PC : conversations, réglages,
 * images, modèles, moteurs, raccourcis de dossiers, entrée de démarrage. (Version Microsoft Store : Windows efface
 * lui-même le dossier du paquet, voir electron/services/storageRoot.ts.)
 *
 * Ce qui n'est PAS à Jaris n'est jamais touché :
 * - un Ollama installé à part garde son programme et ses modèles (dossier commun : impossible de dire lesquels sont à qui) ;
 * - les modèles Hugging Face d'autres logiciels restent où ils sont ;
 * - dans le dossier choisi avec « Déplacer », seuls les sous-dossiers de Jaris partent, jamais les fichiers voisins ;
 * - un dossier dont se sert aussi la version Store de Jaris lui reste.
 *
 * Aucun import du reste de Jaris : ce fichier tourne seul, hors de l'archive de l'application. Ses listes recopiées sont
 * comparées aux vraies par scripts/test-uninstall-exe.mjs.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, readFile, readdir, readlink, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, sep } from 'node:path'

/** Code rendu au désinstalleur : le dossier au-dessus du programme est celui de Jaris, à effacer une fois vide. */
export const PARENT_IS_ROOT = 10

const DATA_SUBDIR = 'jaris-data'
const STORE_PACKAGE_FAMILY = 'Moulard.Jaris_5g9va5hqem6jc'

/** Les emplacements habituels de Windows, comme classicBricks (modelsLocation.ts). */
export function bricks({ profile, local }) {
  const jaris = join(local, 'Jaris')
  return [
    { link: join(profile, '.ollama', 'models'), subdir: 'ollama-models' },
    { link: join(local, 'Programs', 'Ollama'), subdir: 'ollama-app' },
    { link: join(local, 'Ollama'), subdir: 'ollama-data' },
    { link: join(jaris, 'python-runtime'), subdir: 'python-runtime' },
    { link: join(profile, '.cache', 'huggingface'), subdir: 'huggingface-cache' },
    { link: join(profile, '.cache', 'supertonic3'), subdir: 'supertonic-cache' },
    { link: join(jaris, 'image-generation'), subdir: 'image-generation' },
    { link: join(jaris, 'ollama-engine'), subdir: 'ollama-engine' }
  ]
}

/** Ce qu'un Ollama installé à part garde. */
const OLLAMA_SUBDIRS = ['ollama-models', 'ollama-app', 'ollama-data']
/** Tout ce que Jaris range dans sa racine, le cache Hugging Face à part (il peut contenir les modèles des autres). */
export const ROOT_SUBDIRS = [
  'electron',
  'jaris-downloads',
  'ollama-models',
  'ollama-app',
  'ollama-data',
  'ollama-engine',
  'ollama-home',
  'python-runtime',
  'supertonic-cache',
  'image-generation',
  DATA_SUBDIR
]
export const JARIS_HUB_MODELS = ['models--istupakov--parakeet-tdt-0.6b-v3-onnx', 'models--evewashere--cohere-transcribe-03-2026-ungated']
/** Le dossier `downloads` des versions d'avant l'étape 621 : ses fichiers à elles, et seulement eux (storageRoot.ts). */
export const FORMER_DOWNLOADS = /^(?:Jaris-Setup-[\d.]+\.exe|OllamaSetup\.exe|JarisOllamaSetup\.log)$/i
/** Fichiers de passage de Jaris dans le dossier temporaire de Windows. */
export const TEMPORARY = /^jaris-(?:code-workspaces$|reference-|note-|dictee-|pilote-)/

const clean = (path) => path.replace(/^\\\\\?\\(?!UNC)/i, '').replace(/[\\/]+$/, '').toLowerCase()
const same = (a, b) => clean(a) === clean(b)
const isInside = (path, folder) => clean(path).startsWith(clean(folder) + sep)
const lastName = (path) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop()

async function linkTarget(path) {
  try {
    return (await lstat(path)).isSymbolicLink() ? await readlink(path) : null
  } catch {
    return null
  }
}

/** Le dossier choisi pour Jaris, d'après son repère (readMarkedRoot, storageRoot.ts). `null` : jamais déplacé. */
async function markedRoot(userData) {
  const read = async (name) => JSON.parse(await readFile(join(userData, name), 'utf8'))
  try {
    const { root } = await read('storage-location.json')
    if (typeof root === 'string' && isAbsolute(root)) return root
  } catch {
    // Pas de repère, ou illisible : l'ancien, sinon le dossier par défaut.
  }
  try {
    const { dataDir } = await read('data-location.json')
    if (typeof dataDir === 'string' && isAbsolute(dataDir)) return dirname(dataDir)
  } catch {
    // Rien non plus.
  }
  return null
}

/** La version Store installée à côté se sert-elle de ce dossier ? Dans le doute, oui. */
async function storeUses(root, local) {
  const cache = join(local, 'Packages', STORE_PACKAGE_FAMILY, 'LocalCache')
  if (!existsSync(cache)) return false
  const own = await markedRoot(join(cache, 'Roaming', 'Jaris'))
  if (own) return same(own, root)
  return !existsSync(join(cache, 'Jaris', DATA_SUBDIR))
}

/** Appels à Windows (PowerShell) ; les chemins passent par une variable d'environnement, jamais dans le texte. */
export const windows = {
  /** Arrête les programmes lancés depuis ces dossiers (voix, Ollama, dessin, tunnel), jamais celui-ci. */
  stopProgramsIn(folders) {
    powershell(
      "$dirs = $env:JARIS_FOLDERS -split '\\|'; Get-Process | Where-Object { $p = $_.Path; $p -and $_.Id -ne [int]$env:JARIS_PID -and ($dirs | Where-Object { $p.StartsWith($_ + '\\', [StringComparison]::OrdinalIgnoreCase) }) } | Stop-Process -Force -ErrorAction SilentlyContinue",
      { JARIS_FOLDERS: folders.join('|'), JARIS_PID: String(process.pid) }
    )
  },
  /** « Lancer Jaris au démarrage » : l'entrée qui mène à CE Jaris.exe, et sa ligne dans le Gestionnaire des tâches. */
  removeStartupEntry(exe) {
    powershell(
      "$base = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\'; $run = Get-Item ($base + 'Run') -ErrorAction SilentlyContinue; if ($run) { foreach ($name in $run.GetValueNames()) { if (([string]$run.GetValue($name)).IndexOf($env:JARIS_EXE, [StringComparison]::OrdinalIgnoreCase) -ge 0) { Remove-ItemProperty ($base + 'Run') -Name $name; Remove-ItemProperty ($base + 'Explorer\\StartupApproved\\Run') -Name $name -ErrorAction SilentlyContinue } } }",
      { JARIS_EXE: exe }
    )
  },
  /** La variable de Windows que Jaris réglait vers son dossier de modèles (ollamaModelsVariable.ts). */
  readModelsVariable: () => powershell("[Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')", {}),
  removeModelsVariable() {
    powershell("[Environment]::SetEnvironmentVariable('OLLAMA_MODELS', $null, 'User')", {})
  }
}

function powershell(script, env) {
  const command = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000
  })
  return result.stdout?.trim() || ''
}

/**
 * Efface tout. `places` : les dossiers de l'utilisateur et du programme ; `machine` : Windows (faux dans les tests).
 * Rend ce qui n'a pas pu être effacé, et si le dossier au-dessus du programme est la racine de Jaris.
 */
export async function eraseJaris(places, machine = windows, say = () => {}) {
  const { profile, local, roaming, temp, programDir, programFiles, env = {} } = places
  const left = []

  /** Efface un dossier ou un fichier, sans jamais suivre une jonction ni toucher au programme (le désinstalleur s'en charge). */
  const erase = async (path) => {
    const info = await lstat(path).catch(() => null)
    if (!info || same(path, programDir)) return
    if (info.isDirectory() && isInside(programDir, path)) {
      for (const name of await readdir(path)) await erase(join(path, name))
      return
    }
    try {
      if (info.isSymbolicLink()) await unlink(path)
      else await (machine.remove ?? rm)(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
      say(path)
    } catch (err) {
      left.push(`${path} (${err.code ?? err.message})`)
    }
  }
  const eraseIfEmpty = (dir) => rmdir(dir).catch(() => {})

  const userData = join(roaming, 'Jaris')
  const jarisLocal = join(local, 'Jaris')
  const root = await markedRoot(userData)
  const rootIsHere = root !== null && existsSync(root)
  const shared = rootIsHere && (await storeUses(root, local))
  const ownRoot = rootIsHere && !shared
  const personalOllama = [join(local, 'Programs', 'Ollama', 'ollama.exe'), join(programFiles, 'Ollama', 'ollama.exe')].some((exe) => existsSync(exe))
  const keptByOllama = (subdir) => personalOllama && OLLAMA_SUBDIRS.includes(subdir)
  const variable = machine.readModelsVariable()

  const rootFolders = []
  if (ownRoot) {
    for (const name of ROOT_SUBDIRS) {
      const folder = join(root, name)
      // Cet Ollama lit-il encore ce dossier, à travers la jonction de Jaris ou la variable de Windows ?
      const link = keptByOllama(name) ? await linkTarget(bricks(places).find((brick) => brick.subdir === name).link) : null
      const used = (link !== null && same(link, folder)) || (personalOllama && !!variable && same(variable, folder))
      if (!used) rootFolders.push(folder)
    }
  }
  machine.stopProgramsIn([jarisLocal, join(programDir, 'resources'), ...rootFolders, ...(ownRoot ? [join(root, 'huggingface-cache')] : [])])
  machine.removeStartupEntry(join(programDir, 'Jaris.exe'))
  if (variable && ownRoot && !personalOllama && isInside(variable, root)) machine.removeModelsVariable()

  // Le cache Hugging Face, commun à tous les logiciels : les modèles de Jaris, puis le reste seulement s'il ne sert à personne.
  const defaultCache = join(profile, '.cache', 'huggingface')
  const caches = [defaultCache, ...(ownRoot ? [join(root, 'huggingface-cache')] : [])]
  const hubs = [...caches.map((dir) => join(dir, 'hub')), env.HF_HOME && join(env.HF_HOME, 'hub'), env.HF_HUB_CACHE, env.HUGGINGFACE_HUB_CACHE]
  const cacheLink = await linkTarget(defaultCache)
  // Une jonction vers un dossier que garde la version Store : ses modèles sont les siens.
  const foreignCache = cacheLink !== null && lastName(cacheLink) === 'huggingface-cache' && !(ownRoot && same(dirname(cacheLink), root))
  for (const hub of hubs.filter(Boolean)) {
    if (foreignCache && isInside(hub, defaultCache)) continue
    for (const model of JARIS_HUB_MODELS) {
      await erase(join(hub, model))
      await erase(join(hub, '.locks', model))
    }
  }
  for (const cache of caches) {
    if (!existsSync(cache) || (foreignCache && cache === defaultCache)) continue
    const others = (await readdir(join(cache, 'hub')).catch(() => [])).some((name) => /^(models|datasets|spaces)--/.test(name))
    if (others) continue
    for (const name of ['.locks', 'version.txt', 'CACHEDIR.TAG']) await erase(join(cache, 'hub', name))
    await eraseIfEmpty(join(cache, 'hub'))
    for (const name of ['xet', 'CACHEDIR.TAG']) await erase(join(cache, name))
    // Un jeton Hugging Face de l'utilisateur (`token`) garde le dossier, et la jonction qui y mène.
    if (!(cache === defaultCache && cacheLink)) await eraseIfEmpty(cache)
  }

  for (const { link, subdir } of bricks(places)) {
    if (keptByOllama(subdir)) continue
    const target = await linkTarget(link)
    if (target === null) {
      // Un vrai dossier : à Jaris, sauf le programme et les journaux de l'Ollama de Windows, et le cache commun ci-dessus.
      if (!['ollama-app', 'ollama-data', 'huggingface-cache'].includes(subdir)) await erase(link)
      continue
    }
    // Une jonction de Jaris mène à un dossier du nom de la brique, dans SA racine ; ou n'y mène plus (dossier effacé).
    if (lastName(target) !== subdir) continue
    const alive = existsSync(target)
    const drive = parse(target).root
    const ours = ownRoot && same(dirname(target), root)
    if (subdir === 'huggingface-cache' && alive) continue
    if (ours || (!alive && existsSync(drive))) await erase(link)
    else if (link.startsWith(jarisLocal)) await erase(link)
  }
  if (!personalOllama) {
    for (const name of ['id_ed25519', 'id_ed25519.pub']) await erase(join(profile, '.ollama', name))
    await eraseIfEmpty(join(profile, '.ollama'))
  }
  await eraseIfEmpty(join(profile, '.cache'))

  let parentIsRoot = false
  if (ownRoot) {
    for (const folder of rootFolders) await erase(folder)
    const former = join(root, 'downloads')
    for (const name of await readdir(former).catch(() => [])) if (FORMER_DOWNLOADS.test(name)) await erase(join(former, name))
    await eraseIfEmpty(former)
    // Le programme est dans la racine (`D:\Jaris\Jaris`) : le désinstalleur l'effacera, puis elle, si elle est vide.
    parentIsRoot = same(dirname(programDir), root)
    if (!parentIsRoot) await eraseIfEmpty(root)
  }

  for (const name of await readdir(temp).catch(() => [])) if (TEMPORARY.test(name)) await erase(join(temp, name))
  await erase(jarisLocal)
  // Copie du dernier installeur, laissée par electron-builder (100 Mo).
  await erase(join(local, 'jaris-updater'))
  // Le repère en dernier. Disque débranché : il reste, seul moyen pour un Jaris réinstallé de retrouver ce dossier.
  if (root !== null && !rootIsHere && !existsSync(parse(root).root)) {
    for (const name of await readdir(userData)) if (!/^(storage|data)-location\.json$/.test(name)) await erase(join(userData, name))
    left.push(root)
  } else await erase(userData)
  return { left, parentIsRoot }
}

async function main() {
  const { USERPROFILE, LOCALAPPDATA, APPDATA, ProgramFiles } = process.env
  if (process.platform !== 'win32' || !LOCALAPPDATA || !APPDATA) return 1
  const { left, parentIsRoot } = await eraseJaris(
    {
      profile: USERPROFILE || homedir(),
      local: LOCALAPPDATA,
      roaming: APPDATA,
      temp: await realpath(tmpdir()).catch(() => tmpdir()),
      programDir: dirname(process.execPath),
      programFiles: ProgramFiles || 'C:\\Program Files',
      env: process.env
    },
    windows,
    (path) => console.log(path)
  )
  for (const path of left) console.log(`!! ${path}`)
  return parentIsRoot ? PARENT_IS_ROOT : 0
}

if (process.argv[2] === '--tout-effacer') process.exitCode = await main()
