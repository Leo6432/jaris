import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 614 : la page « Futur Jaris » dans un VRAI navigateur, avec le CSS compilé. Elle dit que le modèle arrive bientôt,
 * son entraînement sur 100 et sa note à l'examen ; elle se relit toute seule ; sans nouvelles, elle n'invente rien.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}
const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-future-ui-entry.tsx')
const ENTRY = `
import { createRoot } from 'react-dom/client'
import FuturePanel from './src/components/FuturePanel'
window.__calls = 0
window.jaris = {
  futureModelGet: async () => {
    window.__calls++
    if (window.__refuse) throw new Error('main injoignable')
    return typeof window.__view === 'function' ? window.__view(window.__calls) : window.__view
  }
}
createRoot(document.getElementById('root')).render(<FuturePanel />)
`

const EXAMS = [[0.01, 2.4, [1, 3, 4, 1]], [0.04, 3.9, [3, 5, 6, 2]], [0.08, 6.1, [7, 7, 7, 4]], [0.12, 9.3, [12, 10, 9, 6]]].map(([progress, score, levels]) => ({ progress, score, levels }))
const model = (more = {}) => ({ progress: 0.123, parameters: 990_723_072, updatedAt: Date.now() - 5 * 60_000, exams: EXAMS, ...more })

let html = null
function buildPage() {
  if (html) return html
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-future-ui-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' }, outfile: bundlePath, logLevel: 'silent' })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}#root{height:100%;display:flex}${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  rmSync(outDir, { recursive: true, force: true })
  return html
}

/** try/finally : une assertion qui échoue ne doit pas laisser Chromium ouvert (node --test ne finirait pas). */
async function withPage(setup, run, width = 760) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(String(err)))
    await page.clock.install()
    await page.setContent(buildPage().replace('<div id="root"></div>', `<div id="root"></div><script>${setup}</script>`))
    await page.waitForSelector('.future-page__card')
    await run(page)
    assert.deepEqual(errors, [], 'aucune erreur dans la page')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, `rien ne déborde à ${width} px`)
  } finally {
    await browser.close()
  }
}
const clean = (text) => text.replace(/[\u00a0\u202f]/g, ' ')

test('le modèle arrive bientôt : son entraînement sur 100, sa note, sa courbe et ses quatre niveaux — et aucun bouton', options, async () => {
  await withPage(`window.__view = ${JSON.stringify({ model: model(), failed: false })}`, async (page) => {
    await page.waitForSelector('.future-page__score')
    const first = clean(await page.textContent('.future-page__card >> nth=0'))
    assert.match(first, /Notre propre modèle arrive bientôt\./)
    assert.match(first, /Entraînement12 sur 100/)
    assert.match(first, /Mis à jour il y a 5 minutes/)
    assert.equal(await page.getAttribute('.future-page__bar', 'aria-valuenow'), '12')
    const bar = await page.$eval('.future-page__bar', (el) => ({ all: el.getBoundingClientRect().width, done: el.firstElementChild.getBoundingClientRect().width }))
    assert.ok(Math.abs(bar.done / bar.all - 0.123) < 0.01, `barre remplie à ${bar.done / bar.all}`)
    // Son niveau.
    const level = clean(await page.textContent('.future-page__card >> nth=1'))
    assert.match(level, /Son niveau9,3 sur 100/)
    assert.equal((await page.getAttribute('.future-page__chart-line', 'points')).trim().split(' ').length, 4, 'un point par examen')
    const chart = await page.$eval('.future-page__chart', (el) => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, stroke: getComputedStyle(el.querySelector('polyline')).stroke }))
    assert.ok(chart.width > 400 && chart.height > 100 && chart.stroke !== 'none', JSON.stringify(chart))
    assert.deepEqual(await page.locator('.future-page__levels li').evaluateAll((els) => els.map((el) => el.textContent)), ['Français12', 'Compréhension10', 'Savoir9', 'Code6'])
    const bars = await page.locator('.future-page__level-bar > span').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)))
    assert.ok(bars[0] > bars[3] && bars[3] > 0, `barres : ${bars.join(', ')}`)
    assert.match(level, /Premiers examens : 3,2 sur 100\. Derniers examens : 7,7 sur 100\./)
    // Rien à lancer : la page ne fait que montrer.
    assert.equal(await page.locator('.future-page button, .future-page input, .future-page a').count(), 0)
    assert.equal(await page.locator('[role="alert"]').count(), 0)
    assert.equal(await page.$eval('.future-page__card', (el) => getComputedStyle(el).borderStyle), 'solid', 'habillé par le CSS de Jaris')
  })
})

test('elle se relit toute seule toutes les 10 minutes, sans qu’on y touche', options, async () => {
  const setup = `window.__view = (n) => ({ model: { progress: n === 1 ? 0.123 : 0.5, parameters: null, updatedAt: Date.now() - 60000, exams: [] }, failed: false })`
  await withPage(setup, async (page) => {
    await page.waitForSelector('.future-page__score:has-text("12 sur 100")')
    assert.equal(await page.evaluate(() => window.__calls), 1)
    await page.clock.fastForward(9 * 60_000)
    assert.equal(await page.evaluate(() => window.__calls), 1, 'pas avant 10 minutes')
    await page.clock.fastForward(61_000)
    await page.waitForSelector('.future-page__score:has-text("50 sur 100")')
    assert.equal(await page.evaluate(() => window.__calls), 2)
    // Pas encore d'examen : la page le dit, sans note ni courbe inventées.
    assert.match(await page.textContent('.future-page__card >> nth=1'), /Son premier examen n'a pas encore eu lieu\./)
    assert.equal(await page.locator('.future-page__chart').count(), 0)
  })
})

test('tout début, pas commencé, pas de nouvelles : la page dit ce qu’elle sait et n’invente rien', options, async () => {
  // Tout début : l'entraînement ne reste pas affiché à « 0 ».
  await withPage(`window.__view = ${JSON.stringify({ model: model({ progress: 0.0011, exams: EXAMS.slice(0, 1), updatedAt: Date.now() - 3 * 3_600_000 }), failed: false })}`, async (page) => {
    await page.waitForSelector('.future-page__score')
    const first = clean(await page.textContent('.future-page__card >> nth=0'))
    assert.match(first, /Entraînement0,11 sur 100/)
    assert.match(first, /Mis à jour il y a 3 heures/)
    assert.ok((await page.$eval('.future-page__bar > span', (el) => el.getBoundingClientRect().width)) >= 2, 'la barre reste visible')
    assert.match(clean(await page.textContent('.future-page__card >> nth=1')), /2,4 sur 100/)
  })
  // Étape 615 : presque fini n'est pas fini (arrondi, 99,5 s'affichait « 100 sur 100 »).
  for (const [progress, shown] of [[0.9951, '99'], [0.9999, '99'], [1, '100']]) {
    await withPage(`window.__view = ${JSON.stringify({ model: model({ progress }), failed: false })}`, async (page) => {
      await page.waitForSelector('.future-page__score')
      assert.equal(clean(await page.textContent('.future-page__score >> nth=0')), `${shown} sur 100`, `avancement ${progress}`)
      assert.equal(await page.getAttribute('.future-page__bar', 'aria-valuenow'), shown)
    })
  }
  // Pas encore commencé.
  await withPage(`window.__view = ${JSON.stringify({ model: model({ progress: 0, exams: [], parameters: null }), failed: false })}`, async (page) => {
    await page.waitForSelector('.future-page__score')
    const first = clean(await page.textContent('.future-page__card >> nth=0'))
    assert.match(first, /Entraînement0 sur 100/)
    assert.match(first, /Son entraînement n'a pas encore commencé\./)
    assert.doesNotMatch(first, /Mis à jour/)
  })
  // Jamais rien lu (pas d'Internet) : le message, l'alerte, et rien d'autre — ni nombre, ni carte « niveau ».
  await withPage(`window.__view = ${JSON.stringify({ model: null, failed: true })}`, async (page) => {
    await page.waitForSelector('[role="alert"]')
    assert.match(await page.textContent('.future-page__card'), /Notre propre modèle arrive bientôt\..*Impossible de lire les nouvelles de l'entraînement pour l'instant\./s)
    assert.equal(await page.locator('.future-page__score').count(), 0)
    assert.equal(await page.locator('.future-page__card').count(), 1)
  })
  // Internet coupé après une première lecture : les derniers nombres restent, avec l'alerte.
  await withPage(`window.__view = ${JSON.stringify({ model: model(), failed: true })}`, async (page) => {
    await page.waitForSelector('[role="alert"]')
    assert.match(clean(await page.textContent('.future-page__card >> nth=0')), /12 sur 100/)
    assert.equal(await page.locator('.future-page__card').count(), 2)
  })
  // Le main ne répond pas du tout : pareil, pas de page blanche.
  await withPage('window.__refuse = true', async (page) => {
    await page.waitForSelector('[role="alert"]')
    assert.match(await page.textContent('.future-page__card'), /Impossible de lire les nouvelles/)
  })
})

test('fenêtre étroite (420 px) : rien ne déborde, les niveaux passent sur deux lignes', options, async () => {
  await withPage(`window.__view = ${JSON.stringify({ model: model(), failed: false })}`, async (page) => {
    await page.waitForSelector('.future-page__levels')
    const rows = await page.$eval('.future-page__levels > li', (el) => getComputedStyle(el).gridTemplateRows.split(' ').length)
    assert.equal(rows, 2)
    const cards = await page.locator('.future-page__card').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))
    assert.ok(cards.every((height) => height > 80), `cartes tassées : ${cards.join(', ')}`)
  }, 420)
})
