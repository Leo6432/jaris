import { existsSync } from 'fs'
import { cp, lstat, mkdir, readdir, readlink, realpath, rename, rm, stat, statfs, unlink } from 'fs/promises'
import { spawn } from 'child_process'
import { dirname, join } from 'path'
import { t } from '../../shared/i18n'
import { jarisLocalDir } from './jarisLocalDir'

/**
 * Les dossiers LOURDS que d'autres logiciels écrivent à leur emplacement Windows habituel (sur C), et comment
 * les faire vivre dans le dossier de Jaris (storageRoot.ts) :
 * - les modèles Ollama (`%USERPROFILE%\.ollama\models`, plusieurs Go par modèle)
 * - le programme Ollama (`%LOCALAPPDATA%\Programs\Ollama`) et ses données (`%LOCALAPPDATA%\Ollama` : journaux
 *   et mises à jour téléchargées, 1,5 Go à chaque fois) — étape 143, « tout, jamais une partie »
 * - l'environnement Python géré par Jaris (`%LOCALAPPDATA%\Jaris\python-runtime`, torch en tête)
 * - le cache HuggingFace (`%USERPROFILE%\.cache\huggingface`) : modèles de transcription et de synthèse vocale
 * - le modèle de la voix, Supertonic (`%USERPROFILE%\.cache\supertonic3`), rangé hors du cache HuggingFace
 *
 * Une JONCTION NTFS remplace chaque emplacement habituel et pointe vers le dossier de Jaris : Ollama, Python
 * et huggingface_hub continuent d'écrire au même chemin qu'avant sans rien savoir du changement, les données
 * vivent physiquement ailleurs. Une jonction ne demande jamais de droits administrateur.
 *
 * Étape 143, Léo : « ça doit tout déplacer, jamais une partie ». Le déplacement est donc TRANSACTIONNEL, en
 * trois temps, au lieu de traiter chaque dossier indépendamment comme avant (un échec isolé laissait un
 * déplacement partiel) :
 *   1. copier : tous les dossiers sont copiés à destination — rien n'est encore touché à l'origine ;
 *   2. basculer : chaque dossier d'origine est renommé en `.jaris-old` et la jonction posée à sa place — un
 *      échec remet tout comme avant, dossier par dossier, dans l'ordre inverse ;
 *   3. finaliser : les `.jaris-old` et les anciens dossiers ne sont effacés que quand TOUT a basculé.
 *
 * Étape 621, version Store : aucune jonction. Chaque brique est directement dans la racine de Jaris (jarisLocalDir.ts), que
 * Windows efface à la désinstallation ; les jonctions des versions d'avant sont retirées (storeLayout.ts).
 */

export interface Brick {
  label: string
  link: string
  subdir: string
}

/** Les briques rangées directement dans la racine de Jaris (version Store) ; ni l'appli Ollama de Windows ni ses journaux. */
export function storeBricks(root: string): Brick[] {
  return classicBricks()
    .filter((brick) => brick.subdir !== 'ollama-app' && brick.subdir !== 'ollama-data')
    .map((brick) => ({ ...brick, link: join(root, brick.subdir) }))
}

export function bricks(): Brick[] {
  return process.windowsStore === true ? storeBricks(jarisLocalDir()) : classicBricks()
}

/** Les emplacements habituels de Windows (`jaris` : le dossier des moteurs, `~/.jaris` pour les anciennes versions Store). */
export function classicBricks(jaris: string = jarisLocalDir()): Brick[] {
  const profile = process.env.USERPROFILE ?? ''
  const local = process.env.LOCALAPPDATA ?? process.env.APPDATA ?? ''
  return [
    { label: t('brick.ollamaModels'), link: join(profile, '.ollama', 'models'), subdir: 'ollama-models' },
    { label: t('brick.ollamaApp'), link: join(local, 'Programs', 'Ollama'), subdir: 'ollama-app' },
    { label: t('brick.ollamaData'), link: join(local, 'Ollama'), subdir: 'ollama-data' },
    { label: t('brick.python'), link: join(jaris, 'python-runtime'), subdir: 'python-runtime' },
    { label: t('brick.hfCache'), link: join(profile, '.cache', 'huggingface'), subdir: 'huggingface-cache' },
    // Étape 155 (Léo : « C:\Users\happy\.cache\supertonic3\onnx\vector_estimator.onnx, Supertonic c'est pas
    // Jaris ? ») : la voix de Jaris range son modèle HORS du cache HuggingFace, dans ~/.cache/<cache_dir> du
    // modèle par défaut (supertonic/config.py, supertonic==1.3.1 : DEFAULT_MODEL = "supertonic-3" -> "supertonic3").
    // À revoir si requirements.txt change de version de Supertonic (garde-fou : test-models-location.mjs).
    { label: t('brick.voice'), link: join(profile, '.cache', 'supertonic3'), subdir: 'supertonic-cache' },
    // Étape 173 : le moteur et le modèle de dessin (environ 5 Go, voir imageGenerator.ts).
    // Le Montage (étape 189) n'est plus une brique depuis l'étape 200 : retiré, son paquet est effacé au
    // démarrage (legacyCleanup.ts).
    { label: t('brick.image'), link: join(jaris, 'image-generation'), subdir: 'image-generation' },
    // Étape 336 : l'Ollama de Jaris (ollamaEngine.ts, même emplacement que engineLink()). Son nom commence par
    // « ollama » : relocation.ts arrête Ollama avant de le déplacer, comme les autres briques d'Ollama.
    { label: t('brick.ollamaEngine'), link: join(jaris, 'ollama-engine'), subdir: 'ollama-engine' }
  ]
}

/**
 * Le VRAI dossier où vivent les données : `link` lui-même s'il s'agit d'un dossier normal, sa cible s'il
 * s'agit d'une jonction, ou `null` s'il n'existe pas encore (rien n'a jamais été installé à cet endroit).
 */
export async function currentRealDir(link: string): Promise<string | null> {
  try {
    const info = await lstat(link)
    return info.isSymbolicLink() ? await readlink(link) : link
  } catch {
    return null
  }
}

/**
 * Étape 496 (Léo : ancien Jaris désinstallé, son dossier D:\Jaris effacé, puis la version Store) : les jonctions
 * posées par l'ancien Jaris (Python, moteur d'Ollama, voix, dessin…) pointaient vers des dossiers effacés, sur un
 * disque BIEN branché ; tout ce qui passait par elles échouait (« disque D: débranché », ENOENT). Une jonction dont le
 * disque est présent mais la cible absente est morte : elle est retirée (rien derrière), son logiciel se réinstalle
 * dans un dossier normal. Un disque absent (débranché) n'est jamais touché : l'étape 346 le signale.
 * Appelé au démarrage (reconcileStorage) et avant l'installation du premier lancement (runFirstRunSetup).
 */
export async function dropDeadJunctions(list: Brick[] = bricks(), exists: (path: string) => boolean = existsSync): Promise<string[]> {
  const dropped: string[] = []
  for (const brick of list) {
    if (!(await isLink(brick.link))) continue
    const target = await readlink(brick.link).catch(() => null)
    if (!target || exists(target)) continue
    const drive = /^(?:\\\\\?\\)?([A-Za-z]:)/.exec(target)?.[1]
    if (!drive || !exists(`${drive}\\`)) continue
    try {
      await unlink(brick.link)
      dropped.push(brick.link)
    } catch {
      // Refusé (droits, fichier ouvert) : la règle de l'étape 346 dira quoi faire au prochain usage.
    }
  }
  return dropped
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink()
  } catch {
    return false
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/** Retire une jonction SANS toucher à son contenu (un `rm -r` sur une jonction viderait sa cible). */
async function removeLink(path: string): Promise<void> {
  await unlink(path)
}

/** `mklink /J` plutôt que `fs.symlink('junction')`, qui redemande des droits administrateur sur certains Windows. */
export function createJunction(link: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('cmd.exe', ['/c', 'mklink', '/J', link, target], { windowsHide: true })
    let stderr = ''
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', reject)
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || t('move.mklinkFailed', { code: String(code) })))))
  })
}

/** Taille totale d'un dossier, en octets (les jonctions internes ne sont pas suivies). */
export async function folderSize(path: string): Promise<number> {
  let entries
  try {
    entries = await readdir(path, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    const full = join(path, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) total += await folderSize(full)
    else total += (await stat(full).catch(() => ({ size: 0 }))).size
  }
  return total
}

/** Place libre sur le disque qui contiendra `path` (via son premier parent existant), `null` si illisible. */
export async function freeBytes(path: string): Promise<number | null> {
  let probe = path
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  try {
    // Le disque où les fichiers iront VRAIMENT : le dossier du paquet Store peut mener à un autre disque (étape 621).
    const info = await statfs(await realpath(probe))
    return info.bavail * info.bsize
  } catch {
    return null
  }
}

export interface PreparedMove {
  brick: Brick
  /** Où sont les données aujourd'hui (`null` : rien d'installé encore, seule la jonction sera posée). */
  real: string | null
  target: string
  /** Vrai si CE déplacement a créé `target` : lui seul a le droit de l'effacer en cas d'abandon. */
  createdTarget: boolean
}

export interface CommittedMove extends PreparedMove {
  /** L'ancien `link` renommé (dossier normal ou ancienne jonction), `null` s'il n'existait pas. */
  backup: string | null
}

/** Ce qu'il faut déplacer vers `root` : tout dossier qui n'y est pas déjà. */
export async function planMoves(root: string, list: Brick[] = bricks()): Promise<PreparedMove[]> {
  const plans: PreparedMove[] = []
  for (const brick of list) {
    const target = join(root, brick.subdir)
    const real = await currentRealDir(brick.link)
    if (real === target) continue
    plans.push({ brick, real: real && existsSync(real) ? real : null, target, createdTarget: false })
  }
  return plans
}

/** Octets à copier pour ces déplacements. */
export async function bytesToCopy(plans: PreparedMove[]): Promise<number> {
  let total = 0
  for (const plan of plans) if (plan.real) total += await folderSize(plan.real)
  return total
}

/**
 * Étape 1 : copie tout vers la destination, sans rien toucher à l'origine. En cas d'échec, les dossiers créés
 * par CETTE copie sont effacés et l'erreur remonte — tout reste exactement comme avant.
 */
export async function copyAll(plans: PreparedMove[], onProgress: (message: string) => void): Promise<void> {
  try {
    for (const plan of plans) {
      plan.createdTarget = !existsSync(plan.target)
      await mkdir(plan.target, { recursive: true })
      if (plan.real) {
        onProgress(t('move.copying', { what: plan.brick.label }))
        await cp(plan.real, plan.target, { recursive: true, force: true })
      }
    }
  } catch (err) {
    await discardCopies(plans)
    throw err
  }
}

export async function discardCopies(plans: PreparedMove[]): Promise<void> {
  for (const plan of plans) {
    if (plan.createdTarget) await rm(plan.target, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Étape 2 : bascule chaque emplacement habituel vers sa copie. Un échec défait les bascules déjà faites, dans
 * l'ordre inverse, puis l'erreur remonte (les copies restent : à l'appelant de les effacer).
 */
export async function switchAll(plans: PreparedMove[]): Promise<CommittedMove[]> {
  const done: CommittedMove[] = []
  try {
    for (const plan of plans) {
      let backup: string | null = null
      if (await exists(plan.brick.link)) {
        backup = `${plan.brick.link}.jaris-old`
        if (await exists(backup)) {
          // Reste d'un essai interrompu : une jonction est retirée seule, un vrai dossier effacé.
          if (await isLink(backup)) await removeLink(backup)
          else await rm(backup, { recursive: true, force: true })
        }
        await rename(plan.brick.link, backup)
      }
      try {
        // `mklink /J` ne crée jamais le dossier PARENT (ex: %USERPROFILE%\.cache sur une machine neuve).
        await mkdir(dirname(plan.brick.link), { recursive: true })
        await createJunction(plan.brick.link, plan.target)
      } catch (err) {
        if (backup) await rename(backup, plan.brick.link)
        throw new Error(t('common.labelValue', { label: plan.brick.label, value: err instanceof Error ? err.message : String(err) }))
      }
      done.push({ ...plan, backup })
    }
    return done
  } catch (err) {
    await undoSwitches(done)
    throw err
  }
}

export async function undoSwitches(done: CommittedMove[]): Promise<void> {
  for (const move of [...done].reverse()) {
    await removeLink(move.brick.link).catch(() => {})
    if (move.backup) await rename(move.backup, move.brick.link).catch(() => {})
  }
}

/**
 * Étape 3 : tout a basculé, les anciens emplacements peuvent disparaître. Un effacement qui échoue (fichier
 * verrouillé) ne remet rien en cause : les données sont déjà à destination, il ne reste qu'un résidu, renvoyé
 * pour être signalé.
 */
export async function finalizeAll(done: CommittedMove[]): Promise<string[]> {
  const leftovers: string[] = []
  for (const move of done) {
    try {
      if (move.backup && (await isLink(move.backup))) {
        await removeLink(move.backup)
        // L'ancienne jonction pointait vers `real` (un ancien dossier de Jaris) : c'est lui qu'on efface.
        if (move.real && move.real !== move.target) await rm(move.real, { recursive: true, force: true })
      } else if (move.backup) {
        await rm(move.backup, { recursive: true, force: true })
      }
    } catch {
      leftovers.push(move.backup ?? move.brick.link)
    }
  }
  return leftovers
}

/**
 * Les trois temps d'un coup, pour la réconciliation au démarrage (storageRoot.ts a une racine, mais un
 * dossier n'y est pas encore : Ollama installé depuis sur C, machine neuve où rien n'existe…). Tout ou rien.
 */
export async function moveBricksInto(root: string, onProgress: (message: string) => void): Promise<string[]> {
  const plans = await planMoves(root)
  if (!plans.length) return []
  await copyAll(plans, onProgress)
  let done: CommittedMove[]
  try {
    done = await switchAll(plans)
  } catch (err) {
    await discardCopies(plans)
    throw err
  }
  return finalizeAll(done)
}

/** État affiché dans Options : où vit réellement chaque dossier, lu sur le disque. */
export async function listBrickLocations(): Promise<{ label: string; path: string }[]> {
  const out: { label: string; path: string }[] = []
  for (const brick of bricks()) out.push({ label: brick.label, path: (await currentRealDir(brick.link)) ?? brick.link })
  return out
}
