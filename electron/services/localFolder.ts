import { mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { dirname, join, relative, resolve, sep, isAbsolute } from 'path'
import { normalizeRepoPath, type RepoAgentDeps } from './repoAgent'

/**
 * Étape 563 (Léo : « les mêmes options qu'OpenCode et pi ») : l'agent du mode Code travaille sur un DOSSIER du PC, comme
 * OpenCode et pi (leur mode principal) — pas seulement sur un dépôt GitHub. Les fichiers sont lus et modifiés sur le
 * disque ; la version d'avant de chaque fichier touché est gardée en mémoire, pour tout annuler.
 *
 * Jamais hors du dossier choisi (chemin revérifié après résolution) ; .git et node_modules ne sont jamais listés ni
 * modifiés.
 */

/** Dossiers jamais parcourus : l'historique de git, les dépendances installées, les caches. */
const SKIPPED_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.cache', '.turbo'])
/** Au-delà, la liste s'arrête (un dossier personnel entier choisi par erreur ne doit pas tout parcourir). */
export const MAX_FOLDER_FILES = 5000
/** Comme sur GitHub (github.ts) : un fichier plus lourd n'est ni lu ni modifié par le modèle. */
const MAX_TEXT_BYTES = 400_000

/** Tous les fichiers du dossier (chemins relatifs avec « / »), triés, sans les dossiers ignorés. */
export async function listFolderFiles(root: string, limit = MAX_FOLDER_FILES): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    if (found.length >= limit) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (found.length >= limit) return
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(join(dir, entry.name), path)
      } else if (entry.isFile()) found.push(path)
    }
  }
  await walk(root, '')
  return found.sort()
}

/** Le chemin sur le disque d'un chemin donné par le modèle, ou une erreur s'il sortirait du dossier. */
export function folderTarget(root: string, raw: unknown): { path: string; full: string } {
  const path = normalizeRepoPath(raw)
  if (path.split('/').some((segment) => SKIPPED_DIRS.has(segment))) throw new Error(`${path} : ce dossier n'est pas modifiable par Jaris.`)
  const base = resolve(root)
  const full = resolve(base, ...path.split('/'))
  const inside = relative(base, full)
  if (!inside || inside.startsWith('..') || isAbsolute(inside) || inside.split(sep).includes('..')) throw new Error(`Chemin hors du dossier : ${path}`)
  return { path, full }
}

/** Texte d'un fichier : `undefined` s'il n'existe pas, `null` s'il est binaire ou trop lourd. */
async function readText(full: string): Promise<string | null | undefined> {
  let size: number
  try {
    const info = await stat(full)
    if (!info.isFile()) return undefined
    size = info.size
  } catch {
    return undefined
  }
  if (size > MAX_TEXT_BYTES) return null
  const bytes = await readFile(full)
  if (bytes.includes(0)) return null
  return bytes.toString('utf8')
}

export interface FolderSession {
  root: string
  /** Contenu de chaque fichier touché AVANT le premier changement (`undefined` = il n'existait pas). */
  originals: Map<string, string | undefined>
  paths: string[]
}

export async function openFolder(root: string): Promise<FolderSession> {
  const info = await stat(root)
  if (!info.isDirectory()) throw new Error(`${root} n'est pas un dossier.`)
  return { root: resolve(root), originals: new Map(), paths: await listFolderFiles(root) }
}

/**
 * Ce que l'agent utilise pour travailler sur le dossier (RepoAgentDeps). Une écriture va sur le disque tout de suite
 * (comme OpenCode et pi) ; la première version de chaque fichier est gardée (annuler).
 */
export function folderDeps(session: FolderSession, name: string): Pick<RepoAgentDeps, 'repoName' | 'branch' | 'listPaths' | 'readFile' | 'readOriginalFile' | 'writeFile' | 'pendingSummary' | 'stagedPaths'> & { flush: () => Promise<void> } {
  const pending: Promise<void>[] = []
  const contents = new Map<string, string | null>()
  return {
    repoName: name,
    branch: 'dossier local',
    listPaths: () => session.paths,
    readFile: async (raw) => {
      const { path, full } = folderTarget(session.root, raw)
      if (contents.has(path)) return contents.get(path) ?? undefined
      await Promise.all(pending)
      return readText(full)
    },
    readOriginalFile: async (raw) => {
      const { path, full } = folderTarget(session.root, raw)
      return session.originals.has(path) ? session.originals.get(path) : readText(full)
    },
    writeFile: (raw, content) => {
      const { path, full } = folderTarget(session.root, raw)
      // L'agent attend une écriture immédiate (writeFile est synchrone pour lui) : le contenu est servi depuis la
      // mémoire tant que le disque n'a pas fini.
      contents.set(path, content)
      const job = (async () => {
        if (!session.originals.has(path)) {
          const before = await readText(full)
          session.originals.set(path, typeof before === 'string' ? before : undefined)
        }
        if (content === null) await rm(full, { force: true })
        else {
          await mkdir(dirname(full), { recursive: true })
          await writeFile(full, content, 'utf8')
        }
      })()
      pending.push(job)
      if (content === null) session.paths = session.paths.filter((entry) => entry !== path)
      else if (!session.paths.includes(path)) session.paths = [...session.paths, path].sort()
    },
    pendingSummary: () => [],
    stagedPaths: () => [...contents.entries()].filter(([, content]) => content !== null).map(([path]) => path),
    flush: async () => {
      await Promise.all(pending)
    }
  }
}

/** Remet chaque fichier touché dans son état d'avant (supprimé s'il n'existait pas). */
export async function undoFolderChanges(session: FolderSession): Promise<void> {
  for (const [path, before] of session.originals) {
    const { full } = folderTarget(session.root, path)
    if (before === undefined) await rm(full, { force: true })
    else {
      await mkdir(dirname(full), { recursive: true })
      await writeFile(full, before, 'utf8')
    }
  }
  session.originals.clear()
  session.paths = await listFolderFiles(session.root)
}

/** Remet UN fichier dans son état d'avant (« Annuler » sur une ligne des changements). */
export async function undoFolderChange(session: FolderSession, raw: string): Promise<void> {
  const { path, full } = folderTarget(session.root, raw)
  if (!session.originals.has(path)) return
  const before = session.originals.get(path)
  if (before === undefined) await rm(full, { force: true })
  else {
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, before, 'utf8')
  }
  session.originals.delete(path)
  session.paths = await listFolderFiles(session.root)
}

/** Le texte actuel d'un fichier du dossier (vue « Code », liste des changements). */
export async function readFolderText(session: FolderSession, raw: string): Promise<string | null | undefined> {
  return readText(folderTarget(session.root, raw).full)
}

/** Les octets d'un fichier du dossier (aperçu : images, polices…), `undefined` s'il n'existe pas. */
export async function readFolderBytes(session: FolderSession, raw: string): Promise<Buffer | undefined> {
  try {
    const { full } = folderTarget(session.root, raw)
    const info = await stat(full)
    return info.isFile() ? await readFile(full) : undefined
  } catch {
    return undefined
  }
}
