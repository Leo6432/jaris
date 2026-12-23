import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 609 (Léo : « ajoute un truc pour voir le contexte comme Claude, et dans paramètres choisir le contexte max de
 * chaque modèle ») : la jauge à côté du choix de modèle et le réglage d'Options → Modèles, dans le vrai App.tsx avec le CSS
 * compilé (`npm run build` avant ce test).
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}
const skip = chromium ? false : 'Playwright absent'
const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-context-gauge-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from './src/App'

const entry = { model: 'lfm3:1.7b', vramGb: 2.2, usedIn: [], intelligence: null }
const steps = (list) => list.map(([tokens, gb, fit]) => ({ tokens, gb, fit }))
let settings = {
  gpuGb: 7, totalGb: 33, chatModel: 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', codeModel: 'lfm3:1.7b',
  models: [
    { model: 'lfm3:1.7b', usedIn: ['Faible', 'Code'], automatic: 65536, chosen: null, largest: 262144, limits: { chat: 65536, app: 65536, agent: 32768 },
      steps: steps([[16384, 2.2, 'gpu'], [32768, 2.4, 'gpu'], [65536, 2.9, 'gpu'], [131072, 3.9, 'gpu'], [262144, 5.7, 'gpu']]) },
    { model: 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', usedIn: ['Moyen'], automatic: 16384, chosen: null, largest: 131072, limits: { chat: 16384, app: 65536, agent: 32768 },
      steps: steps([[16384, 6.2, 'gpu'], [32768, 9.2, 'ram'], [65536, 15.2, 'ram'], [131072, 27.1, 'ram'], [262144, 51, 'none'], [524288, 98.8, 'none']]) },
    { model: 'gemma4:e4b', usedIn: [], automatic: 16384, chosen: null, largest: 131072, limits: { chat: 16384, app: 65536, agent: 32768 },
      steps: steps([[16384, 8.2, 'ram'], [32768, 8.5, 'ram'], [65536, 9.3, 'ram'], [131072, 10.8, 'ram']]) }
  ]
}
const usage = { model: 'lfm3:1.7b', window: 65536, used: 32768, parts: { instructions: 4096, conversation: 20480, documents: 7168, reply: 1024 } }
const threads = {
  a: [{ role: 'user', content: 'salut' }, { role: 'assistant', content: 'Bonjour.', context: usage }],
  b: [{ role: 'user', content: 'vieille question' }, { role: 'assistant', content: 'Réponse d’avant la jauge.' }]
}
let activeId = 'a'
const list = () => ({ activeId, conversations: ['a', 'b'].map((id) => ({ id, title: 'Conversation ' + id, createdAt: '', updatedAt: new Date().toISOString(), messageCount: 2 })) })
window.__set = []
window.__listeners = {}
const known = {
  getProfile: async () => ({ name: 'Léo', capacityScanDone: true, models: {}, changelogSeen: '99.0.0' }),
  getErrorReports: async () => ({ asked: true, enabled: false }),
  getRuntimeSetupStatus: async () => ({ ready: true, missing: [] }),
  getSetupStatus: async () => ({ ready: true, missing: [] }),
  getStartupState: async () => ({ ready: true, timedOut: false, steps: [] }),
  getWindowChrome: async () => ({ titleBar: true }),
  getWidgetMode: async () => 'voice',
  getNewModels: async () => [],
  getAppVersion: async () => '0.112.0',
  getMyModelPicks: async () => ({ gpuName: 'RTX 3070', vramGb: 8, ramGb: 32, flash: entry, medium: entry, large: entry, vision: entry, code: entry, upgrades: {}, installCheck: null }),
  getModelChoice: async () => ({ selected: null, installed: [], autoModel: null, thinking: null, roles: [] }),
  getMemoryGraph: async () => ({ nodes: [], links: [] }),
  listConversations: async () => list(),
  selectConversation: async (id) => { activeId = id; return list() },
  getChatHistory: async () => threads[activeId],
  getChatBusy: async () => false,
  getGeneratedApps: async () => [],
  loadCodeConversations: async () => ({ repos: [], conversations: {} }),
  githubStatus: async () => ({ available: false, connected: false, login: null }),
  listGeneratedImages: async () => [],
  listGeneratedVideos: async () => [],
  getConversationHistory: async () => [],
  scheduledTasksList: async () => ({ tasks: [], running: null }),
  generateApp: () => new Promise((resolve, reject) => { window.__finish = () => reject(new Error('arrêté pour le test')) }),
  getContextSettings: async () => settings,
  setContextMax: async (model, tokens) => {
    window.__set.push([model, tokens])
    if (window.__fail) throw new Error('disque plein')
    settings = { ...settings, models: settings.models.map((m) => (m.model === model ? { ...m, chosen: tokens, limits: { ...m.limits, chat: tokens ?? m.automatic } } : m)) }
    return settings
  }
}
window.jaris = new Proxy(known, {
  get(target, key) {
    if (key in target) return target[key]
    if (String(key).startsWith('on')) return (callback) => { (window.__listeners[key] ??= []).push(callback); return () => {} }
    return async () => null
  }
})
createRoot(document.getElementById('root')).render(<App />)
`

let pageHtml = null
function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-context-gauge-ui-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath, logLevel: 'silent' })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  rmSync(outDir, { recursive: true, force: true })
  return pageHtml
}

async function withPage(width, run) {
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: 'fr-FR' })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(10_000)
    await page.setContent(buildPage())
    await run(page)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
const mode = (page, name) => page.getByRole('button', { name, exact: true }).first().click()
const gauge = (page) => page.locator('.context-gauge__trigger:visible').first()
const openSettings = async (page) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('jaris:open-context-settings')))
  await page.waitForSelector('.context-limits__model')
}

test('Chat : la jauge montre la conversation affichée, et repart à zéro quand on en ouvre une autre', { skip }, async () => {
  await withPage(1280, async (page) => {
    await mode(page, 'Chat')
    await gauge(page).waitFor()
    assert.match(await gauge(page).innerText(), /^50\s%$/)
    await gauge(page).click()
    const panel = page.locator('.context-gauge__panel')
    const text = (await panel.innerText()).replace(/\s+/g, ' ')
    assert.match(text, /32k \/ 64k/)
    assert.match(text, /Consignes et outils 4k Conversation 20k Documents, code et pages web 7k Dernière réponse 1k Libre 32k/)
    // Étape 611 : le résumé se fait AVANT que ce soit plein (conversationRecap.ts), la phrase disait « Une fois plein ».
    assert.match(text, /Avant que ce soit plein, Jaris résume le début et continue\./)
    // La barre : chaque partie à sa taille, la moitié en tout.
    const widths = await page.$$eval('.context-gauge__segment', (segments) => segments.map((segment) => segment.getBoundingClientRect().width))
    const bar = await page.$eval('.context-gauge__bar', (el) => el.getBoundingClientRect().width)
    assert.equal(widths.length, 4)
    assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) / bar - 0.5) < 0.02, `${widths} sur ${bar}`)
    // Le panneau tient dans la fenêtre.
    const box = await panel.boundingBox()
    assert.ok(box.y >= 0 && box.x + box.width <= 1280)
    await page.keyboard.press('Escape')
    // Une conversation d'avant la jauge : le maximum est connu, le compte pas encore.
    await page.getByRole('button', { name: /Conversation b/ }).first().click()
    await page.waitForFunction(() => /^0\s%$/.test([...document.querySelectorAll('.context-gauge__percent')].find((el) => el.offsetParent)?.textContent ?? ''))
    await gauge(page).click()
    assert.match((await panel.innerText()).replace(/\s+/g, ' '), /Nanbeige4\.3-3B 0 \/ 16k .*prochaine réponse/)
  })
})

test('Code : la jauge suit le travail en direct, et le garde une fois fini', { skip }, async () => {
  await withPage(1280, async (page) => {
    await mode(page, 'Code')
    await gauge(page).waitFor()
    assert.match(await gauge(page).innerText(), /^0\s%$/)
    await page.locator('textarea:visible').first().fill('un minuteur')
    await page.locator('.composer__send:visible').first().click()
    await page.waitForFunction(() => Boolean(window.__finish))
    await page.evaluate(() => {
      const context = { model: 'lfm3:1.7b', window: 65536, used: 16384, parts: { instructions: 2000, conversation: 400, documents: 0, reply: 13984 } }
      for (const listener of window.__listeners.onCodeGenProgress) listener({ label: 'Écriture', stepIndex: 1, stepCount: 2, charsWritten: 120, thinking: false, idleMs: 0, elapsedMs: 1000, phase: 'writing', context })
    })
    await page.waitForFunction(() => /^25\s%$/.test([...document.querySelectorAll('.context-gauge__percent')].find((el) => el.offsetParent)?.textContent ?? ''))
    await page.locator('.composer__send--stop:visible').click()
    await page.evaluate(() => window.__finish())
    await page.locator('.composer__send--stop:visible').waitFor({ state: 'detached' })
    await page.waitForTimeout(300)
    assert.match(await gauge(page).innerText(), /^25\s%$/)
  })
})

test('« Régler le maximum » ouvre Options directement sur le réglage du contexte', { skip }, async () => {
  await withPage(1280, async (page) => {
    await mode(page, 'Chat')
    await gauge(page).click()
    await page.getByRole('button', { name: 'Régler le maximum' }).click()
    const first = page.locator('.context-limits__model').first()
    await first.waitFor()
    await page.waitForTimeout(200)
    const box = await first.boundingBox()
    assert.ok(box.y > 0 && box.y < 500, `la première carte est à ${box.y}px`)
  })
})

test('le réglage : une taille impossible n’est pas proposée, un clic l’enregistre, Auto l’efface, un échec la remet', { skip }, async () => {
  await withPage(1280, async (page) => {
    await openSettings(page)
    const card = page.locator('.context-limits__model', { hasText: 'Nanbeige4.3-3B' })
    const model = 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M'
    assert.deepEqual(await card.locator('.context-limits__step-tokens').allInnerTexts(), ['16k', '32k', '64k', '128k'])
    assert.match((await card.locator('.context-limits__locked').innerText()).replace(/\s/g, ' '), /jusqu'à 512k, mais il faudrait 98,8 Go/)
    // Le trait de la carte graphique passe entre 6,2 Go (dessous) et 9,2 Go (dessus).
    const line = (await card.locator('.context-limits__card').boundingBox()).y
    const tops = await card.locator('.context-limits__bar').evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().top))
    assert.ok(tops[0] >= line - 1 && tops[1] < line + 1, `trait ${line}, barres ${tops}`)
    await card.locator('.context-limits__step').nth(2).click()
    await page.waitForFunction(() => window.__set.length === 1)
    assert.deepEqual(await page.evaluate(() => window.__set.at(-1)), [model, 65536])
    assert.match(await card.locator('.context-limits__value').innerText(), /Revenir à Auto\s+64k\s+15,2\sGo/)
    // Clavier : une taille de plus.
    await card.getByRole('slider').focus()
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => window.__set.length === 2)
    assert.deepEqual(await page.evaluate(() => window.__set.at(-1)), [model, 131072])
    // Un échec d'écriture : l'ancien réglage revient, avec la vraie raison.
    await page.evaluate(() => (window.__fail = true))
    await card.locator('.context-limits__step').nth(1).click()
    await page.getByRole('alert').filter({ hasText: 'disque plein' }).waitFor()
    assert.match(await card.locator('.context-limits__tokens').innerText(), /^128k$/)
    await page.evaluate(() => (window.__fail = false))
    await card.getByRole('button', { name: 'Revenir à Auto' }).click()
    await page.waitForFunction(() => window.__set.length === 4)
    assert.deepEqual(await page.evaluate(() => window.__set.at(-1)), [model, null])
    // La taille marquée « Auto » ne crée pas de réglage non plus.
    await card.locator('.context-limits__step').nth(1).click()
    await page.waitForFunction(() => window.__set.length === 5)
    await card.locator('.context-limits__step').nth(0).click()
    await page.waitForFunction(() => window.__set.length === 6)
    assert.deepEqual(await page.evaluate(() => window.__set.at(-1)), [model, null])
    // Les modèles pas utilisés restent repliés.
    assert.equal(await page.locator('.context-limits__model').count(), 2)
    await page.getByRole('button', { name: 'Voir les autres modèles' }).click()
    assert.equal(await page.locator('.context-limits__model').count(), 3)
  })
})

test('à 760 px, rien ne déborde et les barres restent alignées', { skip }, async () => {
  await withPage(760, async (page) => {
    await openSettings(page)
    await page.getByRole('button', { name: 'Voir les autres modèles' }).click()
    const measured = await page.$$eval('.context-limits__bars', (rows) =>
      rows.map((row) => ({
        overflow: row.scrollWidth - row.clientWidth,
        bottoms: new Set([...row.querySelectorAll('.context-limits__bar')].map((bar) => Math.round(bar.getBoundingClientRect().bottom))).size,
        clipped: [...row.querySelectorAll('.context-limits__step')].some((step) => step.scrollWidth > step.clientWidth + 1)
      }))
    )
    assert.equal(measured.length, 3)
    for (const row of measured) assert.deepEqual(row, { overflow: 0, bottoms: 1, clipped: false })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  })
})
