import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 527, côté écran : la question des rapports d'erreurs est posée UNE fois, sur une petite carte, et se change dans
 * Options → Général. Étape 566 : la carte est là dès l'écran de bienvenue et pendant toute l'installation (plus de case). Vrai App.tsx et vrai OptionsMenu avec le CSS compilé (`npm run build` avant ce test).
 * JARIS_SHOTS=<dossier> : enregistre aussi les captures montrées à Léo.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-error-reports-entry.tsx')
const shots = process.env.JARIS_SHOTS || ''

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from './src/App'
import OptionsMenu from './src/components/OptionsMenu'

const entry = { model: 'qwen3.5:4b', vramGb: 3.4, usedIn: [], toolCalling: '6/6', intelligence: null }
window.__reports = []
const known = {
  getProfile: async () => (window.__noProfile ? null : { name: 'Léo', capacityScanDone: true, models: {} }),
  saveProfile: async () => {},
  getErrorReports: async () => window.__reportsState,
  setErrorReports: async (enabled) => {
    window.__reports.push(enabled)
    window.__reportsState = { asked: true, enabled }
    return window.__reportsState
  },
  getRuntimeSetupStatus: async () => ({ ready: !window.__runtimeNotReady, missing: [] }),
  runRuntimeSetup: () => new Promise(() => {}),
  // Étape 567 : le disque de Jaris sur l'écran de bienvenue.
  getModelsLocationStatus: async () => ({ root: 'C:\\Users\\Vuk\\Jaris', items: [], dir: 'C:\\Users\\Vuk\\Jaris', freeBytes: 1.5 * 1024 ** 3 }),
  chooseModelsLocation: async () => {
    window.__moves = (window.__moves ?? 0) + 1
    window.__progress?.('Copie des modèles…')
    return { success: true, message: 'Tout est déplacé dans D:\\Jaris. Jaris redémarre…' }
  },
  onModelsLocationProgress: (cb) => {
    window.__progress = cb
    return () => {}
  },
  getSetupStatus: async () => ({ ready: true, missing: [] }),
  getWindowChrome: async () => ({ titleBar: true }),
  getWidgetMode: async () => 'voice',
  getNewModels: async () => [],
  getAppVersion: async () => '0.79.0',
  getMyModelPicks: async () => ({ gpuName: 'RTX 3070', vramGb: 8, ramGb: 32, flash: entry, medium: entry, large: entry, vision: entry, code: entry, upgrades: {}, installCheck: null }),
  getMemoryGraph: async () => ({ nodes: [{ id: 'Léo', isCenter: true }], links: [] }),
  listConversations: async () => ({ conversations: [], activeId: null }),
  getChatHistory: async () => [],
  getGeneratedApps: async () => [],
  listGeneratedImages: async () => [],
  listGeneratedVideos: async () => [],
  getConversationHistory: async () => []
}
known.storeBuild = Boolean(window.__store) // jamais la valeur par défaut du Proxy (une fonction, donc « vrai »)
window.jaris = new Proxy(known, {
  get(target, key) {
    if (key in target) return target[key]
    if (String(key).startsWith('on')) return () => () => {}
    return async () => null
  }
})
createRoot(document.getElementById('root')).render(window.__options ? <OptionsMenu /> : <App />)
`

let pageHtml = null
function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-error-reports-ui-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath, logLevel: 'silent' })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>html,body{margin:0;background:#05070c;}${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

async function withPage(init, width, run) {
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage({ deviceScaleFactor: shots ? 2 : 1 })
    await page.setViewportSize({ width, height: 760 })
    await page.setContent(buildPage().replace('<body>', `<body><script>${init}</script>`))
    await run(page)
  } finally {
    await browser.close()
  }
}

async function shot(page, name) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: join(shots, name) })
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

for (const width of [760, 1280]) {
  test(`étape 566 : la carte est là dès l’écran de bienvenue (${width} px), sans cacher « Support » ni le formulaire, et reste pendant l’installation`, options, async () => {
    await withPage("window.__noProfile = true; window.__reportsState = { asked: false, enabled: false }", width, async (page) => {
      const card = page.locator('.error-reports-prompt')
      await card.waitFor()
      assert.equal(await page.locator('.app__onboarding-reports').count(), 0, 'plus de petite case à rater')
      const box = (selector) =>
        page.locator(selector).first().evaluate((el) => {
          const r = el.getBoundingClientRect()
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
        })
      const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      const cardBox = await box('.error-reports-prompt')
      assert.ok(cardBox.left >= 0 && cardBox.right <= width && cardBox.bottom <= 760, `carte visible : ${JSON.stringify(cardBox)}`)
      for (const selector of ['.setup-support', '.app__onboarding button[type="submit"]', '.app__onboarding input', '.app__onboarding-language select']) {
        assert.ok(!overlap(cardBox, await box(selector)), `la carte cache ${selector}`)
      }
      // « Support » reste cliquable : c'est bien lui qui est sous le pointeur en son centre.
      const supportOnTop = async () =>
        page.locator('.setup-support').evaluate((el) => {
          const r = el.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); window.__hit = `${hit?.className} ${JSON.stringify(r)} ${getComputedStyle(el).position} ${getComputedStyle(el).zIndex}`; return r.width > 0 && el.contains(hit)
        })
      assert.equal(await supportOnTop(), true, '« Support » caché ' + await page.evaluate(() => window.__hit))
      await shot(page, `bienvenue-${width}.png`)
      // Le prénom donné sans répondre : rien n'est noté, la carte reste sur l'écran suivant (préparation des modèles).
      await page.fill('.app__onboarding input', 'Léo')
      await page.click('.app__onboarding button[type="submit"]')
      await page.waitForSelector('.capacity-scan')
      assert.equal(JSON.stringify(await page.evaluate(() => window.__reports)), '[]', 'aucun choix supposé')
      await card.waitFor()
      const onSetup = await box('.error-reports-prompt')
      assert.ok(!overlap(onSetup, await box('.setup-support')), 'la carte cache « Support » pendant l’installation')
      assert.equal(await supportOnTop(), true, '« Support » caché pendant l’installation')
      const footer = await box('.capacity-scan__footer button')
      assert.ok(!overlap(onSetup, footer) && footer.bottom <= onSetup.top, `« Continuer » caché : ${JSON.stringify({ footer, onSetup })}`)
      await shot(page, `installation-${width}.png`)
      await page.getByRole('button', { name: 'Oui, envoyer' }).click()
      await card.waitFor({ state: 'detached' })
      assert.equal(JSON.stringify(await page.evaluate(() => window.__reports)), '[true]')
    })
  })

  test(`étape 567 : après le prénom, un écran à lui pour le disque (${width} px) — place libre, « Changer de disque… » discret, puis l’installation`, options, async () => {
    // La carte des rapports encore sans réponse : elle ne doit pas cacher « Continuer » non plus.
    await withPage("window.__noProfile = true; window.__runtimeNotReady = true; window.__reportsState = { asked: false, enabled: false }", width, async (page) => {
      await page.waitForSelector('.app__onboarding input')
      assert.equal(await page.locator('.setup-disk').count(), 0, 'le disque n’est plus sur l’écran du prénom')
      await page.fill('.app__onboarding input', 'Léo')
      await page.click('.app__onboarding button[type="submit"]')
      const screen = page.locator('.setup-disk')
      await screen.waitFor()
      assert.equal(await page.locator('.setup-disk h1').innerText(), 'Où installer Jaris ?')
      assert.match(await page.locator('.setup-disk__card').innerText(), /Disque C:[\s\S]*1,5 Go libres[\s\S]*Changer de disque…/)
      const box = (selector) =>
        page.locator(selector).evaluate((el) => {
          const r = el.getBoundingClientRect()
          const c = getComputedStyle(el)
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, bg: c.backgroundColor }
        })
      const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      const change = await box('.setup-disk__change')
      const next = await box('.setup-disk__continue')
      assert.match(change.bg, /rgba\(0, 0, 0, 0\)|transparent/, `« Changer de disque… » plein : ${change.bg}`)
      assert.ok(change.height < next.height, '« Continuer » reste l’action principale')
      for (const b of [change, next]) assert.ok(b.left >= 0 && b.right <= width && b.bottom <= 760, `bouton visible : ${JSON.stringify(b)}`)
      assert.ok(!overlap(next, await box('.error-reports-prompt')), 'la carte des rapports cache « Continuer »')
      await shot(page, `disque-${width}.png`)
      await page.click('.setup-disk__change')
      await page.waitForFunction(() => window.__moves === 1)
      await page.waitForSelector('.setup-disk__message')
      assert.match(await page.locator('.setup-disk__message').innerText(), /Tout est déplacé dans D:.?Jaris\. Jaris redémarre/)
      await page.click('.setup-disk__continue')
      await page.waitForSelector('.runtime-setup')
      assert.equal(await page.locator('.setup-disk').count(), 0)
    })
  })

  test(`étape 621 : version Store (${width} px) — « Changer de disque… » montre comment Windows déplace Jaris`, options, async () => {
    await withPage("window.__store = true; window.__runtimeNotReady = true; window.__reportsState = { asked: true, enabled: false }", width, async (page) => {
      await page.waitForSelector('.setup-disk')
      assert.equal(await page.locator('.store-disk').count(), 0)
      await page.click('.setup-disk__change')
      await page.waitForSelector('.store-disk')
      assert.equal(await page.evaluate(() => window.__moves), undefined, 'rien ne se ferme avant d’avoir lu les étapes')
      const seen = await page.locator('.store-disk__open, .setup-disk__continue').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect()
          return { visible: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, bg: getComputedStyle(el).backgroundColor, cut: el.scrollWidth > el.clientWidth + 1 }
        })
      )
      assert.ok(seen.every((b) => b.visible && !b.cut), JSON.stringify(seen))
      const sizes = await page.locator('.store-disk__intro, .store-disk li').evaluateAll((els) => els.map((el) => getComputedStyle(el).fontSize))
      assert.deepEqual([...new Set(sizes)], ['13px'], 'la phrase d’introduction ne prend pas la taille des grands paragraphes')
      assert.match(seen[0].bg, /rgba\(0, 0, 0, 0\)|transparent/, '« Continuer » reste la seule action pleine')
      await shot(page, `disque-store-${width}.png`)
      await page.click('.store-disk__open')
      await page.waitForFunction(() => window.__moves === 1)
    })
  })

  test(`étape 567 : prénom déjà donné mais installation pas finie (${width} px) — l’écran du disque revient au lancement`, options, async () => {
    // Le cas de l'utilisateur au disque C: plein : son prénom est enregistré, l'installation d'Ollama a échoué.
    await withPage("window.__runtimeNotReady = true; window.__reportsState = { asked: true, enabled: false }", width, async (page) => {
      await page.waitForSelector('.setup-disk')
      assert.equal(await page.locator('.app__onboarding input').count(), 0, 'pas de nouveau prénom demandé')
      await page.click('.setup-disk__continue')
      await page.waitForSelector('.runtime-setup')
    })
  })

  test(`étape 527 : installation déjà faite (${width} px) — la carte pose la question une fois, puis disparaît`, options, async () => {
    await withPage("window.__reportsState = { asked: false, enabled: false }", width, async (page) => {
      const card = page.locator('.error-reports-prompt')
      await card.waitFor()
      assert.equal(await page.locator('.error-reports-prompt__title').innerText(), 'Aider à améliorer Jaris ?')
      const rect = await card.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })
      assert.ok(rect.left >= 0 && rect.right <= width && rect.bottom <= 760, `carte visible : ${JSON.stringify(rect)}`)
      await shot(page, `carte-${width}.png`)
      await page.getByRole('button', { name: 'Oui, envoyer' }).click()
      await card.waitFor({ state: 'detached' })
      assert.equal(JSON.stringify(await page.evaluate(() => window.__reports)), '[true]')
    })
    // Déjà répondu, ou état illisible : jamais de carte.
    for (const state of ['{ asked: true, enabled: false }', 'null']) {
      await withPage(`window.__reportsState = ${state}`, width, async (page) => {
        await page.waitForSelector('.app')
        await page.waitForTimeout(300)
        assert.equal(await page.locator('.error-reports-prompt').count(), 0, state)
      })
    }
  })
}

test('étape 527 : Options → Général — l’interrupteur montre le vrai choix et le change', options, async () => {
  await withPage("window.__options = true; window.__reportsState = { asked: true, enabled: false }", 1280, async (page) => {
    await page.click('.options-menu__trigger')
    await page.click('.options-menu__tab:has-text("Général")')
    const group = page.locator('.options-menu__group').filter({ has: page.locator('.options-menu__section-title', { hasText: "Rapports d'erreurs" }) })
    await group.waitFor()
    const toggle = group.getByRole('switch', { name: "Envoyer des rapports d'erreurs anonymes" })
    await page.waitForFunction(() => !document.querySelector('.options-menu__group [aria-label^="Envoyer des rapports"]')?.disabled)
    assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'montre le vrai choix (non)')
    await group.scrollIntoViewIfNeeded()
    await shot(page, 'options-1280.png')
    await toggle.click()
    await page.waitForFunction(() => window.__reports.length === 1)
    assert.equal(await page.evaluate(() => window.__reports[0]), true)
    await page.waitForFunction(() => document.querySelector('[aria-label^="Envoyer des rapports"]')?.getAttribute('aria-checked') === 'true')
  })
})
