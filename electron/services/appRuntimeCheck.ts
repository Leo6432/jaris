import { BrowserWindow } from 'electron'
import { APPEARANCE_SCRIPT } from './appAppearance'
import { createGeneratedAppPreview } from './generatedAppPreview'

/**
 * Étape 561 (Léo : « il doit être aussi fort qu'OpenCode et pi ») : une application générée est LANCÉE, cachée, avant
 * d'être montrée — ses boutons cliqués, quelques touches pressées — et les erreurs qu'elle écrit dans sa console sont
 * renvoyées au modèle pour qu'il les corrige. Avant, seule la SYNTAXE était vérifiée (scriptSyntax.ts) : « le bouton ne
 * marche pas » (fonction appelée mais jamais définie, élément introuvable…) passait. C'est le retour d'exécution que
 * les agents de code donnent au modèle (Aider : lint et tests après chaque modification ; SWE-agent : -3 points sans).
 *
 * La page tourne exactement comme l'aperçu : même protocole jaris-preview (même CSP : aucun réseau, aucune fenêtre
 * surgissante, aucun accès à Jaris ni au disque), dans une fenêtre sans Node et isolée. Rien n'est jamais montré.
 */

/** Fenêtres de vérification en cours : main.ts ne doit jamais ouvrir leurs liens dans le navigateur de Léo. */
const checkContents = new Set<number>()

export function isAppCheckContents(id: number): boolean {
  return checkContents.has(id)
}

/** Erreurs gardées au plus : assez pour que le modèle comprenne, sans noyer la réparation. */
const MAX_ERRORS = 8
const LOAD_TIMEOUT_MS = 10_000

/**
 * Ce qui est fait dans la page : un clic sur chaque bouton (25 au plus), puis les flèches, Espace et Entrée — ce qu'un
 * utilisateur ferait en premier. Les liens vers d'autres pages ne sont jamais suivis. Un gestionnaire qui plante
 * écrit son erreur dans la console : c'est elle qui est relevée.
 */
const EXERCISE_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const targets = [...document.querySelectorAll('button, input[type=button], input[type=submit], [onclick], [role=button], a[href="#"], a[href^="javascript:"]')].slice(0, 25)
  for (const element of targets) {
    try { element.click() } catch (error) { console.error(String(error)) }
    await sleep(60)
  }
  for (const key of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', ' ', 'Enter']) {
    const code = key === ' ' ? 'Space' : key
    for (const type of ['keydown', 'keyup']) {
      try { (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true })) } catch (error) { console.error(String(error)) }
    }
    await sleep(40)
  }
  await sleep(700)
  return targets.length
})()`

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Lance la page cachée et rend ses erreurs (messages de la console de niveau « erreur », plantage de la page), sans
 * doublon. Vide : rien n'a été relevé. Ne lève jamais : une vérification impossible ne doit pas faire échouer la
 * génération (elle rend alors une liste vide).
 */
export async function checkAppRuntime(html: string): Promise<string[]> {
  const errors: string[] = []
  const add = (message: string): void => {
    const clean = message.replace(/\s+/g, ' ').trim().slice(0, 300)
    if (clean && !errors.includes(clean) && errors.length < MAX_ERRORS) errors.push(clean)
  }
  let win: BrowserWindow | null = null
  try {
    win = openHiddenWindow(1024, 768)
    const contents = win.webContents
    // Electron récent : un seul objet (level « error ») ; ancien : (évènement, niveau 3, message, ligne).
    contents.on('console-message', (...args: unknown[]) => {
      const details = (args[0] ?? {}) as { level?: unknown; message?: unknown; lineNumber?: unknown }
      const level = details.level ?? args[1]
      const message = typeof details.message === 'string' ? details.message : typeof args[2] === 'string' ? args[2] : ''
      const line = typeof details.lineNumber === 'number' ? details.lineNumber : typeof args[3] === 'number' ? args[3] : null
      if (level === 'error' || level === 3) add(line ? `${message} (ligne ${line})` : message)
    })
    contents.on('render-process-gone', (_event, details) => add(`la page a planté (${details.reason})`))
    await withTimeout(win.loadURL(createGeneratedAppPreview(html)), LOAD_TIMEOUT_MS)
    // Le temps des minuteries de départ (une boucle de jeu, un premier rendu).
    await sleep(600)
    await withTimeout(contents.executeJavaScript(EXERCISE_SCRIPT, true), LOAD_TIMEOUT_MS)
  } catch {
    // Page trop lente ou fenêtre impossible : on garde ce qui a déjà été relevé.
  } finally {
    closeHiddenWindow(win)
  }
  return errors
}

/** Une fenêtre jamais montrée, sans Node, muette, qui ne sort jamais de sa page. */
function openHiddenWindow(width: number, height: number): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
  })
  const contents = win.webContents
  checkContents.add(contents.id)
  contents.setAudioMuted(true)
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return win
}

function closeHiddenWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  checkContents.delete(win.webContents.id)
  win.destroy()
}

/** L'aperçu de Jaris à la taille habituelle de sa fenêtre, puis en grand. */
const APPEARANCE_SIZES = [
  { width: 640, height: 720 },
  { width: 1100, height: 760 }
] as const

/**
 * Étape 606 : l'application telle que Léo la verra, avant tout clic — ses défauts d'affichage mesurés
 * (appAppearance.ts). Ne lève jamais : `null` quand le regard n'a pas pu aller au bout, pour qu'une page qui plante ne
 * passe pas pour une page sans défaut.
 */
export async function lookAtApp(html: string): Promise<string[] | null> {
  const defects: string[] = []
  let win: BrowserWindow | null = null
  try {
    win = openHiddenWindow(APPEARANCE_SIZES[0].width, APPEARANCE_SIZES[0].height)
    await withTimeout(win.loadURL(createGeneratedAppPreview(html)), LOAD_TIMEOUT_MS)
    // Le temps des animations d'entrée : un titre qui apparaît en fondu serait pris pour un texte illisible.
    await sleep(1200)
    for (const [index, size] of APPEARANCE_SIZES.entries()) {
      if (index > 0) {
        win.setContentSize(size.width, size.height)
        await sleep(300)
      }
      const found = (await withTimeout(win.webContents.executeJavaScript(APPEARANCE_SCRIPT, true), LOAD_TIMEOUT_MS)) as unknown
      for (const text of Array.isArray(found) ? found : []) {
        if (typeof text !== 'string') continue
        // Le même élément signalé aux deux tailles : une seule fois (la mesure en px change, pas le défaut).
        const same = (other: string): boolean => other.replace(/\d+/g, '') === text.replace(/\d+/g, '')
        if (!defects.some(same)) defects.push(text.slice(0, 300))
      }
    }
    return defects.slice(0, MAX_ERRORS)
  } catch {
    return null
  } finally {
    closeHiddenWindow(win)
  }
}
