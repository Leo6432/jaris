import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Étape 586 (Léo : « pour le téléphone, on doit aller dans Options et se connecter, mais si tu ne connais pas, tu ne peux
 * pas : fais en sorte qu'on puisse se connecter au téléphone sans aller dans Options ») : la fenêtre « Téléphone », ouverte
 * par l'icône du haut, affiche tout de suite le QR code quand l'accès est prêt, et l'étape à faire sinon.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}
const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-phone-dialog-entry.tsx')
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import PhoneDialog from './src/components/PhoneDialog'
window.__calls = []
const READY = { state: 'ready', address: 'https://jaris-pc.example.ts.net', devices: [], message: null }
window.jaris = {
  getPhoneAccess: async () => window.__status || READY,
  onPhoneAccessChanged: () => () => {},
  createPhonePairing: async () => { window.__calls.push('pair'); return { code: '12345678', link: 'https://jaris-pc.example.ts.net/#code=12345678', expiresAt: Date.now() + 600000 } },
  setPhoneAccessEnabled: async (on) => { window.__calls.push(['enable', on]); return READY },
  openPhoneAccessLink: async () => {},
  removePhoneDevice: async () => READY,
  logoutPhoneAccess: async () => READY
}
function Root() {
  const [open, setOpen] = useState(true)
  return open ? <PhoneDialog onClose={() => setOpen(false)} /> : <p id="closed">fermé</p>
}
createRoot(document.getElementById('root')).render(<Root />)
`
let html = null
function page() {
  if (html) return html
  const dir = mkdtempSync(join(tmpdir(), 'jaris-phone-dialog-'))
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, define: { 'process.env.NODE_ENV': '"production"' }, outfile: join(dir, 'b.js'), logLevel: 'silent' })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script>${readFileSync(join(dir, 'b.js'), 'utf8')}</script></body></html>`
  return html
}
async function withPage(run, init = '') {
  const browser = await chromium.launch()
  try {
    const p = await browser.newPage({ viewport: { width: 1000, height: 760 } })
    await p.setContent(init ? page().replace('<body>', `<body><script>${init}</script>`) : page())
    await run(p)
  } finally {
    await browser.close()
  }
}
const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

test('étape 586 : accès prêt → le QR code et le code s’affichent tout de suite, sans clic de plus ; Échap ferme', options, async () => {
  await withPage(async (p) => {
    await p.waitForSelector('.phone-dialog')
    assert.match(await p.textContent('.phone-dialog__title'), /Jaris sur ton téléphone/)
    await p.waitForSelector('.phone-access__qr')
    assert.match(await p.textContent('.phone-access__code'), /1234 5678/)
    assert.deepEqual(await p.evaluate(() => window.__calls), ['pair'], 'un seul code créé')
    const box = await p.$eval('.phone-dialog', (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight } })
    assert.ok(box.top >= 0 && box.bottom <= box.h, 'la fenêtre tient dans l’écran')
    await p.keyboard.press('Escape')
    await p.waitForSelector('#closed')
  })
})

test('étape 586 : accès coupé → l’interrupteur pour l’activer, dans la même fenêtre ; clic à côté ferme', options, async () => {
  await withPage(async (p) => {
    await p.waitForSelector('.phone-dialog .phone-access')
    assert.equal(await p.locator('.phone-access__qr').count(), 0)
    assert.deepEqual(await p.evaluate(() => window.__calls), [], 'aucun code sans accès')
    await p.mouse.click(10, 10)
    await p.waitForSelector('#closed')
  }, "window.__status = { state: 'off', address: null, devices: [], message: null }")
})
