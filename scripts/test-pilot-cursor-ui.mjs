import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, globSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

/**
 * Étape 588 — l'orbe-souris du pilotage (PilotCursor.tsx), dans sa vraie fenêtre de 380 × 150 et avec le vrai CSS
 * compilé (`npm run build` avant ce test) : l'orbe au bon endroit, la bulle « Oui / Non » entièrement visible quel que
 * soit le coin où l'orbe se trouve (près des bords de l'écran, elle change de coin), et les deux boutons répondent.
 * `PILOT_CURSOR_SHOTS=<dossier>` : captures pour Léo.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-pilot-cursor-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import PilotCursor from './src/components/PilotCursor'
window.__answers = []
window.jaris = { onPilotCursor: (cb) => { window.__set = cb; return () => {} }, answerPilotCursor: (yes) => window.__answers.push(yes) }
createRoot(document.getElementById('root')).render(<PilotCursor initial={window.__state} />)
`

let pageHtml = null
function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-pilot-cursor-ui-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath, logLevel: 'silent' })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

const QUESTION = { question: "J'envoie ? (« Envoyer »)", yes: 'Oui', no: 'Non' }
const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

async function withCursor(state, scheme, run) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 380, height: 150 }, colorScheme: scheme, deviceScaleFactor: process.env.PILOT_CURSOR_SHOTS ? 2 : 1 })
    await page.setContent(buildPage().replace('<body>', `<body><script>window.__state = ${JSON.stringify(state)}</script>`))
    await page.waitForSelector('.pilot-cursor__orb canvas, .pilot-cursor__orb svg, .pilot-cursor__orb > *')
    await run(page)
  } finally {
    await browser.close()
  }
}

// Les quatre coins où pilotCursor.ts peut mettre le point visé (placeOrb : 16 ou 364 en x, 16 ou 134 en y).
const CORNERS = [
  { ox: 16, oy: 16, name: 'haut-gauche' },
  { ox: 364, oy: 16, name: 'bord droit' },
  { ox: 16, oy: 134, name: 'bas de l’écran' },
  { ox: 364, oy: 134, name: 'coin bas-droit' }
]
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

for (const corner of CORNERS) {
  for (const scheme of ['dark', 'light']) {
    test(`étape 588 : orbe ${corner.name} (${scheme}) — bulle entière dans la fenêtre, à côté de l’orbe sans la cacher, Oui/Non répondent`, options, async () => {
      await withCursor({ ox: corner.ox, oy: corner.oy, confirm: QUESTION }, scheme, async (page) => {
        // Le point visé exactement sur la cible ; l'orbe juste à côté, SANS couvrir la cible (le bouton reste lisible).
        const tip = await page.locator('.pilot-cursor__tip').boundingBox()
        assert.equal(Math.round(tip.x + tip.width / 2), corner.ox)
        assert.equal(Math.round(tip.y + tip.height / 2), corner.oy)
        const orb = await page.locator('.pilot-cursor__orb').boundingBox()
        const target = { x: corner.ox - 5, y: corner.oy - 5, width: 10, height: 10 }
        assert.equal(overlap(orb, target), false, `orbe ${JSON.stringify(orb)} sur la cible`)
        assert.ok(orb.x >= 0 && orb.y >= 0 && orb.x + orb.width <= 380 && orb.y + orb.height <= 150, JSON.stringify(orb))
        const bubble = await page.locator('.pilot-cursor__bubble').boundingBox()
        assert.ok(bubble.x >= 0 && bubble.y >= 0 && bubble.x + bubble.width <= 380 && bubble.y + bubble.height <= 150, JSON.stringify(bubble))
        assert.equal(overlap(bubble, orb), false, `bulle ${JSON.stringify(bubble)} sur l'orbe ${JSON.stringify(orb)}`)
        assert.equal(overlap(bubble, target), false, `bulle ${JSON.stringify(bubble)} sur la cible`)
        assert.equal(await page.textContent('.pilot-cursor__question'), QUESTION.question)
        // Le fond reste transparent : seules l'orbe et la bulle se dessinent par-dessus l'application de Léo.
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)')
        if (process.env.PILOT_CURSOR_SHOTS) await page.screenshot({ path: join(process.env.PILOT_CURSOR_SHOTS, `orbe-${corner.ox}-${corner.oy}-${scheme}.png`), omitBackground: true })
        await page.click('.pilot-cursor__yes')
        await page.click('.pilot-cursor__no')
        assert.equal(JSON.stringify(await page.evaluate(() => window.__answers)), '[true,false]')
      })
    })
  }
}

test('étape 588 : sans question, l’orbe seule ; une question arrivée ensuite s’affiche, puis disparaît', options, async () => {
  await withCursor({ ox: 16, oy: 16, confirm: null }, 'dark', async (page) => {
    assert.equal(await page.locator('.pilot-cursor__bubble').count(), 0)
    await page.evaluate((q) => window.__set({ ox: 16, oy: 16, confirm: q }), QUESTION)
    await page.waitForSelector('.pilot-cursor__bubble')
    await page.evaluate(() => window.__set({ ox: 16, oy: 16, confirm: null }))
    await page.waitForSelector('.pilot-cursor__bubble', { state: 'detached' })
  })
})
