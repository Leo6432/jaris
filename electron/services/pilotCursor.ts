import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import { IPC_CHANNELS, type PilotCursorState } from '../../shared/ipc'
import { pressKey } from './inputControl'
import { CONFIRM_HEIGHT, CONFIRM_WIDTH, placeConfirm, type PilotCompanionHooks } from './pilotCompanion'

/**
 * Étape 588 — la souris de Jaris pendant qu'il pilote l'écran (comme celle de Skydive / Freefall). Léo : « je veux une
 * souris, parce qu'une orbe en plus du widget, c'est trop ; et si tu as un message à faire valider, mets la popup en
 * haut, sur le widget ». Deux petites fenêtres transparentes, toujours devant, invisibles aux captures
 * (`setContentProtection` : le modèle ne doit jamais voir la flèche et la prendre pour un élément de la page) :
 * - la FLÈCHE, cliquable au travers, qui glisse jusqu'à l'endroit où Jaris va agir, juste avant qu'il agisse ;
 * - la QUESTION « Oui / Non » des actions qui ne s'annulent pas (pilotSafety.ts), en haut de l'écran, juste sous le
 *   widget (au même endroit que lui s'il est caché).
 * Échap deux fois arrête la tâche ; un Échap pendant la question vaut « Non ».
 */

/** Fenêtre de la flèche ; le bout de la flèche est à (TIP, TIP) dans la fenêtre. */
const ARROW_SIZE = 40
const TIP = 4
/** Durée du glissement de la flèche jusqu'au point visé, puis petit temps d'arrêt pour qu'on la voie arrivée. */
const GLIDE_MS = 320
const SETTLE_MS = 160
/** Deux Échap à moins d'une seconde d'écart arrêtent tout ; un Échap seul est rendu à l'application après ce délai. */
const DOUBLE_ESCAPE_MS = 1000

let arrow: BrowserWindow | null = null
let ask: BrowserWindow | null = null
/** Où est le bout de la flèche à l'écran (points DIP). */
let tip: { x: number; y: number } | null = null
let state: PilotCursorState = { confirm: null }
let pendingAnswer: ((yes: boolean) => void) | null = null
let onStop: (() => void) | null = null
let escapeRegistered = false
let lastEscape = 0
let escapeTimer: ReturnType<typeof setTimeout> | null = null
/** Le widget de Jaris (main.ts), pour placer la question juste dessous ; `null` s'il n'est pas à l'écran. */
let widgetBounds: () => Rectangle | null = () => null

function overlayWindow(width: number, height: number, part: 'arrow' | 'confirm'): BrowserWindow {
  const created = new BrowserWindow({
    width,
    height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    // Jamais le focus : la fenêtre que Jaris pilote (ou celle où Léo travaille) le garde, même pendant la question.
    focusable: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/preload.mjs'), sandbox: false }
  })
  created.setAlwaysOnTop(true, 'screen-saver')
  created.setContentProtection(true)
  const query = { mode: 'cursor', part }
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) created.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?mode=cursor&part=${part}`)
  else created.loadFile(join(__dirname, '../renderer/index.html'), { query })
  return created
}

function ensureArrow(): BrowserWindow {
  if (arrow && !arrow.isDestroyed()) return arrow
  const created = overlayWindow(ARROW_SIZE, ARROW_SIZE, 'arrow')
  // Purement montrée : aucun clic ne doit jamais être intercepté par la flèche.
  created.setIgnoreMouseEvents(true, { forward: true })
  created.on('closed', () => {
    arrow = null
    tip = null
  })
  arrow = created
  return created
}

function ensureAsk(): BrowserWindow {
  if (ask && !ask.isDestroyed()) return ask
  const created = overlayWindow(CONFIRM_WIDTH, CONFIRM_HEIGHT, 'confirm')
  created.webContents.on('did-finish-load', () => send())
  created.on('closed', () => {
    ask = null
  })
  ask = created
  return created
}

function send(): void {
  if (ask && !ask.isDestroyed()) ask.webContents.send(IPC_CHANNELS.pilotCursorState, state)
}

/** Un point de l'écran en pixels réels → en points DIP (ceux de setPosition), sur l'écran qui le contient. */
function toDip(x: number, y: number, physical: boolean): { x: number; y: number } {
  if (!physical || typeof screen.screenToDipPoint !== 'function') return { x, y }
  return screen.screenToDipPoint({ x, y })
}

function moveArrow(x: number, y: number): void {
  ensureArrow().setPosition(Math.round(x - TIP), Math.round(y - TIP))
  tip = { x, y }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function pointAt(px: number, py: number, physical: boolean): Promise<void> {
  const to = toDip(px, py, physical)
  const win = ensureArrow()
  // Première apparition : la flèche part de la souris de Léo (on voit d'où elle vient), sinon de là où elle était.
  const from = tip ?? screen.getCursorScreenPoint()
  if (!win.isVisible()) {
    moveArrow(from.x, from.y)
    win.showInactive()
  }
  const start = Date.now()
  for (;;) {
    const k = Math.min(1, (Date.now() - start) / GLIDE_MS)
    // Ralentit en arrivant (courbe « ease-out »), comme un geste de la main.
    const e = 1 - (1 - k) ** 3
    moveArrow(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e)
    if (k >= 1) break
    await sleep(16)
  }
  await sleep(SETTLE_MS)
}

function answer(yes: boolean): void {
  const resolve = pendingAnswer
  pendingAnswer = null
  state = { confirm: null }
  send()
  ask?.hide()
  resolve?.(yes)
}

async function confirm(question: string, yes: string, no: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  if (pendingAnswer) answer(false)
  const win = ensureAsk()
  const widget = widgetBounds()
  const area = widget ? screen.getDisplayMatching(widget).workArea : screen.getPrimaryDisplay().workArea
  const at = placeConfirm(widget, area)
  win.setPosition(at.x, at.y)
  return new Promise<boolean>((resolve) => {
    pendingAnswer = resolve
    state = { confirm: { question, yes, no } }
    send()
    win.showInactive()
    signal?.addEventListener('abort', () => pendingAnswer === resolve && answer(false), { once: true })
  })
}

function onEscape(): void {
  // Pendant une question, Échap = « Non ».
  if (pendingAnswer) {
    answer(false)
    return
  }
  const now = Date.now()
  if (now - lastEscape < DOUBLE_ESCAPE_MS) {
    lastEscape = 0
    if (escapeTimer) clearTimeout(escapeTimer)
    escapeTimer = null
    onStop?.()
    return
  }
  lastEscape = now
  // Un Échap seul ne doit pas être volé à l'application de Léo : rendu tel quel s'il n'y en a pas de second.
  escapeTimer = setTimeout(() => {
    escapeTimer = null
    void ownInput(() => pressKey('escape'))
  }, DOUBLE_ESCAPE_MS)
}

function registerEscape(): void {
  if (escapeRegistered || !onStop) return
  try {
    escapeRegistered = globalShortcut.register('Escape', onEscape)
  } catch {
    escapeRegistered = false
  }
}

function unregisterEscape(): void {
  if (!escapeRegistered) return
  globalShortcut.unregister('Escape')
  escapeRegistered = false
}

/** Un geste de Jaris au clavier : son Échap à lui ne doit pas être pris pour celui de Léo. */
async function ownInput<T>(gesture: () => Promise<T>): Promise<T> {
  const was = escapeRegistered
  unregisterEscape()
  try {
    return await gesture()
  } finally {
    if (was) registerEscape()
  }
}

function begin(stop: () => void): void {
  onStop = stop
  lastEscape = 0
  registerEscape()
}

function end(): void {
  onStop = null
  if (escapeTimer) clearTimeout(escapeTimer)
  escapeTimer = null
  unregisterEscape()
  if (pendingAnswer) answer(false)
  tip = null
  arrow?.hide()
  ask?.hide()
}

/**
 * Les gestes donnés à computerUse.ts (pilotCompanion.ts), et la réponse de la question. `widget` : où est le widget
 * de Jaris (ou `null` s'il n'est pas à l'écran), pour y accrocher la question.
 */
export function createPilotCursor(widget: () => Rectangle | null): PilotCompanionHooks {
  widgetBounds = widget
  ipcMain.on(IPC_CHANNELS.pilotCursorAnswer, (event, yes: unknown) => {
    if (ask && !ask.isDestroyed() && event.sender === ask.webContents && pendingAnswer) answer(yes === true)
  })
  return {
    pointAt,
    confirm,
    begin,
    end,
    idleSeconds: () => {
      try {
        return powerMonitor.getSystemIdleTime()
      } catch {
        return null
      }
    },
    ownInput
  }
}
