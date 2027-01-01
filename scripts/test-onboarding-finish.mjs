import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

/**
 * Fin de la configuration (bouton « Continuer » de « Configuration terminée ») : la fenêtre de Jaris DISPARAISSAIT
 * et il ne restait que la petite pastille du widget en haut de l'écran — un nouvel utilisateur croyait que
 * l'application s'était fermée, au moment précis où il voulait commencer. Même règle qu'au démarrage normal
 * (étape 295) : la fenêtre reste ouverte, le widget est seulement préparé, caché, pour prendre le relais quand on
 * la réduit ou qu'on passe sur une autre application.
 *
 * Pas de Windows ni de vraie fenêtre Electron ici : on exécute le VRAI code de main.ts (le gestionnaire de fin de
 * configuration, le handler 'minimize' de la fenêtre, showFullWindow, showWidgetWindow…) avec de fausses
 * fenêtres qui retiennent ce qu'on leur a demandé.
 */
const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** Une fonction de premier niveau de main.ts, jusqu'à son accolade fermante en colonne 0. */
function topLevelFunction(name) {
  const start = main.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `${name} introuvable dans main.ts`)
  return main.slice(start, main.indexOf('\n}\n', start) + 2)
}

/** Un handler posé sur la fenêtre principale dans createFullWindow (`win.on('minimize', ...)`). */
function fullWindowHandler(event) {
  const create = main.indexOf('function createFullWindow(')
  const start = main.indexOf(`  win.on('${event}', () => {`, create)
  assert.ok(create >= 0 && start >= 0, `handler '${event}' de la fenêtre principale introuvable`)
  return main.slice(start, main.indexOf('\n  })\n', start) + 5)
}

function onboardingHandler() {
  const start = main.indexOf('  ipcMain.on(IPC_CHANNELS.onboardingFinished,')
  assert.ok(start >= 0, 'gestionnaire de fin de configuration introuvable')
  return main.slice(start, main.indexOf('\n  })\n', start) + 5)
}

function fakeWindow(name, { visible = false, focused = false } = {}) {
  const win = {
    name,
    visible,
    focused,
    calls: [],
    handlers: {},
    isDestroyed: () => false,
    isVisible: () => win.visible,
    isMinimized: () => false,
    show() { win.calls.push('show'); win.visible = true; win.focused = true },
    showInactive() { win.calls.push('showInactive'); win.visible = true },
    hide() { win.calls.push('hide'); win.visible = false; win.focused = false },
    focus() { win.calls.push('focus'); win.focused = true },
    restore() { win.calls.push('restore') },
    moveTop() { win.calls.push('moveTop') },
    setAlwaysOnTop() {},
    isFocused: () => win.focused,
    on(event, handler) { win.handlers[event] = handler },
    sent: [],
    webContents: { send: (channel) => win.sent.push(channel), invalidate() {} }
  }
  return win
}

/**
 * Premier lancement, juste avant le clic sur « Continuer » : la fenêtre de configuration est affichée et a le focus,
 * le widget n'existe pas encore (il n'est créé au démarrage que si la configuration était déjà faite), et aucun écran
 * de démarrage ne retient l'affichage (`startupRevealed` vaut vrai au premier lancement).
 */
function firstLaunch() {
  const timers = []
  const createdWidgets = []
  const ipcHandlers = {}
  const fullWindow = fakeWindow('principale', { visible: true, focused: true })
  const context = {
    setTimeout: (fn) => { timers.push(fn); return timers.length },
    clearTimeout: () => {},
    ipcMain: { on: (channel, handler) => { ipcHandlers[channel] = handler } },
    IPC_CHANNELS: { onboardingFinished: 'onboarding-finished', widgetMode: 'widget-mode', focusChatInput: 'focus-chat-input' },
    onboardingDone: false,
    startupRevealed: true,
    quitting: false,
    optionsOpen: false,
    activeMode: 'voice',
    lastEmotion: 'idle',
    displayedWidgetMode: 'voice',
    pilotTasks: 0,
    pilotBorrowing: false,
    fullWindow,
    widgetWindow: null,
    splashWindow: null,
    createWidgetWindow: () => {
      const widget = fakeWindow('widget')
      createdWidgets.push(widget)
      return widget
    },
    createFullWindow: () => { throw new Error('la fenêtre principale ne doit jamais être recréée') },
    positionWidgetWindow: () => {},
    stopChatPointerWatch: () => {},
    startChatPointerWatch: () => {},
    applyPilotWidgetGuard: () => {},
    applyListeningForActiveMode: () => {}
  }
  const source = [
    ...['showFullWindow', 'hasWidgetToShow', 'modeWithoutWidget', 'currentWidgetMode', 'fullWindowInFront', 'showWidgetWindow', 'openChatWidgetBar'].map(topLevelFunction),
    // Les handlers de la fenêtre sont posés sur la fausse fenêtre principale, comme createFullWindow le fait.
    'const win = fullWindow',
    fullWindowHandler('minimize'),
    onboardingHandler()
  ].join('\n')
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context)
  return {
    context,
    fullWindow,
    createdWidgets,
    finishOnboarding: () => ipcHandlers['onboarding-finished'](),
    /** Les minuteurs en attente, y compris ceux qu'ils programment eux-mêmes (vérification 400 ms plus tard). */
    flushTimers: () => { while (timers.length) timers.shift()() }
  }
}

test('« Continuer » ne cache plus la fenêtre : elle reste ouverte et au premier plan', () => {
  const s = firstLaunch()
  s.finishOnboarding()
  assert.equal(s.context.onboardingDone, true)
  assert.equal(s.fullWindow.visible, true, 'la fenêtre de Jaris a disparu à la fin de la configuration')
  assert.ok(!s.fullWindow.calls.includes('hide'), `la fenêtre a été cachée (${s.fullWindow.calls.join(', ')})`)
  assert.equal(s.fullWindow.focused, true, 'la fenêtre doit rester au premier plan')
  s.flushTimers()
  assert.equal(s.fullWindow.visible, true, 'la fenêtre ne doit pas se cacher un peu plus tard non plus')
})

// Le widget doit exister même caché : c'est lui qui porte le lecteur audio des réponses parlées (App.tsx), y compris
// quand on parle à Jaris depuis la grande fenêtre — sans lui, les premières réponses vocales seraient muettes.
test('le widget est préparé, caché, et une seule fois', () => {
  const s = firstLaunch()
  s.finishOnboarding()
  assert.equal(s.createdWidgets.length, 1, 'le widget doit exister après la configuration')
  assert.equal(s.context.widgetWindow, s.createdWidgets[0])
  const widget = s.createdWidgets[0]
  assert.equal(widget.visible, false, `le widget ne doit pas s'afficher par-dessus la fenêtre (${widget.calls.join(', ')})`)
  // Un second signal (double clic sur « Continuer ») ne fabrique pas un deuxième widget.
  s.finishOnboarding()
  assert.equal(s.createdWidgets.length, 1)
})

test('dès la fin de la configuration, réduire la fenêtre montre aussi le widget', () => {
  const s = firstLaunch()
  s.finishOnboarding()
  s.fullWindow.handlers.minimize()
  assert.equal(s.fullWindow.visible, false)
  assert.equal(s.createdWidgets[0].visible, true)
})

// Étape 622 (un utilisateur à deux écrans : « j'aimerais pouvoir laisser la fenêtre de chat de Jaris ouverte lorsque je
// clique sur une autre fenêtre ») : rien dans la fenêtre ne réagit plus à la perte de focus.
test('cliquer sur une autre application laisse la fenêtre de Jaris ouverte', () => {
  const create = topLevelFunction('createFullWindow')
  assert.doesNotMatch(create, /\.on\('blur'/, 'la fenêtre se replierait de nouveau quand on clique ailleurs')
  assert.match(create, /\.on\('minimize'/, 'seul « Réduire » la remplace par le widget')
})

test('« + » en Chat, Jaris ouvert derrière une autre application : il passe devant, prêt à écrire, sans widget en plus', () => {
  const s = firstLaunch()
  s.finishOnboarding()
  s.context.activeMode = 'chat'
  s.fullWindow.focused = false
  s.context.openChatWidgetBar()
  assert.equal(s.fullWindow.focused, true, '« + » ne faisait rien : la fenêtre est restée derrière')
  assert.deepEqual(s.fullWindow.sent, ['focus-chat-input'], 'le curseur doit aller dans le champ du Chat')
  assert.equal(s.createdWidgets[0].visible, false, 'jamais les deux à la fois')
})

test('« + » en Chat pendant les Options : Jaris passe devant, les Options restent ouvertes', () => {
  const s = firstLaunch()
  s.finishOnboarding()
  Object.assign(s.context, { activeMode: 'chat', optionsOpen: true })
  s.fullWindow.focused = false
  s.context.openChatWidgetBar()
  assert.equal(s.fullWindow.focused, true)
  assert.deepEqual(s.fullWindow.sent, [], 'écrire dans le Chat fermerait les Options')
})

test('« + » en Chat, Jaris réduit : la barre du widget s’ouvre, comme avant', () => {
  const s = firstLaunch()
  s.finishOnboarding()
  s.context.activeMode = 'chat'
  s.fullWindow.handlers.minimize()
  s.context.openChatWidgetBar()
  assert.equal(s.fullWindow.visible, false)
  assert.equal(s.createdWidgets[0].visible, true)
  assert.equal(s.context.displayedWidgetMode, 'chat')
})

// Ouverte ne veut plus dire vue : ce qui ne s'affiche que dans la fenêtre doit passer par une notification de Windows
// quand elle est derrière une autre application.
test('une fenêtre ouverte mais derrière une autre ne compte pas comme « devant »', () => {
  const s = firstLaunch()
  assert.equal(s.context.fullWindowInFront(), true)
  s.fullWindow.focused = false
  assert.equal(s.context.fullWindowInFront(), false)
  assert.match(main, /bannerVisible: fullWindowInFront,/, 'mise à jour annoncée seulement dans une fenêtre cachée')
  assert.match(topLevelFunction('reportWakeUnavailable'), /if \(fullWindowInFront\(\)\) return/, 'raison d’une écoute impossible invisible')
})
