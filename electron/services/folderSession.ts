import { homedir } from 'os'
import { join, parse, resolve } from 'path'
import { config } from '../config'
import { getDataRoot } from './dataLocation'
import { readFileWithRetries, writeFileAtomic } from './atomicFile'
import type { RepoAgentResult, RepoChange, RepoFileContent, RepoView } from '../../shared/ipc'
import { GenerationStoppedError, codeWindows, createModelStepRunner, describeImageForCode, isAbortError, resolveCodeModel, withImageDescription } from './codeGenerator'
import { getProfile } from './profileStore'
import { mergeSkills } from '../../shared/codeSkills'
import { runRepoAgent } from './repoAgent'
import { AGENT_NUM_CTX, agentThink, findPreviewEntry, historyBudgetChars, type CommandAnswer, type RunGithubAgentOptions } from './githubSession'
import {
  MAX_FOLDER_FILES,
  folderDeps,
  listFolderFiles,
  openFolder,
  readFolderBytes,
  readFolderText,
  undoFolderChange,
  undoFolderChanges,
  type FolderSession
} from './localFolder'
import { commandShell, runCommand } from './codeWorkspace'
import { localFolderPath, repoDisplayName } from '../../shared/localFolderName'
import { t } from '../../shared/i18n'

/**
 * Étape 563 (Léo : « les mêmes options qu'OpenCode et pi ») : un DOSSIER du PC dans le mode Code, avec les mêmes écrans
 * qu'un dépôt GitHub (conversation, aperçu, vue Code, changements, « Annuler »). Le main aiguille ici tout nom
 * `local:<chemin>` (shared/localFolderName.ts). Différences avec GitHub : les changements sont écrits tout de suite
 * dans les fichiers (rien à « enregistrer »), et les commandes tournent dans le dossier lui-même — toujours après
 * l'accord de Léo.
 */

/**
 * Les dossiers que Léo a CHOISIS dans la fenêtre de Windows (« Ouvrir un dossier ») : les seuls que Jaris ouvre. Le nom
 * `local:<chemin>` vient de l'écran (liste « Récents ») : sans cette liste tenue par le main, n'importe quel chemin
 * envoyé par l'écran deviendrait un dossier où l'agent écrit (règle de CLAUDE.md : un chemin venu de l'écran est
 * revérifié côté main).
 */
const FOLDERS_FILE = 'code-folders.json'
let chosenFolders: Set<string> | null = null

const folderKey = (path: string): string => {
  const full = resolve(path)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

async function loadChosenFolders(): Promise<Set<string>> {
  if (chosenFolders) return chosenFolders
  const text = await readFileWithRetries(join(getDataRoot(), FOLDERS_FILE)).catch(() => null)
  let folders: unknown = []
  try {
    folders = text ? (JSON.parse(text) as { folders?: unknown }).folders : []
  } catch {
    folders = []
  }
  chosenFolders = new Set(Array.isArray(folders) ? folders.filter((entry): entry is string => typeof entry === 'string').map(folderKey) : [])
  return chosenFolders
}

/**
 * Un dossier trop large pour qu'un agent y écrive (un disque entier, tout le dossier personnel) : la raison, sinon
 * `null`. Pur, testé à part.
 */
export function tooWideFolder(path: string, home = homedir()): string | null {
  const full = resolve(path)
  if (parse(full).root === full || folderKey(full) === folderKey(home)) return t('folder.err.tooWide')
  return null
}

/** Après le choix de Léo dans la fenêtre de Windows (main.ts) : le dossier rejoint la liste, gardée sur le disque. */
export async function rememberChosenFolder(path: string): Promise<void> {
  const refusal = tooWideFolder(path)
  if (refusal) throw new Error(refusal)
  const folders = await loadChosenFolders()
  folders.add(folderKey(path))
  await writeFileAtomic(join(getDataRoot(), FOLDERS_FILE), JSON.stringify({ folders: [...folders] }, null, 2))
}

interface Session extends FolderSession {
  busy: boolean
  alwaysAllowCommands?: boolean
}

const sessions = new Map<string, Session>()

function requireFolder(fullName: string): Session {
  const session = sessions.get(fullName)
  if (!session) throw new Error(t('folder.err.notOpen'))
  return session
}

async function changesOf(session: Session): Promise<RepoChange[]> {
  const changes: RepoChange[] = []
  for (const [path, before] of session.originals) {
    const after = await readFolderText(session, path)
    if (after === before || (after === undefined && before === undefined)) continue
    changes.push({
      path,
      kind: before === undefined ? 'added' : after === undefined ? 'deleted' : 'modified',
      before: before ?? null,
      after: typeof after === 'string' ? after : null
    })
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path))
}

async function viewOf(fullName: string, session: Session): Promise<RepoView> {
  return {
    fullName,
    branch: '',
    defaultBranch: '',
    private: true,
    htmlUrl: '',
    fileCount: session.paths.length,
    truncated: session.paths.length >= MAX_FOLDER_FILES,
    changes: await changesOf(session),
    local: true
  }
}

/** Ouvre (ou rouvre) un dossier : sa liste de fichiers est relue (Léo a pu les changer entre-temps). */
export async function openLocalFolder(fullName: string): Promise<RepoView> {
  const existing = sessions.get(fullName)
  if (existing) {
    existing.paths = await listFolderFiles(existing.root)
    return viewOf(fullName, existing)
  }
  const path = localFolderPath(fullName)
  if (!(await loadChosenFolders()).has(folderKey(path)) || tooWideFolder(path)) throw new Error(t('folder.err.notChosen'))
  let folder: FolderSession
  try {
    folder = await openFolder(path)
  } catch {
    throw new Error(t('folder.err.missing', { path: localFolderPath(fullName) }))
  }
  const session: Session = { ...folder, busy: false }
  sessions.set(fullName, session)
  return viewOf(fullName, session)
}

export async function runLocalFolderAgent(fullName: string, request: string, options: RunGithubAgentOptions): Promise<RepoAgentResult> {
  if (!sessions.has(fullName)) await openLocalFolder(fullName)
  const session = requireFolder(fullName)
  if (session.busy) throw new Error(t('github.err.busy'))
  session.busy = true
  try {
    session.paths = await listFolderFiles(session.root)
    const profile = await getProfile()
    const task = options.imageBase64
      ? withImageDescription(request, await describeImageForCode(options.imageBase64, profile?.visionModel ?? config.ollama.visionModel, options.onStatus))
      : request
    const model = await resolveCodeModel(options.onStatus, profile)
    const { modelMax, app, agent: agentContext } = await codeWindows(model, AGENT_NUM_CTX)
    const run = createModelStepRunner({
      model,
      think: await agentThink(model),
      modelMaxContext: modelMax,
      // Le filet « fenêtre pleine → une fois le double » (étape 561) reste possible, sauf si la personne a choisi un maximum.
      maxNumCtx: Math.max(agentContext, app),
      minNumCtx: agentContext,
      steps: { index: 0, count: 0 },
      onStatus: options.onStatus,
      onProgress: options.onProgress,
      signal: options.signal
    })
    const deps = folderDeps(session, repoDisplayName(fullName))
    const outcome = await runRepoAgent(task, {
      ...deps,
      location: 'folder',
      pendingSummary: () => [...session.originals.keys()].map((path) => `- modifié : ${path}`),
      chat: (messages, onDelta) => run(`Travail sur ${repoDisplayName(fullName)}`, messages, 8000, undefined, onDelta),
      onStatus: options.onStatus,
      onActivity: options.onActivity,
      onNarration: options.onNarration,
      onLive: options.onLive,
      signal: options.signal,
      maxHistoryChars: historyBudgetChars(agentContext, agentContext),
      history: options.history,
      // Étape 590 : les fiches de consignes (« skills ») fournies avec Jaris. Étape 592 : plus de fiches de
      // l'utilisateur (bouton « Mes fiches » retiré à la demande de Léo).
      skills: mergeSkills([]),
      webFetch: options.webFetch,
      webSearch: options.webSearch,
      commandShell: commandShell('').label,
      runCommand: options.confirmCommand
        ? async (command) => {
            const answer: CommandAnswer = session.alwaysAllowCommands ? 'once' : await (options.confirmCommand as (command: string) => Promise<CommandAnswer>)(command)
            if (answer === 'deny') return { refused: true }
            if (answer === 'always') session.alwaysAllowCommands = true
            await deps.flush()
            const result = await runCommand(command, session.root, { signal: options.signal })
            // Une commande peut créer des fichiers (build, formatage) : la liste suit.
            session.paths = await listFolderFiles(session.root)
            return result
          }
        : undefined
    })
    await deps.flush()
    return { summary: outcome.summary, view: await viewOf(fullName, session), finished: !outcome.limitReached }
  } catch (err) {
    if (isAbortError(err)) throw new GenerationStoppedError()
    throw err
  } finally {
    session.busy = false
  }
}

/** « Annuler » : un fichier, ou tous les changements faits par Jaris dans ce dossier. */
export async function undoLocalFolderChanges(fullName: string, path?: string): Promise<RepoView> {
  const session = requireFolder(fullName)
  if (session.busy) throw new Error(t('github.err.busyUndo'))
  if (path) await undoFolderChange(session, path)
  else await undoFolderChanges(session)
  return viewOf(fullName, session)
}

export function localFolderPreviewEntry(fullName: string): string | null {
  return findPreviewEntry(requireFolder(fullName).paths)
}

export async function readLocalFolderPreviewFile(fullName: string, path: string): Promise<Buffer | undefined> {
  const session = sessions.get(fullName)
  return session ? readFolderBytes(session, path) : undefined
}

export function listLocalFolderFiles(fullName: string): string[] {
  return requireFolder(fullName).paths
}

export async function readLocalFolderFile(fullName: string, path: string): Promise<RepoFileContent> {
  const text = await readFolderText(requireFolder(fullName), path)
  return text === undefined ? { text: null, missing: true } : { text }
}
