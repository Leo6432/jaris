import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 265 (Léo, capture à l'appui : « il y a plein de petits bugs ») : la VRAIE fenêtre de Jaris (App.tsx
 * entier, CSS compilé), avec la barre de titre façon Windows 11 active — celle où Windows pose ses propres
 * boutons réduire/agrandir/fermer par-dessus, en haut à droite (titleBarOverlay, 3 x 46 px sur 40 px).
 *
 * Défauts couverts, tous trouvés en photographiant chaque écran puis en MESURANT :
 *  - le Cerveau s'ouvrait en calque plein écran : « Ouvrir le dossier » et « Fermer » passaient sous ces
 *    boutons de Windows ;
 *  - les écrans du premier lancement n'avaient aucune barre de titre (fenêtre impossible à déplacer) ;
 *  - sur une fenêtre étroite, la liste écrasait le contenu à 160 px de large ;
 *  - des textes à 8,7-11 px, sous le minimum de Windows 11 (12 px).
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-window-chrome-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from './src/App'

const flags = window.__flags || {}
const conv = [
  { id: 'b', title: 'Relance facture client', createdAt: '2026-10-08T09:00:00Z', updatedAt: '2026-10-08T09:00:00Z' },
  { id: 'a', title: 'Recette de crêpes', createdAt: '2026-10-07T09:00:00Z', updatedAt: '2026-10-07T09:00:00Z' }
]
const known = {
  getProfile: async () => (flags.noProfile ? null : { name: 'Léo', capacityScanDone: !flags.scan, models: {}, changelogSeen: flags.changelogSeen }),
  // Étape 546 : ce que l'écran enregistre dans le profil (la page « Nouveautés » marque la dernière version vue).
  patchProfile: async (change) => {
    if (window.__patchFails) throw new Error('Disque plein : réglage non enregistré.')
    ;(window.__patched ||= []).push(change)
    return null
  },
  getRuntimeSetupStatus: async () => (flags.runtime ? { ready: false, missing: ['Python'] } : { ready: true, missing: [] }),
  getSetupStatus: async () => ({ ready: true, missing: [] }),
  getWindowChrome: async () => ({ titleBar: true }),
  setShownEmotion: (emotion) => { (window.__shownEmotions ||= []).push(emotion) },
  getWidgetMode: async () => 'voice',
  // Étape 553 (test singe) : « Nouvelle conversation » refusée par le main.
  createConversation: async () => {
    if (flags.createFails) throw new Error('Impossible d’écrire la nouvelle conversation : disque plein.')
    return { conversations: [], activeId: null }
  },
  getNewModels: async () => [],
  getAppVersion: async () => '0.0.0',
  listConversations: async () => ({ conversations: conv, activeId: 'b' }),
  getChatHistory: async () => flags.history ?? [{ role: 'user', content: 'Bonjour' }, { role: 'assistant', content: 'Bonjour Léo !' }],
  getGeneratedApps: async () => [{ path: '/a', label: 'Minuteur de cuisine', timestamp: Date.now() }],
  // Conversations du mode Code (code-conversations.json, tenu par le main), lues de façon SYNCHRONE : un vrai objet
  // ici, pas la promesse que le Proxy renverrait.
  loadCodeConversations: () => ({ repos: [], conversations: {} }),
  // Étape 571 : des images et des vidéos, pour la recherche de tout Jaris (flags.media).
  listGeneratedImages: async () => (flags.media ? [{ fileName: 'chat-roux.png', label: 'Un chat roux sur un toit', timestamp: Date.now() }] : []),
  listGeneratedVideos: async () => (flags.media ? [{ fileName: 'vagues.mp4', label: 'Des vagues au coucher du soleil', timestamp: Date.now() }] : []),
  selectConversation: async (id) => {
    window.__selected = id
    return { conversations: conv, activeId: id }
  },
  getImageStudioStatus: async () => ({ supported: true, capable: true, reason: null, installed: !!flags.media, qualities: [{ id: 'q4', label: 'Q4', installed: !!flags.media, downloadLabel: '6,6 Go' }] }),
  getVideoStudioStatus: async () => ({ supported: true, capable: true, reason: null, installed: !!flags.media, qualities: [{ id: 'light', label: 'Légère', installed: !!flags.media, downloadLabel: '12 Go' }] }),
  getConversationHistory: async () => [],
  // Étape 555 : le Classement, un bouton direct de la barre — une ligne au format réel (ModelOverviewEntry).
  getModelOverview: async () => ({ vramGb: 8, codeModel: 'qwen2.5-coder:7b', entries: [{ model: 'qwen3:1.7b', vramGb: 2, category: 'Rapide', usedIn: [], intelligence: 6, localSpeed: 160, localSpeedKind: 'measured' }] }),
  // Étape 392 : une réponse du Chat qui reste en cours tant que le test ne la libère pas.
  sendChatMessage: () => new Promise((resolve) => { window.__finishChat = () => resolve({ role: 'assistant', content: 'Voilà.' }) }),
  getMemoryGraph: async () => ({ nodes: [{ id: 'Léo', isCenter: true }, { id: 'Travail' }], links: [{ source: 'Léo', target: 'Travail' }] }),
  // Étape 614 : la page « Futur Jaris » (elle remplace la page Machine de l'étape 437) lit où en est notre modèle.
  futureModelGet: async () => ({ model: { progress: 0.123, parameters: 990723072, updatedAt: Date.now() - 300000, exams: [{ progress: 0.02, score: 6.1, levels: [7, 7, 7, 4] }, { progress: 0.12, score: 24.5, levels: [30, 25, 28, 15] }] }, failed: false }),
  // Étape 593 : l'état des versions — rien de lu au montage (vérification pas finie), puis diffusé par le main.
  getAppVersionStatus: async () => null,
  getOllamaVersionStatus: async () => null,
  onAppVersionStatus: (cb) => { window.__appStatus = cb; return () => {} },
  onOllamaVersionStatus: (cb) => { window.__ollamaStatus = cb; return () => {} },
  // Étape 597 : les boutons « Mettre à jour » hors d'Options — le test décide quand la mise à jour finit, et comment.
  get storeBuild() { return Boolean(flags.store) },
  openStoreUpdates: async () => { window.__storeOpened = (window.__storeOpened ?? 0) + 1 },
  updateApp: () => { window.__updateCalls = [...(window.__updateCalls ?? []), 'jaris']; return new Promise((resolve) => { window.__finishUpdate = resolve }) },
  updateOllama: () => { window.__updateCalls = [...(window.__updateCalls ?? []), 'ollama']; return new Promise((resolve) => { window.__finishUpdate = resolve }) },
  onUpdateProgress: (cb) => { window.__updateProgress = cb; return () => {} },
  // Étape 622 : « + » pressé, Jaris ouvert derrière une autre application.
  onFocusChatInput: (cb) => { window.__focusChat = cb; return () => {} },
  // Étape 541 : les tâches planifiées, tenues ici comme le ferait le main (ce que l'écran envoie est gardé dans __saved).
  scheduledTasksList: async () => ({ tasks: window.__tasks || [], running: null }),
  scheduledTasksSave: async (draft) => {
    ;(window.__saved ||= []).push(draft)
    const tasks = window.__tasks || []
    window.__tasks = draft.id ? tasks.map((x) => (x.id === draft.id ? { ...x, ...draft } : x)) : [...tasks, { ...draft, id: 't' + (tasks.length + 1), since: new Date().toISOString() }]
    return { tasks: window.__tasks, running: null }
  },
  scheduledTasksDelete: async (id) => {
    window.__tasks = (window.__tasks || []).filter((x) => x.id !== id)
    return { tasks: window.__tasks, running: null }
  },
  scheduledTasksRunNow: async (id) => {
    window.__ranNow = id
    return { tasks: window.__tasks || [], running: null }
  }
}
window.jaris = new Proxy(known, {
  get(target, key) {
    if (key in target) return target[key]
    if (String(key).startsWith('on')) return () => () => {}
    return async () => null
  }
})
createRoot(document.getElementById('root')).render(<App />)
`

let pageHtml = null
let outDir = null

function buildPage() {
  if (pageHtml) return pageHtml
  outDir = mkdtempSync(join(tmpdir(), 'jaris-window-chrome-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({
      entryPoints: [entryPath],
      bundle: true,
      format: 'iife',
      jsx: 'automatic',
      alias: { '@': join(projectRoot, 'src') },
      loader: { '.png': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
      define: { 'process.env.NODE_ENV': '"production"' },
      outfile: bundlePath,
      logLevel: 'silent'
    })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

/** try/finally : une assertion qui échoue ne doit pas laisser Chromium ouvert (node --test ne finirait pas). */
/** JARIS_SHOTS=<dossier> : enregistre aussi les captures montrées à Léo (sinon, un chemin jetable). */
function shot(name) {
  const dir = process.env.JARIS_SHOTS || tmpdir()
  mkdirSync(dir, { recursive: true })
  return join(dir, name)
}

async function withPage(run, { width = 1000, height = 760, flags = {} } = {}) {
  const html = buildPage()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage({ viewport: { width, height } })
    // Dans la page elle-même, avant le bundle : `addInitScript` ne s'applique pas à `setContent` (aucune
    // navigation), et les écrans du premier lancement n'auraient alors jamais été affichés — le test
    // passait sans rien vérifier, repéré en remettant le défaut exprès.
    await page.setContent(html.replace('<div id="root"></div>', `<div id="root"></div><script>window.__flags = ${JSON.stringify(flags)}</script>`))
    await run(page)
  } finally {
    await browser.close()
  }
}

/** Ce qui, de visible et d'interactif (ou de lisible), tombe sous les boutons de Windows. */
async function underWindowButtons(page) {
  return page.evaluate(() => {
    const W = innerWidth
    const hits = []
    for (const el of document.querySelectorAll('button, a, input, select, textarea, h1, h2, h3, p')) {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1 || r.top >= 40 || r.bottom <= 0 || r.right <= W - 138) continue
      if (getComputedStyle(el).visibility === 'hidden') continue
      hits.push(`${el.tagName.toLowerCase()} « ${(el.textContent || '').trim().slice(0, 30)} »`)
    }
    return hits
  })
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

test('aucun écran du rail ne met un bouton sous réduire/agrandir/fermer de Windows (Cerveau compris)', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    for (const label of ['Chat', 'Vocal', 'Code', 'Image', 'Vidéo', 'Options', 'Cerveau']) {
      // Étape 542 : les Options ont leur propre colonne — on en sort par « Retour à Jaris ».
      if (await page.isVisible('.rail__item:has-text("Retour à Jaris")')) await page.click('.rail__item:has-text("Retour à Jaris")')
      await page.click(`.rail__item:has-text("${label}")`)
      await page.waitForTimeout(300)
      assert.deepEqual(await underWindowButtons(page), [], `écran ${label}`)
    }
    // Le Cerveau s'affiche dans la zone principale, sous la barre de titre, avec son bouton de dossier.
    const folder = await page.locator('.memory-brain__actions button:has-text("Ouvrir le dossier")').boundingBox()
    assert.ok(folder && folder.y >= 40, `« Ouvrir le dossier » à ${folder?.y}px du haut`)
  })
})

for (const [name, flags, screen] of [
  ['bienvenue', { noProfile: true }, '.app__onboarding'],
  ['installation', { runtime: true }, '.runtime-setup'],
  ['configuration', { scan: true }, '.capacity-scan']
]) {
  test(`premier lancement (${name}) : la fenêtre garde une barre de titre pour être déplacée`, options, async () => {
    await withPage(
      async (page) => {
        await page.waitForSelector(screen)
        await page.waitForSelector('.titlebar', { timeout: 3000 })
        const drag = await page.evaluate(() => getComputedStyle(document.querySelector('.titlebar')).webkitAppRegion)
        assert.equal(drag, 'drag')
        assert.deepEqual(await underWindowButtons(page), [])
      },
      { flags }
    )
  })
}

test('fenêtre étroite : la colonne repliée, ouverte par-dessus la conversation, refermée au choix', options, async () => {
  await withPage(
    async (page) => {
      await page.waitForSelector('.rail__item')
      await page.click('.rail__item:has-text("Chat")')
      // Étape 540 : sous 900 px, repliée par défaut (la barre d'icônes).
      assert.ok((await page.locator('.app-rail').boundingBox()).width <= 64, 'colonne ouverte par défaut')
      await page.click('.app-sidebar__collapse')
      await page.waitForSelector('.app-sidebar:not([hidden]) .workspace__item')
      const mainWidth = await page.evaluate(() => document.querySelector('.app-main').getBoundingClientRect().width)
      assert.ok(mainWidth > 380, `zone principale écrasée à ${Math.round(mainWidth)} px`)
      await page.click('.app-sidebar .workspace__item:has-text("Recette")')
      await page.waitForTimeout(200)
      assert.equal(await page.isVisible('.app-sidebar'), false, 'la colonne reste ouverte par-dessus la conversation choisie')
    },
    { width: 480, height: 600 }
  )
})

test('aucun texte sous 12 px (minimum de Windows 11) dans le Chat, l’Agent vocal et les Options', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    const tiny = []
    for (const label of ['Chat', 'Vocal', 'Options']) {
      await page.click(`.rail__item:has-text("${label}")`)
      await page.waitForTimeout(300)
      const found = await page.evaluate(() => {
        const out = []
        for (const el of document.querySelectorAll('body *')) {
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1)
          if (!own) continue
          const r = el.getBoundingClientRect()
          if (r.width < 1 || r.height < 1) continue
          const size = parseFloat(getComputedStyle(el).fontSize)
          if (size < 11.9) out.push(`${el.className} (${size}px) « ${el.textContent.trim().slice(0, 25)} »`)
        }
        return out
      })
      tiny.push(...found.map((f) => `${label} : ${f}`))
    }
    assert.deepEqual(tiny, [])
  })
})

test('style ChatGPT : aucune couleur vive dans la fenêtre (plus de violet ni de bleu repris de Windows)', options, async () => {
  // Étape 266 (Léo : « ça fait trop application Windows avec la couleur violet ») : Jaris recopiait la couleur
  // d'accent de Windows — violette chez Léo — dans le rail, les boutons, la barre de saisie. Tout ce qui
  // habille la fenêtre doit maintenant être gris. Seules exceptions voulues : le logo (une image) et le
  // point vert « Local » de la colonne, qui veut dire « ça marche ».
  for (const scheme of ['dark', 'light']) {
    await withPage(async (page) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForSelector('.rail__item')
      const colored = []
      for (const label of ['Chat', 'Vocal', 'Options']) {
        await page.click(`.rail__item:has-text("${label}")`)
        await page.waitForTimeout(300)
        colored.push(...(await page.evaluate(() => {
          const out = []
          const vivid = (c) => {
            const m = c.match(/rgba?\(([^)]+)\)/)
            if (!m) return false
            const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number)
            return a > 0.05 && Math.max(r, g, b) - Math.min(r, g, b) > 24
          }
          for (const el of document.querySelectorAll('.app-shell *')) {
            if (el.closest('.panel__status-dot, svg, img, canvas, .options-menu__voice-picker')) continue
            const r = el.getBoundingClientRect()
            if (r.width < 1 || r.height < 1) continue
            const cs = getComputedStyle(el)
            for (const prop of ['backgroundColor', 'color', 'borderTopColor']) {
              if (vivid(cs[prop])) out.push(`${el.className} ${prop} ${cs[prop]}`)
            }
          }
          return out
        })).map((c) => `${label} : ${c}`))
      }
      assert.deepEqual([...new Set(colored)], [], `thème ${scheme}`)
    })
  }
})

// Étape 540 (Léo, capture de ChatGPT : « les modes en haut, en bas les conversations, et pas 2 colonnes ») : UNE
// colonne — remplace la disposition façon Codex de l'étape 269. Les écrans sans liste (Vocal, Classement, Cerveau)
// gardent la colonne, sans liste ; repliée, elle redevient la barre d'icônes.
test('façon ChatGPT : une seule colonne — modes en haut, liste au milieu, outils en bas ; pas de liste en Vocal ni dans le Cerveau', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    const rail0 = await page.locator('.app-rail').boundingBox()
    assert.ok(rail0.width >= 250 && rail0.width <= 270, `colonne de ${rail0.width}px`)
    // Étape 273 : pas de bouton Widget. Étape 355 puis Léo : Duel et Classement derrière « Plus ». Étape 437 : Machine ;
    // étape 474 : « Support » (le Discord de Jaris), en bas. Étape 541 : « Tâches planifiées », sous les modes.
    // Étape 546 : « Nouveautés », en tête du groupe du bas. Étape 555 : Duel retiré, plus de « Plus » — le Classement est
    // un mode de la barre comme les autres.
    assert.equal(await page.locator('.app-rail .rail__item').count(), 12, 'les 6 modes (Classement compris), « Tâches planifiées » et les 5 outils')
    assert.deepEqual(
      await page.locator('.app-rail .app-rail__group:not(.app-rail__group--tasks):not(.app-rail__group--end) .rail__label').allTextContents(),
      ['Vocal', 'Chat', 'Code', 'Image', 'Vidéo', 'Classement']
    )
    assert.equal(await page.locator('.app-rail .app-rail__group--tasks .rail__item').count(), 1, 'entrée « Tâches planifiées »')
    assert.deepEqual(await page.locator('.app-rail__group--end .rail__label').allTextContents(), ['Nouveautés', 'Futur Jaris', 'Cerveau', 'Support', 'Options'])
    const support = page.locator('.app-rail__group--end a.rail__item:has-text("Support")')
    assert.equal(await support.getAttribute('href'), 'https://discord.gg/dVAQV7eJtr')
    assert.equal(await support.getAttribute('target'), '_blank', 'ouvert dans le navigateur de Windows (setWindowOpenHandler)')
    assert.equal(await support.evaluate((el) => getComputedStyle(el).textDecorationLine), 'none')
    const box = await support.boundingBox()
    const options = await page.locator('.app-rail__group--end .rail__item:has-text("Options")').boundingBox()
    assert.deepEqual([box.width, box.height], [options.width, options.height], 'même taille que ses voisins')
    assert.equal(await page.locator('.app-rail .rail__item[title*="widget" i]').count(), 0, 'bouton Widget revenu')
    // Les modes commencent par Vocal (l'entrée « Tâches planifiées » est au-dessus, dans son propre groupe).
    assert.equal(await page.locator('.app-rail .app-rail__group:not(.app-rail__group--tasks):not(.app-rail__group--end) .rail__item').first().getAttribute('title'), 'Agent vocal', 'Vocal n’est pas le premier mode')
    // Les noms des modes se lisent (plus des icônes seules).
    assert.ok(await page.isVisible('.app-rail .rail__label:has-text("Code")'), 'noms des modes cachés')
    await page.click('.rail__item:has-text("Chat")')
    await page.waitForSelector('.app-sidebar:not([hidden]) .workspace__item')
    // La liste est DANS la colonne, entre les modes et les outils.
    const order = await page.evaluate(() => {
      const top = (sel) => document.querySelector(sel).getBoundingClientRect().top
      return [top('.app-rail__group .rail__item'), top('.app-sidebar'), top('.app-rail__group--end')]
    })
    assert.ok(order[0] < order[1] && order[1] < order[2], `ordre : ${order.join(' < ')}`)
    // Seule la conversation ouverte a un fond ; le mode en cours, pas (Léo : « pourquoi la conv, le chat et nouvelle
    // conversation sont sélectionnés ? »).
    const bg = (sel) => page.$eval(sel, (el) => getComputedStyle(el).backgroundColor)
    // La souris reste sur le mode cliqué (fond de survol) : l'écarter et laisser finir la transition avant de mesurer.
    await page.mouse.move(700, 400)
    await page.waitForFunction(() => document.getAnimations().length === 0, null, { timeout: 3000 }).catch(() => undefined)
    assert.equal(await bg('.app-rail .rail__item--active'), 'rgba(0, 0, 0, 0)', 'le mode en cours a un fond')
    assert.equal(await bg('.app-rail .panel__new .workspace__new'), 'rgba(0, 0, 0, 0)', '« Nouvelle conversation » a un fond')
    assert.equal(await page.$eval('.app-rail .rail__item--active', (el) => getComputedStyle(el).fontWeight), '650', 'mode en cours en gras')
    // Étape 555 : plus d'écran Duel ; le Classement s'ouvre d'un clic, comme les autres modes.
    for (const [label, listed] of [['Vocal', false], ['Chat', true], ['Code', true], ['Image', true], ['Classement', false], ['Options', true], ['Cerveau', false], ['Vocal', false], ['Chat', true]]) {
      if (await page.isVisible('.rail__item:has-text("Retour à Jaris")')) await page.click('.rail__item:has-text("Retour à Jaris")')
      await page.click(`.rail__item:has-text("${label}")`)
      await page.waitForTimeout(250)
      assert.deepEqual(await page.locator('.app-rail').boundingBox(), rail0, `colonne changée sur l’écran ${label}`)
      assert.equal(await page.isVisible('.app-sidebar'), listed, `liste ${listed ? 'absente' : 'affichée'} sur l’écran ${label}`)
    }
    // Options met ses sections dans la colonne.
    await page.click('.rail__item:has-text("Options")')
    assert.equal((await page.textContent('.app-sidebar__title')).trim(), 'Options')
    assert.equal(await page.locator('.app-sidebar .options-menu__tab').count(), 7)
    assert.equal(await page.locator('.options-page .options-page__navigation').count(), 0, 'les sections sont aussi dans la page')
    // Étape 542 (Léo : « dans les paramètres ça doit pas utiliser la même colonne que Planifié etc. ») : leur propre
    // colonne — « Retour à Jaris » puis les rubriques ; ni « Nouvelle conversation », ni tâches, ni modes, ni outils.
    const railItems = await page.$$eval('.app-rail .rail__item', (els) => els.map((el) => el.textContent.trim()))
    assert.deepEqual(railItems, ['Retour à Jaris'], `colonne d'Options : ${railItems.join(', ')}`)
    assert.equal(await page.locator('.app-rail .workspace__new:visible').count(), 0, '« Nouvelle conversation » dans les Options')
    const back = await page.locator('.rail__item:has-text("Retour à Jaris")').boundingBox()
    const firstTab = await page.locator('.app-sidebar .options-menu__tab').first().boundingBox()
    assert.ok(back.y < firstTab.y, 'le retour est au-dessus des rubriques')
    await page.click('.app-sidebar .options-menu__tab:has-text("Modèles")')
    assert.match(await page.textContent('.options-page__tab-header h3'), /Modèles/)
    // Le retour ramène la colonne de Jaris, sur le mode d'avant.
    await page.click('.rail__item:has-text("Retour à Jaris")')
    assert.equal(await page.isVisible('.app-rail__group--end .rail__item:has-text("Options")'), true)
    assert.equal(await page.locator('.options-page:not(.options-page--models)').count(), 0, 'Options toujours affichées')
    // Repliée : la barre d'icônes (noms cachés, pas de liste) ; le même bouton la rouvre.
    await page.click('.rail__item:has-text("Chat")')
    await page.click('.app-sidebar__collapse')
    assert.equal(await page.isVisible('.app-sidebar'), false)
    const folded = await page.locator('.app-rail').boundingBox()
    assert.ok(folded.width <= 64, `repliée : ${folded.width}px`)
    // Le nom reste pour les lecteurs d'écran, mais ramené à 1 px (caché à l'œil).
    assert.ok((await page.locator('.app-rail .rail__label:has-text("Code")').boundingBox()).width <= 1, 'noms visibles une fois repliée')
    await page.click('.app-sidebar__collapse')
    assert.equal(await page.isVisible('.app-sidebar'), true)
    assert.deepEqual(await page.locator('.app-rail').boundingBox(), rail0)
  })
})

test("Agent vocal : l'orbe animé du logo de Jaris, seul, sans rond ni bouton autour", options, async () => {
  // Étape 267 (Léo : « utilise l'orbe classique, pourquoi changer avec un cercle, l'orbe du logo de
  // l'application ») : ni le logo posé dans un bouton rond à anneaux (design v2), ni une autre sphère.
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    await page.click('.rail__item:has-text("Vocal")')
    await page.waitForSelector('.voice-screen .jaris-orb canvas')
    assert.equal(await page.locator('.voice-screen__button, .voice-orb').count(), 0, 'un cadre rond est revenu autour de l’orbe')
    const box = await page.locator('.voice-screen .jaris-orb').boundingBox()
    assert.ok(box.width >= 200, `orbe trop petit sur une fenêtre normale : ${box.width}px`)
  })
})

test.after(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
})

test("étape 392 : l'orbe de la barre de titre est animée et prend la couleur de ce que fait Jaris", options, async () => {
  // Léo : « dès qu'il y a l'orbe, tu fais ça n'importe où » (orange quand Jaris réfléchit, comme sur le téléphone).
  // Étape 394 (« tu peux enlever ça ») : plus d'orbe en haut de la barre d'icônes, celle de la barre de titre reste.
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    await page.click('.rail__item:has-text("Chat")')
    assert.equal(await page.locator('.app-rail .jaris-orb, .app-rail img').count(), 0, 'plus de logo dans la barre d’icônes')
    const orb = '.titlebar__logo'
    await page.waitForSelector(`${orb} canvas`)
    // Étape 394 : la même couleur part vers l'icône de la barre des tâches.
    await page.waitForFunction(() => window.__shownEmotions?.at(-1) === 'idle', null, { timeout: 5000 })
    assert.equal(await page.getAttribute(orb, 'data-emotion'), 'idle')
    await page.fill('.composer__input', 'Bonjour')
    await page.keyboard.press('Enter')
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.emotion === 'thinking', orb, { timeout: 5000 })
    await page.waitForFunction(() => window.__shownEmotions.at(-1) === 'thinking', null, { timeout: 5000 })
    await page.evaluate(() => window.__finishChat())
    await page.waitForFunction(() => window.__shownEmotions.at(-1) === 'idle', null, { timeout: 5000 })
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.emotion === 'idle', orb, { timeout: 5000 })
    // Le canvas est vraiment dessiné (pas un cadre vide).
    const lit = await page.evaluate((sel) => {
      const c = document.querySelector(`${sel} canvas`)
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let n = 0
      for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++
      return n
    }, orb)
    assert.ok(lit > 20, `orbe dessinée (${lit} pixels)`)
  })
})

// Léo : « à la place de Duel, mets "…" pour ouvrir et pouvoir cliquer sur Duel ou Classement ». Étape 555 (Léo : « on
// enlève les scores duel et les duels ») : le Duel est retiré, et le menu « … » avec lui — le Classement devient un bouton
// direct de la barre, à la suite des modes, et montre toujours le tableau de tous les modèles.
test('Classement : un bouton direct de la barre (plus de « … » ni de Duel) ; il montre le tableau de tous les modèles', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    assert.equal(await page.locator('.app-rail .rail__item:has-text("Duel")').count(), 0, 'le Duel est revenu dans la barre')
    assert.equal(await page.locator('.rail__more, .rail__menu, .app-rail [aria-haspopup="menu"]').count(), 0, 'le menu « … » est revenu')
    const ranking = page.locator('.app-rail .rail__item:has-text("Classement")')
    assert.equal(await ranking.count(), 1)
    assert.equal(await ranking.getAttribute('title'), 'Classement des modèles')
    // Trouvable : visible, à la suite de Vidéo, de la même taille que les autres modes.
    assert.ok(await ranking.isVisible(), 'bouton Classement caché')
    const [video, box] = [await page.locator('.app-rail .rail__item:has-text("Vidéo")').boundingBox(), await ranking.boundingBox()]
    assert.ok(box.y > video.y, 'le Classement suit les autres modes')
    assert.deepEqual([box.width, box.height], [video.width, video.height], 'même taille que les autres modes')
    await ranking.click()
    await page.waitForSelector('.options-page--models .options-menu__model-overview')
    assert.equal(await page.locator('.options-page--models tbody tr:not(.options-menu__model-row--future)').count(), 1, 'le tableau de tous les modèles')
    assert.equal(await ranking.getAttribute('aria-current'), 'page', 'Classement marqué comme l’écran affiché')
    assert.equal(await page.$eval('.app-header__title', (el) => el.textContent || el.dataset.label), 'Classement des modèles')
  })
})

// Étape 571 (Léo, capture de ChatGPT : « la barre de recherche doit être toujours présente, peu importe le mode ; une
// popup qui ne prend pas tout l'écran ; ça prend les conversations, vidéos, images, code, partout »).
for (const width of [760, 1280]) {
  test(`étape 571 : la loupe, dans TOUS les modes, ouvre la recherche de tout Jaris (${width} px)`, options, async () => {
    await withPage(
      async (page) => {
        await page.waitForSelector('.rail__item')
        const head = await page.locator('.side-head').boundingBox()
        assert.ok(head.y < 40, 'la ligne du haut est dans la barre de titre')
        // Le mode se choisit dans la colonne ; la loupe, elle, est là même colonne repliée (fenêtre étroite).
        const openSidebar = async () => {
          if (!(await page.locator('.app-rail--open').count())) await page.click('.app-sidebar__collapse')
        }
        const searchVisible = async () => {
          const b = await page.locator('.side-head__search').boundingBox()
          return !!b && b.width > 0 && b.x >= 0 && b.x + b.width <= width
        }
        if (width < 900) {
          await page.emulateMedia({ colorScheme: 'dark' })
          await page.screenshot({ path: shot(`colonne-repliee-${width}-sombre.png`), clip: { x: 0, y: 0, width: 360, height: 200 } }).catch(() => {})
          await page.emulateMedia({ colorScheme: 'light' })
        }
        for (const mode of ['Vocal', 'Chat', 'Code', 'Image', 'Vidéo', 'Classement']) {
          await openSidebar()
          await page.click(`.rail__item:has-text("${mode}")`)
          assert.equal(await searchVisible(), true, `pas de loupe en ${mode}`)
        }
        assert.equal(await page.locator('.workspace__search-toggle, .workspace__search').count(), 0, 'l’ancienne recherche de la liste est retirée')
        // Depuis le Vocal (aucune liste affichée) : la recherche trouve quand même tout.
        await openSidebar()
        await page.click('.rail__item:has-text("Vocal")')
        await page.click('.side-head__search')
        const dialog = page.locator('.search-dialog')
        await dialog.waitFor()
        const field = page.locator('.search-dialog__input')
        assert.equal(await field.evaluate((el) => el === document.activeElement), true, 'le champ prend le focus')
        await page.waitForFunction(() => document.querySelectorAll('.search-dialog__section').length === 4)
        assert.deepEqual(await page.$$eval('.search-dialog__section-title', (els) => els.map((el) => el.textContent)), ['Chat', 'Code', 'Image', 'Vidéo'])
        // Une fenêtre au milieu, pas tout l'écran.
        const box = await dialog.boundingBox()
        assert.ok(box.width <= 720 && box.height < 760 * 0.8 && box.x > 0 && box.x + box.width < width, `taille : ${JSON.stringify(box)}`)
        // Centrée, en largeur ET en hauteur (Léo : « c'est pas centré »).
        assert.ok(Math.abs(box.x + box.width / 2 - width / 2) <= 2, `pas centrée en largeur : ${JSON.stringify(box)}`)
        assert.ok(Math.abs(box.y + box.height / 2 - 760 / 2) <= 2, `pas centrée en hauteur : ${JSON.stringify(box)}`)
        assert.equal(await field.evaluate((el) => getComputedStyle(el).outlineStyle), 'none', 'pas de cadre de focus autour du champ')
        await page.screenshot({ path: shot(`recherche-${width}.png`) }).catch(() => {})
        await page.emulateMedia({ colorScheme: 'dark' })
        await page.screenshot({ path: shot(`recherche-${width}-sombre.png`) }).catch(() => {})
        await page.emulateMedia({ colorScheme: 'light' })
        // Sans accents ni majuscules ; rien = dit.
        await field.fill('CREPES')
        assert.deepEqual(await page.$$eval('.search-dialog__item-title', (els) => els.map((el) => el.textContent)), ['Recette de crêpes'])
        await field.fill('zzz')
        assert.equal(await page.textContent('.search-dialog__empty'), 'Aucun résultat.')
        // Échap referme.
        await field.press('Escape')
        await dialog.waitFor({ state: 'detached' })
        // Une image : ouverte dans le mode Image.
        await page.click('.side-head__search')
        await page.fill('.search-dialog__input', 'chat roux')
        await page.press('.search-dialog__input', 'Enter')
        await dialog.waitFor({ state: 'detached' })
        await page.waitForFunction(() => document.querySelector('.rail__item[aria-current="page"]')?.textContent.includes('Image'))
        // Une conversation : sélectionnée, et le Chat s'affiche.
        await page.click('.side-head__search')
        await page.fill('.search-dialog__input', 'crêpes')
        await page.click('.search-dialog__item')
        await page.waitForFunction(() => window.__selected === 'a')
        await page.waitForFunction(() => document.querySelector('.rail__item[aria-current="page"]')?.textContent.includes('Chat'))
      },
      { width, flags: { media: true } }
    )
  })
}

// Étape 614 (Léo : « tu enlèves en bas à gauche Machine », puis « tu vas mettre Futur Jaris, juste que le modèle arrive
// bientôt, il est à combien d'entraînement sur 100, et le benchmark ») : à la place de Machine dans la barre d'icônes.
test('étape 614 : « Futur Jaris » remplace Machine dans la barre d’icônes et ouvre sa page', options, async () => {
  await withPage(async (page) => {
    const button = page.locator('.app-rail__group--end .rail__item:has-text("Futur Jaris")')
    await button.waitFor()
    assert.equal(await page.locator('.app-rail .rail__item:has-text("Machine")').count(), 0, 'plus de bouton Machine')
    assert.equal(await button.getAttribute('title'), 'Notre propre modèle arrive bientôt.')
    await button.click()
    await page.waitForSelector('.future-page')
    assert.equal(await button.getAttribute('aria-current'), 'page')
    assert.match(await page.textContent('.future-page__title'), /Futur Jaris/)
    assert.equal(await page.getAttribute('.app-header__title', 'data-label'), 'Futur Jaris', 'la barre du haut nomme l’écran')
    await page.waitForSelector('.future-page__score')
    assert.match(await page.textContent('.future-page__card >> nth=0'), /Notre propre modèle arrive bientôt\..*12 sur 100/s)
    // Revenir à un mode ferme la page.
    await page.click('.app-rail .rail__item:has-text("Chat")')
    await page.waitForSelector('.future-page', { state: 'detached' })
  })
})

// Étape 623 (Léo : « pouvoir aller dans les options et changer le prénom ») : trouvé, changé, et affiché partout aussitôt.
test('étape 623 : le prénom se change dans Options → Général, et les accueils suivent sans relancer Jaris', options, async () => {
  for (const width of [1000, 760]) {
    await withPage(async (page) => {
      // Le Chat est ouvert AVANT : il reste monté, caché, et doit suivre aussi.
      await page.click('.app-rail .rail__item:has-text("Chat")')
      await page.waitForSelector('.chat-panel .composer textarea')
      await page.click('.app-rail .rail__item:has-text("Options")')
      await page.locator('.options-menu__tab:has-text("Général")').click()
      const field = page.getByRole('textbox', { name: 'Ton prénom' })
      const save = page.locator('.options-menu__name button')
      assert.equal(await field.inputValue(), 'Léo', 'le prénom actuel est déjà dans le champ')
      assert.equal(await save.isDisabled(), true, 'rien à enregistrer')
      await field.fill('   ')
      assert.equal(await save.isDisabled(), true, 'un prénom vide ne s’enregistre pas')

      // Rien ne dépasse de la carte, et le bouton est sur la même ligne que le champ.
      const box = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
        const card = document.querySelector('.options-menu__name').closest('.options-menu__group').getBoundingClientRect()
        const input = rect('.options-menu__name input')
        const button = rect('.options-menu__name button')
        return { card: card.right, button: button.right, gap: Math.abs(input.top + input.height / 2 - button.top - button.height / 2), width: input.width, heights: [input.height, button.height] }
      })
      assert.ok(box.button <= box.card - 8, `le bouton dépasse de la carte à ${width} px : ${JSON.stringify(box)}`)
      assert.ok(box.gap < 1.5 && box.width >= 110, JSON.stringify(box))

      await page.evaluate(() => { window.__patchFails = true })
      await field.fill('Camille')
      await field.press('Enter')
      await page.getByText('Disque plein : réglage non enregistré.').waitFor()
      assert.equal(await field.inputValue(), 'Camille', 'le texte tapé reste là pour réessayer')

      await page.evaluate(() => { window.__patchFails = false })
      await save.click()
      await page.getByText(/C.est noté, Camille/).waitFor()
      assert.deepEqual(await page.evaluate(() => window.__patched.filter((change) => 'name' in change)), [{ name: 'Camille' }])
      assert.equal(await save.isDisabled(), true)
      await page.screenshot({ path: shot(`prenom-options-${width}.png`) })

      // Étape 542 : les Options ont leur propre colonne, on en sort par « Retour à Jaris ».
      await page.click('.app-rail .rail__item:has-text("Retour à Jaris")')
      await page.click('.app-rail .rail__item:has-text("Vocal")')
      assert.match(await page.textContent('.voice-screen .app__status'), /Camille/)
      await page.click('.app-rail .rail__item:has-text("Chat")')
      await page.screenshot({ path: shot(`prenom-chat-${width}.png`) })
      assert.match(await page.textContent('.chat-panel .empty-state__title'), /Camille/)
    }, { width, flags: { history: [] } })
  }
})

// Étape 622 : la fenêtre reste ouverte derrière l'application utilisée. « + » la remet devant (main) et on écrit aussitôt,
// même si elle montrait un autre écran ou si le Chat n'avait encore jamais été ouvert.
test('étape 622 : « + » depuis une autre application ouvre le Chat, curseur dans le champ', options, async () => {
  await withPage(async (page) => {
    await page.locator('.app-rail__group--end .rail__item:has-text("Futur Jaris")').click()
    await page.waitForSelector('.future-page')
    assert.equal(await page.locator('.chat-panel').count(), 0, 'le Chat ne doit pas encore avoir été ouvert, sinon ce test ne prouve rien')
    await page.evaluate(() => window.__focusChat())
    await page.waitForSelector('.future-page', { state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.matches('.chat-panel .composer textarea'), null, { timeout: 3000 })
    await page.keyboard.type('bonjour')
    assert.equal(await page.inputValue('.chat-panel .composer textarea'), 'bonjour', 'le texte tapé doit arriver dans le champ du Chat')
    // Une seconde fois, Chat déjà affiché mais curseur ailleurs.
    await page.evaluate(() => document.activeElement.blur())
    await page.evaluate(() => window.__focusChat())
    await page.waitForFunction(() => document.activeElement?.matches('.chat-panel .composer textarea'), null, { timeout: 3000 })
    await page.keyboard.type(' Jaris')
    assert.equal(await page.inputValue('.chat-panel .composer textarea'), 'bonjour Jaris')
  })
})

// Étape 544 (Léo, captures : « quand je clique sur Machine, la zone de sélection est plus petite que Vidéo, Code… » et
// « Image, le g est coupé ») : toutes les lignes du bas de la colonne ont la même largeur, et aucun titre n'est coupé.
// Étape 614 : Futur Jaris a pris la place de Machine.
test('étape 544 : Futur Jaris sélectionné aussi large que les autres lignes ; aucune lettre coupée (Image, Chat)', options, async () => {
  await withPage(async (page) => {
    const future = page.locator('.app-rail__group--end .rail__item:has-text("Futur Jaris")')
    await future.waitFor()
    await future.click()
    await page.waitForSelector('.future-page')
    const widths = await page.$$eval('.app-rail__group--end .rail__item', (els) => els.map((el) => Math.round(el.getBoundingClientRect().width)))
    assert.ok(widths.length >= 2, `${widths.length} lignes`)
    assert.equal(new Set(widths).size, 1, `largeurs des lignes du bas : ${widths.join(', ')}`)
    // Un texte coupé en bas (overflow: hidden) : sa boîte est plus basse que ce que demandent ses jambages.
    const clipped = async () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.app-header__title, .app-rail--open .rail__label, .workspace__item-title, .code-preview__title')]
          .filter((el) => el.textContent.trim() && el.getClientRects().length)
          .filter((el) => el.clientHeight < parseFloat(getComputedStyle(el).fontSize) * 1.3)
          .map((el) => `${el.className} « ${el.textContent.trim()} » ${el.clientHeight}px`)
      )
    for (const mode of ['Image', 'Chat']) {
      await page.click(`.app-rail .rail__item:has-text("${mode}")`)
      await page.waitForTimeout(100)
      assert.deepEqual(await clipped(), [], `${mode} : texte coupé`)
    }
  })
})

// Étape 546 (Léo : « en bas à gauche, un changelog avec toutes les mises à jour, avec une image, pour présenter, et
// juste la mise à jour qu'on va publier, pour l'instant »).
test('étape 546 : « Nouveautés » en bas de la colonne — pastille tant que pas vue, la page présente la version avec son image', options, async () => {
  const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'))
  await withPage(async (page) => {
    const button = page.locator('.app-rail__group--end .rail__item:has-text("Nouveautés")')
    await button.waitFor()
    // Dans le groupe du bas, en premier.
    assert.equal(await page.$eval('.app-rail__group--end', (el) => el.querySelector('.rail__item').textContent.trim()), 'Nouveautés')
    await page.waitForSelector('.rail__news--unseen')
    await button.click()
    await page.waitForSelector('.changelog-entry')
    // Une carte par version publiée depuis l'étape 546 (0.90.0), la plus récente en premier ; seule elle est « Nouveau ».
    assert.ok((await page.locator('.changelog-entry').count()) >= 2)
    assert.equal(await page.locator('.changelog-entry__latest').count(), 1)
    const entry = await page.$eval('.changelog-entry', (el) => ({
      version: el.querySelector('.changelog-entry__version').textContent,
      latest: el.querySelector('.changelog-entry__latest')?.textContent,
      title: el.querySelector('.changelog-entry__title').textContent,
      items: el.querySelectorAll('.changelog-entry__items li').length,
      image: (() => { const img = el.querySelector('.changelog-entry__image'); return { loaded: img.complete && img.naturalWidth > 0, ratio: Math.round((img.getBoundingClientRect().width / img.getBoundingClientRect().height) * 10) / 10 } })()
    }))
    assert.equal(entry.version, `Version ${pkg.version}`, 'la page présente la version publiée')
    assert.equal(entry.latest, 'Nouveau')
    assert.ok(entry.title.length > 10)
    assert.ok(entry.items >= 1, `${entry.items} points`)
    assert.deepEqual(entry.image, { loaded: true, ratio: 2 })
    assert.equal(await page.textContent('.app-header__title'), '', 'titre du haut fourni par data-label')
    assert.equal(await page.$eval('.app-header__title', (el) => el.dataset.label), 'Nouveautés')
    // Ouverte : la version est marquée vue, la pastille disparaît.
    await page.waitForFunction(() => (window.__patched || []).some((c) => c.changelogSeen))
    assert.deepEqual(await page.evaluate(() => window.__patched.find((c) => c.changelogSeen)), { changelogSeen: pkg.version })
    await page.waitForSelector('.rail__news--unseen', { state: 'detached' })
    // Un autre écran referme la page.
    await page.click('.app-rail__group--end .rail__item:has-text("Futur Jaris")')
    await page.waitForSelector('.changelog-page', { state: 'detached' })
    assert.equal(await page.locator('.future-page').count(), 1)
  })
  // Déjà vue : pas de pastille.
  await withPage(async (page) => {
    await page.waitForSelector('.rail__news')
    await page.waitForTimeout(150)
    assert.equal(await page.locator('.rail__news--unseen').count(), 0)
  }, { flags: { changelogSeen: pkg.version } })
})

// Étape 547 (audit, mesures en clair et en sombre) : titre des Tâches en double, champs du formulaire de tailles
// différentes, heure trop pâle en clair, icône « Nouvelle conversation » décalée de 2 px.
for (const scheme of ['light', 'dark']) {
  test(`étape 547 (${scheme}) : Tâches planifiées — un seul titre, champs alignés, heure lisible ; colonne alignée`, options, async () => {
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: scheme })
      await page.setContent(buildPage().replace('<div id="root"></div>', '<div id="root"></div><script>window.__flags = {}</script>'))
      await page.waitForSelector('.rail__item')
      // « Nouvelle conversation » : icône et texte alignés sur les autres lignes de la colonne.
      const rail = await page.evaluate(() => {
        const x = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().left)
        return { newIcon: Math.round(document.querySelector('.workspace__new svg').getBoundingClientRect().width), newLabel: x('.workspace__new .workspace__new-label'), modeLabel: x('.app-rail .rail__item[title="Agent vocal"] .rail__label') }
      })
      assert.equal(rail.newIcon, 20)
      assert.ok(Math.abs(rail.newLabel - rail.modeLabel) <= 1, `« Nouvelle conversation » à ${rail.newLabel} px, les modes à ${rail.modeLabel} px`)
      await page.click('.rail__item:has-text("Tâches planifiées")')
      await page.waitForSelector('.tasks-page__empty')
      // La barre du haut dit déjà « Tâches planifiées » : le grand titre n'est plus visible (lecteurs d'écran seulement).
      assert.equal(await page.$eval('.tasks-page__title', (el) => el.getBoundingClientRect().height <= 1), true)
      await page.click('.tasks-page__primary:has-text("Nouvelle tâche")')
      await page.selectOption('.tasks-page__form select >> nth=0', 'weekly')
      const form = await page.evaluate(() => {
        const box = (el) => ({ h: Math.round(el.getBoundingClientRect().height), bottom: Math.round(el.getBoundingClientRect().bottom), size: getComputedStyle(el).fontSize })
        const row = [...document.querySelectorAll('.tasks-page__form select, .tasks-page__form input[type="time"]')].map(box)
        const buttons = [...document.querySelectorAll('.tasks-page__actions button')].map((el) => getComputedStyle(el).fontSize)
        return { row, buttons }
      })
      assert.equal(new Set(form.row.map((f) => f.h)).size, 1, `hauteurs : ${JSON.stringify(form.row)}`)
      assert.equal(new Set(form.row.map((f) => f.bottom)).size, 1, `bas des champs : ${JSON.stringify(form.row)}`)
      assert.equal(new Set(form.row.map((f) => f.size)).size, 1, `polices : ${JSON.stringify(form.row)}`)
      assert.equal(new Set(form.buttons).size, 1, `boutons : ${form.buttons.join(', ')}`)
      // L'heure prévue d'une tâche : contraste d'au moins 4,5:1 sur sa carte.
      await page.fill('.tasks-page__form input >> nth=0', 'Météo')
      await page.fill('.tasks-page__form textarea', 'La météo.')
      await page.click('.tasks-page__primary:has-text("Enregistrer")')
      await page.waitForSelector('.tasks-page__task-when')
      const ratio = await page.evaluate(() => {
        const rgb = (c) => c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number)
        const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)
        const el = document.querySelector('.tasks-page__task-when')
        let bgEl = el
        while (bgEl && getComputedStyle(bgEl).backgroundColor.match(/rgba\(.*, 0\)|transparent/)) bgEl = bgEl.parentElement
        const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(getComputedStyle(bgEl).backgroundColor))]
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      })
      assert.ok(ratio >= 4.5, `contraste de l’heure : ${ratio.toFixed(2)}:1`)
    } finally {
      await browser.close()
    }
  })
}

// Étape 474 : avec « Support » en plus, la barre d'icônes tient encore à la hauteur minimale de la fenêtre (600 px).
test('étape 474 : barre d’icônes entière à la hauteur minimale de la fenêtre', options, async () => {
  await withPage(
    async (page) => {
      await page.waitForSelector('.rail__item')
      const last = await page.locator('.app-rail .rail__item').last().boundingBox()
      assert.ok(last.y + last.height <= 600, `dernier bouton coupé : bas à ${last.y + last.height}px`)
      const items = await page.locator('.app-rail .rail__item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
      for (let i = 1; i < items.length; i++) assert.ok(items[i] > items[i - 1], 'deux boutons se chevauchent')
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/rail-600.png` })
    },
    { width: 760, height: 600 }
  )
})

// Étape 541 (Léo, prototype validé : « ajoute tâche planifiée comme ChatGPT et Claude ») : l'entrée sous « Nouvelle
// conversation », la page, créer (avec un jour pour « Chaque semaine »), désactiver, lancer, supprimer après confirmation.
test('étape 541 : Tâches planifiées — créer, voir quand, désactiver, lancer maintenant, supprimer', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    // L'entrée est sous « Nouvelle conversation », avant les modes.
    const order = await page.evaluate(() => {
      const top = (sel) => document.querySelector(sel).getBoundingClientRect().top
      return [top('.app-rail .rail__item[title="Tâches planifiées"]'), top('.app-rail .rail__item[title="Agent vocal"]')]
    })
    assert.ok(order[0] < order[1], `ordre : ${order.join(' < ')}`)
    await page.click('.rail__item:has-text("Tâches planifiées")')
    await page.waitForSelector('.tasks-page__empty')
    // « Nouvelle conversation » reste en haut sur cet écran sans liste.
    assert.ok(await page.isVisible('.app-rail .panel__new .workspace__new:has-text("Nouvelle conversation")'))
    await page.click('.tasks-page__primary:has-text("Nouvelle tâche")')
    const save = page.locator('.tasks-page__primary:has-text("Enregistrer")')
    assert.equal(await save.isDisabled(), true, 'enregistrable sans nom ni consigne')
    await page.fill('.tasks-page__form input >> nth=0', 'Météo')
    await page.fill('.tasks-page__form textarea', 'Donne-moi la météo du week-end.')
    await page.selectOption('.tasks-page__form select >> nth=0', 'weekly')
    await page.selectOption('.tasks-page__form select >> nth=1', '5')
    await page.fill('.tasks-page__form input[type="time"]', '18:30')
    await save.click()
    await page.waitForSelector('.tasks-page__task')
    assert.equal(
      JSON.stringify(await page.evaluate(() => window.__saved[0])),
      JSON.stringify({ title: 'Météo', prompt: 'Donne-moi la météo du week-end.', schedule: { frequency: 'weekly', time: '18:30', weekday: 5 }, enabled: true })
    )
    assert.match(await page.textContent('.tasks-page__task-when'), /^Chaque vendredi à 18:30$/)
    assert.match(await page.textContent('.tasks-page__task-status'), /Prochaine fois/)
    // Désactiver : la même tâche, enabled: false.
    await page.click('.tasks-page__task [role="switch"]')
    await page.waitForFunction(() => window.__saved.length === 2)
    assert.equal(await page.evaluate(() => window.__saved[1].enabled), false)
    await page.click('.tasks-page__link:has-text("Lancer maintenant")')
    await page.waitForFunction(() => window.__ranNow === 't1')
    // Supprimer demande confirmation.
    await page.click('.tasks-page__link:has-text("Supprimer")')
    assert.ok(await page.isVisible('text=Supprimer cette tâche ?'))
    await page.click('.tasks-page__link--danger')
    await page.waitForSelector('.tasks-page__empty')
  })
})

// Étape 542 : quand une fenêtre de Jaris a le focus, le main lui rend le raccourci « Parler à Jaris » (étape 328) — c'est
// l'écran qui le reconnaît : celui choisi dans Options, « + » du pavé par défaut, jamais pendant la frappe d'un texte.
test('étape 542 : le raccourci « Parler à Jaris » choisi marche aussi quand Jaris est au premier plan', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.rail__item')
    await page.evaluate(() => {
      const real = window.jaris
      window.__wakes = 0
      window.__prof = { name: 'Léo', capacityScanDone: true, models: {} }
      window.jaris = new Proxy(real, {
        get(target, key) {
          if (key === 'triggerWake') return () => { window.__wakes++ }
          if (key === 'getProfile') return async () => window.__prof
          return target[key]
        }
      })
    })
    const wakes = async () => { await page.waitForTimeout(150); return page.evaluate(() => window.__wakes) }
    await page.keyboard.press('NumpadAdd')
    assert.equal(await wakes(), 1, '« + » du pavé numérique par défaut')
    await page.keyboard.press('Shift+Equal')
    assert.equal(await wakes(), 1, 'le « + » du clavier principal n’est pas le raccourci')
    await page.evaluate(() => { window.__prof = { ...window.__prof, talkShortcut: 'Alt+F2' } })
    await page.keyboard.press('NumpadAdd')
    assert.equal(await wakes(), 1, '« + » ne déclenche plus une fois un autre raccourci choisi')
    await page.keyboard.press('Alt+F2')
    assert.equal(await wakes(), 2, 'le raccourci choisi remplace « + »')
    await page.evaluate(() => { window.__prof = { ...window.__prof, talkShortcut: null } })
    await page.keyboard.press('Alt+F2')
    assert.equal(await wakes(), 2, 'raccourci retiré : plus rien')
    // Pendant la frappe d'un message, la touche écrit, elle ne déclenche rien.
    await page.evaluate(() => { window.__prof = { ...window.__prof, talkShortcut: undefined } })
    await page.click('.rail__item:has-text("Chat")')
    await page.click('.composer__input')
    await page.keyboard.press('NumpadAdd')
    assert.equal(await wakes(), 2)
  })
})

// Étape 547 (audit) : three-forcegraph multiplie la transparence d'un lien par `linkOpacity` (0,2 par défaut, lu dans
// node_modules/three-forcegraph) — les liens du Cerveau restaient presque invisibles (contraste 1,2:1 en clair).
test('étape 547 : Cerveau — les liens gardent leur couleur entière (linkOpacity 1)', () => {
  const brain = readFileSync(join(projectRoot, 'src/components/MemoryBrain.tsx'), 'utf8')
  assert.match(brain, /\.linkColor\(\(\) => colors\.link\)\s*\r?\n(?:\s*\/\/.*\r?\n)*\s*\.linkOpacity\(1\)/)
  const lib = readFileSync(join(projectRoot, 'node_modules/three-forcegraph/dist/three-forcegraph.mjs'), 'utf8')
  assert.match(lib, /linkOpacity:\s*\{\s*"?default"?:\s*0\.2/, 'la valeur par défaut de la bibliothèque a changé : revoir ce réglage')
})

// Étape 553 (test singe) : « Nouvelle conversation » refusée par le main ne faisait rien du tout ; la vraie raison s'affiche.
test('étape 553 : « Nouvelle conversation » en échec — la vraie raison s’affiche, et se ferme', options, async () => {
  await withPage(async (page) => {
    await page.click('.rail__item:has-text("Tâches planifiées")')
    await page.click('.app-rail .panel__new .workspace__new')
    await page.waitForSelector('[role="alert"]:has-text("disque plein")')
    await page.click('[role="alert"]:has-text("disque plein") button')
    assert.equal(await page.locator('[role="alert"]:has-text("disque plein")').count(), 0)
  }, { flags: { createFails: true } })
})

/**
 * Étape 619 (Fraewin, sur Discord : « d'habitude pas de souci lorsque je clique sur l'une des propositions, mais là la
 * page devient noire ») : la vraie case, cachée, se plaçait hors de la zone qui défile ; dans une longue conversation, le
 * clic lui donnait le clavier et le navigateur faisait défiler TOUT l'écran jusqu'à elle, des milliers de pixels plus bas.
 */
const longThread = (block) => [
  ...Array.from({ length: 12 }, (_, i) => [
    { role: 'user', content: `Le scan est moche, tu peux faire mieux ? (${i})` },
    { role: 'assistant', content: 'Voici ce que je peux essayer. '.repeat(20) }
  ]).flat(),
  { role: 'user', content: 'ça rend pareil' },
  { role: 'assistant', content: `Dis-moi :\n\`\`\`jaris-ui\n${JSON.stringify(block)}\n\`\`\`` }
]
for (const [name, block, row, chosen] of [
  ['questions', { type: 'form', submit: 'Envoyer', questions: [{ question: 'Le défaut ?', options: ['Flou', 'Trop sombre'] }, { question: 'Sur l’original aussi ?', options: ['Oui', 'Non'] }] }, '.reply-ui__radio', '.reply-ui__radio--chosen'],
  ['liste à cocher', { type: 'checklist', title: 'Étapes', items: ['Installer', 'Lancer', 'Comparer'] }, '.reply-ui__tick', '.reply-ui__tick--done']
]) {
  test(`étape 619 : longue conversation, ${name} — un clic coche le choix et la conversation ne bouge pas`, options, async () => {
    await withPage(async (page) => {
      await page.click('.rail__item:has-text("Chat")')
      const line = page.locator(row).nth(1)
      await line.scrollIntoViewIfNeeded()
      const places = () => page.evaluate((selector) => {
        const top = (el) => Math.round(el.getBoundingClientRect().top)
        return { thread: Math.round(document.querySelector('.chat-panel__thread').scrollTop), composer: top(document.querySelector('.composer')), line: top(document.querySelectorAll(selector)[1]) }
      }, row)
      const before = await places()
      assert.ok(before.thread > 1000, `conversation trop courte pour montrer le défaut : ${before.thread} px`)
      const box = await line.boundingBox()
      await page.mouse.click(box.x + 40, box.y + box.height / 2)
      await page.waitForSelector(chosen)
      assert.deepEqual(await places(), before, 'l’écran a défilé au clic')
      // La vraie case reste DANS sa ligne : c'est elle que le navigateur suit au clavier.
      const inside = await line.evaluate((el) => {
        const [outer, inner] = [el, el.querySelector('input')].map((node) => node.getBoundingClientRect())
        return inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1
      })
      assert.equal(inside, true, 'la vraie case est sortie de sa ligne')
      // Au clavier (espace décoche ou garde le choix, flèche ou tabulation passe au suivant) : pareil.
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      assert.equal((await places()).composer, before.composer, 'l’écran a défilé au clavier')
    }, { flags: { history: longThread(block) } })
  })
}
test('étape 619 : la zone principale ne peut jamais défiler en entier, même si un écran y laisse un élément hors cadre', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.app-main')
    const moved = await page.evaluate(() => {
      const main = document.querySelector('.app-main')
      const far = Object.assign(document.createElement('input'), { style: 'position:absolute;top:4000px;opacity:0' })
      main.append(far)
      far.focus()
      return [...document.querySelectorAll('html, body, #root, #root *')].filter((el) => el.scrollTop > 0).map((el) => el.className || el.tagName)
    })
    assert.deepEqual(moved, [], 'un élément a défilé')
  })
})

// Étape 593 (Léo : « on n'est pas prévenu quand il y a une mise à jour… », « mets version Jaris et version Ollama, la
// vraie ») puis 597 (« ajoute un bouton mise à jour, pas que dans les paramètres », « si tu mets ça là, enlève les
// popups, ça va faire trop ») : l'écran suit chaque état diffusé par le main (lu une seule fois au montage, il arrivait
// trop tôt) ; plus AUCUN bandeau de mise à jour, les boutons du panneau les remplacent ; la ligne du bas dit les
// versions installées.
test('étapes 593 et 597 : état des versions suivi après le montage ; plus de bandeau de mise à jour ; vraies versions en bas', options, async () => {
  await withPage(async (page) => {
    await page.waitForFunction(() => typeof window.__appStatus === 'function' && typeof window.__ollamaStatus === 'function')
    const banners = () => page.$$eval('.app__new-models p', (els) => els.map((el) => el.textContent.trim()))
    const buttons = () => page.$$eval('.panel__update', (els) => els.map((el) => el.textContent.trim()))
    const statusLine = () => page.$eval('.panel__status', (el) => el.textContent.trim())
    assert.deepEqual(await buttons(), [], 'rien tant qu’aucune mise à jour n’est connue')
    assert.doesNotMatch(await statusLine(), /Ollama/, 'pas de version d’Ollama inventée avant qu’il ait répondu')

    // L'état arrive APRÈS le montage : la ligne du bas dit la version QUI TOURNE (0.40.21), jamais la dernière publiée.
    await page.evaluate(() => window.__ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true }))
    await page.waitForFunction(() => /Ollama 0\.40\.21/.test(document.querySelector('.panel__status').textContent))
    assert.doesNotMatch(await statusLine(), /0\.40\.24/)
    await page.waitForFunction(() => document.querySelectorAll('.panel__update').length === 1)
    assert.deepEqual(await buttons(), ['Mettre à jour Ollama'])
    await page.evaluate(() => window.__appStatus({ current: '0.105.2', latest: '0.106.0', outdated: true }))
    await page.waitForFunction(() => document.querySelectorAll('.panel__update').length === 2)
    // Aucun bandeau, même quand la mise à jour automatique d'Ollama a échoué : le bouton suffit.
    await page.evaluate(() => window.__ollamaStatus({ current: '0.40.21', latest: '0.40.24', outdated: true, embedded: true, autoFailed: true }))
    await page.waitForTimeout(200)
    assert.deepEqual(await banners(), [], 'plus de bandeau « pas à jour » dans la fenêtre')
    assert.deepEqual(await buttons(), ['Mettre à jour Jaris', 'Mettre à jour Ollama'])
    // Mise à jour faite : le bouton part tout seul, et la ligne du bas suit la nouvelle version.
    await page.evaluate(() => window.__ollamaStatus({ current: '0.40.24', latest: '0.40.24', outdated: false, embedded: true }))
    await page.waitForFunction(() => document.querySelectorAll('.panel__update').length === 1)
    assert.match(await statusLine(), /Ollama 0\.40\.24/)
  })
})

for (const width of [760, 1280]) {
  test(`étape 593 : la ligne « Local · version de Jaris · version d’Ollama » tient dans le panneau (${width} px)`, options, async () => {
    await withPage(async (page) => {
      await page.waitForFunction(() => typeof window.__ollamaStatus === 'function')
      await page.evaluate(() => window.__ollamaStatus({ current: '0.40.24', latest: '0.40.24', outdated: false, embedded: true }))
      await page.waitForFunction(() => /Ollama 0\.40\.24/.test(document.querySelector('.panel__status').textContent))
      const box = await page.$eval('.panel__status', (el) => {
        const parent = el.closest('nav').getBoundingClientRect()
        const r = el.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(el)
        const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 8).map((rect) => Math.round(rect.top / 6))).size
        return { hidden: el.hidden || r.width === 0, inside: r.left >= parent.left - 0.5 && r.right <= parent.right + 0.5, clipped: el.scrollWidth > el.clientWidth + 1, lines, text: el.textContent.trim() }
      })
      if (box.hidden) return // panneau replié à cette largeur : la ligne n'est pas affichée
      assert.match(box.text, /^Local · v\d+\.\d+\.\d+ · Ollama 0\.40\.24$/)
      assert.ok(box.inside && !box.clipped, JSON.stringify(box))
      assert.equal(box.lines, 1, 'sur une seule ligne')
    }, { width })
  })
}

// Étape 597 (Léo : « ajoute un bouton mise à jour, pas que dans les paramètres, quand il y a une mise à jour de Jaris ou
// d'Ollama ») : sous la ligne des versions et dans le bandeau, le même bouton qu'Options → Général.
for (const [width, height] of [[1280, 720], [760, 600]]) {
  test(`étape 597 : « Mettre à jour Jaris / Ollama » sous la ligne des versions, seulement quand une mise à jour existe (${width}×${height})`, options, async () => {
    await withPage(async (page) => {
      await page.waitForFunction(() => typeof window.__appStatus === 'function' && typeof window.__ollamaStatus === 'function' && typeof window.__updateProgress === 'function')
      assert.equal(await page.locator('.panel__update').count(), 0, 'à jour : aucun bouton')
      await page.evaluate(() => window.__ollamaStatus({ current: '0.40.24', latest: '0.40.24', outdated: false, embedded: true }))
      await page.evaluate(() => window.__appStatus({ current: '0.106.3', latest: '0.106.3', outdated: false }))
      await page.waitForTimeout(150)
      assert.equal(await page.locator('.panel__update').count(), 0)
      await page.evaluate(() => window.__ollamaStatus({ current: '0.40.24', latest: '0.40.25', outdated: true, embedded: true }))
      await page.evaluate(() => window.__appStatus({ current: '0.106.3', latest: '0.107.0', outdated: true }))
      // Fenêtre étroite : le panneau est replié (icônes seules) — la même action, en icône, avec son nom en infobulle.
      await page.waitForFunction(() => document.querySelectorAll('.panel__update').length === 2 || document.querySelectorAll('.app-rail .rail__item[title^="Mettre à jour"]').length === 2)
      if ((await page.locator('.app-rail--open').count()) === 0) {
        assert.equal(await page.locator('.panel__update').count(), 0)
        const icons = page.locator('.app-rail .rail__item[title^="Mettre à jour"]')
        assert.deepEqual(await icons.evaluateAll((els) => els.map((el) => el.title)), ['Mettre à jour Jaris', 'Mettre à jour Ollama'])
        for (const box of await icons.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, svg: el.querySelectorAll('svg').length } }))) {
          assert.ok(box.svg === 1 && box.w >= 28 && box.h >= 28 && box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.y + box.h <= height, JSON.stringify(box))
        }
        await icons.nth(1).click()
        await page.waitForFunction(() => (window.__updateCalls ?? []).length === 1)
        assert.deepEqual(await page.evaluate(() => window.__updateCalls), ['ollama'])
        return
      }
      await page.waitForSelector('.panel__update')
      const buttons = await page.$$eval('.panel__update', (els) => els.map((el) => {
        const r = el.getBoundingClientRect()
        const nav = el.closest('nav').getBoundingClientRect()
        return { text: el.textContent.trim(), visible: r.width > 0 && r.height >= 28, inside: r.left >= nav.left - 0.5 && r.right <= nav.right + 0.5 && r.bottom <= window.innerHeight + 0.5, clipped: el.scrollWidth > el.clientWidth + 1 }
      }))
      assert.deepEqual(buttons.map((b) => b.text), ['Mettre à jour Jaris', 'Mettre à jour Ollama'])
      for (const b of buttons) assert.ok(b.visible && b.inside && !b.clipped, JSON.stringify(b))

      // Un vrai clic lance la mise à jour d'Ollama ; pendant qu'elle tourne : avancement affiché, pas de double clic.
      await page.locator('.panel__update', { hasText: 'Ollama' }).click()
      await page.waitForFunction(() => (window.__updateCalls ?? []).length === 1)
      assert.deepEqual(await page.evaluate(() => window.__updateCalls), ['ollama'])
      assert.equal(await page.locator('.panel__update', { hasText: 'Mise à jour en cours' }).count(), 1)
      await page.evaluate(() => window.__updateProgress({ target: 'ollama', phase: 'download', receivedBytes: 1, totalBytes: 3, percent: 41.6 }))
      await page.waitForFunction(() => [...document.querySelectorAll('.panel__update')].some((el) => /42\s%/.test(el.textContent)))
      assert.equal(await page.locator('.panel__update:disabled').count(), 2, 'aucun second lancement pendant la mise à jour')
      // Échec : la vraie raison est affichée, le bouton revient.
      // Comme le vrai main : après un échec, l'état relu est toujours « en retard ».
      await page.evaluate(() => { window.jaris.getOllamaVersionStatus = async () => ({ current: '0.40.24', latest: '0.40.25', outdated: true, embedded: true }) })
      await page.evaluate(() => window.__finishUpdate({ success: false, message: 'Pas assez de place sur le disque C:.' }))
      await page.waitForFunction(() => [...document.querySelectorAll('.app__new-models p')].some((el) => el.textContent.includes('Pas assez de place')))
      await page.waitForFunction(() => document.querySelectorAll('.panel__update:disabled').length === 0)
      // Réussite : l'état relu dit « à jour », le bouton d'Ollama disparaît, celui de Jaris reste.
      await page.locator('.panel__update', { hasText: 'Ollama' }).click()
      await page.waitForFunction(() => (window.__updateCalls ?? []).length === 2)
      await page.evaluate(() => { window.jaris.getOllamaVersionStatus = async () => ({ current: '0.40.25', latest: '0.40.25', outdated: false, embedded: true }); window.__finishUpdate({ success: true, message: 'ok' }) })
      await page.waitForFunction(() => document.querySelectorAll('.panel__update').length === 1)
      assert.equal(await page.locator('.panel__update').textContent(), 'Mettre à jour Jaris')
      // Jaris (installeur) : le clic lance la mise à jour de Jaris.
      await page.locator('.panel__update').click()
      await page.waitForFunction(() => (window.__updateCalls ?? []).length === 3)
      assert.equal((await page.evaluate(() => window.__updateCalls))[2], 'jaris')
    }, { width, height })
  })
}

test('étape 597 : version Store — le bouton ouvre le Microsoft Store, sans rien télécharger', options, async () => {
  await withPage(async (page) => {
    await page.waitForFunction(() => typeof window.__appStatus === 'function')
    await page.evaluate(() => window.__appStatus({ current: '0.106.3', latest: '0.107.0', outdated: true }))
    await page.locator('.panel__update').waitFor()
    assert.equal(await page.locator('.app__new-models').count(), 0, 'pas de bandeau en plus du bouton')
    await page.locator('.panel__update').click()
    await page.waitForFunction(() => window.__storeOpened === 1)
    assert.equal(await page.evaluate(() => (window.__updateCalls ?? []).length), 0, 'aucun installeur téléchargé dans la version Store')
  }, { flags: { store: true } })
})
