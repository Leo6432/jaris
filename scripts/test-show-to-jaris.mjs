import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 542 (Léo : « Montrer à Jaris », entourer une zone de l'écran avec la souris ; « dans les options, choisir le
 * raccourci… juste ça enregistre, on fait le raccourci qu'on veut et c'est bon ») : les règles des raccourcis
 * réglables, la découpe de la zone entourée, et l'écran figé côté main (fenêtre, découpe dans la VRAIE capture,
 * annulation, seule la fenêtre de l'écran figé est écoutée).
 */
const shortcuts = loadTsModule('shared/shortcuts.ts')
const circle = loadTsModule('shared/circle.ts')

const press = (code, mods = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods })

test('raccourci enregistré : Ctrl/Alt/Win + une touche, ou une touche F / du pavé seule ; jamais une lettre seule', () => {
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyE', { ctrlKey: true, shiftKey: true })), 'Control+Shift+E')
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyJ', { ctrlKey: true, altKey: true })), 'Control+Alt+J')
  assert.equal(shortcuts.acceleratorFromKeys(press('Digit5', { metaKey: true })), 'Super+5')
  assert.equal(shortcuts.acceleratorFromKeys(press('F9')), 'F9')
  assert.equal(shortcuts.acceleratorFromKeys(press('NumpadAdd')), 'numadd')
  assert.equal(shortcuts.acceleratorFromKeys(press('Numpad7', { altKey: true })), 'Alt+num7')
  // Pas encore fini (seulement Ctrl enfoncé), ou gênerait la frappe de tout le PC.
  assert.equal(shortcuts.acceleratorFromKeys(press('ControlLeft', { ctrlKey: true })), null)
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyA')), null)
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyA', { shiftKey: true })), null, 'Maj + lettre = une majuscule')
  assert.equal(shortcuts.acceleratorFromKeys(press('Space')), null)
  assert.equal(shortcuts.acceleratorFromKeys(press('Backquote', { ctrlKey: true })), null, 'touche dont le nom change avec le clavier')
})

// Étape 547 (audit) : sur un clavier AZERTY, la touche A (position Q du QWERTY) s'enregistrait « Q », et M (position
// `Semicolon`) pas du tout ; Windows, lui, réserve la LETTRE. La disposition du clavier donne la lettre ; sans elle,
// la position, comme avant.
test('étape 547 : clavier AZERTY — la lettre de la touche, pas sa position QWERTY', () => {
  const azerty = { KeyQ: 'a', KeyA: 'q', KeyW: 'z', KeyZ: 'w', Semicolon: 'm', KeyM: ',', Digit1: '&' }
  const layout = (code) => azerty[code]
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyQ', { ctrlKey: true, altKey: true }), layout), 'Control+Alt+A')
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyW', { ctrlKey: true, altKey: true }), layout), 'Control+Alt+Z')
  assert.equal(shortcuts.acceleratorFromKeys(press('Semicolon', { ctrlKey: true, altKey: true }), layout), 'Control+Alt+M')
  // Les chiffres restent ceux de la rangée du haut (la touche « & / 1 » est bien le 1 pour Windows).
  assert.equal(shortcuts.acceleratorFromKeys(press('Digit1', { metaKey: true }), layout), 'Super+1')
  // Une lettre seule reste refusée, quelle que soit la disposition.
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyQ'), layout), null)
  // Sans disposition connue : la position, comme avant.
  assert.equal(shortcuts.acceleratorFromKeys(press('KeyQ', { ctrlKey: true, altKey: true })), 'Control+Alt+Q')
  // Le raccourci enregistré se relit sans changer.
  assert.equal(shortcuts.parseAccelerator('Control+Alt+M'), 'Control+Alt+M')  // L'enregistreur d'Options ET l'écran de Jaris (raccourci au premier plan) passent la disposition du clavier.
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  assert.match(read('src/components/ShortcutRecorder.tsx'), /acceleratorFromKeys\(event\.nativeEvent, keyboardLayout\)/)
  assert.match(read('src/App.tsx'), /acceleratorFromKeys\(event, keyboardLayout\)/)
})

test('raccourci relu ou reçu de l’écran : remis en forme, ou refusé', () => {
  assert.equal(shortcuts.parseAccelerator('Shift+Control+E'), 'Control+Shift+E')
  assert.equal(shortcuts.parseAccelerator('numadd'), 'numadd')
  for (const bad of ['E', 'Shift+E', 'Control+Control+E', 'Ctrl+E', 'Control+é', '', 'Control+', 42, null, 'Control+E;rm -rf']) {
    assert.equal(shortcuts.parseAccelerator(bad), null, String(bad))
  }
})

test('raccourci affiché lisiblement, dans la langue de Jaris', () => {
  const fr = { ctrl: 'Ctrl', shift: 'Maj', numpad: 'pavé num.', space: 'Espace' }
  assert.equal(shortcuts.shortcutLabel('Control+Shift+E', fr), 'Ctrl+Maj+E')
  assert.equal(shortcuts.shortcutLabel('Super+numadd', fr), 'Win++ (pavé num.)')
  assert.equal(shortcuts.shortcutLabel('Control+Alt+J', { ...fr, ctrl: 'Strg' }), 'Strg+Alt+J')
})

test('« Parler à Jaris » : + du pavé numérique par défaut, réglable, retirable ; « Montrer » : aucun au départ', () => {
  // Léo : « enlève la ligne Touche + du pavé numérique, on a mis Parler à Jaris » ; par défaut : « + du pavé numérique ».
  assert.equal(shortcuts.effectiveTalkShortcut({}), 'numadd')
  assert.equal(shortcuts.effectiveTalkShortcut(null), 'numadd')
  assert.equal(shortcuts.effectiveTalkShortcut({ talkShortcut: 'Alt+F2' }), 'Alt+F2')
  assert.equal(shortcuts.effectiveTalkShortcut({ talkShortcut: null }), null)
  // L'ancienne ligne « touche + » décochée : pas de raccourci tant que rien n'est choisi.
  assert.equal(shortcuts.effectiveTalkShortcut({ activationKeyEnabled: false }), null)
  assert.equal(shortcuts.effectiveTalkShortcut({ activationKeyEnabled: false, talkShortcut: 'Alt+F2' }), 'Alt+F2')
  assert.equal(shortcuts.effectiveShowShortcut({}), null, 'choix de Léo : pas de raccourci par défaut')
  assert.equal(shortcuts.effectiveShowShortcut({ showShortcut: 'Control+Shift+E' }), 'Control+Shift+E')
  assert.equal(shortcuts.effectiveShowShortcut({ showShortcut: 'E' }), null, 'un profil abîmé ne réserve rien')
})

const loop = (cx, cy, rx, ry, n = 40) => Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * 2 * Math.PI) * rx, cy + Math.sin((i / n) * 2 * Math.PI) * ry])

test('zone entourée : la boîte de la trace, marge comprise, en pixels réels de la capture', () => {
  // Écran de 1280×800 points, capture de 2560×1600 pixels (échelle 200 %).
  const rect = circle.cropRect(loop(400, 300, 100, 50), { width: 1280, height: 800 }, { width: 2560, height: 1600 })
  assert.deepEqual(rect, { x: (300 - 8) * 2, y: (250 - 8) * 2, width: (200 + 16) * 2, height: (100 + 16) * 2 })
  // Gardée dans l'image, même tracée contre le bord.
  assert.deepEqual(circle.cropRect(loop(20, 20, 40, 40), { width: 100, height: 100 }, { width: 100, height: 100 }), { x: 0, y: 0, width: 68, height: 68 })
  // Un clic ou un trait minuscule n'est pas une zone.
  assert.equal(circle.cropRect([[10, 10], [12, 11], [11, 12]], { width: 100, height: 100 }, { width: 100, height: 100 }), null)
  assert.equal(circle.traceBox([[1, 1]]), null)
  assert.equal(circle.cropRect(loop(50, 50, 30, 30), { width: 0, height: 100 }, { width: 100, height: 100 }), null)
})

// --- L'écran figé côté main, avec un faux Electron qui reproduit le cycle d'une vraie fenêtre.
function fakeElectron() {
  const state = { windows: [], crops: [], resized: [], cursor: { x: 1500, y: 300 } }
  class FakeImage {
    constructor(width, height, label = 'capture') {
      this.size = { width, height }
      this.label = label
    }
    getSize() { return this.size }
    isEmpty() { return false }
    toJPEG() { return Buffer.from(`jpeg:${this.label}`) }
    toPNG() { return Buffer.from(`png:${this.label}`) }
    crop(rect) {
      state.crops.push(rect)
      return new FakeImage(rect.width, rect.height, `zone ${rect.x},${rect.y},${rect.width}x${rect.height}`)
    }
    resize(options) {
      state.resized.push(options)
      return new FakeImage(options.width, Math.round((this.size.height * options.width) / this.size.width), `${this.label} réduite`)
    }
  }
  let nextId = 1
  class FakeWindow {
    constructor(options) {
      this.options = options
      this.handlers = {}
      this.destroyed = false
      this.shown = false
      this.webContents = { id: nextId++ }
      state.windows.push(this)
    }
    once(event, fn) { this.on(event, fn) }
    on(event, fn) { (this.handlers[event] ??= []).push(fn) }
    emit(event) { for (const fn of this.handlers[event] ?? []) fn() }
    setAlwaysOnTop(_on, level) { this.level = level }
    setContentProtection(on) { this.protected = on }
    setBounds(bounds) { this.bounds = bounds }
    loadURL(url) { this.url = url; setTimeout(() => this.emit('ready-to-show'), 0) }
    loadFile(file, options) { this.url = `${file}?mode=${options.query.mode}`; setTimeout(() => this.emit('ready-to-show'), 0) }
    show() { this.shown = true }
    focus() {}
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1280, height: 800 }, size: { width: 1280, height: 800 }, scaleFactor: 2 },
    { id: 2, bounds: { x: 1280, y: 0, width: 1920, height: 1080 }, size: { width: 1920, height: 1080 }, scaleFactor: 1 }
  ]
  const electron = {
    app: { isPackaged: true },
    BrowserWindow: FakeWindow,
    screen: {
      getCursorScreenPoint: () => state.cursor,
      getDisplayNearestPoint: (point) => displays.find((d) => point.x >= d.bounds.x && point.x < d.bounds.x + d.bounds.width) ?? displays[0]
    },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        state.asked = thumbnailSize
        return displays.map((d) => ({ display_id: String(d.id), thumbnail: new FakeImage(thumbnailSize.width, thumbnailSize.height, `écran ${d.id}`) }))
      }
    }
  }
  return { state, electron }
}

function loadCapture() {
  const fake = fakeElectron()
  // Le main compilé (CommonJS) connaît __dirname ; le module chargé ici tourne dans le realm du test.
  globalThis.__dirname ??= '/jaris/out/main'
  const capture = loadTsModule('electron/services/circleCapture.ts', {
    electron: fake.electron,
    path: { join: (...parts) => parts.join('/') },
    '../../shared/circle': circle,
    '../../shared/i18n': { t: (key) => key }
  })
  return { ...fake, capture }
}

/** Jusqu'à ce que la fenêtre attendue soit affichée (capture asynchrone, page chargée) — jamais un délai fixe. */
async function shown(state, index) {
  for (let i = 0; i < 400 && !state.windows[index]?.shown; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(state.windows[index]?.shown, `fenêtre ${index} jamais affichée`)
}

test('écran figé : capture de l’écran sous la souris en pixels réels, fenêtre au-dessus de tout sur cet écran', async () => {
  const { state, capture } = loadCapture()
  const done = capture.startCircleCapture()
  await shown(state, 0)
  const win = state.windows[0]
  assert.deepEqual(state.asked, { width: 1920, height: 1080 }, 'l’écran de droite, celui de la souris')
  assert.deepEqual([win.options.x, win.options.width, win.options.height], [1280, 1920, 1080])
  assert.equal(win.level, 'screen-saver')
  assert.equal(win.protected, true, 'jamais dans une capture d’écran')
  assert.match(win.url, /mode=circle/)
  assert.equal(win.shown, true)
  // Seule la fenêtre de l'écran figé reçoit l'image et peut répondre.
  assert.equal(capture.circleFrameFor(999), null)
  assert.equal(capture.circleFrameFor(win.webContents.id), `data:image/jpeg;base64,${Buffer.from('jpeg:écran 2').toString('base64')}`)
  assert.equal(capture.circleCaptureOpen(), true)
  capture.circleDone(999, loop(500, 400, 100, 60), { width: 1920, height: 1080 })
  assert.equal(capture.circleCaptureOpen(), true, 'une autre fenêtre ne termine rien')
  capture.circleDone(win.webContents.id, loop(500, 400, 100, 60), { width: 1920, height: 1080 })
  const result = await done
  assert.deepEqual(state.crops, [{ x: 392, y: 332, width: 216, height: 136 }], 'découpée dans la capture d’origine, marge comprise')
  assert.equal(result.base64, Buffer.from('png:zone 392,332,216x136').toString('base64'))
  assert.equal(result.dataUrl, `data:image/png;base64,${result.base64}`)
  assert.equal(win.destroyed, true)
  assert.equal(capture.circleCaptureOpen(), false)
})

test('écran figé : un trait raté laisse recommencer ; Échap, clic droit ou quitter la fenêtre annulent', async () => {
  const { state, capture } = loadCapture()
  state.cursor = { x: 10, y: 10 }
  let done = capture.startCircleCapture()
  await shown(state, 0)
  let win = state.windows[0]
  capture.circleDone(win.webContents.id, [[10, 10], [11, 12], [12, 10]], { width: 1280, height: 800 })
  assert.equal(win.destroyed, false, 'un clic n’est pas une zone : on recommence')
  capture.circleCancel(win.webContents.id)
  assert.equal(await done, null)
  assert.equal(win.destroyed, true)
  // Alt+Tab : la fenêtre perd le focus, l'écran figé ne reste jamais ouvert derrière.
  done = capture.startCircleCapture()
  await shown(state, 1)
  win = state.windows[1]
  win.emit('blur')
  assert.equal(await done, null)
  assert.equal(win.destroyed, true)
  // Une seconde pression du raccourci pendant l'écran figé n'en ouvre pas un autre.
  done = capture.startCircleCapture()
  await shown(state, 2)
  assert.equal(await capture.startCircleCapture(), null)
  assert.equal(state.windows.length, 3)
  capture.circleCancel(state.windows[2].webContents.id)
  await done
})

// Étape 545 (audit) : deux pressions pendant la capture (avant que la fenêtre existe) ouvraient deux écrans figés ;
// le premier restait orphelin, noir, au-dessus de tout, et plus rien ne le fermait.
test('étape 545 : deux pressions rapprochées pendant la capture n’ouvrent qu’un seul écran figé, qui se ferme', async () => {
  const { state, capture } = loadCapture()
  state.cursor = { x: 10, y: 10 }
  const first = capture.startCircleCapture()
  // Pendant la capture (asynchrone) : déjà « ouvert », une seconde pression ne fait rien.
  assert.equal(capture.circleCaptureOpen(), true)
  assert.equal(await capture.startCircleCapture(), null)
  await shown(state, 0)
  assert.equal(state.windows.length, 1, 'une seule fenêtre')
  state.windows[0].emit('blur')
  assert.equal(await first, null)
  assert.equal(capture.circleCaptureOpen(), false)
  // Une capture qui échoue ne bloque pas les suivantes.
  const failing = loadCapture()
  failing.electron.desktopCapturer.getSources = async () => []
  await assert.rejects(failing.capture.startCircleCapture())
  assert.equal(failing.capture.circleCaptureOpen(), false)
})

// Un écran figé fermé par sa propre fenêtre ne ferme jamais celui d'une autre session ouverte ensuite.
test('étape 545 : la fermeture tardive d’une ancienne fenêtre ne ferme pas l’écran figé suivant', async () => {
  const { state, capture } = loadCapture()
  state.cursor = { x: 10, y: 10 }
  const first = capture.startCircleCapture()
  await shown(state, 0)
  const old = state.windows[0]
  capture.circleCancel(old.webContents.id)
  assert.equal(await first, null)
  const second = capture.startCircleCapture()
  await shown(state, 1)
  // Le « blur » de l'ancienne fenêtre arrive en retard (setTimeout 0) : il ne doit rien fermer.
  old.emit('blur')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(state.windows[1].destroyed, false)
  assert.equal(capture.circleCaptureOpen(), true)
  capture.circleCancel(state.windows[1].webContents.id)
  assert.equal(await second, null)
})

test('écran figé : une grande zone est réduite à la largeur lue par le modèle de vision', async () => {
  const { state, capture } = loadCapture()
  state.cursor = { x: 10, y: 10 }
  const done = capture.startCircleCapture()
  await shown(state, 0)
  capture.circleDone(state.windows[0].webContents.id, loop(640, 400, 600, 380), { width: 1280, height: 800 })
  await done
  assert.equal(state.crops[0].width, 2432)
  assert.deepEqual(state.resized, [{ width: circle.CIRCLE_MAX_WIDTH, quality: 'best' }])
})
