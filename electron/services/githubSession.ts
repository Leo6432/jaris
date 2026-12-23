import { config } from '../config'
import { chosenThink } from '../../shared/effort'
import type { CodeActivity, CodeGenProgress, CodeLiveWrite, CodeNarration, GithubDeviceCode, GithubLostConnection, GithubRepoSummary, GithubStatus, RepoAgentResult, RepoChange, RepoCommitResult, RepoFileContent, RepoView } from '../../shared/ipc'
import { GenerationStoppedError, codeWindows, createModelStepRunner, describeImageForCode, isAbortError, resolveCodeModel, withImageDescription } from './codeGenerator'
import {
  GithubClient,
  GithubError,
  clearConnectionRecord,
  clearGithubToken,
  pollDeviceTokenSet,
  readConnectionRecord,
  readGithubToken,
  refreshGithubToken,
  requestDeviceCode,
  saveGithubToken,
  writeConnectionRecord,
  type DeviceLogin,
  type GithubTokenSet,
  type RepoSnapshot
} from './github'
import { getModelThinking, type ThinkLevel } from './ollama'
import { getProfile } from './profileStore'
import { mergeSkills } from '../../shared/codeSkills'
import { runRepoAgent } from './repoAgent'
import {
  MAX_ARCHIVE_BYTES,
  commandShell,
  extractRepoArchive,
  readWorkspaceMarker,
  runCommand,
  syncWorkspaceFiles,
  workspaceDir,
  writeWorkspaceMarker
} from './codeWorkspace'
import { rm } from 'fs/promises'
import { brokenScriptAfterChange, isSyntaxCheckedFile } from './scriptSyntax'
import type { ThinkValue } from '../../shared/effort'
import { t } from '../../shared/i18n'

/**
 * État GitHub du mode Code (étape 277), côté main : compte connecté, dépôts ouverts et changements préparés par
 * Jaris en attente de vérification. Rien de tout ça n'est écrit sur le disque, à part le jeton chiffré et la trace
 * de connexion sans le jeton (github.ts) : fermer Jaris abandonne les changements non enregistrés, comme fermer un
 * éditeur sans sauvegarder.
 */

interface RepoSession {
  snapshot: RepoSnapshot
  /** Chemin → nouveau contenu (`null` = supprimé). Seul ce qui diffère vraiment de GitHub y reste. */
  staged: Map<string, string | null>
  /** Contenus lus sur GitHub (`null` = binaire/trop lourd), pour ne pas relire deux fois. */
  originals: Map<string, string | null>
  /**
   * Fichiers bruts lus pour l'aperçu (étape 287) : une page recharge souvent ses images, inutile de les redemander.
   * Étape 304 : rangés par EMPREINTE GitHub (sha du contenu), plus par chemin — après un enregistrement, l'ancien
   * index.html ressortait de ce cache sous le même chemin, et l'aperçu montrait l'ancien site alors que GitHub (et
   * Vercel) avaient le nouveau. Une empreinte change avec le contenu : une version périmée ne peut plus ressortir.
   */
  previewFiles: Map<string, Buffer | null>
  busy: boolean
  /** Étape 562 : « Toujours pour ce dépôt » — les commandes de l'agent partent sans redemander (jusqu'à la fermeture de Jaris). */
  alwaysAllowCommands?: boolean
  /** Étape 562 : chemins écrits dans la copie de travail (codeWorkspace.ts), pour les y remettre à jour. */
  workspaceSynced?: Set<string>
}

let client: GithubClient | null = null
let login: string | null = null
let pendingLogin: { device: DeviceLogin; controller: AbortController } | null = null
const sessions = new Map<string, RepoSession>()

function clientId(): string {
  return config.github.clientId
}

/** Un jeton trouvé mais illisible au dernier essai (pour dire pourquoi Jaris n'est plus connecté). */
let tokenUnreadable = false

/** Le jeton en cours, avec de quoi le renouveler s'il expire (étape 311). */
let tokenSet: GithubTokenSet | null = null
/** Renouvelé un peu AVANT l'échéance : une demande partie juste avant ne doit pas tomber pile sur l'expiration. */
const RENEW_MARGIN_MS = 5 * 60_000
/** Un seul renouvellement à la fois : chaque jeton de renouvellement ne sert qu'une fois chez GitHub. */
let renewing: Promise<GithubClient | null> | null = null

/**
 * « Déplacer » en cours (Options, main.ts) : rien de ce qui touche à la connexion GitHub n'est écrit sur le disque —
 * ni jeton renouvelé, ni connexion, ni déconnexion. Le jeton vit dans le dossier des données, copié vers le nouveau
 * dossier puis effacé : un jeton renouvelé pendant la copie partirait dans l'ancien dossier, et comme chez GitHub un
 * jeton de renouvellement ne sert qu'une fois (étape 311), le nouveau dossier garderait un jeton expiré avec un jeton
 * de renouvellement déjà consommé — déconnecté au redémarrage. Lire un dépôt reste possible avec le jeton actuel.
 */
let dataMoving = false

export function setGithubDataMoving(moving: boolean): void {
  dataMoving = moving
}

const dataMovingError = (): GithubError => new GithubError(0, t('github.err.dataMoving'))

/**
 * Relecture croisée : un jeton renouvelé que Windows a refusé d'écrire (antivirus qui tient le fichier…). Chez GitHub,
 * le jeton de renouvellement qui vient de servir est déjà mort : perdre le nouveau, c'était être déconnecté pour de bon.
 * Il sert donc tout de suite (en mémoire), et son écriture est retentée à chaque demande à GitHub et toutes les
 * 30 secondes, jusqu'à ce qu'elle passe.
 */
let unsavedTokenSet: GithubTokenSet | null = null
let tokenSaveRetry: ReturnType<typeof setTimeout> | null = null
const TOKEN_SAVE_RETRY_MS = 30_000

async function saveRenewedToken(): Promise<void> {
  const pending = unsavedTokenSet
  // Pendant un déplacement des données, rien n'est écrit dans l'ancien dossier (voir dataMoving) : réessayé après.
  if (!pending || dataMoving) return
  try {
    await saveGithubToken(pending)
    if (unsavedTokenSet === pending) unsavedTokenSet = null
  } catch (err) {
    console.error('[github] Jeton renouvelé pas encore enregistré, réessayé bientôt :', err)
    if (!tokenSaveRetry) {
      tokenSaveRetry = setTimeout(() => {
        tokenSaveRetry = null
        void saveRenewedToken()
      }, TOKEN_SAVE_RETRY_MS)
      tokenSaveRetry.unref?.()
    }
  }
}

/** Plus rien à écrire (déconnexion, nouvelle connexion) : un essai en attente ne doit jamais ressusciter l'ancien jeton. */
function dropUnsavedToken(): void {
  unsavedTokenSet = null
  if (tokenSaveRetry) clearTimeout(tokenSaveRetry)
  tokenSaveRetry = null
}

/**
 * Relecture adverse : change à chaque déconnexion et à chaque nouvelle connexion. Un renouvellement (ou une lecture du
 * jeton, une vérification) parti AVANT ne doit plus rien remettre ni effacer : « Se déconnecter » pendant un
 * renouvellement en cours le laissait réécrire le jeton, et Léo se retrouvait reconnecté malgré lui.
 */
let sessionGeneration = 0

/** Une autre session commence (déconnexion, nouvelle connexion) : ce qui appartenait à l'ancienne est abandonné. */
function startNewSession(): void {
  sessionGeneration += 1
  renewing = null
  dropUnsavedToken()
}

async function getClient(): Promise<GithubClient | null> {
  // Sans attendre : la demande part avec le jeton en mémoire, l'écriture se fait à côté.
  if (unsavedTokenSet) void saveRenewedToken()
  if (!client) {
    const generation = sessionGeneration
    const stored = await readGithubToken()
    // Déconnecté ou reconnecté pendant la lecture : ce qui a été lu appartient à l'ancienne session.
    if (generation !== sessionGeneration) return client
    tokenUnreadable = stored.unreadable
    if (!stored.token) return null
    tokenSet = { token: stored.token, refreshToken: stored.refreshToken ?? null, expiresAt: stored.expiresAt ?? null }
    client = new GithubClient(stored.token)
  }
  // Jeton qui expire bientôt : renouvelé avant de s'en servir. Un réseau coupé n'y change rien (on tente avec l'actuel).
  // Pendant un déplacement des données, jamais : on tente avec l'actuel, renouvelé après le redémarrage.
  if (!dataMoving && tokenSet?.refreshToken && tokenSet.expiresAt !== null && Date.now() >= tokenSet.expiresAt - RENEW_MARGIN_MS) {
    try {
      return (await renewToken()) ?? client
    } catch {
      return client
    }
  }
  return client
}

/**
 * Renouvelle le jeton avec le jeton de renouvellement (étape 311). `null` : rien pour renouveler, ou GitHub refuse
 * le renouvellement — le jeton est alors vraiment perdu. Une panne réseau remonte telle quelle (rien n'est perdu).
 */
function renewToken(): Promise<GithubClient | null> {
  if (renewing) return renewing
  const refreshToken = tokenSet?.refreshToken
  if (!refreshToken) return Promise.resolve(null)
  const generation = sessionGeneration
  let run: Promise<GithubClient | null> | null = null
  run = (async () => {
    try {
      const next = await refreshGithubToken(clientId(), refreshToken)
      // Déconnecté (ou reconnecté à un autre compte) pendant ce temps : ce jeton n'appartient plus à la session en cours.
      if (generation !== sessionGeneration) return null
      // D'abord en mémoire : l'ancien jeton de renouvellement vient d'être consommé chez GitHub, le nouveau est le seul
      // qui reste. Une écriture refusée ne fait ni échouer la demande ni perdre le jeton (saveRenewedToken réessaie).
      tokenSet = next
      client = new GithubClient(next.token)
      unsavedTokenSet = next
      await saveRenewedToken()
      return client
    } catch (err) {
      if (generation !== sessionGeneration) return null
      if (!isAuthError(err)) throw err
      // Refusé : ce jeton de renouvellement ne servira plus, inutile de le redemander à GitHub.
      if (tokenSet) tokenSet = { ...tokenSet, refreshToken: null }
      return null
    } finally {
      if (renewing === run) renewing = null
    }
  })()
  renewing = run
  return run
}

/**
 * Oublie la connexion. `rejected` : GitHub a refusé le jeton — la trace le note (étape 297) pour l'afficher ;
 * sinon c'est Léo qui s'est déconnecté, et il n'y a rien à expliquer.
 */
async function forget(rejected = false): Promise<void> {
  client = null
  tokenSet = null
  login = null
  startNewSession()
  await clearGithubToken()
  if (!rejected) {
    sessions.clear()
    await clearConnectionRecord()
    return
  }
  // Étape 308 (Léo : « ça veut dire que ça va pas sauvegarder dans GitHub ») : un refus en plein travail effaçait
  // aussi les changements préparés. Ils restent : une fois reconnecté au même compte, ils partent sur GitHub.
  const record = await readConnectionRecord()
  if (record) await writeConnectionRecord({ ...record, rejectedAt: Date.now() })
}

/** Étape 297 : pas (ou plus) de jeton alors qu'une connexion avait été faite — dit pourquoi. */
async function lostConnection(): Promise<GithubLostConnection | null> {
  const record = await readConnectionRecord()
  if (!record) return null
  const reason = record.rejectedAt !== null ? 'rejected' : record.memoryOnly ? 'memoryOnly' : tokenUnreadable ? 'unreadable' : 'missing'
  return { reason, login: record.login, connectedAt: record.connectedAt }
}

/** Toute demande à GitHub passe par ici : un jeton refusé (retiré sur github.com) déconnecte proprement. */
const isAuthError = (err: unknown): boolean => err instanceof GithubError && err.reason === 'auth'

async function withClient<T>(action: (github: GithubClient) => Promise<T>): Promise<T> {
  const generation = sessionGeneration
  const github = await getClient()
  if (!github) throw new GithubError(401, t('github.err.notConnected'), 'auth')
  try {
    return await action(github)
  } catch (err) {
    if (!isAuthError(err)) throw err
    // Étape 311 : jeton déjà remplacé par une autre demande partie en même temps — on refait avec le nouveau, sans
    // relancer de renouvellement (le jeton de renouvellement ne sert qu'une fois).
    if (client && client !== github) return await action(client)
    // Pendant un déplacement des données : ni renouvellement ni effacement (voir dataMoving), on le dit simplement.
    if (dataMoving) throw dataMovingError()
    // Jeton expiré (application à jetons de 8 h) : renouvelé, puis la demande est refaite.
    const renewed = await renewToken()
    if (renewed) return await action(renewed)
    // Déconnecté ou reconnecté pendant la demande : rien à vérifier ni à effacer, la demande s'arrête là.
    if (generation !== sessionGeneration) throw err
    // Étape 308 : un seul refus effaçait le jeton pour de bon — Léo devait se reconnecter « tous les jours ». Avant
    // d'effacer quoi que ce soit, GitHub dit lui-même si ce jeton vaut encore (/user) : s'il passe, la demande est
    // refaite une fois au lieu de déconnecter ; s'il est refusé là aussi, le jeton est vraiment mort.
    try {
      await github.viewer()
    } catch (check) {
      // Jamais la session d'après : seulement celle dont le jeton vient d'être refusé.
      if (isAuthError(check) && generation === sessionGeneration) await forget(true)
      throw err
    }
    return await action(github)
  }
}

export async function getGithubStatus(): Promise<GithubStatus> {
  if (!clientId()) return { available: false, connected: false, login: null }
  const github = await getClient()
  if (!github) return { available: true, connected: false, login: null, lost: await lostConnection() }
  if (!login) {
    const generation = sessionGeneration
    try {
      // Même chemin que toute autre demande : un jeton expiré est renouvelé ici aussi, jamais effacé d'emblée.
      const viewer = await withClient((client) => client.viewer())
      // Déconnecté ou reconnecté entre-temps : ce nom et sa trace appartiennent à l'ancienne session.
      if (generation !== sessionGeneration) return { available: true, connected: client !== null, login: null }
      login = viewer
      const record = await readConnectionRecord()
      if (record && record.login !== login && !dataMoving) await writeConnectionRecord({ ...record, login })
    } catch (err) {
      if (isAuthError(err)) {
        // Jeton toujours là : GitHub n'a pas pu confirmer (réseau) — encore connecté, le nom viendra plus tard.
        if (client) return { available: true, connected: true, login: null }
        return { available: true, connected: false, login: null, lost: await lostConnection() }
      }
      // Réseau coupé : toujours connecté, le nom s'affichera au prochain essai.
      return { available: true, connected: true, login: null }
    }
  }
  return { available: true, connected: true, login }
}

export async function startGithubLogin(): Promise<GithubDeviceCode> {
  if (!clientId()) throw new GithubError(0, t('github.err.notConfigured'))
  if (dataMoving) throw dataMovingError()
  pendingLogin?.controller.abort()
  const device = await requestDeviceCode(clientId())
  pendingLogin = { device, controller: new AbortController() }
  return { userCode: device.userCode, verificationUri: device.verificationUri }
}

/**
 * Attend que le code soit validé sur github.com, puis enregistre le jeton (chiffré). « Annuler » (ou une nouvelle
 * connexion qui remplace celle-ci) n'est pas une erreur : la réponse est `{ cancelled: true }`, que l'écran reconnaît
 * sans comparer un texte traduit (il comparait jusqu'ici le message à t('github.loginCancelled')).
 */
export async function finishGithubLogin(): Promise<GithubStatus | { cancelled: true }> {
  const pending = pendingLogin
  if (!pending) throw new GithubError(0, t('github.err.noPending'))
  try {
    const next = await pollDeviceTokenSet(clientId(), pending.device, { signal: pending.controller.signal })
    // Code validé pendant qu'un déplacement commençait : le jeton partirait dans l'ancien dossier, effacé à la fin.
    if (dataMoving) throw dataMovingError()
    const previous = await readConnectionRecord()
    startNewSession()
    const encrypted = await saveGithubToken(next)
    await writeConnectionRecord({ connectedAt: Date.now(), login: null, memoryOnly: !encrypted, rejectedAt: null })
    tokenSet = next
    client = new GithubClient(next.token)
    login = null
    const status = await getGithubStatus()
    // Changements préparés gardés après un refus (étape 308) : seulement pour le MÊME compte, jamais pour un autre.
    if (!previous || previous.login === null || previous.login !== status.login) sessions.clear()
    return status
  } catch (err) {
    if (isAbortError(err)) return { cancelled: true }
    throw err
  } finally {
    if (pendingLogin === pending) pendingLogin = null
  }
}

export function cancelGithubLogin(): void {
  pendingLogin?.controller.abort()
}

export async function logoutGithub(): Promise<void> {
  // Effacé de l'ancien dossier seulement, le jeton déjà copié reviendrait connecté au redémarrage : refusé, clairement.
  if (dataMoving) throw dataMovingError()
  cancelGithubLogin()
  await forget()
}

export function listGithubRepos(): Promise<GithubRepoSummary[]> {
  return withClient((github) => github.listRepos())
}

export function listGithubBranches(fullName: string): Promise<string[]> {
  return withClient((github) => github.listBranches(fullName))
}

function findSession(fullName: string): RepoSession | undefined {
  const wanted = fullName.toLowerCase()
  for (const [name, session] of sessions) if (name.toLowerCase() === wanted) return session
  return undefined
}

function requireSession(fullName: string): RepoSession {
  const session = findSession(fullName)
  if (!session) throw new GithubError(0, t('github.err.notOpen', { name: fullName }))
  return session
}

function listPaths(session: RepoSession): string[] {
  const paths = new Set(session.snapshot.files.map((file) => file.path))
  for (const [path, content] of session.staged) {
    if (content === null) paths.delete(path)
    else paths.add(path)
  }
  return [...paths].sort()
}

async function originalText(session: RepoSession, path: string): Promise<string | null | undefined> {
  if (session.originals.has(path)) return session.originals.get(path)
  const file = session.snapshot.files.find((entry) => entry.path === path)
  if (!file) return undefined
  const text = await withClient((github) => github.readText(session.snapshot, file))
  session.originals.set(path, text)
  return text
}

async function currentText(session: RepoSession, path: string): Promise<string | null | undefined> {
  if (session.staged.has(path)) {
    const staged = session.staged.get(path)
    return staged === null ? undefined : staged
  }
  return originalText(session, path)
}

/** Un changement qui revient à l'état de GitHub n'en est plus un : il disparaît de la liste. */
function stage(session: RepoSession, path: string, content: string | null): void {
  const inGithub = session.snapshot.files.some((file) => file.path === path)
  if (!inGithub && content === null) session.staged.delete(path)
  else if (inGithub && session.originals.has(path) && session.originals.get(path) === content) session.staged.delete(path)
  else session.staged.set(path, content)
}

/**
 * GitHub refuse une branche sans aucun fichier (étape 306, essai réel sur une branche jetable : supprimer le DERNIER
 * fichier → `POST git/trees` « 404 Not Found », et l'arbre vide de git n'existe pas côté GitHub — 404 lui aussi).
 * Léo voyait donc « Introuvable sur GitHub » après « tout supprimer », sans que rien ne change. Un README.md minimal
 * reste à la place, préparé comme n'importe quel fichier : visible dans les changements, jamais caché à l'envoi.
 */
function keepBranchNonEmpty(session: RepoSession): boolean {
  if (listPaths(session).length > 0) return false
  stage(session, 'README.md', `# ${session.snapshot.repo}\n`)
  return true
}

function changesOf(session: RepoSession): RepoChange[] {
  return [...session.staged.entries()]
    .map(([path, after]): RepoChange => {
      const inGithub = session.snapshot.files.some((file) => file.path === path)
      const before = inGithub ? session.originals.get(path) ?? null : null
      return { path, kind: !inGithub ? 'added' : after === null ? 'deleted' : 'modified', before, after }
    })
    .sort((a, b) => a.path.localeCompare(b.path))
}

function viewOf(session: RepoSession): RepoView {
  const { snapshot } = session
  return {
    fullName: snapshot.fullName,
    branch: snapshot.branch,
    defaultBranch: snapshot.defaultBranch,
    private: snapshot.private,
    htmlUrl: snapshot.htmlUrl,
    fileCount: listPaths(session).length,
    truncated: snapshot.truncated,
    changes: changesOf(session)
  }
}

/**
 * Ouvre (ou rouvre) un dépôt. Des changements en attente ne sont jamais jetés en silence : rouvrir le même dépôt
 * les retrouve, et changer de branche est refusé tant qu'ils ne sont ni enregistrés ni annulés.
 */
export async function openGithubRepo(fullName: string, branch?: string): Promise<RepoView> {
  const existing = findSession(fullName)
  if (existing && existing.staged.size > 0) {
    if (!branch || branch === existing.snapshot.branch) return viewOf(existing)
    throw new GithubError(0, t('github.err.pendingBranch'))
  }
  const snapshot = await withClient((github) => github.openRepo(fullName, branch))
  if (existing) sessions.delete(existing.snapshot.fullName)
  const session: RepoSession = { snapshot, staged: new Map(), originals: new Map(), previewFiles: new Map(), busy: false }
  sessions.set(snapshot.fullName, session)
  return viewOf(session)
}

/** Réflexion choisie pour le modèle Code s'il y en a une, sinon « medium » : l'agent enchaîne des dizaines d'appels. */
export async function agentThink(model: string): Promise<ThinkLevel | ThinkValue> {
  const choice = (await getProfile())?.thinkChoices?.code
  if (!choice) return 'medium'
  return chosenThink(choice, model, await getModelThinking(model)) ?? 'medium'
}

/** Mémoire de travail laissée à l'historique : la fenêtre du modèle, moins la place de sa réponse et de sa réflexion. */
export function historyBudgetChars(modelMax: number | null, max = 65536): number {
  const most = Math.max(65536, max)
  const tokens = Math.min(most, modelMax && modelMax > 0 ? modelMax : most)
  // Étape 609 : au-delà de 64k (contexte choisi par la personne), le budget suit la fenêtre au lieu de s'arrêter à 90 000.
  return Math.max(20_000, Math.min(most > 65536 ? Infinity : 90_000, Math.floor((tokens - 16384) * 2.5)))
}

export interface RunGithubAgentOptions {
  onStatus: (message: string) => void
  onActivity?: (activity: CodeActivity) => void
  onNarration?: (narration: CodeNarration) => void
  onLive?: (live: CodeLiveWrite | null) => void
  onProgress?: (progress: CodeGenProgress) => void
  signal?: AbortSignal
  /** Étape 298 (Léo : « en plein chat, on n'a pas le bouton image ») : une capture jointe, comme pour une nouvelle application. */
  imageBase64?: string
  /** Étape 561 : les échanges précédents de la conversation (voir RepoAgentDeps.history). */
  history?: { request: string; reply: string }[]
  /** Étape 561 : lire une page web et chercher sur le web (voir RepoAgentDeps). */
  webFetch?: (url: string) => Promise<string>
  webSearch?: (query: string) => Promise<string>
  /**
   * Étape 562 : demande à Léo s'il autorise une commande de l'agent (« une fois », « toujours pour ce dépôt », ou non).
   * Absent : l'agent ne peut lancer aucune commande.
   */
  confirmCommand?: (command: string) => Promise<CommandAnswer>
}

export type CommandAnswer = 'once' | 'always' | 'deny'

/**
 * Étape 562 : la copie de travail du dépôt, à jour — l'archive de la version ouverte (téléchargée une fois par
 * version), plus les changements préparés ; un fichier préparé puis annulé y retrouve sa version de GitHub. Ce que les
 * commandes ont produit (node_modules, dist…) reste.
 */
async function prepareWorkspace(session: RepoSession, onStatus: (message: string) => void, signal?: AbortSignal): Promise<string> {
  const { snapshot } = session
  const dir = workspaceDir(snapshot.fullName)
  const marker = await readWorkspaceMarker(dir)
  if (!marker || marker.commit !== snapshot.commitSha || marker.branch !== snapshot.branch) {
    onStatus(t('repo.workspace'))
    if (snapshot.commitSha) {
      const archive = await withClient((github) => github.downloadArchive(snapshot, MAX_ARCHIVE_BYTES, signal))
      await extractRepoArchive(archive, dir)
    } else {
      // Dépôt tout neuf, sans commit (étape 279) : une copie vide, que les changements préparés remplissent.
      await rm(dir, { recursive: true, force: true })
    }
    await writeWorkspaceMarker(dir, snapshot.commitSha, snapshot.branch)
    session.workspaceSynced = new Set()
  }
  const wanted = new Map<string, string | undefined>()
  for (const path of new Set([...(session.workspaceSynced ?? []), ...session.staged.keys()])) {
    const content = await currentText(session, path)
    // Binaire ou trop lourd : la version de l'archive reste telle quelle.
    if (content !== null) wanted.set(path, content)
  }
  await syncWorkspaceFiles(dir, wanted)
  session.workspaceSynced = new Set(session.staged.keys())
  return dir
}

/**
 * Après un enregistrement sur GitHub, la copie contient déjà exactement la nouvelle version (archive + changements
 * préparés) : elle la suit, sans retéléchargement — et sans perdre ce que les commandes ont installé (node_modules).
 */
async function followWorkspace(previousCommit: string | null, snapshot: RepoSnapshot): Promise<void> {
  const dir = workspaceDir(snapshot.fullName)
  const marker = await readWorkspaceMarker(dir)
  if (marker && marker.commit === previousCommit && marker.branch === snapshot.branch) await writeWorkspaceMarker(dir, snapshot.commitSha, snapshot.branch)
}

/**
 * Étape 561 : la fenêtre de contexte de l'agent, FIXE pendant tout le travail. Avant, elle grandissait avec l'historique
 * (16 k → 64 k, par paliers de 4 096) : chaque palier rechargeait le modèle dans Ollama (règle de CLAUDE.md « toutes les
 * demandes au même modèle doivent avoir la même fenêtre de contexte »), des dizaines de secondes pour un gros modèle
 * débordant sur la RAM. 32 768 : l'historique tient dans son budget (historyBudgetChars), la réponse et la réflexion
 * dans le reste. Le filet « fenêtre pleine → une fois le double » de createModelStepRunner reste là.
 */
export const AGENT_NUM_CTX = 32768

/**
 * Un fichier préparé (pas encore enregistré) dont le JavaScript ne compile pas, et que la version de GitHub ne
 * justifie pas (voir brokenScriptAfterChange). Une version de GitHub illisible (réseau) ne reproche rien.
 */
async function brokenStagedScript(session: RepoSession): Promise<{ path: string; line: number | null; message: string } | null> {
  for (const [path, content] of session.staged) {
    if (typeof content !== 'string' || !isSyntaxCheckedFile(path)) continue
    let original: string | null | undefined
    try {
      original = await originalText(session, path)
    } catch (err) {
      if (isAbortError(err)) throw err
      continue
    }
    const problem = brokenScriptAfterChange(path, content, original)
    if (problem) return { path, line: problem.fileLine, message: problem.message }
  }
  return null
}

export async function runGithubAgent(fullName: string, request: string, options: RunGithubAgentOptions): Promise<RepoAgentResult> {
  // Dépôt oublié entre-temps (relecture impossible après un enregistrement) : rouvert depuis GitHub.
  if (!findSession(fullName)) await openGithubRepo(fullName)
  const session = requireSession(fullName)
  if (session.busy) throw new GithubError(0, t('github.err.busy'))
  session.busy = true
  try {
    const profile = await getProfile()
    // L'image est lue AVANT de charger le modèle de code : jamais deux modèles en mémoire à la fois (étape 91).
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
      // Nombre d'étapes inconnu d'avance : « Étape 3 », sans « sur N » (voir formatCodeGenProgress).
      steps: { index: 0, count: 0 },
      onStatus: options.onStatus,
      onProgress: options.onProgress,
      signal: options.signal
    })
    const outcome = await runRepoAgent(task, {
      repoName: session.snapshot.fullName,
      branch: session.snapshot.branch,
      listPaths: () => listPaths(session),
      readFile: (path) => currentText(session, path),
      // La version de GitHub : une erreur de syntaxe qui y était déjà (ou une syntaxe compilée par un outil, JSX…)
      // n'est jamais reprochée à l'agent.
      readOriginalFile: (path) => originalText(session, path),
      writeFile: (path, content) => stage(session, path, content),
      pendingSummary: () =>
        changesOf(session).map((change) => `- ${change.kind === 'added' ? 'créé' : change.kind === 'deleted' ? 'supprimé' : 'modifié'} : ${change.path}`),
      // Préparé par une demande précédente : revérifié lui aussi avant « terminé » (voir brokenStagedScript).
      stagedPaths: () => [...session.staged.entries()].filter(([, content]) => content !== null).map(([path]) => path),
      chat: (messages, onDelta) => run(`Travail sur ${session.snapshot.fullName}`, messages, 8000, undefined, onDelta),
      onStatus: options.onStatus,
      onActivity: options.onActivity,
      onNarration: options.onNarration,
      onLive: options.onLive,
      signal: options.signal,
      // Le budget de l'historique suit la fenêtre FIXE (étape 561), pas la limite du modèle.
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
            // Étape 562 : rien ne tourne sur le PC de Léo sans son accord — chaque fois, ou « toujours pour ce dépôt ».
            const answer: CommandAnswer = session.alwaysAllowCommands ? 'once' : await (options.confirmCommand as (command: string) => Promise<CommandAnswer>)(command)
            if (answer === 'deny') return { refused: true }
            if (answer === 'always') session.alwaysAllowCommands = true
            const dir = await prepareWorkspace(session, options.onStatus, options.signal)
            return runCommand(command, dir, { signal: options.signal })
          }
        : undefined
    })
    let limitReached = outcome.limitReached
    let finalSummary = outcome.summary
    // Dernier filet avant « terminé », qui part TOUT SEUL sur GitHub avec tout ce qui est préparé (étape 303) : aucun
    // fichier préparé — de cette demande ou d'une précédente — ne doit contenir un JavaScript qui ne compile pas.
    if (!limitReached) {
      const broken = await brokenStagedScript(session)
      if (broken) {
        limitReached = true
        finalSummary = t('repo.brokenScript', { path: broken.path, line: broken.line ?? '?', message: broken.message })
      }
    }
    const summary = keepBranchNonEmpty(session) ? `${finalSummary}\n\n${t('github.keptReadme')}` : finalSummary
    return { summary, view: viewOf(session), finished: !limitReached }
  } catch (err) {
    if (isAbortError(err)) throw new GenerationStoppedError()
    throw err
  } finally {
    session.busy = false
  }
}

/**
 * La page d'accueil du site d'un dépôt (étape 287) : index.html à la racine ; sinon celui d'un dossier de publication
 * habituel (docs/, public/, site/, dist/, build/, src/) ; sinon la page HTML la moins profonde. `null` : aucune page.
 */
export function findPreviewEntry(paths: string[]): string | null {
  const pages = paths.filter((path) => /\.html?$/i.test(path))
  if (pages.length === 0) return null
  const depth = (path: string): number => path.split('/').length
  const byDepth = (a: string, b: string): number => depth(a) - depth(b) || a.localeCompare(b)
  if (pages.some((path) => path.toLowerCase() === 'index.html')) return pages.find((path) => path.toLowerCase() === 'index.html') ?? null
  for (const dir of ['docs', 'public', 'site', 'dist', 'build', 'src']) {
    const found = pages.find((path) => path.toLowerCase() === `${dir}/index.html`)
    if (found) return found
  }
  const indexes = pages.filter((path) => /(^|\/)index\.html?$/i.test(path)).sort(byDepth)
  return indexes[0] ?? [...pages].sort(byDepth)[0]
}

/** La page d'accueil à afficher pour ce dépôt, changements préparés compris (`null` : aucune page web). */
export function githubPreviewEntry(fullName: string): string | null {
  return findPreviewEntry(listPaths(requireSession(fullName)))
}

/**
 * Un fichier du dépôt pour l'aperçu (étape 287) : la version PRÉPARÉE par Jaris si elle existe — c'est elle que Léo
 * veut essayer avant d'enregistrer —, sinon celle de GitHub. `undefined` : pas de tel fichier (ou supprimé).
 */
export async function readGithubPreviewFile(fullName: string, path: string): Promise<Buffer | string | undefined> {
  const session = findSession(fullName)
  if (!session) return undefined
  if (session.staged.has(path)) return session.staged.get(path) ?? undefined
  const file = session.snapshot.files.find((entry) => entry.path === path)
  if (!file) return undefined
  if (!session.previewFiles.has(file.sha)) {
    session.previewFiles.set(file.sha, await withClient((github) => github.readBytes(session.snapshot, file)))
  }
  return session.previewFiles.get(file.sha) ?? undefined
}

/** Étape 327 : les fichiers du dépôt pour la vue « Code », changements préparés compris (un fichier supprimé n'y est plus). */
export function listGithubFiles(fullName: string): string[] {
  return listPaths(requireSession(fullName))
}

/** Étape 327 : le texte d'un fichier pour la vue « Code » — la version préparée par Jaris si elle existe. */
export async function readGithubFile(fullName: string, path: string): Promise<RepoFileContent> {
  const text = await currentText(requireSession(fullName), path)
  return text === undefined ? { text: null, missing: true } : { text }
}

export function discardGithubChanges(fullName: string, path?: string): RepoView {
  const session = requireSession(fullName)
  if (session.busy) throw new GithubError(0, t('github.err.busyUndo'))
  if (path) session.staged.delete(path)
  else session.staged.clear()
  return viewOf(session)
}

/**
 * Enregistre sur GitHub, en un seul commit, exactement les changements affichés à Léo — jamais pendant que
 * l'agent travaille (la liste pourrait changer entre ce qu'il a vu et ce qui part).
 */
export async function commitGithubChanges(fullName: string, message: string): Promise<RepoCommitResult> {
  const session = requireSession(fullName)
  if (session.busy) throw new GithubError(0, t('github.err.busySave'))
  // Filet : des suppressions préparées autrement que par l'agent ne doivent pas non plus vider la branche.
  keepBranchNonEmpty(session)
  const changes = [...session.staged.entries()].map(([path, content]) => ({ path, content }))
  if (changes.length === 0) throw new GithubError(0, t('github.err.noChanges'))
  const text = message.trim() || t('github.defaultCommit')
  session.busy = true
  let result: { sha: string; url: string }
  try {
    result = await withClient((github) => github.commit(session.snapshot, changes, text))
  } finally {
    session.busy = false
  }
  // Le commit est fait : on repart de la nouvelle version de la branche pour la demande suivante.
  const previousCommit = session.snapshot.commitSha
  session.staged.clear()
  session.originals.clear()
  // Plus rien à y reprendre : la nouvelle version n'a plus les mêmes empreintes (et la mémoire ne grossit pas).
  session.previewFiles.clear()
  try {
    session.snapshot = await withClient((github) => github.openRepo(session.snapshot.fullName, session.snapshot.branch))
    // Étape 562 : la copie de travail suit (ses fichiers sont déjà ceux de la nouvelle version).
    if (session.workspaceSynced) {
      await followWorkspace(previousCommit, session.snapshot).catch(() => {})
      session.workspaceSynced = new Set()
    }
  } catch {
    // Relecture impossible (réseau) : le dépôt sera rouvert depuis GitHub à la prochaine demande, jamais réutilisé
    // avec l'ancienne base, qui ferait refuser le commit suivant.
    sessions.delete(session.snapshot.fullName)
  }
  return { sha: result.sha, url: result.url, view: viewOf(session) }
}

