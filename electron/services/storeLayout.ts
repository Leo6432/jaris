import { existsSync } from 'fs'
import { lstat, mkdir, readdir, readlink, rename, rm, rmdir, unlink } from 'fs/promises'
import { homedir } from 'os'
import { join, win32 } from 'path'
import { classicBricks } from './modelsLocation'
import { shareModels } from './modelSharing'

/**
 * Étape 621 — version Store : ce que les versions d'avant laissaient HORS du dossier de Jaris, donc hors de portée de la
 * désinstallation (Windows n'efface que le dossier privé du paquet, storageRoot.ts) :
 * - des jonctions aux emplacements habituels (`~/.ollama/models`, `~/.cache/huggingface`, `~/.cache/supertonic3`,
 *   `~/.jaris/…`, `Programs\Ollama`…). Jaris n'en a plus besoin (jarisLocalDir.ts) ; mortes après une désinstallation,
 *   elles empêcheraient un Ollama installé plus tard de démarrer ;
 * - la clé que l'Ollama de Jaris créait dans `~/.ollama`.
 *
 * Ce qui n'est PAS à Jaris reste à son propriétaire : un Ollama personnel garde son programme et ses modèles, les modèles
 * Hugging Face d'autres logiciels retournent dans leur dossier.
 */

/** Les modèles que Jaris range dans le cache Hugging Face (python/voice_server.py, vérifié par test-store-layout.mjs). */
export const JARIS_HUB_MODELS = ['models--istupakov--parakeet-tdt-0.6b-v3-onnx', 'models--evewashere--cohere-transcribe-03-2026-ungated']

const OLLAMA_KEYS = ['id_ed25519', 'id_ed25519.pub']

export interface StoreLayoutDeps {
  profile: string
  /** Où un Ollama personnel est installé (son ollama.exe). */
  personalOllama: string[]
  share: (from: string, to: string) => Promise<boolean>
}

function windowsDeps(): StoreLayoutDeps {
  return {
    profile: process.env.USERPROFILE || homedir(),
    personalOllama: [
      join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe'),
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Ollama', 'ollama.exe')
    ],
    share: shareModels
  }
}

async function linkTarget(path: string): Promise<string | null> {
  try {
    return (await lstat(path)).isSymbolicLink() ? await readlink(path) : null
  } catch {
    return null
  }
}

const lastName = (path: string): string => win32.basename(path.replace(/[\\/]+$/, ''))

const sameDir = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()

/** Le disque de ce chemin est-il là ? Débranché, on ne sait pas ce qu'il contient : on n'y touche pas (étape 346). */
function driveIsPresent(path: string): boolean {
  const drive = /^(?:\\\\\?\\)?([A-Za-z]:)/.exec(path)?.[1]
  return !drive || existsSync(`${drive}\\`)
}

async function removeEmptyDir(dir: string): Promise<void> {
  await rmdir(dir).catch(() => {})
}

/** Le dossier préparé à côté d'une jonction, avant de la remplacer d'un seul geste. */
const waitingDir = (link: string): string => `${link}.jaris-rendu`

async function replaceLink(link: string): Promise<void> {
  await unlink(link)
  await rename(waitingDir(link), link)
}

/** Les modèles Hugging Face qui ne sont pas à Jaris. */
async function otherHubModels(cache: string): Promise<string[]> {
  const names = await readdir(join(cache, 'hub')).catch(() => [] as string[])
  return names.filter((name) => /^(models|datasets|spaces)--/.test(name) && !JARIS_HUB_MODELS.includes(name))
}

/**
 * Le cache Hugging Face est commun à tous les logiciels : ceux de l'utilisateur, embarqués dans le dossier de Jaris par les
 * versions d'avant, retournent à leur place. `false` (rien n'a bougé) si Windows refuse, par exemple entre deux disques.
 */
async function giveBackOtherHubModels(cache: string, link: string): Promise<boolean> {
  const hub = join(cache, 'hub')
  const waiting = waitingDir(link)
  const others = await otherHubModels(cache)
  if (!others.length && !existsSync(waiting)) {
    await unlink(link)
    return true
  }
  const moved: string[] = []
  try {
    await mkdir(join(waiting, 'hub'), { recursive: true })
    for (const name of others) {
      await rename(join(hub, name), join(waiting, 'hub', name))
      moved.push(name)
    }
    await replaceLink(link)
    return true
  } catch (err) {
    console.error('[jaris] Modèles Hugging Face d’un autre logiciel gardés où ils sont :', err)
    for (const name of moved) await rename(join(waiting, 'hub', name), join(hub, name)).catch(() => {})
    await removeEmptyDir(join(waiting, 'hub'))
    await removeEmptyDir(waiting)
    return false
  }
}

/** L'Ollama personnel lisait ses modèles à travers cette jonction : il les garde, sans dépendre de Jaris. */
async function giveBackOllamaModels(models: string, link: string, share: StoreLayoutDeps['share']): Promise<boolean> {
  if (!(await share(models, waitingDir(link)))) {
    await rm(waitingDir(link), { recursive: true, force: true }).catch(() => {})
    return false
  }
  await replaceLink(link)
  return true
}

/**
 * Au moment de tout ranger dans l'appli (relocation.ts) : ce dossier, dont Jaris vient de prendre une copie, sert-il encore
 * à un autre logiciel ? Alors il lui reste.
 */
export async function usedByAnother(subdir: string, dir: string, deps: StoreLayoutDeps = windowsDeps()): Promise<boolean> {
  if (subdir === 'huggingface-cache') return (await otherHubModels(dir)).length > 0
  if (subdir !== 'ollama-models' || !hasPersonalOllama(deps)) return false
  const target = await linkTarget(join(deps.profile, '.ollama', 'models'))
  return target !== null && sameDir(target, dir)
}

const hasPersonalOllama = (deps: StoreLayoutDeps): boolean => deps.personalOllama.some((exe) => existsSync(exe))

/** Au démarrage de la version Store, avant de lancer Ollama et la voix. Sans effet une fois tout en place. */
export async function settleStoreLayout(root: string, deps: StoreLayoutDeps = windowsDeps()): Promise<void> {
  const { profile } = deps
  const engines = join(profile, '.jaris')
  const personalOllama = hasPersonalOllama(deps)
  for (const brick of classicBricks(engines)) {
    const { link, subdir } = brick
    const ours = join(root, subdir)
    try {
      // Un remplacement coupé en plein milieu (panne de courant) se termine.
      if (!existsSync(link) && existsSync(waitingDir(link)) && !(await linkTarget(link))) await rename(waitingDir(link), link)
      const target = await linkTarget(link)
      if (!target) {
        // Un moteur de Jaris jamais rangé dans sa racine (place insuffisante, à l'époque) : ce dossier n'est qu'à lui.
        if (!link.startsWith(engines) || !existsSync(link)) continue
        await removeEmptyDir(ours)
        if (existsSync(ours)) await rm(link, { recursive: true, force: true })
        else await rename(link, ours)
        continue
      }
      // Une jonction de Jaris mène toujours à un dossier du nom de la brique ; toute autre est à l'utilisateur.
      if (lastName(target) !== subdir || !driveIsPresent(target)) continue
      if (subdir === 'ollama-app' || subdir === 'ollama-data') {
        if (personalOllama) continue
        await unlink(link)
        await rm(target, { recursive: true, force: true })
        await removeEmptyDir(join(target, '..'))
        continue
      }
      const alive = existsSync(target)
      // Un dossier laissé exprès à un autre logiciel (usedByAnother).
      if (alive && !sameDir(target, ours)) continue
      let settled = false
      if (subdir === 'huggingface-cache') settled = await giveBackOtherHubModels(ours, link)
      else if (subdir === 'ollama-models' && personalOllama) settled = await giveBackOllamaModels(ours, link, deps.share)
      else {
        await unlink(link)
        settled = true
      }
      // Rien à rendre d'ici (deux disques) : la jonction reste tant qu'elle mène quelque part, morte elle bloquerait tout.
      if (!settled && !alive) await unlink(link)
    } catch (err) {
      console.error(`[jaris] Raccourci ${link} non retiré, nouvel essai au prochain démarrage :`, err)
    }
  }
  const ollamaDir = join(profile, '.ollama')
  if (!personalOllama) {
    const keys = join(root, 'ollama-home', '.ollama')
    for (const name of OLLAMA_KEYS) {
      if (!existsSync(join(ollamaDir, name)) || existsSync(join(keys, name))) continue
      await mkdir(keys, { recursive: true }).catch(() => {})
      await rename(join(ollamaDir, name), join(keys, name)).catch(() => {})
    }
  }
  for (const dir of [ollamaDir, engines, join(profile, '.cache')]) await removeEmptyDir(dir)
}
