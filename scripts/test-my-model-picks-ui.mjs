import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * MyModelPicks (écran d'accueil + Options -> Modèles). Étape 137, Léo : "a la place de plalier 1 2 3 on vas
 * faire un palier personnaliser a chacun, il ya plus de palier". Une seule carte : le matériel détecté et,
 * pour chaque rôle, le modèle choisi avec ses scores. Vérifie qu'aucun "Palier N" ne réapparaît, que chaque
 * score est affiché avec son libellé (ce tableau n'a pas d'en-tête), "—" quand rien n'est publié, et aucun
 * débordement en fenêtre étroite. Playwright n'étant pas une dépendance du projet (absent du runner Windows
 * de la CI), les tests se marquent "ignorés" avec une raison explicite plutôt que d'échouer.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-my-picks-entry.tsx')

const ENTRY = `
import { createRoot } from 'react-dom/client'
import MyModelPicks from './src/components/MyModelPicks'
import { setLanguage } from './shared/i18n'

// Langue de l'écran (français par défaut) : les libellés des rôles n'ont pas la même longueur partout.
if (window.__lang) setLanguage(window.__lang.code, window.__lang.messages)

// Étape 498 : la vitesse est celle mesurée sur ce PC (« — » sans mesure).
// Étape 555 (Léo : « on utilise Artificial Analysis ») : plus de note UGI ni de points de duel. Chaque rôle a la note
// d'Artificial Analysis de son modèle (ModelOverviewEntry : intelligence — la même note pour tous les rôles, Code
// compris), « — » sans note.
const e = (model, intelligence, speed) => ({
  model, vramGb: 8, usedIn: [], intelligence, localSpeed: speed, localSpeedKind: speed === null ? null : 'measured'
})

const picks = {
  gpuName: 'NVIDIA GeForce RTX 3070', vramGb: window.__vramGb ?? 8, ramGb: 32,
  flash: e('qwen3:1.7b', 6, null),
  medium: e('qwen3.5:4b', 13, 17.7),
  large: e('qwen3.8:27b', 18, 46),
  vision: e('qwen3-vl:4b', 9.5, 109),
  // Pas de vitesse mesurée : « — », jamais un chiffre inventé. Sa note est l'Intelligence Index, comme les autres rôles
  // (Léo, étape 555 : l'Intelligence Index v5.0.2 « est un benchmark aussi de code »).
  code: e('qwen2.5-coder:14b', 14, null),
  // Étape 138 : Médium a un meilleur choix pas encore installé (il suffit de retester), Vision un meilleur
  // choix BLOQUÉ au téléchargement.
  upgrades: {
    medium: { model: 'qwen3.5:9b', blockedReason: null },
    vision: { model: 'hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M', blockedReason: "bloqué par ta version d'Ollama" },
    // Étape 611 : Élevé trop lent ici, un modèle moins bien noté mais plus rapide est conseillé (posé par le test).
    ...(window.__scenario === 'faster' ? { large: { model: 'qwen4:35b-a3b', blockedReason: null, faster: e('qwen4:35b-a3b', 25, 26.1) } } : {})
  },
  installCheck: '__installCheck' in window ? window.__installCheck : { notInstalled: [], otherInstalled: [] },
  pilot: window.__pilot
}
window.__deleted = []

const root = createRoot(document.getElementById('root'))
root.render(<div style={{ padding: 20, maxWidth: 760 }}><MyModelPicks picks={picks} onDeleteUnused={async (m) => { window.__deleted.push(m) }} /></div>)
`

let pageHtml = null

function buildPage() {
  if (pageHtml) return pageHtml
  const outDir = mkdtempSync(join(tmpdir(), 'jaris-my-picks-'))
  const bundlePath = join(outDir, 'bundle.js')
  writeFileSync(entryPath, ENTRY)
  try {
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl', '.webp': 'dataurl' }, outfile: bundlePath })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const css = readFileSync(globSync(join(projectRoot, 'out/renderer/assets/index-*.css'))[0], 'utf8')
  pageHtml = `<!doctype html><html><head><style>html,body{margin:0;background:#05070c;}${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

async function withPreview(run, width = 760, installCheck = undefined, pilot = undefined, lang = 'fr', vramGb = undefined, scenario = undefined) {
  const html = buildPage()
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width, height: 900 })
    // Données de vérification propres à ce test, posées AVANT le script de la page (setContent n'exécute pas
    // les scripts d'initialisation de Playwright).
    const messages = lang === 'fr' ? {} : JSON.parse(readFileSync(join(projectRoot, `shared/i18n/locales/${lang}.json`), 'utf8'))
    const injected =
      (installCheck === undefined ? '' : `<script>window.__installCheck = ${JSON.stringify(installCheck)}</script>`) +
      (pilot === undefined ? '' : `<script>window.__pilot = ${JSON.stringify(pilot)}</script>`) +
      (lang === 'fr' ? '' : `<script>window.__lang = ${JSON.stringify({ code: lang, messages }).replace(/</g, '\\u003c')}</script>`) +
      (vramGb === undefined ? '' : `<script>window.__vramGb = ${JSON.stringify(vramGb)}</script>`) +
      (scenario === undefined ? '' : `<script>window.__scenario = ${JSON.stringify(scenario)}</script>`)
    await page.setContent(html.replace('<div id="root"></div>', `${injected}<div id="root"></div>`))
    await page.waitForSelector('.capacity-scan__tier-table')
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

/** Espaces insécables (« Notes : », « 4 décembre ») ramenées à des espaces simples, pour comparer le texte affiché. */
const spaces = (text) => text.replace(/[\u00a0\u202f]/g, ' ')

test("une seule carte pour la machine détectée, sans aucun \"Palier N\"", options, async () => {
  await withPreview(async (page) => {
    const cards = await page.$$eval('.capacity-scan__tier', (els) => els.length)
    assert.equal(cards, 1, `une seule carte attendue, obtenu ${cards}`)
    const text = await page.$eval('.capacity-scan__tiers', (el) => el.textContent)
    assert.doesNotMatch(text, /Palier/, 'plus aucun palier de comparaison ne doit être affiché')
    const hardware = await page.$eval('.capacity-scan__tier-hardware', (el) => el.textContent?.trim())
    assert.equal(hardware, 'NVIDIA GeForce RTX 3070 · 8 Go de VRAM · 32 Go de RAM')
  })
})

// Étape 555 : rôle | modèle | vitesse | note d'Artificial Analysis — plus de colonne de points de duel ni de note UGI.
test('chaque rôle affiche son modèle, sa vitesse mesurée et sa note Artificial Analysis ("—" sans mesure ni note)', options, async () => {
  await withPreview(async (page) => {
    const rows = await page.$$eval('.capacity-scan__tier-table tr:not(.capacity-scan__tier-upgrade)', (trs) =>
      trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim().replace(/Ollama$/, '')))
    )
    // Étape 590 : badge « Ollama » après le nom d'un modèle de la bibliothèque d'Ollama (retiré de la lecture ci-dessus).
    assert.ok((await page.$$eval('.capacity-scan__tier-model .model-source-badge', (b) => b.map((x) => x.textContent))).every((x) => x === 'Ollama'))
    // Étape 555 : quatre cases par ligne, pas une de plus (la colonne des duels et celle d'UGI ont disparu).
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
      ['Faible', 'qwen3:1.7b', '—', 'Note 6'],
      ['Moyen', 'qwen3.5:4b', '17,7 tok/s', 'Note 13'],
      ['Élevé', 'qwen3.8:27b', '46 tok/s', 'Note 18'],
      ['Vision', 'qwen3-vl:4b', '109 tok/s', 'Note 9,5'],
      // Code : son Intelligence Index, comme les autres rôles (plus de note de code à part, étape 555).
      ['Code', 'qwen2.5-coder:14b', '—', 'Note 14']
    ])
    // Étape 498 : plus d'Omniscience ni de Terminal-Bench ; étape 555 : plus de duels ni d'UGI dans le tableau.
    const text = await page.$eval('.capacity-scan__tier-table', (el) => el.textContent ?? '')
    assert.doesNotMatch(text, /Omniscience|Terminal-Bench|≈|UGI|Duels/)
    assert.equal(await page.$$eval('.capacity-scan__tier-omniscience, .capacity-scan__tier-scores', (els) => els.length), 0)
  })
})

// Jusqu'à la version 0.34.31, les nombres s'écrivaient à la française dans toutes les langues (locale figée 'fr-FR')
// et une VRAM avec décimale gardait le point de JavaScript (« 7.8 Go » en français). Ils suivent la langue de Jaris.
test('les nombres suivent la langue : « 17.7 » et « 7.8 GB » en anglais, « 7,8 Go » en français', options, async () => {
  const speeds = (page) =>
    page.$$eval('.capacity-scan__tier-table tr:not(.capacity-scan__tier-upgrade)', (trs) => trs.map((tr) => tr.querySelectorAll('td')[2]?.textContent?.trim()))
  const hardware = (page) => page.$eval('.capacity-scan__tier-hardware', (el) => el.textContent?.trim())
  await withPreview(
    async (page) => {
      assert.deepEqual(JSON.parse(JSON.stringify(await speeds(page))), ['—', '17.7 tok/s', '46 tok/s', '109 tok/s', '—'])
      assert.equal(await hardware(page), 'NVIDIA GeForce RTX 3070 · 7.8 GB of VRAM · 32 GB of RAM')
      // Étape 555 (remplace le test « le calcul suit la langue », retiré avec « Voir le calcul ») : la note et la ligne
      // de la source suivent aussi la langue.
      const notes = await page.$$eval('.capacity-scan__tier-intelligence', (tds) => tds.map((td) => td.textContent?.trim()))
      assert.deepEqual(JSON.parse(JSON.stringify(notes)), ['Score 6', 'Score 13', 'Score 18', 'Score 9.5', 'Score 14'])
      assert.equal(spaces(await page.textContent('.scores-source')), 'Scores: Artificial Analysis Intelligence Index v5.0.2, taken on December 21, 2026 — artificialanalysis.ai')
    },
    760,
    undefined,
    undefined,
    'en',
    7.8
  )
  await withPreview(
    async (page) => {
      assert.equal(await hardware(page), 'NVIDIA GeForce RTX 3070 · 7,8 Go de VRAM · 32 Go de RAM')
    },
    760,
    undefined,
    undefined,
    'fr',
    7.8
  )
})

// Étape 367 : la vitesse est celle mesurée sur CE PC ; la légende le dit. Étape 498 : plus de « ≈ » (vitesse estimée à
// partir d'une vitesse publiée) ni d'Artificial Analysis pour Vision, qui suit ses propres duels.
// Étape 517 : la vitesse vient du test de vitesse (mêmes questions pour tous), publiée par Jaris ou mesurée ici.
test('la légende dit d’où vient la vitesse : le test de vitesse, mêmes questions pour tous', options, async () => {
  await withPreview(async (page) => {
    // Étape 534 (Léo : « plein de petits textes ») : plus de légende ; la vitesse dit sa source en infobulle.
    assert.equal(await page.locator('.capacity-scan__tier-legend').count(), 0)
    // Étape 555 : Artificial Analysis est cité une seule fois, SOUS la carte (ligne de la source) — jamais dans le
    // tableau, où il se lirait comme la source des vitesses.
    assert.doesNotMatch(await page.textContent('.capacity-scan__tier-table'), /≈|Artificial Analysis/)
    const titles = await page.$$eval('.capacity-scan__tier-speed', (tds) => tds.map((td) => td.title))
    assert.equal(titles[1], 'Vitesse de génération (tokens/s) — Mesurée sur ton PC (test de vitesse)', 'la vitesse mesurée dit sa source')
    assert.equal(titles[0], 'Vitesse de génération (tokens/s)', 'pas de source inventée pour une vitesse absente')
  })
})

test('la carte ne déborde pas, même dans une fenêtre étroite', options, async () => {
  await withPreview(async (page) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    assert.equal(overflow, false, 'la carte ne doit pas déborder horizontalement à 560px')
  }, 560)
})

test('un meilleur modèle non utilisé est signalé sous sa ligne, avec la raison s\'il est bloqué', options, async () => {
  await withPreview(async (page) => {
    const notes = await page.$$eval('.capacity-scan__tier-upgrade', (els) => els.map((el) => el.textContent?.trim()))
    assert.equal(notes.length, 2, `deux rôles concernés attendus : ${JSON.stringify(notes)}`)
    assert.match(notes[0], /Meilleur choix disponible : qwen3\.5:9b .*Retester la configuration/)
    assert.match(notes[1], /GLM-4\.6V-Flash \(Q4_K_M\), pas encore installé — bloqué par ta version d'Ollama/)
  })
})

// Étape 611, Léo : « il me dit maintenant d'aller sur qwen mais il m'avait dit glimmer ».
test('étape 611 : conseillé pour sa vitesse, le modèle est annoncé « plus rapide » avec sa vitesse et sa note', options, async () => {
  for (const [lang, width, expected] of [
    ['fr', 760, 'Ce modèle est lent sur ton PC. Plus rapide : qwen4:35b-a3b (26,1 tok/s · Note 25) — clique « Retester la configuration » pour l\'installer.'],
    ['en', 560, 'This model is slow on your PC. Faster: qwen4:35b-a3b (26.1 tok/s · Score 25) — click “Retest the setup” to install it.']
  ]) {
    await withPreview(
      async (page) => {
        const notes = await page.$$eval('.capacity-scan__tier-upgrade', (els) => els.map((el) => el.textContent?.trim() ?? ''))
        assert.equal(notes.length, 3)
        assert.equal(spaces(notes[1]), expected)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false)
      },
      width, undefined, undefined, lang, undefined, 'faster'
    )
  }
})

// Étape 140, Léo : "je veut etre sur que les model visbile sont réel et pas un autre model".
test('tout est vérifié auprès d\'Ollama et rien d\'autre n\'est installé : la carte le dit clairement', options, async () => {
  await withPreview(async (page) => {
    const text = await page.$eval('.capacity-scan__install-check', (el) => el.textContent ?? '')
    assert.match(text, /Vérifié auprès d'Ollama/)
    assert.match(text, /Aucun autre modèle installé/)
  })
})

test('un modèle affiché mais pas installé est signalé en rouge sous sa ligne', options, async () => {
  await withPreview(
    async (page) => {
      const notes = await page.$$eval('.capacity-scan__tier-missing', (els) => els.map((el) => el.textContent?.trim()))
      assert.equal(notes.length, 1)
      assert.match(notes[0], /Pas installé sur ce PC/)
      const text = await page.$eval('.capacity-scan__install-check', (el) => el.textContent ?? '')
      assert.doesNotMatch(text, /Vérifié auprès d'Ollama/, 'jamais "vérifié" quand un modèle manque')
    },
    760,
    { notInstalled: ['large'], otherInstalled: [] }
  )
})

test('les autres modèles installés sont listés, et la suppression demande une confirmation', options, async () => {
  await withPreview(
    async (page) => {
      const items = await page.$$eval('.capacity-scan__other-models li span[title]', (els) => els.map((el) => el.textContent))
      assert.deepEqual(JSON.parse(JSON.stringify(items)), ['ministral-3:3b'])
      await page.click('.capacity-scan__other-models button:has-text("Supprimer")')
      assert.deepEqual(await page.evaluate(() => window.__deleted), [], 'un premier clic ne supprime rien : il demande confirmation')
      await page.click('.capacity-scan__delete-confirm')
      await page.waitForFunction(() => window.__deleted.length === 1)
      assert.deepEqual(await page.evaluate(() => window.__deleted), ['ministral-3:3b'])
    },
    760,
    { notInstalled: [], otherInstalled: ['ministral-3:3b'] }
  )
})

test("Ollama injoignable : la carte le dit au lieu de prétendre que tout est installé", options, async () => {
  await withPreview(
    async (page) => {
      const text = await page.$eval('.capacity-scan__install-check', (el) => el.textContent ?? '')
      assert.match(text, /Impossible de vérifier/)
    },
    760,
    null
  )
})

// Étape 231 : rôle « Pilotage d'écran », comme Image/Vidéo — absent si la carte est trop petite.
test("pilotage d'écran : nom lisible quand la machine le fait tourner, rappel s'il n'est pas installé", options, async () => {
  const pilot = { model: 'hf.co/mradermacher/MAI-UI-8B-GGUF:Q4_K_M', reason: null, installed: false }
  await withPreview(async (page) => {
    const row = await page.$eval('.capacity-scan__tier-pilot', (el) => el.textContent)
    assert.match(row, /Pilotage d'écran\s*MAI-UI 8B/)
    assert.doesNotMatch(row, /hf\.co/, "jamais l'identifiant technique à l'écran")
    const text = await page.$eval('.capacity-scan__tier-table', (el) => el.textContent)
    assert.match(text, /Pas installé sur ce PC pour l'instant — clique « Retester la configuration » \(environ 6 Go\)/)
  }, 760, undefined, pilot)
})

test("pilotage d'écran : carte trop petite = aucun modèle, et le modèle Vision pilote à sa place", options, async () => {
  const pilot = { model: null, reason: 'carte graphique trop petite (6 Go de VRAM, il en faut 8 ou plus)' }
  await withPreview(async (page) => {
    assert.match(await page.$eval('.capacity-scan__tier-pilot', (el) => el.textContent), /Aucun modèle/)
    const text = await page.$eval('.capacity-scan__tier-table', (el) => el.textContent)
    assert.match(text, /Pas assez de puissance : carte graphique trop petite \(6 Go.*Le modèle Vision pilote l'écran à sa place/)
  }, 760, undefined, pilot)
})

// Étape 533 : chaque rôle montrait sa note UGI. Étape 555 (Léo : « on enlève les scores duel et les duels et le score UGI
// et on utilise Artificial Analysis ») : chaque rôle montre la note d'Artificial Analysis qui l'a choisi — l'Intelligence
// Index v5.0.2, Code compris —, « — » sans note. Une note entière s'écrit sans décimale (« Note 18 », pas « 18,0 »).
// Plus de note UGI, de points de duel, de « Voir le calcul » (ses deux tests sont retirés avec lui), ni de nos scores ;
// la source est citée sous la carte, avec son lien.
test('chaque rôle montre sa note Artificial Analysis (Code compris), « — » sans note ; la source est citée', options, async () => {
  await withPreview(async (page) => {
    const notes = await page.$$eval('.capacity-scan__tier-intelligence', (tds) => tds.map((td) => ({ text: td.textContent?.trim(), title: td.title })))
    assert.deepEqual(JSON.parse(JSON.stringify(notes.map((n) => n.text))), ['Note 6', 'Note 13', 'Note 18', 'Note 9,5', 'Note 14'])
    assert.equal(notes[0].title, "Note d'Artificial Analysis pour ce rôle", 'la note dit ce qu’elle est, en infobulle')
    assert.equal(
      await page.locator('.capacity-scan__tier-scores, .capacity-scan__calc-toggle, .capacity-scan__tier-calc, .options-menu__badge, .ugi-source').count(),
      0,
      'plus de colonne UGI, de calcul de note ni de badges « Questions 77/78 »'
    )
    const text = await page.$eval('.capacity-scan__tiers', (el) => el.textContent ?? '')
    assert.doesNotMatch(text, /UGI|Duels|calcul|Questions|Demandes|\d+\/78|\d+\/48/)
    // La source est citée, avec un lien vers Artificial Analysis — visible, pas seulement en infobulle.
    assert.equal(spaces(await page.textContent('.scores-source')), 'Notes : Artificial Analysis Intelligence Index v5.0.2, relevées le 21 décembre 2026 — artificialanalysis.ai')
    assert.deepEqual(
      await page.$eval('.scores-source a', (a) => [a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]),
      ['https://artificialanalysis.ai', '_blank', 'noreferrer']
    )
    assert.ok(await page.isVisible('.scores-source'), 'la source se voit')
  })
  // Fenêtre la plus étroite permise par Jaris (480 px, main.ts) : la note passe sous le nom, rien n'est coupé — ni le
  // tableau, ni la ligne de la source.
  for (const width of [420, 480]) {
    await withPreview(async (page) => {
      const [card, table, sourceRight, tiersRight, sideways] = await page.evaluate(() => [
        document.querySelector('.capacity-scan__tier').clientWidth,
        document.querySelector('.capacity-scan__tier-table').scrollWidth,
        document.querySelector('.scores-source').getBoundingClientRect().right,
        document.querySelector('.capacity-scan__tiers').getBoundingClientRect().right,
        document.documentElement.scrollWidth > document.documentElement.clientWidth
      ])
      assert.ok(table <= card, `à ${width} px, le tableau (${table} px) dépasse de la carte (${card} px)`)
      assert.ok(sourceRight <= tiersRight + 0.5, `à ${width} px, la ligne de la source dépasse (${sourceRight} > ${tiersRight})`)
      assert.equal(sideways, false, `à ${width} px, la page défile de côté`)
    }, width)
  }
})

/** Pour chaque ligne de rôle : le libellé (nombre de lignes à l'écran, coupé ou non) et la position du nom du modèle. */
const roleLayout = (page) =>
  page.evaluate(() => {
    const card = document.querySelector('.capacity-scan__tier').getBoundingClientRect()
    return [...document.querySelectorAll('.capacity-scan__tier-table tr:not(.capacity-scan__tier-upgrade)')].map((tr) => {
      const slot = tr.querySelector('td.capacity-scan__tier-slot')
      const range = document.createRange()
      range.selectNodeContents(slot)
      const lineTops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
      const name = tr.querySelector('td.capacity-scan__tier-model').getBoundingClientRect()
      return { label: slot.textContent, lines: lineTops.size, slotRight: slot.getBoundingClientRect().right, nameLeft: Math.round(name.left), nameRight: name.right, cardRight: card.right }
    })
  })

// Relecteur, après la carte sur deux lignes par rôle : la marge fixe du rôle (8,5em) coupait « Bildschirmsteuer / ung »
// au milieu du mot en allemand. Le rôle prend maintenant la largeur de son plus long libellé, sur UNE ligne.
for (const [lang, longest] of [['de', 'Bildschirmsteuerung'], ['hu', 'Képernyővezérlés'], ['it', 'Controllo dello schermo'], ['fr', "Pilotage d'écran"]]) {
  test(`${lang} : « ${longest} » et chaque rôle tiennent sur une ligne, les noms alignés en colonne, rien hors de la carte`, options, async () => {
    for (const width of [760, 420]) {
      await withPreview(
        async (page) => {
          const rows = await roleLayout(page)
          assert.ok(rows.some((row) => row.label === longest), `libellé attendu : ${JSON.stringify(rows.map((r) => r.label))}`)
          for (const row of rows) {
            assert.equal(row.lines, 1, `à ${width} px, « ${row.label} » est coupé sur ${row.lines} lignes`)
            assert.ok(row.slotRight <= row.nameLeft + 0.5, `à ${width} px, « ${row.label} » chevauche le nom du modèle`)
            assert.ok(row.nameRight <= row.cardRight + 0.5, `à ${width} px, le nom de « ${row.label} » dépasse de la carte`)
          }
          assert.equal(new Set(rows.map((row) => row.nameLeft)).size, 1, `à ${width} px, les noms ne commencent pas tous au même endroit : ${rows.map((r) => r.nameLeft)}`)
        },
        width,
        undefined,
        { model: 'hf.co/mradermacher/MAI-UI-8B-GGUF:Q4_K_M', reason: null, installed: true },
        lang
      )
    }
  })
}

// Relecteurs : sur deux lignes par rôle, un « — » n'est plus sous un titre de colonne et ne veut plus rien dire
// (« – —  Code 5/5 »). Une vitesse pas encore mesurée disparaît ; les vraies valeurs restent.
test('carte sur deux lignes par rôle : aucun « — » orphelin, les vraies valeurs restent', options, async () => {
  for (const width of [760, 560]) {
    await withPreview(async (page) => {
      const visible = await page.$$eval('.capacity-scan__tier-table td', (tds) =>
        tds.filter((td) => td.getClientRects().length > 0).map((td) => td.textContent.trim().replace(/Ollama$/, ''))
      )
      assert.ok(!visible.includes('—'), `à ${width} px, un « — » seul reste visible : ${JSON.stringify(visible)}`)
      // Étape 555 : les notes d'Artificial Analysis à la place des points de duel.
      for (const value of ['Note 6', '17,7 tok/s', 'Note 13', '109 tok/s', 'Note 9,5']) {
        assert.ok(visible.includes(value), `à ${width} px, « ${value} » a disparu`)
      }
      // Code : pas de vitesse mesurée — aucun « — » orphelin ; sa note (Intelligence Index, étape 555) reste.
      const code = await page.$$eval('.capacity-scan__tier-table tr', (trs) =>
        trs
          .filter((tr) => tr.querySelector('.capacity-scan__tier-slot')?.textContent === 'Code')
          .map((tr) => [...tr.querySelectorAll('td')].filter((td) => td.getClientRects().length > 0).map((td) => td.textContent.trim().replace(/Ollama$/, '')))
      )
      assert.deepEqual(JSON.parse(JSON.stringify(code)), [['Code', 'qwen2.5-coder:14b', 'Note 14']])
    }, width)
  }
})
