import { spawn, type ChildProcess } from 'child_process'
import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { gunzipSync } from 'zlib'

/**
 * Étape 562 (Léo : « il doit être aussi fort que OpenCode et pi, et les mêmes options ») : l'agent du mode Code peut
 * LANCER une commande (tests, build, vérification) — avec l'accord de Léo à chaque fois, ou « toujours pour ce dépôt ».
 * Mesuré par SWE-agent et Aider : renvoyer au modèle les erreurs de ses tests et de son linter améliore nettement ses
 * réussites. Un dépôt GitHub n'existe qu'en mémoire dans Jaris (githubSession.ts) : la commande tourne dans une COPIE
 * sur ce PC — l'archive de la version ouverte, plus les changements préparés —, rangée dans le dossier temporaire
 * (un cache, retéléchargé au besoin : il ne suit pas « Déplacer »).
 *
 * Exception assumée à la règle « jamais de shell avec une donnée » (CLAUDE.md) : l'outil EST une commande, écrite par
 * le modèle et approuvée par Léo avant de partir. Le texte n'est jamais collé dans une autre commande ; les variables
 * d'environnement qui ressemblent à un secret ne sont pas transmises.
 */

export interface TarEntry {
  path: string
  type: 'file' | 'dir' | 'other'
  data: Buffer
}

function readString(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8')
}

function readOctal(block: Buffer, start: number, length: number): number {
  const text = readString(block, start, length).trim()
  return text ? parseInt(text, 8) : 0
}

/** Les champs d'un en-tête pax (« 27 path=dossier/fichier\n »…), dont le chemin long. */
function paxRecords(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {}
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = parseInt(data.subarray(offset, space).toString('utf8'), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1)
    offset += length
  }
  return records
}

/**
 * Les entrées d'une archive tar (ustar, avec les en-têtes pax et GNU des chemins longs — ce que produit l'archive d'un
 * dépôt GitHub). Pur, testé à part (scripts/test-code-workspace.mjs).
 */
export function parseTar(buffer: Buffer): TarEntry[] {
  const entries: TarEntry[] = []
  let offset = 0
  let longPath: string | null = null
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const size = readOctal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 0x30)
    const dataStart = offset + 512
    const data = buffer.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type === 'x') {
      longPath = paxRecords(data).path ?? longPath
      continue
    }
    if (type === 'L') {
      longPath = readString(data, 0, data.length)
      continue
    }
    if (type === 'g') continue
    const name = readString(header, 0, 100)
    const prefix = readString(header, 345, 155)
    const path = longPath ?? (prefix ? `${prefix}/${name}` : name)
    longPath = null
    entries.push({ path, type: type === '0' || type === '\0' || type === '7' ? 'file' : type === '5' ? 'dir' : 'other', data })
  }
  return entries
}

/**
 * Le chemin d'une entrée de l'archive dans le dépôt : sans le dossier de tête que GitHub ajoute
 * (« propriétaire-dépôt-empreinte/ »), ou `null` s'il sortirait de la copie (`..`, chemin absolu, `.git`).
 */
export function workspacePath(archivePath: string): string | null {
  const parts = archivePath.replace(/\\/g, '/').split('/').filter((part) => part !== '' && part !== '.')
  parts.shift()
  if (parts.length === 0) return null
  // eslint-disable-next-line no-control-regex
  if (parts.some((part) => part === '..' || /[\u0000-\u001f:]/.test(part)) || parts[0] === '.git') return null
  return parts.join('/')
}

/** Au-delà, l'archive n'est pas copiée (le dépôt est trop gros pour une copie de travail rapide). */
export const MAX_ARCHIVE_BYTES = 300_000_000

/**
 * Efface la copie de travail. Étape 610 : Windows garde le dossier d'une commande tout juste arrêtée « occupé » un instant
 * de plus (EBUSY, vu à la CI) — réessayé pendant 3 secondes au plus.
 */
export async function clearWorkspace(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

/** Écrit l'archive (tar.gz) d'un dépôt dans `dir`, vidé avant. Les liens symboliques ne sont jamais recréés. */
export async function extractRepoArchive(gzipped: Buffer, dir: string): Promise<number> {
  const tar = gunzipSync(gzipped, { maxOutputLength: MAX_ARCHIVE_BYTES })
  await clearWorkspace(dir)
  await mkdir(dir, { recursive: true })
  let files = 0
  for (const entry of parseTar(tar)) {
    if (entry.type !== 'file') continue
    const path = workspacePath(entry.path)
    if (!path) continue
    const target = join(dir, ...path.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, entry.data)
    files += 1
  }
  return files
}

/** Le dossier de la copie d'un dépôt (un par dépôt), dans le dossier temporaire. */
export function workspaceDir(fullName: string): string {
  return join(tmpdir(), 'jaris-code-workspaces', fullName.replace(/[^A-Za-z0-9._-]+/g, '__'))
}

const MARKER = '.jaris-workspace.json'

export async function readWorkspaceMarker(dir: string): Promise<{ commit: string | null; branch: string } | null> {
  try {
    const value = JSON.parse(await readFile(join(dir, MARKER), 'utf8')) as { commit?: unknown; branch?: unknown }
    return typeof value.branch === 'string' ? { commit: typeof value.commit === 'string' ? value.commit : null, branch: value.branch } : null
  } catch {
    return null
  }
}

export async function writeWorkspaceMarker(dir: string, commit: string | null, branch: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, MARKER), JSON.stringify({ commit, branch }), 'utf8')
}

/**
 * Remet dans la copie les fichiers voulus : `wanted` (chemin → contenu, `undefined` = ne doit pas exister). Les
 * fichiers produits par les commandes (node_modules, dist…) ne sont jamais touchés.
 */
export async function syncWorkspaceFiles(dir: string, wanted: Map<string, string | undefined>): Promise<void> {
  for (const [path, content] of wanted) {
    const target = join(dir, ...path.split('/'))
    if (content === undefined) await rm(target, { force: true })
    else {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content, 'utf8')
    }
  }
}

export interface CommandResult {
  output: string
  exitCode: number | null
  /** Arrêtée faute de signe de vie (aucune sortie pendant `idleMs`). */
  timedOut: boolean
}

/** Sortie gardée : le début et la fin (le milieu d'un long journal est coupé), comme mini-swe-agent et Codex. */
export function boundOutput(text: string, head = 8000, tail = 8000): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n')
  if (clean.length <= head + tail) return clean
  return `${clean.slice(0, head)}\n[… ${clean.length - head - tail} caractères coupés au milieu …]\n${clean.slice(-tail)}`
}

/** L'environnement transmis à la commande : sans ce qui ressemble à un secret, sans couleurs ni questions. */
export function commandEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (/TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH/i.test(key)) continue
    env[key] = value
  }
  return { ...env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', npm_config_yes: 'true' }
}

/**
 * Le programme qui lance la commande : PowerShell sous Windows (sortie en UTF-8), sh ailleurs.
 *
 * Trouvé par la CI Windows (étape 562) : avec -Command, PowerShell rend 1 quand un programme échoue, jamais SON code
 * (« node -e process.exit(3) » rendait 1) — le modèle ne voyait pas le vrai code de retour. Le code du dernier
 * programme ($LASTEXITCODE) est donc rendu tel quel ; une commande PowerShell qui échoue (sans programme) rend 1. La
 * commande est sur sa propre ligne : un commentaire « # … » à la fin ne peut pas avaler la suite.
 */
export function commandShell(command: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[]; label: string } {
  if (platform === 'win32') {
    const script = ['[Console]::OutputEncoding = [Text.Encoding]::UTF8', command, '$jarisOk = $?', 'if ($LASTEXITCODE) { exit $LASTEXITCODE }', 'if (-not $jarisOk) { exit 1 }'].join('\n')
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script], label: 'PowerShell' }
  }
  return { file: '/bin/sh', args: ['-c', command], label: 'sh' }
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

/** Attente maximale de la fin d'une commande arrêtée (l'arrêt prend normalement une fraction de seconde). */
const STOP_GRACE_MS = 3_000

/**
 * Lance `command` dans `cwd`. Surveillée par INACTIVITÉ (CLAUDE.md) : sans rien écrire pendant `idleMs`, elle est
 * arrêtée (un serveur qui ne s'arrête jamais, une question qui attend une réponse) ; `signal` l'arrête aussi (bouton
 * « Arrêter »). Rend la sortie (bornée) et le code de retour. Étape 610 : arrêtée, elle est TOUJOURS rendue — un programme
 * lancé pile au moment de l'arrêt y échappe sous Windows, garde la sortie ouverte, et « close » n'arrivait jamais.
 */
export function runCommand(command: string, cwd: string, options: { idleMs?: number; signal?: AbortSignal } = {}): Promise<CommandResult> {
  const idleMs = options.idleMs ?? 120_000
  const shell = commandShell(command)
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(Object.assign(new Error('stop'), { name: 'AbortError' }))
      return
    }
    let output = ''
    let timedOut = false
    let settled = false
    const child = spawn(shell.file, shell.args, {
      cwd,
      env: commandEnv(process.env),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopping = false
    const stop = (): void => {
      if (stopping) return
      stopping = true
      clearTimeout(timer)
      killTree(child)
      timer = setTimeout(() => {
        // Sortie fermée : un programme échappé qui écrit encore s'arrête de lui-même.
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish(child.exitCode)
      }, STOP_GRACE_MS)
    }
    const alive = (): void => {
      if (stopping) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        stop()
      }, idleMs)
    }
    const onAbort = (): void => stop()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const take = (chunk: Buffer): void => {
      alive()
      // Gardé borné en mémoire aussi : un journal sans fin ne doit pas remplir la RAM.
      output += chunk.toString('utf8')
      if (output.length > 400_000) output = output.slice(0, 200_000) + output.slice(-200_000)
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    alive()
    const finish = (exitCode: number | null, error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (options.signal?.aborted) reject(Object.assign(new Error('stop'), { name: 'AbortError' }))
      else if (error) reject(error)
      else resolve({ output: boundOutput(output), exitCode, timedOut })
    }
    child.on('error', (err) => finish(null, err))
    child.on('close', (code) => finish(code))
  })
}
