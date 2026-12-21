import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, globSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Mise en page du mode Code (étapes 94-97), sur le VRAI composant et le vrai CSS compilé.
 *
 * Léo : "le design de code c'est mal fait, on comprend pas trop les truc recent en bas apres il ya des
 * bouton". Deux défauts mesurés sur une capture réelle avant correction : la liste des applications déjà
 * créées était une suite de lignes sous une micro-étiquette, au-dessus d'un grand vide ; et une fois une
 * application chargée, QUATRE bandes s'empilaient (champ, deux gros boutons, onglets, aperçu) avant
 * d'arriver à l'application.
 *
 * Ce test verrouille ce qui a été corrigé : une seule barre (onglets + actions sur la même ligne, dans le
 * panneau de l'application) et une liste lisible. Un empilement qui reviendrait le ferait échouer.
 *
 * Playwright n'est pas une dépendance du projet (absent du runner Windows de la CI) : chargé en import
 * dynamique, tests explicitement ignorés s'il manque — jamais silencieusement verts.
 */
let chromium = null
try {
  ;({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-code-panel-entry.tsx')

/** Attend deux images : le temps que React affiche ce qu'un bloc d'évènements simulés a changé (étape 324). */
const settle = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))))

const APP_HTML = '<!DOCTYPE html><html><body><h1>Ma liste</h1></body></html>'

/** Faux pont preload : trois applications déjà générées, et une génération qui répond tout de suite. */
const ENTRY = `
import { createRoot } from 'react-dom/client'
import Panel from './src/components/CodePanel'

const APP = {
  html: ${JSON.stringify(APP_HTML)},
  path: 'C:/Users/leo/Jaris/generated-apps/2026-09-14-liste-de-courses',
  issues: [],
  previewUrl: 'about:blank'
}

// Rappel qui rend la main deux images plus tard : le temps que React affiche ce que l'évènement a changé.
const settled = (cb) => (value) => {
  cb(value)
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))))
}

// __presetApps : la liste telle qu'un redémarrage la retrouve (test des conversations conservées, étape 288).
window.__apps = window.__presetApps ?? [
  // Une heure plus tôt, mais jamais avant minuit : lancé juste après minuit, « il y a 1 h » tombait la veille et le test
  // attendait « Aujourd'hui » (vu le 07/11/2026 à 00:18).
  { path: 'C:/apps/liste', label: 'liste de courses', timestamp: Math.max(Date.now() - 3600_000, new Date().setHours(0, 0, 0, 0)) },
  { path: 'C:/apps/snake', label: 'jeu snake', timestamp: Date.now() - 90_000_000 }
]
window.__deleted = []

window.jaris = {
  // Rappel gardé pour que le test puisse simuler une vraie ligne de journal (voir le test du cadre unique).
  onCodeGenStatus: (cb) => {
    window.__status = cb
    return () => {}
  },
  // Étape 324 : React n'affiche un changement qu'au rendu suivant. Les tests lisaient l'écran juste après l'évènement
  // et échouaient sur une machine chargée (« Prépare sa réponse… » au lieu de « Écrit index.html +20 lignes »), sans
  // défaut de Jaris. Chaque évènement simulé rend une promesse résolue deux images plus tard, que page.evaluate attend.
  // Étape 99 : CodePanel s'abonne à l'avancement au montage. Un canal manquant ne donne aucune erreur
  // lisible — l'effet React plante, le composant ne se monte jamais, et le test expire au bout de 30 s
  // sans dire pourquoi (piège déjà vécu à l'étape 96). Le rappel est gardé pour que le test puisse
  // simuler de vrais messages d'avancement, comme le ferait le main process.
  onCodeGenProgress: (cb) => {
    window.__emitProgress = settled(cb)
    return () => {}
  },
  // Étape 286 : chaque action sur un fichier, pour que le test simule « Modifié index.html +500 −3 ».
  onCodeGenActivity: (cb) => {
    window.__emitActivity = settled(cb)
    return () => {}
  },
  // Étape 286 : la phrase de l'agent, écrite en direct dans la conversation.
  onCodeGenNarration: (cb) => {
    window.__emitNarration = settled(cb)
    return () => {}
  },
  // Étape 288 : le fichier que Jaris écrit en ce moment, et ses lignes (« Écrit index.html +20 lignes »).
  // Étape 562 : une commande de l'agent qui attend l'accord de Léo, et ses réponses.
  onCodeCommandRequest: (cb) => {
    window.__emitCommandRequest = settled(cb)
    return () => {}
  },
  answerCodeCommand: (id, answer) => {
    ;(window.__commandAnswers ??= []).push([id, answer])
  },
  onCodeGenLive: (cb) => {
    window.__emitLive = settled(cb)
    return () => {}
  },
  getGeneratedApps: () => Promise.resolve(window.__apps),
  // Les conversations du mode Code vivent dans code-conversations.json, tenu par le main : le faux main les garde
  // dans window.__codeFile, et __presetCodeFile simule le fichier retrouvé sur le disque après un redémarrage.
  loadCodeConversations: () => {
    window.__codeFile ??= window.__presetCodeFile ?? { repos: [], conversations: {} }
    return JSON.parse(JSON.stringify(window.__codeFile))
  },
  saveCodeConversation: (key, turns) => {
    if (turns) window.__codeFile.conversations[key] = JSON.parse(JSON.stringify(turns))
    else delete window.__codeFile.conversations[key]
    return Promise.resolve()
  },
  saveCodeRepos: (repos) => {
    window.__codeFile.repos = JSON.parse(JSON.stringify(repos))
    return Promise.resolve()
  },
  importCodeConversations: () => Promise.resolve(),
  // Étape 277 : le bouton GitHub du champ demande l'état de la connexion au montage (masqué si indisponible).
  githubStatus: () => Promise.resolve({ available: false, connected: false, login: null }),
  // __loadExtra / __genExtra : ce que le main ajoute à l'application (problèmes restants, réouverture), réglé par un test.
  loadGeneratedApp: (path) => Promise.resolve({ ...APP, ...(window.__loadExtra ?? {}), path }),
  // Génération pilotée par le test (étape 99) : elle reste EN COURS tant que le test ne la termine pas,
  // seule façon d'observer le bandeau d'avancement, qui n'existe que pendant ce temps-là.
  // Étape 560 : le 4e argument (dossier de l'application modifiée) est gardé pour être vérifié.
  generateApp: (description, currentHtml, imageBase64, appFolder) =>
    new Promise((resolve, reject) => {
      ;(window.__genCalls ??= []).push({ description, modifying: typeof currentHtml === 'string', appFolder: appFolder ?? null })
      window.__finishGen = () => resolve({ ...APP, ...(window.__genExtra ?? {}) })
      window.__failGen = (err) => reject(err)
    }),
  codeGenWriteNow: () => {
    window.__writeNow = (window.__writeNow ?? 0) + 1
  },
  cancelCodeGen: () => {
    window.__cancelled = true
    window.__failGen?.(new Error('aborted'))
  },
  openGeneratedApp: () => Promise.resolve(),
  getModelChoice: () => Promise.resolve({ selected: null, installed: [], autoModel: null }),
  setModelChoice: () => Promise.resolve(),
  pickImageFile: () => Promise.resolve(null),
  // Le vrai main process efface le dossier puis la liste est rechargée : simulé à l'identique ici, pour
  // que le test vérifie aussi que la liste affichée se met à jour après la suppression.
  deleteGeneratedApp: (path) => {
    window.__deleted.push(path)
    window.__apps = window.__apps.filter((app) => app.path !== path)
    return Promise.resolve()
  }
}

// Étape 285 : la même structure que App.tsx autour de l'écran — barre latérale qui accueille la liste par
// portail, barre de titre dont le titre est écrit par l'écran, bandeau éventuel, enveloppe KeepAlive —, pour
// mesurer la carte d'aperçu par rapport à la VRAIE barre de Jaris. Sans la barre latérale, la liste s'afficherait
// à gauche de l'écran et le bouton de la barre tomberait au-dessus d'elle, pas au-dessus de la conversation.
import { useState } from 'react'
import { ShellSlotsContext } from './src/lib/shellContext'

const shell = window.__shell
if (shell?.label) window.__apps[0].label = shell.label

function Shell() {
  const [newSlot, setNewSlot] = useState(null)
  const [recentsSlot, setRecentsSlot] = useState(null)
  const [titleSlot, setTitleSlot] = useState(null)
  return (
    <ShellSlotsContext.Provider value={{ newSlot, recentsSlot, titleSlot }}>
      <aside className="app-sidebar" style={{ width: 240, flex: '0 0 240px' }}>
        <div className="panel__new" ref={setNewSlot} />
        <div className="panel__list" ref={setRecentsSlot} />
      </aside>
      <main className="app-main">
        <header className="app-header">
          <button className="panel__icon-button shell-toggle" onClick={() => { window.__toggled = (window.__toggled ?? 0) + 1 }}>≡</button>
          <span className="app-header__title" ref={setTitleSlot} data-label="Code" />
        </header>
        {shell.banner && <div className="app__new-models"><p>Nouveau modèle disponible : qwen3.5:9b.</p><button>Fermer</button></div>}
        <div className="keep-alive" style={{ display: 'contents' }} aria-hidden="false">
          <Panel />
        </div>
      </main>
    </ShellSlotsContext.Provider>
  )
}

createRoot(document.getElementById('root')).render(shell ? <Shell /> : <Panel />)
`

let pageHtml = null
let outDir = null

function buildPage() {
  if (pageHtml) return pageHtml
  outDir = mkdtempSync(join(tmpdir(), 'jaris-code-ui-'))
  const bundlePath = join(outDir, 'bundle.js')

  // L'entrée est écrite DANS le projet (puis supprimée) : esbuild résout node_modules depuis son
  // emplacement. --jsx=automatic parce que le projet est en runtime JSX automatique (React 18).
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
    #root{height:100%;display:flex;}
    ${css}
  </style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

/** try/finally obligatoire : une assertion qui échoue laisserait sinon Chromium ouvert, et `node --test`
 *  ne se terminerait jamais — l'échec ne s'afficherait même pas. */
async function withPage(run, width = 1280) {
  const html = buildPage()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width, height: 860 })
    await page.setContent(html)
    await page.waitForSelector('.workspace__rail')
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

test('les applications déjà créées sont listées en colonne, avec des dates lisibles', options, async () => {
  await withPage(async (page) => {
    assert.equal(await page.locator('.workspace__list li').count(), 2)
    assert.match(await page.textContent('.workspace__new'), /Nouvelle application/i)

    const dates = await page.locator('.workspace__item-meta').allTextContents()
    assert.equal(dates.length, 2)
    // Plus d'horodatage à la seconde ("14/09/2026 15:11:52") : c'était plus long que le nom lui-même.
    for (const date of dates) assert.doesNotMatch(date, /\d{2}:\d{2}:\d{2}/)
    assert.match(dates[0], /Aujourd'hui/)
  })
})

// Étape 547 (audit, capture en 1280 px) : dans la colonne de conversation, le texte d'aide du champ vide passait à la
// ligne dans un champ d'une seule ligne — sa seconde moitié était coupée. Une ligne, terminée par « … ».
test('étape 547 : le texte d’aide du champ tient sur une ligne, sans être coupé en hauteur', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const field = await page.$eval('.code-chat .composer__input', (el) => {
      const placeholder = getComputedStyle(el, '::placeholder')
      return { wrap: placeholder.whiteSpace, ellipsis: getComputedStyle(el).textOverflow, lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)), text: el.placeholder.length }
    })
    assert.equal(field.wrap, 'nowrap')
    assert.equal(field.ellipsis, 'ellipsis')
    assert.equal(field.lines, 1)
    assert.ok(field.text > 30, 'le texte d’aide est bien long (cas de la capture)')
  })
})

test('conversation à gauche, aperçu à droite, champ de saisie en bas de la conversation (étape 282)', options, async () => {
  // Léo, capture de Claude à l'appui : « pour le code fais chat à gauche et aperçu à droite comme Claude et ChatGPT ».
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')

    const layout = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect()
      const chat = box('.code-chat')
      const preview = box('.code-preview')
      return {
        railLeftOfContent: box('.workspace__rail').right <= box('.workspace__main').left + 1,
        chatLeftOfPreview: chat.right <= preview.left + 1,
        sideBySide: Math.abs(chat.top - preview.top) < 2,
        iframeInPreview: document.querySelector('.code-preview').contains(document.querySelector('.code-panel__preview')),
        composerInChat: document.querySelector('.code-chat').lastElementChild.classList.contains('composer'),
        // Étape 427 (comme le Chat) : sans message, le champ est juste sous la phrase d'accueil, au milieu.
        composerUnderWelcome: Math.abs(box('.composer').top - box('.empty-state').bottom) < 40,
        previewWiderThanChat: preview.width > chat.width
      }
    })
    assert.deepEqual(layout, {
      railLeftOfContent: true,
      chatLeftOfPreview: true,
      sideBySide: true,
      iframeInPreview: true,
      composerInChat: true,
      composerUnderWelcome: true,
      previewWiderThanChat: true
    })
    // Dès la première demande, le champ redescend en bas de la conversation (étape 282).
    await startGeneration(page)
    const gap = await page.evaluate(() => document.querySelector('.code-chat').getBoundingClientRect().bottom - document.querySelector('.composer').getBoundingClientRect().bottom)
    assert.ok(Math.abs(gap) < 24, `champ en bas de la conversation (écart ${gap} px)`)
  })
})

test('la conversation garde les demandes ; la fin de la précédente y reste, sans ses boutons', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    assert.equal(await page.textContent('.code-chat__user'), 'une liste de courses')
    // La demande n'est plus en double : le champ est vidé dès l'envoi, comme ChatGPT.
    assert.equal(await page.inputValue('.composer__input'), '')
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.changes-card')
    // Deuxième demande : la fin de la première ne disparaît pas, elle reste dans la conversation.
    await page.fill('.composer textarea', 'ajoute un mode sombre')
    await page.click('.composer__send')
    await page.waitForSelector('.code-chat__live')
    const thread = await page.locator('.code-chat__thread > *').evaluateAll((nodes) => nodes.map((n) => n.className.split(' ')[0]))
    assert.deepEqual(thread.slice(0, 4), ['code-chat__user', 'code-chat__worked', 'changes-card', 'code-chat__user'])
    assert.match(await page.textContent('.code-chat__worked'), /^Travaillé pendant \d+ s$/)
    assert.equal(await page.locator('.changes-card__actions button').count(), 0, 'une carte ancienne garde ses boutons')
    // Étape 560 (Léo : « une conversation, a en fait 2 ») : la modification part avec le NOM du dossier de son
    // application (jamais un chemin), pour y rester ; une nouvelle application, sans.
    const calls = await page.evaluate(() => window.__genCalls)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].appFolder, null)
    assert.equal(calls[1].modifying, true)
    assert.equal(calls[1].appFolder, '2026-09-14-liste-de-courses')
  })
})

test('fenêtre étroite : l’aperçu passe au-dessus de la conversation, sans débordement', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const layout = await page.evaluate(() => {
      const chat = document.querySelector('.code-chat').getBoundingClientRect()
      const preview = document.querySelector('.code-preview').getBoundingClientRect()
      return { previewAbove: preview.bottom <= chat.top + 1, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    })
    assert.deepEqual(layout, { previewAbove: true, overflow: 0 })
  }, 760)
})

test('la poignée règle la taille de l’aperçu, sans jamais écraser une colonne (étape 283)', options, async () => {
  // Léo : « pouvoir régler la taille de l'aperçu ».
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const widths = () =>
      page.evaluate(() => ({
        chat: Math.round(document.querySelector('.code-chat').getBoundingClientRect().width),
        preview: Math.round(document.querySelector('.code-preview').getBoundingClientRect().width),
        split: Math.round(document.querySelector('.code-split').getBoundingClientRect().width)
      }))
    const handle = await page.locator('.code-split__handle').boundingBox()
    const y = handle.y + handle.height / 2
    const start = await widths()

    // Glisser de 200 px vers la droite, en passant AU-DESSUS de l'aperçu (une iframe avalerait les mouvements).
    await page.mouse.move(handle.x + handle.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(handle.x + 100, y, { steps: 5 })
    await page.mouse.move(handle.x + handle.width / 2 + 200, y, { steps: 5 })
    await page.mouse.up()
    const dragged = await widths()
    assert.ok(Math.abs(dragged.chat - (start.chat + 200)) <= 6, `conversation : ${start.chat} → ${dragged.chat}`)
    assert.ok(dragged.preview < start.preview - 150, 'l’aperçu n’a pas rétréci')

    // Tout à droite : l'aperçu garde 360 px. Tout à gauche : la conversation garde 300 px.
    let box = await page.locator('.code-split__handle').boundingBox()
    await page.mouse.move(box.x + box.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(2000, y, { steps: 4 })
    await page.mouse.up()
    assert.ok((await widths()).preview >= 355, `aperçu écrasé : ${(await widths()).preview}`)
    box = await page.locator('.code-split__handle').boundingBox()
    await page.mouse.move(box.x + box.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(0, y, { steps: 4 })
    await page.mouse.up()
    assert.ok((await widths()).chat >= 299, `conversation écrasée : ${(await widths()).chat}`)

    // Clavier : flèche droite = 24 px de plus.
    const before = (await widths()).chat
    await page.focus('.code-split__handle')
    await page.keyboard.press('ArrowRight')
    assert.equal((await widths()).chat, before + 24)

    // Double-clic : retour à la taille d'origine.
    box = await page.locator('.code-split__handle').boundingBox()
    await page.mouse.dblclick(box.x + box.width / 2, y)
    assert.equal((await widths()).chat, start.chat)

    // Largeur maximale choisie sur une grande fenêtre, puis fenêtre réduite : l'aperçu garde quand même 360 px.
    await page.setViewportSize({ width: 1600, height: 860 })
    box = await page.locator('.code-split__handle').boundingBox()
    await page.mouse.move(box.x + box.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(2000, y, { steps: 4 })
    await page.mouse.up()
    await page.setViewportSize({ width: 1280, height: 860 })
    assert.ok((await widths()).preview >= 355, `aperçu écrasé après réduction : ${(await widths()).preview}`)
  })
})

test('la taille choisie est retenue d’une ouverture à l’autre ; pas de poignée en fenêtre étroite', options, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 860 })
    // Servie depuis une vraie adresse : sur about:blank, le stockage du navigateur est refusé.
    await page.route('http://localhost/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: buildPage() }))
    await page.goto('http://localhost/')
    await page.click('.workspace__item')
    await page.waitForSelector('.code-split__handle')
    await page.focus('.code-split__handle')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    const chosen = await page.evaluate(() => Math.round(document.querySelector('.code-chat').getBoundingClientRect().width))
    await page.reload()
    // Étape 606 : sans application ouverte, la taille retenue ne rétrécit pas la conversation, seule à l'écran.
    await page.waitForSelector('.code-split--solo')
    assert.ok(await page.evaluate(() => document.querySelector('.code-split').getBoundingClientRect().width - document.querySelector('.code-chat').getBoundingClientRect().width <= 2))
    await page.click('.workspace__item')
    await page.waitForSelector('.code-split__handle')
    assert.equal(await page.evaluate(() => Math.round(document.querySelector('.code-chat').getBoundingClientRect().width)), chosen)

    await page.setViewportSize({ width: 760, height: 860 })
    await page.waitForSelector('.code-panel__preview')
    assert.equal(await page.isVisible('.code-split__handle'), false)
  } finally {
    await browser.close()
  }
})

test('supprimer demande confirmation, puis retire vraiment la ligne', options, async () => {
  await withPage(async (page) => {
    assert.equal(await page.locator('.workspace__list li').count(), 2)

    // Un simple clic sur la corbeille ne supprime RIEN : effacer un dossier est définitif.
    await page.click('.workspace__list li:first-child .workspace__delete')
    await page.waitForSelector('.workspace__confirm')
    assert.match(await page.textContent('.workspace__confirm span'), /liste de courses/)
    assert.deepEqual(await page.evaluate(() => window.__deleted), [])

    // Annuler laisse la ligne intacte.
    await page.click('.workspace__confirm-no')
    assert.equal(await page.locator('.workspace__confirm').count(), 0)
    assert.equal(await page.locator('.workspace__list li').count(), 2)
    assert.deepEqual(await page.evaluate(() => window.__deleted), [])

    // Confirmer supprime, et la liste affichée se met à jour.
    await page.click('.workspace__list li:first-child .workspace__delete')
    await page.click('.workspace__confirm-yes')
    await page.waitForFunction(() => document.querySelectorAll('.workspace__list li').length === 1)
    assert.deepEqual(await page.evaluate(() => window.__deleted), ['C:/apps/liste'])
    assert.match(await page.textContent('.workspace__list li'), /jeu snake/)
  })
})

// Jusqu'à la version 0.49.1 : « Supprimer liste de courses » (ordre des mots imposé, pas traduisible), et une liste de
// projets vide disait « Aucune conversation pour l'instant. » sous « Projets / Nouvelle application ».
test('la corbeille nomme l’action et le projet par le catalogue ; sans projet, la liste parle de projets', options, async () => {
  await withPage(async (page) => {
    const trash = page.locator('.workspace__list li:first-child .workspace__delete')
    assert.equal(await trash.getAttribute('aria-label'), 'Supprimer\u00a0: «\u00a0liste de courses\u00a0»')
    assert.equal(await trash.getAttribute('title'), 'Supprimer\u00a0: «\u00a0liste de courses\u00a0»')
    for (let left = 2; left > 0; left--) {
      await page.click('.workspace__list li:first-child .workspace__delete')
      await page.click('.workspace__confirm-yes')
      await page.waitForFunction((n) => document.querySelectorAll('.workspace__list li').length === n - 1, left)
    }
    assert.equal(await page.textContent('.workspace__empty'), "Aucun projet pour l'instant.")
  })
})

test("la corbeille d'une ligne n'ouvre jamais l'application par erreur", options, async () => {
  await withPage(async (page) => {
    // Les deux boutons sont dans la MÊME ligne : un clic sur la corbeille ne doit pas déclencher l'ouverture
    // (ce qui arriverait si la corbeille était imbriquée dans le bouton d'ouverture).
    await page.click('.workspace__list li:first-child .workspace__delete')
    assert.equal(await page.locator('.code-panel__preview').count(), 0)
  })
})

// Étape 606 : tant qu'il n'y a rien à montrer, un aperçu vide occupait la moitié de l'écran.
for (const width of [1280, 760]) {
  test(`accueil sans application : la conversation prend toute la largeur, l’aperçu arrive avec la première application (${width} px)`, options, async () => {
    await withPage(async (page) => {
      await page.waitForSelector('.home-ideas__idea')
      const home = await page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect()
        const [split, chat, field, ideas] = ['.code-split', '.code-chat', '.composer', '.home-ideas'].map(box)
        const middle = (r) => (r.left + r.right) / 2
        return {
          full: Math.abs(chat.width - split.width) <= 2,
          previewShown: document.querySelector('.code-preview').getBoundingClientRect().width > 0,
          handleShown: (document.querySelector('.code-split__handle')?.getBoundingClientRect().width ?? 0) > 0,
          centered: Math.abs(middle(field) - middle(split)) <= 2,
          fieldWidth: field.width,
          ideasUnder: ideas.top >= field.bottom && ideas.bottom <= window.innerHeight,
          overflow: document.documentElement.scrollWidth > window.innerWidth
        }
      })
      assert.deepEqual({ ...home, fieldWidth: undefined }, { full: true, previewShown: false, handleShown: false, centered: true, fieldWidth: undefined, ideasUnder: true, overflow: false })
      assert.ok(home.fieldWidth <= 800, `champ de ${home.fieldWidth} px`)
      // Une idée remplit le champ, sans rien créer.
      await page.locator('.home-ideas__idea').nth(2).click()
      assert.equal(await page.inputValue('.composer textarea'), 'Un minuteur pour la cuisine')
      // Une application ouverte : l'aperçu revient à côté de la conversation (au-dessus en fenêtre étroite), les idées partent.
      await page.click('.workspace__item')
      await page.waitForSelector('.code-panel__preview')
      assert.equal(await page.locator('.home-ideas').count(), 0)
      assert.equal(await page.isVisible('.code-preview'), true)
      assert.equal(await page.locator('.code-split--solo').count(), 0)
    }, width)
  })
}

test('cliquer une application de la liste la rouvre', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    // La liste reste visible à gauche pendant qu'on regarde l'application (contrairement à l'étape 94, où
    // elle disparaissait dès qu'une application était chargée), et la ligne ouverte est signalée.
    assert.equal(await page.locator('.workspace__item--active').count(), 1)
  })
})

for (const width of [1280, 760]) {
  test(`titre, onglets et actions tiennent sur UNE seule barre, en haut de la carte (${width}px)`, options, async () => {
    await withPage(async (page) => {
      await page.click('.workspace__item')
      await page.waitForSelector('.code-panel__preview')

      const layout = await page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect()
        const head = box('.code-preview__head')
        const title = box('.code-preview__title')
        const tabs = box('.code-panel__view-tabs')
        const tools = box('.code-preview__tools')
        const preview = box('.code-panel__preview')
        const inHead = (r) => r.top >= head.top - 1 && r.bottom <= head.bottom + 1
        return {
          title: document.querySelector('.code-preview__title').textContent,
          allInHead: inHead(title) && inHead(tabs) && inHead(tools),
          headInsideCard: document.querySelector('.code-preview__card').contains(document.querySelector('.code-preview__head')),
          // Le nom à gauche, les commandes à droite, comme la barre des aperçus de Claude.
          titleLeftOfTabs: title.right <= tabs.left,
          toolsAtRightEdge: Math.abs(box('.code-preview__card').right - tools.right) < 16,
          headAbovePreview: head.bottom <= preview.top + 1,
          horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          previewHeight: Math.round(preview.height)
        }
      })

      assert.equal(layout.title, 'liste de courses', 'le titre de la carte ne nomme pas l’application ouverte')
      assert.equal(layout.allInHead, true, 'le titre, les onglets et les actions ne sont plus sur la même barre')
      assert.equal(layout.headInsideCard, true, 'la barre flotte hors de la carte')
      assert.equal(layout.titleLeftOfTabs, true)
      assert.equal(layout.toolsAtRightEdge, true, 'les commandes ne sont pas collées à droite')
      assert.equal(layout.headAbovePreview, true)
      assert.equal(layout.horizontalOverflow, 0, 'la barre déborde en largeur')
      // L'aperçu doit rester le plus gros élément de l'écran, pas être écrasé par ses commandes.
      assert.ok(layout.previewHeight > 400, `aperçu écrasé : ${layout.previewHeight}px`)
    }, width)
  })
}

test('l’aperçu est une carte encadrée, sans second cadre autour de l’application (étape 284)', options, async () => {
  // Léo, capture de Claude à l'appui : « fais exactement comme ça avec un contour ».
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const card = await page.evaluate(() => {
      const el = document.querySelector('.code-preview__card')
      const style = getComputedStyle(el)
      const frame = document.querySelector('.code-panel__preview')
      const cardBox = el.getBoundingClientRect()
      const frameBox = frame.getBoundingClientRect()
      const preview = document.querySelector('.code-preview').getBoundingClientRect()
      return {
        border: style.borderTopWidth + ' ' + style.borderTopStyle,
        borderVisible: style.borderTopColor !== 'rgba(0, 0, 0, 0)',
        radius: parseFloat(style.borderTopLeftRadius),
        clipsCorners: style.overflow === 'hidden',
        background: style.backgroundColor,
        // Détachée du bord de la zone, comme chez Claude (pas collée au bord de la fenêtre).
        inset: Math.round(cardBox.top - preview.top),
        frameBorder: getComputedStyle(frame).borderTopWidth,
        // L'application va jusqu'aux bords de la carte (à 1 px de contour près).
        frameFlush: Math.abs(frameBox.left - cardBox.left) <= 1.5 && Math.abs(frameBox.right - cardBox.right) <= 1.5
      }
    })
    assert.equal(card.border, '1px solid')
    assert.equal(card.borderVisible, true)
    assert.ok(card.radius >= 8, `coins : ${card.radius}px`)
    assert.equal(card.clipsCorners, true, 'l’aperçu dépasserait des coins arrondis')
    assert.notEqual(card.background, 'rgba(0, 0, 0, 0)', 'carte sans fond')
    assert.ok(card.inset >= 4, `carte collée au bord : ${card.inset}px`)
    assert.equal(card.frameBorder, '0px', 'un second cadre entoure encore l’application')
    assert.equal(card.frameFlush, true)
  })
})

test('« Agrandir » replie la conversation ; le même bouton ou Échap la ramènent (étape 284)', options, async () => {
  // Léo : « pouvoir mettre en grand l'aperçu ».
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const state = () =>
      page.evaluate(() => ({
        chat: getComputedStyle(document.querySelector('.code-chat')).display !== 'none',
        handle: getComputedStyle(document.querySelector('.code-split__handle')).display !== 'none',
        previewWidth: Math.round(document.querySelector('.code-preview').getBoundingClientRect().width),
        splitWidth: Math.round(document.querySelector('.code-split').getBoundingClientRect().width),
        pressed: document.querySelector('.code-preview__expand').getAttribute('aria-pressed'),
        label: document.querySelector('.code-preview__expand').getAttribute('aria-label')
      }))
    const normal = await state()
    assert.equal(normal.chat, true)
    assert.equal(normal.label, "Agrandir l'aperçu")

    await page.click('.code-preview__expand')
    const big = await state()
    assert.equal(big.chat, false, 'la conversation reste affichée')
    assert.equal(big.handle, false, 'la poignée reste affichée sans rien à régler')
    assert.equal(big.previewWidth, big.splitWidth, 'l’aperçu ne prend pas toute la largeur')
    assert.equal(big.pressed, 'true')
    assert.equal(big.label, "Réduire l'aperçu")

    await page.click('.code-preview__expand')
    assert.deepEqual(await state(), normal)

    await page.click('.code-preview__expand')
    await page.keyboard.press('Escape')
    assert.deepEqual(await state(), normal, 'Échap ne ramène pas la conversation')
  })
})

test('aperçu agrandi : une génération en cours reste visible, et « Nouvelle application » ramène la conversation', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    await startGeneration(page)
    await page.click('.code-preview__expand')
    // La ligne en direct est dans la conversation, repliée : la barre de la carte prend le relais (étape 288 : ce
    // que Jaris fait, pas un numéro d'étape).
    assert.equal(await page.textContent('.code-preview__busy'), 'Prépare sa réponse…')
    await page.evaluate(() => window.__emitLive({ kind: 'write', path: 'index.html', lines: 20 }))
    assert.equal(await page.textContent('.code-preview__busy'), 'Écrit index.html +20 lignes')
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.code-chat__worked', { state: 'attached' })
    assert.equal(await page.locator('.code-preview__busy').count(), 0)

    // Plus rien à montrer : la conversation revient d'elle-même, sinon elle resterait repliée sans bouton pour la
    // faire revenir (la carte vide n'a pas de bouton « Agrandir »).
    await page.click('.workspace__new')
    await page.waitForSelector('.code-preview--empty', { state: 'attached' })
    await page.waitForSelector('.code-chat', { state: 'visible' })
    assert.equal(await page.isVisible('.code-chat'), true)
    assert.equal(await page.locator('.code-preview__expand').count(), 0)
  })
})

test('la poignée est une petite pastille centrée, plus un filet sur toute la hauteur (étape 284)', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const grip = await page.evaluate(() => {
      const handle = document.querySelector('.code-split__handle')
      const box = handle.getBoundingClientRect()
      const before = getComputedStyle(handle, '::before')
      return { handleHeight: box.height, gripHeight: parseFloat(before.height), top: before.top, radius: parseFloat(before.borderTopLeftRadius) }
    })
    assert.ok(grip.gripHeight <= 48, `pastille de ${grip.gripHeight}px`)
    assert.ok(grip.gripHeight < grip.handleHeight / 4, 'encore un filet sur toute la hauteur')
    assert.equal(grip.top, `${grip.handleHeight / 2}px`, 'pastille pas centrée verticalement')
    assert.ok(grip.radius >= 2, 'pastille sans bouts arrondis')

    // Au survol, elle grandit un peu pour montrer qu'elle s'attrape, sans redevenir un filet.
    const handle = await page.locator('.code-split__handle').boundingBox()
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.waitForTimeout(250)
    const hovered = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.code-split__handle'), '::before').height))
    assert.ok(hovered > grip.gripHeight && hovered <= 48, `pastille survolée : ${hovered}px`)
  })
})

/** Ouvre l'écran Code DANS une barre de titre comme celle de Jaris (étape 285), puis l'application de la liste. */
async function withShell(run, { width = 1640, label = null, banner = false } = {}) {
  const html = buildPage().replace('<div id="root">', `<script>window.__shell = ${JSON.stringify({ label, banner })}</script><div id="root">`)
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width, height: 860 })
    await page.setContent(html)
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    await run(page)
  } finally {
    await browser.close()
  }
}

const shellLayout = (page) =>
  page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect()
    const main = box('.app-main')
    const header = box('.app-header')
    const banner = document.querySelector('.app__new-models')
    return {
      cardTop: Math.round(box('.code-preview__card').top - main.top),
      cardLeft: Math.round(box('.code-preview__card').left),
      headerBottom: Math.round(header.bottom - main.top),
      bannerBottom: banner ? Math.round(banner.getBoundingClientRect().bottom - main.top) : null,
      threadTop: Math.round(box('.code-chat__thread').top - main.top),
      titleRight: Math.round(box('.app-header__title').right)
    }
  })

test('la carte monte jusqu’en haut, à côté de la barre de titre de Jaris (étape 285)', options, async () => {
  // Léo, capture à l'appui : « trop gros espace » au-dessus de la carte — la barre « Code » prenait toute la largeur.
  await withShell(async (page) => {
    const layout = await shellLayout(page)
    assert.ok(layout.cardTop <= 12, `carte à ${layout.cardTop}px du haut (barre de ${layout.headerBottom}px)`)
    // La conversation, elle, reste sous la barre : son titre ne passe pas sur le premier message.
    assert.ok(layout.threadTop >= layout.headerBottom, `conversation à ${layout.threadTop}px, sous une barre de ${layout.headerBottom}px`)

    // La zone qui remonte laisse passer les clics : le bouton de la barre (rouvrir la liste) reste cliquable.
    const toggle = await page.locator('.shell-toggle').boundingBox()
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [toggle.x + toggle.width / 2, toggle.y + toggle.height / 2])
    assert.match(String(hit), /shell-toggle/, `le clic tombe sur « ${hit} » au lieu du bouton de la barre`)
    await page.click('.shell-toggle')
    assert.equal(await page.evaluate(() => window.__toggled), 1)

    // À l'inverse, la barre de Jaris ne recouvre pas les boutons de la carte, qui sont à sa hauteur.
    const expand = await page.locator('.code-preview__expand').boundingBox()
    const expandHit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.className, [expand.x + expand.width / 2, expand.y + expand.height / 2])
    assert.match(String(expandHit), /code-preview__expand/, `le clic tombe sur « ${expandHit} » au lieu de « Agrandir »`)

    // Et le reste fonctionne toujours : le champ se remplit, la poignée se règle au clavier.
    await page.fill('.composer__input', 'Un minuteur Pomodoro')
    assert.notEqual(await page.inputValue('.composer__input'), '')
    const before = await page.evaluate(() => Math.round(document.querySelector('.code-chat').getBoundingClientRect().width))
    await page.focus('.code-split__handle')
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.evaluate(() => Math.round(document.querySelector('.code-chat').getBoundingClientRect().width)), before + 24)
  })
})

test('un long titre de barre ne passe jamais sous la carte', options, async () => {
  await withShell(
    async (page) => {
      const layout = await shellLayout(page)
      assert.ok(layout.titleRight <= layout.cardLeft, `titre jusqu'à ${layout.titleRight}px, carte à ${layout.cardLeft}px`)
    },
    { label: 'un convertisseur de devises avec graphique historique et alertes de seuil par courriel' }
  )
})

test('la carte reste SOUS la barre : aperçu agrandi, bandeau affiché, fenêtre étroite', options, async () => {
  // Agrandie, elle recouvrirait toute la barre, bouton de la liste compris.
  await withShell(async (page) => {
    await page.click('.code-preview__expand')
    const layout = await shellLayout(page)
    assert.ok(layout.cardTop >= layout.headerBottom, `agrandie : carte à ${layout.cardTop}px, barre jusqu'à ${layout.headerBottom}px`)
  })
  // Un bandeau (nouveau modèle, mise à jour) sous la barre ne doit pas être recouvert.
  await withShell(
    async (page) => {
      const layout = await shellLayout(page)
      assert.ok(layout.cardTop >= layout.bannerBottom, `carte à ${layout.cardTop}px sur un bandeau qui finit à ${layout.bannerBottom}px`)
    },
    { banner: true }
  )
  // Colonnes l'une sur l'autre : l'aperçu prend toute la largeur, il recouvrirait la barre entière.
  await withShell(
    async (page) => {
      const layout = await shellLayout(page)
      assert.ok(layout.cardTop >= layout.headerBottom, `étroite : carte à ${layout.cardTop}px, barre jusqu'à ${layout.headerBottom}px`)
    },
    { width: 1000 }
  )
})

/** Lance une génération et attend que la ligne « en direct » apparaisse (étape 288 : plus de bandeau). */
async function startGeneration(page) {
  await page.fill('.composer__input', 'une liste de courses')
  await page.click('.composer__send')
  await page.waitForSelector('.code-chat__live')
}

/** La ligne en direct, morceau par morceau (les espaces sont faits en CSS, par `gap`). */
const liveText = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.code-chat__live > span:not(.code-chat__live-dot)')].map((part) => part.textContent).join(' '))

test("pendant une génération, l'écran dit ce que Jaris écrit, en direct (étape 288)", options, async () => {
  // Léo, sur le bandeau « Étape 3 · Travail sur … · 2 min 52 · 1696 caractères écrits [Arrêter] » : « enlève ça […]
  // on s'en fout, mais mets ce qu'il fait en direct, par exemple code index.html plus 20 lignes ». Avant l'étape 99,
  // rien ne bougeait du tout ; l'étape 99 avait un bandeau à part ; maintenant c'est UNE ligne de la conversation.
  await withPage(async (page) => {
    await startGeneration(page)
    assert.equal(await liveText(page), 'Prépare sa réponse…')

    await page.evaluate(() => window.__emitLive({ kind: 'write', path: 'index.html', lines: 20 }))
    assert.equal(await liveText(page), 'Écrit index.html +20 lignes')
    await page.evaluate(() => window.__emitLive({ kind: 'write', path: 'index.html', lines: 87 }))
    assert.equal(await liveText(page), 'Écrit index.html +87 lignes')

    // Plus de numéro d'étape ni de compte de caractères, et plus de bandeau du tout.
    await page.evaluate(() =>
      window.__emitProgress({ label: "Écriture de l'application", stepIndex: 1, stepCount: 2, charsWritten: 4210, thinking: false, idleMs: 0, phase: 'writing' })
    )
    const panel = await page.textContent('.code-chat')
    assert.doesNotMatch(panel, /Étape \d|caractères écrits/)
    assert.equal(await page.locator('.code-panel__live').count(), 0, 'le bandeau est revenu')

    // Un silence prolongé est DIT, au lieu de laisser une ligne immobile sans explication.
    await page.evaluate(() =>
      window.__emitProgress({ label: "Écriture de l'application", stepIndex: 1, stepCount: 2, charsWritten: 4210, thinking: false, idleMs: 45_000, phase: 'writing' })
    )
    assert.match(await liveText(page), /rien reçu du modèle depuis 45 s/)

    // Fichier fini : retour à « il réfléchit », jamais un fichier figé qui n'est plus en cours.
    await page.evaluate(() => window.__emitLive(null))
    assert.match(await liveText(page), /^Écrit…/)

    // C'est la dernière ligne de la conversation, juste au-dessus du champ.
    assert.equal(await page.evaluate(() => document.querySelector('.code-chat__thread').lastElementChild.classList.contains('code-chat__live')), true)
  })
})

// Étape 325 : pour une nouvelle application, « Écrit index.html » s'affichait figé dès le début de chaque étape, avant
// même que le modèle soit chargé — « Charge le modèle… », « Réfléchit… » et leur durée (étape 291) ne se voyaient jamais.
test('avant son premier mot, la ligne dit que le modèle se charge ou réfléchit, avec la durée (étape 325)', options, async () => {
  const step = { label: "Écriture de l'application", stepIndex: 1, stepCount: 2, charsWritten: 0, thinking: true }
  await withPage(async (page) => {
    await startGeneration(page)
    // Un fichier annoncé sans aucune ligne pendant le chargement : c'est la phase réelle qui s'affiche.
    await page.evaluate(() => window.__emitLive({ kind: 'write', path: 'index.html', lines: 0 }))
    await page.evaluate((s) => window.__emitProgress({ ...s, idleMs: 45_000, elapsedMs: 45_000, phase: 'loading' }), step)
    assert.equal(await liveText(page), 'Charge le modèle… · 45 s')
    // Pendant la réflexion, la durée compte depuis le début de l'appel, pas depuis le dernier fragment de réflexion.
    await page.evaluate((s) => window.__emitProgress({ ...s, idleMs: 2_000, elapsedMs: 72_000, phase: 'thinking' }), step)
    assert.equal(await liveText(page), 'Réfléchit… · 1 min 12')
    // Dès la première ligne : le fichier et ses lignes, sans durée.
    await page.evaluate((s) => window.__emitProgress({ ...s, thinking: false, charsWritten: 120, idleMs: 0, elapsedMs: 80_000, phase: 'writing' }), step)
    await page.evaluate(() => window.__emitLive({ kind: 'write', path: 'index.html', lines: 3 }))
    assert.equal(await liveText(page), 'Écrit index.html +3 lignes')
  })
})

// Étape 326 (Léo : 35 min de « Réfléchit… » sans rien voir bouger, avec un gros modèle en réflexion « Extra ») : une
// petite flèche à côté de « Réfléchit… » déplie ce que le modèle pense, au fil de l'eau, comme Claude ou ChatGPT.
test('pendant qu’il réfléchit, une flèche montre sa réflexion en direct, repliée par défaut (étape 326)', options, async () => {
  const step = { label: "Écriture de l'application", stepIndex: 1, stepCount: 2, charsWritten: 0, thinking: true, idleMs: 1_000 }
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate((s) => window.__emitProgress({ ...s, elapsedMs: 5_000, phase: 'thinking', thinkingText: 'Le joueur contrôle un serpent' }), step)
    assert.equal(await page.$$eval('.code-chat__thinking-toggle', (nodes) => nodes.length), 1, 'pas de flèche pour voir sa réflexion')
    assert.equal(await page.$$eval('.code-chat__thinking', (nodes) => nodes.length), 0, 'la réflexion doit être repliée par défaut')
    assert.equal(await liveText(page), 'Réfléchit…', 'la flèche ne change pas le texte de la ligne')
    const toggle = await page.$eval('.code-chat__thinking-toggle', (node) => {
      const style = getComputedStyle(node)
      return { cursor: style.cursor, border: style.borderTopStyle, expanded: node.getAttribute('aria-expanded') }
    })
    assert.deepEqual(toggle, { cursor: 'pointer', border: 'none', expanded: 'false' }, 'la flèche doit être habillée par le CSS de Jaris')

    await page.click('.code-chat__thinking-toggle')
    await page.waitForSelector('.code-chat__thinking')
    assert.equal(await page.$eval('.code-chat__thinking', (node) => node.textContent), 'Le joueur contrôle un serpent')
    // Elle suit ce qu'il pense, au fil de l'eau.
    await page.evaluate((s) => window.__emitProgress({ ...s, elapsedMs: 6_000, phase: 'thinking', thinkingText: 'Le joueur contrôle un serpent en 3D.' }), step)
    await page.waitForFunction(() => document.querySelector('.code-chat__thinking')?.textContent.endsWith('en 3D.'))
    const box = await page.$eval('.code-chat__thinking', (node) => ({ maxHeight: getComputedStyle(node).maxHeight, overflow: getComputedStyle(node).overflowY }))
    assert.deepEqual(box, { maxHeight: '220px', overflow: 'auto' })

    // Dès qu'il écrit, plus de réflexion : la ligne dit le fichier en cours.
    await page.evaluate((s) => window.__emitProgress({ ...s, thinking: false, charsWritten: 80, elapsedMs: 8_000, phase: 'writing' }), step)
    await page.evaluate(() => window.__emitLive({ kind: 'write', path: 'index.html', lines: 2 }))
    await page.waitForFunction(() => !document.querySelector('.code-chat__thinking') && !document.querySelector('.code-chat__thinking-toggle'))
  })
})

test('aperçu agrandi : la barre de la carte dit aussi depuis combien de temps le modèle se charge (étape 325)', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    await startGeneration(page)
    await page.click('.code-preview__expand')
    await page.evaluate(() =>
      window.__emitProgress({ label: "Modification de l'application", stepIndex: 1, stepCount: 2, charsWritten: 0, thinking: true, idleMs: 45_000, elapsedMs: 45_000, phase: 'loading' })
    )
    assert.equal(await page.textContent('.code-preview__busy'), 'Charge le modèle… · 45 s')
  })
})

test("on arrête par le bouton du champ, comme dans le Chat — sans erreur rouge (étape 288)", options, async () => {
  // Léo : « enlève ça [Arrêter], on peut [arrêter] comme dans le chat ».
  await withPage(async (page) => {
    await startGeneration(page)
    assert.equal(await page.locator('.code-panel__live-stop').count(), 0, 'le bouton « Arrêter » à part est revenu')

    // Le nom de classe présent dans le JSX ne prouve pas que le CSS s'y applique (piège du bouton resté gris,
    // étape 97) : le bouton du champ est mesuré, il doit être visible et rond comme celui du Chat.
    const button = await page.evaluate(() => {
      const node = document.querySelector('.composer__send--stop')
      const box = node.getBoundingClientRect()
      return { label: node.getAttribute('aria-label'), radius: getComputedStyle(node).borderTopLeftRadius, visible: box.width > 20 && box.height > 20 }
    })
    assert.deepEqual(button, { label: 'Arrêter', radius: '50%', visible: true })

    await page.click('.composer__send--stop')
    assert.equal(await page.evaluate(() => window.__cancelled), true)

    // L'arrêt est une décision de l'utilisateur, pas une panne : il s'annonce à la place de la ligne en direct,
    // jamais en rouge.
    await page.waitForSelector('.code-chat__worked--stopped')
    assert.match(await page.textContent('.code-chat__worked'), /^Arrêté après \d+ s$/)
    assert.equal(await page.locator('.code-panel__error').count(), 0)
    assert.equal(await page.locator('.code-chat__live').count(), 0)
    // Rien de livré : aucune carte de fichiers, et pas la couleur de succès.
    assert.equal(await page.locator('.changes-card').count(), 0)
    const stopped = await page.evaluate(() => getComputedStyle(document.querySelector('.code-chat__worked')).color)
    assert.doesNotMatch(stopped, /49, 255, 176/)
  })
})

test('une génération terminée finit comme ChatGPT : la durée, puis la carte du fichier écrit (étape 290)', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.changes-card')
    assert.match(await page.textContent('.code-chat__worked'), /^Travaillé pendant \d+ s$/)
    assert.equal(await page.locator('.code-chat__live').count(), 0)
    assert.equal(await page.locator('.code-panel__done').count(), 0, 'le bandeau vert est revenu')
    const card = await page.evaluate(() => ({
      title: document.querySelector('.changes-card__summary strong').textContent,
      file: document.querySelector('.changes-card__name').textContent,
      buttons: [...document.querySelectorAll('.changes-card__actions button')].map((b) => b.textContent)
    }))
    // Une application générée n'a rien à « annuler » sur GitHub : seul « Afficher le code ».
    assert.deepEqual(card, { title: '1 fichier modifié', file: 'index.html', buttons: ['Afficher le code'] })
    await page.click('.changes-card__show')
    await page.waitForSelector('.code-browser__code')
    assert.match(await page.textContent('.code-browser__code'), /Ma liste/)
  })
})

test('« aperçu et code dans code » : un œil et des chevrons, puis la liste des fichiers et le fichier numéroté (étape 327)', options, async () => {
  // Léo, capture d'un autre outil à l'appui : « avoir apercu et code dans code ».
  await withPage(async (page) => {
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__preview')
    const toggle = await page.evaluate(() =>
      [...document.querySelectorAll('.code-panel__view-tab--icon')].map((button) => ({
        label: button.getAttribute('aria-label'),
        pressed: button.getAttribute('aria-pressed'),
        icon: button.querySelector('svg') !== null,
        text: button.textContent.trim()
      }))
    )
    assert.deepEqual(toggle, [
      { label: 'Aperçu', pressed: 'true', icon: true, text: '' },
      { label: 'Code', pressed: 'false', icon: true, text: '' }
    ])

    await page.click('.code-preview__code-tab')
    await page.waitForSelector('.code-browser__code')
    assert.equal(await page.locator('.code-panel__preview').count(), 0)
    assert.equal(await page.getAttribute('.code-preview__code-tab', 'aria-pressed'), 'true')
    // Une application générée n'a qu'un fichier : il est dans la liste, ouvert dans un onglet, avec ses numéros de ligne.
    assert.deepEqual(await page.$$eval('.code-browser__file .code-browser__name', (rows) => rows.map((row) => row.textContent)), ['index.html'])
    assert.equal(await page.textContent('.code-browser__tab--active .code-browser__tab-name'), 'index.html')
    assert.equal(await page.textContent('.code-browser__code'), APP_HTML)
    assert.equal(await page.textContent('.code-browser__gutter'), '1')

    // Les numéros restent à leur place, à gauche du code, dans la même carte, sans déborder de la fenêtre.
    const layout = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect()
      const gutter = box('.code-browser__gutter')
      const code = box('.code-browser__code')
      return {
        gutterLeftOfCode: gutter.right <= code.left + 1,
        sameTop: Math.abs(gutter.top - code.top) < 1,
        inCard: document.querySelector('.code-preview__card').contains(document.querySelector('.code-browser')),
        mono: getComputedStyle(document.querySelector('.code-browser__code')).fontFamily.includes('Mono'),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      }
    })
    assert.deepEqual(layout, { gutterLeftOfCode: true, sameTop: true, inCard: true, mono: true, overflow: 0 })

    // Le pied « aperçu isolé » ne concerne que l'aperçu.
    assert.equal(await page.locator('.code-preview__foot').count(), 0)
    await page.click('.code-preview__preview-tab')
    await page.waitForSelector('.code-panel__preview')
    assert.equal(await page.locator('.code-browser').count(), 0)
  })
})

test("pendant une génération, UN SEUL cadre : les remarques vont dans la conversation, sans cadre (étape 286)", options, async () => {
  // Léo : "c'est bizarre il y a étape 2 etc. plus un autre rectangle" (étape 101), puis « enlève l'autre carré »
  // (étape 286) : le journal à part n'existe plus du tout.
  await withPage(async (page) => {
    await startGeneration(page)
    assert.equal(await page.locator('.code-chat__live').count(), 1)
    assert.equal(await page.locator('.code-panel__live').count(), 0, 'le bandeau à part est revenu')
    assert.equal(await page.locator('.code-panel__status').count(), 0, 'un second cadre (vide) est affiché')

    await page.evaluate(() => window.__status('2 problème(s) trouvé(s) dans le code, corrigé(s) automatiquement.'))
    assert.equal(await page.locator('.code-panel__status').count(), 0, 'le journal à part est revenu')
    assert.match(await page.textContent('.code-chat__thread .code-chat__note'), /2 problème\(s\) trouvé\(s\)/)
    // Une remarque n'a ni cadre ni fond : c'est du texte de la conversation.
    const note = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.code-chat__note'))
      return { border: style.borderTopWidth, background: style.backgroundColor }
    })
    assert.deepEqual(note, { border: '0px', background: 'rgba(0, 0, 0, 0)' })

    // Le téléchargement d'un modèle avance sur UNE ligne, pas une ligne par pourcentage.
    await page.evaluate(() => {
      window.__status('Téléchargement de qwen3.8:27b… 12%')
      window.__status('Téléchargement de qwen3.8:27b… 13%')
      window.__status('Téléchargement de qwen3.8:27b… 57%')
    })
    const notes = await page.locator('.code-chat__note').allTextContents()
    assert.deepEqual(notes.slice(1), ['Téléchargement de qwen3.8:27b… 57%'])
  })
})

test('« Modifié index.html +500 −3 » : chaque action est une ligne de la conversation (étape 286)', options, async () => {
  // Léo : « mets les trucs qu'il est en train de faire, par exemple ajouter plus 500 lignes de code dans index ».
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate(() => {
      window.__emitActivity({ kind: 'read', path: 'index.html' })
      window.__emitActivity({ kind: 'read', path: 'style.css' })
      window.__emitActivity({ kind: 'read', path: 'index.html' })
      window.__emitActivity({ kind: 'edit', path: 'index.html', added: 500, removed: 3 })
      window.__emitActivity({ kind: 'create', path: 'jeu.js', added: 80, removed: 0 })
    })
    await settle(page)
    const rows = await page.locator('.code-chat__activity:not(.code-chat__live)').evaluateAll((nodes) =>
      nodes.map((node) => ({
        // Les espaces sont faits en CSS (gap) : les morceaux sont relus un par un.
        text: [...node.querySelectorAll('span:not(.code-chat__activity-stats span)')].map((part) => part.textContent).join(' '),
        stats: node.querySelector('.code-chat__activity-stats')?.getAttribute('title') ?? null
      }))
    )
    assert.deepEqual(rows, [
      // Lectures consécutives réunies, le même fichier une seule fois.
      { text: 'Lu 2 fichiers index.html, style.css', stats: null },
      { text: 'Modifié index.html +500−3', stats: '500 lignes ajoutées, 3 lignes retirées' },
      { text: 'Créé jeu.js +80', stats: '80 lignes ajoutées' }
    ])
    // Dans la conversation, après la demande, avant la ligne en direct.
    const order = await page.locator('.code-chat__thread > *').evaluateAll((nodes) => nodes.map((n) => n.className.split(' ')[0]))
    assert.deepEqual(order, ['code-chat__user', 'code-chat__activity', 'code-chat__activity', 'code-chat__activity', 'code-chat__live'])
    // Sans cadre, comme une ligne de texte.
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.code-chat__activity')).borderTopWidth), '0px')
  })
})

test('étape 561 : recherches et pages web en une ligne ; liste de tâches cochée, seule la DERNIÈRE version reste', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate(() => {
      window.__emitActivity({ kind: 'todo', path: '', todos: [{ text: 'Trouver le score', status: 'in_progress' }, { text: 'Le mettre en rouge', status: 'pending' }] })
      window.__emitActivity({ kind: 'search', path: 'afficherScore', matches: 3 })
      window.__emitActivity({ kind: 'web', path: 'https://developer.mozilla.org/fr/docs/Web/CSS/color' })
      window.__emitActivity({ kind: 'todo', path: '', todos: [{ text: 'Trouver le score', status: 'completed' }, { text: 'Le mettre en rouge', status: 'in_progress' }] })
    })
    await settle(page)
    const rows = await page.locator('.code-chat__activity:not(.code-chat__live)').evaluateAll((nodes) =>
      nodes.map((node) => [...node.querySelectorAll('span')].map((part) => part.textContent).join(' '))
    )
    assert.deepEqual(rows, ['Cherché afficherScore · 3', 'Consulté https://developer.mozilla.org/fr/docs/Web/CSS/color'])
    // Une seule liste (la plus récente), APRÈS ce qui a été fait — pas deux listes qui se contredisent.
    assert.equal(await page.locator('.code-chat__todo').count(), 1)
    const order = await page.locator('.code-chat__thread > *').evaluateAll((nodes) => nodes.map((n) => n.className.split(' ')[0]))
    assert.deepEqual(order, ['code-chat__user', 'code-chat__activity', 'code-chat__activity', 'code-chat__todo', 'code-chat__live'])
    const items = await page.locator('.code-chat__todo-item').evaluateAll((nodes) =>
      nodes.map((node) => ({
        text: node.querySelector('.code-chat__todo-text').textContent,
        status: node.querySelector('.code-chat__todo-box').getAttribute('aria-label'),
        struck: getComputedStyle(node.querySelector('.code-chat__todo-text')).textDecorationLine
      }))
    )
    assert.deepEqual(items, [
      { text: 'Trouver le score', status: 'Fait', struck: 'line-through' },
      { text: 'Le mettre en rouge', status: 'En cours', struck: 'none' }
    ])
    // Une longue tâche passe à la ligne dans la colonne, sans déborder.
    const overflow = await page.evaluate(() => {
      const list = document.querySelector('.code-chat__todo')
      return list.scrollWidth - list.clientWidth
    })
    assert.ok(overflow <= 1, `la liste déborde de ${overflow} px`)
  })
})

test('l’agent parle comme Claude : sa phrase s’écrit en direct, puis ses actions suivent (étape 286)', options, async () => {
  // Léo : « il peut pas parler comme toi, il dit ce qu'il fait ».
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate(() => window.__emitNarration({ id: 1, text: 'Je lis' }))
    assert.deepEqual(await page.locator('.code-chat__reply').allTextContents(), ['Je lis'])
    // La même phrase se complète sur place, sans nouveau message.
    await page.evaluate(() => window.__emitNarration({ id: 1, text: 'Je lis index.html pour trouver le score.' }))
    assert.deepEqual(await page.locator('.code-chat__reply').allTextContents(), ['Je lis index.html pour trouver le score.'])
    await page.evaluate(() => {
      window.__emitActivity({ kind: 'read', path: 'index.html' })
      window.__emitNarration({ id: 2, text: 'J’ajoute le meilleur score.' })
      window.__emitActivity({ kind: 'edit', path: 'index.html', added: 12, removed: 1 })
      // Le dernier tour devient le résumé : sa phrase est retirée pour ne pas s'afficher deux fois.
      window.__emitNarration({ id: 3, text: 'Fini.' })
      window.__emitNarration({ id: 3, text: '' })
    })
    await settle(page)
    const order = await page.locator('.code-chat__thread > *').evaluateAll((nodes) =>
      nodes.map((n) => {
        const parts = n.classList.contains('code-chat__activity')
          ? [...n.querySelectorAll('span:not(.code-chat__activity-stats span)')].map((part) => part.textContent).join(' ')
          : n.textContent
        return `${n.className.split(' ')[0]}:${parts}`
      })
    )
    assert.deepEqual(order.slice(0, 5), [
      'code-chat__user:une liste de courses',
      'code-chat__reply:Je lis index.html pour trouver le score.',
      'code-chat__activity:Lu index.html',
      'code-chat__reply:J’ajoute le meilleur score.',
      'code-chat__activity:Modifié index.html +12−1'
    ])
    assert.equal(order.some((item) => item.endsWith(':Fini.')), false, 'la phrase retirée est restée')
  })
})

test("changer d'application efface le bandeau de la génération précédente", options, async () => {
  // Léo : "quand on est dans code on change de conversation ça change pas Terminé en 7 min 56 — ton
  // application est à jour". Le bandeau décrit UNE génération : affiché au-dessus d'une autre application,
  // il affirme quelque chose de faux sur celle qu'on regarde.
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate(() => {
      window.__status('2 problème(s) trouvé(s) dans le code, corrigé(s) automatiquement.')
      window.__finishGen()
    })
    await page.waitForSelector('.code-chat__worked')

    // Ouvrir une AUTRE application depuis la colonne de gauche.
    await page.click('.workspace__list li:nth-child(2) .workspace__item')
    await page.waitForFunction(() => document.querySelectorAll('.code-chat__worked, .changes-card').length === 0)
    assert.equal(await page.locator('.code-chat__note').count(), 0, 'les remarques de la génération précédente sont restées')
  })
})

test('"Nouvelle application" repart d\'un écran propre', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.code-chat__worked')

    await page.click('.workspace__new')
    await page.waitForFunction(() => document.querySelectorAll('.code-chat__worked, .changes-card').length === 0)
  })
})

/** La conversation affichée, ligne par ligne (« classe:texte »), sans l'écran d'accueil d'une conversation vide. */
const threadLines = (page) =>
  page.locator('.code-chat__thread > :not(.empty-state)').evaluateAll((nodes) =>
    nodes.map((node) => {
      const kind = node.className.split(' ')[0]
      if (kind === 'code-chat__worked') return kind
      if (kind === 'changes-card') return `${kind}:${node.querySelector('strong').textContent}`
      const text = node.classList.contains('code-chat__activity')
        ? [...node.querySelectorAll('span:not(.code-chat__activity-stats span):not(.code-chat__live-dot)')].map((part) => part.textContent).join(' ')
        : node.textContent
      return `${kind}:${text}`
    })
  )

/** Crée « liste de courses v2 » : le vrai main l'enregistre dans son propre dossier, donc elle rejoint la liste. */
async function generateNewApp(page) {
  await startGeneration(page)
  await page.evaluate(() => {
    window.__emitActivity({ kind: 'create', path: 'index.html', added: 20, removed: 0 })
    window.__apps.unshift({ path: 'C:/Users/leo/Jaris/generated-apps/2026-09-14-liste-de-courses', label: 'liste de courses v2', timestamp: Date.now() })
    window.__finishGen()
  })
  await page.waitForSelector('.changes-card')
  await page.waitForFunction(() => document.querySelectorAll('.workspace__list li').length === 3)
}

test('une application garde sa conversation : la rouvrir la retrouve, fin comprise (étape 288)', options, async () => {
  // Léo : « je suis dans le chat en train de parler et je vois aucune conversation à gauche ».
  await withPage(async (page) => {
    await generateNewApp(page)
    const expected = ['code-chat__user:une liste de courses', 'code-chat__activity:Créé index.html +20']
    assert.deepEqual((await threadLines(page)).slice(0, 2), expected)
    // L'application créée est l'élément actif de la liste.
    assert.equal(await page.textContent('.workspace__item--active .workspace__item-title'), 'liste de courses v2')

    await page.click('.workspace__new')
    await page.waitForSelector('.empty-state')
    assert.deepEqual(await threadLines(page), [])

    await page.click('.workspace__item:has-text("liste de courses v2")')
    await page.waitForFunction(() => document.querySelectorAll('.code-chat__user').length === 1)
    const restored = await threadLines(page)
    assert.deepEqual(restored.slice(0, 2), expected)
    // La fin du travail fait partie de la conversation retrouvée : sa durée, et le fichier écrit.
    assert.deepEqual(restored.slice(2), ['code-chat__worked', 'changes-card:1 fichier modifié'])

    // Une autre application a SA conversation (vide ici), jamais celle de la précédente.
    await page.click('.workspace__item:has-text("jeu snake")')
    await page.waitForSelector('.empty-state')
    assert.deepEqual(await threadLines(page), [])
  })
})

// Étape 604 (Léo : « je peux aller sur Vocal, Image en attendant, mais pas dans les autres conversations de Code ») :
// l'étape 288 bloquait la liste pendant un travail, parce que ses actions s'écrivaient dans la conversation AFFICHÉE.
// Elles s'écrivent maintenant dans celle du travail, qu'on la regarde ou non.
const DRAFT_KEYS = () => Object.keys(window.__codeFile?.conversations ?? {}).filter((key) => key.startsWith('draft:'))
const workingTitles = (page) => page.locator('.workspace__item-title--working').allTextContents()

test('étape 604 : pendant un travail on ouvre une autre conversation ; ses actions restent dans LA SIENNE, et on y revient', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    await page.click('.workspace__item:has-text("jeu snake")')
    await page.waitForSelector('.code-preview__title--app')
    // L'autre application est affichée, sans rien du travail en cours : ni sa demande, ni sa ligne en direct, ni
    // « Arrêter » (il arrêterait un travail qu'on ne voit pas) ; le champ attend, sans pouvoir envoyer.
    assert.deepEqual(await threadLines(page), [])
    assert.equal(await page.locator('.composer__send--stop').count(), 0)
    assert.equal(await page.locator('.composer__send').isDisabled(), true)
    assert.match(await page.textContent('.workspace__item--active'), /jeu snake/i)
    // C'est toujours le travail qui scintille dans la liste.
    assert.deepEqual(await workingTitles(page), ['une liste de courses'])

    // Ce que Jaris fait pendant ce temps ne tombe pas dans la conversation regardée.
    await page.evaluate(() => window.__emitActivity({ kind: 'create', path: 'index.html', added: 20, removed: 0 }))
    assert.deepEqual(await threadLines(page), [])

    // Retour sur le travail : sa demande, ce qu'il a fait entre-temps, sa ligne en direct et « Arrêter ».
    await page.click('.workspace__item:has-text("une liste de courses")')
    await page.waitForSelector('.code-chat__live')
    const lines = await threadLines(page)
    assert.equal(lines[0], 'code-chat__user:une liste de courses')
    assert.match(lines[1], /^code-chat__activity:.*index\.html/)
    assert.match(lines.at(-1), /^code-chat__live:/)
    assert.equal(await page.locator('.composer__send--stop').count(), 1)

    // « Nouvelle application » aussi est permise : un écran vide, le travail continue.
    await page.click('.workspace__new')
    assert.deepEqual(await threadLines(page), [])
    assert.deepEqual(await workingTitles(page), ['une liste de courses'])

    // Une AUTRE application se supprime pendant le travail (la corbeille ne faisait rien, sans le dire) ; celle du
    // travail, elle, n'a pas de corbeille.
    await page.click('.workspace__list li:has-text("jeu snake") .workspace__delete')
    await page.click('.workspace__confirm-yes')
    await page.waitForFunction(() => !document.querySelector('.workspace__list').textContent.toLowerCase().includes('jeu snake'))
    assert.equal(await page.locator('.workspace__list li:has-text("une liste de courses") .workspace__delete').count(), 0)
    assert.deepEqual(await workingTitles(page), ['une liste de courses'])
  })
})

test('étape 604 : le travail finit pendant qu’on regarde ailleurs — l’écran ne bouge pas, sa conversation est rangée sous SON application', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    await page.click('.workspace__item:has-text("jeu snake")')
    await page.waitForSelector('.code-preview__title--app')
    await page.evaluate(() => {
      window.__emitActivity({ kind: 'create', path: 'index.html', added: 20, removed: 0 })
      window.__apps.unshift({ path: 'C:/Users/leo/Jaris/generated-apps/2026-09-14-liste-de-courses', label: 'liste de courses v2', timestamp: Date.now() })
      window.__finishGen()
    })
    const key = 'app:2026-09-14-liste-de-courses'
    await page.waitForFunction((k) => Array.isArray(window.__codeFile?.conversations?.[k]), key)
    const saved = await page.evaluate((k) => window.__codeFile.conversations[k].map((turn) => turn.kind), key)
    assert.deepEqual(saved, ['user', 'activity', 'worked', 'changes'])
    // Toujours sur l'autre application, dont la conversation n'a rien reçu ; plus rien ne scintille.
    assert.match(await page.textContent('.workspace__item--active'), /jeu snake/i)
    assert.deepEqual(await threadLines(page), [])
    assert.deepEqual(await workingTitles(page), [])
    assert.equal(await page.evaluate(() => Object.keys(window.__codeFile.conversations).length), 1, 'une autre conversation a été écrite')
    // La demande a laissé la place à l'application écrite (une seule ligne, pas deux), et le champ est de nouveau libre.
    await page.waitForFunction(() => document.querySelectorAll('.workspace__list li').length === 3)
    assert.equal(await page.locator('.workspace__item:has-text("une liste de courses")').count(), 0)
    // Ouvrir l'application écrite montre sa conversation entière.
    await page.click('.workspace__item:has-text("liste de courses v2")')
    await page.waitForSelector('.changes-card')
    assert.equal((await threadLines(page))[0], 'code-chat__user:une liste de courses')
  })
})

test('les conversations survivent à un redémarrage de Jaris (étape 288)', options, async () => {
  // Page servie sur une vraie origine : sur about:blank, le stockage est refusé et seule la copie en mémoire tient.
  const html = buildPage()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.route('http://jaris.test/**', (route) => route.fulfill({ contentType: 'text/html', body: html }))
    await page.goto('http://jaris.test/')
    await page.waitForSelector('.workspace__rail')
    await generateNewApp(page)

    // La conversation part au main (code-conversations.json, dans le dossier de données), JAMAIS dans le stockage
    // de la fenêtre : celui-ci appartient au dossier de Chromium, effacé par un « Déplacer ».
    await page.waitForFunction(() => Object.keys(window.__codeFile?.conversations ?? {}).length === 1)
    assert.deepEqual(
      await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('jaris.codeConversation') || key === 'jaris.codeRepos')),
      [],
      'une conversation du mode Code a été écrite dans le stockage de la fenêtre'
    )

    // Au redémarrage, l'application créée et le fichier des conversations sont toujours sur le disque ; le stockage
    // de la fenêtre, lui, est vidé, comme après un « Déplacer » (nouveau dossier de Chromium).
    const apps = await page.evaluate(() => window.__apps)
    const codeFile = await page.evaluate(() => window.__codeFile)
    await page.evaluate(() => localStorage.clear())
    await page.addInitScript(
      ({ savedApps, savedFile }) => {
        window.__presetApps = savedApps
        window.__presetCodeFile = savedFile
      },
      { savedApps: apps, savedFile: codeFile }
    )
    await page.reload()
    await page.waitForSelector('.workspace__rail')
    assert.deepEqual(await threadLines(page), [], 'une conversation est affichée avant qu’on ait choisi quoi que ce soit')

    await page.click('.workspace__item:has-text("liste de courses v2")')
    await page.waitForFunction(() => document.querySelectorAll('.code-chat__user').length === 1)
    const restored = await threadLines(page)
    assert.deepEqual(restored.slice(0, 2), ['code-chat__user:une liste de courses', 'code-chat__activity:Créé index.html +20'])
    assert.deepEqual(restored.slice(2), ['code-chat__worked', 'changes-card:1 fichier modifié'])
  } finally {
    await browser.close()
  }
})

test('après un « Déplacer », chaque application garde sa conversation (son chemin a changé, pas son dossier)', options, async () => {
  // La conversation d'une application était rangée sous son chemin ABSOLU : après un « Déplacer » (ou le rapatriement
  // du démarrage), listGeneratedApps renvoie les nouveaux chemins et plus aucune conversation ne s'affichait.
  const html = buildPage()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.route('http://jaris.test/**', (route) => route.fulfill({ contentType: 'text/html', body: html }))
    await page.goto('http://jaris.test/')
    await page.waitForSelector('.workspace__rail')
    await generateNewApp(page)
    await page.waitForFunction(() => Object.keys(window.__codeFile?.conversations ?? {}).length === 1)

    // Les données ont déménagé sur D : même dossier d'application, autre chemin (écrit par Windows, avec « \ »).
    const moved = (await page.evaluate(() => window.__apps)).map((app) => ({
      ...app,
      path: app.path.replace('C:/Users/leo/Jaris/generated-apps/', 'D:\\Jaris-data\\jaris-data\\generated-apps\\')
    }))
    assert.ok(moved.some((app) => app.path.startsWith('D:\\')), 'le test doit vraiment changer le chemin')
    const codeFile = await page.evaluate(() => window.__codeFile)
    await page.evaluate(() => localStorage.clear())
    await page.addInitScript(
      ({ savedApps, savedFile }) => {
        window.__presetApps = savedApps
        window.__presetCodeFile = savedFile
      },
      { savedApps: moved, savedFile: codeFile }
    )
    await page.reload()
    await page.waitForSelector('.workspace__rail')
    await page.click('.workspace__item:has-text("liste de courses v2")')
    await page.waitForFunction(() => document.querySelectorAll('.code-chat__user').length === 1, null, { timeout: 5000 })
    assert.deepEqual((await threadLines(page)).slice(0, 2), ['code-chat__user:une liste de courses', 'code-chat__activity:Créé index.html +20'])
  } finally {
    await browser.close()
  }
})

test.after(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
})

/**
 * Relecture adverse : sous « Écris « corrige l'erreur » pour que Jaris réessaie », l'écran ajoutait toujours « Relance
 * la génération, ou reformule ta demande en plus simple » — deux conseils contradictoires. Et une application ROUVERTE
 * (faite peut-être par une version qui ne vérifiait rien) se disait « générée mais un problème n'a pas pu être corrigé ».
 */
const SYNTAX_ISSUE =
  "le code de l'application contient une erreur : la page s'affiche, mais ses boutons et ses animations ne réagiront pas. Écris « corrige l'erreur » pour que Jaris réessaie (détail technique : ligne 6, « Unexpected token 'false' »)"
const issuesBox = (page) =>
  page.evaluate(() => {
    const box = document.querySelector('.code-panel__issues')
    return box && { header: box.querySelector('strong').textContent, items: box.querySelectorAll('li').length, text: box.textContent }
  })

test('seule une erreur de syntaxe reste : un seul conseil (« corrige l’erreur »), jamais « relance la génération »', options, async () => {
  await withPage(async (page) => {
    await page.evaluate((issue) => {
      window.__genExtra = { issues: [issue], scriptErrors: 1 }
    }, SYNTAX_ISSUE)
    await startGeneration(page)
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.code-panel__issues')
    const box = await issuesBox(page)
    assert.equal(box.header, "L'application a été générée mais un problème n'a pas pu être corrigé :")
    assert.equal(box.items, 1)
    assert.doesNotMatch(box.text, /Relance la génération/, 'deux conseils contradictoires affichés ensemble')
  })
})

test('un autre problème reste à côté : le conseil « relance la génération » revient', options, async () => {
  await withPage(async (page) => {
    await page.evaluate((issue) => {
      window.__genExtra = { issues: ['le fichier utilise des ressources externes', issue], scriptErrors: 1 }
    }, SYNTAX_ISSUE)
    await startGeneration(page)
    await page.evaluate(() => window.__finishGen())
    await page.waitForSelector('.code-panel__issues')
    const box = await issuesBox(page)
    assert.equal(box.items, 2)
    assert.match(box.text, /Relance la génération, ou reformule ta demande en plus simple\./)
  })
})

test('une application ROUVERTE avec une erreur : en-tête neutre, jamais « générée mais non corrigée »', options, async () => {
  await withPage(async (page) => {
    await page.evaluate((issue) => {
      window.__loadExtra = { issues: [issue], scriptErrors: 1, reopened: true }
    }, SYNTAX_ISSUE)
    await page.click('.workspace__item')
    await page.waitForSelector('.code-panel__issues')
    const box = await issuesBox(page)
    assert.equal(box.header, "Cette application a besoin d'une correction :")
    assert.doesNotMatch(box.text, /générée|Relance la génération/)
    assert.match(box.text, /corrige l'erreur/)
  })
})

// Étape 416 (Léo : « un bouton : arrête ta réflexion et écris le code »).
test('étape 416 : « Écrire le code maintenant » seulement pendant qu’il réfléchit, une fois par génération', options, async () => {
  const step = { label: "Écriture de l'application", stepIndex: 1, stepCount: 2, charsWritten: 0, thinking: true, idleMs: 1_000 }
  await withPage(async (page) => {
    await startGeneration(page)
    await page.evaluate((s) => window.__emitProgress({ ...s, elapsedMs: 3_000, phase: 'loading' }), step)
    assert.equal(await page.locator('.code-panel__write-now').count(), 0, 'pas pendant le chargement')
    await page.evaluate((s) => window.__emitProgress({ ...s, elapsedMs: 9 * 60_000, phase: 'thinking', thinkingText: 'Je réfléchis…' }), step)
    const button = page.getByRole('button', { name: 'Écrire le code maintenant' })
    assert.equal(await button.count(), 1)
    // Habillé par le CSS de Jaris (contour arrondi), placé sous la ligne « Réfléchit… ».
    const look = await page.$eval('.code-panel__write-now', (el) => {
      const style = getComputedStyle(el)
      const live = document.querySelector('.code-chat__live').getBoundingClientRect()
      return { radius: parseFloat(style.borderTopLeftRadius), cursor: style.cursor, below: el.getBoundingClientRect().top >= live.bottom - 1 }
    })
    assert.ok(look.radius >= 16 && look.cursor === 'pointer' && look.below, JSON.stringify(look))
    if (process.env.JARIS_SHOT) await page.screenshot({ path: process.env.JARIS_SHOT })
    await button.click()
    assert.equal(await page.evaluate(() => window.__writeNow), 1)
    assert.equal(await page.locator('.code-panel__write-now').count(), 0, 'demandé : le bouton disparaît')
    // Le modèle repart (lecture, puis écriture) : le bouton ne revient pas, même s'il réfléchit encore un peu.
    await page.evaluate((s) => window.__emitProgress({ ...s, elapsedMs: 1_000, phase: 'thinking', thinkingText: 'ok' }), step)
    assert.equal(await page.locator('.code-panel__write-now').count(), 0)
    await page.evaluate(() => window.__finishGen())
    // Génération suivante : le bouton est de nouveau proposé quand il réfléchit.
    await page.waitForFunction(() => !document.querySelector('.code-chat__live'))
    await startGeneration(page)
    await page.evaluate((s) => window.__emitProgress({ ...s, elapsedMs: 2_000, phase: 'thinking' }), step)
    assert.equal(await page.locator('.code-panel__write-now').count(), 1)
  })
})

test('étape 427 : champ en pilule dans une colonne étroite — vide, il reste sur une ligne (son texte d’aide ne compte pas) ; sans place pour le texte, deux rangées ; colonne élargie, une ligne', options, async () => {
  await withPage(async (page) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.click('.workspace__item')
    await page.waitForSelector('.code-split__handle')
    const state = () => page.evaluate(() => {
      const c = document.querySelector('.composer')
      return { expanded: c.classList.contains('composer--expanded'), height: Math.round(c.getBoundingClientRect().height), text: Math.round(document.querySelector('.composer__input').getBoundingClientRect().width), chat: Math.round(document.querySelector('.code-chat').getBoundingClientRect().width) }
    })
    // Colonne au plus étroit (300 px) : le texte d'aide « Décris l'application à créer… » passe à la ligne, mais
    // un champ VIDE ne bascule pas (il basculait sans fin : « Maximum update depth exceeded »).
    const box = await page.locator('.code-split__handle').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(0, box.y + box.height / 2, { steps: 4 })
    await page.mouse.up()
    let s = await state()
    assert.ok(s.chat <= 310, `colonne étroite (${s.chat} px)`)
    assert.equal(errors.length, 0, errors.join(' | '))
    // Dans 300 px, « + », modèle, micro et envoi ne laissent pas 160 px au texte : deux rangées, texte pleine largeur.
    assert.equal(s.expanded, true, JSON.stringify(s))
    assert.ok(s.text >= 160, `place pour écrire (${s.text} px)`)
    // Colonne élargie : une ligne de nouveau.
    await page.setViewportSize({ width: 1600, height: 860 })
    await page.focus('.code-split__handle')
    // Étape 606 : une application est ouverte, son texte d'aide est plus long (« Que veux-tu changer ? (ex: …) ») — il faut
    // une colonne plus large, et en chemin le champ repasse un instant sur une ligne : on attend la hauteur finale.
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => {
      const composer = document.querySelector('.composer')
      return !composer.classList.contains('composer--expanded') && composer.getBoundingClientRect().height <= 60
    })
    await page.waitForTimeout(300)
    s = await state()
    assert.ok(s.height <= 60, `une ligne (${s.height} px)`)
    assert.equal(errors.length, 0, errors.join(' | '))
  })
})

// Étape 603 (Léo, demande faite à Muse Glimmer 1.5 : « je ne vois pas la nouvelle conversation à gauche ») : une
// nouvelle application n'entrait dans la liste qu'une fois écrite, soit plusieurs minutes avec un gros modèle.
// Étape 604 (« si je l'arrête, la conversation part mais elle doit rester ») : arrêtée, elle reste et se rouvre.
test('étapes 603-604 : une nouvelle application est dans la liste dès l’envoi, sans corbeille pendant le travail ; arrêtée, elle RESTE', options, async () => {
  await withPage(async (page) => {
    const before = await page.locator('.workspace__item').count()
    await startGeneration(page)
    const first = await page.evaluate(() => {
      const row = document.querySelector('.workspace__list li')
      const item = row.querySelector('.workspace__item')
      return {
        title: item.querySelector('.workspace__item-title').textContent,
        working: item.querySelector('.workspace__item-title--working') !== null,
        active: item.classList.contains('workspace__item--active'),
        busy: item.getAttribute('aria-busy'),
        trash: row.querySelectorAll('.workspace__delete').length
      }
    })
    assert.deepEqual(first, { title: 'une liste de courses', working: true, active: true, busy: 'true', trash: 0 })
    assert.equal(await page.locator('.workspace__item').count(), before + 1)
    // Rien n'est écrit sur le disque pendant le travail (la phrase de Jaris change à chaque fragment).
    assert.deepEqual(await page.evaluate(DRAFT_KEYS), [])

    await page.click('.composer__send--stop')
    await page.evaluate(() => window.__failGen(new Error('arrêt')))
    await page.waitForSelector('.code-chat__worked--stopped')
    // Arrêtée : toujours dans la liste, enregistrée, plus de scintillement, et une corbeille.
    assert.equal(await page.locator('.workspace__item').count(), before + 1, 'la conversation arrêtée a disparu')
    await page.waitForFunction(() => Object.keys(window.__codeFile?.conversations ?? {}).some((key) => key.startsWith('draft:')))
    assert.deepEqual(await workingTitles(page), [])
    assert.equal(await page.locator('.workspace__list li:first-child .workspace__delete').count(), 1)

    // On part, on revient : la demande et son arrêt sont là.
    await page.click('.workspace__new')
    assert.deepEqual(await threadLines(page), [])
    await page.click('.workspace__item:has-text("une liste de courses")')
    assert.deepEqual(await threadLines(page), ['code-chat__user:une liste de courses', 'code-chat__worked'])

    // Relancer la demande DANS cette conversation n'ajoute pas une deuxième ligne ; l'application écrite la remplace.
    await page.fill('.composer__input', 'recommence')
    await page.click('.composer__send')
    await page.waitForSelector('.code-chat__live')
    assert.equal(await page.locator('.workspace__item').count(), before + 1)
    await page.evaluate(() => {
      window.__apps.unshift({ path: 'C:/Users/leo/Jaris/generated-apps/2026-09-14-liste-de-courses', label: 'liste de courses v2', timestamp: Date.now() })
      window.__finishGen()
    })
    await page.waitForSelector('.changes-card')
    await page.waitForFunction(() => Object.keys(window.__codeFile.conversations).join() === 'app:2026-09-14-liste-de-courses')
    assert.equal(await page.locator('.workspace__item').count(), before + 1)
    assert.equal((await threadLines(page))[0], 'code-chat__user:une liste de courses')
  })
})

test('étape 604 : une conversation arrêtée se supprime, et revient après un redémarrage de Jaris', options, async () => {
  await withPage(async (page) => {
    await startGeneration(page)
    await page.click('.composer__send--stop')
    await page.evaluate(() => window.__failGen(new Error('arrêt')))
    await page.waitForSelector('.code-chat__worked--stopped')
    await page.waitForFunction(() => Object.keys(window.__codeFile?.conversations ?? {}).some((key) => key.startsWith('draft:')))
    const file = await page.evaluate(() => window.__codeFile)

    await page.click('.workspace__list li:first-child .workspace__delete')
    await page.click('.workspace__confirm-yes')
    assert.equal(await page.locator('.workspace__item:has-text("une liste de courses")').count(), 0)
    assert.deepEqual(await page.evaluate(DRAFT_KEYS), [])
    assert.deepEqual(await threadLines(page), [], 'la conversation supprimée est restée affichée')

    // Redémarrage : le fichier d'avant la suppression est relu, la conversation arrêtée est dans la liste. (Page
    // servie sur une vraie origine : un script d'initialisation ne s'exécute pas sur un simple setContent.)
    await page.addInitScript((saved) => {
      window.__presetCodeFile = saved
    }, file)
    const html = buildPage()
    await page.route('http://jaris.test/**', (route) => route.fulfill({ contentType: 'text/html', body: html }))
    await page.goto('http://jaris.test/')
    await page.waitForSelector('.workspace__rail')
    await page.click('.workspace__item:has-text("une liste de courses")')
    assert.deepEqual(await threadLines(page), ['code-chat__user:une liste de courses', 'code-chat__worked'])
  })
})
