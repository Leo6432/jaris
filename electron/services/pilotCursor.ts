import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen } from 'electron'
import { join } from 'node:path'
import { IPC_CHANNELS, type PilotCursorState } from '../../shared/ipc'
import { pressKey } from './inputControl'
import type { PilotCompanionHooks } from './pilotCompanion'

/**
 * Étape 588 — l'orbe-souris de Jaris (comme le compagnon de Skydive / Freefall) : une petite fenêtre transparente,
 * toujours devant, cliquable au travers, qui glisse jusqu'à l'endroit où Jaris va agir, juste avant qu'il agisse. Elle
 * porte aussi la bulle « Oui / Non » des actions qui ne s'annulent pas (pilotSafety.ts), et Échap deux fois arrête
 * la tâche. Invisible aux captures (`setContentProtection`) : le modèle ne doit jamais voir l'orbe et la prendre
 * pour un bouton.
 */

/** Taille de la fenêtre : l'orbe dans un coin, la bulle à côté. */
const WIDTH = 380
const HEIGHT = 150
/**
 * Le point visé (marqué d'un petit point, comme le bout d'une souris) est à cette distance du coin de la fenêtre ;
 * l'orbe se tient juste à côté, en diagonale, pour ne jamais cacher le bouton qu'elle vise.
 */
const POINT_INSET = 16
/** Durée du glissement de l'orbe jusqu'au point visé, puis petit temps d'arrêt pour qu'on la voie arrivée. */
const GLIDE_MS = 320
const SETTLE_MS = 160
/** Deux Échap à moins d'une seconde d'écart arrêtent tout ; un Échap seul est rendu à l'application après ce délai. */
const DOUBLE_ESCAPE_MS = 1000

let win: BrowserWindow | null = null
/** Où est le centre de l'orbe à l'écran (points DIP), et où il est dans la fenêtre. */
let orb: { x: number; y: number } | null = null
let state: PilotCursorState = { ox: POINT_INSET, oy: POINT_INSET, confirm: null }
let pendingAnswer: ((yes: boolean) => void) | null = null
let onStop: (() => void) | null = null
let escapeRegistered = false
let lastEscape = 0
let escapeTimer: ReturnType<typeof setTimeout> | null = null

function loadRenderer(target: BrowserWindow): void {
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) target.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?mode=cursor`)
  else target.loadFile(join(__dirname, '../renderer/index.html'), { query: { mode: 'cursor' } })
}

function ensureWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  const created = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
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
  created.setIgnoreMouseEvents(true, { forward: true })
  created.setAlwaysOnTop(true, 'screen-saver')
  created.setContentProtection(true)
  created.webContents.on('did-finish-load', () => send())
  loadRenderer(created)
  created.on('closed', () => {
    win = null
    orb = null
  })
  win = created
  return created
}

function send(): void {
  if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.pilotCursorState, state)
}

/** Un point de l'écran en pixels réels → en points DIP (ceux de setPosition), sur l'écran qui le contient. */
function toDip(x: number, y: number, physical: boolean): { x: number; y: number } {
  if (!physical || typeof screen.screenToDipPoint !== 'function') return { x, y }
  return screen.screenToDipPoint({ x, y })
}

/**
 * Où mettre la fenêtre pour que son point visé soit sur (x, y) : le point dans le coin haut-gauche, l'orbe et la bulle
 * en dessous à droite ; près du bord droit ou du bas de l'écran, le point passe dans l'autre coin (l'orbe et la bulle
 * de l'autre côté) pour rester visibles.
 */
export function placeOrb(x: number, y: number, area: { x: number; y: number; width: number; height: number }): { left: number; top: number; ox: number; oy: number } {
  const ox = x + WIDTH - POINT_INSET > area.x + area.width ? WIDTH - POINT_INSET : POINT_INSET
  const oy = y + HEIGHT - POINT_INSET > area.y + area.height ? HEIGHT - POINT_INSET : POINT_INSET
  return { left: Math.round(x - ox), top: Math.round(y - oy), ox, oy }
}

function moveTo(x: number, y: number): void {
  const target = ensureWindow()
  const area = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea
  const place = placeOrb(x, y, area)
  if (place.ox !== state.ox || place.oy !== state.oy) {
    state = { ...state, ox: place.ox, oy: place.oy }
    send()
  }
  target.setPosition(place.left, place.top)
  orb = { x, y }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function pointAt(px: number, py: number, physical: boolean): Promise<void> {
  const to = toDip(px, py, physical)
  const target = ensureWindow()
  // Première apparition : l'orbe part de la souris de Léo (on voit d'où elle vient), sinon de là où elle était.
  const from = orb ?? screen.getCursorScreenPoint()
  if (!target.isVisible()) {
    moveTo(from.x, from.y)
    target.showInactive()
  }
  const start = Date.now()
  for (;;) {
    const k = Math.min(1, (Date.now() - start) / GLIDE_MS)
    // Ralentit en arrivant (courbe « ease-out »), comme un geste de la main.
    const e = 1 - (1 - k) ** 3
    moveTo(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e)
    if (k >= 1) break
    await sleep(16)
  }
  await sleep(SETTLE_MS)
}

function answer(yes: boolean): void {
  const resolve = pendingAnswer
  pendingAnswer = null
  state = { ...state, confirm: null }
  send()
  win?.setIgnoreMouseEvents(true, { forward: true })
  resolve?.(yes)
}

async function confirm(question: string, yes: string, no: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  const target = ensureWindow()
  if (!target.isVisible()) {
    const at = orb ?? screen.getCursorScreenPoint()
    moveTo(at.x, at.y)
    target.showInactive()
  }
  if (pendingAnswer) answer(false)
  return new Promise<boolean>((resolve) => {
    pendingAnswer = resolve
    state = { ...state, confirm: { question, yes, no } }
    send()
    // La bulle se clique (sans prendre le focus) ; le reste de la fenêtre reste transparent aux clics.
    target.setIgnoreMouseEvents(false)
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
  // Un Échap seul ne devait pas être volé à l'application de Léo : rendu tel quel s'il n'y en a pas de second.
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
  orb = null
  win?.hide()
}

/** Les gestes donnés à computerUse.ts (pilotCompanion.ts), et la réponse de la bulle. */
export function createPilotCursor(): PilotCompanionHooks {
  ipcMain.on(IPC_CHANNELS.pilotCursorAnswer, (event, yes: unknown) => {
    if (win && !win.isDestroyed() && event.sender === win.webContents && pendingAnswer) answer(yes === true)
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
