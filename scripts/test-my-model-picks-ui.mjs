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

// Étape 498 : plus aucune note d'Artificial Analysis ; la vitesse est celle mesurée sur ce PC (« — » sans mesure).
// Étape 533 : la note de départ est la note UGI (« — » quand UGI ne note pas le modèle).
const e = (model, ugi, speed) => ({
  model, vramGb: 8, usedIn: [], ugi, localSpeed: speed, localSpeedKind: speed === null ? null : 'measured'
})
// La note d'un rôle (noteBreakdown, hardwareScan.ts) : la force des duels × la note UGI.
const note = (points, duels, ugi) => {
  const value = Math.pow(10, points / 400)
  return { base: { kind: 'duel', value, duels, points }, ugi, total: ugi === null ? null : value * ugi }
}

const picks = {
  gpuName: 'NVIDIA GeForce RTX 3070', vramGb: window.__vramGb ?? 8, ramGb: 32,
  flash: { ...e('qwen3:1.7b', 12.04, null), note: note(0, 0, 12.04) },
  medium: { ...e('qwen3.5:4b', 23.88, 17.7), note: note(120, 14, 23.88) },
  large: { ...e('qwen3.8:27b', 26.57, 46), note: note(85, 9, 26.57) },
  vision: { ...e('qwen3-vl:4b', 15.11, 109), note: note(-40, 5, 15.11) },
  // Ni vitesse mesurée, ni note UGI, ni calcul de note : « — », jamais un chiffre inventé.
  code: e('qwen2.5-coder:14b', null, null),
  // Étape 138 : Médium a un meilleur choix pas encore installé (il suffit de retester), Vision un meilleur
  // choix BLOQUÉ au téléchargement.
  upgrades: {
    medium: { model: 'qwen3.5:9b', blockedReason: null },
    vision: { model: 'hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M', blockedReason: "bloqué par ta version d'Ollama" }
  },
  installCheck: '__installCheck' in window ? window.__installCheck : { notInstalled: [], otherInstalled: [] },
  pilot: window.__pilot
}
// Étape 329, Léo : « ça utilise combien de pourcentage ». Chaque rôle avec le calcul de sa note, facteur par facteur.
if (window.__scenario === 'calc') {
  // Pas de note UGI : jamais un zéro, la carte dit pourquoi.
  picks.flash = { ...e('granite4.2:8b', null, 62), note: note(0, 0, null) }
  picks.medium = { ...e('qwen3.5:9b', 30.98, null), note: note(120, 14, 30.98) }
  picks.large = { ...e('qwen3.8:27b', 26.57, 46), note: note(400, 30, 26.57) }
  picks.vision = { ...e('qwen3-vl:4b', 15.11, 109), note: note(0, 0, 15.11) }
  picks.code = { ...e('qwen3.8:27b', 26.57, 46), note: note(-100, 6, 26.57) }
  picks.upgrades = {}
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
    buildSync({ entryPoints: [entryPath], bundle: true, format: 'iife', jsx: 'automatic', alias: { '@': join(projectRoot, 'src') }, loader: { '.png': 'dataurl' }, outfile: bundlePath })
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
      (scenario === undefined ? '' : `<script>window.__scenario = 'calc'</script>`)
    await page.setContent(html.replace('<div id="root"></div>', `${injected}<div id="root"></div>`))
    await page.waitForSelector('.capacity-scan__tier-table')
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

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

test('chaque rôle affiche son modèle, sa vitesse mesurée et ses points de duel ("—" sans mesure)', options, async () => {
  await withPreview(async (page) => {
    const rows = await page.$$eval('.capacity-scan__tier-table tr:not(.capacity-scan__tier-upgrade)', (trs) =>
      trs.map((tr) => [...tr.querySelectorAll('td')].slice(0, 4).map((td) => td.textContent?.trim()))
    )
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
      ['Faible', 'qwen3:1.7b', '—', 'Duels 0'],
      ['Moyen', 'qwen3.5:4b', '17,7 tok/s', 'Duels +120'],
      ['Élevé', 'qwen3.8:27b', '46 tok/s', 'Duels +85'],
      ['Vision', 'qwen3-vl:4b', '109 tok/s', 'Duels -40'],
      ['Code', 'qwen2.5-coder:14b', '—', '—']
    ])
    // Étape 498 : plus aucune note d'Artificial Analysis (Intelligence, Omniscience, Terminal-Bench), ni sa colonne.
    const text = await page.$eval('.capacity-scan__tiers', (el) => el.textContent ?? '')
    assert.doesNotMatch(text, /Intelligence|Omniscience|Terminal-Bench|Artificial Analysis|≈/)
    assert.equal(await page.$$eval('.capacity-scan__tier-omniscience', (els) => els.length), 0)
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
    const legend = await page.$eval('.capacity-scan__tier-legend', (el) => el.textContent ?? '')
    assert.match(legend, /Vitesse : mesurée par Jaris avec le test de vitesse \(les mêmes questions pour tous les modèles\)\.$/)
    assert.doesNotMatch(legend, /à chaque réponse/, 'plus aucune mesure pendant l’usage (étape 514)')
    assert.match(legend, /Vision prend la meilleure note parmi ceux qui lisent les images \(ses propres duels\)/)
    assert.doesNotMatch(legend, /≈|Artificial Analysis/)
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

// Étape 533 : chaque rôle montre sa note UGI (point de départ du choix), « — » quand UGI ne note pas le modèle — plus
// nos scores (Questions, Demandes, Images, Code).
test('chaque rôle montre sa note UGI, « — » sans note ; plus aucun de nos scores', options, async () => {
  await withPreview(async (page) => {
    const scores = await page.$$eval('.capacity-scan__tier-scores', (tds) => tds.map((td) => td.textContent?.trim()))
    assert.deepEqual(JSON.parse(JSON.stringify(scores.slice(0, 5).map(spaces))), ['UGI 12,0', 'UGI 23,9', 'UGI 26,6', 'UGI 15,1', '—'])
    assert.equal(await page.$$eval('.options-menu__badge', (els) => els.length), 0, 'plus de badges « Questions 77/78 »')
    const text = await page.$eval('.capacity-scan__tiers', (el) => el.textContent ?? '')
    assert.doesNotMatch(text, /Questions|Demandes|\d+\/78|\d+\/48/)
    // La source est citée, avec un lien vers le classement UGI.
    assert.match(spaces(await page.$eval('.ugi-source', (el) => el.textContent ?? '')), /classement UGI \(licence Apache 2\.0\), version du 28 novembre 2026\. Voir le classement UGI/)
    assert.equal(await page.$eval('.ugi-source a', (a) => a.getAttribute('href')), 'https://huggingface.co/spaces/DontPlanToEnd/UGI-Leaderboard')
  })
  // Fenêtre la plus étroite permise par Jaris (480 px, main.ts) : les scores passent l'un sous l'autre, rien n'est coupé.
  for (const width of [420, 480]) {
    await withPreview(async (page) => {
      const [card, table] = await page.evaluate(() => [document.querySelector('.capacity-scan__tier').clientWidth, document.querySelector('.capacity-scan__tier-table').scrollWidth])
      assert.ok(table <= card, `à ${width} px, le tableau (${table} px) dépasse de la carte (${card} px)`)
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
        tds.filter((td) => td.getClientRects().length > 0).map((td) => td.textContent.trim())
      )
      assert.ok(!visible.includes('—'), `à ${width} px, un « — » seul reste visible : ${JSON.stringify(visible)}`)
      for (const value of ['Duels 0', '17,7 tok/s', 'Duels +120', '109 tok/s', 'Duels -40']) {
        assert.ok(visible.includes(value), `à ${width} px, « ${value} » a disparu`)
      }
      // Code : ni vitesse mesurée ni note UGI — aucun « — » orphelin.
      const code = await page.$$eval('.capacity-scan__tier-table tr', (trs) =>
        trs
          .filter((tr) => tr.querySelector('.capacity-scan__tier-slot')?.textContent === 'Code')
          .map((tr) => [...tr.querySelectorAll('td')].filter((td) => td.getClientRects().length > 0).map((td) => td.textContent.trim()))
      )
      assert.deepEqual(JSON.parse(JSON.stringify(code)), [['Code', 'qwen2.5-coder:14b']])
    }, width)
  }
})

// Étape 329, Léo : « ça utilise combien de pourcentage, appel d'outils… » : « Voir le calcul » détaille la note de
// chaque rôle facteur par facteur. Étape 498 : la mesure de départ est toujours la force des duels (plus d'Intelligence,
// d'Omniscience ni de Terminal-Bench d'Artificial Analysis).
const spaces = (text) => text.replace(/[\u00a0\u202f]/g, ' ')
const calcLines = (page) => page.$$eval('.capacity-scan__tier-calc', (trs) => trs.map((tr) => tr.textContent?.trim() ?? ''))
const calcButton = (page) => page.$eval('.capacity-scan__calc-toggle', (el) => ({ text: el.textContent?.trim(), expanded: el.getAttribute('aria-expanded'), cursor: getComputedStyle(el).cursor }))

test('« Voir le calcul » : caché par défaut, puis la note de chaque rôle facteur par facteur, en pourcentages', options, async () => {
  await withPreview(
    async (page) => {
      assert.equal((await calcLines(page)).length, 0, 'le calcul ne doit pas encombrer la carte par défaut')
      assert.deepEqual(await calcButton(page), { text: 'Voir le calcul des notes', expanded: 'false', cursor: 'pointer' })
      await page.click('.capacity-scan__calc-toggle')
      assert.deepEqual((await calcLines(page)).map(spaces), [
        "Pas de note UGI : Jaris prend ce modèle seulement quand ses duels prouvent qu'il est meilleur.",
        'Note 61,8 = UGI 31,0 × Duels +120 pts = ×2,00 (votes : 14)',
        'Note 265,7 = UGI 26,6 × Duels +400 pts = ×10,00 (votes : 30)',
        'Note 15,1 = UGI 15,1 × Duels 0 pts = ×1,00 (votes : 0)',
        'Note 14,9 = UGI 26,6 × Duels -100 pts = ×0,56 (votes : 6)'
      ])
      // Chaque calcul est juste sous la ligne de SON rôle.
      const under = await page.$$eval('.capacity-scan__tier-calc', (trs) => trs.map((tr) => tr.previousElementSibling?.querySelector('.capacity-scan__tier-slot')?.textContent))
      assert.deepEqual(JSON.parse(JSON.stringify(under)), ['Faible', 'Moyen', 'Élevé', 'Vision', 'Code'])
      const hint = spaces(await page.$eval('.capacity-scan__calc-hint', (el) => el.textContent ?? ''))
      assert.match(hint, /la note UGI du modèle × la force de tes duels \(×1 sans vote\)/)
      // Une explication, pas une alerte : pas la couleur or des lignes « meilleur choix ».
      const [calcColor, hintColor] = await page.evaluate(() => [getComputedStyle(document.querySelector('.capacity-scan__tier-calc td:last-child')).color, getComputedStyle(document.querySelector('.capacity-scan__calc-hint')).color])
      assert.equal(calcColor, hintColor)
      assert.deepEqual(await calcButton(page), { text: 'Masquer le calcul', expanded: 'true', cursor: 'pointer' })
      await page.click('.capacity-scan__calc-toggle')
      assert.equal((await calcLines(page)).length, 0, 'un second clic referme le calcul')
    },
    760, undefined, undefined, 'fr', undefined, 'calc'
  )
})

test('le calcul suit la langue (« 45% », « Score ») et ne déborde jamais, même à 420 px', options, async () => {
  await withPreview(
    async (page) => {
      await page.click('.capacity-scan__calc-toggle')
      assert.equal((await calcLines(page))[2], 'Score 265.7 = UGI 26.6 × Duels +400 pts = ×10.00 (votes: 30)')
    },
    760, undefined, undefined, 'en', undefined, 'calc'
  )
  for (const width of [560, 420]) {
    await withPreview(
      async (page) => {
        await page.click('.capacity-scan__calc-toggle')
        const [card, table, page_] = await page.evaluate(() => [
          document.querySelector('.capacity-scan__tier').clientWidth,
          document.querySelector('.capacity-scan__tier-table').scrollWidth,
          document.documentElement.scrollWidth > document.documentElement.clientWidth
        ])
        assert.ok(table <= card, `à ${width} px, le tableau avec le calcul (${table} px) dépasse de la carte (${card} px)`)
        assert.equal(page_, false, `à ${width} px, la page défile de côté`)
      },
      width, undefined, undefined, 'fr', undefined, 'calc'
    )
  }
})
