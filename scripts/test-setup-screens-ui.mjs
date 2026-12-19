import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Écrans du premier lancement, vus en vrai (Jaris sous Xvfb, thème clair, 1000x760 puis 1920x1080) :
 * - « Configuration de Jaris » : la colonne de l'accueil (440 px) écrasait la carte des modèles — les noms tombaient à
 *   10 px (« q… »), les scores débordaient de la carte et la barre de défilement tombait au milieu de la fenêtre ;
 * - « Installation de Jaris » : la liste des échecs en rose pâle, 1,9:1 sur fond clair, quasi illisible ;
 * - téléchargement des modèles : « … 35% » et un rond qui tourne, sans barre ni taille ;
 * - « Configuration terminée » : la ligne Vidéo manquait au résumé.
 * Les vrais composants (CapacityScan, RuntimeSetup) dans la vraie coque du premier lancement (.app-shell--setup), avec
 * le vrai CSS compilé (out/renderer : `npm run build` avant), en thème clair ET sombre. Playwright n'étant pas une
 * dépendance du projet (absent du runner Windows de la CI), les tests se marquent « ignorés » avec la raison.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-setup-screens-entry.tsx')

// Des noms longs, réels (étapes 312 à 316) : c'est sur eux que la carte cédait la première.
const MODELS = {
  flash: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
  medium: 'nemotron-3.5-lightning:30b',
  large: 'qwen3.6:35b-a3b',
  vision: 'hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M',
  code: 'qwen2.5-coder:14b'
}
const SHOWN = ['K2-Horizon-3.7B (Q4_K_M)', 'nemotron-3.5-lightning:30b', 'qwen3.6:35b-a3b', 'GLM-4.6V-Flash (Q4_K_M)', 'qwen2.5-coder:14b', 'FLUX 3 Image Klein Q6', 'FastWan 2.2 TI2V 5B', 'MAI-UI 8B']

const ENTRY = `
import { createRoot } from 'react-dom/client'
import CapacityScan from './src/components/CapacityScan'
import RuntimeSetup from './src/components/RuntimeSetup'
import SetupSupport from './src/components/SetupSupport'

const models = ${JSON.stringify(MODELS)}
// Étape 555 : des entrées au format réel (ModelOverviewEntry) — la note d'Artificial Analysis (intelligence, la même pour
// tous les rôles) et une vitesse publiée ; plus de toolCalling, de demandes ni d'artificialAnalysisIndex d'avant l'étape 498.
const e = (model, intelligence, speed) => ({ model, vramGb: 8, usedIn: [], intelligence, localSpeed: speed, localSpeedKind: 'published' })
const picks = {
  gpuName: 'NVIDIA GeForce RTX 3070', vramGb: 8, ramGb: 31.9,
  flash: e(models.flash, 8, 221),
  medium: e(models.medium, 6, 264),
  large: e(models.large, 18.2, 115),
  vision: e(models.vision, 12, 46),
  code: e(models.code, 14, 46),
  upgrades: {}, installCheck: { notInstalled: [], otherInstalled: [] },
  image: { model: 'FLUX 3 Image Klein Q6', reason: null },
  video: { model: 'FastWan 2.2 TI2V 5B', qualityLabel: 'Moyen', quality: 'q6', reason: null },
  pilot: { model: 'MAI-UI 8B', reason: null }
}
window.jaris = {
  // Étape 534 : « Mémoire des modèles » relit le profil au montage de l'écran d'installation.
  getProfile: async () => ({ name: 'Léo', memoryMode: 'balanced' }),
  patchProfile: async (change) => ({ name: 'Léo', ...change }),
  getMyModelPicks: async () => {
    if (window.__picksFailures > 0) {
      window.__picksFailures--
      throw new Error("Error invoking remote method 'jaris:get-my-model-picks': Error: Le fichier des scores est verrouillé par un autre programme.")
    }
    return picks
  },
  onModelBenchmarkLine: (cb) => { window.__line = cb; return () => { window.__line = null } },
  onModelPullProgress: (cb) => { window.__pull = cb; return () => { window.__pull = null } },
  runQuickSetup: () => new Promise((resolve) => { window.__finishSetup = resolve }),
  onRuntimeSetupProgress: (cb) => { window.__emit = cb; return () => {} },
  runRuntimeSetup: () => new Promise((resolve) => { window.__finishRuntime = (ready) => resolve({ ready }) })
}
createRoot(document.getElementById('setup')).render(window.__screen === 'runtime' ? <RuntimeSetup onDone={() => {}} /> : <CapacityScan onDone={() => {}} />)
// Étape 527 : le lien « Support » de la coque du premier lancement (App.tsx, setupShell).
createRoot(document.getElementById('support')).render(<SetupSupport />)
`

let bundle = null
let css = null

function build() {
  if (bundle) return
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-setup-screens-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath, logLevel: 'error' })
  } finally {
    rmSync(entryPath, { force: true })
  }
  bundle = readFileSync(bundlePath, 'utf8')
  css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
}

// La coque réelle du premier lancement (App.tsx, setupShell) : barre de titre + zone de l'écran.
const pageHtml = (screen) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"><div class="app-shell app-shell--titlebar app-shell--setup"><div class="titlebar" style="height:40px"></div><div class="app-shell__setup" id="setup"></div><div id="support" style="display:contents"></div></div></div><script>window.__screen=${JSON.stringify(screen)};window.__picksFailures=${screen === 'capacity-unreadable' ? 1 : 0}</script><script>${bundle}</script></body></html>`

async function withScreen(screen, { width = 1000, height = 760, colorScheme = 'light' } = {}, run) {
  build()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height })
    await page.setContent(pageHtml(screen))
    await page.waitForSelector(screen === 'runtime' ? '.runtime-setup__status' : screen === 'capacity-unreadable' ? '.capacity-scan__warning' : '.capacity-scan__tier-table')
    await run(page)
  } finally {
    await browser.close()
  }
}

/** Contraste WCAG de chaque texte visible de l'écran, contre son fond réel (fonds translucides composés). */
const lowContrastTexts = (page) =>
  page.evaluate(() => {
    const parse = (c) => {
      const [r, g, b, a = 1] = c.match(/[\d.]+/g).map(Number)
      return { r, g, b, a }
    }
    const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 })
    const lum = ({ r, g, b }) => {
      const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const out = []
    for (const el of document.querySelectorAll('#setup *')) {
      const text = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(' ')
      const box = el.getBoundingClientRect()
      if (!text || !box.width || !box.height) continue
      const layers = []
      for (let n = el; n; n = n.parentElement) layers.unshift(parse(getComputedStyle(n).backgroundColor))
      let bg = { r: 255, g: 255, b: 255, a: 1 }
      for (const layer of layers) if (layer.a > 0) bg = over(layer, bg)
      const color = parse(getComputedStyle(el).color)
      const fg = color.a < 1 ? over(color, bg) : color
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
      const ratio = (hi + 0.05) / (lo + 0.05)
      if (ratio < 4.5) out.push(`${ratio.toFixed(2)}:1 « ${text.slice(0, 40)} » (${el.className || el.tagName})`)
    }
    return out
  })

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

for (const [width, height] of [[1000, 760], [760, 760], [1920, 1080]]) {
  test(`configuration à ${width}x${height} : noms des modèles en entier, tableau dans sa carte, aucun défilement de côté`, options, async () => {
    await withScreen('capacity', { width, height }, async (page) => {
      const layout = await page.evaluate(() => {
        const card = document.querySelector('.capacity-scan__tier').getBoundingClientRect()
        const names = [...document.querySelectorAll('td.capacity-scan__tier-model')].map((td) => {
          const range = document.createRange()
          range.selectNodeContents(td)
          const rects = [...range.getClientRects()]
          return {
            text: td.textContent.replace(/Ollama$/, ''), // étape 590 : le badge « Ollama » suit le nom
            clipped: td.scrollWidth > td.clientWidth + 1 || getComputedStyle(td).textOverflow === 'ellipsis',
            inside: rects.every((r) => r.left >= card.left - 0.5 && r.right <= card.right + 0.5),
            // Étape 590 : le badge « Ollama » suit le nom — on compte les LIGNES (hauteurs de milieu distinctes), pas les
            // rectangles : nom et badge sur la même ligne = 1.
            lines: rects.map((r) => (r.top + r.bottom) / 2).sort((x, y) => x - y).filter((mid, i, all) => i === 0 || mid - all[i - 1] > 6).length,
            width: Math.round(td.getBoundingClientRect().width)
          }
        })
        const outside = [...document.querySelectorAll('.capacity-scan__tier *')]
          .filter((el) => el.getBoundingClientRect().right > card.right + 0.5)
          .map((el) => `${el.className || el.tagName} « ${el.textContent.trim().slice(0, 30)} »`)
        const sideways = [document.documentElement, ...document.querySelectorAll('#root *')]
          .filter((el) => el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowX))
          .map((el) => el.className)
        const scrollers = [...document.querySelectorAll('#root *')]
          .filter((el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)
          .map((el) => ({ cls: el.className, left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right }))
        // Étape 555 (remplace les deux badges « Questions », « Demandes », côte à côte) : la vitesse et la note d'Artificial
        // Analysis d'un rôle tiennent côte à côte, chacune sur une seule ligne — dans le tableau large comme sur deux
        // lignes par rôle.
        const lineCount = (el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
        }
        const pairs = [...document.querySelectorAll('.capacity-scan__tier-table tr')]
          .map((tr) => [tr.querySelector('.capacity-scan__tier-speed'), tr.querySelector('.capacity-scan__tier-intelligence')])
          .filter(([speed, note]) => speed && note && speed.getClientRects().length && note.getClientRects().length)
          .map(([speed, note]) => {
            const [a, b] = [speed, note].map((el) => el.getBoundingClientRect())
            // Côte à côte : la note à droite de la vitesse, sur la même ligne (centres verticaux à 2 px près — les cases
            // sont alignées sur la ligne de base, leurs bords peuvent différer d'un pixel).
            return { text: `${speed.textContent} | ${note.textContent}`, sameLine: Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) <= 2 && b.left >= a.right - 0.5, lines: [lineCount(speed), lineCount(note)] }
          })
        // La ligne de la source (étape 555) reste dans la largeur de la carte.
        const source = document.querySelector('.scores-source').getBoundingClientRect()
        return { names, outside, sideways, scrollers, pairs, sourceInside: source.left >= card.left - 0.5 && source.right <= card.right + 0.5, docOverflow: document.documentElement.scrollWidth > window.innerWidth, title: document.querySelector('h1').getBoundingClientRect().top }
      })
      assert.equal(layout.pairs.length, 5, `vitesse et note des cinq rôles visibles : ${JSON.stringify(layout.pairs)}`)
      for (const pair of layout.pairs) {
        assert.ok(pair.sameLine, `« ${pair.text} » : vitesse et note pas côte à côte`)
        assert.deepEqual(pair.lines, [1, 1], `« ${pair.text} » coupé sur plusieurs lignes`)
      }
      assert.ok(layout.sourceInside, 'la ligne de la source dépasse de la carte')
      assert.deepEqual(layout.names.map((n) => n.text), SHOWN)
      for (const name of layout.names) {
        assert.equal(name.clipped, false, `« ${name.text} » coupé (${name.width} px)`)
        assert.ok(name.inside, `« ${name.text} » dépasse de la carte`)
        assert.equal(name.lines, 1, `« ${name.text} » coupé sur ${name.lines} lignes`)
      }
      assert.deepEqual(layout.outside, [], 'rien ne dépasse à droite de la carte (badges compris)')
      assert.deepEqual(layout.sideways, [], 'aucun défilement de côté')
      assert.equal(layout.docOverflow, false)
      // S'il faut défiler, c'est tout l'écran : barre de défilement contre le bord droit de la fenêtre, jamais au milieu.
      for (const scroller of layout.scrollers) {
        assert.equal(Math.round(scroller.right), width, `${scroller.cls} défile avec une barre à ${Math.round(scroller.right)} px`)
      }
      assert.ok(layout.title >= 0, 'le haut de l’écran reste visible')
    })
  })
}

test('configuration : le bouton « Continuer » est visible sans faire défiler, même dans une fenêtre basse', options, async () => {
  // Étape 354 (design) : la légende de la carte poussait « Continuer », la seule action qui fait avancer, sous le bas
  // de la fenêtre. Il reste au bas de l'écran ; « Voir le calcul des notes » redevient une action secondaire.
  // Étape 555 : « Voir le calcul des notes » n'existe plus (plus de duels ni d'UGI) ; à sa place, la ligne de la source
  // (Artificial Analysis) — du petit texte discret, jamais un bouton plein qui ferait concurrence à « Continuer ».
  await withScreen('capacity', { width: 760, height: 600 }, async (page) => {
    const box = await page.locator('.capacity-scan__footer > button').boundingBox()
    assert.ok(box && box.y >= 0 && box.y + box.height <= 600, `bouton à ${JSON.stringify(box)}`)
    assert.equal(await page.locator('.capacity-scan__calc-toggle').count(), 0, '« Voir le calcul des notes » est revenu')
    const source = await page.$eval('.scores-source', (el) => ({
      height: el.getBoundingClientRect().height,
      background: getComputedStyle(el).backgroundColor,
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      align: getComputedStyle(el).textAlign
    }))
    assert.ok(source.height < 40, `la ligne de la source fait ${source.height}px de haut`)
    assert.equal(source.background, 'rgba(0, 0, 0, 0)', 'la ligne de la source ne doit pas être un bloc plein')
    assert.ok(source.fontSize >= 12 && source.fontSize <= 13, `police de la source : ${source.fontSize}px`)
    assert.equal(source.align, 'left', 'alignée sur la carte, pas centrée comme les paragraphes de l’accueil')
  })
})

for (const colorScheme of ['light', 'dark']) {
  test(`installation (${colorScheme === 'light' ? 'thème clair' : 'thème sombre'}) : la liste des échecs se lit, au moins 4,5:1`, options, async () => {
    await withScreen('runtime', { colorScheme }, async (page) => {
      await page.evaluate(() => {
        window.__emit({ message: "L'installation de Python a échoué : GitHub limite le nombre de téléchargements", failed: true })
        window.__finishRuntime(false)
      })
      await page.waitForSelector('.runtime-setup__actions')
      const low = await lowContrastTexts(page)
      assert.deepEqual(low, [])
      assert.ok(await page.isVisible('.runtime-setup__failures li'))
    })
  })

  test(`configuration (${colorScheme === 'light' ? 'thème clair' : 'thème sombre'}) : aucun texte sous 4,5:1, des modèles au résumé`, options, async () => {
    await withScreen('capacity', { colorScheme }, async (page) => {
      assert.deepEqual(await lowContrastTexts(page), [], 'carte des modèles (badges compris)')
      await page.click('.capacity-scan__footer > button')
      await page.evaluate(() => window.__pull({ model: 'qwen3.5:4b', completed: 1.2 * 1024 ** 3, total: 3.4 * 1024 ** 3, percent: 35, nextFile: false }))
      await page.waitForSelector('[role="progressbar"][aria-valuenow]')
      assert.deepEqual(await lowContrastTexts(page), [], 'téléchargement')
      await page.evaluate(() =>
        window.__finishSetup({
          gpuName: 'NVIDIA GeForce RTX 3070', vramGb: 8,
          models: { flash: 'ministral-3:3b', medium: 'granite4.2:8b', large: 'qwen3.8:27b' }, visionModel: 'qwen3.8:27b', codeModel: 'qwen3.8:27b',
          skippedModels: [{ model: 'qwen3.6:35b-a3b', reason: 'trop gros pour ce PC' }],
          image: { model: 'FLUX 3 Image Klein Q6', reason: null, installed: false, error: 'connexion coupée' },
          video: { model: 'FastWan 2.2 TI2V 5B', qualityLabel: 'Moyen', quality: 'q6', reason: null, installed: false },
          pilot: { model: 'MAI-UI 8B', reason: null, installed: true }
        })
      )
      await page.waitForSelector('.capacity-scan__models')
      assert.deepEqual(await lowContrastTexts(page), [], 'résumé (avertissements compris)')
    })
  })
}

test('téléchargement : une vraie barre qui suit le pourcentage, avec la taille, puis un va-et-vient entre deux modèles', options, async () => {
  await withScreen('capacity', {}, async (page) => {
    await page.click('.capacity-scan__footer > button')
    await page.waitForFunction(() => typeof window.__pull === 'function')
    const fillRatio = () =>
      page.evaluate(() => {
        const bar = document.querySelector('[role="progressbar"]')
        return bar.firstElementChild.getBoundingClientRect().width / bar.getBoundingClientRect().width
      })

    await page.evaluate(() => window.__pull({ model: 'qwen3.5:4b', completed: 0.35 * 5.4 * 1024 ** 3, total: 5.4 * 1024 ** 3, percent: 35, nextFile: false }))
    await page.waitForFunction(() => document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '35')
    await page.waitForTimeout(400) // la largeur de la barre est animée (0,3 s)
    assert.ok(Math.abs((await fillRatio()) - 0.35) < 0.02, `barre à ${await fillRatio()}`)
    const bar = await page.$eval('[role="progressbar"]', (el) => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
    assert.ok(bar.width >= 200 && bar.height >= 4, `une vraie barre, pas un trait : ${JSON.stringify(bar)}`)
    assert.match(await page.textContent('.capacity-scan__progress'), /Téléchargement du modèle qwen3\.5:4b… 35%/)
    assert.equal((await page.textContent('.capacity-scan__progress-size')).trim(), '1,9 Go sur 5,4 Go')
    assert.equal(await page.$('.capacity-scan__spinner'), null, 'plus de rond qui tourne')

    await page.evaluate(() => window.__pull({ model: 'qwen3.5:4b', completed: 0.8 * 5.4 * 1024 ** 3, total: 5.4 * 1024 ** 3, percent: 80, nextFile: false }))
    await page.waitForTimeout(400)
    assert.ok(Math.abs((await fillRatio()) - 0.8) < 0.02, `barre à ${await fillRatio()}`)
    assert.equal((await page.textContent('.capacity-scan__progress-size')).trim(), '4,3 Go sur 5,4 Go')

    // Un second gros fichier du même modèle (le lecteur d'images de MAI-UI 8B) : le pourcentage affiché vient du processus
    // principal et ne recule pas ; la ligne le dit, et la taille, elle, est la vraie (le total a grandi).
    await page.evaluate(() =>
      window.__pull({ model: 'hf.co/mradermacher/MAI-UI-8B-GGUF:Q4_K_M', completed: 5.1 * 1024 ** 3, total: 5.8 * 1024 ** 3, percent: 99, nextFile: true })
    )
    await page.waitForFunction(() => document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '99')
    await page.waitForTimeout(400)
    assert.ok(Math.abs((await fillRatio()) - 0.99) < 0.02, `barre à ${await fillRatio()}`)
    assert.equal((await page.textContent('.capacity-scan__progress-step')).trim(), 'Téléchargement du modèle MAI-UI-8B (Q4_K_M) : fichier suivant…')
    assert.equal((await page.textContent('.capacity-scan__progress-size')).trim(), '5,1 Go sur 5,8 Go')

    // Fin de ce téléchargement : plus de pourcentage ni de taille, la barre fait un va-et-vient pendant la suite.
    await page.evaluate(() => {
      window.__pull(null)
      window.__line('Installation du modèle de dessin…')
    })
    await page.waitForFunction(() => !document.querySelector('[role="progressbar"]').hasAttribute('aria-valuenow'))
    assert.equal(await page.$('.capacity-scan__progress-size'), null)
    assert.match(await page.textContent('.capacity-scan__progress'), /Installation du modèle de dessin/)
    assert.ok(await page.$eval('[role="progressbar"] > div', (el) => el.classList.contains('runtime-setup__bar-fill--pulse')))
  })
})

test('« Configuration terminée » : la ligne Vidéo, après Image, avec la même décision que la carte des modèles', options, async () => {
  const finish = (video) => (page) =>
    page.evaluate((v) => {
      window.__finishSetup({
        gpuName: 'GPU', vramGb: 8,
        models: { flash: 'ministral-3:3b', medium: 'granite4.2:8b', large: 'qwen3.8:27b' }, visionModel: 'qwen3.8:27b', codeModel: 'qwen3.8:27b',
        image: { model: 'FLUX 3 Image Klein Q6', reason: null, installed: true },
        video: v,
        pilot: { model: 'MAI-UI 8B', reason: null, installed: true }
      })
    }, video)
  const lines = async (page) => {
    await page.waitForSelector('.capacity-scan__models')
    return page.$$eval('.capacity-scan__models li', (lis) => lis.map((li) => li.textContent))
  }
  for (const [video, expected] of [
    [{ model: 'FastWan 2.2 TI2V 5B', qualityLabel: 'Moyen', quality: 'q6', reason: null, installed: false }, 'Vidéo : FastWan 2.2 TI2V 5B · qualité Moyen, à télécharger depuis le mode Vidéo'],
    [{ model: 'FastWan 2.2 TI2V 5B', qualityLabel: 'Élevé', quality: 'q8', reason: null, installed: true }, 'Vidéo : FastWan 2.2 TI2V 5B · qualité Élevé'],
    [{ model: null, qualityLabel: null, quality: null, reason: 'carte graphique trop petite' }, 'Vidéo : aucun modèle (pas assez de puissance)']
  ]) {
    await withScreen('capacity', {}, async (page) => {
      await page.click('.capacity-scan__footer > button')
      await finish(video)(page)
      const items = await lines(page)
      const at = items.indexOf(expected)
      assert.ok(at > 0, `ligne attendue « ${expected} » dans ${JSON.stringify(items)}`)
      assert.match(items[at - 1], /^Image : /)
      assert.match(items[at + 1], /^Pilotage d'écran : /)
    })
  }
})

// Jusqu'à la version 0.49.1, une lecture ratée des modèles prévus laissait « Continuer » grisé pour toujours, sans un
// mot : l'écran du tout premier lancement devenait une impasse.
test('modèles prévus illisibles : le vrai message, « Réessayer », et « Continuer » reste possible', options, async () => {
  await withScreen('capacity-unreadable', {}, async (page) => {
    const warning = page.locator('.capacity-scan__warning')
    assert.match(await warning.textContent(), /Le fichier des scores est verrouillé par un autre programme\./)
    assert.doesNotMatch(await warning.textContent(), /invoking remote method/)
    assert.equal(await page.isDisabled('.capacity-scan__footer > button'), false, '« Continuer » n’est pas une impasse')
    await warning.getByRole('button', { name: 'Réessayer' }).click()
    await page.waitForSelector('.capacity-scan__tier-table')
    assert.equal(await page.locator('.capacity-scan__warning').count(), 0)
  })
})

// Étape 527 (Léo : « le bouton support est là que dans le menu, pas en installation ni en téléchargement… discret ») :
// le lien Support est dans le coin de chaque écran du premier lancement, lisible, sans jamais couvrir un bouton.
for (const screen of ['runtime', 'capacity']) {
  for (const width of [760, 1280]) {
    test(`étape 527 : lien Support discret sur l’écran ${screen} (${width} px)`, options, async () => {
      await withScreen(screen, { width, height: 720, colorScheme: 'dark' }, async (page) => {
        const link = page.locator('.setup-support')
        assert.equal(await link.count(), 1)
        assert.equal(await link.getAttribute('href'), 'https://discord.gg/dVAQV7eJtr')
        assert.equal((await link.textContent()).trim(), 'Support')
        const box = await link.boundingBox()
        assert.ok(box.x + box.width <= width && box.y + box.height <= 720 && box.height < 32, JSON.stringify(box))
        // Jamais par-dessus un bouton de l'écran.
        const covered = await page.evaluate(() => {
          const l = document.querySelector('.setup-support').getBoundingClientRect()
          return [...document.querySelectorAll('#setup button')].some((b) => {
            const r = b.getBoundingClientRect()
            return r.width && r.left < l.right && r.right > l.left && r.top < l.bottom && r.bottom > l.top
          })
        })
        assert.equal(covered, false, 'le lien couvre un bouton')
        const color = await link.evaluate((el) => getComputedStyle(el).color)
        assert.equal(color, 'rgb(180, 180, 180)', 'texte secondaire en sombre')
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/527-${screen}-${width}.png`, scale: 'device' })
      })
    })
  }
}
