import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 534 (Léo : « à l'installation il doit demander équilibré, rapide… », puis « pas de petits textes partout ») :
 * « Mémoire des modèles » — trois choix sur l'écran d'installation (CapacityScan) et dans Options → Modèles, gardés dans
 * le profil, et les modèles prévus relus aussitôt. Vrai CSS compilé (`npm run build` avant ce test).
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-memory-mode-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import CapacityScan from './src/components/CapacityScan'
import OptionsMenu from './src/components/OptionsMenu'

const entry = (model) => ({ model, vramGb: 3.4, usedIn: [], ugi: 20, localSpeed: null, localSpeedKind: null })
const picksFor = (mode) => {
  const big = mode === 'models' ? 'gemma4:31b' : mode === 'fast' ? 'qwen3.5:4b' : 'gpt-oss:20b'
  return { gpuName: 'RTX 3070', vramGb: 8, ramGb: 32, flash: entry('qwen3:1.7b'), medium: entry('qwen3.5:4b'), large: entry(big), vision: entry('qwen3.5:4b'), code: entry(big), upgrades: {}, installCheck: { notInstalled: [], otherInstalled: [] }, sameMemoryModes: window.__same ?? [] }
}
window.__profile = { name: 'Léo', capacityScanDone: false, ...(window.__savedMode ? { memoryMode: window.__savedMode } : {}) }
window.__patches = []
const known = {
  getProfile: async () => window.__profile,
  patchProfile: async (change) => {
    window.__patches.push(change)
    window.__profile = { ...window.__profile, ...change }
    return window.__profile
  },
  getMyModelPicks: async () => picksFor(window.__profile.memoryMode ?? 'balanced'),
  getErrorReports: async () => ({ asked: true, enabled: false }),
  getAppVersion: async () => '0.83.0'
}
window.jaris = new Proxy(known, {
  get(target, key) {
    if (key in target) return target[key]
    if (String(key).startsWith('on')) return () => () => {}
    return async () => null
  }
})
createRoot(document.getElementById('root')).render(window.__view === 'options' ? <OptionsMenu embedded /> : <CapacityScan onDone={() => {}} />)
`

let pageHtml = null
function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-memory-mode-ui-'))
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
    const page = await browser.newPage()
    await page.setViewportSize({ width, height: 900 })
    await page.setContent(buildPage().replace('<body>', `<body><script>${init}</script>`))
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }
const checked = (page) => page.$eval('.memory-mode__option[aria-checked="true"]', (el) => el.textContent.trim())
const largeModel = (page) =>
  page.$$eval('.capacity-scan__tier-table tr', (trs) => trs.find((tr) => tr.querySelector('.capacity-scan__tier-slot')?.textContent === 'Élevé')?.querySelector('.capacity-scan__tier-model')?.textContent)

for (const width of [760, 1280]) {
  test(`étape 534 : installation (${width} px) — trois choix, Équilibré par défaut, le choix est gardé et les modèles relus`, options, async () => {
    await withPage('', width, async (page) => {
      await page.waitForSelector('.memory-mode__option[aria-checked="true"]')
      assert.deepEqual(await page.locator('.memory-mode__option').allTextContents(), ['Le plus rapide', 'Équilibré', 'Le plus de modèles'])
      assert.equal(await checked(page), 'Équilibré')
      assert.equal(await page.locator('.memory-mode__hint, .memory-mode__lead').count(), 0, 'pas de petits textes (Léo)')
      // Les trois cartes tiennent, sur une ligne, sans texte coupé ni déborder (la règle des boutons de l'installation
      // — hauteur fixe de 44 px, fond clair — ne doit pas les écraser).
      const boxes = await page.$$eval('.memory-mode__option', (els) => els.map((el) => {
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), right: r.right, height: r.height, scroll: el.scrollHeight, client: el.clientHeight, bg: getComputedStyle(el).backgroundColor }
      }))
      assert.equal(new Set(boxes.map((b) => b.top)).size, 1, `une seule ligne : ${JSON.stringify(boxes)}`)
      assert.ok(boxes.every((b) => b.right <= width && b.scroll <= b.client + 1), JSON.stringify(boxes))
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false)
      assert.equal(await largeModel(page), 'gpt-oss:20b')

      await page.click('.memory-mode__option:has-text("Le plus de modèles")')
      await page.waitForFunction(() => window.__patches.length === 1)
      assert.equal(JSON.stringify(await page.evaluate(() => window.__patches)), '[{"memoryMode":"models"}]')
      assert.equal(await checked(page), 'Le plus de modèles')
      await page.waitForFunction(() => [...document.querySelectorAll('.capacity-scan__tier-model')].some((el) => el.textContent === 'gemma4:31b'))
      // Re-cliquer le choix déjà pris n'écrit rien.
      await page.click('.memory-mode__option:has-text("Le plus de modèles")')
      await page.waitForTimeout(100)
      assert.equal(await page.evaluate(() => window.__patches.length), 1)
    })
  })
}

test('étape 534 : Options → Modèles — montre le choix enregistré et le change', options, async () => {
  await withPage("window.__view = 'options'; window.__savedMode = 'fast'", 1280, async (page) => {
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.waitForSelector('.memory-mode__option[aria-checked="true"]')
    assert.equal(await checked(page), 'Le plus rapide')
    await page.click('.memory-mode__option:has-text("Équilibré")')
    await page.waitForFunction(() => window.__patches.length === 1)
    assert.equal(JSON.stringify(await page.evaluate(() => window.__patches)), '[{"memoryMode":"balanced"}]')
    assert.equal(await checked(page), 'Équilibré')
  })
})

test('étape 534 : le choix des modèles lit le réglage du profil, partout où il calcule', () => {
  const scan = readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8')
  // Étape 537 : le 6e calcul compare les trois réglages (« mêmes modèles ») — il reçoit chaque réglage, pas le profil.
  const calls = (scan.match(/computeModelPicks\(vramGb[^\r\n]*/g) ?? []).filter((call) => !/, mode\)$/.test(call))
  // Étape 555 : 4 calculs (le 5e, celui des modèles du Duel, est retiré avec lui).
  assert.equal(calls.length, 4)
  for (const call of calls) assert.match(call, /profile\?\.memoryMode\)$/, call)
  assert.match(readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8'), /pickBestCodeModel\(profile\)/)
})

// Étape 537 (Léo : « tu peux mettre quand les deux ont les mêmes modèles, ou les 3 ») : une ligne sous les trois choix.
for (const [same, text] of [
  [[], null],
  [[['fast', 'balanced']], 'Sur ce PC, « Le plus rapide » et « Équilibré » donnent les mêmes modèles.'],
  [[['fast', 'balanced', 'models']], 'Sur ce PC, les 3 choix donnent les mêmes modèles.']
]) {
  for (const view of ['install', 'options']) {
    test(`étape 537 : ${view} — ${text ?? 'tous différents : aucune ligne'}`, options, async () => {
      await withPage(`window.__same = ${JSON.stringify(same)}; ${view === 'options' ? "window.__view = 'options'" : ''}`, 760, async (page) => {
        if (view === 'options') await page.click('.options-menu__tab:has-text("Modèles")')
        await page.waitForSelector('.memory-mode__option[aria-checked="true"]')
        await page.waitForSelector('.capacity-scan__tier-model')
        const lines = await page.locator('.memory-mode__same').allTextContents()
        assert.deepEqual(lines, text ? [text] : [])
        if (text) {
          const style = await page.$eval('.memory-mode__same', (el) => ({ align: getComputedStyle(el).textAlign, size: getComputedStyle(el).fontSize }))
          assert.deepEqual(style, { align: 'left', size: '13px' })
          // Sous les boutons, pas à côté.
          const below = await page.evaluate(() => document.querySelector('.memory-mode__same').getBoundingClientRect().top >= document.querySelector('.memory-mode__options').getBoundingClientRect().bottom)
          assert.equal(below, true)
          await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/same-${view}-${same[0].length}.png` : undefined, fullPage: true })
        }
      })
    })
  }
}
