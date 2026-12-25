import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, globSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Sélecteur de modèle (étape 141) devenu « modèle + réflexion » façon ChatGPT (étapes 191 à 193), sur le VRAI
 * ChatPanel et le vrai CSS compilé. Léo (étape 193, capture de ChatGPT à l'appui) : le modèle est affiché dès
 * l'ouverture ; l'icône de raisonnement n'apparaît que si le modèle réfléchit ; la barre seulement s'il a des
 * niveaux, avec un cran par niveau RÉEL — jamais « max » sur un modèle qui n'a rien. Playwright absent : tests
 * ignorés, jamais verts en silence.
 *
 * Étape 617 (Léo, capture d'une autre application) : le logo du créateur et le nom lisible du modèle, une liste de TOUS
 * les modèles installés (filtre par créateur, recherche). La réflexion n'a pas bougé : la barre, ou le cerveau.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-model-picker-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import Panel from './src/components/ChatPanel'
import ModelEffortPicker from './src/components/ModelEffortPicker'

const INSTALLED = ['gemma4:12b', 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest', 'qwen3.8:27b', 'muse-glimmer-1.5:30b-q4_K', 'mystere:7b']
window.__choices = { code: null, chat: null }
window.__thinks = { code: null, chat: null }
window.__calls = []

const ROLES = [
  { value: 'role:flash', label: 'Rapide', model: 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest', installed: true },
  { value: 'role:medium', label: 'Médium', model: 'gemma4:12b', installed: true },
  { value: 'role:large', label: 'Puissant', model: 'qwen3.8:27b', installed: true }
]
// Ce que le main calcule depuis /api/show (shared/effort.ts), pour chaque modèle.
const THINKING = {
  'qwen3.8:27b': { kind: 'levels', options: ['off', 'low', 'medium', 'xhigh'].map((l) => ({ value: l === 'off' ? false : l, label: l })) },
  'gemma4:12b': { kind: 'toggle', options: [{ value: false, label: 'off' }, { value: true, label: 'on' }] },
  'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest': { kind: 'none', options: [] },
  'qwen2.5-coder:7b': { kind: 'none', options: [] },
  'muse-glimmer-1.5:30b-q4_K': { kind: 'levels', options: ['low', 'high'].map((l) => ({ value: l, label: l })) },
  'mystere:7b': { kind: 'none', options: [] }
}

window.jaris = {
  getChatHistory: () => Promise.resolve([]),
  listConversations: () => Promise.resolve({ activeId: 'a', conversations: [{ id: 'a', title: 'Nouvelle conversation', createdAt: '', updatedAt: '2026-09-14T10:00:00.000Z', messageCount: 0 }] }),
  selectConversation: () => Promise.resolve({ activeId: 'a', conversations: [] }),
  createConversation: () => Promise.resolve({ activeId: 'a', conversations: [] }),
  deleteConversation: () => Promise.resolve({ activeId: 'a', conversations: [] }),
  onLog: () => () => {},
  onChatStreamToken: () => () => {},
  onChatWebActivity: () => () => {},
  getProfile: () => Promise.resolve({ soundEffectsEnabled: false }),
  pickImageFile: () => Promise.resolve(null),
  sendChatMessage: () => Promise.resolve({ role: 'assistant', content: 'ok' }),
  getModelChoice: (mode) => {
    const autoModel = mode === 'code' ? 'qwen2.5-coder:7b' : null
    const selected = window.__choices[mode] ?? null
    const model = selected ? (ROLES.find((r) => r.value === selected)?.model ?? selected) : autoModel
    return Promise.resolve({
      selected,
      installed: window.__ollamaDown ? null : INSTALLED,
      autoModel,
      // Comme le main (étape 201) : Rapide/Médium/Puissant pour discuter, aucun choix en Code.
      roles: mode === 'code' ? [] : ROLES,
      models: mode === 'code' ? [] : INSTALLED.map((model) => ({ model, title: model })),
      thinking: model ? { model, ...THINKING[model], selected: window.__thinks[mode] } : null
    })
  },
  setThinkChoice: (mode, think) => {
    window.__calls.push(['think', mode, think])
    window.__thinks[mode] = think
    return Promise.resolve()
  },
  setModelChoice: (mode, model) => {
    window.__calls.push([mode, model])
    if (window.__refuse) return Promise.reject(new Error(window.__refuse))
    window.__choices[mode] = model
    window.__thinks[mode] = null
    return Promise.resolve()
  }
}

createRoot(document.getElementById('root')).render(<Panel />)
createRoot(document.getElementById('code-picker')).render(<ModelEffortPicker mode="code" />)
`

let pageHtml = null
let outDir = null

function buildPage() {
  if (pageHtml) return pageHtml
  outDir = mkdtempSync(join(tmpdir(), 'jaris-model-picker-ui-'))
  const bundlePath = join(outDir, 'bundle.js')

  writeFileSync(entryPath, ENTRY)
  try {
    execFileSync(
      'npx',
      [
        'esbuild',
        entryPath,
        '--bundle',
        '--format=iife',
        '--loader:.tsx=tsx',
        '--loader:.png=dataurl', '--loader:.webp=dataurl',
        '--jsx=automatic',
        `--alias:@=${join(projectRoot, 'src')}`,
        `--outfile=${bundlePath}`
      ],
      { cwd: projectRoot, stdio: 'pipe' }
    )
  } finally {
    rmSync(entryPath, { force: true })
  }

  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>
    html,body{margin:0;height:100%;background:#05070c;}
    #root{height:90%;display:flex;}
    ${css}
    #code-picker{position:fixed;left:40px;bottom:40px;}
  </style></head><body><div id="root"></div><div id="code-picker"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

/** try/finally : sinon une assertion qui échoue laisse Chromium ouvert et `node --test` ne se termine jamais. */
async function withPage(run, init = '') {
  const html = buildPage()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.setContent(init ? html.replace('<body>', `<body><script>${init}</script>`) : html)
    await page.waitForSelector('#root .effort-picker__trigger')
    await run(page)
  } finally {
    await browser.close()
  }
}


const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

// Étape 426 (Léo, captures de ChatGPT : « fais comme ChatGPT ») : le champ du Chat tient sur UNE ligne en pilule
// (« + », le texte, modèle/effort, envoi) et ne passe à « texte en haut, boutons en dessous » (étape 191) que quand le
// texte passe à la ligne — comme celui de ChatGPT aujourd'hui.
test('le champ du Chat : une ligne en pilule (« + », texte, modèle/effort, envoi rond) ; texte long : texte en haut, boutons en dessous', options, async () => {
  await withPage(async (page) => {
    const box = async (sel) => page.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, mid: r.y + r.height / 2 } })
    let input = await box('#root .composer__input')
    let plus = await box('#root .composer__plus')
    let picker = await box('#root .effort-picker__trigger')
    let send = await box('#root .composer__send')
    const composer = await box('#root .composer')
    assert.ok(composer.h <= 60, `une seule ligne (${composer.h} px)`)
    for (const [name, b] of [['texte', input], ['modèle', picker], ['envoi', send]]) {
      assert.ok(Math.abs(b.mid - plus.mid) <= 3, `${name} sur la même ligne que « + »`)
    }
    assert.ok(plus.x + plus.w <= input.x && input.x + input.w <= picker.x && picker.x < send.x, '« + », texte, modèle/effort, envoi')
    const radius = await page.$eval('#root .composer', (el) => parseFloat(getComputedStyle(el).borderTopLeftRadius))
    assert.ok(radius >= composer.h / 2 - 1, `pilule (rayon ${radius} pour ${composer.h} px)`)
    await page.fill('#root .composer__input', 'Peux-tu écrire une présentation de mon association de théâtre, Les Planches, qui répète le mardi soir à Laval et cherche de nouveaux membres, débutants bienvenus, pour notre site et nos réseaux ?')
    await page.waitForSelector('#root .composer--expanded')
    input = await box('#root .composer__input')
    plus = await box('#root .composer__plus')
    picker = await box('#root .effort-picker__trigger')
    send = await box('#root .composer__send')
    assert.ok(input.y + input.h <= plus.y + 1, 'texte long : le texte est au-dessus de la rangée de boutons')
    assert.ok(plus.x < picker.x && picker.x < send.x, '« + » à gauche, puis modèle/effort, puis envoi')
    assert.ok(send.x + send.w > input.x + input.w - 30, 'envoi tout à droite')
    assert.ok(input.h > 40, `le champ grandit avec le texte (${input.h} px)`)
    await page.fill('#root .composer__input', '')
    await page.waitForSelector('#root .composer--expanded', { state: 'detached' })
    const sendStyle = await page.$eval('#root .composer__send', (el) => ({ radius: getComputedStyle(el).borderRadius, clip: getComputedStyle(el).clipPath, bg: getComputedStyle(el).backgroundColor }))
    assert.equal(sendStyle.clip, 'none', 'plus de coins coupés : un bouton rond')
    assert.ok(['50%', '9999px'].includes(sendStyle.radius), `envoi rond comme ChatGPT (rayon ${sendStyle.radius})`)
    assert.notEqual(sendStyle.bg, 'rgba(0, 0, 0, 0)', 'envoi rempli')
    assert.equal((await page.textContent('#root .effort-picker__trigger')).trim(), 'Auto', 'rien sur la réflexion tant qu’aucun modèle n’est choisi')
  })
})

test('« + » ouvre le menu Ajouter, avec l’image et le rappel Ctrl+V ; un clic ailleurs le ferme', options, async () => {
  await withPage(async (page) => {
    await page.click('#root .composer__plus')
    await page.waitForSelector('#root .composer__menu')
    // Étape 428 : plus de titre « Ajouter » affiché (comme ChatGPT) ; il reste le nom du menu pour les lecteurs d'écran.
    assert.equal(await page.getAttribute('#root .composer__menu', 'aria-label'), 'Ajouter')
    assert.match(await page.textContent('#root .composer__menu'), /Joindre une image/)
    assert.equal(await page.locator('#root .composer__menu-hint').count(), 0, 'étape 534 : plus de petits textes sous les entrées')
    const menu = await page.$eval('#root .composer__menu', (el) => el.getBoundingClientRect().bottom)
    const plus = await page.$eval('#root .composer__plus', (el) => el.getBoundingClientRect().top)
    assert.ok(menu <= plus, 'le menu s’ouvre AU-DESSUS du champ (le champ est en bas de l’écran)')
    await page.mouse.click(600, 100)
    await page.waitForSelector('#root .composer__menu', { state: 'detached' })
  })
})

async function openPicker(page, root = '#root') {
  await page.click(`${root} .effort-picker__trigger`)
  await page.waitForSelector(`${root} .effort-picker__panel`)
}

async function chooseRole(page, label, root = '#root') {
  // La liste s'ouvre tout de suite quand il n'y a pas de réflexion à régler ; sinon, par le nom du modèle.
  if (!(await page.locator(`${root} .model-menu`).count())) await page.click(`${root} .effort-picker__model-link`)
  await page.click(`${root} .model-menu__row:has-text("${label}")`)
  await page.waitForSelector(`${root} .effort-picker__head`)
}

const hasReasoningIcon = (page, root = '#root') => page.locator(`${root} .effort-picker__head-icon svg`).count()
const steps = (page, root = '#root') => page.$$eval(`${root} .effort-picker__step`, (els) => els.map((el) => el.getAttribute('aria-label')))

test('en Chat Auto : la liste des modèles s’ouvre tout de suite, sans icône de raisonnement ni barre', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    assert.equal(await page.textContent('#root .model-menu__row[aria-pressed="true"] .model-menu__name'), 'Auto')
    assert.match(await page.textContent('#root .model-menu__row[aria-pressed="true"]'), /Jaris choisit/)
    assert.equal(await hasReasoningIcon(page), 0)
    assert.equal(await page.locator('#root .effort-picker__slider').count(), 0)
    assert.equal(await page.locator('#root .effort-picker__note').count(), 0, 'plus de phrase « En Auto… » (étape 198)')
    assert.equal(await page.locator('#root .effort-picker__panel svg path[d^="M13 3L5"]').count(), 0, 'plus d’éclair')
  })
})

test('modèle à niveaux (qwen3.8) : la barre avec SES niveaux, sans cerveau, jamais « high » ni « max »', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'Puissant')
    await page.waitForSelector('#root .effort-picker__slider')
    assert.equal(await page.textContent('#root .effort-picker__current'), 'Qwen3.8 27B', 'sans niveau choisi, le titre est le modèle')
    assert.equal(await page.textContent('#root .effort-picker__model-link'), 'Choisir un modèle', 'le titre n’est pas répété dessous')
    assert.equal(await hasReasoningIcon(page), 0, 'modèle à niveaux : la barre suffit, pas de cerveau (étape 195)')
    assert.deepEqual(await steps(page), ['off', 'low', 'medium', 'xhigh'])

    await page.click('#root .effort-picker__step[aria-label="medium"]')
    await page.waitForSelector('#root .effort-picker__step--active[aria-label="medium"]')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['think', 'chat', 'medium'])
    assert.match(await page.textContent('#root .effort-picker__current'), /^Moyen$/)
    assert.equal(await page.textContent('#root .effort-picker__model-link'), 'Qwen3.8 27B· Puissant')
    assert.match(await page.textContent('#root .effort-picker__trigger'), /Qwen3\.8 27B\s*Moyen/)

    await page.click('#root .effort-picker__step[aria-label="off"]')
    await page.waitForSelector('#root .effort-picker__step--active[aria-label="off"]')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['think', 'chat', false], '« off » envoie false, pas un texte')

    await page.click('#root .effort-picker__reset')
    await page.waitForFunction(() => document.querySelector('#root .effort-picker__current').textContent === 'Qwen3.8 27B')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['think', 'chat', null])
  })
})

test('modèle avec ou sans (gemma4) : on clique DIRECTEMENT sur le cerveau, pas de case ni de barre', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'Médium')
    await page.waitForSelector('#root .effort-picker__brain')
    assert.equal(await page.locator('#root .effort-picker__slider, #root [role="switch"], #root input[type="checkbox"]').count(), 0)
    assert.equal(await page.getAttribute('#root .effort-picker__brain', 'aria-pressed'), 'false')
    assert.equal(await page.locator('#root .effort-picker__note').count(), 0, 'pas de phrase « Clique sur le cerveau » (étape 197)')
    await page.click('#root .effort-picker__brain')
    await page.waitForSelector('#root .effort-picker__brain[aria-pressed="true"]')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['think', 'chat', true])
    await page.waitForTimeout(200)
    const on = await page.$eval('#root .effort-picker__brain', (el) => getComputedStyle(el).borderColor)
    await page.click('#root .effort-picker__brain')
    await page.waitForSelector('#root .effort-picker__brain[aria-pressed="false"]')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['think', 'chat', false])
    await page.waitForTimeout(200)
    const off = await page.$eval('#root .effort-picker__brain', (el) => getComputedStyle(el).borderColor)
    assert.notEqual(on, off, 'le cerveau allumé se distingue du cerveau éteint')
  })
})

test('modèle qui ne réfléchit pas : ni icône, ni barre — et changer de modèle efface la réflexion précédente', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'Puissant')
    await page.click('#root .effort-picker__step[aria-label="xhigh"]')
    await page.waitForFunction(() => /Extra/.test(document.querySelector('#root .effort-picker__trigger').textContent))

    await chooseRole(page, 'Rapide')
    await page.waitForFunction(() => /G9v3-3B/.test(document.querySelector('#root .effort-picker__current').textContent))
    assert.equal(await page.locator('#root .effort-picker__note').count(), 0, 'pas de petite phrase en plus (étape 196)')
    assert.equal(await hasReasoningIcon(page), 0)
    assert.equal(await page.locator('#root .effort-picker__slider, #root .effort-picker__toggle').count(), 0, 'impossible de mettre « max » sur ce modèle')
    assert.doesNotMatch(await page.textContent('#root .effort-picker__trigger'), /Extra/)
  })
})

test('le nom du modèle est raccourci (pas hf.co/…/…-GGUF:Q4_K_M), le nom complet reste en infobulle', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'Rapide')
    for (const place of ['.effort-picker__current', '.effort-picker__trigger']) {
      const name = await page.textContent(`#root ${place}`)
      assert.match(name, /G9v3-3B/)
      assert.doesNotMatch(name, /hf\.co|GGUF|bartowski/)
    }
    await page.waitForFunction(() => document.querySelector('#root .effort-picker__model-link').title === 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest')
    await page.click('#root .effort-picker__model-link')
    assert.doesNotMatch(await page.textContent('#root .model-menu__list'), /hf\.co|GGUF/)
  })
})

test('Code : toujours le modèle Code — affiché, jamais cliquable, aucune liste (étape 201)', options, async () => {
  await withPage(async (page) => {
    await openPicker(page, '#code-picker')
    // Étape 617 : son logo et son nom, comme ailleurs.
    assert.equal(await page.textContent('#code-picker .effort-picker__current'), 'qwen2.5-coder:7b')
    assert.equal(await page.textContent('#code-picker .effort-picker__trigger'), 'qwen2.5-coder:7b')
    assert.equal(await page.locator('#code-picker .effort-picker__trigger img.model-logo').count(), 1)
    assert.equal(await page.locator('#code-picker button.effort-picker__model-link').count(), 0, 'rien à cliquer pour changer de modèle')
    await page.click('#code-picker .effort-picker__current')
    assert.equal(await page.locator('#code-picker .model-menu').count(), 0, 'aucune liste de modèles')
  })
})

const rowsOf = (page) => page.$$eval('#root .model-menu__row', (els) => els.map((el) => [el.querySelector('.model-menu__name').textContent, el.querySelector('.model-menu__role').textContent]))

test('Chat : Auto, les modèles des trois niveaux (une ligne par modèle), puis les autres modèles installés (étape 617)', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    assert.deepEqual(await rowsOf(page), [
      ['Auto', 'Jaris choisit'],
      ['ai9stars_G9v3-3B', 'Rapide'],
      ['gemma4:12b', 'Médium'],
      ['Qwen3.8 27B', 'Puissant'],
      ['Muse Glimmer 1.5', ''],
      ['mystere:7b', '']
    ])
    // Chaque ligne a son logo : une image, ou le cube quand le créateur est inconnu.
    assert.equal(await page.locator('#root .model-menu__row .model-logo').count(), 6)
    assert.equal(await page.locator('#root .model-menu__row:has-text("mystere") .model-logo--unknown').count(), 1)
    const broken = await page.$$eval('#root img.model-logo', (imgs) => imgs.filter((img) => !img.naturalWidth || !img.getBoundingClientRect().width).length)
    assert.equal(broken, 0, 'toutes les images des logos se chargent')
  })
})

test('un modèle précis : enregistré par son nom, sa réflexion proposée ensuite, et le re-choisir n’efface rien (étape 617)', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'Muse Glimmer 1.5')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['chat', 'muse-glimmer-1.5:30b-q4_K'])
    await page.waitForSelector('#root .effort-picker__slider')
    await page.click('#root .effort-picker__step[aria-label="high"]')
    await page.waitForFunction(() => /^Muse Glimmer 1\.5Élevé$/.test(document.querySelector('#root .effort-picker__trigger').textContent))
    const calls = await page.evaluate(() => window.__calls.length)
    await chooseRole(page, 'Muse Glimmer 1.5')
    await page.waitForSelector('#root .effort-picker__slider')
    assert.equal(await page.evaluate(() => window.__calls.length), calls, 'déjà choisi : rien n’est renvoyé, la réflexion reste')
    await page.click('#root .effort-picker__model-link')
    await page.click('#root .model-menu__row:has-text("Auto")')
    await page.waitForSelector('#root .effort-picker__panel', { state: 'detached' })
    assert.equal(await page.textContent('#root .effort-picker__trigger'), 'Auto')
  })
})

test('le cerveau : proposé pour un modèle « avec ou sans », dès l’ouverture suivante du panneau (étape 617)', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'gemma4:12b')
    await page.waitForSelector('#root .effort-picker__brain')
    await page.keyboard.press('Escape')
    await openPicker(page)
    assert.equal(await page.locator('#root .effort-picker__brain').count(), 1, 'le cerveau, pas la liste des modèles')
    await page.click('#root .effort-picker__brain')
    await page.waitForSelector('#root .effort-picker__brain[aria-pressed="true"]')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['think', 'chat', true])
  })
})

test('les logos filtrent par créateur sans bouger sous la souris, la recherche trouve par nom et par créateur (étape 617)', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    const makers = await page.$$eval('#root .model-menu__maker', (els) => els.map((el) => el.getAttribute('aria-label')))
    assert.deepEqual(makers, ['Tous les modèles', 'Google', 'Alibaba', 'Meta'])
    const where = () => page.$eval('#root .model-menu__maker[aria-label="Alibaba"]', (el) => el.getBoundingClientRect().top)
    const before = await where()
    await page.click('#root .model-menu__maker[aria-label="Alibaba"]')
    await page.waitForFunction(() => document.querySelectorAll('#root .model-menu__row').length === 1)
    assert.deepEqual(await rowsOf(page), [['Qwen3.8 27B', 'Puissant']])
    assert.equal(await where(), before)
    await page.click('#root .model-menu__maker[aria-label="Tous les modèles"]')
    await page.fill('#root .model-menu__input', 'meta')
    await page.waitForFunction(() => document.querySelectorAll('#root .model-menu__row').length === 1)
    assert.deepEqual(await rowsOf(page), [['Muse Glimmer 1.5', '']])
    await page.fill('#root .model-menu__input', 'zzz')
    await page.waitForSelector('#root .model-menu__none')
    assert.match(await page.textContent('#root .model-menu__none'), /zzz/)
    // Un champ sans cadre dans son menu : la règle générale des `input` (!important) ne doit pas s'y appliquer.
    const box = await page.$eval('#root .model-menu__input', (el) => ({ focus: document.activeElement === el, border: getComputedStyle(el).borderTopWidth, bg: getComputedStyle(el).backgroundColor, outline: getComputedStyle(el).outlineStyle }))
    assert.deepEqual(box, { focus: true, border: '0px', bg: 'rgba(0, 0, 0, 0)', outline: 'none' })
  })
})

test('le menu n’est jamais coupé par un écran qui défile sous la barre de titre, comme le Vocal (étape 617)', options, async () => {
  await withPage(async (page) => {
    await page.setViewportSize({ width: 760, height: 600 })
    await page.evaluate(() => {
      const box = document.getElementById('root')
      box.style.cssText = 'position:absolute;inset:90px 0 100px 0;height:auto;overflow-y:auto'
    })
    await openPicker(page)
    await page.waitForTimeout(150)
    const seen = await page.evaluate(() => {
      const field = document.querySelector('#root .model-menu__input').getBoundingClientRect()
      return { menu: document.querySelector('#root .model-menu').getBoundingClientRect().top, clip: document.getElementById('root').getBoundingClientRect().top, field: document.elementFromPoint(field.x + 20, field.y + field.height / 2)?.className }
    })
    assert.ok(seen.menu >= seen.clip, JSON.stringify(seen))
    assert.equal(seen.field, 'model-menu__input', 'la recherche est visible et cliquable')
  })
})

test('un choix refusé dit pourquoi, et le menu tient dans une fenêtre basse en défilant (étape 617)', options, async () => {
  await withPage(async (page) => {
    await page.evaluate(() => { window.__refuse = 'Muse Glimmer 1.5 n’est pas installé' })
    await openPicker(page)
    await page.click('#root .model-menu__row:has-text("Muse")')
    await page.waitForSelector('#root .effort-picker__error')
    assert.match(await page.textContent('#root .effort-picker__error'), /pas installé/)
    await page.keyboard.press('Escape')
    // Le retour en Auto refusé (disque plein…) : la liste reste ouverte et le dit aussi.
    await openPicker(page)
    await page.waitForSelector('#root .model-menu')
    await page.click('#root .model-menu__row:has-text("Auto")')
    await page.waitForSelector('#root .model-menu .effort-picker__error')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1100, height: 330 })
    await openPicker(page)
    await page.waitForSelector('#root .model-menu')
    await page.waitForTimeout(100)
    const sizes = await page.evaluate(() => {
      const list = document.querySelector('#root .model-menu__list')
      const menu = document.querySelector('#root .model-menu').getBoundingClientRect()
      list.scrollTop = 1e6
      const last = [...document.querySelectorAll('#root .model-menu__row')].at(-1).getBoundingClientRect()
      return { top: menu.top, bottom: menu.bottom, last: last.bottom, scrolls: list.scrollHeight > list.clientHeight }
    })
    assert.ok(sizes.top >= 0 && sizes.scrolls && sizes.last <= sizes.bottom, JSON.stringify(sizes))
  })
})

test('le texte du bouton ne se surligne pas au double-clic, et le panneau ne sort jamais par le haut (étape 201)', options, async () => {
  await withPage(async (page) => {
    assert.equal(await page.$eval('#root .effort-picker__trigger', (el) => getComputedStyle(el).userSelect), 'none')
    await page.setViewportSize({ width: 1100, height: 240 })
    await openPicker(page)
    await page.waitForSelector('#root .model-menu')
    await page.waitForTimeout(100)
    const top = await page.$eval('#root .effort-picker__panel', (el) => el.getBoundingClientRect().top)
    assert.ok(top >= 0, `le haut du panneau reste dans la fenêtre (${top})`)
  })
})

test('la barre est habillée par le CSS de Jaris et se REMPLIT jusqu’au cran choisi', options, async () => {
  await withPage(async (page) => {
    await openPicker(page)
    await chooseRole(page, 'Puissant')
    const fillOf = () => page.$eval('#root .effort-picker__slider', (el) => {
      const before = getComputedStyle(el, '::before')
      const knob = el.querySelector('.effort-picker__step--active')
      const box = el.getBoundingClientRect()
      return {
        content: before.content,
        right: box.left + parseFloat(before.width),
        knobRight: knob ? knob.getBoundingClientRect().right : null,
        radius: getComputedStyle(el).borderRadius
      }
    })
    assert.equal((await fillOf()).content, 'none', 'Auto : rien de rempli')
    for (const level of ['low', 'medium', 'xhigh']) {
      await page.click(`#root .effort-picker__step[aria-label="${level}"]`)
      await page.waitForSelector(`#root .effort-picker__step--active[aria-label="${level}"]`)
      await page.waitForTimeout(250)
      const fill = await fillOf()
      assert.ok(parseFloat(fill.radius) >= 15, `barre en pilule (rayon ${fill.radius})`)
      assert.ok(Math.abs(fill.right - (fill.knobRight + 2)) <= 1.5, `${level} : le remplissage s’arrête au disque choisi (${fill.right} vs ${fill.knobRight})`)
    }
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#root .effort-picker__step--active')).backgroundColor === 'rgb(255, 255, 255)')
    const fillImage = await page.$eval('#root .effort-picker__slider', (el) => getComputedStyle(el, '::before').backgroundImage)
    // Style ChatGPT (étape 266) : l'accent de Jaris est la couleur du texte (presque noir en clair, presque
    // blanc en sombre) — plus jamais le bleu ni le violet repris de Windows.
    assert.match(fillImage, /rgb\((13, 13, 13|236, 236, 236)\)/, 'le remplissage reprend l’accent neutre de Jaris')
    assert.doesNotMatch(fillImage, /rgb\(0, 120, 212\)/, 'plus de bleu Windows')
  })
})

test('le panneau est centré sur son bouton, sans jamais dépasser de la fenêtre (étape 200)', options, async () => {
  await withPage(async (page) => {
    const centers = async (root) => page.evaluate((r) => {
      const t = document.querySelector(`${r} .effort-picker__trigger`).getBoundingClientRect()
      const p = document.querySelector(`${r} .effort-picker__panel`).getBoundingClientRect()
      return { trigger: t.left + t.width / 2, panel: p.left + p.width / 2, left: p.left, right: p.right, width: innerWidth }
    }, root)
    // Chat : le bouton a de la place des deux côtés → centré dessus.
    await page.setViewportSize({ width: 1400, height: 800 })
    await openPicker(page)
    await page.waitForTimeout(100)
    const chat = await centers('#root')
    assert.ok(chat.right <= chat.width - 8 + 0.5 && chat.left >= 7.5, 'dans la fenêtre')
    await page.keyboard.press('Escape')
    // Code : bouton collé au bord gauche → le panneau est ramené dans la fenêtre au lieu d'être coupé.
    await openPicker(page, '#code-picker')
    await page.waitForTimeout(100)
    const code = await centers('#code-picker')
    assert.ok(code.left >= 7.5, `jamais coupé à gauche (${code.left})`)
  })
})

test('avec de la place, le centre du panneau est pile sur le centre du bouton', options, async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      const el = document.getElementById('code-picker')
      el.style.left = '500px'
    })
    await openPicker(page, '#code-picker')
    await page.waitForTimeout(100)
    const c = await page.evaluate(() => {
      const t = document.querySelector('#code-picker .effort-picker__trigger').getBoundingClientRect()
      const p = document.querySelector('#code-picker .effort-picker__panel').getBoundingClientRect()
      return { trigger: t.left + t.width / 2, panel: p.left + p.width / 2 }
    })
    assert.ok(Math.abs(c.trigger - c.panel) <= 1, `centré (${c.trigger} vs ${c.panel})`)
  })
})

test('au lancement, Ollama pas encore prêt : le bouton se dégrise tout seul dès qu’il répond (étape 202)', options, async () => {
  await withPage(async (page) => {
    await page.waitForFunction(() => document.querySelector('#root .effort-picker__trigger').disabled)
    await page.evaluate(() => { window.__ollamaDown = false })
    await page.waitForFunction(() => !document.querySelector('#root .effort-picker__trigger').disabled, null, { timeout: 5000 })
  }, 'window.__ollamaDown = true')
})
