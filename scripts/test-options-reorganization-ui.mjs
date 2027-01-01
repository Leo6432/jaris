import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Refonte des Options (étape 115), demande de Léo : "il ya des categorie dans les options qui peuvent etre
 * ensemble, refait totalement option bien comme claude gpt". 9 onglets réduits : Micro et Activation
 * rejoignent Voix, Mise à jour/Stockage/Historique rejoignent un nouvel onglet Général — chacun devient une
 * VRAIE page de réglages avec plusieurs sections, à la manière de l'onglet "Général" de ChatGPT/Claude
 * (thème, langue, effacer les discussions... tout sur une seule page), plutôt qu'une multitude de tout
 * petits onglets à un seul réglage. L'onglet Téléphone (Mobile connecté) a depuis été retiré complètement à
 * l'étape 116 (Léo : "enleve totalement mobile connect"), sans rapport avec cette refonte visuelle.
 *
 * Ce test vérifie le VRAI composant compilé, pas une relecture du JSX : que les anciens onglets ont
 * vraiment disparu de la barre de navigation, que leur contenu est bien réapparu à l'intérieur du bon
 * onglet fusionné, et que l'orbe de la voix (qui dépendait jusqu'ici d'un `position: absolute` spécial pour
 * se centrer seul sur la page) reste bien positionné et cliquable maintenant qu'il partage la page avec
 * plusieurs autres sections.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-options-reorg-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import OptionsMenu from './src/components/OptionsMenu'
import ModelsRanking from './src/components/AllModelsOverview'
import { FUTURE_MODELS } from './shared/futureModels'

// Étape 347 : la vraie liste des futurs modèles est vide (Bonsai 2 retiré) ; un faux modèle, ajouté ici seulement,
// garde la ligne rayée vérifiée.
FUTURE_MODELS.push({ model: 'exemple-futur:8b', vramGb: 8.3, readsImages: true, quantization: 'Q2_0' })
// Étape 510 (Olala mini retiré) : un futur modèle pas encore sur Ollama (taille et version inconnues) reste vérifié.
FUTURE_MODELS.unshift({ model: 'exemple-sans-taille', vramGb: null, readsImages: false, quantization: null })

window.__orbClicks = 0

const overrides = {
  // Étape 325 : un profil momentanément illisible (antivirus) — le test dit combien de lectures échouent d'abord.
  getProfile: async () => {
    if (window.__profileFailures > 0) {
      window.__profileFailures--
      throw new Error("Error invoking remote method 'jaris:get-profile': Error: Le profil est verrouillé par un autre programme.")
    }
    return window.__profile ?? { name: 'Léo' }
  },
  saveProfile: async () => {},
  // Étape 543 : l'accès téléphone en attente de la connexion Tailscale (carte « Étape 1 sur 2 »).
  getPhoneAccess: async () => window.__phoneAccess ?? null,
  // Étape 542 : l'enregistreur de raccourcis (le main revérifie, et peut refuser avec la vraie raison).
  setShortcut: async (kind, accelerator) => {
    window.__shortcuts = [...(window.__shortcuts ?? []), [kind, accelerator]]
    if (window.__shortcutRefusal) throw new Error(window.__shortcutRefusal)
    window.__profile = { ...(window.__profile ?? { name: 'Léo' }), [kind === 'talk' ? 'talkShortcut' : 'showShortcut']: accelerator }
    return window.__profile
  },
  setShortcutRecording: (recording) => {
    window.__recording = [...(window.__recording ?? []), recording]
  },
  patchProfile: async (change) => {
    // Déjà nettoyée par le preload (ipcErrorMessage à la source), comme toute erreur réelle.
    if (window.__patchFails) throw new Error('Disque plein : réglage non enregistré.')
    window.__patched = [...(window.__patched ?? []), change]
    return null
  },
  clearConversationHistory: async () => {
    window.__historyCleared = true
  },
  listAudioInputDevices: async () => [],
  getOllamaVersionStatus: async () => window.__ollamaStatus ?? null,
  // Étape 336 : l'installation de l'Ollama de Jaris dure ; le test décide quand elle se termine.
  updateOllama: () => new Promise((resolve) => { window.__finishOllama = resolve }),
  // Étape 522 : Options ET le Classement écoutent la version d'Ollama — tous les abonnés reçoivent chaque annonce.
  onOllamaVersionStatus: (cb) => {
    window.__ollamaListeners = [...(window.__ollamaListeners ?? []), cb]
    window.__emitOllamaStatus = (status) => window.__ollamaListeners.forEach((listener) => listener(status))
    return () => {
      window.__ollamaListeners = window.__ollamaListeners.filter((listener) => listener !== cb)
    }
  },
  getAppVersionStatus: async () => window.__appStatus ?? { current: '0.13.0', latest: '0.13.0', outdated: false },
  checkForUpdate: async () => ({ status: window.__appStatus ?? { current: '0.13.0', latest: '0.13.0', outdated: false }, error: null }),
  // Étape 502 : version Store — « Ouvrir le Microsoft Store » au lieu de télécharger un installeur.
  openStoreUpdates: async () => {
    if (window.__openFails) throw new Error(window.__openFails)
    window.__storeUpdatesOpened = (window.__storeUpdatesOpened ?? 0) + 1
  },
  updateApp: async () => {
    window.__updateAppCalls = (window.__updateAppCalls ?? 0) + 1
    return { success: false, message: '' }
  },
  getAppVersion: async () => '0.13.0',
  // Étape 165 : imite l'entrée de démarrage de Windows, relue après chaque bascule.
  getLaunchAtStartup: async () =>
    window.__store ? { supported: true, enabled: false, blockedByWindows: false, store: true } : { supported: true, enabled: Boolean(window.__launchAtStartup), blockedByWindows: false },
  // Étape 491 : version Microsoft Store (lu une fois par l'écran, comme le vrai pont).
  get storeBuild() {
    return Boolean(window.__store)
  },
  openStartupSettings: async () => {
    if (window.__openFails) throw new Error(window.__openFails)
    window.__startupSettingsOpened = (window.__startupSettingsOpened ?? 0) + 1
  },
  // Étape 245 : retient chaque ouverture du journal des demandes (false = ouvrir, true = montrer le fichier).
  openRequestJournal: async (reveal) => {
    window.__journalOpens = [...(window.__journalOpens ?? []), reveal]
  },
  setLaunchAtStartup: async (enabled) => {
    window.__launchAtStartup = enabled
    return { supported: true, enabled, blockedByWindows: false }
  },
  chooseModelsLocation: async (action) => {
    window.__folderActions = [...(window.__folderActions ?? []), action ?? null]
    return { success: true, message: '' }
  },
  getModelsLocationStatus: async () => window.__folder ?? ({
    root: null,
    items: [
      { label: 'le programme Jaris', path: 'C\\\\Jaris' },
      { label: 'les modèles Ollama', path: 'C\\\\models' }
    ]
  }),
  getConversationHistory: async () => window.__history ?? [],
  // Étape 180 : le test du mot « Jaris » — le test diffuse lui-même ce que le sidecar aurait compris.
  testWakeWord: async () => {
    if (window.__listeningThrows) throw new Error(window.__listeningThrows)
    if (window.__listeningIssue) return { started: false, reason: window.__listeningIssue }
    window.__wakeTest = 'on'
    return { started: true, reason: null }
  },
  // Étape 188 : le test micro répond s'il a pu démarrer ; sa fin est diffusée par le test lui-même.
  testMicrophone: async () => {
    if (window.__listeningThrows) throw new Error(window.__listeningThrows)
    if (window.__listeningIssue) return { started: false, reason: window.__listeningIssue }
    window.__micTest = 'on'
    return { started: true, reason: null }
  },
  stopTestMicrophone: () => { window.__micTest = 'off' },
  onMicTestDone: (cb) => {
    window.__emitMicDone = cb
    return () => {}
  },
  stopTestWakeWord: () => { window.__wakeTest = 'off' },
  onWakeTestHeard: (cb) => {
    window.__emitWakeHeard = cb
    return () => {}
  },
  // Étape 555 : des entrées au format réel (ModelOverviewEntry : intelligence, vitesse), plus de toolCalling ni
  // d'artificialAnalysisIndex d'avant l'étape 498.
  getMyModelPicks: async () => {
    const entry = { model: 'qwen3.5:4b', vramGb: 3.4, usedIn: [], intelligence: 13, localSpeed: 19, localSpeedKind: 'published' }
    return { gpuName: 'RTX 3070', vramGb: 8, ramGb: window.__ramGb ?? 32, flash: entry, medium: entry, large: entry, vision: entry, code: entry, upgrades: {}, installCheck: { notInstalled: [], otherInstalled: [] }, image: window.__imagePick ?? { model: 'FLUX 3 Image Klein Q6', quality: 'q6', reason: null, installed: false }, video: window.__videoPick ?? { model: 'FastWan 2.2 TI2V 5B', qualityLabel: 'Moyen', quality: 'q6', reason: null, installed: false } }
  },
  // Étape 168 : test des seuls modèles sans score — le test pilote lui-même les lignes du script et sa fin.
  getUnscoredModels: async () => window.__unscored ?? [{ model: 'qwen2.5-coder:14b', needs: [{ test: 'tools', reason: 'missing' }, { test: 'vision', reason: 'missing' }], estimatedMs: 95 * 60_000 }, { model: 'nemotron-3.5-lightning:30b', needs: [{ test: 'tools', reason: 'redo' }], estimatedMs: 7 * 60_000 }],
  onModelBenchmarkLine: (cb) => {
    window.__benchLine = cb
    return () => {}
  },
  // « Retester la configuration » : runQuickSetup reste en cours ; le test diffuse lui-même l'avancement d'Ollama.
  runQuickSetup: () => new Promise((resolve) => (window.__finishRetest = () => resolve({ gpuName: null, vramGb: 8, models: {}, visionModel: 'x', codeModel: 'x' }))),
  onModelPullProgress: (cb) => {
    window.__pull = cb
    return () => { window.__pull = null }
  },
  testUnscoredModels: (models) => {
    window.__testCalls = (window.__testCalls ?? 0) + 1
    window.__testedModels = models ?? null
    return new Promise((resolve) => (window.__finishTest = () => resolve({ models: [], resultsPath: 'x' })))
  },
  // Étape 514 : test de vitesse — deux modèles jamais mesurés (dont un à télécharger), un déjà mesuré.
  getSpeedTestModels: async () => window.__speedModels ?? [
    { model: 'lfm3:1.7b', sizeGb: 1.2, installed: true, speed: 182.2, testedAt: '2026-11-23T10:00:00Z', published: false, memoryGb: null, memoryPublished: false },
    { model: 'qwen3.5:4b', sizeGb: 3.4, installed: true, speed: null, testedAt: null, published: false, memoryGb: null, memoryPublished: false },
    { model: 'gemma4:12b', sizeGb: 8.1, installed: false, speed: null, testedAt: null, published: false, memoryGb: null, memoryPublished: false }
  ],
  runSpeedTest: (models, mode) => {
    // Étape 601 : le même canal sert à la mesure du poids (mode « weigh »).
    if (mode === 'weigh') window.__weighTested = models
    else window.__speedTested = models
    return new Promise((resolve) => (window.__finishSpeed = (result) => resolve(result ?? { tested: models.length })))
  },
  stopSpeedTest: async () => { window.__speedStopped = true },
  exportSpeedResults: async () => {
    window.__speedExported = (window.__speedExported ?? 0) + 1
    return { saved: true, models: 1 }
  },
  // Étape 601 : deux abonnés (test de vitesse et mesure du poids), comme le vrai pont — chacun reçoit chaque évènement.
  onSpeedTestEvent: (cb) => {
    window.__speedListeners = [...(window.__speedListeners ?? []), cb]
    window.__speedEvent = (event) => window.__speedListeners.forEach((listener) => listener(event))
    return () => {}
  },
  getModelOverview: async () => ({
    vramGb: 8,
    codeModel: 'qwen2.5-coder:7b',
    // Étape 160 : une seule liste de modèles, chacun avec son étiquette (repère affiché seulement).
    // Étape 555 : la note d'Artificial Analysis (ModelOverviewEntry : intelligence) à la place de la note UGI et
    // des points de duel ; plus de total des duels. Un 0 de code est une vraie note (jamais confondue avec « pas de note »).
    entries: window.__overviewEntries ?? [
      { model: 'ministral-3:3b', vramGb: 3.0, category: 'Rapide', readsImages: true, usedIn: ['Rapide', 'Médium'], intelligence: 13.5, contextTokens: 262144, localSpeed: null, localSpeedKind: null },
      { model: 'qwen3:1.7b', vramGb: 2, category: 'Rapide', readsImages: false, usedIn: [], intelligence: null, localSpeed: null, localSpeedKind: null },
      { model: 'gemma4:31b', vramGb: 20, category: 'Puissant', readsImages: true, usedIn: ['Vision'], intelligence: 38.91, contextTokens: 1048576, localSpeed: null, localSpeedKind: null }
    ]
  })
}

window.jaris = new Proxy({}, {
  get: (_target, name) => {
    if (typeof name !== 'string') return undefined
    if (name in overrides) return overrides[name]
    if (name.startsWith('on')) return () => () => {}
    return async () => null
  }
})

const root = createRoot(document.getElementById('root'))
// Léo : « Tous les modèles » est devenu l'écran « Classement » (menu « … » de la barre d'icônes) — le test l'ouvre
// à la place des Options, comme le fait App.tsx.
function Root() {
  const [ranking, setRanking] = useState(false)
  window.__openRanking = () => setRanking(true)
  window.__closeRanking = () => setRanking(false)
  return ranking ? <ModelsRanking /> : <OptionsMenu />
}
root.render(<Root />)
`

let pageHtml = null

function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-options-reorg-'))
  const bundlePath = join(outDir, 'bundle.js')

  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath })
  } finally {
    rmSync(entryPath, { force: true })
  }

  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>html,body{margin:0;background:#05070c;}${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

async function withOptions(run, init = '') {
  const html = buildPage()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1200, height: 900 })
    await page.setContent(init ? html.replace('<body>', `<body><script>${init}</script>`) : html)
    await page.waitForSelector('.options-menu__trigger')
    await page.click('.options-menu__trigger')
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

/** Écran « Classement » (ex-« Tous les modèles » des Options), comme si on le choisissait dans le menu « … ». */
async function openRanking(page) {
  await page.evaluate(() => window.__openRanking())
  await page.waitForSelector('.options-page--models')
}

// Étape 214 : « Téléphone » revient, pour parler à Jaris depuis son téléphone (Tailscale) — sans rapport avec
// l'ancien onglet Mobile connecté retiré à l'étape 116, qui, lui, ne doit jamais revenir.
test('onglets réduits : les anciens onglets Micro/Activation/Mise à jour/Stockage/Historique ont disparu', options, async () => {
  await withOptions(async (page) => {
    const labels = await page.$$eval('.options-menu__tab', (els) => els.map((el) => el.textContent?.trim()))
    // Étape 542 (Léo : « une rubrique juste pour Déclencher l'écoute ») : la rubrique suit Voix.
    assert.deepEqual(labels, ['Ce que Jaris sait faire', 'Voix', "Déclencher l'écoute", 'Modèles', 'Jaris partout', 'Outils MCP', 'Général'], `onglets affichés : ${labels.join(', ')}`)
    assert.doesNotMatch(await page.textContent('body'), /Mobile connecté/)
  })
})

test('Voix regroupe VRAIMENT le sélecteur de voix, le micro et l’activation sur UNE seule page', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    await page.waitForSelector('.options-menu__voice-picker')
    // Toutes les sections doivent être présentes SIMULTANÉMENT dans le DOM (une seule page qui défile),
    // pas seulement atteignables une par une derrière un second niveau de navigation. Depuis la refonte de
    // l'étape 116 (lignes de réglage uniformes), ce sont des GROUPES (`SettingGroup`) plutôt qu'un titre par
    // réglage individuel. Depuis l'étape 119 (maquette "Options Jaris.dc.html") : le sélecteur de voix est
    // lui aussi un groupe titré ("La voix de Jaris", il était auparavant le seul bloc sans bordure/titre de
    // tout l'écran) ; "Son" et "Micro et haut-parleur" ont fusionné en "Son et périphériques" ("Son" ne
    // portait qu'UNE ligne, la carte à une seule ligne que la maquette dit d'éliminer) ; "Comment déclencher
    // l'écoute" est redevenu "Déclencher l'écoute" (copie exacte de la maquette).
    const titles = await page.$$eval('.options-menu__section--voix .options-menu__section-title', (els) => els.map((el) => el.textContent))
    // Étape 542 : « Déclencher l'écoute » est devenue sa propre rubrique (avec les raccourcis), juste après Voix.
    assert.deepEqual(titles, ['La voix de Jaris', 'Son et périphériques'])
    // Un réglage de chaque ancien onglet, pour prouver qu'il ne s'agit pas que des titres.
    assert.ok((await page.textContent('.options-menu__section--voix')).includes('Tester le micro'), 'le test micro doit être présent')
    await page.click('.options-menu__tab:has-text("Déclencher l")')
    const wakeTitles = await page.$$eval('.options-menu__section--ecoute .options-menu__section-title', (els) => els.map((el) => el.textContent))
    assert.deepEqual(wakeTitles, ["Lancer l'écoute", 'Raccourcis'])
    assert.ok((await page.textContent('.options-menu__section--ecoute')).includes('Dire « Jaris » à voix haute'), 'la case Activation doit être présente')
  })
})

test('chaque page de réglages a son titre + sous-titre de la maquette (repéré seulement à la capture complète)', options, async () => {
  // Léo, après 4 correctifs successifs sur des cartes déjà comparées : "non tu a pas compris ma demande" —
  // ce titre/sous-titre était absent des DEUX branches parallèles depuis le premier commit de cette série,
  // parce qu'aucune comparaison précédente n'avait pris une capture de la page COMPLÈTE (toujours recadrée
  // sur les cartes elles-mêmes). Un test dédié plutôt qu'une simple relecture de la classe CSS : vérifie le
  // texte RÉEL affiché pour les 3 onglets de réglages, pas juste que `TAB_META` existe dans le code.
  await withOptions(async (page) => {
    for (const [tabName, title, subtitle] of [
      ['Voix', 'Voix', "La voix de Jaris, les périphériques qu'il utilise, et les façons de le réveiller."],
      ['Modèles', 'Modèles', 'Ce que ta machine fait tourner, et combien Jaris garde en tête pendant une conversation.'],
      ['Général', 'Général', "L'application elle-même : langue, version, fichiers, historique."]
    ]) {
      await page.click(`.options-menu__tab:has-text("${tabName}")`)
      await page.waitForSelector('.options-page__tab-header h3')
      const heading = await page.textContent('.options-page__tab-header h3')
      assert.equal(heading, title, `titre de la page ${tabName}`)
      // Étape 534 (Léo : « plein de petits textes ») : plus de sous-titre (gardé dans docs/textes-retires.md).
      assert.equal(await page.locator('.options-page__tab-header p').count(), 0, `pas de sous-titre : ${subtitle}`)
    }
    // "Ce que Jaris sait faire" garde sa propre intro DANS sa section (étape 111), jamais ce gabarit.
    await page.click('.options-menu__tab:has-text("Ce que Jaris sait faire")')
    assert.equal(await page.$('.options-page__tab-header'), null, "capacités ne doit pas avoir ce titre de page")
  })
})

test('Général regroupe VRAIMENT mise à jour, fichiers/moteur local et historique sur UNE seule page', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    await page.waitForSelector('.options-menu__section-title')
    const titles = await page.$$eval('.options-page__content .options-menu__section-title', (els) => els.map((el) => el.textContent))
    // "Fichiers et moteur local" (Ollama + dossier des modèles) était passé dans Modèles à l'étape 119
    // (maquette "Options Jaris.dc.html"), remis ici à l'étape 122 sur demande explicite de Léo ("deplace
    // Fichiers et moteur local avec dossier etc... dans général") — voir le test "Modèles regroupe..."
    // ci-dessous, qui vérifie qu'il a bien disparu de Modèles plutôt que d'avoir simplement été dupliqué.
    assert.deepEqual(titles, ['Ton prénom', 'Langue', 'Thème', 'Démarrage', "Rapports d'erreurs", 'Mise à jour', 'Fichiers et moteur local', 'Historique des conversations', 'Journal des demandes'])
    const content = await page.textContent('.options-page__content')
    assert.ok(content.includes('Rechercher une mise à jour'), 'la section mise à jour doit être présente')
    assert.ok(content.includes('Dossier de Jaris'), 'le déplacement du dossier de Jaris doit être présent')
    assert.ok(await page.$('.options-menu__models-location-list'), 'la liste des emplacements doit être présente')
  })
})

test('Général : les deux boutons du journal des demandes ouvrent le fichier, puis le montrent dans son dossier', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    await page.click('button:has-text("Ouvrir le journal")')
    await page.click('button:has-text("Montrer le fichier")')
    await page.waitForFunction(() => window.__journalOpens?.length === 2)
    assert.deepEqual(await page.evaluate(() => window.__journalOpens), [false, true])
    // Habillés comme les autres boutons d'Options (leçon du bouton resté gris, étape 97) : jamais le style du navigateur.
    const styled = await page.$$eval('button', (buttons) =>
      buttons
        .filter((b) => b.textContent === 'Ouvrir le journal' || b.textContent === 'Montrer le fichier')
        .map((b) => getComputedStyle(b).color !== 'rgb(0, 0, 0)' && b.classList.contains('options-menu__action'))
    )
    assert.deepEqual(styled, [true, true])
  })
})

test('Général : l’interrupteur « Ouvrir Jaris au démarrage de Windows » s’active puis se désactive', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    const toggle = page.getByRole('switch', { name: 'Ouvrir Jaris au démarrage de Windows' })
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    await toggle.click()
    await page.waitForFunction(() => window.__launchAtStartup === true)
    await page.waitForSelector('[role="switch"][aria-checked="true"][aria-label="Ouvrir Jaris au démarrage de Windows"]')
    await toggle.click()
    await page.waitForFunction(() => window.__launchAtStartup === false)
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  })
})

test('étape 616 : Windows refuse d’ouvrir ses Paramètres ou le Store — la raison s’affiche sous le bouton cliqué, sans erreur perdue', options, async () => {
  await withOptions(async (page) => {
    await page.evaluate(() => {
      window.__lost = []
      window.addEventListener('unhandledrejection', (event) => window.__lost.push(String(event.reason)))
    })
    await page.click('.options-menu__tab:has-text("Général")')
    const failure = page.locator('.options-menu__open-failure')
    await page.getByRole('button', { name: 'Ouvrir les réglages de Windows' }).click()
    await failure.waitFor()
    assert.equal(await failure.textContent(), 'Windows a refusé (0x483)')
    assert.equal(await page.locator('.options-menu__row').filter({ has: failure }).filter({ hasText: 'Ouvrir Jaris au démarrage de Windows' }).count() > 0, true, 'à côté du bouton cliqué')
    // Un seul message à la fois : celui du dernier bouton cliqué.
    await page.getByRole('button', { name: 'Ouvrir le Microsoft Store' }).click()
    await page.locator('.options-menu__store-update .options-menu__open-failure').waitFor()
    assert.equal(await failure.count(), 1)
    // Le message part dès que l'ouverture marche.
    await page.evaluate(() => { window.__openFails = null })
    await page.getByRole('button', { name: 'Ouvrir le Microsoft Store' }).click()
    await failure.waitFor({ state: 'detached' })
    assert.deepEqual(await page.evaluate(() => window.__lost), [])
  }, "window.__store = true; window.__openFails = 'Windows a refusé (0x483)'; window.__appStatus = { current: '0.13.0', latest: '0.14.0', outdated: true }")
})

test('étape 491 : version Microsoft Store — démarrage réglé dans Windows (bouton), mises à jour laissées au Store', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    const open = page.getByRole('button', { name: 'Ouvrir les réglages de Windows' })
    await open.waitFor()
    assert.equal(await page.getByRole('switch', { name: 'Ouvrir Jaris au démarrage de Windows' }).count(), 0, 'pas d’interrupteur qui mentirait')
    assert.match(await page.textContent('.options-page__content'), /Paramètres → Applications → Démarrage/)
    await open.click()
    await page.waitForFunction(() => window.__startupSettingsOpened === 1)
    assert.match(await page.textContent('.options-page__content'), /Cette version vient du Microsoft Store : c'est lui qui installe les mises à jour\./)
    // Étape 502 : une nouvelle version s'annonce, et le bouton ouvre le Store — jamais « Mettre à jour » (installeur).
    assert.match(await page.textContent('.options-page__content'), /Jaris 0\.14\.0 est sorti \(tu as 0\.13\.0\)\. Le Microsoft Store l'installe tout seul/)
    assert.equal(await page.getByRole('button', { name: 'Mettre à jour', exact: true }).count(), 0, 'pas d’installeur pour la version Store')
    await page.getByRole('button', { name: 'Ouvrir le Microsoft Store' }).click()
    await page.waitForFunction(() => window.__storeUpdatesOpened === 1)
    assert.equal(await page.evaluate(() => window.__updateAppCalls ?? 0), 0)
    // La recherche reste possible (elle annonce, elle n'installe rien).
    assert.equal(await page.getByRole('button', { name: 'Rechercher une mise à jour' }).count(), 1)
  }, "window.__store = true; window.__appStatus = { current: '0.13.0', latest: '0.14.0', outdated: true }")
  // La version habituelle garde son bouton.
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    await page.getByRole('switch', { name: 'Ouvrir Jaris au démarrage de Windows' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Ouvrir les réglages de Windows' }).count(), 0)
  })
})

test('Modèles regroupe VRAIMENT mémoire et matériel, sans fichiers/moteur local (déplacé dans Général)', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.waitForSelector('.options-menu__section-title')
    const titles = await page.$$eval('.options-page__content .options-menu__section-title', (els) => els.map((el) => el.textContent))
    // Titres alignés sur la copie exacte de la maquette (étape 119) : "Mémoire de conversation" et "Ce que
    // ta machine fait tourner" au lieu de "Longueur de mémoire"/"Les paliers de configuration".
    // Léo (« tout automatique ») : plus de réglage de mémoire, Jaris la calcule pour chaque demande.
    // Étape 609 (Léo : « choisir le contexte max de chaque modèle ») : un réglage facultatif, automatique par défaut.
    assert.deepEqual(titles, ['Ce que ta machine fait tourner', 'Contexte maximum'])
    const content = await page.textContent('.options-page__content')
    assert.ok(!content.includes('Dossier de Jaris'), 'le dossier de Jaris ne doit pas être dans Modèles')
    assert.ok(!(await page.$('.options-menu__models-location-list')), 'la liste des emplacements ne doit plus être dans Modèles')
  })
})

test("l'orbe de la voix reste visible et cliquable une fois partagé avec les autres sections", options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    await page.waitForSelector('.jaris-orb canvas')
    // Plus de `position: absolute` spécial (retiré à l'étape 115) : l'orbe doit rester dans le flux normal,
    // entièrement visible (jamais rogné/décalé hors de l'écran) même avec tout le contenu ajouté en dessous.
    const box = await page.locator('.jaris-orb canvas').first().boundingBox()
    assert.ok(box, "l'orbe doit avoir une position mesurable")
    assert.ok(box.width > 0 && box.height > 0, `l'orbe ne doit pas être réduit à rien : ${JSON.stringify(box)}`)
    assert.ok(box.x >= 0 && box.y >= 0, `l'orbe ne doit pas être positionné hors écran : ${JSON.stringify(box)}`)
    // Un vrai clic Playwright échoue si un élément invisible intercepte le point cliqué (ex: un ancien
    // conteneur `pointer-events: none` mal dimensionné) — ce test échouerait avec une erreur explicite de
    // Playwright si un tel conteneur existait encore au-dessus de l'orbe.
    await page.locator('.jaris-orb canvas').first().click()
  })
})

test('"La voix de Jaris" est une carte COMPACTE (orbe à gauche, texte à droite), pas la grande carte centrée verticalement', options, async () => {
  // Léo, capture recadrée sur cette seule carte à l'appui, après plusieurs allers-retours sur des écarts de
  // texte : "tu a toujours pas compris que c'etais ça que faut changer, je veut que ça ressemble a ça" —
  // aucune comparaison précédente n'avait remis en cause la DISPOSITION elle-même (héritée des étapes
  // 76-78, "même taille que l'accueil"), qui n'a jamais été celle de la maquette pour cette carte précise.
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    await page.waitForSelector('.jaris-orb canvas')
    const orbBox = await page.locator('.jaris-orb canvas').first().boundingBox()
    const nameBox = await page.locator('.options-menu__voice-name').boundingBox()
    const cardBox = await page.locator('.options-menu__section--voix .options-menu__group').first().boundingBox()
    // Horizontal, pas vertical : le nom doit être À CÔTÉ de l'orbe (chevauchement vertical réel), pas
    // dessous. Une disposition verticale centrée mettrait nameBox bien plus bas que le bas de l'orbe.
    assert.ok(nameBox.y < orbBox.y + orbBox.height, `"M3" doit être à côté de l'orbe, pas dessous : orbe ${JSON.stringify(orbBox)}, nom ${JSON.stringify(nameBox)}`)
    assert.ok(nameBox.x > orbBox.x + orbBox.width, `"M3" doit être à DROITE de l'orbe : orbe ${JSON.stringify(orbBox)}, nom ${JSON.stringify(nameBox)}`)
    // Compacte : la grande carte centrée verticalement (avant ce correctif) dépassait 600px de haut à elle
    // seule ; la carte compacte de la maquette tient sur une seule bande, largement sous 250px.
    assert.ok(cardBox.height < 250, `la carte doit être compacte, pas la grande carte verticale d'avant : ${cardBox.height}px`)
  })
})

test('les cartes de réglages ont de l\'air entre le titre et le contenu, et entre le contenu et le bas de la carte', options, async () => {
  // Léo, capture annotée de rouge sur plusieurs cartes : "augmente un peut la taille des carre la ou j'ai
  // entourée entre la barre et le texte et la fin du rectangle pour tout les rectangle dans option" — avant
  // ce correctif, le premier réglage touchait quasiment le trait sous le titre (14px, seulement le padding
  // propre de la ligne) et le dernier réglage touchait quasiment le bord bas de la carte (14px). Les deux
  // gaps doivent être mesurablement plus grands maintenant, sans pour autant écarter les réglages ENTRE eux
  // (jamais demandé, et ça casserait l'alignement avec les autres onglets déjà validés).
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    await page.waitForSelector('.options-menu__voice-picker')
    const group = page.locator('.options-menu__section--voix .options-menu__group').nth(1) // "Son et périphériques"
    const title = await group.locator('.options-menu__section-title').boundingBox()
    const rows = await group.locator('.options-menu__row').all()
    const firstLabel = await rows[0].locator('.options-menu__row-label').boundingBox()
    const lastRowBox = await rows[rows.length - 1].boundingBox()
    const cardBox = await group.boundingBox()
    const titleToFirstRow = firstLabel.y - (title.y + title.height)
    const lastRowToBottom = cardBox.y + cardBox.height - (lastRowBox.y + lastRowBox.height)
    assert.ok(titleToFirstRow > 18, `l'écart titre -> premier réglage doit être visiblement augmenté (était 14px) : ${titleToFirstRow}px`)
    assert.ok(lastRowToBottom > 18, `l'écart dernier réglage -> bas de la carte doit être visiblement augmenté (était 14px) : ${lastRowToBottom}px`)
    // Pas de dérive vers l'excès non plus : "un peu", pas un vide béant qui casserait la compacité voulue
    // pour la carte "La voix de Jaris" juste au-dessus.
    assert.ok(titleToFirstRow < 40, `l'écart titre -> premier réglage ne doit pas devenir excessif : ${titleToFirstRow}px`)
  })
})

// Léo : "dans model ajoute un bouton en dessou de tout les palier, tout les model et met tout les model
// qu'on a utiliser met le score apelle outil la vram necessaire pour le model, et un score d'intelligence externe"
// (AllModelsOverview.tsx). Repris juste après (Léo : "quand on clique sur tout les models on doit ouvrire
// un page entierement pour ça") : un clic n'ouvre plus une liste dépliée EN PLACE dans la petite carte des
// paliers, mais une vraie page plein écran (.options-page--models, empilée par-dessus la page Options),
// avec son propre bouton "Fermer" qui revient sur la page Options — sans perdre l'onglet Modèles en cours.
test('« Tous les modèles » a quitté les Options : c’est l’écran « Classement », un seul tableau', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.waitForSelector('.options-menu__section-title')
    assert.equal(await page.$('.options-menu__all-models'), null, 'plus de bouton « Tous les modèles » dans les Options')
    assert.ok(!(await page.textContent('.options-page__content')).includes('Tous les modèles'))

    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    // Écran normal de la zone principale (comme Options), sans colonne de navigation à gauche.
    assert.equal(await page.$eval('.options-page--models', (el) => getComputedStyle(el).position), 'static')
    const contentX = await page.$eval('.options-page--models .options-page__workspace', (el) => el.getBoundingClientRect().x)
    assert.ok(contentX < 50, `le contenu doit occuper toute la largeur, sans gouttière de navigation : x=${contentX}`)

    // Étape 160 (Léo : « tous les modèles au même endroit ») : UN seul tableau, plus de titre par palier.
    assert.equal(await page.$('.options-page--models .options-menu__model-group-title'), null, 'plus aucun tableau par palier')
    assert.equal((await page.$$('.options-page--models table')).length, 1, 'un seul tableau attendu')

    const rows = await page.$$eval('.options-page--models tbody tr:not(.options-menu__model-row--future)', (els) =>
      els.map((el) => Array.from(el.querySelectorAll('td')).map((td) => td.textContent?.trim()))
    )
    assert.equal(rows.length, 3, `3 modèles attendus : ${rows.length}`)
    // La catégorie reste visible comme repère (Léo : « pour que les utilisateurs voient quel modèle est rapide ») ;
    // étape 446 : avec les rôles tenus par Jaris, en petit sous le nom (plus des colonnes, pour faire place à Vision
    // et Code). Étape 556 : « lit les images » a sa propre colonne (coche ou croix), plus sous le nom.
    const metas = await page.$$eval('.options-page--models tbody tr:not(.options-menu__model-row--future) .options-menu__model-meta', (els) =>
      els.map((el) => el.textContent.replace(/\u00a0/g, ' ').trim())
    )
    assert.equal(metas[0], 'Faible · Utilisé par Jaris : Rapide, Médium', `catégorie et rôles du premier modèle : ${metas[0]}`)
    assert.equal(metas[1], 'Faible', `modèle non utilisé, qui ne lit pas les images : la catégorie seule (${metas[1]})`)
    assert.equal(metas[2], 'Élevé · Utilisé par Jaris : Vision', `catégorie et rôles : ${metas[2]}`)
    assert.ok(rows[0][2].includes('3'), `mémoire du premier modèle : ${rows[0][2]}`)
    // Étape 555 (Léo : « on enlève les scores duel et les duels et le score UGI et on utilise Artificial Analysis ») :
    // Modèle, VRAM, Intelligence, Vitesse. Plus de note UGI ni de quatre colonnes de points de duel (leur nombre de
    // duels, leur teinte rouge → vert et la croix de Duels Vision sont partis avec elles), ni de note de code à part
    // (Léo : l'Intelligence Index v5.0.2 « est un benchmark aussi de code »). Étape 556 (Léo : « mets lit image avec
    // croix ou une coche dans le tableau ») : une colonne Images entre Intelligence et Vitesse — cinq colonnes.
    const headers = await page.$$eval('.options-page--models thead th', (els) => els.map((el) => el.textContent?.trim() ?? ''))
    assert.equal(headers.length, 6, `colonnes : ${headers}`)
    // Étape 601 (maquette validée par Léo) : la note d'abord, puis « Mémoire » (l'ancienne « VRAM nécessaire »).
    assert.ok(headers[0] === 'Modèle' && headers[1].startsWith('Intelligence') && headers[2].startsWith('Mémoire') && headers[3].startsWith('Contexte') && headers[4] === 'Images' && headers[5].startsWith('Vitesse'), `colonnes : ${headers}`)
    assert.ok(!headers.some((h) => /UGI|Duels|Omniscience|Terminal|Appel d'outils|Demandes|Code/.test(h)), `anciennes colonnes encore là : ${headers}`)
    // La note dit d'où elle vient, en infobulle sur son titre.
    assert.equal(
      await page.$eval('.options-page--models thead th:nth-child(2)', (el) => el.title),
      "Intelligence Index v5.0.2 d'Artificial Analysis : la note qui choisit les modèles de tous les rôles, Code compris"
    )
    // Une décimale au plus, sans zéro inutile ; « — » quand Artificial Analysis ne note pas le modèle.
    assert.deepEqual([rows[0][1], rows[1][1], rows[2][1]], ['13,5', '—', '38,9'])
    assert.equal(await page.locator('.options-page--models .options-menu__no-vision, .options-page--models .options-menu__duel-points, .options-page--models .options-menu__duel-count').count(), 0, 'plus de croix ni de points de duel')
    // Étape 556 : une coche pour un modèle qui lit les images, une croix sinon, dites en toutes lettres (lecteur d'écran,
    // infobulle) ; le titre de la colonne explique pourquoi elle compte (le rôle Vision).
    assert.deepEqual([rows[0][4], rows[1][4], rows[2][4]], ['✓', '✗', '✓'])
    // Étape 608 : la plus grande fenêtre de contexte, « — » quand elle est inconnue.
    assert.deepEqual([rows[0][3], rows[1][3], rows[2][3]], ['256k', '—', '1M'])
    assert.match(await page.$eval('.options-page--models thead th:nth-child(4)', (el) => el.title), /lire et écrire en une fois/)
    assert.deepEqual(
      await page.$$eval('.options-page--models tbody tr:not(.options-menu__model-row--future) .options-menu__images', (els) =>
        els.map((el) => [el.getAttribute('role'), el.getAttribute('aria-label'), el.title])
      ),
      [['img', 'Lit les images', 'Lit les images'], ['img', 'Ne lit pas les images', 'Ne lit pas les images'], ['img', 'Lit les images', 'Lit les images']]
    )
    assert.equal(
      await page.$eval('.options-page--models thead th:nth-child(5)', (el) => el.title),
      'Lit les images : seuls ces modèles peuvent tenir le rôle Vision'
    )
    const marks = await page.$$eval('.options-page--models .options-menu__images', (els) => els.map((el) => getComputedStyle(el).color))
    assert.notEqual(marks[0], marks[1], 'la coche et la croix ne se confondent pas')
    // Vitesse : « — » sans mesure.
    assert.equal(rows[0][5], '—', `Vitesse doit rester "—" sans mesure publiée : ${rows[0][5]}`)
    assert.equal(rows[0].length, 6, `six cases par ligne : ${rows[0]}`)
    // Un modèle non retenu : sa ligne sous le nom ne donne que la catégorie (vérifié plus haut, metas[1]).
  })
})

// Léo, captures à l'appui : « essaye de mettre en gros pour pas faire défiler, et il y a un bug ». La page
// restait bloquée à 880 px même sur un grand écran, ce qui obligeait à faire défiler le tableau de côté ; et
// pendant ce défilement, le fond arrondi de la carte s'arrêtait au milieu des colonnes, parce que c'était
// le conteneur, et non la carte, qui défilait. Mesuré avec 26 vrais noms de modèles, pas trois lignes courtes —
// dont les deux plus longs (nemotron-3.5-lightning:30b, K2 Horizon 0.9B).
// Étape 555 : des notes d'Artificial Analysis aussi larges que les vraies, et des vitesses publiées
// (« GeForce RTX 3070 » écrit sous le chiffre : le texte le plus large de sa colonne) ou mesurées (« ce PC »).
const LONG_OVERVIEW = [
  'qwen3.5:0.8b', 'MiniCPM5-2B (Q4_K_M)', 'LFM2.5-2.6B (Q4_K_M)', 'G9v3-3B', 'qwen3:1.7b', 'granite4.1:3b',
  'granite4.2:3b', 'Nanbeige4.1-3B (Q4_K_M)', 'qwen3.5:2b', 'ministral-3:3b', 'qwen3-vl:2b', 'qwen3.5:4b',
  'qwen2.5-coder:7b', 'Ling-3.0-tiny (Q4_K_M)', 'qwen3-vl:4b', 'granite4.2:8b', 'granite4.1:8b', 'ministral-3:8b',
  'GLM-4.6V-Flash (Q4_K_M)', 'qwen3.5:9b', 'gemma4:12b', 'qwen3-vl:8b', 'qwen2.5-coder:14b', 'ministral-3:14b',
  'nemotron-3.5-lightning:30b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
].map((model, i) => ({
  model, vramGb: Math.round((1 + i * 0.4) * 10) / 10, category: i < 11 ? 'Rapide' : 'Moyen',
  readsImages: /vl|gemma|ministral|GLM/.test(model), usedIn: model === 'granite4.2:8b' ? ['Faible', 'Moyen'] : [],
  intelligence: i % 5 === 4 ? null : Math.round((3 + i * 1.37) * 100) / 100,
  localSpeed: i % 4 === 3 ? null : Math.round((212.4 - i * 7.3) * 10) / 10,
  localSpeedKind: i % 4 === 3 ? null : i % 2 === 0 ? 'published' : 'measured',
  quantization: i % 9 === 4 ? 'Q8_0' : 'Q4_K_M'
}))

async function measureModelsTable(page, width, height) {
  await page.setViewportSize({ width, height })
  await page.evaluate((entries) => { window.__overviewEntries = entries }, LONG_OVERVIEW)
  await openRanking(page)
  await page.waitForSelector('.options-page--models tbody tr')
  return page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(`.options-page--models ${selector}`)
      return { width: el.getBoundingClientRect().width, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflowX: getComputedStyle(el).overflowX }
    }
    return { wrapper: box('.options-menu__model-overview-scroll'), card: box('.options-menu__model-group'), table: box('.options-menu__model-overview') }
  })
}

test('« Tous les modèles » tient en entier sans défiler de côté sur un écran d’ordinateur portable', options, async () => {
  await withOptions(async (page) => {
    for (const [width, height] of [[1366, 768], [1000, 760]]) {
      const m = await measureModelsTable(page, width, height)
      assert.ok(m.card.width > 880, `${width} px : la page ne doit plus être bloquée à 880 px (carte de ${m.card.width} px)`)
      assert.ok(m.card.scrollWidth <= m.card.clientWidth + 1, `${width} px : le tableau défile encore de côté (${m.card.scrollWidth} > ${m.card.clientWidth})`)
      await page.evaluate(() => window.__closeRanking())
    }
  })
})

test('étape 331 : la version compressée s’affiche en entier sous chaque nom, même le plus long', options, async () => {
  await withOptions(async (page) => {
    await measureModelsTable(page, 1000, 760)
    const rows = await page.evaluate(() => [...document.querySelectorAll('.options-page--models tbody tr')].map((tr) => {
      const cell = tr.querySelector('.options-menu__model-name')
      const badge = cell.querySelector('.options-menu__quant')
      const c = cell.getBoundingClientRect()
      const b = badge?.getBoundingClientRect()
      return { title: cell.title, badge: badge?.textContent, inside: !!b && b.right <= c.right + 0.5 && b.width > 20, border: badge && getComputedStyle(badge).borderTopStyle }
    }))
    assert.ok(rows.length > 20, `toutes les lignes attendues : ${rows.length}`)
    for (const row of rows) {
      // Étape 495 : un futur modèle pas encore sur Ollama n'a pas de version compressée (rien à afficher).
      if (row.title === 'exemple-sans-taille') {
        assert.equal(row.badge, undefined)
        continue
      }
      // Étape 521 : IQ4_NL, la version PC d'Inkling 2 Mini (son NVFP4 était la version Mac, quand il était « futur »).
      assert.match(row.badge ?? '', /^(Q4_K_M|Q8_0|Q2_0|IQ4_NL|Q4_K_S)$/, `${row.title} : version absente`)
      assert.ok(row.inside, `${row.title} : version coupée ou cachée`)
      assert.equal(row.border, 'solid', `${row.title} : badge non habillé par le CSS`)
    }
  })
})

// Étape 590 (Léo : « ajoute un petit badge au modèle quand c'est Ollama, et quand c'est Hugging Face rien »).
test('étape 590 : badge « Ollama » sur un modèle de la bibliothèque d’Ollama, rien sur un fichier Hugging Face', options, async () => {
  for (const width of [1200, 760]) {
    await withOptions(async (page) => {
      await page.setViewportSize({ width, height: 800 })
      await page.evaluate(() => {
        const e = (model) => ({ model, vramGb: 8, category: 'Puissant', readsImages: false, usedIn: [], intelligence: 20, localSpeed: null, localSpeedKind: null, quantization: 'Q4_K_M' })
        window.__overviewEntries = [e('hf.co/meta-models/Muse-Glimmer-1.5-30B-GGUF:latest'), e('nemotron-3.5-lightning:30b'), e('hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'), e('lfm3:1.7b')]
      })
      await openRanking(page)
      await page.waitForSelector('.options-page--models tbody tr')
      const rows = await page.evaluate(() => [...document.querySelectorAll('.options-page--models tbody tr:not(.options-menu__model-row--future)')].map((tr) => {
        const cell = tr.querySelector('.options-menu__model-name')
        const badge = cell.querySelector('.model-source-badge')
        const quant = cell.querySelector('.options-menu__quant')
        const c = cell.getBoundingClientRect()
        const b = badge?.getBoundingClientRect()
        const q = quant.getBoundingClientRect()
        return { model: cell.title, badge: badge?.textContent ?? null, title: badge?.title ?? null, visible: !!b && b.width > 20 && b.right <= c.right + 0.5, sameLine: !!b && Math.abs(b.top - q.top) < 1, height: Math.round(c.height) }
      }))
      assert.deepEqual(rows.map((r) => [r.model.startsWith('hf.co/'), r.badge]), [[true, null], [false, 'Ollama'], [true, null], [false, 'Ollama']], `largeur ${width}`)
      for (const row of rows.filter((r) => r.badge)) {
        assert.ok(row.visible, `${row.model} : badge coupé ou caché (largeur ${width})`)
        assert.ok(row.sameLine, `${row.model} : badge pas sur la ligne de la version compressée`)
        assert.match(row.title, /Ollama/)
      }
      // Le badge ne grandit pas la ligne : mêmes hauteurs avec et sans (noms sur une ligne).
      if (width === 1200) assert.equal(new Set(rows.map((r) => r.height)).size, 1, JSON.stringify(rows.map((r) => r.height)))
    })
  }
})

test('dans une fenêtre étroite, le tableau défile DANS sa carte : le fond arrondi ne s’arrête plus au milieu', options, async () => {
  await withOptions(async (page) => {
    // Étape 446 : à 760 px toutes les colonnes tiennent désormais. Étape 533 : huit colonnes au lieu de onze, 620 px ne
    // déborde plus. Étape 555 : quatre colonnes, 520 px ne déborde plus — 400 px force encore le débordement (étape 556 : cinq).
    const m = await measureModelsTable(page, 400, 700)
    assert.ok(m.table.width > m.card.clientWidth, `le cas étroit doit vraiment déborder pour que le test serve : ${m.table.width} <= ${m.card.clientWidth}`)
    assert.equal(m.card.overflowX, 'auto', 'la carte elle-même doit porter le défilement')
    assert.ok(m.wrapper.scrollWidth <= m.wrapper.clientWidth + 1, `rien ne doit déborder de la carte (${m.wrapper.scrollWidth} > ${m.wrapper.clientWidth})`)
  })
})

// Étape 166 (convenu avec Léo : « après je peux te donner les scores et après on va enlever l'analyse ») : son
// analyse du 25/09/2026 est recopiée dans verified-tool-scores.md, et plus rien ne permet de la relancer.
test('« Tous les modèles » n’a plus de bouton d’analyse, seulement le tableau des scores', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const buttons = await page.$$eval('.options-page--models button', (els) => els.map((el) => el.textContent?.trim() ?? ''))
    assert.ok(!buttons.some((t) => /analyse/i.test(t)), `bouton d'analyse encore présent : ${buttons.join(', ')}`)
  })
})

// Étape 336 : Jaris a son propre Ollama. Tant qu'il utilise celui de Windows, la ligne le dit et propose de
// l'installer (avec sa taille) ; pendant l'installation, la barre d'avancement remplace le bouton ; à la fin, la
// ligne dit « intégrée à Jaris » sans redémarrer, et plus aucun bouton tant qu'aucune version plus récente n'existe.
test('Ollama : installer celui de Jaris depuis Options, puis « intégrée à Jaris · à jour » sans redémarrer', options, async () => {
  const html = buildPage()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1200, height: 900 })
    await page.setContent(html)
    await page.evaluate(() => {
      window.__ollamaStatus = { current: '0.34.2', latest: '0.40.5', outdated: true, embedded: false }
    })
    await page.click('.options-menu__trigger')
    await page.click('.options-menu__tab:has-text("Général")')
    const ollamaRow = page.locator('.options-menu__row', { hasText: 'Ollama' }).first()
    await page.waitForSelector("text=Jaris utilise l'Ollama installé sur Windows (0.34.2)")
    await page.waitForSelector('text=Environ 1,6 Go à télécharger')
    const install = ollamaRow.locator("button:has-text(\"Installer l'Ollama de Jaris\")")
    assert.equal(await install.count(), 1, "le bouton d'installation doit être proposé")
    await install.click()
    await page.waitForSelector('.options-menu__progress')
    assert.equal(await page.locator('text=Environ 1,6 Go à télécharger').count(), 0, 'la taille ne reste pas affichée pendant le téléchargement')
    assert.equal(await ollamaRow.locator('button:has-text("Mise à jour en cours")').isDisabled(), true, 'pas de second clic pendant l’installation')

    await page.evaluate(() => {
      window.__ollamaStatus = { current: '0.40.5', latest: '0.40.5', outdated: false, embedded: true }
      window.__finishOllama({ success: true, message: 'Jaris utilise maintenant son propre Ollama (0.40.5). Tes modèles sont les mêmes.' })
    })
    await page.waitForSelector('text=Jaris utilise maintenant son propre Ollama (0.40.5)')
    assert.match(await ollamaRow.textContent(), /0\.40\.5, intégrée à Jaris · à jour/)
    assert.equal(await ollamaRow.locator('button').count(), 0, 'aucun bouton quand l’Ollama de Jaris est à jour')
    assert.equal(await page.locator('.options-menu__progress').count(), 0)
  } finally {
    await browser.close()
  }
})

test('Ollama de Jaris : « Mettre à jour » seulement quand une version plus récente est publiée', options, async () => {
  const html = buildPage()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1200, height: 900 })
    await page.setContent(html)
    await page.evaluate(() => {
      window.__ollamaStatus = { current: '0.40.4', latest: '0.40.5', outdated: true, embedded: true }
    })
    await page.click('.options-menu__trigger')
    await page.click('.options-menu__tab:has-text("Général")')
    const ollamaRow = page.locator('.options-menu__row', { hasText: 'Ollama' }).first()
    await page.waitForSelector('text=Version 0.40.4, intégrée à Jaris · 0.40.5 disponible.')
    assert.equal(await ollamaRow.locator('button:has-text("Mettre à jour")').count(), 1)
    assert.equal(await page.locator('text=Environ 1,6 Go à télécharger').count(), 0, "la phrase d'installation ne concerne que l'Ollama de Windows")
  } finally {
    await browser.close()
  }
})

// Relecteur : « Retester la configuration » lance le même runQuickSetup que l'écran de configuration, et télécharge
// les mêmes modèles (plusieurs Go) — il n'affichait qu'une ligne « … 35% », sans barre ni taille.
test('« Retester la configuration » : la même barre et la taille que l’écran de configuration, puis le va-et-vient', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.click('button:has-text("Retester la configuration")')
    await page.waitForFunction(() => typeof window.__pull === 'function')
    const bar = page.locator('.options-menu__retest-progress [role="progressbar"]')
    assert.equal(await bar.count(), 1, 'une barre sous le bouton pendant le retest')
    assert.equal(await bar.getAttribute('aria-valuenow'), null, 'rien ne se télécharge encore : va-et-vient, sans pourcentage inventé')

    await page.evaluate(() => window.__pull({ model: 'granite4.2:8b', completed: 0.4 * 5 * 1024 ** 3, total: 5 * 1024 ** 3, percent: 40, nextFile: false }))
    await page.waitForFunction(() => document.querySelector('.options-menu__retest-progress [role="progressbar"]')?.getAttribute('aria-valuenow') === '40')
    await page.waitForTimeout(400) // la largeur de la barre est animée (0,3 s)
    const fill = await bar.evaluate((el) => el.firstElementChild.getBoundingClientRect().width / el.getBoundingClientRect().width)
    assert.ok(Math.abs(fill - 0.4) < 0.02, `barre à ${fill}`)
    const box = await bar.boundingBox()
    assert.ok(box.width >= 200 && box.height >= 4, `une vraie barre, pas un trait : ${JSON.stringify(box)}`)
    assert.equal((await page.textContent('.options-menu__retest-progress .capacity-scan__progress-step')).trim(), 'Téléchargement du modèle granite4.2:8b… 40%')
    assert.equal((await page.textContent('.options-menu__retest-progress .capacity-scan__progress-size')).trim(), '2,0 Go sur 5,0 Go')

    await page.evaluate(() => {
      window.__pull(null)
      window.__benchLine('Installation du modèle de dessin…')
    })
    await page.waitForFunction(() => !document.querySelector('.options-menu__retest-progress [role="progressbar"]').hasAttribute('aria-valuenow'))
    assert.match(await page.textContent('.options-menu__retest-progress'), /Installation du modèle de dessin/)

    // Étape 536 : le profil relu après le retest — « Modèle du mode Code » montre le nouveau modèle Code.
    assert.equal(await page.locator('text=Modèle du mode Code').count(), 0)
    await page.evaluate(() => {
      window.__profile = { name: 'Léo', codeModel: 'nouveau-code:7b' }
      window.__finishRetest()
    })
    await page.waitForFunction(() => !document.querySelector('.options-menu__retest-progress'))
    await page.waitForSelector('text=Modèle du mode Code')
    assert.match(await page.textContent('.options-menu__section'), /nouveau-code:7b/)
  })
})

// Étape 533 (Léo : « on utilise UGI plus les duels ») : nos tests ne choisissent plus les modèles — plus de bloc
// « Modèles à tester » dans le Classement ; le test de vitesse, lui, reste. Étape 555 : la source citée sous le tableau
// est Artificial Analysis (avec la date du relevé et le lien), plus le classement UGI.
test('étape 533 : plus de « Modèles à tester » dans le Classement, le test de vitesse reste, la source Artificial Analysis est citée', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-menu__speed-test')
    assert.equal(await page.locator('.options-menu__unscored:not(.options-menu__speed-test)').count(), 0)
    assert.equal(await page.locator('button:has-text("Tester ces modèles")').count(), 0)
    assert.equal(await page.locator('.options-page--models .ugi-source').count(), 0, 'plus de source UGI')
    const source = page.locator('.options-page--models .scores-source')
    assert.equal(await source.count(), 1)
    assert.equal((await source.textContent()).replace(/[\u00a0\u202f]/g, ' '), 'Notes : Artificial Analysis Intelligence Index v5.0.2, relevées le 21 décembre 2026 — artificialanalysis.ai')
    assert.equal(await source.locator('a').getAttribute('href'), 'https://artificialanalysis.ai')
    // Étape 601 : la source est dans la carte du graphique, juste sous les barres qu'elle explique (plus sous le tableau).
    const [barsBottom, sourceTop, inChart] = await page.evaluate(() => [
      document.querySelector('.options-page--models .models-chart__names').getBoundingClientRect().bottom,
      document.querySelector('.options-page--models .scores-source').getBoundingClientRect().top,
      Boolean(document.querySelector('.options-page--models .models-chart .scores-source'))
    ])
    assert.ok(inChart && sourceTop >= barsBottom - 1, `la source (${sourceTop}) doit être sous le graphique (${barsBottom})`)
  })
})

// Étape 556 (Léo : « mets dernière actualisation du tableau le … et on change chaque fois qu'on ajoute ou change des
// scores ») : la date des notes, en haut du Classement, au-dessus du tableau (test-model-scores-date.mjs l'oblige à
// suivre chaque changement de note).
test('Classement : « Dernière mise à jour du tableau » en haut, avant le tableau', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const updated = page.locator('.options-page--models .options-menu__table-updated')
    assert.equal(await updated.count(), 1)
    // La date vient de TABLE_UPDATED (shared/modelScores.ts), qui change à chaque note ou vitesse ajoutée.
    const { TABLE_UPDATED } = loadTsModule('shared/modelScores.ts')
    const expected = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${TABLE_UPDATED.on}T12:00:00Z`))
    assert.match(expected, /^\d{1,2} \S+ \d{4}$/)
    assert.equal((await updated.textContent()).replace(/[\u00a0\u202f]/g, ' '), `Dernière mise à jour du tableau : ${expected}`)
    assert.ok(await updated.isVisible(), 'la date se voit')
    const [updatedBottom, tableTop, size] = await page.evaluate(() => [
      document.querySelector('.options-page--models .options-menu__table-updated').getBoundingClientRect().bottom,
      document.querySelector('.options-page--models .options-menu__model-overview').getBoundingClientRect().top,
      parseFloat(getComputedStyle(document.querySelector('.options-page--models .options-menu__table-updated')).fontSize)
    ])
    assert.ok(updatedBottom <= tableTop, `la date (${updatedBottom}) doit être au-dessus du tableau (${tableTop})`)
    assert.ok(size >= 12, `texte trop petit pour Windows 11 : ${size} px`)
  })
})

// Étape 517 (Léo : « personne ne va faire de test : quand il installe, il voit tous les scores, de vitesse, de tout ») :
// une vitesse publiée par Jaris dit sur quelle carte elle a été mesurée ; une vitesse du test sur ce PC le dit aussi.
// Étape 555 (Léo : « dans vitesse ajoute GeForce RTX 3070, pour savoir sur quoi on a mesuré », puis « mets GeForce RTX
// en dessous de Vitesse, pas en dessous de tout ») : la carte de mesure est écrite UNE fois, sous le titre « Vitesse » ;
// seule une vitesse mesurée sur ce PC dit « ce PC » sous son chiffre. Vitesse : cinquième colonne (étape 556 : Images avant elle).
test('Classement : la colonne Vitesse dit d’où vient chaque vitesse (publiée sur RTX 3070, ou mesurée sur ce PC)', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const cell = (model) =>
      page.$eval(`.options-page--models tbody tr:has(.options-menu__model-name[title="${model}"]) td:nth-child(6)`, (td) => {
        const source = td.querySelector('.options-menu__speed-source')
        const value = [...td.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
        const below = source ? (() => {
          const range = document.createRange()
          range.selectNodeContents(td.firstChild)
          return source.getBoundingClientRect().top >= range.getBoundingClientRect().bottom - 1
        })() : null
        return { value, source: source?.textContent ?? null, below, title: td.getAttribute('title') }
      })
    // Vitesse publiée : le chiffre seul (la carte est sous le titre), le détail en infobulle.
    // Étape 556 (Léo : « on doit mettre 3,3 tokens par seconde ») : l'unité avec le chiffre.
    assert.deepEqual(await cell('ministral-3:3b'), { value: '88,2 tok/s', source: null, below: null, title: 'Mesurée par Jaris sur une RTX 3070 (8 Go), avec le test de vitesse' })
    // Étape 557 (Léo : « enlève ce PC, car personne ne va avoir ça sauf moi ») : rien sous une vitesse mesurée ici ;
    // l'infobulle le dit encore.
    assert.deepEqual(await cell('qwen3:1.7b'), { value: '160 tok/s', source: null, below: null, title: 'Mesurée sur ton PC (test de vitesse)' })
    assert.equal(await page.locator('.options-page--models tbody', { hasText: 'ce PC' }).count(), 0, '« ce PC » n’est plus écrit dans le tableau')
    // Sans vitesse : « — » seul, sans machine de mesure inventée.
    assert.deepEqual(await cell('gemma4:31b'), { value: '—', source: null, below: null, title: null })
    const header = await page.$eval('.options-page--models thead th:nth-child(6)', (th) => {
      const source = th.querySelector('.options-menu__speed-source')
      const button = th.querySelector('button').getBoundingClientRect()
      return { text: th.textContent.trim(), source: source?.textContent ?? null, below: source ? source.getBoundingClientRect().top >= button.bottom - 1 : null }
    })
    assert.match(header.text, /^Vitesse/)
    assert.equal(header.source, 'GeForce RTX 3070', 'la carte de mesure, une fois, sous le titre')
    assert.equal(header.below, true, '« GeForce RTX 3070 » sous « Vitesse », pas à côté')
    assert.equal(await page.locator('.options-page--models tbody .options-menu__speed-source', { hasText: 'GeForce' }).count(), 0, 'plus répété sous chaque vitesse')
    assert.equal(await page.getAttribute('.options-page--models thead th:nth-child(6)', 'title'), 'Vitesse de génération (tokens/s)')
    // Étape 556 (Léo, capture : « Vitesse est pas au même endroit… mettre GeForce RTX en bas, pas Vitesse en haut ») :
    // tous les titres commencent sur la même ligne ; « GeForce RTX 3070 » est la seule chose en dessous.
    const tops = await page.$$eval('.options-page--models thead th', (ths) =>
      ths.map((th) => {
        const label = th.querySelector('button') ?? th
        const range = document.createRange()
        range.selectNodeContents(label)
        return Math.round(range.getClientRects()[0].top)
      })
    )
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 2, `titres pas sur la même ligne : ${tops.join(', ')}`)
  }, "window.__overviewEntries = [{ model: 'ministral-3:3b', vramGb: 3, category: 'Rapide', usedIn: [], intelligence: 13.5, localSpeed: 88.2, localSpeedKind: 'published' }, { model: 'qwen3:1.7b', vramGb: 2, category: 'Rapide', usedIn: [], intelligence: null, localSpeed: 160, localSpeedKind: 'measured' }, { model: 'gemma4:31b', vramGb: 20, category: 'Puissant', usedIn: [], intelligence: 38.91, localSpeed: null, localSpeedKind: null }]")
})

// Étape 514 (Léo : « un bouton pour tester la vitesse de tous les modèles, choisir ceux que je veux ou tout, les mêmes
// questions pour tout le monde… comme l'analyse »).
test('test de vitesse : les modèles jamais mesurés, la taille à télécharger, puis le suivi modèle par modèle', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-menu__speed-test')
    const box = '.options-menu__speed-test'
    assert.match(await page.textContent(`${box} .options-menu__unscored-title`), /^Vitesse à mesurer \(2\) :$/)
    const lines = await page.locator(`${box} .options-menu__unscored-list li`).allTextContents()
    assert.equal(lines.length, 2, 'seulement les modèles jamais mesurés')
    assert.match(lines[0], /qwen3\.5:4b.*installé/)
    assert.match(lines[1], /gemma4:12b.*à télécharger \(≈ 8,1 Go\)/)
    assert.match(await page.textContent(`${box} .options-menu__unscored-total`), /^Modèles choisis : 2 — 8,1 Go à télécharger$/)
    assert.match(await page.textContent(box), /les 3 mêmes questions, avec les mêmes réglages/)
    // Trouvable : le bouton est là, avec son nom.
    await page.click(`${box} button:has-text("Tester la vitesse")`)
    assert.match(await page.textContent(`${box} .options-menu__unscored-confirm`), /téléchargés \(≈ 8,1 Go\), puis supprimés après le test/)
    await page.click(`${box} button:has-text("Lancer le test")`)
    await page.waitForFunction(() => Array.isArray(window.__speedTested))
    assert.deepEqual(await page.evaluate(() => window.__speedTested), ['qwen3.5:4b', 'gemma4:12b'])
    await page.evaluate(() => {
      window.__speedEvent({ type: 'progress', done: 0, total: 2 })
      window.__speedEvent({ type: 'measuring', model: 'qwen3.5:4b', question: 2, total: 3 })
    })
    // Étape 527 : l'écran se met à jour APRÈS l'évènement (rendu de React) — attendre, ne pas lire tout de suite
    // (sous la charge de la suite complète, la lecture immédiate voyait encore « Préparation… »).
    const label = (re) => page.waitForFunction(([sel, src]) => new RegExp(src).test(document.querySelector(sel)?.textContent ?? ''), [`${box} .options-menu__progress-label`, re.source])
    await label(/^Mesure de qwen3\.5:4b : question 2 sur 3…$/)
    await page.evaluate(() => {
      window.__speedEvent({ type: 'done', model: 'qwen3.5:4b', speed: 61.25 })
      window.__speedEvent({ type: 'downloading', model: 'gemma4:12b', percent: 42 })
    })
    await label(/^Téléchargement de gemma4:12b… 42 %$/)
    await page.evaluate(() => window.__speedEvent({ type: 'skipped', model: 'gemma4:12b', reason: 'trop gros pour ce PC' }))
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 2, `${box} .options-menu__unscored-results li`)
    const results = await page.locator(`${box} .options-menu__unscored-results li`).allTextContents()
    assert.deepEqual(results, ['qwen3.5:4b : 61,3 tokens/s', 'gemma4:12b : sauté — trop gros pour ce PC'])
    // Arrêt possible pendant tout le test.
    await page.click(`${box} button:has-text("Arrêter le test")`)
    await page.waitForFunction(() => window.__speedStopped === true)
    await page.evaluate(() => window.__finishSpeed({ tested: 1, stopped: true }))
    await page.waitForSelector(`${box} button:has-text("Nouveau test")`)
    assert.match(await page.textContent(`${box} .options-menu__progress-label`), /^Test de vitesse arrêté/)
  })
})

test('test de vitesse : « Choisir » coche n’importe quel modèle, même déjà mesuré, pour le remesurer', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    const box = '.options-menu__speed-test'
    await page.waitForSelector(box)
    await page.click(`${box} [role="radio"]:has-text("Choisir les modèles")`)
    const picks = page.locator(`${box} .options-menu__unscored-picks [role="checkbox"]`)
    assert.equal(await picks.count(), 3, 'tous les modèles, mesurés compris')
    assert.match(await picks.nth(0).textContent(), /lfm3:1\.7b.*installé · 182,2 tokens\/s/)
    assert.equal(await page.isDisabled(`${box} button:has-text("Tester la vitesse")`), true, 'rien de coché : rien à lancer')
    await picks.nth(0).click()
    assert.match(await page.textContent(`${box} .options-menu__unscored-total`), /^Modèles choisis : 1$/)
    await page.click(`${box} button:has-text("Tester la vitesse")`)
    await page.click(`${box} button:has-text("Lancer le test")`)
    await page.waitForFunction(() => Array.isArray(window.__speedTested))
    assert.deepEqual(await page.evaluate(() => window.__speedTested), ['lfm3:1.7b'])
    await page.evaluate(() => window.__finishSpeed())
    await page.waitForSelector(`${box} button:has-text("Nouveau test")`)
    assert.equal(await page.textContent(`${box} .options-menu__progress-label`), 'Test de vitesse terminé.')
  })
})

// Étape 516 : Léo m'envoie ses vitesses, publiées ensuite dans Jaris pour tout le monde (les utilisateurs ne testent rien).
test('test de vitesse : « Préparer le fichier à m’envoyer » dès qu’une vitesse est mesurée', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    const box = '.options-menu__speed-test'
    await page.waitForSelector(box)
    await page.click(`${box} button:has-text("Préparer le fichier à m'envoyer")`)
    await page.waitForFunction(() => window.__speedExported === 1)
    assert.match(await page.textContent(`${box} .options-menu__unscored-export [role="status"]`), /^Fichier prêt — modèles mesurés : 1\. Envoie-le-moi pour que leurs vitesses soient ajoutées à Jaris pour tout le monde\.$/)
  })
})

test('test de vitesse : aucune vitesse mesurée → pas de fichier à préparer', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    const box = '.options-menu__speed-test'
    await page.waitForSelector(box)
    assert.equal(await page.locator(`${box} button:has-text("Préparer le fichier à m'envoyer")`).count(), 0)
  }, "window.__speedModels = [{ model: 'qwen3.5:4b', sizeGb: 3.4, installed: true, speed: null, testedAt: null }]")
})

// Étape 542 (Léo : « il servait juste à mesurer la vitesse… donc il sert plus à rien ») : chaque modèle a une vitesse,
// mesurée ici ou publiée pour tout le monde → plus de bloc ; il revient pour un modèle sans vitesse, et lui seul y est.
for (const [name, models] of [
  ['tout est mesuré ici', "[{ model: 'lfm3:1.7b', sizeGb: 1.2, installed: true, speed: 182.2, testedAt: 'x', published: false }]"],
  ['tout est publié', "[{ model: 'lfm3:1.7b', sizeGb: 1.2, installed: false, speed: null, testedAt: null, published: true }]"]
]) {
  test(`test de vitesse : ${name} → plus de bloc de vitesse dans le Classement`, options, async () => {
    await withOptions(async (page) => {
      await openRanking(page)
      await page.waitForSelector('.options-page--models table')
      await page.waitForTimeout(300)
      assert.equal(await page.locator('.options-menu__speed-test').count(), 0)
    }, `window.__speedModels = ${models}`)
  })
}

test('test de vitesse : un nouveau modèle sans vitesse → le bloc revient, pour lui seul', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    const box = '.options-menu__speed-test'
    await page.waitForSelector(box)
    assert.deepEqual(await page.$$eval(`${box} .options-menu__unscored-list li`, (els) => els.map((el) => el.textContent.split(' : ')[0])), ['nouveau:4b'])
  }, "window.__speedModels = [{ model: 'lfm3:1.7b', sizeGb: 1.2, installed: false, speed: null, testedAt: null, published: true }, { model: 'nouveau:4b', sizeGb: 3, installed: false, speed: null, testedAt: null, published: false, memoryGb: null, memoryPublished: false }]")
})

// Léo, étape 129, sur la première version où SEULS les titres de colonne étaient cliquables : "je voit pas
// de truc pour filtrés dans tout les models". Le tri marchait (le test ci-dessous le prouvait déjà), mais
// rien ne le SIGNALAIT : un titre cliquable avait exactement la même police, la même couleur et la même
// taille qu'un titre normal. Ce test vérifie la COMMANDE VISIBLE, pas seulement le mécanisme — c'est
// précisément la distinction qui manquait pour attraper le problème avant livraison.
test('étape 601 : les titres de colonnes trient, flèche toujours visible ; plus de barre « Trier par »', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')

    // Étape 601 (maquette validée par Léo) : plus de pastilles « Trier par » — le tri est sur les titres de colonnes,
    // chacun avec sa flèche ↕ TOUJOURS visible (sans elle, un titre cliquable ressemble à du texte mort).
    assert.equal(await page.locator('.options-page--models .options-menu__sort-chip').count(), 0)
    const buttons = await page.$$eval('.options-page--models thead .options-menu__sort-button', (els) => els.map((el) => el.textContent?.trim()))
    assert.deepEqual(buttons, ['Intelligence ↕', 'Mémoire ↕', 'Contexte ↕', 'Vitesse ↕'], `titres triables attendus : ${buttons.join(', ')}`)
    const style = await page.$eval('.options-page--models thead .options-menu__sort-button', (el) => getComputedStyle(el).cursor)
    assert.equal(style, 'pointer', 'le titre doit se signaler comme cliquable')

    // Cliquer un titre trie pour de vrai, et le titre actif se distingue des autres.
    await page.locator('.options-menu__sort-button', { hasText: 'Intelligence' }).first().click()
    const pressed = await page.$$eval('.options-page--models .options-menu__sort-button', (els) =>
      els.filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.textContent?.trim())
    )
    assert.deepEqual(pressed, ['Intelligence ▼'], `un seul titre actif attendu : ${pressed.join(', ')}`)
    // Et le tableau suit la pastille : la meilleure note en tête.
    const first = await page.$eval('.options-page--models tbody tr .options-menu__model-name', (el) => el.title)
    assert.equal(first, 'gemma4:31b')
  })
})

// Léo, étape 128 : "ajoute pouvoir filtrer les models par la ram, par de la moin de vram a la plus, le plus
// rapide, le plus inteligent, le plus appelle outils" — un tri (pas un filtre) sur 4 colonnes, cliquables.
test('cliquer une colonne trie "Tous les modèles" ; une seconde fois inverse le sens', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')

    const models = () =>
      page.$$eval('.options-page--models tbody tr:not(.options-menu__model-row--future)', (rows) => rows.map((tr) => tr.querySelector('.options-menu__model-name')?.title))

    // Ordre par défaut (aucun tri actif) : celui renvoyé tel quel par getModelOverview.
    assert.deepEqual(await models(), ['ministral-3:3b', 'qwen3:1.7b', 'gemma4:31b'], 'ordre par défaut inattendu')

    // Premier clic sur "VRAM nécessaire" : croissante par défaut (Léo : "de la moin de vram a la plus").
    await page.locator('.options-menu__sort-button', { hasText: 'Mémoire' }).first().click()
    assert.deepEqual(await models(), ['qwen3:1.7b', 'ministral-3:3b', 'gemma4:31b'], 'tri croissant par VRAM attendu au premier clic')

    // Second clic sur la MÊME colonne : inverse le sens plutôt que de rester bloqué en croissant.
    await page.locator('.options-menu__sort-button', { hasText: 'Mémoire' }).first().click()
    assert.deepEqual(await models(), ['gemma4:31b', 'ministral-3:3b', 'qwen3:1.7b'], 'un second clic doit inverser le sens du tri')

    // Étape 533 : la note décroissante par défaut ; un modèle sans note finit toujours en dernier. Étape 555 : c'est
    // l'Intelligence Index d'Artificial Analysis (plus la note UGI).
    await page.locator('.options-menu__sort-button', { hasText: 'Intelligence' }).first().click()
    assert.deepEqual(await models(), ['gemma4:31b', 'ministral-3:3b', 'qwen3:1.7b'], 'du mieux noté au moins bien noté, sans note en dernier')
    await page.locator('.options-menu__sort-button', { hasText: 'Intelligence' }).first().click()
    assert.deepEqual(await models(), ['ministral-3:3b', 'gemma4:31b', 'qwen3:1.7b'], 'sens inversé : un modèle sans note reste en dernier')

    // Étape 608 : le contexte, le plus grand d'abord ; inconnu toujours en dernier. Le graphique garde ses trois lectures.
    await page.locator('.options-menu__sort-button', { hasText: 'Contexte' }).click()
    assert.deepEqual(await models(), ['gemma4:31b', 'ministral-3:3b', 'qwen3:1.7b'], 'le plus grand contexte en tête')
    await page.locator('.options-menu__sort-button', { hasText: 'Contexte' }).click()
    assert.deepEqual(await models(), ['ministral-3:3b', 'gemma4:31b', 'qwen3:1.7b'], 'sens inversé, contexte inconnu en dernier')
    assert.deepEqual(await page.$$eval('.models-chart__tab', (tabs) => tabs.map((tab) => tab.textContent)), ['Intelligence', 'Vitesse', 'Mémoire'])
  })
})

// Étape 370 (points de duel), étape 555 (Intelligence Index) : une note de 0 reste une vraie valeur — elle passe devant
// « pas de note », dans les deux sens.
test('tri par note : 0 est une vraie note, « — » toujours en dernier', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const models = () =>
      page.$$eval('.options-page--models tbody tr:not(.options-menu__model-row--future)', (rows) => rows.map((tr) => tr.querySelector('.options-menu__model-name')?.title))
    assert.equal(await page.$eval('.options-page--models tbody tr:nth-child(3) td:nth-child(2)', (td) => td.textContent.trim()), '0')
    await page.locator('.options-menu__sort-button', { hasText: 'Intelligence' }).first().click()
    assert.deepEqual(await models(), ['ministral-3:3b', 'gemma4:31b', 'qwen3:1.7b'], 'la meilleure note en tête, 0 avant « — »')
    await page.locator('.options-menu__sort-button', { hasText: 'Intelligence' }).first().click()
    assert.deepEqual(await models(), ['gemma4:31b', 'ministral-3:3b', 'qwen3:1.7b'], 'croissant : 0 en tête, « — » toujours en dernier')
  }, "window.__overviewEntries = [{ model: 'ministral-3:3b', vramGb: 3, category: 'Rapide', usedIn: [], intelligence: 13.5, localSpeed: null, localSpeedKind: null }, { model: 'qwen3:1.7b', vramGb: 2, category: 'Rapide', usedIn: [], intelligence: null, localSpeed: null, localSpeedKind: null }, { model: 'gemma4:31b', vramGb: 20, category: 'Puissant', usedIn: [], intelligence: 0, localSpeed: null, localSpeedKind: null }]")
})

// Étape 341 (Léo : « ajoute-le dans futur, en bas de tous les modèles, mets en rayure futur modèle »).
test('« Tous les modèles » : un futur modèle reste en bas, rayé, « Futur modèle », quel que soit le tri, et suit la recherche', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const last = () =>
      page.$$eval('.options-page--models tbody tr', (rows) => {
        const tr = rows[rows.length - 1]
        const td = tr.querySelector('td')
        return {
          title: tr.querySelector('.options-menu__model-name')?.title,
          future: tr.classList.contains('options-menu__model-row--future'),
          badge: tr.querySelector('.options-menu__future-badge')?.textContent,
          stripes: getComputedStyle(td).backgroundImage
        }
      })
    let row = await last()
    assert.equal(row.title, 'exemple-futur:8b', 'le futur modèle doit être la dernière ligne')
    assert.ok(row.future)
    assert.equal(row.badge, 'Futur modèle')
    assert.match(row.stripes, /repeating-linear-gradient/, `fond rayé attendu : ${row.stripes}`)
    // Le tri ne le remonte jamais : il reste en bas, même trié par VRAM décroissante (8,3 Go dépasse 3 Go).
    await page.locator('.options-menu__sort-button', { hasText: 'Mémoire' }).first().click()
    await page.locator('.options-menu__sort-button', { hasText: 'Mémoire' }).first().click()
    assert.equal((await last()).title, 'exemple-futur:8b')
    // La recherche le trouve seul, sans afficher « aucun modèle ».
    await page.fill('.options-menu__model-search', 'exemple-futur')
    const titles = await page.$$eval('.options-page--models tbody tr', (rows) => rows.map((tr) => tr.querySelector('.options-menu__model-name')?.title))
    assert.deepEqual(titles, ['exemple-futur:8b'])
    assert.equal(await page.$('.options-page--models .options-menu__model-search-empty'), null)
  })
})

// Étape 495 (Léo : « mets-le dans futur modèle », Olala mini d'OVHcloud, pas encore sur Ollama) : taille inconnue = « — »,
// jamais un chiffre deviné ; et la ligne rayée a autant de cases que l'en-tête (il en manquait une depuis le Duel Vision).
// Étape 510 : Olala mini retiré (Léo) ; le cas est gardé par un faux modèle du test, et Inkling 2 Mini vérifié.
// Étape 521 : Inkling 2 Mini et Nanbeige4.3 ne sont plus des futurs modèles (vrais candidats : test-hardwarescan-inkling).
test('« Tous les modèles » : futur modèle sans taille inventée, aligné sur les colonnes ; Inkling et Nanbeige plus rayés', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const row = await page.$$eval('.options-page--models tbody tr.options-menu__model-row--future', (rows) => {
      const tr = rows.find((r) => r.querySelector('.options-menu__model-name')?.title === 'exemple-sans-taille')
      return tr && {
        oldFuture: rows.some((r) => /inkling|nanbeige/i.test(r.querySelector('.options-menu__model-name')?.title ?? '')),
        muse15: rows.some((r) => /muse-glimmer-1\.5/i.test(r.querySelector('.options-menu__model-name')?.title ?? '')),
        olala: rows.some((r) => /olala/i.test(r.textContent)),
        cells: tr.children.length,
        header: document.querySelectorAll('.options-page--models thead th').length,
        size: tr.children[2].textContent.trim(),
        quant: tr.querySelector('.options-menu__quant') !== null,
        badge: tr.querySelector('.options-menu__future-badge')?.textContent
      }
    })
    assert.ok(row, 'futur modèle sans taille attendu')
    assert.equal(row.oldFuture, false, 'Inkling et Nanbeige ne sont plus des futurs modèles')
    assert.equal(row.olala, false, 'Olala mini retiré')
    // Étape 598 puis 607 : Muse Glimmer 1.5 et Mistral 5 Nano ont quitté les futurs modèles, pour être de vrais modèles
    // du catalogue (choix vérifiés dans test-hardwarescan-memory).
    assert.equal(row.muse15, false, 'Muse Glimmer 1.5 n’est plus un futur modèle')
    const futures = await page.$$eval('.options-page--models tbody tr.options-menu__model-row--future .options-menu__model-name', (cells) => cells.map((c) => c.title))
    assert.equal(futures.some((name) => name.startsWith('mistral-5-nano')), false, 'Mistral 5 Nano n’est plus un futur modèle')
    for (const file of ['electron/services/hardwareScan.ts', 'shared/modelScores.ts', 'scripts/benchmark-models.mjs']) {
      assert.match(readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), ...file.split('/')), 'utf8'), /'mistral-5-nano:95b-a7b-q4_K_M'/, file)
    }
    assert.equal(row.cells, row.header, `${row.cells} cases pour ${row.header} colonnes`)
    assert.equal(row.size, '—')
    assert.equal(row.quant, false, 'aucune version compressée tant qu’il n’est pas sur Ollama')
    assert.equal(row.badge, 'Futur modèle')
  })
})

// Étape 226 (Léo : « ajoute une barre de recherche à côté des filtres dans tous les modèles »).
test('« Tous les modèles » : la recherche est dans la barre des tris et filtre réellement le tableau', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    const models = () =>
      page.$$eval('.options-page--models tbody tr:not(.options-menu__model-row--future)', (rows) => rows.map((tr) => tr.querySelector('.options-menu__model-name')?.title))

    // Étape 601 : dans la même barre, sur la même ligne que « Mesurer le poids de tous les modèles ».
    const layout = await page.$eval('.options-page--models .options-menu__sort-bar', (bar) => {
      const input = bar.querySelector('.options-menu__model-search')
      const chip = bar.querySelector('.weigh-test__start')
      if (!input || !chip) return null
      const a = input.getBoundingClientRect()
      const b = chip.getBoundingClientRect()
      const style = getComputedStyle(input)
      return { sameRow: Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) < 6, radius: parseFloat(style.borderTopLeftRadius) }
    })
    assert.ok(layout, 'champ de recherche ou bouton du poids absent de la barre')
    assert.ok(layout.sameRow, 'la recherche doit être sur la même ligne que le bouton du poids')
    assert.ok(layout.radius > 8, `pilule attendue, coins droits du style général des champs : ${layout.radius}px`)

    await page.fill('.options-menu__model-search', 'qwen')
    assert.deepEqual(await models(), ['qwen3:1.7b'])
    // Ponctuation et majuscules ignorées : « GEMMA 4 » trouve gemma4:31b.
    await page.fill('.options-menu__model-search', 'GEMMA 4')
    assert.deepEqual(await models(), ['gemma4:31b'])

    // La recherche se combine avec le tri.
    await page.fill('.options-menu__model-search', '3')
    await page.locator('.options-menu__sort-button', { hasText: 'Mémoire' }).first().click()
    assert.deepEqual(await models(), ['qwen3:1.7b', 'ministral-3:3b', 'gemma4:31b'])

    // Aucun résultat : une phrase, jamais un tableau vide.
    await page.fill('.options-menu__model-search', 'introuvable')
    assert.equal(await page.$('.options-page--models .options-menu__model-overview'), null)
    const empty = await page.textContent('.options-page--models .options-menu__model-search-empty')
    assert.match(empty ?? '', /Aucun modèle ne correspond à « introuvable »/)
    // La barre reste là pour corriger la recherche.
    await page.fill('.options-menu__model-search', '')
    assert.equal((await models()).length, 3)
  })
})

/** Ligne « Image » du tableau des modèles (étape 174) : son texte, et la ligne d'explication juste dessous. */
async function imageRow(page, pick) {
  if (pick) await page.evaluate((p) => { window.__imagePick = p }, pick)
  await page.click('.options-menu__tab:has-text("Modèles")')
  await page.waitForSelector('.capacity-scan__tier-image')
  return page.evaluate(() => {
    const row = document.querySelector('.capacity-scan__tier-image')
    const next = row.nextElementSibling
    return {
      cells: [...row.cells].map((c) => c.textContent.trim()),
      note: next && next.classList.contains('capacity-scan__tier-upgrade') ? next.textContent.trim() : null,
      afterCode: row.previousElementSibling ? true : false
    }
  })
}

test('Modèles : une ligne « Image » avec le seul modèle d’image quand la machine le fait tourner', options, async () => {
  await withOptions(async (page) => {
    const row = await imageRow(page)
    // Étape 555 : quatre cases (rôle, modèle, vitesse, note) — la colonne des points de duel est partie.
    assert.deepEqual(row.cells, ['Image', 'FLUX 3 Image Klein Q6', '—', '—'])
    assert.equal(row.note, "Pas installé sur ce PC pour l'instant — clique « Retester la configuration » (environ 8 Go).", 'pas encore installé : dit, avec le même bouton que les autres modèles')
  })
})

/** Ligne « Vidéo » (04/10/2026, Léo : « ajoute vidéo et le modèle vidéo »). */
async function videoRow(page, pick, ramGb) {
  await page.evaluate(([p, r]) => { if (p) window.__videoPick = p; if (r) window.__ramGb = r }, [pick ?? null, ramGb ?? null])
  await page.click('.options-menu__tab:has-text("Modèles")')
  await page.waitForSelector('.capacity-scan__tier-video')
  return page.evaluate(() => {
    const row = document.querySelector('.capacity-scan__tier-video')
    const next = row.nextElementSibling
    return {
      cells: [...row.cells].map((c) => c.textContent.trim()),
      note: next && next.classList.contains('capacity-scan__tier-upgrade') ? next.textContent.trim() : null,
      afterImage: Boolean(row.previousElementSibling?.closest('tbody') && document.querySelector('.capacity-scan__tier-image') !== row),
      hardware: document.querySelector('.capacity-scan__tier-hardware')?.textContent ?? ''
    }
  })
}

test('Modèles : une ligne « Vidéo » avec le modèle vidéo et sa meilleure qualité, et la RAM arrondie', options, async () => {
  await withOptions(async (page) => {
    const row = await videoRow(page, null, 63.161624908447266)
    assert.deepEqual(row.cells, ['Vidéo', 'FastWan 2.2 TI2V 5B', '—', '—'])
    assert.equal(row.note, "Pas installé sur ce PC pour l'instant — télécharge-le depuis le mode Vidéo.")
    assert.ok(row.afterImage, 'la ligne Vidéo suit la ligne Image')
    assert.match(row.hardware, /63 Go de RAM/)
    assert.doesNotMatch(row.hardware, /63\.16/)
  })
})

test('Modèles : vidéo impossible → « Aucun modèle », avec la raison', options, async () => {
  await withOptions(async (page) => {
    const row = await videoRow(page, { model: null, qualityLabel: null, quality: null, reason: 'carte graphique trop petite (6 Go de VRAM, il en faut 8 ou plus)' })
    assert.deepEqual(row.cells.slice(0, 2), ['Vidéo', 'Aucun modèle'])
    assert.equal(row.note, 'Pas assez de puissance pour la vidéo : carte graphique trop petite (6 Go de VRAM, il en faut 8 ou plus).')
  })
})

test('Modèles : pas assez de puissance → « Aucun modèle », avec la raison', options, async () => {
  await withOptions(async (page) => {
    const row = await imageRow(page, { model: null, reason: 'carte graphique trop petite (4 Go de VRAM, il en faut 6 ou plus)' })
    assert.equal(row.cells[1], 'Aucun modèle')
    assert.equal(row.note, 'Pas assez de puissance pour dessiner : carte graphique trop petite (4 Go de VRAM, il en faut 6 ou plus).')
  })
})

test('Modèles : modèle d’image déjà téléchargé → aucune note de téléchargement', options, async () => {
  await withOptions(async (page) => {
    const row = await imageRow(page, { model: 'FLUX 3 Image Klein Q6', reason: null, installed: true })
    assert.equal(row.cells[1], 'FLUX 3 Image Klein Q6')
    assert.equal(row.note, null)
  })
})

test('Voix : le test du mot « Jaris » regroupe les essais en tableau — réussites, puis chaque mot raté avec son nombre de fois', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Déclencher l")')
    const row = page.locator('.options-menu__row', { hasText: 'Tester le mot « Jaris »' })
    await row.locator('button').click()
    assert.equal(await page.evaluate(() => window.__wakeTest), 'on')
    await page.waitForSelector('.options-menu__wake-test')
    assert.match(await page.textContent('.options-menu__wake-test-summary'), /dis « Jaris »/)

    // Étape 187 (Léo : « fais un tableau avec par exemple réussi 10, Jain 5 fois, Onal 10 fois »).
    await page.evaluate(() => {
      const heard = (text, matched, tooShort = false) => window.__emitWakeHeard({ text, matched, tooShort, peak: 0.5 })
      heard('Jaris.', true)
      heard('Rice.', false)
      heard('Jain', false)
      heard('Jaice.', true)
      heard('Rice?', false)
      heard('', false, true)
    })
    await page.waitForFunction(() => document.querySelectorAll('.options-menu__wake-test-table tbody tr').length === 4)
    assert.equal(await page.textContent('.options-menu__wake-test-summary'), 'Reconnu : 2 sur 6')
    const rows = await page.$$eval('.options-menu__wake-test-table tbody tr', (els) =>
      els.map((tr) => [...tr.cells].map((td) => td.textContent).concat(tr.className))
    )
    assert.deepEqual(rows, [
      ['Reconnu', '2', 'options-menu__mic-result--ok'],
      ['« Rice »', '2', 'options-menu__mic-result--bad'],
      ['« Jain »', '1', 'options-menu__mic-result--bad'],
      ['Son trop court ou trop faible', '1', 'options-menu__mic-result--bad']
    ])

    await row.locator('button').click()
    assert.equal(await page.evaluate(() => window.__wakeTest), 'off', 'Arrêter doit vraiment arrêter le test côté Jaris')
    assert.equal(await page.locator('.options-menu__wake-test-table tbody tr').count(), 4, 'le tableau reste lisible après l’arrêt')
  })
})

// Étape 188 (l'ami de Léo : « il parle, il entend rien ») : un test envoyé à une écoute qui charge encore
// ne recevait jamais de réponse, et l'écran restait muet comme si le micro était en cause.
test('Voix : le test micro dit POURQUOI il ne démarre pas quand l’écoute charge encore', options, async () => {
  await withOptions(async (page) => {
    await page.evaluate(() => {
      window.__listeningIssue = "L'écoute démarre encore. Au premier lancement, Jaris télécharge la transcription (environ 2,5 Go) : réessaie dans quelques minutes."
    })
    const row = page.locator('.options-menu__row', { hasText: 'Tester le micro' })
    await row.locator('button').click()
    await page.waitForSelector('.options-menu__voice-test-issue')
    assert.match(await page.textContent('.options-menu__voice-test-issue'), /télécharge la transcription/)
    assert.equal(await row.locator('button').textContent(), 'Tester', 'le bouton ne doit pas rester bloqué sur « Arrêter »')
    assert.equal(await page.locator('.options-menu__mic-bars').count(), 0, 'pas de barres vides qui font croire à un micro muet')

    const color = await page.$eval('.options-menu__voice-test-issue', (el) => getComputedStyle(el).color)
    assert.notEqual(color, 'rgb(0, 0, 0)', 'le message doit être habillé par le CSS de Jaris')

    // Même garde sur le test du mot « Jaris », message affiché sous CE test-là (étape 542 : dans sa rubrique).
    await page.click('.options-menu__tab:has-text("Déclencher l")')
    const wakeRow = page.locator('.options-menu__row', { hasText: 'Tester le mot « Jaris »' })
    await wakeRow.locator('button').click()
    await page.waitForFunction(() => document.querySelectorAll('.options-menu__voice-test-issue').length === 1)
    assert.equal(await wakeRow.locator('button').textContent(), 'Tester')
    assert.equal(await page.evaluate(() => window.__wakeTest), undefined)
  })
})

// Étape 553 (test singe) : un test refusé par le main avec une ERREUR (pas un « started: false ») laissait le bouton bloqué
// sur « Arrêter » sans un mot — une promesse rejetée que personne ne lisait.
test('étape 553 : test micro et mot « Jaris » en erreur — la vraie raison s’affiche, le bouton revient à « Tester »', options, async () => {
  await withOptions(async (page) => {
    await page.evaluate(() => { window.__listeningThrows = 'Le programme d’écoute ne répond pas.' })
    await page.click('.options-menu__tab:has-text("Voix")')
    const row = page.locator('.options-menu__row', { hasText: 'Tester le micro' })
    await row.locator('button').click()
    await page.waitForSelector('.options-menu__voice-test-issue')
    assert.match(await page.textContent('.options-menu__voice-test-issue'), /ne répond pas/)
    assert.equal(await row.locator('button').textContent(), 'Tester', 'le bouton reste bloqué sur « Arrêter »')

    await page.click('.options-menu__tab:has-text("Déclencher l")')
    const wakeRow = page.locator('.options-menu__row', { hasText: 'Tester le mot « Jaris »' })
    await wakeRow.locator('button').click()
    await page.waitForFunction(() => document.querySelector('.options-menu__voice-test-issue')?.textContent.includes('ne répond pas'))
    assert.equal(await wakeRow.locator('button').textContent(), 'Tester')
  })
})

test('Voix : un flux de silence total désigne Windows (micro coupé ou bloqué), un son faible désigne le micro', options, async () => {
  await withOptions(async (page) => {
    const row = page.locator('.options-menu__row', { hasText: 'Tester le micro' })
    await row.locator('button').click()
    assert.equal(await page.evaluate(() => window.__micTest), 'on')
    await page.evaluate(() => window.__emitMicDone({ detected: false, silentStream: true }))
    await page.waitForSelector('.options-menu__mic-result--bad')
    assert.match(await page.textContent('.options-menu__mic-result--bad'), /Confidentialité.*Microphone/)

    await row.locator('button').click()
    await page.evaluate(() => window.__emitMicDone({ detected: false, silentStream: false }))
    await page.waitForFunction(() => /trop faible/.test(document.querySelector('.options-menu__mic-result--bad')?.textContent ?? ''))

    await row.locator('button').click()
    await page.evaluate(() => window.__emitMicDone({ detected: true, silentStream: false }))
    await page.waitForSelector('.options-menu__mic-result--ok')
    assert.match(await page.textContent('.options-menu__mic-result--ok'), /Micro détecté/)
  })
})

// Étape 354 (design) : la carte des modèles avait son propre contour clair DANS la carte « Ce que ta machine fait
// tourner » — une carte dans la carte. Dans Options, elle est à plat.
test('Modèles : la carte des modèles n’est pas une carte dans la carte (étape 354)', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.waitForSelector('.options-menu__group .capacity-scan__tier')
    const tier = await page.$eval('.options-menu__group .capacity-scan__tier', (el) => {
      const style = getComputedStyle(el)
      return { border: style.borderTopWidth, background: style.backgroundColor }
    })
    assert.equal(tier.border, '0px')
    assert.equal(tier.background, 'rgba(0, 0, 0, 0)')
  })
})

// Jusqu'à la version 0.49.1, getProfile n'avait ni « catch » ni nouvel essai : un profil illisible au premier essai
// laissait `profile` à null pour toujours, et chaque interrupteur sortait sans rien dire.
test('Voix : profil illisible au premier essai -> le vrai message, puis Jaris relit le profil tout seul', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    const error = page.locator('.options-menu__error')
    await error.waitFor()
    assert.equal(await error.textContent(), 'Le profil est verrouillé par un autre programme.')
    // Relu deux secondes plus tard : le message s'efface, et l'interrupteur enregistre vraiment.
    await error.waitFor({ state: 'detached', timeout: 6000 })
    await page.getByRole('switch', { name: "Bips d'interface" }).click()
    assert.deepEqual(await page.evaluate(() => window.__patched), [{ soundEffectsEnabled: false }])
  }, 'window.__profileFailures = 1')
})

test('Voix : un réglage non enregistré revient à sa valeur réelle, et le message dit pourquoi', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    const beeps = page.getByRole('switch', { name: "Bips d'interface" })
    assert.equal(await beeps.getAttribute('aria-checked'), 'true')
    await beeps.click()
    await page.locator('.options-menu__error').waitFor()
    assert.equal(await page.textContent('.options-menu__error'), 'Disque plein : réglage non enregistré.')
    assert.equal(await beeps.getAttribute('aria-checked'), 'true', 'l’interrupteur ne montre pas un état que Jaris n’applique pas')
  }, 'window.__patchFails = true')
})

// Un dialogue natif (window.confirm) fait perdre le focus à la fenêtre : Jaris se repliait en widget (piège de l'étape 93).
test('Général : « Supprimer l’historique » demande confirmation dans la page, jamais par un dialogue natif', options, async () => {
  await withOptions(async (page) => {
    const dialogs = []
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message())
      void dialog.dismiss()
    })
    await page.click('.options-menu__tab:has-text("Général")')
    await page.getByRole('button', { name: "Supprimer l'historique" }).click()
    const confirm = page.getByRole('group', { name: "Supprimer définitivement tout l'historique des conversations ?" })
    await confirm.waitFor()
    await confirm.getByRole('button', { name: 'Annuler' }).click()
    assert.equal(await page.evaluate(() => window.__historyCleared ?? false), false, 'Annuler ne supprime rien')
    await page.getByRole('button', { name: "Supprimer l'historique" }).click()
    await page.getByRole('group', { name: "Supprimer définitivement tout l'historique des conversations ?" }).getByRole('button', { name: 'Supprimer' }).click()
    await page.waitForFunction(() => window.__historyCleared === true)
    await page.waitForSelector('.options-menu__history-empty')
    assert.deepEqual(dialogs, [], 'aucun dialogue natif')
  }, "window.__history = [{ id: 'h1', timestamp: Date.now(), transcript: 'Quelle heure est-il ?', reply: 'Il est midi.' }]")
})

test('accessibilité : onglet affiché marqué, voix nommées, menus du micro et du haut-parleur nommés, pas de <main> imbriqué', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Voix")')
    await page.waitForSelector('.options-menu__voice-picker')
    assert.deepEqual(
      await page.$$eval('.options-menu__tab', (tabs) => tabs.map((tab) => [tab.textContent, tab.getAttribute('aria-current')])),
      [['Ce que Jaris sait faire', null], ['Voix', 'page'], ["Déclencher l'écoute", null], ['Modèles', null], ['Jaris partout', null], ['Outils MCP', null], ['Général', null]]
    )
    // Pastilles de voix : plus seulement « M1 », mais ce qu'elle est, et laquelle est choisie.
    const m1 = page.getByRole('button', { name: 'M1 : Vive, énergique' })
    assert.equal(await m1.getAttribute('aria-pressed'), 'false')
    assert.equal(await page.getByRole('button', { name: 'M3 : Autoritaire, confiante' }).getAttribute('aria-pressed'), 'true')
    // Les menus déroulants portent le nom de leur ligne (SettingRow), et sa description.
    const mic = page.getByRole('combobox', { name: 'Micro utilisé' })
    assert.equal(await mic.count(), 1)
    assert.match(await mic.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')).textContent), /Changer de micro|Aucun micro/)
    assert.equal(await page.getByRole('combobox', { name: 'Haut-parleur utilisé' }).count(), 1)
    assert.equal(await page.locator('main').count(), 0, 'App.tsx a déjà son <main> : Options n’en ajoute pas un second')
    await page.click('.options-menu__tab:has-text("Général")')
    assert.equal(await page.getByRole('combobox', { name: 'Langue' }).count(), 1)
  })
})

// Étape 447 (Léo, capture du Classement : « c'est pas centré ? ») : dans chaque colonne chiffrée, le titre et les
// valeurs (scores, VRAM, vitesse) sont centrés l'un sous l'autre, au lieu d'être collés à gauche.
// Étape 555 : le chiffre de vitesse ET la machine de mesure écrite dessous (« GeForce RTX 3070 ») sont centrés aussi.
test('Classement : titres et valeurs des colonnes chiffrées centrés l’un sous l’autre', options, async () => {
  await withOptions(async (page) => {
    await measureModelsTable(page, 1366, 768)
    const columns = await page.evaluate(() => {
      const headers = [...document.querySelectorAll('.options-page--models thead th')]
      const row = document.querySelector('.options-page--models tbody tr')
      const cells = [...row.querySelectorAll('td')]
      const center = (el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2 }
      // Le texte lui-même (pas sa case) : une valeur collée à droite dans une case large serait vue décalée.
      const textCenter = (td) => {
        const node = [...td.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim())
        if (!node) return center(td)
        const range = document.createRange()
        range.selectNodeContents(node)
        // Étape 601 : la note a une petite barre à sa gauche — c'est l'ensemble (barre + chiffre) qui est centré.
        const bar = td.querySelector('.options-menu__score-bar')
        if (bar) {
          const [a, b] = [bar.getBoundingClientRect(), range.getBoundingClientRect()]
          return (Math.min(a.left, b.left) + Math.max(a.right, b.right)) / 2
        }
        return center(range)
      }
      return headers
        .map((th, i) => ({ th, td: cells[i] }))
        .filter(({ th }) => th.classList.contains('options-menu__col-num'))
        .map(({ th, td }) => {
          const title = th.querySelector('button') ?? th
          // Étape 555 (Léo) : « GeForce RTX 3070 » est écrit une fois, sous le titre « Vitesse ».
          const source = th.querySelector('.options-menu__speed-source')
          return {
            // Étape 555 : le titre « Vitesse » a « GeForce RTX 3070 » écrit dessous ; le nom est celui du bouton.
            name: title.textContent.trim(),
            cell: Math.round(center(td)),
            title: Math.round(center(title)),
            value: Math.round(textCenter(td)),
            source: source ? Math.round(textCenter(source)) : null
          }
        })
    })
    // Étape 555 : VRAM, Intelligence, Vitesse.
    assert.deepEqual(columns.map((c) => c.name.replace(/\s*↕$/, '')), ['Intelligence', 'Mémoire', 'Contexte', 'Images', 'Vitesse'])
    for (const c of columns) {
      assert.ok(Math.abs(c.value - c.cell) <= 3, `${c.name} : valeur décalée dans sa colonne (${c.value} pour un centre à ${c.cell})`)
      assert.ok(Math.abs(c.title - c.cell) <= 3, `${c.name} : titre décalé dans sa colonne (${c.title} pour un centre à ${c.cell})`)
    }
    const speed = columns.find((c) => c.name.startsWith('Vitesse'))
    assert.ok(speed.source !== null, 'le titre « Vitesse » dit sur quelle carte les vitesses publiées ont été mesurées')
    assert.ok(Math.abs(speed.source - speed.cell) <= 3, `« GeForce RTX 3070 » décalé dans sa colonne (${speed.source} pour un centre à ${speed.cell})`)
  })
})

// Étape 522 (capture de Léo : Ollama mis à jour en 0.40.18, Inkling 2 Mini absent de « Vitesse à mesurer ») : la liste
// n'était lue qu'une fois. Une nouvelle version d'Ollama la fait relire. Étape 533 : « Modèles à tester » n'existe plus.
test('étape 522 : Ollama mis à jour, Classement ouvert — « Vitesse à mesurer » relue', options, async () => {
  await withOptions(async (page) => {
    await openRanking(page)
    await page.waitForSelector('.options-menu__speed-test')
    const speed = () => page.evaluate(() => [...document.querySelectorAll('.options-menu__speed-test .options-menu__unscored-list li')].map((li) => li.textContent))
    assert.ok(!(await speed()).some((x) => /inkling/i.test(x)))
    await page.evaluate(() => {
      const ink = 'inkling-2-mini:26b-a5b-iq4_NL'
      window.__speedModels = [{ model: ink, sizeGb: 18.3, installed: false, speed: null, testedAt: null }]
      window.__emitOllamaStatus({ current: '0.40.18', latest: '0.40.18', outdated: false, embedded: true })
    })
    await page.waitForFunction(() => [...document.querySelectorAll('.options-menu__speed-test .options-menu__unscored-list li')].some((li) => /inkling/i.test(li.textContent)))
  })
})

// Étape 538 (Léo : « on peut couper le son dans Options ») : « Son au démarrage », activé par défaut, enregistré au clic.
test('étape 538 : Général → « Son au démarrage », activé par défaut, coupé au clic (profil)', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    const toggle = page.locator('[role="switch"][aria-label="Son au démarrage"]')
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await toggle.click()
    await page.waitForFunction(() => (window.__patched ?? []).some((c) => 'startupSound' in c))
    assert.equal(JSON.stringify(await page.evaluate(() => window.__patched.find((c) => 'startupSound' in c))), '{"startupSound":false}')
  })
})

// Étape 545 (Léo : « pouvoir choisir le thème dans les paramètres, par défaut celui du système »).
test('étape 545 : Général → « Thème », Système par défaut, Clair/Sombre enregistrés dans le profil', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    const select = page.locator('select[aria-label="Thème"]')
    await select.waitFor()
    assert.equal(await select.inputValue(), 'system')
    assert.deepEqual(await select.evaluate((el) => [...el.options].map((o) => `${o.value}:${o.textContent}`)), ['system:Système', 'light:Clair', 'dark:Sombre'])
    await select.selectOption('dark')
    await page.waitForFunction(() => (window.__patched ?? []).some((c) => 'theme' in c))
    assert.equal(JSON.stringify(await page.evaluate(() => window.__patched.find((c) => 'theme' in c))), '{"theme":"dark"}')
    assert.equal(await select.inputValue(), 'dark')
  })
})

// Étape 542 (Léo : « utilise pas … plus …, juste ça enregistre : on fait le raccourci qu'on veut et c'est bon »).
test('Déclencher l’écoute : un clic sur la case, les touches voulues, c’est enregistré ; la vraie raison d’un refus', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Déclencher l")')
    const talk = page.getByRole('button', { name: 'Parler à Jaris' })
    const show = page.getByRole('button', { name: "Montrer à Jaris (entourer l'écran)" })
    assert.equal(await talk.textContent(), '+ (pavé num.)', '« + » du pavé numérique tant que rien n’est changé')
    // Léo : « enlève la ligne Touche + du pavé numérique, on a mis Parler à Jaris ».
    assert.doesNotMatch(await page.textContent('.options-menu__section--ecoute'), /Touche « \+ »/)
    assert.equal(await show.textContent(), 'Cliquer pour choisir', 'pas de raccourci par défaut pour « Montrer »')
    // Un seul bouton par ligne : pas de « Modifier » ni de touches séparées par des « + ».
    assert.equal(await page.locator('.options-menu__section--ecoute .shortcut-recorder button:has-text("Modifier")').count(), 0)

    await show.click()
    assert.equal(await show.textContent(), 'Appuie sur les touches…')
    assert.deepEqual(await page.evaluate(() => window.__recording), [true], 'Jaris rend ses raccourcis pendant l’enregistrement')
    // Une touche seule ou un modificateur seul ne termine rien.
    await page.keyboard.press('a')
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    assert.equal(await page.evaluate(() => window.__shortcuts), undefined)
    await page.keyboard.press('KeyE')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    await page.waitForFunction(() => document.querySelector(`[aria-label="Montrer à Jaris (entourer l'écran)"]`).textContent === 'Ctrl+Maj+E')
    assert.deepEqual(await page.evaluate(() => window.__shortcuts), [['show', 'Control+Shift+E']])
    assert.deepEqual(await page.evaluate(() => window.__recording), [true, false], 'raccourcis rendus à Jaris après')

    // Refusé par le main (déjà pris par une autre application) : la vraie raison, sous la case.
    await page.evaluate(() => { window.__shortcutRefusal = 'Ce raccourci est déjà pris par une autre application. Choisis-en un autre.' })
    await talk.click()
    await page.keyboard.press('Control+Alt+KeyK')
    await page.waitForSelector('.shortcut-recorder__error')
    assert.match(await page.textContent('.shortcut-recorder__error'), /déjà pris par une autre application/)
    assert.equal(await talk.textContent(), '+ (pavé num.)', 'l’ancien raccourci reste')
    // Le cas de Léo : la touche + du pavé choisie pour « Parler à Jaris » est acceptée (plus de doublon avec une ligne à part).
    await page.evaluate(() => { window.__shortcutRefusal = null; window.__shortcuts = [] })
    await talk.click()
    await page.keyboard.press('Control+Alt+KeyJ')
    await page.waitForFunction(() => document.querySelector('[aria-label="Parler à Jaris"]').textContent === 'Ctrl+Alt+J')
    await talk.click()
    await page.keyboard.press('NumpadAdd')
    await page.waitForFunction(() => document.querySelector('[aria-label="Parler à Jaris"]').textContent === '+ (pavé num.)')
    assert.deepEqual(await page.evaluate(() => window.__shortcuts), [['talk', 'Control+Alt+J'], ['talk', 'numadd']])

    // Échap annule sans rien changer ; la croix retire le raccourci.
    await page.evaluate(() => { window.__shortcutRefusal = null; window.__shortcuts = [] })
    await show.click()
    await page.keyboard.press('Escape')
    assert.equal(await show.textContent(), 'Ctrl+Maj+E')
    await page.click(`.shortcut-recorder:has([aria-label="Montrer à Jaris (entourer l'écran)"]) .shortcut-recorder__remove`)
    await page.waitForFunction(() => document.querySelector(`[aria-label="Montrer à Jaris (entourer l'écran)"]`).textContent === 'Cliquer pour choisir')
    assert.deepEqual(await page.evaluate(() => window.__shortcuts), [['show', null]])
    // La case en cours d'enregistrement se voit (liseré turquoise de l'orbe).
    await show.click()
    const border = await show.evaluate((el) => getComputedStyle(el).borderTopColor)
    assert.notEqual(border, await talk.evaluate((el) => getComputedStyle(el).borderTopColor))
  })
})

// Étape 543 (Léo, captures d'Options : « règle les bugs, espace et arrondi ») : l'étape Tailscale était une boîte carrée,
// d'un autre fond, collée à la carte du dessus ; « Mémoire des modèles » touchait le haut de sa carte.
test('étape 543 : Options — l’étape Tailscale a la forme d’une carte, « Mémoire des modèles » a de l’air', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Jaris partout")')
    await page.waitForSelector('.phone-access__step')
    const phone = await page.evaluate(() => {
      const step = document.querySelector('.phone-access__step')
      const card = document.querySelector('.phone-access .options-menu__group-rows')
      const s = getComputedStyle(step), c = getComputedStyle(card)
      return { radius: s.borderTopLeftRadius, cardRadius: c.borderTopLeftRadius, bg: s.backgroundColor, cardBg: c.backgroundColor, gap: step.getBoundingClientRect().top - card.getBoundingClientRect().bottom }
    })
    assert.equal(phone.radius, phone.cardRadius, 'coins de l’étape différents des cartes')
    assert.equal(phone.bg, phone.cardBg, 'fond de l’étape différent des cartes')
    assert.ok(phone.gap >= 14, `étape collée à la carte du dessus (${phone.gap} px)`)
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.waitForSelector('.memory-mode__title')
    const air = await page.evaluate(() => {
      const title = document.querySelector('.memory-mode__title').getBoundingClientRect()
      return title.top - document.querySelector('.memory-mode').closest('.options-menu__group-rows').getBoundingClientRect().top
    })
    assert.ok(air >= 14, `« Mémoire des modèles » à ${air} px du haut de sa carte`)
  }, "window.__phoneAccess = { enabled: true, state: 'login', message: null, address: null, devices: [] }")
})

// Étape 544 (Léo, capture de la page Téléphone : « pourquoi ça met connecter ton téléphone, et en bas téléphones
// connectés, déconnecter ? ») : la liste des téléphones et « Se déconnecter de Tailscale » n'apparaissent qu'une fois
// Tailscale connecté (prêt, ou dernière étape Funnel) — jamais pendant le démarrage, la connexion ou une erreur.
for (const [state, shown] of [['starting', false], ['login', false], ['error', false], ['enable_funnel', true], ['ready', true]]) {
  test(`étape 544 : téléphone « ${state} » — téléphones connectés et déconnexion ${shown ? 'affichés' : 'cachés'}`, options, async () => {
    await withOptions(async (page) => {
      await page.click('.options-menu__tab:has-text("Jaris partout")')
      await page.waitForSelector('.phone-access')
      await page.waitForTimeout(100)
      const text = await page.textContent('.phone-access')
      assert.equal(text.includes('Téléphones connectés'), shown, 'groupe « Téléphones connectés »')
      assert.equal(text.includes('Se déconnecter de Tailscale'), shown, '« Se déconnecter de Tailscale »')
      if (state === 'ready') {
        // « Aucun téléphone pour l'instant » a de l'air sous le titre de sa carte (mesuré sur le texte lui-même).
        const air = await page.evaluate(() => {
          const empty = document.querySelector('.phone-access__empty')
          const range = document.createRange()
          range.selectNodeContents(empty)
          return range.getBoundingClientRect().top - empty.closest('.options-menu__group-rows').getBoundingClientRect().top
        })
        assert.ok(air >= 14, `« Aucun téléphone » à ${air} px du haut de sa carte`)
      }
    }, `window.__phoneAccess = { enabled: true, state: '${state}', message: ${state === 'error' ? "'Tailscale ne répond pas'" : 'null'}, address: ${state === 'ready' ? "'https://pc.ts.net'" : 'null'}, devices: [] }`)
  })
}

// Étape 547 (audit, mesures) : une carte d'un seul réglage avait 19 px d'air au-dessus et 33 px dessous ; les barres de
// choix de voix (4×14 px) et ses flèches (19×30 px) étaient presque impossibles à viser ; une marche sous « En tout ».
test('étape 547 : Options — air égal en haut et en bas des cartes, choix de voix faciles à viser, Classement sans marche', options, async () => {
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    const select = page.locator('select[aria-label="Thème"]')
    await select.waitFor()
    const air = await select.evaluate((el) => {
      const card = el.closest('.options-menu__group-rows').getBoundingClientRect()
      const label = el.closest('.options-menu__row').querySelector('.options-menu__row-label, .options-menu__label, span, div')
      const row = el.closest('.options-menu__row').getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return { top: Math.round(box.top - card.top), bottom: Math.round(card.bottom - box.bottom), row: Math.round(row.height), label: !!label }
    })
    assert.ok(Math.abs(air.top - air.bottom) <= 3, `air au-dessus ${air.top} px, dessous ${air.bottom} px`)
    await page.click('.options-menu__tab:has-text("Voix")')
    await page.waitForSelector('.options-menu__dot')
    const targets = await page.evaluate(() => ({
      dot: (() => { const r = document.querySelector('.options-menu__dot').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] })(),
      arrow: (() => { const r = document.querySelector('.options-menu__arrow').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] })()
    }))
    assert.ok(targets.dot[0] >= 14 && targets.dot[1] >= 28, `barre de voix ${targets.dot.join('×')} px`)
    assert.ok(targets.arrow[0] >= 36 && targets.arrow[1] >= 36, `flèche ${targets.arrow.join('×')} px`)
    await openRanking(page)
    const step = await page.evaluate(() =>
      [...document.querySelectorAll('.options-menu__model-overview tr:last-child th, .options-menu__model-overview tr:last-child td')].map((cell) => getComputedStyle(cell).borderBottomWidth)
    )
    assert.ok(step.length > 0 && step.every((width) => width === '0px'), `traits sous la dernière ligne : ${step.join(', ')}`)
  })
})

// Étape 601 (maquette validée par Léo : « c'est parfait, il doit rester comme ça ») : le graphique du Classement, à la
// manière d'Artificial Analysis — une barre par modèle noté, du plus grand au plus petit, trois lectures.
for (const width of [1200, 760]) {
  test(`étape 601 : le graphique du Classement — barres triées, couleurs selon ce PC, trois onglets, rien qui déborde (${width} px)`, options, async () => {
    await withOptions(async (page) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.evaluate(() => {
        const e = (model, vramGb, fit, usedIn, intelligence, speed) => ({ model, vramGb, fit, category: 'Puissant', readsImages: true, usedIn, intelligence, localSpeed: speed, localSpeedKind: speed === null ? null : 'published', quantization: 'Q4_K_M' })
        window.__overviewEntries = [
          e('petit:1b', 1.5, 'gpu', [], 3, 200),
          e('muse-glimmer-1.5:30b-q4_K', 19.2, 'ram', ['Élevé'], 31, 4.6),
          e('hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M', 27.8, 'none', [], 14, null),
          e('sans-note:9b', 9, 'ram', [], null, 30)
        ]
      })
      await openRanking(page)
      await page.waitForSelector('.options-page--models .models-chart__col')
      const read = () =>
        page.evaluate(() => {
          const card = document.querySelector('.models-chart').getBoundingClientRect()
          const cols = [...document.querySelectorAll('.models-chart__col')]
          const names = [...document.querySelectorAll('.models-chart__name span')]
          return {
            values: cols.map((c) => c.querySelector('.models-chart__value').textContent),
            states: cols.map((c) => c.className.replace('models-chart__col ', '').replace('models-chart__col--', '')),
            heights: cols.map((c) => Math.round(c.querySelector('.models-chart__bar').getBoundingClientRect().height)),
            names: names.map((n) => n.textContent),
            namesInside: names.every((n) => { const r = n.getBoundingClientRect(); return r.bottom <= card.bottom + 0.5 && r.width > 0 }),
            colors: cols.map((c) => getComputedStyle(c.querySelector('.models-chart__bar')).backgroundColor),
            docOverflow: document.documentElement.scrollWidth > window.innerWidth,
            cardInside: card.right <= window.innerWidth + 0.5
          }
        })
      let chart = await read()
      // Intelligence (par défaut) : du mieux noté au moins bien noté ; un modèle sans note n'a pas de barre.
      assert.deepEqual(chart.values, ['31', '14', '3'])
      assert.deepEqual(chart.names, ['muse-glimmer-1.5:30b', 'K2-Horizon-MoVA-36B-A4B', 'petit:1b'], 'noms sans la qualité, dans l’ordre des barres')
      assert.deepEqual(chart.states, ['used', 'big', 'fits'], 'utilisé par Jaris, trop gros, tourne sur ce PC')
      assert.ok(chart.heights[0] > chart.heights[1] && chart.heights[1] > chart.heights[2] && chart.heights[2] >= 3, `hauteurs : ${chart.heights}`)
      assert.equal(new Set(chart.colors).size, 3, `trois couleurs distinctes : ${chart.colors}`)
      assert.equal(chart.colors[0], 'rgb(51, 230, 200)', 'le turquoise de l’orbe pour les modèles que Jaris utilise')
      // Thème clair : un turquoise plus soutenu, le même serait illisible sur fond blanc.
      await page.emulateMedia({ colorScheme: 'light' })
      assert.equal((await read()).colors[0], 'rgb(11, 138, 120)')
      await page.emulateMedia({ colorScheme: 'dark' })
      assert.ok(chart.namesInside, 'les noms en biais restent dans la carte du graphique')
      assert.ok(!chart.docOverflow && chart.cardInside, 'aucun défilement de côté de la page')
      // Les trois onglets, un vrai clic : Mémoire puis Vitesse changent les barres.
      const tabs = page.locator('.models-chart__tab')
      assert.deepEqual(await tabs.allTextContents(), ['Intelligence', 'Vitesse', 'Mémoire'])
      await tabs.nth(2).click()
      chart = await read()
      assert.deepEqual(chart.values, ['27,8', '19,2', '9', '1,5'], 'Mémoire : tous les modèles, du plus lourd au plus léger')
      await tabs.nth(1).click()
      chart = await read()
      assert.deepEqual(chart.values, ['200', '30', '4,6'], 'Vitesse : un modèle sans vitesse n’a pas de barre')
      assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true')
      // La recherche ne filtre que le tableau : le graphique garde tous les modèles.
      await page.fill('.options-menu__model-search', 'petit')
      assert.equal(await page.locator('.options-page--models tbody tr:not(.options-menu__model-row--future)').count(), 1)
      assert.equal(await page.locator('.models-chart__col').count(), 3)
      // Dans le tableau aussi, le nom est sans la qualité ; elle reste dans l'étiquette, le nom complet en infobulle.
      await page.fill('.options-menu__model-search', 'muse')
      const row = await page.$eval('.options-page--models tbody tr .options-menu__model-name', (el) => ({ shown: el.firstChild.textContent, title: el.title, quant: el.querySelector('.options-menu__quant')?.textContent }))
      assert.deepEqual(row, { shown: 'muse-glimmer-1.5:30b', title: 'muse-glimmer-1.5:30b-q4_K', quant: 'Q4_K_M' })
    })
  })
}

// Étape 601 (Léo : « fais-moi un bouton pour tout retester les poids », « poids il fait poids et vitesse fait vitesse ») :
// le bouton « Mesurer le poids de tous les modèles », son déroulé, et sa disparition quand les poids sont publiés.
test('étape 601 : « Mesurer le poids de tous les modèles » — confirmation, suivi modèle par modèle, fichier à envoyer', options, async () => {
  await withOptions(async (page) => {
    const model = (name, sizeGb, installed, memoryGb = null, memoryPublished = false) => ({ model: name, sizeGb, installed, speed: 50, testedAt: '2026-11-23T10:00:00Z', published: true, memoryGb, memoryPublished })
    await page.evaluate((list) => { window.__speedModels = list }, [model('petit:1b', 1.2, true), model('gros:30b-q4_K', 19.2, false)])
    await openRanking(page)
    const start = page.locator('.weigh-test__start')
    await start.waitFor()
    assert.equal(await start.textContent(), 'Mesurer le poids de tous les modèles')
    // Toutes les vitesses sont publiées : pas de bloc « Tester la vitesse » (vitesse fait vitesse, poids fait poids).
    assert.equal(await page.locator('.options-menu__speed-test').count(), 0)
    assert.equal(await page.locator('.weigh-test__export').count(), 0, 'rien de mesuré ici : rien à envoyer')
    await start.click()
    const confirm = await page.textContent('.weigh-test__panel')
    assert.match(confirm, /Poids à mesurer \(2\)/)
    assert.match(confirm, /Aucune question n'est posée/)
    assert.match(confirm.replace(/[\u00a0\u202f]/g, ' '), /téléchargés \(≈ 19,2 Go\), un à la fois, puis supprimés/)
    await page.click('.weigh-test__panel button:has-text("Lancer le test")')
    await page.waitForFunction(() => Array.isArray(window.__weighTested))
    assert.deepEqual(await page.evaluate(() => window.__weighTested), ['petit:1b', 'gros:30b-q4_K'])
    assert.equal(await page.evaluate(() => window.__speedTested ?? null), null, 'aucun test de vitesse lancé')
    const label = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.weigh-test__panel .options-menu__progress-label')?.textContent ?? ''), re.source)
    await page.evaluate(() => { window.__speedEvent({ type: 'progress', done: 1, total: 2 }); window.__speedEvent({ type: 'weighing', model: 'gros:30b-q4_K' }) })
    await label(/^Mesure du poids de gros:30b…$/)
    await page.evaluate(() => {
      window.__speedEvent({ type: 'weighed', model: 'petit:1b', memoryGb: 2.1, vramGb: 2.1 })
      window.__speedEvent({ type: 'weighed', model: 'gros:30b-q4_K', memoryGb: 19, vramGb: 6.1 })
    })
    await page.waitForFunction(() => document.querySelectorAll('.weigh-test__panel .options-menu__unscored-results li').length === 2)
    const lines = (await page.locator('.weigh-test__panel .options-menu__unscored-results li').allTextContents()).map((l) => l.replace(/[\u00a0\u202f]/g, ' '))
    assert.deepEqual(lines, ['petit:1b : 2,1 Go, dont 2,1 Go sur la carte', 'gros:30b : 19 Go, dont 6,1 Go sur la carte'])
    // Fin : les poids mesurés ici ne sont pas encore publiés — le fichier à envoyer est proposé.
    await page.evaluate((list) => { window.__speedModels = list; window.__finishSpeed({ tested: 2 }) }, [model('petit:1b', 1.2, true, 2.1), model('gros:30b-q4_K', 19.2, false, 19)])
    await label(/^Poids mesurés\.$/)
    await page.locator('.weigh-test__export').waitFor()
    await page.click('.weigh-test__export')
    await page.waitForFunction(() => window.__speedExported === 1)
  })
})

test('étape 601 : poids publiés pour tous les modèles — le bouton disparaît ; un nouveau modèle le fait revenir pour lui seul', options, async () => {
  await withOptions(async (page) => {
    const model = (name, memoryPublished) => ({ model: name, sizeGb: 2, installed: true, speed: 50, testedAt: '2026-11-23T10:00:00Z', published: true, memoryGb: null, memoryPublished })
    await page.evaluate((list) => { window.__speedModels = list }, [model('a:1b', true), model('b:2b', true)])
    await openRanking(page)
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    await page.waitForTimeout(200)
    assert.equal(await page.locator('.weigh-test').count(), 0)
    assert.equal(await page.locator('.options-menu__model-search').count(), 1, 'la recherche reste')
  })
  await withOptions(async (page) => {
    const model = (name, memoryPublished) => ({ model: name, sizeGb: 2, installed: true, speed: 50, testedAt: '2026-11-23T10:00:00Z', published: true, memoryGb: null, memoryPublished })
    await page.evaluate((list) => { window.__speedModels = list }, [model('a:1b', true), model('nouveau:3b', false)])
    await openRanking(page)
    await page.locator('.weigh-test__start').click()
    assert.match(await page.textContent('.weigh-test__panel'), /Poids à mesurer \(1\)/)
    await page.click('.weigh-test__panel button:has-text("Lancer le test")')
    await page.waitForFunction(() => Array.isArray(window.__weighTested))
    assert.deepEqual(await page.evaluate(() => window.__weighTested), ['nouveau:3b'])
  })
})

// Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller ») : la version Store garde tout dans
// l'appli, que Windows efface avec elle ; un dossier resté ailleurs le dit, avec le bouton qui le ramène.
test('version Store : Options dit si Windows effacera tout, et comment changer de disque', options, async () => {
  const folder = (extra) => `window.__store = true; window.__folder = ${JSON.stringify({ root: 'C:\\x', items: [{ label: 'les conversations', path: 'C:\\Users\\Léo\\AppData\\Local\\Packages\\Moulard.Jaris_5g9va5hqem6jc\\LocalCache\\Jaris\\jaris-data' }], ...extra })};`
  const cases = [
    { name: 'dedans', extra: { outsidePackage: false }, says: /Windows l'efface en entier quand tu désinstalles Jaris/, buttons: ['Changer de disque…'] },
    { name: 'dehors', extra: { outsidePackage: true }, says: /hors de l'appli : Windows ne l'effacera pas/, buttons: ['Changer de disque…', "Tout ranger dans l'appli"] },
    // Partagé avec le Jaris de l'installeur .exe : le ramener viderait le dossier de l'autre.
    { name: 'partage', extra: { outsidePackage: true, sharedWithClassic: true }, says: /hors de l'appli/, buttons: ['Changer de disque…'] }
  ]
  for (const { name, extra, says, buttons } of cases) {
    await withOptions(async (page) => {
      await page.click('.options-menu__tab:has-text("Général")')
      const row = page.locator('.setting-row, .options-menu__row').filter({ hasText: 'Dossier de Jaris' }).last()
      await row.waitFor()
      assert.match(await row.innerText(), says, name)
      assert.deepEqual(await row.locator('button').allInnerTexts(), buttons, name)
      for (const width of [760, 1200]) {
        await page.setViewportSize({ width, height: 900 })
        const cut = await row.evaluate((el) => [...el.querySelectorAll('button')].some((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > innerWidth) || el.scrollWidth > el.clientWidth + 1)
        assert.equal(cut, false, `${name} ${width} px : texte coupé`)
      }
      await row.getByRole('button', { name: 'Changer de disque…' }).click()
      const steps = page.locator('.store-disk')
      assert.equal(await steps.locator('li').count(), 3)
      const gaps = await steps.evaluate((el) => [el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom, el.nextElementSibling.getBoundingClientRect().top - el.getBoundingClientRect().bottom])
      assert.ok(gaps.every((gap) => gap >= 8), `la carte colle à ses voisines : ${gaps}`)
      await steps.scrollIntoViewIfNeeded()
      if (process.env.JARIS_SHOTS) await page.screenshot({ path: join(process.env.JARIS_SHOTS, `options-dossier-${name}.png`) })
      assert.equal(await page.evaluate(() => window.__folderActions), undefined, 'rien ne se passe avant le bouton')
      await steps.getByRole('button', { name: 'Fermer Jaris et ouvrir Windows' }).click()
      await page.waitForFunction(() => window.__folderActions?.length === 1)
      if (buttons.length === 2) {
        await row.getByRole('button', { name: buttons[1] }).click()
        await page.waitForFunction(() => window.__folderActions?.length === 2)
        assert.equal(JSON.stringify(await page.evaluate(() => window.__folderActions)), '[null,"bringIn"]')
      }
    }, folder(extra))
  }
  // Installeur .exe : le bouton d'avant, rien de tout ça.
  await withOptions(async (page) => {
    await page.click('.options-menu__tab:has-text("Général")')
    const row = page.locator('.setting-row, .options-menu__row').filter({ hasText: 'Dossier de Jaris' }).last()
    assert.deepEqual(await row.locator('button').allInnerTexts(), ['Déplacer…'])
    assert.doesNotMatch(await row.innerText(), /désinstalle/)
  })
})
