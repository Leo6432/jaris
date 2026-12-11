import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Mode Image (étape 200, Léo : « enlève Montage, on le remplace par Image comme ChatGPT »), sur le VRAI
 * composant et le vrai CSS compilé : accueil avec vignettes, dessin avec avancement et arrêt, image affichée,
 * enregistrement, suppression, et écran d'installation quand le modèle de dessin manque.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-image-panel-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import ImagePanel from './src/components/ImagePanel'

// Un vrai petit PNG (1x1), pour que <img> ait quelque chose à afficher.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPn/HwAFAAJ/wlZ9CwAAAABJRU5ErkJggg=='
window.__calls = []
// Étape 494 : les niveaux du modèle d'image que la machine fait tourner (ici une carte 8 Go : Q4 téléchargé, Q6 pas encore).
window.__status = window.__status || { supported: true, capable: true, reason: null, installed: true, qualities: [
  { id: 'q2', label: 'Q2', installed: false, downloadLabel: '2,4 Go' },
  { id: 'q4', label: 'Q4', installed: true, downloadLabel: '0 o' },
  { id: 'q6', label: 'Q6', installed: false, downloadLabel: '4,9 Go' }
] }
window.__images = window.__images || [
  { fileName: '2026-09-28T17-22-15-un-chat-sur-la-lune.png', label: 'Un chat sur la lune', timestamp: Date.now() - 60000 },
  { fileName: '2026-09-27T10-00-00-une-foret.png', label: 'Une forêt', timestamp: Date.now() - 86400000 }
]

window.jaris = {
  // __statusFails / __listFails : lectures impossibles (le test dit quand ça repasse).
  getImageStudioStatus: async () => {
    if (window.__statusFails) throw new Error("Error invoking remote method 'jaris:get-image-studio-status': Error: Le dossier du moteur d'images est verrouillé.")
    return window.__status
  },
  installImageStudio: (quality) => {
    window.__calls.push(['install', quality])
    return new Promise((resolve) => {
      window.__finishInstall = () => {
        window.__status = { ...window.__status, installed: true, qualities: window.__status.qualities.map((q) => (q.id === quality ? { ...q, installed: true } : q)) }
        resolve()
      }
    })
  },
  onImageStudioLog: (cb) => { window.__log = cb; return () => {} },
  generateStudioImage: (prompt, quality, options) => {
    window.__calls.push(['generate', prompt])
    window.__quality = quality
    window.__options = options
    return new Promise((resolve, reject) => {
      window.__finishGen = () => {
        const image = { fileName: '2026-09-28T18-00-00-un-phare.png', label: 'Un phare', timestamp: Date.now() }
        window.__images = [image, ...window.__images]
        resolve(image)
      }
      window.__failGen = (message) => reject(new Error(message))
    })
  },
  cancelStudioImage: () => { window.__calls.push('cancel'); window.__failGen('Dessin annulé.') },
  listGeneratedImages: async () => {
    if (window.__listFails) throw new Error("Error invoking remote method 'jaris:list-generated-images': Error: Le dossier des images est inaccessible.")
    return window.__images
  },
  readGeneratedImage: async (fileName) => { window.__calls.push(['read', fileName]); return PNG },
  deleteGeneratedImage: async (fileName) => { window.__calls.push(['delete', fileName]); window.__images = window.__images.filter((i) => i.fileName !== fileName) },
  openGeneratedImages: async (fileName) => { window.__calls.push(['open', fileName]) },
  saveGeneratedImage: async (dataUrl) => { window.__calls.push(['save', dataUrl.slice(0, 22)]); return { saved: true } },
  getProfile: async () => null,
  // Étape 577 : la photo de départ, choisie au sélecteur natif (carte de l'accueil ou « + »).
  pickImageFile: async () => ({ name: 'photo.png', type: 'image/png', base64: PNG.slice(PNG.indexOf(',') + 1) })
}

createRoot(document.getElementById('root')).render(<ImagePanel />)
`

let pageHtml = null

function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-image-ui-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>
    html,body{margin:0;height:100%;background:#05070c;}
    #root{height:100%;display:flex;}
    ${css}
  </style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

async function withPage(run, init = '') {
  const html = buildPage()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.setContent(init ? html.replace('<body>', `<body><script>${init}</script>`) : html)
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }
const FAKE_STORAGE = "window.__store = {}; Object.defineProperty(window, 'localStorage', { value: { getItem: (k) => (k in window.__store ? window.__store[k] : null), setItem: (k, v) => { window.__store[k] = String(v) } } });"

test('accueil : les dernières images en vignettes, la liste à gauche, le champ en bas', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-panel__thumb img')
    assert.equal(await page.locator('.image-panel__thumb').count(), 2)
    assert.match(await page.textContent('.workspace__new'), /Nouvelle image/i)
    assert.match(await page.textContent('.workspace__rail'), /Un chat sur la lune.*Une forêt/s)
    // Étape 577 : sous le champ, seulement la mention de la licence de FLUX 3 (Black Forest Labs).
    const composer = await page.$eval('.image-panel > .composer', (el) => el.nextElementSibling?.className === 'image-studio__license' && !el.nextElementSibling.nextElementSibling)
    assert.equal(composer, true, 'le champ est en bas, suivi de la seule mention de licence')
    assert.match(await page.textContent('.image-studio__license'), /FLUX 3 Image Klein \(Black Forest Labs\).*FLUX Kommunity License/)
    assert.match(await page.getAttribute('.image-studio__license', 'title'), /licensed by Black Forest Labs Inc\. under the FLUX Kommunity License/)
    // Étape 577 : FLUX 3 sait modifier une image — le « + » joint une photo de départ.
    assert.equal(await page.locator('.composer__plus').count(), 1, 'le « + » pour une photo de départ')
  })
})

test('accueil (étape 577, façon Gemini) : la grande carte au centre, les créations récentes en UNE rangée dessous, le champ en bas', options, async () => {
  // Étape 268 : la galerie était repoussée tout en bas, collée à gauche, avec une orpheline. Étape 577 (Léo, captures
  // de Gemini) : une grande carte « Commence avec une idée ou une photo », la galerie juste dessous, centrée sur elle.
  await withPage(async (page) => {
    await page.waitForSelector('.image-panel__thumb img')
    assert.match(await page.textContent('.image-studio__hero'), /Commence avec une idée ou une photo/)
    assert.match(await page.textContent('.image-panel__recent-title'), /Tes dernières images/)
    const layout = await page.evaluate(() => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect()
      const visible = [...document.querySelectorAll('.image-panel__gallery li')].filter((li) => li.getBoundingClientRect().height > 0)
      const tops = new Set(visible.map((li) => Math.round(li.getBoundingClientRect().top)))
      const hero = rect('.image-studio__hero')
      const recent = rect('.image-panel__recent')
      const composer = rect('.image-panel > .composer')
      return {
        rows: tops.size,
        visible: visible.length,
        order: hero.bottom <= recent.top && recent.bottom <= composer.top,
        gap: recent.top - hero.bottom,
        offCenter: Math.abs((recent.left + recent.right) / 2 - (hero.left + hero.right) / 2),
        heroWidth: hero.width,
        heroRatio: hero.width / hero.height
      }
    })
    assert.equal(layout.rows, 1, 'une seule rangée')
    assert.ok(layout.visible <= 4, `au plus 4 vignettes : ${layout.visible}`)
    assert.ok(layout.order, 'la carte, puis la galerie, puis le champ')
    assert.ok(layout.gap < 60, `trou entre la carte et la galerie : ${layout.gap}px`)
    assert.ok(layout.offCenter < 4, `galerie décentrée de ${layout.offCenter}px`)
    assert.ok(layout.heroWidth > 250, `carte trop petite : ${layout.heroWidth}px`)
    assert.ok(Math.abs(layout.heroRatio - 0.8) < 0.02, `carte en 4:5 : ${layout.heroRatio}`)
  }, "window.__images = Array.from({ length: 7 }, (_, i) => ({ fileName: i + '.png', label: 'Image ' + i, timestamp: Date.now() - i * 1000 }))")
})

test('dessiner : avancement avec barre, puis l’image s’affiche et rejoint la liste', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.composer__input')
    await page.fill('.composer__input', 'un phare sous la tempête')
    await page.click('.composer__send')
    assert.deepEqual((await page.evaluate(() => window.__calls)).find((c) => Array.isArray(c) && c[0] === 'generate'), ['generate', 'un phare sous la tempête'])
    await page.evaluate(() => window.__log('Dessin : étape 2 sur 4'))
    await page.waitForFunction(() => /Étape 2 sur 4/.test(document.querySelector('.media-pending').textContent))
    assert.equal(await page.locator('.image-studio__halftone').count(), 1, 'étape 577 : la trame de points pendant le dessin')
    assert.equal(await page.$eval('.media-pending__bar-fill', (el) => el.style.width), '50%')

    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.image-panel__image')
    // L'image prend la place du cadre d'attente : plus de bandeau vert « Terminé… ».
    assert.equal(await page.locator('.code-panel__done').count(), 0)
    assert.equal(await page.locator('.media-pending').count(), 0)
    // Étape 271 : plus de titre répété au-dessus de l'image (l'en-tête de la fenêtre le donne).
    assert.match(await page.textContent('.workspace__item--active'), /Un phare/)
    assert.equal(await page.locator('.image-panel__title').count(), 0)
    assert.match(await page.textContent('.workspace__rail'), /Un phare/)
    // Mesure une fois l'image décodée ET mise à sa taille finale : sous charge (suite complète), la mesure tombait
    // parfois entre les deux, à 1x1. Si elle n'atteint jamais sa taille, l'attente échoue : le test garde son mordant.
    await page.waitForFunction(() => {
      const el = document.querySelector('.image-panel__image')
      return el && el.complete && el.naturalWidth > 0 && el.getBoundingClientRect().width > 200
    })
    const image = await page.$eval('.image-panel__image', (el) => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, fit: getComputedStyle(el).objectFit } })
    assert.equal(image.fit, 'contain', 'image entière, jamais rognée')
    // Étape 271 : agrandie à toute la place disponible (l'image de test fait 1 px), sans être déformée.
    assert.ok(image.w > 200 && Math.abs(image.w - image.h) < 2, `image affichée en ${Math.round(image.w)}x${Math.round(image.h)}`)
  })
})

test('pendant le dessin : l’attente au CENTRE, le champ en BAS — plus rien de collé en haut (étape 291)', options, async () => {
  // Léo, capture à l'appui : « image c'est une catastrophe le design, pourquoi c'est tout en haut » — le bandeau
  // « Préparation du dessin… [Arrêter] » en haut, le champ juste dessous, et tout le reste de l'écran vide.
  await withPage(async (page) => {
    await page.waitForSelector('.composer__input')
    await page.fill('.composer__input', 'un chat')
    await page.click('.composer__send')
    await page.waitForSelector('.media-pending')
    assert.equal(await page.locator('.code-panel__live').count(), 0, 'le bandeau en haut est revenu')
    // Comme ChatGPT : le champ est vidé, la demande rappelée au-dessus du cadre.
    assert.equal(await page.inputValue('.composer__input'), '')
    assert.equal(await page.textContent('.media-pending__prompt'), 'un chat')
    assert.match(await page.textContent('.media-pending'), /Création de l'image…/)
    const layout = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect()
      const panel = box('.image-panel')
      const frame = box('.image-studio__pending-frame')
      const composer = box('.image-panel > .composer')
      return {
        // Étape 577 : seule la ligne de licence (une ligne de 11 px) se glisse entre le champ et le bas.
        composerAtBottom: Math.abs(panel.bottom - box('.image-studio__license').bottom) < 24 && box('.image-studio__license').top - composer.bottom < 12,
        frameAboveComposer: frame.bottom <= composer.top,
        // Le cadre est centré dans la place au-dessus du champ (au pixel près, à 40 px près).
        frameCentered: Math.abs((frame.top + frame.bottom) / 2 - (panel.top + composer.top) / 2) < 60,
        frameIsSquare: Math.abs(frame.width - frame.height) < 2 && frame.width > 200
      }
    })
    assert.deepEqual(layout, { composerAtBottom: true, frameAboveComposer: true, frameCentered: true, frameIsSquare: true })
  })
})

test('on arrête par le bouton du champ, comme dans le Chat : c’est dit sans erreur rouge, et la demande revient', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.composer__input')
    await page.fill('.composer__input', 'un dragon')
    await page.click('.composer__send')
    await page.waitForSelector('.media-pending')
    assert.equal(await page.locator('.code-panel__live-stop').count(), 0, 'le bouton « Arrêter » à part est revenu')
    await page.click('.composer__send--stop')
    await page.waitForSelector('.media-note')
    assert.match(await page.textContent('.media-note'), /^Dessin arrêté après \d+ s\.$/)
    assert.equal(await page.locator('.code-panel__error').count(), 0)
    assert.equal(await page.inputValue('.composer__input'), 'un dragon')
  })
})

test('ouvrir une image : Enregistrer (habillé par le CSS) et Ouvrir le dossier ; supprimer demande confirmation', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-panel__thumb img')
    await page.click('.image-panel__thumb >> nth=0')
    await page.waitForSelector('.image-panel__image')
    const save = await page.$eval('.image-panel__save', (el) => getComputedStyle(el).borderTopLeftRadius)
    assert.equal(save, '9999px', 'bouton de la famille de Jaris (pilule, style ChatGPT, étape 266)')
    await page.click('.image-panel__save')
    await page.waitForFunction(() => /Enregistrée/.test(document.querySelector('.image-panel__save').textContent))
    await page.click('text=Ouvrir le dossier')
    assert.deepEqual((await page.evaluate(() => window.__calls)).at(-1), ['open', '2026-09-28T17-22-15-un-chat-sur-la-lune.png'])

    await page.hover('.workspace__item >> nth=0')
    await page.click('.workspace__delete >> nth=0')
    assert.equal((await page.evaluate(() => window.__calls)).some((c) => Array.isArray(c) && c[0] === 'delete'), false, 'rien de supprimé sans confirmation')
    await page.click('.workspace__confirm-yes')
    await page.waitForFunction(() => !/Un chat sur la lune/.test(document.querySelector('.workspace__rail').textContent))
    assert.equal(await page.locator('.image-panel__image').count(), 0, 'l’image supprimée ne reste pas affichée')
  })
})

const NOTHING_INSTALLED =
  "window.__status = { supported: true, capable: true, reason: null, installed: false, qualities: [{ id: 'q2', label: 'Q2', installed: false, downloadLabel: '5,3 Go' }, { id: 'q4', label: 'Q4', installed: false, downloadLabel: '6,6 Go' }, { id: 'q6', label: 'Q6', installed: false, downloadLabel: '8 Go' }] }"

test('modèle de dessin absent : on choisit le niveau AVANT de télécharger, la taille suit, rien sans clic (étape 494)', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-install__card')
    // Par défaut le plus fidèle que la machine fait tourner (ici Q6).
    assert.match(await page.textContent('.image-install__card'), /8 Go à télécharger/)
    assert.match(await page.textContent('.image-install__button'), /Installer la qualité Q6/)
    assert.deepEqual(await page.evaluate(() => window.__calls), [])
    await page.click('.image-install__card .quality-picker .effort-picker__trigger')
    assert.equal(await page.locator('.quality-picker .effort-picker__step').count(), 3, 'Q2, Q4, Q6 : les niveaux de cette machine')
    assert.equal(await page.getAttribute('.effort-picker__panel', 'aria-label'), "Qualité de l'image", 'pas « Qualité de la vidéo »')
    assert.equal(await page.locator('.quality-picker__download').count(), 0, 'l’écran d’installation a déjà son bouton')
    await page.click('.quality-picker .effort-picker__step >> nth=1')
    assert.match(await page.textContent('.image-install__card'), /6,6 Go à télécharger/)
    await page.click('.image-install__button')
    assert.deepEqual((await page.evaluate(() => window.__calls)).find((c) => c[0] === 'install'), ['install', 'q4'])
    await page.evaluate(() => window.__log('Téléchargement de le modèle de dessin (FLUX 3 Image Klein) : 40 %'))
    await page.waitForFunction(() => /40 %/.test(document.body.textContent))
    await page.evaluate(() => window.__finishInstall())
    await page.waitForSelector('.image-panel > .composer')
  }, NOTHING_INSTALLED)
})

test('niveau (étape 494) : le plus fidèle déjà téléchargé par défaut, envoyé avec la demande', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.quality-picker .effort-picker__trigger')
    assert.match(await page.textContent('.quality-picker .effort-picker__trigger'), /Q4/, 'Q6 n’est pas téléchargé : Q4 par défaut')
    await page.fill('.composer__input', 'un phare')
    await page.click('.composer__send')
    await page.waitForFunction(() => window.__quality !== undefined)
    assert.equal(await page.evaluate(() => window.__quality), 'q4')
  })
})

test('niveau : un niveau absent se télécharge depuis son bouton ; sans lui, aucun dessin n’est lancé', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.quality-picker .effort-picker__trigger')
    await page.click('.quality-picker .effort-picker__trigger')
    assert.equal(await page.locator('.quality-picker .effort-picker__step').count(), 3)
    assert.equal(await page.locator('.quality-picker__download').count(), 0, 'Q4 est déjà là')
    await page.click('.quality-picker .effort-picker__step >> nth=2')
    assert.match(await page.textContent('.quality-picker .effort-picker__current'), /Qualité Q6/)
    assert.match(await page.textContent('.quality-picker__download'), /Télécharger \(4,9 Go\)/)

    await page.keyboard.press('Escape')
    await page.fill('.composer__input', 'la mer')
    await page.click('.composer__send')
    await page.waitForSelector('.code-panel__error')
    assert.match(await page.textContent('.code-panel__error'), /qualité Q6 n'est pas encore téléchargée/)
    assert.equal((await page.evaluate(() => window.__calls)).some((c) => c[0] === 'generate'), false)

    await page.click('.quality-picker .effort-picker__trigger')
    await page.click('.quality-picker__download')
    assert.deepEqual((await page.evaluate(() => window.__calls)).find((c) => c[0] === 'install'), ['install', 'q6'])
    await page.waitForFunction(() => /Téléchargement de la qualité Q6/.test(document.querySelector('.media-pending')?.textContent ?? ''))
    assert.equal(await page.locator('.image-panel__recent').count(), 0, 'pendant le téléchargement, l’attente seule au centre')
    await page.evaluate(() => window.__finishInstall())
    await page.waitForFunction(() => !document.querySelector('.media-pending'))
    await page.click('.composer__send')
    await page.waitForFunction(() => window.__quality !== undefined)
    assert.equal(await page.evaluate(() => window.__quality), 'q6')
    assert.equal(await page.evaluate(() => window.__store['jaris.imageQuality']), 'q6', 'retrouvé à la prochaine ouverture')
  }, FAKE_STORAGE)
})

test('niveau : un choix gardé que la machine ne propose plus est ignoré', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.quality-picker .effort-picker__trigger')
    assert.match(await page.textContent('.quality-picker .effort-picker__trigger'), /Q4/)
  }, FAKE_STORAGE + "window.__store['jaris.imageQuality'] = 'q8'")
})

test('niveau : le champ et son bouton tiennent dans une fenêtre de 760 px, sans débordement', options, async () => {
  await withPage(async (page) => {
    await page.setViewportSize({ width: 760, height: 700 })
    await page.waitForSelector('.quality-picker .effort-picker__trigger')
    const box = await page.evaluate(() => {
      const composer = document.querySelector('.image-panel > .composer').getBoundingClientRect()
      const trigger = document.querySelector('.quality-picker .effort-picker__trigger').getBoundingClientRect()
      return { overflow: document.documentElement.scrollWidth - innerWidth, inside: trigger.left >= composer.left && trigger.right <= composer.right, height: trigger.height }
    })
    assert.ok(box.overflow <= 0, `la page déborde de ${box.overflow}px`)
    assert.ok(box.inside, 'le bouton de niveau sort du champ')
    assert.ok(box.height > 0)
  })
})

test('PC pas assez puissant : la raison, et aucun bouton d’installation', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-install__card')
    assert.match(await page.textContent('.image-install__card'), /pas assez de puissance.*carte graphique trop petite/)
    assert.equal(await page.locator('.image-install__button').count(), 0)
  }, "window.__status = { supported: true, capable: false, reason: 'carte graphique trop petite (3 Go de VRAM, il en faut 4 ou plus)', installed: false, qualities: [] }")
})

// Étape 354 (design) : depuis l'étape 282 (.code-panel { padding: 0 } pour le mode Code), le champ de saisie des
// écrans Image et Vidéo touchait le bas de la fenêtre, coins arrondis coupés.
test('le champ de saisie garde sa marge en bas de l’écran (étape 354)', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-panel > .composer')
    const gap = await page.evaluate(() => innerHeight - document.querySelector('.image-panel > .composer').getBoundingClientRect().bottom)
    assert.ok(gap >= 12, `le champ est à ${gap}px du bas de la fenêtre`)
  })
})

// Jusqu'à la version 0.49.1, ces lectures n'avaient pas de « catch » : un échec laissait le mode Image vide pour toujours.
test('état du mode Image illisible : le vrai message et « Réessayer », jamais un écran vide', options, async () => {
  await withPage(async (page) => {
    const alert = page.locator('.image-panel [role="alert"]')
    await alert.waitFor()
    assert.equal(await alert.textContent(), "Le dossier du moteur d'images est verrouillé.")
    await page.evaluate(() => (window.__statusFails = false))
    await page.getByRole('button', { name: 'Réessayer' }).click()
    await page.waitForSelector('.image-panel__thumb img')
  }, 'window.__statusFails = true')
})

test('galerie d’images illisible : le vrai message s’affiche au lieu d’une galerie vide en silence', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.composer')
    await page.waitForFunction(() => /Le dossier des images est inaccessible\./.test(document.querySelector('.image-panel')?.textContent ?? ''))
  }, 'window.__listFails = true')
})

// --- Étape 577 : FLUX 3 Image Klein — format, photo de départ, modifier l'image ouverte, versions ---

test('étape 577 : le bouton Format change le format envoyé, gardé pour la prochaine fois ; l’attente en prend les proportions', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.format-picker .effort-picker__trigger')
    assert.match(await page.textContent('.format-picker .effort-picker__trigger'), /1:1/)
    await page.click('.format-picker .effort-picker__trigger')
    assert.equal(await page.locator('.format-picker__option').count(), 5)
    await page.click('.format-picker__option:has-text("Panoramique")')
    assert.match(await page.textContent('.format-picker .effort-picker__trigger'), /16:9/)
    assert.equal(await page.evaluate(() => window.__store['jaris.imageFormat']), 'wide')
    await page.fill('.composer__input', 'une plage')
    await page.click('.composer__send')
    await page.waitForSelector('.image-studio__pending-frame')
    assert.deepEqual(await page.evaluate(() => window.__options), { format: 'wide' }, 'aucune image de départ')
    const frame = await page.$eval('.image-studio__pending-frame', (el) => { const r = el.getBoundingClientRect(); return r.width / r.height })
    assert.ok(Math.abs(frame - 1360 / 768) < 0.03, `cadre d’attente en 16:9 : ${frame}`)
  }, FAKE_STORAGE)
})

test('étape 577 : un clic sur la carte joint une photo ; elle part en image de départ ; photo seule → on demande quoi en faire', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-studio__hero-start')
    await page.click('.image-studio__hero-start')
    await page.waitForSelector('.image-studio__hero-photo')
    assert.match(await page.textContent('.image-studio__hero'), /Décris en dessous ce que tu veux en faire/)
    await page.click('.composer__send')
    assert.match(await page.textContent('.code-panel__error'), /Dis-moi ce que tu veux faire de cette photo/)
    assert.equal((await page.evaluate(() => window.__calls)).some((c) => Array.isArray(c) && c[0] === 'generate'), false)
    await page.fill('.composer__input', 'mets-le dans la neige')
    await page.click('.composer__send')
    await page.waitForSelector('.media-pending')
    const sent = await page.evaluate(() => window.__options)
    assert.ok(typeof sent.reference === 'string' && sent.reference.length > 20 && !sent.reference.startsWith('data:'), 'du base64 seul, jamais un chemin')
    assert.match(await page.textContent('.media-pending'), /Modification de l'image…/)
    // Un échec rend la demande ET la photo.
    await page.evaluate(() => window.__failGen('connexion coupée'))
    await page.waitForSelector('.image-studio__hero-photo')
    assert.equal(await page.inputValue('.composer__input'), 'mets-le dans la neige')
    // La croix retire la photo.
    await page.click('.image-studio__hero-remove')
    assert.equal(await page.locator('.image-studio__hero-photo').count(), 0)
  })
})

test('étape 577 : une image ouverte se MODIFIE par le champ ; la nouvelle version s’ajoute, Annuler/Rétablir passent de l’une à l’autre', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-panel__thumb img')
    await page.click('.image-panel__thumb >> nth=0')
    await page.waitForSelector('.image-panel__image')
    assert.equal(await page.getAttribute('.composer__input', 'placeholder'), 'Décris ta modification…')
    assert.equal(await page.locator('.format-picker').count(), 0, 'une modification garde les proportions : pas de Format')
    assert.equal(await page.locator('.composer__plus').count(), 0, 'l’image ouverte est déjà l’image de départ')
    assert.equal(await page.locator('.image-studio__version').count(), 0, 'une seule version : pas d’Annuler')
    await page.fill('.composer__input', 'ajoute un chapeau')
    await page.click('.composer__send')
    await page.waitForSelector('.media-pending')
    const sent = await page.evaluate(() => window.__options)
    assert.equal(sent.reference, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPn/HwAFAAJ/wlZ9CwAAAABJRU5ErkJggg==', 'l’image ouverte part en image de départ')
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.image-studio__version')
    assert.equal(await page.textContent('.image-studio__version'), '2 / 2')
    assert.match(await page.textContent('.workspace__item--active'), /Un phare/)
    await page.click('button[aria-label="Version précédente"]')
    assert.equal(await page.textContent('.image-studio__version'), '1 / 2')
    assert.match(await page.textContent('.workspace__item--active'), /Un chat sur la lune/)
    assert.equal(await page.isDisabled('button[aria-label="Version précédente"]'), true)
    await page.click('button[aria-label="Version suivante"]')
    assert.equal(await page.textContent('.image-studio__version'), '2 / 2')
    // Retour : l'accueil revient, le champ redevient « Décris l'image à créer… ».
    await page.click('button[aria-label="Retour"]')
    await page.waitForSelector('.image-studio__hero')
    assert.equal(await page.getAttribute('.composer__input', 'placeholder'), "Décris l'image à créer…")
  })
})

test('étape 577 : une modification qui échoue rend la demande ET l’image ouverte', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-panel__thumb img')
    await page.click('.image-panel__thumb >> nth=0')
    await page.waitForSelector('.image-panel__image')
    await page.fill('.composer__input', 'enlève le fond')
    await page.click('.composer__send')
    await page.waitForSelector('.media-pending')
    await page.evaluate(() => window.__failGen('Je ne modifie pas une photo pour déshabiller quelqu’un'))
    await page.waitForSelector('.image-panel__image')
    assert.equal(await page.inputValue('.composer__input'), 'enlève le fond')
    assert.match(await page.textContent('.code-panel__error'), /déshabiller/)
    assert.match(await page.textContent('.workspace__item--active'), /Un chat sur la lune/)
  })
})

test('étape 577 : la licence se lit AVANT de télécharger le modèle (écran d’installation)', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.image-install__card')
    assert.match(await page.textContent('.image-install__card .image-studio__license'), /Black Forest Labs.*FLUX Kommunity License/)
    assert.match(await page.getAttribute('.image-install__card .image-studio__license a', 'href'), /^https:\/\/huggingface\.co\/black-forest-labs\//)
  }, NOTHING_INSTALLED)
})

for (const width of [760, 1280]) {
  test(`étape 577 : à ${width} px, ni la carte ni le champ ne débordent ; la barre d’outils de l’image tient sur une ligne`, options, async () => {
    await withPage(async (page) => {
      await page.setViewportSize({ width, height: 760 })
      await page.waitForSelector('.image-studio__hero')
      const home = await page.evaluate(() => {
        const panel = document.querySelector('.image-panel').getBoundingClientRect()
        const hero = document.querySelector('.image-studio__hero').getBoundingClientRect()
        const composer = document.querySelector('.image-panel > .composer').getBoundingClientRect()
        return { inside: hero.left >= panel.left && hero.right <= panel.right && composer.right <= panel.right + 1, heroAbove: hero.bottom <= composer.top, scroll: document.documentElement.scrollWidth <= window.innerWidth }
      })
      assert.deepEqual(home, { inside: true, heroAbove: true, scroll: true })
      await page.click('.image-panel__thumb >> nth=0')
      await page.waitForSelector('.image-studio__toolbar')
      const bar = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.image-studio__toolbar > *')].filter((el) => el.getBoundingClientRect().width > 0)
        const tops = new Set(items.map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)))
        const panel = document.querySelector('.image-panel').getBoundingClientRect()
        return { oneLine: tops.size === 1, inside: items.every((el) => el.getBoundingClientRect().right <= panel.right + 1) }
      })
      assert.deepEqual(bar, { oneLine: true, inside: true })
    })
  })
}
