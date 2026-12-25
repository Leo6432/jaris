import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 328 : garde-fous du processus principal (main.ts), trouvés par une relecture complète.
 * - Un fichier glissé sur une fenêtre remplaçait toute l'interface ; un lien partait au système quel que soit son
 *   protocole.
 * - La touche + du pavé numérique était retirée à toutes les applications, même décochée dans Options.
 * - « Ouvrir le dossier » d'une application ouvrait n'importe quel chemin reçu de l'écran.
 * - Options réécrivait tout le profil avec une copie prise à son ouverture.
 */

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const main = read('electron/main.ts')
const { isSameDocument, isWebUrl } = loadTsModule('electron/services/navigationGuard.ts')

test('seules les adresses web s’ouvrent dans le navigateur', () => {
  for (const url of ['https://github.com/login/device', 'http://localhost:3000/']) assert.equal(isWebUrl(url), true, url)
  for (const url of ['file:///C:/Windows/System32/calc.exe', 'ms-settings:privacy', 'javascript:alert(1)', 'mailto:a@b.c', 'pas une adresse', '']) {
    assert.equal(isWebUrl(url), false, url)
  }
})

test('seule la page déjà ouverte (ou son ancre) peut être rechargée dans une fenêtre', () => {
  const page = 'file:///C:/Program%20Files/Jaris/resources/app.asar/out/renderer/index.html?mode=full'
  assert.equal(isSameDocument(`${page}#options`, page), true)
  assert.equal(isSameDocument(page, page), true)
  assert.equal(isSameDocument('file:///C:/Users/leo/Documents/facture.pdf', page), false, 'un fichier glissé ne remplace pas Jaris')
  assert.equal(isSameDocument('https://example.com/', page), false)
  assert.equal(isSameDocument('pas une adresse', page), false)
})

test('toutes les fenêtres passent par la même garde, et plus aucune n’ouvre un lien sans contrôle', () => {
  const guardAt = main.indexOf("app.on('web-contents-created'")
  assert.ok(guardAt > -1, 'garde absente')
  assert.ok(guardAt < main.indexOf('\napp.whenReady().then('), 'posée avant la création de la première fenêtre')
  const guard = main.slice(guardAt, main.indexOf('\n})\n', guardAt))
  assert.match(guard, /will-navigate[\s\S]*isSameDocument[\s\S]*event\.preventDefault\(\)/)
  // Étape 337 : jamais pour une page de recherche cachée (webSearch.ts), même une adresse web.
  // Étape 561 : ni pour la page d'une application vérifiée en cachette (appRuntimeCheck.ts) — qui ne navigue jamais.
  assert.match(guard, /setWindowOpenHandler[\s\S]*if \(!isSearchContents\(contents\.id\) && !isAppCheckContents\(contents\.id\) && isWebUrl\(url\)\) openOutsideOrNotify\(url\)[\s\S]*action: 'deny'/)
  assert.match(guard, /will-navigate[\s\S]*?if \(isAppCheckContents\(contents\.id\)\) \{\s*event\.preventDefault\(\)\s*return\s*\}/)
  assert.equal(main.match(/setWindowOpenHandler/g).length, 1, 'un seul gestionnaire, celui de la garde')
  assert.doesNotMatch(main, /(?:shell\.openExternal|openOutside\w*)\(details\.url\)/)
})

test('la touche + n’est réservée que si elle est activée, et jamais quand Jaris a le focus', () => {
  const sync = main.slice(main.indexOf('function syncWakeShortcut('), main.indexOf('function syncShowShortcut('))
  // Étape 542 : la liste suit les réglages (touche +, raccourci « Parler à Jaris » choisi), rendue pendant l'enregistrement.
  assert.match(sync, /BrowserWindow\.getFocusedWindow\(\) === null && !shortcutsPaused \? wantedWakeAccelerators : \[\]/)
  assert.match(sync, /globalShortcut\.unregister\(accelerator\)/)
  const apply = main.slice(main.indexOf('function applyShortcutSettings('), main.indexOf('function setShortcutsPaused('))
  // Étape 542 : un seul raccourci d'écoute, « Parler à Jaris » (+ du pavé par défaut), une seule règle partagée.
  assert.match(apply, /const talk = effectiveTalkShortcut\(profile\)\n\s*wantedWakeAccelerators = talk \? \[talk\] : \[\]/)
  const code = main.split('\n').filter((line) => !/^\s*(\*|\/\/)/.test(line)).join('\n')
  // Trois endroits seulement : l'écoute (sous condition), « Montrer à Jaris », et l'essai d'un raccourci aussitôt rendu.
  assert.equal(code.match(/globalShortcut\.register\(/g).length, 3)
  const probe = main.slice(main.indexOf('function shortcutAvailable('), main.indexOf('async function setShortcut('))
  assert.match(probe, /globalShortcut\.register\(accelerator, \(\) => \{\}\)\) return false\n\s*globalShortcut\.unregister\(accelerator\)/)
  assert.match(main, /app\.on\('browser-window-focus', syncWakeShortcutSoon\)/)
  assert.match(main, /app\.on\('browser-window-blur', syncWakeShortcutSoon\)/)
  assert.match(main, /readProfileAtStartup\(\)\n\s*if \(profile === undefined\) return\n\s*applyProfileSettings\(profile \?\? null\)/)
  for (const channel of ['IPC_CHANNELS.saveProfile,', 'IPC_CHANNELS.patchProfile,']) {
    const at = main.indexOf(channel)
    assert.ok(at > -1, channel)
    assert.match(main.slice(at, at + 400), /applyProfileSettings\(/, `${channel} remet les raccourcis à jour`)
  }
  const profileSettings = main.slice(main.indexOf('function applyProfileSettings('), main.indexOf('function applyShortcutSettings('))
  assert.match(profileSettings, /applyShortcutSettings\(profile\)/)
})

// Étape 545 (Léo : « choisir le thème dans les paramètres, par défaut celui du système, ne le demande PAS au début »).
test('étape 545 : le thème du profil est appliqué à toutes les fenêtres, Système par défaut et pour toute valeur inconnue', () => {
  const theme = main.slice(main.indexOf('function applyThemeSetting('), main.indexOf('function applyProfileSettings('))
  assert.match(theme, /profile\?\.theme === 'light' \|\| profile\?\.theme === 'dark' \? profile\.theme : 'system'/)
  assert.match(theme, /nativeTheme\.themeSource = wanted/)
  const profileSettings = main.slice(main.indexOf('function applyProfileSettings('), main.indexOf('function applyShortcutSettings('))
  assert.match(profileSettings, /applyThemeSetting\(profile\)/)
  // Appliqué AVANT la création des fenêtres (sinon un éclair du thème de Windows au démarrage).
  const startup = main.indexOf('applyProfileSettings(profile ?? null)')
  assert.ok(startup > -1 && startup < main.indexOf('fullWindow = createFullWindow(!onboardingDone)'), 'thème appliqué avant la fenêtre')
  assert.ok(startup < main.indexOf('splashWindow = createSplashWindow()'), 'thème appliqué avant l’écran de démarrage')
  // Le fond natif suit un changement de thème (choisi dans Options ou changé dans Windows).
  const updated = main.slice(main.indexOf("nativeTheme.on('updated'"), main.indexOf("nativeTheme.on('updated'") + 500)
  assert.match(updated, /fullWindow\.setBackgroundColor\(nativeTheme\.shouldUseDarkColors/)
})

test('« Ouvrir le dossier » n’ouvre que le dossier d’une application générée', () => {
  const at = main.indexOf('IPC_CHANNELS.openGeneratedApp,')
  assert.match(main.slice(at, at + 400), /shell\.openPath\(path \? assertGeneratedAppDir\(path\) : getGeneratedAppsDir\(\)\)/)
})

test('Options n’envoie que les champs changés, jamais une copie entière du profil', () => {
  const options = read('src/components/OptionsMenu.tsx')
  assert.doesNotMatch(options, /saveProfile\(/, 'plus aucune réécriture du profil entier depuis Options')
  assert.match(options, /window\.jaris\.patchProfile\(change\)/)
})

// Étape 547 (audit) : tâches planifiées côté main.
test('étape 547 : clic sur la notification d’une tâche = vrai changement de conversation ; résultat relu s’il est affiché ; pause pendant « Déplacer »', () => {
  const forget = main.slice(main.indexOf('function forgetConversationContext('), main.indexOf('function forgetConversationContext(') + 200)
  assert.match(forget, /chatSession\.reset\(\)\n\s*pipeline\?\.clearHistory\(\)/)
  const switchAt = main.indexOf('const switchConversation = async')
  assert.match(main.slice(switchAt, switchAt + 200), /forgetConversationContext\(\)/)
  const notifyAt = main.indexOf("notification.on('click'")
  assert.match(main.slice(notifyAt, notifyAt + 700), /setActiveConversation\(conversationId\)\.then\(forgetConversationContext\)/)
  const writeAt = main.indexOf('writeResult: async (task, reply)')
  assert.match(main.slice(writeAt, writeAt + 600), /chatSession\.reloadIfShowing\(id\)/)
  const blocked = main.indexOf('setEnginesBlocked(true)')
  assert.match(main.slice(blocked, blocked + 300), /pauseScheduledTasks\(true\)/)
  const unblocked = main.indexOf('setEnginesBlocked(false)')
  assert.match(main.slice(unblocked, unblocked + 100), /pauseScheduledTasks\(false\)/)
})

// Étape 548 : « Lire à voix haute » — le texte venu de l'écran est revérifié ; ni code, ni mise en forme lus à voix haute.
test('étape 548 : la lecture à voix haute revérifie le texte, retire le code et la mise en forme, plafonne la longueur', () => {
  const at = main.indexOf('IPC_CHANNELS.readAloud,')
  assert.ok(at > -1)
  const handler = main.slice(at, at + 700)
  assert.match(handler, /typeof text !== 'string' \|\| !text\.trim\(\)\) throw new Error\(t\('chat\.readAloud\.empty'\)\)/)
  assert.match(handler, /stripMarkdownForVoice\(text\.replace\(\/```/)
  assert.match(handler, /\.slice\(0, READ_ALOUD_MAX_CHARS\)/)
  assert.match(handler, /synthesizeSpeech\(spoken\)/)
})

// Étape 550 (Léo : « pas un bouton image et un autre PDF, juste image et fichiers » ; un PDF glissé sur le widget était
// refusé) : un sélecteur pour les deux, et un document déposé lu depuis ses octets — revérifiés ici.
test('étape 550 : « Image ou fichier » — un sélecteur, garde dialogOpen ; un document déposé revérifié par le main', () => {
  const pick = main.slice(main.indexOf('IPC_CHANNELS.pickChatFile,'), main.indexOf('IPC_CHANNELS.readChatDocument,'))
  assert.match(pick, /dialogOpen = true[\s\S]*finally \{\s*dialogOpen = false/)
  assert.match(pick, /extensions: \[\.\.\.Object\.keys\(IMAGE_TYPES_BY_EXTENSION\), \.\.\.DOCUMENT_EXTENSIONS\]/)
  assert.match(pick, /if \(isDocumentName\(chosen\)\) return \{ kind: 'document', document: rememberDocument\(await extractDocumentText\(chosen\)\) \}/)
  const read = main.slice(main.indexOf('IPC_CHANNELS.readChatDocument,'), main.indexOf('IPC_CHANNELS.readChatDocument,') + 600)
  assert.match(read, /typeof name !== 'string' \|\| !\(bytes instanceof ArrayBuffer \|\| ArrayBuffer\.isView\(bytes\)\)\) throw/)
  assert.match(read, /rememberDocument\(await extractDocumentFromBytes\(name, buffer\)\)/)
  assert.ok(!main.includes('pickChatDocument'), 'l’ancien sélecteur de documents seuls a disparu')
})

// Étape 554 (CodeQL « Insecure temporary file ») : la voix dictée (ou envoyée du téléphone) n'est jamais écrite à un
// nom prévisible dans le dossier temporaire partagé, ni dans un fichier déjà là.
test('étape 554 : la dictée passe par un dossier temporaire privé, créé exprès et effacé en entier', () => {
  const start = main.indexOf('async function transcribeWav')
  const body = main.slice(start, main.indexOf('\n}\n', start))
  assert.match(body, /const dir = await mkdtemp\(join\(tmpdir\(\), 'jaris-dictee-'\)\)/)
  assert.match(body, /writeFile\(path, wav, \{ flag: 'wx', mode: 0o600 \}\)/)
  assert.match(body, /finally \{\s*await rm\(dir, \{ recursive: true, force: true \}\)/)
  assert.doesNotMatch(body, /join\(tmpdir\(\), `jaris-dictee-\$\{randomUUID\(\)\}\.wav`\)/)
})

test('étape 554 : une note du Bloc-notes s’écrit dans un dossier temporaire privé, jamais dans « jaris-notes » partagé', () => {
  const notepad = read('electron/services/notepad.ts')
  assert.match(notepad, /const directory = await mkdtemp\(join\(tmpdir\(\), 'jaris-note-'\)\)/)
  assert.match(notepad, /flag: 'wx', mode: 0o600/)
  assert.doesNotMatch(notepad, /'jaris-notes'/)
})

test('étape 564 : l’écran des modèles réinstalle Ollama manquant, APRÈS avoir tenté de démarrer celui de Windows', () => {
  const at = main.indexOf('ipcMain.handle(IPC_CHANNELS.runQuickSetup')
  assert.ok(at > -1, 'handler absent')
  // Étape 566 : le handler rapporte l'échec puis délègue à prepareModels (juste en dessous).
  assert.match(main.slice(at, at + 1500), /try \{\s*return await prepareModels\(onLine, event\)\s*\} catch \(err\) \{\s*reportSetupFailure\('models'/)
  const helper = main.indexOf('async function prepareModels(', at)
  const handler = main.slice(helper, main.indexOf('\n  }\n', helper))
  const running = handler.indexOf('await ensureOllamaRunning(onLine)')
  const installed = handler.indexOf('await ensureOllamaInstalled(onLine)')
  assert.ok(running > -1 && installed > -1, 'les deux étapes doivent être là')
  assert.ok(running < installed, 'un Ollama de Windows éteint est relancé, jamais remplacé par 1,7 Go de téléchargement')
  assert.ok(installed < handler.indexOf('runQuickSetup('), 'Ollama installé avant de choisir et télécharger les modèles')
})

test('étape 566 : un échec d’installation (Ollama, Python) part aussi dans les rapports d’erreurs', () => {
  const at = main.indexOf('ipcMain.handle(IPC_CHANNELS.runRuntimeSetup')
  const handler = main.slice(at, main.indexOf('\n  })\n', at))
  assert.match(handler, /runFirstRunSetup\(\(progress\) => \{\s*[^]*?if \(progress\.failed\) reportSetupFailure\(progress\.step, progress\.message\)/)
})

test('étape 570 : la voix qui ne démarre pas — cause expliquée (Contrôle intelligent des applications) et signalée si Python est installé', () => {
  const at = main.indexOf('async function startVoicePipeline(')
  const body = main.slice(at, main.indexOf('\n}\n', at))
  const failure = body.slice(body.lastIndexOf('} catch (err) {'))
  assert.match(failure, /const message = await explainIfAppControlBlocks\(/)
  assert.match(failure, /if \(await isPythonRuntimeReady\(\)[^)]*\)[^\n]*\) reportVoiceStartFailure\(message\)/)
  assert.ok(failure.indexOf('explainIfAppControlBlocks') < failure.indexOf('missing: [message]'), 'l’écran reçoit le message expliqué')
})
