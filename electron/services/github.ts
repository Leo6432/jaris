import { safeStorage } from 'electron'
import { readFile } from 'fs/promises'
import { join } from 'path'
import type { GithubRepoSummary } from '../../shared/ipc'
import { t } from '../../shared/i18n'
import { removeFileQueued, writeFileAtomic } from './atomicFile'
import { getDataRoot } from './dataLocation'

/**
 * GitHub pour le mode Code (étape 277). Léo : « pouvoir connecter Jaris à GitHub pour Code », pour « travailler
 * sur mes dépôts », avec la connexion « la plus facile pour les utilisateurs ».
 *
 * Connexion : le « device flow » documenté par GitHub (docs.github.com, Authorizing OAuth apps → Device flow).
 * Jaris affiche un code à 8 caractères, Léo le colle sur github.com/login/device et clique « Autoriser » : aucun
 * mot de passe ni jeton à créer ou à recopier, et aucun secret embarqué dans Jaris (« The client_secret is not
 * needed for the device flow »).
 *
 * Lecture et écriture : uniquement l'API REST, jamais `git` (rien à installer chez l'utilisateur). Un
 * enregistrement = un seul commit, construit par la Git Data API (arbre → commit → déplacement de la branche),
 * toujours SANS forcer : si la branche a bougé entre-temps, GitHub refuse et rien n'est écrasé.
 *
 * Le jeton ne quitte jamais ce process : il n'apparaît dans aucun message d'erreur, aucune URL, aucun journal.
 */

const API = 'https://api.github.com'
const DEVICE_CODE_URL = 'https://github.com/login/device/code'
const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
/** « repo » : lire et écrire les dépôts, privés compris — ce que Léo a demandé. Rien d'autre. */
export const GITHUB_SCOPE = 'repo'
/** Au-delà, un fichier n'est pas lu (ni donc modifié) par Jaris : trop lourd pour le modèle local. */
const MAX_TEXT_FILE_BYTES = 400_000
/** Aperçu d'un dépôt (étape 287) : une image ou une police plus lourde n'est pas chargée (le reste s'affiche quand même). */
const MAX_PREVIEW_FILE_BYTES = 15_000_000
/** Trois pages de 100 : largement assez pour choisir un dépôt, sans attendre une liste interminable. */
const MAX_REPO_PAGES = 3

type FetchLike = typeof fetch

/** Erreur lisible par Léo, avec le statut HTTP pour le code qui doit réagir (reconnexion, conflit). */
export class GithubError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly reason: 'auth' | 'conflict' | 'other' = 'other'
  ) {
    super(message)
    this.name = 'GithubError'
  }
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

// ---------------------------------------------------------------------------------------------------------
// Connexion par code
// ---------------------------------------------------------------------------------------------------------

export interface DeviceLogin {
  deviceCode: string
  userCode: string
  verificationUri: string
  /** Date limite (ms) pour taper le code — 15 minutes par défaut chez GitHub. */
  expiresAt: number
  /** Écart minimal entre deux demandes de jeton, imposé par GitHub. */
  intervalMs: number
}

async function postForm(url: string, params: Record<string, string>, fetchImpl: FetchLike, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal
    })
  } catch (err) {
    if (isAbort(err)) throw err
    throw new GithubError(0, t('github.err.offline'))
  }
  const text = await response.text()
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new GithubError(response.status, t('github.err.unreadable', { status: response.status }))
  }
}

/** Étape 1 du device flow : obtenir le code à montrer à Léo. */
export async function requestDeviceCode(clientId: string, fetchImpl: FetchLike = fetch, now: () => number = Date.now): Promise<DeviceLogin> {
  const data = await postForm(DEVICE_CODE_URL, { client_id: clientId, scope: GITHUB_SCOPE }, fetchImpl)
  if (typeof data.error === 'string') throw deviceFlowError(data.error)
  if (typeof data.device_code !== 'string' || typeof data.user_code !== 'string') {
    throw new GithubError(0, t('github.err.noCode'))
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    // Cette adresse est ouverte dans le navigateur : seule une page de github.com est acceptée.
    verificationUri:
      typeof data.verification_uri === 'string' && data.verification_uri.startsWith('https://github.com/')
        ? data.verification_uri
        : 'https://github.com/login/device',
    expiresAt: now() + (typeof data.expires_in === 'number' ? data.expires_in : 900) * 1000,
    intervalMs: (typeof data.interval === 'number' ? data.interval : 5) * 1000
  }
}

/** Les erreurs documentées du device flow, en français et avec quoi faire. */
function deviceFlowError(code: string): GithubError {
  switch (code) {
    case 'expired_token':
    case 'token_expired':
      return new GithubError(0, t('github.err.expired'))
    case 'access_denied':
      return new GithubError(0, t('github.err.denied'))
    case 'device_flow_disabled':
      return new GithubError(0, t('github.err.deviceFlow'))
    case 'incorrect_client_credentials':
      return new GithubError(0, t('github.err.badClient'))
    default:
      return new GithubError(0, t('github.err.refused', { code }))
  }
}

/** Pause interrompable : « Annuler » pendant l'attente doit répondre tout de suite, pas au prochain essai. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error(t('github.loginCancelled')), { name: 'AbortError' }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(Object.assign(new Error(t('github.loginCancelled')), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface PollOptions {
  fetchImpl?: FetchLike
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
  signal?: AbortSignal
}

/**
 * Étape 311 (Léo : « je l'ai connecté hier soir… avec Claude ça ne me demande jamais une seule fois depuis 1 an ») :
 * une application OAuth peut être réglée pour donner des jetons qui EXPIRENT au bout de 8 heures, avec un jeton de
 * renouvellement valable 6 mois (docs.github.com, « Authorizing OAuth apps », « Expiring access tokens »). Jaris ne
 * gardait que `access_token` : connecté le soir, refusé le lendemain matin, et rien dans le journal de sécurité de
 * GitHub, puisqu'un jeton expiré n'est pas « retiré ». Claude, lui, renouvelle en silence (les « Regenerated a token »
 * de ce même journal). Jaris garde désormais le jeton de renouvellement et l'échéance, quand GitHub en donne.
 */
export interface GithubTokenSet {
  token: string
  /** `null` : jeton qui n'expire pas (application OAuth sans expiration). */
  refreshToken: string | null
  /** Échéance du jeton (ms), `null` s'il n'expire pas. */
  expiresAt: number | null
}

function tokenSetFrom(data: Record<string, unknown>, now: number): GithubTokenSet | null {
  if (typeof data.access_token !== 'string' || !data.access_token) return null
  return {
    token: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null,
    expiresAt: typeof data.expires_in === 'number' && data.expires_in > 0 ? now + data.expires_in * 1000 : null
  }
}

/**
 * Renouvelle un jeton qui expire (documenté : pas de secret client pour un jeton obtenu par le device flow). Chaque
 * jeton de renouvellement ne sert qu'UNE fois : l'appelant ne doit jamais en lancer deux en même temps. Un jeton de
 * renouvellement refusé (`bad_refresh_token`, expiré après 6 mois sans usage, retiré…) est un vrai refus.
 */
export async function refreshGithubToken(
  clientId: string,
  refreshToken: string,
  fetchImpl: FetchLike = fetch,
  now: () => number = Date.now
): Promise<GithubTokenSet> {
  const data = await postForm(ACCESS_TOKEN_URL, { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl)
  const set = tokenSetFrom(data, now())
  if (set) return set
  // Seul un refus explicite de GitHub (`error`) perd la connexion ; une réponse incomplète n'efface rien.
  if (typeof data.error === 'string') throw new GithubError(401, t('github.err.auth'), 'auth')
  throw new GithubError(0, t('github.err.unreadable', { status: 200 }))
}

/**
 * Étape 3 du device flow : attendre que Léo ait validé le code. Respecte l'intervalle imposé (et l'allonge de 5 s
 * sur `slow_down`, comme la documentation l'exige). Une coupure réseau passagère ne fait pas échouer l'attente :
 * Léo est peut-être en train de taper le code, trois échecs d'affilée seulement l'arrêtent.
 */
export async function pollDeviceToken(clientId: string, login: DeviceLogin, options: PollOptions = {}): Promise<string> {
  return (await pollDeviceTokenSet(clientId, login, options)).token
}

/** Comme pollDeviceToken, avec le jeton de renouvellement et l'échéance quand GitHub en donne (étape 311). */
export async function pollDeviceTokenSet(clientId: string, login: DeviceLogin, options: PollOptions = {}): Promise<GithubTokenSet> {
  const { fetchImpl = fetch, sleep = abortableSleep, now = Date.now, signal } = options
  let interval = login.intervalMs
  let networkFailures = 0
  for (;;) {
    await sleep(interval, signal)
    if (now() > login.expiresAt) throw deviceFlowError('expired_token')
    let data: Record<string, unknown>
    try {
      data = await postForm(ACCESS_TOKEN_URL, { client_id: clientId, device_code: login.deviceCode, grant_type: DEVICE_GRANT }, fetchImpl, signal)
      networkFailures = 0
    } catch (err) {
      if (isAbort(err)) throw err
      networkFailures += 1
      if (networkFailures >= 3) throw err
      continue
    }
    const set = tokenSetFrom(data, now())
    if (set) return set
    const code = typeof data.error === 'string' ? data.error : 'unknown'
    if (code === 'authorization_pending') continue
    if (code === 'slow_down') {
      interval = typeof data.interval === 'number' ? data.interval * 1000 : interval + 5000
      continue
    }
    throw deviceFlowError(code)
  }
}

// ---------------------------------------------------------------------------------------------------------
// Jeton, chiffré par Windows (DPAPI via safeStorage)
// ---------------------------------------------------------------------------------------------------------

/** Repli si le chiffrement du système est indisponible : gardé en mémoire seulement, jamais écrit en clair. */
let memoryToken: string | null = null

/**
 * Ce qui est chiffré sur le disque : le jeton seul (ancien format, et jeton qui n'expire pas), ou, dès qu'il y a un
 * jeton de renouvellement, les trois valeurs en JSON. Un jeton GitHub ne commence jamais par « { ».
 */
function serializeTokenSet(value: string | GithubTokenSet): string {
  if (typeof value === 'string') return value
  return value.refreshToken ? JSON.stringify(value) : value.token
}

function parseTokenSet(text: string): GithubTokenSet | null {
  if (!text) return null
  if (!text.startsWith('{')) return { token: text, refreshToken: null, expiresAt: null }
  try {
    const data = JSON.parse(text) as Partial<GithubTokenSet>
    if (typeof data.token !== 'string' || !data.token) return null
    return {
      token: data.token,
      refreshToken: typeof data.refreshToken === 'string' && data.refreshToken ? data.refreshToken : null,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : null
    }
  } catch {
    return null
  }
}

/**
 * Le jeton vit avec les autres données de Jaris (getDataRoot), pas dans le dossier de Chromium : celui-ci change de
 * place à chaque « Déplacer » et son ancien exemplaire est effacé au démarrage suivant — un jeton rangé là était
 * perdu à chaque déplacement. Un jeton encore à l'ancien endroit est rapatrié au démarrage (storageRoot.ts).
 */
export const GITHUB_TOKEN_FILE = 'github-token.bin'

function tokenPath(): string {
  return join(getDataRoot(), GITHUB_TOKEN_FILE)
}

/**
 * Enregistre le jeton. Renvoie `false` quand Windows n'a pas pu le chiffrer : il n'est alors gardé qu'en mémoire.
 * Relecture croisée : écrit d'un seul tenant (atomicFile.ts) — écrit par-dessus, une coupure ou un antivirus en pleine
 * écriture laissait un jeton tronqué, donc illisible : déconnecté.
 */
export async function saveGithubToken(token: string | GithubTokenSet): Promise<boolean> {
  const text = serializeTokenSet(token)
  if (!safeStorage.isEncryptionAvailable()) {
    memoryToken = text
    return false
  }
  memoryToken = null
  await writeFileAtomic(tokenPath(), safeStorage.encryptString(text))
  return true
}

/**
 * Le jeton enregistré, et si un fichier existait sans pouvoir être relu (chiffrement de Windows). `refreshToken` et
 * `expiresAt` ne sont présents que pour un jeton qui expire (étape 311).
 */
export interface StoredGithubToken {
  token: string | null
  unreadable: boolean
  refreshToken?: string
  expiresAt?: number | null
}

function storedFrom(text: string): StoredGithubToken {
  const set = parseTokenSet(text)
  if (!set) return { token: null, unreadable: true }
  return set.refreshToken ? { token: set.token, unreadable: false, refreshToken: set.refreshToken, expiresAt: set.expiresAt } : { token: set.token, unreadable: false }
}

export async function readGithubToken(): Promise<StoredGithubToken> {
  if (memoryToken) return storedFrom(memoryToken)
  let encrypted: Buffer
  try {
    encrypted = await readFile(tokenPath())
  } catch {
    return { token: null, unreadable: false }
  }
  try {
    return storedFrom(safeStorage.decryptString(encrypted))
  } catch {
    return { token: null, unreadable: true }
  }
}

export async function loadGithubToken(): Promise<string | null> {
  return (await readGithubToken()).token
}

export async function clearGithubToken(): Promise<void> {
  memoryToken = null
  // Dans la même file que les écritures (atomicFile.ts) : une écriture encore en cours ne fait jamais revenir le jeton.
  await removeFileQueued(tokenPath())
}

// ---------------------------------------------------------------------------------------------------------
// Trace de la connexion (étape 297)
// ---------------------------------------------------------------------------------------------------------
// Léo : « ça déconnecte GitHub tous les jours ». Le jeton d'une application OAuth n'expire pas tout seul (GitHub ne
// le retire qu'après un an sans usage), et rien dans Jaris ne l'efface hors d'un refus de GitHub ou d'un clic sur
// « Se déconnecter » : la cause n'est pas visible d'ici. Plutôt qu'un correctif deviné, Jaris garde une trace SANS
// le jeton (date, compte, refus éventuel) avec les données de Léo, et dit à la déconnexion suivante ce qui s'est
// vraiment passé. (Le jeton vivait alors dans le dossier de Chromium, effacé après un « Déplacer » ; il a rejoint
// la trace dans les données depuis.)

export const GITHUB_RECORD_FILE = 'github-connection.json'

export interface GithubConnectionRecord {
  connectedAt: number
  login: string | null
  /** Jeton gardé en mémoire seulement (chiffrement de Windows indisponible) : perdu à la fermeture de Jaris. */
  memoryOnly: boolean
  /** Moment où GitHub a refusé le jeton (401), `null` sinon. */
  rejectedAt: number | null
}

function recordPath(): string {
  return join(getDataRoot(), GITHUB_RECORD_FILE)
}

export async function readConnectionRecord(): Promise<GithubConnectionRecord | null> {
  try {
    const data = JSON.parse(await readFile(recordPath(), 'utf-8')) as Partial<GithubConnectionRecord>
    if (typeof data.connectedAt !== 'number') return null
    return {
      connectedAt: data.connectedAt,
      login: typeof data.login === 'string' ? data.login : null,
      memoryOnly: data.memoryOnly === true,
      rejectedAt: typeof data.rejectedAt === 'number' ? data.rejectedAt : null
    }
  } catch {
    return null
  }
}

/**
 * Une trace qui ne s'écrit pas ne doit jamais faire échouer la connexion elle-même — mais elle n'est plus avalée sans
 * laisser de trace : c'est elle qui explique une déconnexion (étape 297). D'un seul tenant (atomicFile.ts).
 */
export async function writeConnectionRecord(record: GithubConnectionRecord): Promise<void> {
  await writeFileAtomic(recordPath(), JSON.stringify(record, null, 2)).catch((err: unknown) => {
    console.error('[github] Trace de connexion non enregistrée :', err)
  })
}

export async function clearConnectionRecord(): Promise<void> {
  // Même file que ses écritures (atomicFile.ts) ; un échec ne fait jamais échouer la déconnexion, mais il laisse une trace.
  await removeFileQueued(recordPath()).catch((err: unknown) => console.error('[github] Trace de connexion non effacée :', err))
}

// ---------------------------------------------------------------------------------------------------------
// API REST
// ---------------------------------------------------------------------------------------------------------

export interface RepoFile {
  path: string
  sha: string
  size: number
  mode: string
}

/** Photographie d'une branche au moment de l'ouverture : ce qui sert de base au futur commit. */
export interface RepoSnapshot {
  owner: string
  repo: string
  fullName: string
  branch: string
  defaultBranch: string
  private: boolean
  htmlUrl: string
  /** `null` : dépôt tout neuf, sans aucun commit (étape 279) — le premier enregistrement le crée. */
  commitSha: string | null
  treeSha: string | null
  files: RepoFile[]
  truncated: boolean
}

export interface FileChange {
  path: string
  /** `null` : fichier supprimé. */
  content: string | null
}

/** « propriétaire/nom », refusé sinon : ce texte finit dans des URL de l'API. */
export function parseFullName(fullName: string): { owner: string; repo: string } {
  const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(fullName.trim())
  if (!match || match[2] === '.' || match[2] === '..') throw new GithubError(0, t('github.err.badName', { name: fullName }))
  return { owner: match[1], repo: match[2] }
}

/** Nom de branche découpé segment par segment : « claude/ma-branche » garde son « / ». */
function branchPath(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/')
}

/**
 * Le message GitHub (court, en anglais) n'est gardé que là où il aide à comprendre ; le reste est traduit en
 * une phrase qui dit quoi faire.
 */
export function githubHttpError(status: number, apiMessage: string | undefined, rateLimitRemaining: string | null): GithubError {
  const message = apiMessage ?? ''
  if (status === 401) {
    return new GithubError(401, t('github.err.auth'), 'auth')
  }
  if (/workflow/i.test(message)) {
    return new GithubError(status, t('github.err.workflows'))
  }
  if (status === 403 && rateLimitRemaining === '0') {
    return new GithubError(403, t('github.err.rateLimit'))
  }
  if (status === 422 && /fast.?forward/i.test(message)) {
    return new GithubError(
      422,
      t('github.err.conflict'),
      'conflict'
    )
  }
  if ((status === 422 || status === 403) && /protected/i.test(message)) {
    return new GithubError(status, t('github.err.protected'))
  }
  if (status === 404) return new GithubError(404, t('github.err.notFound'))
  if (status === 409) return new GithubError(409, t('github.err.emptyRepo'))
  return new GithubError(status, t('github.err.generic', { code: `${status}${message ? ` : ${message}` : ''}` }))
}

export class GithubClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: FetchLike = fetch
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let response: Response
    try {
      response = await this.fetchImpl(`${API}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Jaris',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal
      })
    } catch (err) {
      if (isAbort(err)) throw err
      throw new GithubError(0, t('github.err.offline'))
    }
    const text = await response.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!response.ok) {
      const apiMessage = (data as { message?: unknown } | null)?.message
      throw githubHttpError(response.status, typeof apiMessage === 'string' ? apiMessage : undefined, response.headers.get('x-ratelimit-remaining'))
    }
    return data as T
  }

  async viewer(): Promise<string> {
    const user = await this.request<{ login: string }>('GET', '/user')
    return user.login
  }

  async listRepos(): Promise<GithubRepoSummary[]> {
    const repos: GithubRepoSummary[] = []
    for (let page = 1; page <= MAX_REPO_PAGES; page += 1) {
      const batch = await this.request<
        Array<{ full_name: string; private: boolean; description: string | null; default_branch: string; pushed_at: string | null; archived?: boolean }>
      >('GET', `/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page=${page}`)
      for (const repo of batch) {
        // Un dépôt archivé est en lecture seule : Jaris ne pourrait rien y enregistrer.
        if (repo.archived) continue
        repos.push({
          fullName: repo.full_name,
          private: repo.private,
          description: repo.description,
          defaultBranch: repo.default_branch,
          pushedAt: repo.pushed_at
        })
      }
      if (batch.length < 100) break
    }
    return repos
  }

  async listBranches(fullName: string): Promise<string[]> {
    const { owner, repo } = parseFullName(fullName)
    const branches = await this.request<Array<{ name: string }>>('GET', `/repos/${owner}/${repo}/branches?per_page=100`)
    return branches.map((branch) => branch.name)
  }

  async openRepo(fullName: string, branch?: string): Promise<RepoSnapshot> {
    const { owner, repo } = parseFullName(fullName)
    const info = await this.request<{ full_name: string; default_branch: string; private: boolean; html_url: string }>('GET', `/repos/${owner}/${repo}`)
    const target = branch || info.default_branch
    let head: { commit: { sha: string; commit: { tree: { sha: string } } } }
    try {
      head = await this.request('GET', `/repos/${owner}/${repo}/branches/${branchPath(target)}`)
    } catch (err) {
      if (!(err instanceof GithubError) || err.status !== 404) throw err
      if (branch) throw new GithubError(404, t('github.err.noBranch', { branch }))
      // Étape 279 (Léo : « pourquoi on peut pas même sans rien dans le dépôt ») : un dépôt tout neuf n'a encore
      // aucune branche. GitHub le dit en répondant 409 (« Git Repository is empty ») à la liste des commits : on
      // l'ouvre alors VIDE, et le premier enregistrement crée sa branche.
      if (await this.isEmpty(owner, repo)) {
        return {
          owner,
          repo,
          fullName: info.full_name,
          branch: info.default_branch,
          defaultBranch: info.default_branch,
          private: info.private,
          htmlUrl: info.html_url,
          commitSha: null,
          treeSha: null,
          files: [],
          truncated: false
        }
      }
      throw new GithubError(404, t('github.err.noDefaultBranch', { branch: info.default_branch }))
    }
    const tree = await this.request<{ tree: Array<{ path: string; type: string; sha: string; size?: number; mode: string }>; truncated?: boolean }>(
      'GET',
      `/repos/${owner}/${repo}/git/trees/${head.commit.commit.tree.sha}?recursive=1`
    )
    return {
      owner,
      repo,
      fullName: info.full_name,
      branch: target,
      defaultBranch: info.default_branch,
      private: info.private,
      htmlUrl: info.html_url,
      commitSha: head.commit.sha,
      treeSha: head.commit.commit.tree.sha,
      // Les liens symboliques (120000) et sous-modules ne sont pas des fichiers texte que Jaris peut modifier.
      files: tree.tree
        .filter((entry) => entry.type === 'blob' && entry.mode !== '120000')
        .map((entry) => ({ path: entry.path, sha: entry.sha, size: entry.size ?? 0, mode: entry.mode })),
      truncated: tree.truncated === true
    }
  }

  private async isEmpty(owner: string, repo: string): Promise<boolean> {
    try {
      await this.request('GET', `/repos/${owner}/${repo}/commits?per_page=1`)
      return false
    } catch (err) {
      if (err instanceof GithubError && err.status === 409) return true
      throw err
    }
  }

  /**
   * Étape 562 : l'archive (tar.gz) de la version OUVERTE (son commit, pas la branche qui a pu bouger depuis), pour la
   * copie de travail où l'agent lance ses commandes (codeWorkspace.ts). GitHub répond par une redirection vers
   * codeload.github.com, suivie par fetch — qui n'y envoie pas l'en-tête Authorization (autre origine) : l'adresse
   * de redirection porte elle-même un accès temporaire.
   */
  async downloadArchive(snapshot: RepoSnapshot, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
    if (!snapshot.commitSha) throw new GithubError(409, t('github.err.emptyRepo'))
    let response: Response
    try {
      response = await this.fetchImpl(`${API}/repos/${snapshot.owner}/${snapshot.repo}/tarball/${snapshot.commitSha}`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${this.token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Jaris' },
        redirect: 'follow',
        signal
      })
    } catch (err) {
      if (isAbort(err)) throw err
      throw new GithubError(0, t('github.err.offline'))
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let apiMessage: string | undefined
      try {
        const parsed = JSON.parse(text) as { message?: unknown }
        apiMessage = typeof parsed.message === 'string' ? parsed.message : undefined
      } catch {
        apiMessage = undefined
      }
      throw githubHttpError(response.status, apiMessage, response.headers.get('x-ratelimit-remaining'))
    }
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > maxBytes) throw new GithubError(0, t('github.err.archiveTooBig'))
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > maxBytes) throw new GithubError(0, t('github.err.archiveTooBig'))
    return bytes
  }

  /** Contenu brut d'un fichier pour l'aperçu (étape 287) : images, polices, sons compris. `null` s'il est trop lourd. */
  async readBytes(snapshot: RepoSnapshot, file: RepoFile): Promise<Buffer | null> {
    if (file.size > MAX_PREVIEW_FILE_BYTES) return null
    const blob = await this.request<{ content: string; encoding: string }>('GET', `/repos/${snapshot.owner}/${snapshot.repo}/git/blobs/${file.sha}`)
    return Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8')
  }

  /** Contenu texte d'un fichier, `null` s'il est binaire ou trop lourd pour être confié au modèle. */
  async readText(snapshot: RepoSnapshot, file: RepoFile): Promise<string | null> {
    if (file.size > MAX_TEXT_FILE_BYTES) return null
    const blob = await this.request<{ content: string; encoding: string }>('GET', `/repos/${snapshot.owner}/${snapshot.repo}/git/blobs/${file.sha}`)
    const bytes = Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8')
    return decodeText(bytes)
  }

  /**
   * Un seul commit avec tous les changements, posé SANS forcer sur la branche photographiée à l'ouverture.
   * Un fichier supprimé passe par `sha: null` (documenté : « If the value is null then the file will be
   * deleted »), le reste par `content` : GitHub crée lui-même les blobs.
   */
  async commit(snapshot: RepoSnapshot, changes: FileChange[], message: string): Promise<{ sha: string; url: string }> {
    if (changes.length === 0) throw new GithubError(0, t('github.err.noChanges'))
    if (snapshot.commitSha === null || snapshot.treeSha === null) return this.firstCommit(snapshot, changes, message)
    return this.commitOnto(snapshot, { commitSha: snapshot.commitSha, treeSha: snapshot.treeSha }, changes, message)
  }

  /**
   * Dépôt vide (étape 279) : l'API d'arbres et de commits ne peut rien écrire tant qu'il n'existe aucun commit.
   * L'API « créer un fichier » sait, elle, faire ce tout premier commit (c'est ce que fait le bouton « creating a
   * new file » d'un dépôt vide sur github.com). Le premier fichier passe donc par elle, les autres suivent dans un
   * second commit posé dessus, toujours sans forcer.
   */
  private async firstCommit(snapshot: RepoSnapshot, changes: FileChange[], message: string): Promise<{ sha: string; url: string }> {
    const writes = changes.filter((change): change is { path: string; content: string } => change.content !== null)
    if (writes.length === 0) throw new GithubError(0, t('github.err.nothingToCreate'))
    const [first, ...rest] = writes
    const created = await this.request<{ commit: { sha: string; html_url: string; tree: { sha: string } } }>(
      'PUT',
      `/repos/${snapshot.owner}/${snapshot.repo}/contents/${first.path.split('/').map(encodeURIComponent).join('/')}`,
      { message, content: Buffer.from(first.content, 'utf8').toString('base64') }
    )
    if (rest.length === 0) return { sha: created.commit.sha, url: created.commit.html_url }
    return this.commitOnto(snapshot, { commitSha: created.commit.sha, treeSha: created.commit.tree.sha }, rest, message)
  }

  private async commitOnto(
    snapshot: RepoSnapshot,
    parent: { commitSha: string; treeSha: string },
    changes: FileChange[],
    message: string
  ): Promise<{ sha: string; url: string }> {
    const modes = new Map(snapshot.files.map((file) => [file.path, file.mode]))
    const base = `/repos/${snapshot.owner}/${snapshot.repo}`
    const tree = await this.request<{ sha: string }>('POST', `${base}/git/trees`, {
      base_tree: parent.treeSha,
      tree: changes.map((change) =>
        change.content === null
          ? { path: change.path, mode: modes.get(change.path) ?? '100644', type: 'blob', sha: null }
          : { path: change.path, mode: modes.get(change.path) ?? '100644', type: 'blob', content: change.content }
      )
    })
    const commit = await this.request<{ sha: string; html_url: string }>('POST', `${base}/git/commits`, {
      message,
      tree: tree.sha,
      parents: [parent.commitSha]
    })
    await this.request('PATCH', `${base}/git/refs/heads/${branchPath(snapshot.branch)}`, { sha: commit.sha, force: false })
    return { sha: commit.sha, url: commit.html_url }
  }
}

/** Texte UTF-8, ou `null` pour un fichier binaire (un octet nul dans les premiers 8 Ko, comme le fait git). */
export function decodeText(bytes: Buffer): string | null {
  const head = bytes.subarray(0, 8000)
  if (head.includes(0)) return null
  return bytes.toString('utf8')
}
