import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readdirSync } from 'fs'
import { mkdir, readdir, readFile, readlink, rm, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { stopProgramsIn } from './stopProgramsIn'
import { unzipTo } from './zipArchive'
import { config } from '../config'
import { pythonScriptsDir } from '../paths'
import { getStorageRoot } from './storageRoot'
import { jarisLocalDir } from './jarisLocalDir'
import { downloadToFile } from './download'
import { t } from '../../shared/i18n'
import { failureDetail } from '../../shared/failureDetail'

/**
 * Installe et gère le Python de Jaris (étape 16 du roadmap).
 *
 * En développement, Python est installé à la main par le développeur (`python -m venv`, `pip install -r
 * python/requirements.txt`) et `PYTHON_BIN` du .env pointe dessus. Pour le public, ces commandes n'existent
 * pas : l'application télécharge elle-même un Python autonome et y installe ses dépendances au premier
 * lancement, sans jamais ouvrir de terminal.
 *
 * "Autonome" veut dire un Python complet qui se décompresse dans un dossier et fonctionne tel quel : rien à installer
 * sur la machine, rien qui touche au Python que l'utilisateur a peut-être déjà, et donc aucun risque de casser un
 * environnement existant ou d'entrer en conflit avec lui. Étape 569 : c'est le paquet OFFICIEL de python.org (publié sur
 * NuGet, signé), plus python-build-standalone (non signé) — voir PYTHON_PACKAGE.
 */

/**
 * Dossier de travail de Jaris hors du dossier d'installation : survit à une mise à jour de l'application. Étape 500 :
 * hors d'AppData dans la version Store (jarisLocalDir.ts), où pip ne pouvait pas renommer ses fichiers.
 */
function jarisDataDir(): string {
  return jarisLocalDir()
}

function runtimeDir(): string {
  return join(jarisDataDir(), 'python-runtime')
}

/**
 * Marque une installation terminée ET à jour : contient l'empreinte de requirements.txt au moment de
 * l'installation. Comparer cette empreinte (plutôt que de simplement tester l'existence du dossier) fait
 * que l'ajout d'une dépendance dans une future version de Jaris redéclenche tout seul l'installation des
 * paquets manquants, sans que l'utilisateur ait à s'en rendre compte (voir aussi étape 20, mise à jour
 * automatique de l'application).
 */
function stampPath(): string {
  return join(runtimeDir(), '.jaris-deps')
}

function requirementsPath(): string {
  return join(pythonScriptsDir(), 'requirements.txt')
}

/** Cherche python.exe dans l'arborescence extraite plutôt que de supposer où l'archive l'a placé. */
function findPythonExe(dir: string, depth = 0): string | null {
  if (depth > 3 || !existsSync(dir)) return null
  const entries = readdirSync(dir, { withFileTypes: true })
  const exe = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'python.exe')
  if (exe) return join(dir, exe.name)
  for (const entry of entries.filter((e) => e.isDirectory())) {
    const found = findPythonExe(join(dir, entry.name), depth + 1)
    if (found) return found
  }
  return null
}

/** Le Python installé par Jaris, ou `null` s'il n'a pas encore été installé sur cette machine. */
export function managedPythonExe(): string | null {
  return pythonExeIn(runtimeDir())
}

/**
 * Le Python à utiliser pour lancer les sidecars : celui installé par Jaris s'il existe, sinon `PYTHON_BIN`
 * du .env (le cas du développement, où l'environnement est monté à la main). Jamais l'inverse : une
 * installation gérée par Jaris a forcément les bonnes dépendances, alors qu'un `python` du PATH peut être
 * n'importe quelle version sans rien d'installé.
 */
export function resolvePythonBin(): string {
  return managedPythonExe() ?? config.python.bin
}

async function requirementsHash(): Promise<string> {
  const content = await readFile(requirementsPath(), 'utf8')
  return createHash('sha256').update(content).digest('hex')
}

/** true si Python ET les dépendances de la version actuelle de Jaris sont déjà installés. */
export async function isPythonRuntimeReady(): Promise<boolean> {
  if (!managedPythonExe()) return false
  try {
    return (await readFile(stampPath(), 'utf8')).trim() === (await requirementsHash())
  } catch {
    // Pas de marqueur (installation interrompue en plein milieu, par exemple) : à refaire.
    return false
  }
}

export type InstallProgress = (message: string, percent?: number) => void

/** Lance une commande en relayant sa sortie ligne par ligne, pour que l'utilisateur voie que ça avance. */
/**
 * Étape 497 (Léo, version Store : « installation des dépendances Python échouée (code 1) », sans rien d'autre) : la
 * vraie raison donnée par pip (ses lignes « ERROR: … ») était perdue — seule la dernière ligne de chaque morceau de
 * sortie passait à l'écran, puis disparaissait. Les dernières lignes sont gardées pour le message d'échec.
 */
export function pipFailureDetail(lines: string[]): string {
  return failureDetail(lines)
}

function run(exe: string, args: string[], onProgress: InstallProgress, output?: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    // pip désarchive les grosses roues PyTorch dans le TEMP du processus, même avec --no-cache-dir.
    // Garder ce travail transitoire dans la racine de Jaris évite de saturer C: pendant l'installation.
    const tempDir = getStorageRoot() ? join(runtimeDir(), '.install-temp') : null
    if (tempDir) mkdirSync(tempDir, { recursive: true })
    const env = tempDir ? { ...process.env, TEMP: tempDir, TMP: tempDir, TMPDIR: tempDir } : process.env
    const proc = spawn(exe, args, { windowsHide: true, env })
    const relay = (chunk: Buffer): void => {
      const lines = chunk.toString().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      if (output) {
        output.push(...lines)
        if (output.length > 200) output.splice(0, output.length - 200)
      }
      const line = lines.pop()
      if (line) onProgress(line)
    }
    proc.stdout?.on('data', relay)
    proc.stderr?.on('data', relay)
    // spawn() signale un exécutable introuvable de façon asynchrone via 'error', jamais en levant
    // directement : sans ce listener, Node en ferait une exception non rattrapée qui planterait Jaris.
    proc.on('error', reject)
    proc.on('close', (code) => resolve(code ?? 1))
  })
}

/**
 * Étape 569 (Léo : piste « B » après l'étape 568) : Python vient du paquet OFFICIEL de python.org publié sur NuGet
 * (« python », celui que Microsoft documente pour installer Python sans installeur). Tous ses programmes et modules sont
 * signés (mesuré sur ce paquet : 30 fichiers par la Python Software Foundation, 2 par Microsoft ; les 6 non signés sont
 * les modèles de lanceurs de pip, jamais exécutés par Jaris). Avant : python-build-standalone, non signé — le Contrôle
 * intelligent des applications de Windows 11 bloquait son module select.pyd (rapport Sentry, étape 568).
 *
 * Version et empreinte FIGÉES : plus de recherche sur l'API de GitHub (et plus sa limite de 60 lectures par heure), un
 * fichier vérifié octet par octet. 3.12.10 est la dernière version 3.12 publiée avec ses programmes Windows (les
 * suivantes ne corrigent que la sécurité, sans programmes) ; la série 3.12 reste celle des paquets figés de
 * requirements.txt. Le paquet contient pip (pas de téléchargement en plus).
 */
export const PYTHON_PACKAGE = {
  version: '3.12.10',
  url: 'https://api.nuget.org/v3-flatcontainer/python/3.12.10/python.3.12.10.nupkg',
  sha256: '0eb85c2dfccccf1b17352de4c397f69194035b7d37149eacc16f1147d93de3b8'
} as const

async function sha256OfFile(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

/** Le python.exe du paquet NuGet est dans `tools/` ; sinon (ancienne installation), cherché dans l'arborescence. */
function pythonExeIn(dir: string): string | null {
  const official = join(dir, 'tools', 'python.exe')
  return existsSync(official) ? official : findPythonExe(dir)
}

/**
 * `--no-cache-dir` (étape 143, « tout sur D, jamais une partie ») : sans lui, pip garde une copie de chaque
 * paquet téléchargé dans %LOCALAPPDATA%\pip\cache — sur C quoi que Léo ait choisi.
 * Rien à perdre : Jaris n'installe ces paquets qu'une fois, le cache ne resservirait qu'à une réinstallation.
 */
export const PIP_INSTALL = ['-m', 'pip', 'install', '--no-cache-dir'] as const

/**
 * Installe les dépendances Python. Plus de PyTorch depuis l'étape 158 : il ne servait qu'à Cohere Transcribe,
 * remplacé par Parakeet v3 (onnx-asr, sur le processeur) — plus d'installation à part avec un index CUDA dédié,
 * et plus de 2,5 Go à télécharger.
 */
async function installDependencies(python: string, onProgress: InstallProgress): Promise<void> {
  onProgress(t('py.installingDeps'))
  const output: string[] = []
  const code = await run(python, [...PIP_INSTALL, '-r', requirementsPath()], onProgress, output)
  if (code !== 0) {
    const failed = t('py.depsFailed', { code: String(code) })
    const detail = pipFailureDetail(output)
    throw new Error(detail ? t('common.labelValue', { label: failed, value: detail }) : failed)
  }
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

/** Étape 576 : attentes entre les essais d'effacement (un antivirus qui lit un fichier le libère en quelques secondes). */
export const CLEAR_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000]

/**
 * Vide le dossier de Python avant une (ré)installation. Étape 576 (Sentry, PC en Jamaïque : « EPERM: operation not
 * permitted, unlink '…\\python-runtime\\tools\\python312.dll' » quelques secondes après le lancement de Jaris) : un
 * fichier de l'ancien Python était encore utilisé — un Python de Jaris resté ouvert (voix d'un lancement précédent),
 * ou l'antivirus en train de le lire. Les programmes lancés depuis ce dossier sont d'abord arrêtés, puis l'effacement
 * est réessayé quelques secondes ; s'il reste impossible, le message dit quel fichier et quoi faire.
 */
export async function clearRuntimeDir(
  dir: string,
  deps: { stop?: (dir: string) => Promise<void>; remove?: (path: string) => Promise<void>; delays?: readonly number[] } = {}
): Promise<void> {
  const remove = deps.remove ?? ((path: string) => rm(path, { recursive: true, force: true }))
  const delays = deps.delays ?? CLEAR_RETRY_DELAYS_MS
  await (deps.stop ?? stopProgramsIn)(dir)
  for (let attempt = 0; ; attempt++) {
    try {
      for (const entry of await readdir(dir)) await remove(join(dir, entry))
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw err
      if (attempt >= delays.length) {
        const path = (err as NodeJS.ErrnoException).path ?? ''
        throw new Error(t('py.fileLocked', { file: path.split(/[\\/]/).pop() || path }))
      }
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
    }
  }
}

/**
 * Installe Python et ses dépendances de bout en bout. Rejette avec un message lisible en cas d'échec : il
 * est affiché tel quel à l'utilisateur, qui n'a aucun terminal où aller lire une erreur.
 */
export async function installPythonRuntime(onProgress: InstallProgress): Promise<void> {
  const dir = runtimeDir()
  await assertJunctionTargetPresent(dir)
  // Repart d'un dossier propre : une installation précédente interrompue en plein milieu laisserait une
  // arborescence à moitié extraite, dont on ne peut rien conclure de fiable. On vide son CONTENU sans
  // supprimer le dossier lui-même : quand il est une jonction vers le dossier de Jaris (étape 143, autre
  // disque), l'effacer puis le recréer le remettrait sur C sans prévenir.
  await mkdir(dir, { recursive: true })
  await clearRuntimeDir(dir)

  onProgress(t('py.downloading', { percent: 0 }), 0)
  const archivePath = join(dir, 'python.zip')
  // Étape 234 (bêta) : le téléchargeur commun (download.ts) plutôt qu'une copie sans délai d'inactivité ni
  // contrôle de taille — un téléchargement bloqué laissait l'écran figé sur « 43 % » pour toujours.
  // Ses échecs (pas d'internet, coupure, disque plein) arrivent déjà en phrases lisibles (describeDownloadFailure).
  await downloadToFile(PYTHON_PACKAGE.url, archivePath, {
    onProgress: ({ percent }) => {
      if (percent !== null) onProgress(t('py.downloading', { percent: Math.round(percent) }), percent)
    }
  })
  // Étape 569 : le fichier reçu est exactement celui de python.org (empreinte figée), sinon rien n'est installé.
  if ((await sha256OfFile(archivePath)) !== PYTHON_PACKAGE.sha256) {
    await rm(archivePath, { force: true })
    throw new Error(t('py.badChecksum', { version: PYTHON_PACKAGE.version }))
  }

  onProgress(t('py.extracting'))
  // Un paquet NuGet est un .zip. Étape 575 : `run('tar', …)` cherchait tar dans le PATH et échouait sur un PC sans
  // tar.exe (« spawn tar ENOENT ») ; la porte commune prend le tar.exe de Windows, ou la décompression de Node.
  try {
    await unzipTo(archivePath, dir)
  } catch (err) {
    throw new Error(t('py.extractFailed', { error: err instanceof Error ? err.message.split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? err.message : String(err) }))
  }
  await rm(archivePath, { force: true })

  const python = pythonExeIn(dir)
  if (!python) throw new Error(t('py.noExe'))

  await installDependencies(python, onProgress)
  await rm(join(dir, '.install-temp'), { recursive: true, force: true }).catch(() => {})
  await writeFile(stampPath(), await requirementsHash())
  onProgress(t('py.done'), 100)
}
