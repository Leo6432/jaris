import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 587 (un utilisateur : « le libre choix du modèle ? je voudrais utiliser Qwen » ; Léo : « mets juste Recommandé ou
 * Personnalisé », « tout le catalogue, un petit badge pour ceux qui tournent sur son PC, mais il peut même les trop gros ») :
 * remplace les trois choix de mémoire de l'étape 534, sur l'écran d'installation et dans Options → Modèles. Vrai CSS
 * compilé (`npm run build` avant ce test).
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-model-selection-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import CapacityScan from './src/components/CapacityScan'
import OptionsMenu from './src/components/OptionsMenu'

const entry = (model) => ({ model, vramGb: 3.4, usedIn: [], intelligence: 20, localSpeed: null, localSpeedKind: null })
const CATALOG = [
  { model: 'qwen3:1.7b', needGb: 1.7, fit: 'gpu', readsImages: false, intelligence: 10 },
  { model: 'qwen3.5:4b', needGb: 3.5, fit: 'gpu', readsImages: true, intelligence: 14 },
  { model: 'gpt-oss:20b', needGb: 13, fit: 'ram', readsImages: false, intelligence: 18 },
  { model: 'qwen4:235b-a22b', needGb: 140, fit: 'none', readsImages: false, intelligence: 30 }
]
const RECOMMENDED = { flash: 'qwen3:1.7b', medium: 'qwen3.5:4b', large: 'gpt-oss:20b', vision: 'qwen3.5:4b', code: 'gpt-oss:20b' }
window.__choice = window.__choice || { choice: 'recommended', custom: {} }
window.__saves = []
const catalog = () => ({ models: CATALOG, recommended: RECOMMENDED, ...window.__choice })
const known = {
  getProfile: async () => ({ name: 'Léo', capacityScanDone: false }),
  getModelCatalog: async () => catalog(),
  setModelSelection: async (choice, custom) => {
    window.__saves.push([choice, custom])
    window.__choice = { choice, custom }
    return catalog()
  },
  getMyModelPicks: async () => {
    const pick = (role) => entry((window.__choice.choice === 'custom' && window.__choice.custom[role]) || RECOMMENDED[role])
    return { gpuName: 'RTX 3070', vramGb: 8, ramGb: 32, flash: pick('flash'), medium: pick('medium'), large: pick('large'), vision: pick('vision'), code: pick('code'), upgrades: {}, installCheck: { notInstalled: [], otherInstalled: [] } }
  },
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
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-model-selection-ui-'))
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
const checked = (page) => page.$eval('.model-selection .memory-mode__option[aria-checked="true"]', (el) => el.textContent.trim())
const roleModel = (page, slot) =>
  page.$$eval('.capacity-scan__tier-table tr', (trs, slot) => trs.find((tr) => tr.querySelector('.capacity-scan__tier-slot')?.textContent === slot)?.querySelector('.capacity-scan__tier-model')?.textContent, slot)

for (const width of [760, 1280]) {
  test(`étape 587 : installation (${width} px) — Recommandé ou Personnalisé ; tout le catalogue par rôle, avec un badge ; même trop gros`, options, async () => {
    await withPage('', width, async (page) => {
      await page.waitForSelector('.model-selection .memory-mode__option[aria-checked="true"]')
      assert.deepEqual(await page.locator('.model-selection .memory-mode__option').allTextContents(), ['Recommandé', 'Personnalisé'])
      assert.equal(await checked(page), 'Recommandé')
      assert.equal(await page.locator('.model-selection__select').count(), 0, 'en Recommandé, rien à régler')
      assert.equal(await page.locator('.memory-mode__option:has-text("Le plus rapide")').count(), 0, 'les trois choix de mémoire sont partis')

      await page.click('.memory-mode__option:has-text("Personnalisé")')
      await page.waitForSelector('.model-selection__select')
      assert.equal(await page.locator('.model-selection__select').count(), 5, 'Faible, Moyen, Élevé, Vision, Code')
      // Tout le catalogue (Vision : seulement ceux qui lisent les images), « Recommandé (…) » en tête.
      const medium = await page.$$eval('.model-selection__role:has-text("Moyen") option', (os) => os.map((o) => o.textContent))
      assert.equal(medium.length, 5)
      assert.match(medium[0], /^Recommandé \(qwen3\.5 4B\)$|^Recommandé \(/)
      // Rangés en trois groupes (le badge dans la liste) ; l'option elle-même : nom et taille seulement.
      assert.equal(JSON.stringify(await page.$$eval('.model-selection__role:has-text("Moyen") optgroup', (gs) => gs.map((g) => g.label))), JSON.stringify(['Rapide sur ton PC', 'Tourne sur ton PC, plus lentement', 'Trop gros pour ton PC']))
      assert.match(medium[4], /^qwen4.* · 140 Go$/)
      assert.equal(await page.locator('.model-selection__role:has-text("Vision") option').count(), 2, 'Vision : le recommandé + le seul qui lit les images')
      // Un modèle trop gros reste choisissable, avec son badge.
      await page.selectOption('.model-selection__role:has-text("Moyen") select', 'qwen4:235b-a22b')
      await page.waitForFunction(() => window.__saves.length === 2)
      assert.equal(JSON.stringify(await page.evaluate(() => window.__saves)), '[["custom",{}],["custom",{"medium":"qwen4:235b-a22b"}]]')
      assert.match(await page.textContent('.model-selection__role:has-text("Moyen") .model-selection__badge'), /Trop gros pour ton PC/)
      await page.waitForFunction(() => [...document.querySelectorAll('.capacity-scan__tier-model')].some((el) => /235b/i.test(el.textContent)))
      // Toutes les listes ont la même largeur, quel que soit le badge (une seule grille).
      const rights = await page.$$eval('.model-selection__select', (els) => els.map((e) => Math.round(e.getBoundingClientRect().right)))
      assert.equal(new Set(rights).size, 1, JSON.stringify(rights))
      // Ni débordement ni défilement de côté.
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false)
      const rows = await page.$$eval('.model-selection__role', (els) => els.map((el) => el.getBoundingClientRect().right))
      assert.ok(rows.every((r) => r <= width), JSON.stringify(rows))
      // Revenir à Recommandé : la liste perso est gardée mais n'agit plus.
      await page.click('.memory-mode__option:has-text("Recommandé")')
      await page.waitForFunction(() => window.__saves.length === 3)
      assert.equal(JSON.stringify(await page.evaluate(() => window.__saves[2])), '["recommended",{"medium":"qwen4:235b-a22b"}]')
      assert.equal(await page.locator('.model-selection__select').count(), 0)
    })
  })
}

test('étape 587 : Options → Modèles — le même choix, déjà sur Personnalisé quand le profil l’est', options, async () => {
  await withPage("window.__view = 'options'; window.__choice = { choice: 'custom', custom: { code: 'gpt-oss:20b' } }", 1280, async (page) => {
    await page.click('.options-menu__tab:has-text("Modèles")')
    await page.waitForSelector('.model-selection .memory-mode__option[aria-checked="true"]')
    assert.equal(await checked(page), 'Personnalisé')
    assert.equal(await page.inputValue('.model-selection__role:has-text("Code") select'), 'gpt-oss:20b')
    assert.match(await page.textContent('.model-selection__role:has-text("Code") .model-selection__badge'), /plus lentement/)
  })
})
