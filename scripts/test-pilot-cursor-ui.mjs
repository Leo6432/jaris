import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, globSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

/**
 * Étape 588 — la souris de Jaris pendant le pilotage (PilotCursor.tsx), dans ses vraies fenêtres et avec le vrai CSS
 * compilé (`npm run build` avant ce test). Léo : « je veux une souris » et « la popup en haut, sur le widget » :
 * la flèche (bout exactement au point visé, fond transparent) ; la question « Oui / Non » qui tient dans sa fenêtre
 * de 380 × 112 même longue, dans les deux thèmes, et dont les boutons répondent. `PILOT_CURSOR_SHOTS=<dossier>` :
 * captures pour Léo.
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
import { PilotArrow, PilotConfirm } from './src/components/PilotCursor'
window.__answers = []
window.jaris = { onPilotCursor: (cb) => { window.__set = cb; return () => {} }, answerPilotCursor: (yes) => window.__answers.push(yes) }
createRoot(document.getElementById('root')).render(window.__part === 'arrow' ? <PilotArrow /> : <PilotConfirm initial={window.__state} />)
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

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }
const shots = process.env.PILOT_CURSOR_SHOTS

async function withPart(init, size, scheme, run) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: size, colorScheme: scheme, deviceScaleFactor: shots ? 2 : 1 })
    await page.setContent(buildPage().replace('<body>', `<body><script>${init}</script>`))
    await run(page)
  } finally {
    await browser.close()
  }
}

test('étape 588 : la flèche — son bout exactement au point visé (4, 4), fond transparent, ne bloque aucun clic', options, async () => {
  await withPart("window.__part = 'arrow'", { width: 40, height: 40 }, 'dark', async (page) => {
    const path = await page.locator('.pilot-arrow path').getAttribute('d')
    assert.match(path, /^M4 4 /, 'le dessin commence par le bout de la flèche')
    const box = await page.locator('.pilot-arrow').boundingBox()
    assert.deepEqual([box.x, box.y], [0, 0])
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)')
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.pilot-arrow')).pointerEvents), 'none')
    if (shots) await page.screenshot({ path: join(shots, 'fleche.png'), omitBackground: true })
  })
})

const SHORT = { question: "J'envoie ? (« Envoyer »)", yes: 'Oui', no: 'Non' }
const LONG = { question: "J'écris le mot de passe dans « Mot de passe de votre compte Microsoft personnel » ?", yes: 'Ja', no: 'Nein' }

for (const scheme of ['dark', 'light']) {
  for (const [label, confirm] of [['courte', SHORT], ['longue', LONG]]) {
    test(`étape 588 : la question ${label} (${scheme}) — tient dans sa fenêtre de 380 × 112, Oui/Non répondent`, options, async () => {
      await withPart(`window.__state = ${JSON.stringify({ confirm })}`, { width: 380, height: 112 }, scheme, async (page) => {
        await page.waitForSelector('.pilot-confirm')
        assert.equal(await page.textContent('.pilot-confirm__question'), confirm.question)
        for (const sel of ['.pilot-confirm', '.pilot-confirm__question', '.pilot-confirm__yes', '.pilot-confirm__no']) {
          const b = await page.locator(sel).boundingBox()
          assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 380 && b.y + b.height <= 112, `${sel} ${JSON.stringify(b)}`)
        }
        const q = await page.locator('.pilot-confirm__question').boundingBox()
        const yes = await page.locator('.pilot-confirm__yes').boundingBox()
        assert.ok(q.y + q.height <= yes.y, 'le texte ne passe pas sous les boutons')
        // La carte suit son texte : pas de grand vide entre la question et les boutons.
        assert.ok(yes.y - (q.y + q.height) <= 12, `vide de ${yes.y - (q.y + q.height)} px`)
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)')
        if (shots && confirm === SHORT) await page.screenshot({ path: join(shots, `question-${scheme}.png`), omitBackground: true })
        await page.click('.pilot-confirm__yes')
        await page.click('.pilot-confirm__no')
        assert.equal(JSON.stringify(await page.evaluate(() => window.__answers)), '[true,false]')
      })
    })
  }
}

test('étape 588 : sans question, rien ; une question arrivée ensuite s’affiche, puis disparaît', options, async () => {
  await withPart('window.__state = { confirm: null }', { width: 380, height: 112 }, 'dark', async (page) => {
    assert.equal(await page.locator('.pilot-confirm').count(), 0)
    await page.evaluate((q) => window.__set({ confirm: q }), SHORT)
    await page.waitForSelector('.pilot-confirm')
    await page.evaluate(() => window.__set({ confirm: null }))
    await page.waitForSelector('.pilot-confirm', { state: 'detached' })
  })
})
