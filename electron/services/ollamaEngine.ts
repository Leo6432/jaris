import { createHash } from 'crypto'
import { spawn, type ChildProcess } from 'child_process'
import { createReadStream, existsSync } from 'fs'
import { mkdir, readFile, readdir, readlink, realpath, rename, rm, unlink, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import { unzipTo } from './zipArchive'
import { downloadToFile, type DownloadProgress } from './download'
import { countOllamaModels } from './ollamaModelsVariable'
import { jarisLocalDir, ollamaModelsLink } from './jarisLocalDir'
import { shareModels } from './modelSharing'
import { CONTEXT_CHECKPOINTS, detectRamGb, promptCacheGb } from './systemResources'
import { checkRoomToUnpack, describeUnpackFailure, type UnpackMessages } from './unpackSpace'
import { t } from '../../shared/i18n'

/**
 * Étape 336 — Léo : « on peut pas tout intégrer dans Jaris, c'est open source Ollama ». Jaris a désormais SON
 * Ollama, au lieu de dépendre de celui installé sur Windows :
 * - le paquet officiel prévu exactement pour ça (`ollama-windows-amd64.zip`, docs/windows.mdx d'Ollama : « This
 *   allows for embedding Ollama in existing applications »), licence MIT. Il contient le serveur, les
 *   bibliothèques NVIDIA et Vulkan (AMD et Intel passent par Vulkan, activé par défaut : docs/gpu.mdx) ;
 * - téléchargé depuis les Releases GitHub d'Ollama et vérifié par son empreinte SHA-256 publiée
 *   (`sha256sum.txt` de la même version) avant d'être décompressé — jamais un fichier tronqué ou modifié ;
 * - rangé par version (`versions/<x.y.z>`), la version utilisée notée dans `current.json` : une mise à jour
 *   s'installe À CÔTÉ de l'ancienne, et l'ancienne n'est effacée qu'une fois la nouvelle démarrée ;
 * - lancé par Jaris sur son propre port (11435, pas le 11434 d'Ollama) : un Ollama déjà installé sur Windows
 *   peut continuer de tourner à côté sans conflit ;
 * - avec le VRAI chemin du dossier des modèles (jamais à travers une jonction : étape 289), passé directement
 *   au processus. Plus de variable OLLAMA_MODELS de Windows à corriger, plus d'appli Ollama qui relance son
 *   serveur avec son propre réglage : c'est la cause des pannes « modèle introuvable » des étapes 254, 289, 313.
 */

export const ENGINE_PORT = 11435
export const ENGINE_HOST = `http://127.0.0.1:${ENGINE_PORT}`
export const ENGINE_ZIP = 'ollama-windows-amd64.zip'
const RELEASES = 'https://github.com/ollama/ollama/releases'

/** Version publiée par Ollama : seulement des chiffres et un suffixe sage, car elle devient un nom de dossier. */
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/

export interface EngineRelease {
  version: string
  url: string
  sha256: string
}

export interface InstalledEngine {
  version: string
  dir: string
  exe: string
}

/** L'emplacement habituel, remplacé par une jonction vers le dossier de Jaris (brique « Déplacer », modelsLocation.ts). */
export function engineLink(): string {
  // Étape 500 : hors d'AppData dans la version Store (jarisLocalDir.ts).
  return join(jarisLocalDir(), 'ollama-engine')
}

/**
 * Étape 346 : un dossier qui est une jonction vers un disque débranché (données rangées sur D:, disque externe) faisait
 * échouer l'installation avec « ENOENT » — incompréhensible. La phrase dit quel disque rebrancher.
 *
 * Étape 496 (Léo, version Store après avoir désinstallé l'ancien Jaris et effacé D:\Jaris) : le disque D: était BIEN
 * là, seul le dossier avait été effacé ; la jonction restée dans AppData bloquait toute l'installation (« disque D:
 * débranché »). Disque présent + dossier absent = jonction morte : elle est retirée (seulement elle, il n'y a plus
 * rien derrière) et l'installation repart dans un dossier normal. Un disque vraiment absent reste signalé.
 */
async function assertJunctionTargetPresent(link: string): Promise<void> {
  const target = await readlink(link).catch(() => null)
  if (!target || existsSync(target)) return
  const drive = /^(?:\\\\\?\\)?([A-Za-z]:)/.exec(target)?.[1] ?? null
  if (drive && existsSync(`${drive}\\`)) {
    await unlink(link)
    return
  }
  throw new Error(t('storage.diskMissing', { drive: drive ?? target }))
}

/** Le vrai dossier du moteur (jonction suivie) : Ollama et tar.exe le reçoivent toujours sous ce chemin-là. */
export async function engineRoot(link: string = engineLink()): Promise<string> {
  await assertJunctionTargetPresent(link)
  await mkdir(link, { recursive: true })
  return realpath(link).catch(() => link)
}

export function isValidEngineVersion(version: string): boolean {
  return VERSION_PATTERN.test(version)
}

/** Le moteur réellement utilisable : `current.json` lisible ET son ollama.exe présent. `null` sinon. */
export async function installedEngine(root?: string): Promise<InstalledEngine | null> {
  const base = root ?? (existsSync(engineLink()) ? await engineRoot() : null)
  if (!base) return null
  try {
    const data = JSON.parse(await readFile(join(base, 'current.json'), 'utf-8')) as { version?: unknown }
    const version = typeof data.version === 'string' ? data.version : ''
    if (!isValidEngineVersion(version)) return null
    const dir = join(base, 'versions', version)
    const exe = join(dir, 'ollama.exe')
    return existsSync(exe) ? { version, dir, exe } : null
  } catch {
    return null
  }
}

/** Écrit la version utilisée d'un seul tenant : un `current.json` à moitié écrit ne doit jamais exister. */
export async function setCurrentEngine(root: string, version: string): Promise<void> {
  const target = join(root, 'current.json')
  const temporary = `${target}.tmp`
  await writeFile(temporary, JSON.stringify({ version }), 'utf-8')
  await renameWithRetries(temporary, target)
}

/**
 * Étape 346 : un antivirus qui inspecte le nouveau moteur (plusieurs Go de fichiers .exe et .dll) le tient ouvert
 * quelques secondes — Windows refuse alors le renommage (EPERM, EACCES, EBUSY). Réessayé ~30 s avant d'abandonner,
 * avec une phrase qui dit pourquoi au lieu du code brut de Windows.
 */
export const ENGINE_RENAME_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15000]

export async function renameWithRetries(
  from: string,
  to: string,
  delays: number[] = ENGINE_RENAME_RETRY_DELAYS_MS,
  move: (from: string, to: string) => Promise<void> = rename
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await move(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code ?? ''
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err
      if (attempt >= delays.length) throw new Error(t('ollamaEngine.locked'))
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
    }
  }
}

/** Ligne `<empreinte>  ./ollama-windows-amd64.zip` du fichier sha256sum.txt publié avec chaque version. */
export function checksumFor(sha256sum: string, fileName: string = ENGINE_ZIP): string | null {
  for (const line of sha256sum.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(?:\.\/)?(\S+)\s*$/i.exec(line.trim())
    if (match && match[2] === fileName) return match[1].toLowerCase()
  }
  return null
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/**
 * Dernière version publiée. L'API de GitHub d'abord ; sans elle (60 requêtes par heure sans compte), la page
 * « latest » redirige vers la page de la version, dont l'adresse contient le numéro. Les deux ignorent les
 * pré-versions. `null` si rien n'est joignable.
 */
export async function latestEngineVersion(fetchImpl: FetchLike = fetch): Promise<string | null> {
  try {
    const response = await fetchImpl('https://api.github.com/repos/ollama/ollama/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000)
    })
    if (response.ok) {
      const version = ((await response.json()) as { tag_name?: string }).tag_name?.replace(/^v/, '') ?? ''
      if (isValidEngineVersion(version)) return version
    }
  } catch {
    // On essaie la redirection juste en dessous.
  }
  try {
    const response = await fetchImpl(`${RELEASES}/latest`, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
    const location = response.headers.get('location') ?? ''
    const version = /\/tag\/v([^/?#]+)$/.exec(location)?.[1] ?? ''
    return isValidEngineVersion(version) ? version : null
  } catch {
    return null
  }
}

/** Adresse et empreinte du paquet d'une version. Lève une erreur lisible si l'empreinte est introuvable. */
export async function engineRelease(version: string, fetchImpl: FetchLike = fetch): Promise<EngineRelease> {
  if (!isValidEngineVersion(version)) throw new Error(t('ollamaEngine.badVersion', { version }))
  const base = `${RELEASES}/download/v${version}`
  let sha256: string | null = null
  try {
    const response = await fetchImpl(`${base}/sha256sum.txt`, { signal: AbortSignal.timeout(30_000) })
    if (response.ok) sha256 = checksumFor(await response.text())
  } catch {
    // Traité juste en dessous : sans empreinte, rien n'est installé.
  }
  if (!sha256) throw new Error(t('ollamaEngine.noChecksum', { version }))
  return { version, url: `${base}/${ENGINE_ZIP}`, sha256 }
}

export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}


export type EngineInstallProgress =
  | ({ phase: 'download' } & DownloadProgress)
  | { phase: 'verify' | 'extract' }

export interface EngineInstallDeps {
  download: (url: string, destination: string, onProgress: (progress: DownloadProgress) => void) => Promise<unknown>
  hash: (path: string) => Promise<string>
  extract: (zip: string, destination: string) => Promise<void>
  /** Tests : le renommage final et ses délais d'essai (antivirus), voir renameWithRetries. */
  move?: (from: string, to: string) => Promise<void>
  renameDelays?: number[]
  /** Tests : place libre du disque et taille décompressée du paquet (étape 564, voir unpackSpace.ts). */
  freeBytes?: (path: string) => Promise<number | null>
  unpackedBytes?: (zip: string) => Promise<number | null>
}

const OLLAMA_UNPACK: UnpackMessages = {
  diskFull: 'ollamaEngine.diskFull',
  writeRefused: 'ollamaEngine.writeRefused',
  failed: 'ollamaEngine.unzipFailed'
}

const defaultInstallDeps: EngineInstallDeps = {
  download: (url, destination, onProgress) => downloadToFile(url, destination, { onProgress }),
  hash: sha256OfFile,
  // Étape 575 : tar.exe s'il existe, sinon la décompression de Node (zipArchive.ts).
  extract: unzipTo
}

/** Dossier qui contient ollama.exe : la racine du paquet, ou un sous-dossier unique si le paquet en a un. */
async function findExeDir(dir: string): Promise<string | null> {
  if (existsSync(join(dir, 'ollama.exe'))) return dir
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.isDirectory() && existsSync(join(dir, entry.name, 'ollama.exe'))) return join(dir, entry.name)
  }
  return null
}

/**
 * Télécharge, vérifie et décompresse une version À CÔTÉ de celle en service (qui continue de tourner). Ne touche
 * pas à `current.json` : c'est l'appelant qui bascule, une fois la nouvelle version prête.
 */
export async function installEngineVersion(
  release: EngineRelease,
  onProgress: (progress: EngineInstallProgress) => void,
  options: { root?: string; deps?: EngineInstallDeps } = {}
): Promise<InstalledEngine> {
  const deps = options.deps ?? defaultInstallDeps
  const root = options.root ?? (await engineRoot())
  if (!isValidEngineVersion(release.version)) throw new Error(t('ollamaEngine.badVersion', { version: release.version }))
  const downloads = join(root, 'download')
  await mkdir(downloads, { recursive: true })
  const zip = join(downloads, `ollama-${release.version}.zip`)
  const versions = join(root, 'versions')
  const staging = join(versions, `${release.version}.partial`)
  // Étape 346 : un paquet déjà téléchargé ET vérifié est gardé si seule sa mise en place échoue (antivirus) — le
  // prochain essai repart de lui au lieu de retélécharger 1,6 Go.
  let keepZip = false
  try {
    const already = existsSync(zip) && (await deps.hash(zip).catch(() => '')).toLowerCase() === release.sha256.toLowerCase()
    if (!already) await deps.download(release.url, zip, (progress) => onProgress({ phase: 'download', ...progress }))
    onProgress({ phase: 'verify' })
    const digest = (await deps.hash(zip)).toLowerCase()
    if (digest !== release.sha256.toLowerCase()) throw new Error(t('ollamaEngine.badChecksum', { version: release.version }))
    keepZip = true
    onProgress({ phase: 'extract' })
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    // Étape 564 : la place est mesurée AVANT (2,4 Go décompressés pour 1,7 Go de paquet) ; un échec de tar.exe est dit
    // en une phrase (disque plein, antivirus), jamais par son mur d'erreurs.
    const room = await checkRoomToUnpack(zip, staging, OLLAMA_UNPACK, { free: deps.freeBytes, unpacked: deps.unpackedBytes })
    try {
      await deps.extract(zip, staging)
    } catch (err) {
      throw await describeUnpackFailure(err, staging, room, OLLAMA_UNPACK, { free: deps.freeBytes, folder: root })
    }
    const exeDir = await findExeDir(staging)
    if (!exeDir) throw new Error(t('ollamaEngine.noExe'))
    const final = join(versions, release.version)
    await rm(final, { recursive: true, force: true })
    await renameWithRetries(exeDir, final, deps.renameDelays, deps.move)
    keepZip = false
    return { version: release.version, dir: final, exe: join(final, 'ollama.exe') }
  } finally {
    // Le paquet (1,6 Go) ne sert plus une fois le moteur en place, ni s'il est faux ; un dossier à moitié décompressé
    // ne sert jamais.
    if (!keepZip) await rm(zip, { force: true }).catch(() => {})
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** « 0.40.4-rc1 » compte comme 0.40.4 : seule la partie chiffrée est comparée. */
export function isEngineVersionOlder(version: string, other: string): boolean {
  const parts = (v: string): number[] => v.split('.').map((p) => parseInt(p, 10) || 0)
  const a = parts(version)
  const b = parts(other)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff < 0
  }
  return false
}

/**
 * Étape 593 (Léo : « quand tu mets à jour Jaris, ça met à jour Ollama, pour n'avoir qu'un truc à mettre à jour ») : une
 * version plus récente que celle en service, déjà téléchargée À CÔTÉ (dossier complet, avec son ollama.exe — jamais
 * un `.partial`), prête à être utilisée au prochain lancement de Jaris. La plus récente s'il y en a plusieurs.
 */
export async function readyEngineUpdate(root: string, currentVersion: string): Promise<InstalledEngine | null> {
  const versions = join(root, 'versions')
  let best: string | null = null
  for (const entry of await readdir(versions).catch(() => [] as string[])) {
    if (!isValidEngineVersion(entry) || !isEngineVersionOlder(currentVersion, entry)) continue
    if (!existsSync(join(versions, entry, 'ollama.exe'))) continue
    if (!best || isEngineVersionOlder(best, entry)) best = entry
  }
  return best ? { version: best, dir: join(versions, best), exe: join(versions, best, 'ollama.exe') } : null
}

/**
 * Étape 594 (Léo : « et s'il éteint son PC avant qu'il désinstalle ? ») : le PC peut s'éteindre entre « la nouvelle
 * version est notée » et « l'ancienne est effacée ». L'ancienne reste alors sur le disque : elle sert de secours si la
 * nouvelle ne démarre pas (`olderEngineVersion`), et elle est effacée dès que la nouvelle a démarré pour de bon
 * (`removeOlderEngineVersions` — qui garde une version plus récente déjà téléchargée, en attente du prochain lancement).
 */
export async function olderEngineVersion(root: string, currentVersion: string): Promise<InstalledEngine | null> {
  const versions = join(root, 'versions')
  let best: string | null = null
  for (const entry of await readdir(versions).catch(() => [] as string[])) {
    if (!isValidEngineVersion(entry) || !isEngineVersionOlder(entry, currentVersion)) continue
    if (!existsSync(join(versions, entry, 'ollama.exe'))) continue
    if (!best || isEngineVersionOlder(best, entry)) best = entry
  }
  return best ? { version: best, dir: join(versions, best), exe: join(versions, best, 'ollama.exe') } : null
}

export async function removeOlderEngineVersions(root: string, keep: string): Promise<void> {
  const versions = join(root, 'versions')
  for (const entry of await readdir(versions).catch(() => [] as string[])) {
    if (entry === keep) continue
    const waiting = isValidEngineVersion(entry) && isEngineVersionOlder(keep, entry) && existsSync(join(versions, entry, 'ollama.exe'))
    if (!waiting) await rm(join(versions, entry), { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Une version qui n'a pas démarré ici (antivirus, processeur…) : notée pour ne pas la retélécharger (1,6 Go) à chaque
 * vérification. Une version plus récente sera essayée normalement.
 */
const FAILED_UPDATE_FILE = 'failed-update.json'

export async function failedEngineUpdate(root: string): Promise<string | null> {
  try {
    const data = JSON.parse(await readFile(join(root, FAILED_UPDATE_FILE), 'utf-8')) as { version?: unknown }
    return typeof data.version === 'string' && isValidEngineVersion(data.version) ? data.version : null
  } catch {
    return null
  }
}

export async function noteFailedEngineUpdate(root: string, version: string): Promise<void> {
  await writeFile(join(root, FAILED_UPDATE_FILE), JSON.stringify({ version }), 'utf-8').catch(() => {})
}

/** Efface toutes les versions sauf `keep` (et les restes d'une décompression interrompue). */
export async function removeOtherEngineVersions(root: string, keep: string): Promise<void> {
  const versions = join(root, 'versions')
  const entries = await readdir(versions).catch(() => [] as string[])
  for (const entry of entries) {
    if (entry !== keep) await rm(join(versions, entry), { recursive: true, force: true }).catch(() => {})
  }
}

/** Dans le dossier de modèles de la version Store : ceux de l'Ollama personnel y ont déjà été partagés. */
const SHARED_MARKER = '.partage-fait'

/**
 * Le dossier des modèles, chemin RÉEL (étape 289 : Ollama ne relit rien à travers une jonction). Entre
 * l'emplacement habituel (souvent une jonction posée par Jaris) et celui d'une variable OLLAMA_MODELS de
 * Windows, celui qui contient le plus de modèles : un utilisateur qui avait réglé son propre Ollama ailleurs ne
 * retélécharge rien. À égalité, l'emplacement habituel, celui que « Déplacer » gère.
 *
 * Version Store (étape 621) : le dossier de Jaris, le seul que Windows efface à la désinstallation. Les modèles d'un Ollama
 * personnel mieux rempli y sont PARTAGÉS une seule fois (modelSharing.ts : aucun octet recopié, rien retiré à cet Ollama ;
 * une seule fois, sinon un modèle supprimé dans Jaris reviendrait). Partage impossible (autre disque) : son dossier sert
 * tel quel, comme avant.
 */
export async function engineModelsDir(
  options: {
    defaultDir?: string
    variable?: string | undefined
    count?: (dir: string) => Promise<number>
    /** Version Store : le dossier habituel d'un Ollama personnel. `null` avec l'installeur : c'est aussi celui de Jaris. */
    personalDir?: string | null
    share?: (from: string, to: string) => Promise<boolean>
  } = {}
): Promise<string> {
  const store = process.windowsStore === true
  const defaultDir = options.defaultDir ?? ollamaModelsLink(store)
  const variable = 'variable' in options ? options.variable : process.env.OLLAMA_MODELS
  const personalDir = 'personalDir' in options ? options.personalDir : store ? join(homedir(), '.ollama', 'models') : null
  const count = options.count ?? countOllamaModels
  await mkdir(defaultDir, { recursive: true }).catch(() => {})
  const defaultReal = await realpath(defaultDir).catch(() => defaultDir)
  if (personalDir && existsSync(join(defaultReal, SHARED_MARKER))) return defaultReal
  let best = defaultReal
  let most = await count(defaultReal)
  for (const dir of [variable?.trim(), personalDir]) {
    const real = dir ? await realpath(dir).catch(() => null) : null
    if (!real || real === defaultReal) continue
    const models = await count(real)
    if (models > most) [best, most] = [real, models]
  }
  if (best === defaultReal || !personalDir) return best
  if (!(await (options.share ?? shareModels)(best, defaultReal))) return best
  await writeFile(join(defaultReal, SHARED_MARKER), '').catch(() => {})
  return defaultReal
}

/** Variables passées au moteur : son port, ses modèles. Le reste de l'environnement de Jaris est gardé. */
export function engineEnv(modelsDir: string, base: NodeJS.ProcessEnv = process.env, ramGb: number = detectRamGb()): NodeJS.ProcessEnv {
  // Étape 346 : OLLAMA_NOPRUNE — sans lui, Ollama efface au démarrage les morceaux d'un modèle dont le téléchargement a
  // été interrompu : relancé le lendemain, un modèle de 20 Go repartait de 0 %.
  return {
    ...base,
    OLLAMA_HOST: `127.0.0.1:${ENGINE_PORT}`,
    OLLAMA_MODELS: modelsDir,
    OLLAMA_NOPRUNE: '1',
    // Étape 621 : Ollama écrit sa clé dans `<dossier de l'utilisateur>\.ollama` (server/auth, os.UserHomeDir). Version Store :
    // dans la racine de Jaris, pour que la désinstallation l'efface aussi.
    ...(process.windowsStore === true ? { USERPROFILE: join(jarisLocalDir(), 'ollama-home') } : {}),
    // Étape 610 : lues par llama.cpp, qu'Ollama lance avec son propre environnement (promptCacheGb, systemResources.ts).
    LLAMA_ARG_CACHE_RAM: String(promptCacheGb(ramGb) * 1024),
    LLAMA_ARG_CTX_CHECKPOINTS: String(CONTEXT_CHECKPOINTS)
  }
}

/**
 * Lance `ollama serve`. Sous Windows, par Start-Process -WindowStyle Hidden, puis attendu : les programmes
 * qu'Ollama lance pour chaque modèle héritent d'une console cachée au lieu d'en ouvrir une visible, et
 * `taskkill /T` sur ce PowerShell arrête tout l'arbre (leçon notée dans CLAUDE.md sur les consoles d'Ollama).
 * Le chemin passe par une variable d'environnement, jamais dans le texte du script. Le dossier d'utilisateur donné à
 * Ollama (engineEnv) aussi : PowerShell, lui, démarre avec le vrai.
 */
export function spawnEngine(exe: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (process.platform === 'win32') {
    return spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference = 'Stop'; $env:USERPROFILE = $env:JARIS_OLLAMA_PROFILE; $server = Start-Process -FilePath $env:JARIS_OLLAMA_EXE -ArgumentList 'serve' -WindowStyle Hidden -PassThru; $server.WaitForExit(); exit $server.ExitCode"
      ],
      { stdio: 'ignore', windowsHide: true, env: { ...env, USERPROFILE: process.env.USERPROFILE, JARIS_OLLAMA_PROFILE: env.USERPROFILE, JARIS_OLLAMA_EXE: exe } }
    )
  }
  return spawn(exe, ['serve'], { stdio: 'ignore', windowsHide: true, env })
}
