import { app, BrowserWindow, desktopCapturer, screen, type NativeImage } from 'electron'
import { join } from 'path'
import { CIRCLE_MAX_WIDTH, cropRect } from '../../shared/circle'
import { t } from '../../shared/i18n'

/**
 * Étape 542 (Léo : « dès qu'on appuie, l'écran se fige, on peut entourer, et la souris lance un trait derrière elle
 * pour bien voir ce qu'on a montré ») : l'écran figé de « Montrer à Jaris ».
 *
 * 1. La capture est prise AVANT d'afficher quoi que ce soit (l'écran tel que Léo le voyait), en pixels réels, sur
 *    l'écran où se trouve la souris.
 * 2. Une fenêtre plein écran, au-dessus de tout, affiche cette image figée (CircleCapture.tsx) : Léo entoure, Échap ou
 *    clic droit annule, quitter la fenêtre (Alt+Tab) annule aussi.
 * 3. La zone est découpée ICI, dans la capture d'origine (pas dans l'image affichée, réduite) : le texte reste net.
 */

export interface CircleResult {
  dataUrl: string
  base64: string
}

interface Session {
  win: BrowserWindow
  image: NativeImage
  frame: string
  resolve: (result: CircleResult | null) => void
  done: boolean
}

let session: Session | null = null
/**
 * Bug trouvé à l'audit (étape 545) : la capture prend quelques centaines de ms AVANT que `session` existe ; deux pressions
 * rapprochées ouvraient deux écrans figés, et le premier restait orphelin (noir, plus rien ne le fermait). Posé avant
 * toute attente, retiré seulement quand l'écran figé est refermé (ou que la capture a échoué).
 */
let starting = false

function loadCircleRenderer(win: BrowserWindow): void {
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?mode=circle`)
  else win.loadFile(join(__dirname, '../renderer/index.html'), { query: { mode: 'circle' } })
}

async function captureDisplay(display: Electron.Display): Promise<NativeImage> {
  const width = Math.round(display.size.width * display.scaleFactor)
  const height = Math.round(display.size.height * display.scaleFactor)
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } })
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
  if (!source || source.thumbnail.isEmpty()) throw new Error(t('vision.noSource'))
  return source.thumbnail
}

/** Ferme UNE session (celle de la fenêtre qui le demande), jamais une autre ouverte entre-temps. */
function finish(current: Session | null, result: CircleResult | null): void {
  if (!current || current.done) return
  current.done = true
  if (session === current) session = null
  if (!current.win.isDestroyed()) current.win.destroy()
  current.resolve(result)
}

/** Un écran figé déjà ouvert ? Une seconde pression du raccourci ne doit pas en empiler un autre. */
export function circleCaptureOpen(): boolean {
  return session !== null || starting
}

/**
 * Ouvre l'écran figé et attend la zone entourée — `null` si Léo annule. Lève l'erreur réelle si la capture échoue
 * (autorisation d'écran refusée, aucun écran trouvé).
 */
export async function startCircleCapture(): Promise<CircleResult | null> {
  if (session || starting) return null
  starting = true
  try {
    return await openCircleCapture()
  } finally {
    starting = false
  }
}

async function openCircleCapture(): Promise<CircleResult | null> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const image = await captureDisplay(display)
  const frame = `data:image/jpeg;base64,${image.toJPEG(90).toString('base64')}`
  const { x, y, width, height } = display.bounds
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    frame: false,
    show: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#000000',
    webPreferences: { preload: join(__dirname, '../preload/preload.mjs'), sandbox: false }
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  // Le cadre lui-même ne doit jamais apparaître dans une capture (le pilotage de l'écran en fait aussi).
  win.setContentProtection(true)
  return new Promise<CircleResult | null>((resolve) => {
    const own: Session = { win, image, frame, resolve, done: false }
    session = own
    win.once('ready-to-show', () => {
      win.setBounds({ x, y, width, height })
      win.show()
      win.focus()
    })
    // Quitter l'écran figé (Alt+Tab, Windows+D…) annule : il ne doit jamais rester ouvert derrière une autre fenêtre.
    win.on('blur', () => setTimeout(() => finish(own, null), 0))
    win.on('closed', () => finish(own, null))
    loadCircleRenderer(win)
  })
}

/** L'image figée à afficher, pour la fenêtre qui la demande (et elle seule). */
export function circleFrameFor(senderId: number): string | null {
  return session && !session.win.isDestroyed() && session.win.webContents.id === senderId ? session.frame : null
}

/** La trace est finie : découpe la zone dans la capture d'origine. Une trace trop petite ne ferme rien (on recommence). */
export function circleDone(senderId: number, points: unknown, viewport: unknown): void {
  if (!session || session.win.isDestroyed() || session.win.webContents.id !== senderId) return
  if (!Array.isArray(points) || !viewport || typeof viewport !== 'object') return
  const trace = points
    .filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number')
    .slice(0, 20_000)
  const view = viewport as { width?: unknown; height?: unknown }
  if (typeof view.width !== 'number' || typeof view.height !== 'number') return
  const size = session.image.getSize()
  const rect = cropRect(trace, { width: view.width, height: view.height }, size)
  if (!rect) return
  let zone = session.image.crop(rect)
  if (rect.width > CIRCLE_MAX_WIDTH) zone = zone.resize({ width: CIRCLE_MAX_WIDTH, quality: 'best' })
  const base64 = zone.toPNG().toString('base64')
  finish(session, { dataUrl: `data:image/png;base64,${base64}`, base64 })
}

export function circleCancel(senderId: number): void {
  if (session && !session.win.isDestroyed() && session.win.webContents.id === senderId) finish(session, null)
}
