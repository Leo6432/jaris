import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, globSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * Liste des conversations du Chat, dans la colonne de gauche partagée avec le mode Code (Workspace, étape
 * 97) — sur le VRAI composant et le vrai CSS compilé.
 *
 * Ce que ce test protège vraiment : qu'un changement de fil RECHARGE le fil affiché. Côté main, chaque
 * bascule remet à zéro le fil et le contexte du modèle ; si le renderer oubliait de relire, le nouveau fil
 * s'ouvrirait avec les messages de l'ancien encore à l'écran — le genre de bug qu'on ne voit pas en
 * relisant le code, mais tout de suite en cliquant.
 *
 * Playwright n'est pas une dépendance du projet (absent du runner Windows de la CI) : import dynamique,
 * tests explicitement ignorés s'il manque.
 */
let chromium = null
try {
  ;({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const entryPath = join(projectRoot, 'tmp-chat-conversations-entry.tsx')

/** PNG 8x8 gris, pour une vraie image décodable par le navigateur. */
/**
 * PNG gris de 256×256, fabriqué ici (zlib de Node) : une vraie image dessinée fait 1024 px, et une image de 8 px
 * ne laisse aucune place au bouton « Télécharger » posé dessus (étape 185).
 */
function grayPng(size) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // 8 bits
  header[9] = 0 // niveaux de gris
  const rows = Buffer.alloc((size + 1) * size, 128)
  for (let y = 0; y < size; y++) rows[y * (size + 1)] = 0 // filtre « aucun » en tête de chaque ligne
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))
  ])
}
const TEST_PNG = grayPng(256)

/** Faux main process : deux conversations, chacune avec ses propres messages. */
const ENTRY = `
import { createRoot } from 'react-dom/client'
import Panel from './src/components/ChatPanel'
import { useJarisStore } from './src/store/useJarisStore'

const THREADS = {
  a: [
    { role: 'user', content: 'parle moi des chats' },
    // Étape 273 : réponse précédée d'une recherche web (bloc dépliable).
    {
      role: 'assistant',
      content: 'Les chats dorment beaucoup.',
      web: [{ kind: 'search', query: 'combien de temps dort un chat', results: [{ title: 'Le sommeil du chat', url: 'https://www.exemple-chats.fr/sommeil' }] }]
    },
    { role: 'user', content: 'dessine-moi un chat' },
    // Étape 173 : image dessinée par Jaris (PNG 8x8 réel), renvoyée par le main sur le message assistant.
    { role: 'assistant', content: 'Voilà ton image.', image: 'data:image/png;base64,${TEST_PNG.toString('base64')}' }
  ],
  b: [{ role: 'user', content: 'recette de crêpes' }]
}
window.__threads = THREADS

window.__state = {
  activeId: 'a',
  conversations: [
    { id: 'a', title: 'parle moi des chats', createdAt: '', updatedAt: '2026-09-14T10:00:00.000Z', messageCount: 1 },
    { id: 'b', title: 'recette de crêpes', createdAt: '', updatedAt: '2026-09-13T10:00:00.000Z', messageCount: 1 }
  ]
}
window.__calls = []

const list = () => Promise.resolve(JSON.parse(JSON.stringify(window.__state)))

window.jaris = {
  getChatHistory: () => Promise.resolve(THREADS[window.__state.activeId] ?? []),
  listConversations: list,
  selectConversation: (id) => {
    window.__calls.push(['select', id])
    window.__state.activeId = id
    return list()
  },
  createConversation: () => {
    window.__calls.push(['create'])
    window.__state.conversations.unshift({ id: 'neuf', title: 'Nouvelle conversation', createdAt: '', updatedAt: '2026-09-15T10:00:00.000Z', messageCount: 0 })
    window.__state.activeId = 'neuf'
    return list()
  },
  deleteConversation: (id) => {
    window.__calls.push(['delete', id])
    window.__state.conversations = window.__state.conversations.filter((c) => c.id !== id)
    window.__state.activeId = window.__state.conversations[0].id
    return list()
  },
  // Étape 325 : le test envoie lui-même une ligne du journal (window.__log), comme le main pendant une réponse.
  onLog: (cb) => {
    window.__log = cb
    return () => {}
  },
  onChatStreamToken: (cb) => {
    window.__token = cb
    return () => {}
  },
  // Étape 346 : le test annonce lui-même une réponse en cours ailleurs (petit widget), comme le main.
  getChatBusy: () => Promise.resolve(false),
  onChatBusy: (cb) => {
    window.__busy = cb
    return () => {}
  },
  onChatHistoryChanged: (cb) => {
    window.__historyChanged = cb
    return () => {}
  },
  // Étape 273 : le test envoie lui-même les recherches web « en direct » (window.__web).
  onChatWebActivity: (cb) => {
    window.__web = cb
    return () => {}
  },
  getProfile: () => Promise.resolve({ name: 'Léo', soundEffectsEnabled: false }),
  // Étape 548 : « Lire à voix haute » — le texte demandé est gardé, l'audio rendu quand le test le décide.
  readAloud: (text) => {
    ;(window.__readAloud ||= []).push(text)
    if (window.__readAloudError) return Promise.reject(new Error(window.__readAloudError))
    return new Promise((resolve) => (window.__finishReadAloud = () => resolve(new Uint8Array([82, 73, 70, 70]).buffer)))
  },
  // Étape 428 : un service connecté (dans le menu « + ») et un autre encore à connecter (absent du menu).
  mcpList: () => Promise.resolve([{ id: 'c1', name: 'Canva', enabled: true, status: 'ready', catalogId: 'canva', tools: [] }, { id: 'n1', name: 'Notion', enabled: true, status: 'signin', catalogId: 'notion', tools: [] }]),
  getModelChoice: () => Promise.resolve({ selected: null, installed: [], autoModel: null }),
  setModelChoice: () => Promise.resolve(),
  pickImageFile: () => Promise.resolve(null),
  // Étape 548 : le test choisit ce que « Joindre un document » renvoie (ou l'erreur réelle du main).
  // Étape 550 : un seul sélecteur pour une image ou un document.
  pickChatFile: () => (window.__documentError ? Promise.reject(new Error(window.__documentError)) : Promise.resolve(window.__document ? { kind: 'document', document: window.__document } : null)),
  // Étape 550 : un document glissé dans le champ — lu par le main depuis ses octets.
  readChatDocument: (name, bytes) => {
    window.__dropped = (window.__dropped ?? []).concat([[name, bytes.byteLength]])
    return name.endsWith('.exe') ? Promise.reject(new Error('Jaris lit les PDF, les documents Word (.docx) et les fichiers texte.')) : Promise.resolve({ id: 'doc-drop', name, truncated: false })
  },
  // Étape 185 : le test choisit lui-même la réponse de la fenêtre « Enregistrer sous ».
  saveGeneratedImage: (dataUrl) => {
    window.__saved = (window.__saved ?? []).concat(dataUrl)
    return Promise.resolve(window.__saveResult ?? { saved: true })
  },
  // Étape 272 : « longue » ne répond qu'une fois « Arrêter » cliqué, comme une vraie réponse interrompue.
  sendChatMessage: (prompt, _image, documentId) => {
    // « lent » : comme le main, la question rejoint SON fil tout de suite, la réponse quand le test l'envoie.
    if (prompt.startsWith('lent')) {
      const thread = THREADS[window.__state.activeId]
      thread.push({ role: 'user', content: prompt })
      return new Promise((resolve) => {
        window.__answer = (content) => {
          const reply = { role: 'assistant', content }
          thread.push(reply)
          resolve(reply)
        }
      })
    }
    // Étape 548 : l'identifiant du document part avec la question (jamais son texte).
    if (documentId) window.__sentDocuments = (window.__sentDocuments ?? []).concat([[prompt, documentId]])
    // Étape 608 : mémoire de travail du modèle pleine — réponse coupée, puis sa suite.
    window.__sent = (window.__sent ?? []).concat(prompt)
    if (prompt.startsWith('roman')) return Promise.resolve({ role: 'assistant', content: 'Il était une fois un phare, et il', notice: 'cut' })
    if (!prompt.startsWith('longue')) return Promise.resolve({ role: 'assistant', content: 'ok' })
    return new Promise((resolve) => {
      window.__stopChat = () => resolve({ role: 'assistant', content: 'Bonjour, voici le début', stopped: true })
    })
  },
  cancelChat: () => {
    window.__calls.push(['cancel'])
    window.__stopChat?.()
  }
}

// Étape 623 : le prénom est lu une fois par App.tsx et partagé par tous les écrans (useJarisStore).
useJarisStore.getState().setUserName('Léo')
createRoot(document.getElementById('root')).render(<Panel />)
`

let pageHtml = null
let outDir = null

function buildPage() {
  if (pageHtml) return pageHtml
  outDir = mkdtempSync(join(tmpdir(), 'jaris-chat-ui-'))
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
    #root{height:100%;display:flex;}
    ${css}
  </style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`
  return pageHtml
}

/** try/finally : sinon une assertion qui échoue laisse Chromium ouvert et `node --test` ne se termine jamais. */
async function withPage(run) {
  const html = buildPage()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.setContent(html)
    await page.waitForSelector('.workspace__rail')
    await run(page)
  } finally {
    await browser.close()
  }
}

const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }

test('les conversations sont listées en colonne, la conversation ouverte est signalée', options, async () => {
  await withPage(async (page) => {
    // Toujours visible, sans rien déplier : c'est ce que Léo demandait ("comme claude ou chatgpt").
    assert.equal(await page.locator('.workspace__list li').count(), 2)
    assert.equal(await page.locator('.workspace__item--active').count(), 1)
    assert.equal(await page.textContent('.workspace__item--active .workspace__item-title'), 'parle moi des chats')

    // Le bouton de création est bien rendu dans le style de l'application (défaut signalé par Léo en v0.8.0 :
    // la classe manquait, le bouton restait au style du navigateur). Depuis la refonte « design sobre », c'est
    // une rangée de la barre latérale ; design v2 (Windows 11) : 36px de haut, coins de 6px, sans cadre.
    const style = await page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('.workspace__new'))
      return { color: s.color, font: s.fontFamily, height: s.height, radius: s.borderTopLeftRadius, border: s.borderTopStyle }
    })
    // Étape 465 : Instrument Sans (texte de Jaris), plus Geist.
    assert.match(style.font, /Instrument Sans/, 'le bouton est resté à la police par défaut du navigateur')
    assert.equal(style.height, '36px')
    assert.equal(style.radius, '6px')
    assert.equal(style.border, 'none', 'le bouton a gardé le cadre par défaut du navigateur')
    assert.notEqual(style.color, 'rgb(0, 0, 0)', 'le bouton est resté au style par défaut du navigateur')
  })
})

test('changer de conversation recharge VRAIMENT le fil affiché', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message')
    assert.match(await page.textContent('.chat-panel__thread'), /chats dorment/)

    await page.click('.workspace__list li:nth-child(2) .workspace__item')

    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('crêpes'))
    const thread = await page.textContent('.chat-panel__thread')
    assert.doesNotMatch(thread, /chats dorment/, "les messages de l'ancien fil sont restés à l'écran")
    assert.equal(await page.textContent('.workspace__item--active .workspace__item-title'), 'recette de crêpes')
    assert.deepEqual(await page.evaluate(() => window.__calls), [['select', 'b']])
  })
})

// Jusqu'à la version 0.49.1, la clé d'un message était son seul numéro : le message n°2 d'une autre conversation
// reprenait l'état interne du bloc affiché avant lui (cases cochées d'une liste de courses, choix déjà fait).
test('changer de conversation : une liste cochable ne garde pas les cases cochées de l’autre conversation', options, async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__threads.a.splice(0, Infinity, { role: 'user', content: 'liste de courses pour un gâteau' }, { role: 'assistant', content: '- sucre\n- beurre' })
      window.__threads.b.splice(0, Infinity, { role: 'user', content: 'liste de courses pour des crêpes' }, { role: 'assistant', content: '- farine\n- œufs' })
    })
    await page.click('.workspace__list li:nth-child(2) .workspace__item')
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('farine'))
    await page.locator('.reply-ui__tick').first().click()
    assert.equal(await page.locator('.reply-ui__tick input').first().isChecked(), true)
    await page.click('.workspace__list li:nth-child(1) .workspace__item')
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('sucre'))
    assert.deepEqual(await page.locator('.reply-ui__tick input').evaluateAll((boxes) => boxes.map((box) => box.checked)), [false, false])
  })
})

test('"Nouvelle conversation" ouvre un fil vide', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message')
    await page.click('.workspace__new')

    await page.waitForFunction(() => document.querySelectorAll('.chat-panel__message').length === 0)
    assert.equal(await page.textContent('.workspace__item--active .workspace__item-title'), 'Nouvelle conversation')
    assert.deepEqual(await page.evaluate(() => window.__calls), [['create']])
  })
})

test('étape 606 : dans un fil vide, quatre idées ; un clic remplit le champ, « Entrée » l’envoie, et elles s’en vont', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__bubble, .chat-panel__message')
    assert.equal(await page.locator('.home-ideas').count(), 0, 'aucune idée dans une conversation commencée')
    await page.click('.workspace__new')
    await page.waitForSelector('.home-ideas__idea')
    const ideas = page.locator('.home-ideas__idea')
    assert.equal(await ideas.count(), 4)
    // Lisible et cliquable : hauteur d'un vrai bouton, sous le champ, dans la fenêtre — y compris au plus étroit.
    for (const width of [1100, 760]) {
      await page.setViewportSize({ width, height: 640 })
      const boxes = await page.evaluate(() => ({
        field: document.querySelector('.composer').getBoundingClientRect().bottom,
        ideas: [...document.querySelectorAll('.home-ideas__idea')].map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height, inside: r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight } })
      }))
      for (const box of boxes.ideas) assert.ok(box.inside && box.height >= 36 && box.top >= boxes.field, `${width} px : ${JSON.stringify(boxes)}`)
    }
    await ideas.nth(2).click()
    assert.equal(await page.inputValue('.composer textarea'), 'Rappelle-moi de faire une pause dans 45 minutes')
    await page.waitForFunction(() => document.activeElement === document.querySelector('.composer textarea'))
    assert.equal(await ideas.count(), 4, 'rien n’est parti')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !document.querySelector('.home-ideas'))
  })
})

test('supprimer une conversation demande confirmation', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__list li:nth-child(2) .workspace__delete')
    await page.waitForSelector('.workspace__confirm')
    // Rien n'est supprimé tant que la confirmation n'est pas validée.
    assert.deepEqual(await page.evaluate(() => window.__calls), [])

    await page.click('.workspace__confirm-no')
    assert.equal(await page.locator('.workspace__confirm').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.__calls), [])

    await page.click('.workspace__list li:nth-child(2) .workspace__delete')
    await page.click('.workspace__confirm-yes')
    await page.waitForFunction(() => window.__calls.length === 1)
    assert.deepEqual(await page.evaluate(() => window.__calls), [['delete', 'b']])
  })
})

test.after(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
})

test('image dessinée par Jaris : affichée EN GRAND sous sa réponse, jamais en vignette de pièce jointe', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message-image--generated')
    const info = await page.evaluate(() => {
      const img = document.querySelector('.chat-panel__message-image--generated')
      const message = img.closest('.chat-panel__message')
      const text = [...message.childNodes].find((n) => n !== img)
      return {
        role: message.className,
        alt: img.alt,
        imageAfterText: text.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING,
        maxHeight: getComputedStyle(img).maxHeight,
        decoded: img.naturalWidth
      }
    })
    assert.match(info.role, /chat-panel__message--assistant/)
    assert.equal(info.alt, 'Image dessinée par Jaris')
    assert.ok(info.imageAfterText, 'l’image vient après le texte de la réponse')
    assert.notEqual(info.maxHeight, '260px', 'pas la petite taille des images jointes')
    assert.equal(info.decoded, 256, 'l’image est réellement décodée')
  })
})

test('image dessinée : l’icône « Télécharger » envoie l’image à enregistrer, et confirme seulement si c’est fait', options, async () => {
  await withPage(async (page) => {
    const button = page.locator('.chat-panel__save-image')
    await button.waitFor()
    assert.equal(await button.getAttribute('aria-label'), "Télécharger l'image")

    // Annulé dans la fenêtre de Windows : rien d'enregistré, aucune fausse confirmation.
    await page.evaluate(() => { window.__saveResult = { saved: false } })
    await button.click()
    await page.waitForFunction(() => (window.__saved ?? []).length === 1)
    assert.equal(await button.getAttribute('aria-label'), "Télécharger l'image")

    await page.evaluate(() => { window.__saveResult = { saved: true } })
    await button.click()
    await page.waitForFunction(() => document.querySelector('.chat-panel__save-image').getAttribute('aria-label') === 'Image enregistrée')
    const sent = await page.evaluate(() => window.__saved[1])
    assert.match(sent, /^data:image\/png;base64,/, 'c’est bien l’image affichée qui est envoyée')

    // Échec d'écriture : le message lisible s'affiche.
    await page.evaluate(() => { window.__saveResult = { saved: false, error: "Impossible d'enregistrer l'image : disque plein" } })
    await page.waitForTimeout(2100)
    await button.click()
    await page.waitForSelector('.chat-panel__error')
    assert.match(await page.textContent('.chat-panel__error'), /disque plein/)

    // Le bouton est dans le coin de l'image, pas une ligne de plus dans le fil.
    const box = await page.evaluate(() => {
      const img = document.querySelector('.chat-panel__message-image--generated').getBoundingClientRect()
      const btn = document.querySelector('.chat-panel__save-image').getBoundingClientRect()
      return { inside: btn.left >= img.left && btn.right <= img.right && btn.top >= img.top && btn.bottom <= img.bottom }
    })
    assert.ok(box.inside, 'le bouton doit être posé sur l’image')
  })
})

test('« Arrêter » comme ChatGPT (étape 272) : le bouton d’envoi devient un carré qui interrompt la réponse', options, async () => {
  await withPage(async (page) => {
    await page.fill('.composer__input', 'longue histoire, s’il te plaît')
    await page.click('.composer__send')
    // Pendant la réponse : le même bouton, actif, devenu « Arrêter ».
    await page.waitForSelector('.composer__send--stop')
    const stop = page.locator('.composer__send--stop')
    assert.equal(await stop.getAttribute('aria-label'), 'Arrêter')
    assert.equal(await stop.isEnabled(), true, 'bouton Arrêter désactivé')
    const look = await stop.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, w: el.getBoundingClientRect().width }
    })
    assert.ok(look.w >= 30, `bouton Arrêter trop petit : ${look.w}px`)
    assert.notEqual(look.bg, 'rgba(0, 0, 0, 0)', 'bouton Arrêter sans fond (style du navigateur)')
    await stop.click()
    assert.ok((await page.evaluate(() => window.__calls)).some((c) => Array.isArray(c) && c[0] === 'cancel'), 'cancelChat jamais appelé')
    // Le début déjà écrit reste, signalé comme coupé ; le bouton redevient « Envoyer ».
    await page.waitForSelector('.chat-panel__stopped')
    assert.match(await page.textContent('.chat-panel__message--assistant:last-of-type'), /Bonjour, voici le début/)
    assert.equal(await page.locator('.composer__send--stop').count(), 0)
    assert.equal(await page.locator('.composer__send').getAttribute('aria-label'), 'Envoyer')
    assert.equal(await page.locator('.code-panel__error, .chat-panel__error').count(), 0, 'erreur affichée pour un arrêt voulu')
  })
})

// Étape 608 (Léo : « ça se passe quoi si le contexte est au max ? », « ajoute les deux »).
test('réponse coupée (étape 608) : dit sous la réponse, et « Continuer » demande la suite une seule fois', options, async () => {
  await withPage(async (page) => {
    await page.fill('.composer__input', 'roman sur un phare')
    await page.click('.composer__send')
    const notice = page.locator('.chat-panel__notice')
    await notice.waitFor()
    assert.match(await notice.textContent(), /Réponse coupée : elle dépasse ce que le modèle peut écrire en une fois/)
    const button = page.locator('.chat-panel__notice-button')
    const box = await button.boundingBox()
    assert.ok(box.height >= 28, `bouton trop petit : ${box.height}px`)
    const overflow = await notice.evaluate((el) => el.scrollWidth - el.clientWidth)
    assert.ok(overflow <= 0, `l’avertissement déborde de ${overflow}px`)
    await button.click()
    await page.waitForFunction(() => window.__sent.length === 2)
    assert.equal(await page.evaluate(() => window.__sent[1]), "Continue ta réponse là où elle s'est arrêtée.")
    // La suite arrivée : l'avertissement reste sous l'ancienne réponse, son bouton non.
    await page.waitForFunction(() => document.querySelectorAll('.chat-panel__message--assistant').length === 4)
    assert.equal(await notice.count(), 1)
    assert.equal(await button.count(), 0, '« Continuer » ne concerne que la dernière réponse')
  })
})

test('recherches web façon Claude (étape 273) : une ligne repliée avec sa flèche, dépliée elle montre la recherche et les pages', options, async () => {
  await withPage(async (page) => {
    const toggle = page.locator('.web-activity__toggle')
    await toggle.waitFor()
    assert.match(await toggle.textContent(), /A cherché sur le web/)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.web-activity__source').count(), 0, 'repliée par défaut : la réponse reste la première chose lue')
    // Le bloc est AU-DESSUS de la réponse.
    const order = await page.evaluate(() => {
      const block = document.querySelector('.web-activity').getBoundingClientRect()
      // Le texte de la réponse, où qu'il soit rendu : son nœud texte, mesuré par une plage.
      const walker = document.createTreeWalker(document.querySelector('.web-activity').closest('.chat-panel__body'), NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node && !/dorment/.test(node.textContent)) node = walker.nextNode()
      const range = document.createRange()
      range.selectNodeContents(node)
      return block.bottom <= range.getBoundingClientRect().top + 1
    })
    assert.ok(order, 'le bloc n’est pas au-dessus de la réponse')

    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.match(await page.textContent('.web-activity__steps'), /combien de temps dort un chat/)
    const link = page.locator('a.web-activity__source')
    assert.equal(await link.getAttribute('href'), 'https://www.exemple-chats.fr/sommeil')
    assert.equal(await link.getAttribute('target'), '_blank', 'le lien doit s’ouvrir dans le navigateur')
    assert.match(await link.textContent(), /Le sommeil du chat.*exemple-chats\.fr/)
    assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), 'none', 'liens soulignés (style des liens d’une réponse)')
  })
})

test('recherche web en direct : le bloc AU-DESSUS de l’indicateur, et ce qui est cherché dès le début', options, async () => {
  // Étape 274 (Léo : « il est mal fait », capture) : le bloc était posé à CÔTÉ de « Recherche sur internet… », qui
  // s'écrasait sur trois lignes à droite et répétait la même chose.
  await withPage(async (page) => {
    await page.fill('.composer__input', 'longue histoire sur Rennes')
    await page.click('.composer__send')
    await page.waitForSelector('.composer__send--stop')
    // Début de la recherche : le bloc dit ce qui est cherché, sans indicateur qui le répète.
    await page.evaluate(() => window.__web({ kind: 'search', query: 'histoire de Rennes', results: [], pending: true }))
    const live = page.locator('.chat-panel__message--pending .web-activity--running .web-activity__toggle')
    await live.waitFor()
    assert.match(await live.textContent(), /Recherche : « histoire de Rennes »/)
    assert.equal(await page.locator('.chat-panel__thinking').count(), 0, 'l’indicateur répète la recherche en cours')
    // Fin de la recherche : résumé, puis l'indicateur EN DESSOUS du bloc, sur une ligne.
    await page.evaluate(() => window.__web({ kind: 'search', query: 'histoire de Rennes', results: [{ title: 'Rennes', url: 'https://rennes.fr' }] }))
    await page.waitForSelector('.chat-panel__thinking')
    assert.equal(await page.locator('.chat-panel__message--pending .web-activity__toggle').count(), 1, 'deux blocs dans la réponse en cours')
    await page.locator('.chat-panel__message--pending .web-activity__toggle').click()
    assert.equal(await page.locator('.chat-panel__message--pending .web-activity__step').count(), 1, 'la recherche terminée s’est ajoutée à côté de celle en cours')
    assert.match(await page.textContent('.chat-panel__message--pending .web-activity__toggle'), /A cherché sur le web/)
    const layout = await page.evaluate(() => {
      const block = document.querySelector('.chat-panel__message--pending .web-activity').getBoundingClientRect()
      const row = document.querySelector('.chat-panel__thinking').getBoundingClientRect()
      const text = document.querySelector('.chat-panel__progress').getBoundingClientRect()
      return { below: row.top >= block.bottom - 1, oneLine: text.height < 30 }
    })
    assert.ok(layout.below, 'l’indicateur n’est pas sous le bloc')
    assert.ok(layout.oneLine, 'le texte de l’indicateur est écrasé sur plusieurs lignes')
    await page.click('.composer__send--stop')
    await page.waitForSelector('.chat-panel__stopped')
    assert.equal(await page.locator('.web-activity--running').count(), 0, 'le bloc « en direct » reste après la réponse')
  })
})

// Étape 325 : « Jaris réfléchit… » sans durée paraissait figé pendant qu'un modèle se charge ou réfléchit 1 à 2 minutes
// (mesuré : granite4.2:8b, 2 min 06 de réflexion, étape 245). Vraies attentes bornées : pas de page.clock (étape 126).
test('pendant une réponse, le temps écoulé s’affiche après une dizaine de secondes, à côté de l’étape en cours (étape 325)', options, async () => {
  const seconds = (text) => Number(text.match(/(\d+) s$/)?.[1])
  await withPage(async (page) => {
    await page.fill('.composer__input', 'longue réflexion, s’il te plaît')
    await page.click('.composer__send')
    await page.waitForSelector('.chat-panel__thinking')
    // L'étape en cours (ici la lecture d'une page) reste affichée : la durée s'ajoute à côté, jamais à sa place.
    await page.evaluate(() => window.__log('Outil appelé : read_web_page({"url":"https://exemple.fr"})'))
    await page.waitForFunction(() => document.querySelector('.chat-panel__progress')?.textContent?.startsWith('Lecture de la page…'))
    await page.waitForTimeout(1_500)
    assert.equal(await page.locator('.chat-panel__elapsed').count(), 0, 'une durée s’affiche dès les premières secondes')

    await page.waitForSelector('.chat-panel__elapsed', { timeout: 15_000 })
    const first = await page.textContent('.chat-panel__elapsed')
    assert.match(first, /^ · 1[0-4] s$/)
    assert.match(await page.textContent('.chat-panel__progress'), /^Lecture de la page… · 1[0-4] s$/)
    // Elle avance chaque seconde : la preuve que Jaris n'est pas figé.
    await page.waitForTimeout(2_200)
    const second = await page.textContent('.chat-panel__elapsed')
    assert.ok(seconds(second) > seconds(first), `la durée n’avance pas : « ${first} » puis « ${second} »`)
    const layout = await page.evaluate(() => ({
      oneLine: document.querySelector('.chat-panel__progress').getBoundingClientRect().height < 30,
      numeric: getComputedStyle(document.querySelector('.chat-panel__elapsed')).fontVariantNumeric
    }))
    assert.ok(layout.oneLine, 'l’étape et sa durée ne tiennent pas sur une ligne')
    assert.equal(layout.numeric, 'tabular-nums', 'la durée n’est pas habillée par le CSS de Jaris')

    // Fin de la réponse (ici « Arrêter ») : la durée disparaît…
    await page.click('.composer__send--stop')
    await page.waitForSelector('.chat-panel__stopped')
    assert.equal(await page.locator('.chat-panel__elapsed').count(), 0, 'la durée reste après la réponse')
    // … et repart de zéro à la réponse suivante.
    await page.fill('.composer__input', 'longue suite')
    await page.click('.composer__send')
    await page.waitForSelector('.chat-panel__thinking')
    await page.waitForTimeout(1_500)
    assert.equal(await page.locator('.chat-panel__elapsed').count(), 0, 'le compteur n’est pas reparti de zéro')
    await page.click('.composer__send--stop')
  })
})

// Étape 346 : une question posée depuis le petit widget part dans la même conversation ; le Chat ouvert pendant la
// réflexion doit la montrer en train de « réfléchir », puis afficher la réponse dès qu'elle arrive.
test('question posée depuis le widget : le Chat montre « réfléchit », puis la réponse sans changer de fenêtre', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message')
    assert.equal(await page.locator('.chat-panel__message--pending').count(), 0)
    await page.evaluate(() => {
      window.__threads.a.push({ role: 'user', content: 'question du widget' })
      window.__busy(true)
      window.__historyChanged()
    })
    await page.waitForSelector('.chat-panel__message--pending .chat-panel__thinking')
    assert.ok((await page.textContent('.chat-panel__thread')).includes('question du widget'))
    // Étape 551 (Léo : « pourquoi je peux pas couper cette demande ? le carré comme ChatGPT ») : la réponse en cours
    // s'arrête aussi d'ici, et rien d'autre ne part pendant ce temps.
    await page.waitForSelector('.composer__send--stop')
    assert.equal(await page.locator('.composer__input').isDisabled(), true, 'une seconde question partirait pendant la réponse')
    await page.click('.composer__send--stop')
    assert.ok((await page.evaluate(() => window.__calls)).some((c) => Array.isArray(c) && c[0] === 'cancel'), 'cancelChat jamais appelé')
    await page.evaluate(() => {
      window.__threads.a.push({ role: 'assistant', content: 'réponse arrivée' })
      window.__busy(false)
      window.__historyChanged()
    })
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('réponse arrivée'))
    assert.equal(await page.locator('.chat-panel__message--pending').count(), 0, '« réfléchit » reste affiché après la réponse')
  })
})

// Léo : « j'envoie un message, je vais dans une autre conversation, mon message a disparu ».
test('quitter la conversation pendant la réponse puis y revenir : question et réponse en cours retrouvées', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message')
    await page.fill('.composer__input', 'lent : une recette de pâtes ?')
    await page.keyboard.press('Enter')
    await page.evaluate(() => window.__token('Des pâtes, '))
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('Des pâtes,'))

    await page.click('.workspace__list li:nth-child(2) .workspace__item')
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('recette de crêpes'))
    // La réponse continue pendant qu'on regarde l'autre fil : rien ne doit s'y afficher.
    await page.evaluate(() => window.__token('du sel.'))
    await page.waitForTimeout(100)
    const other = await page.textContent('.chat-panel__thread')
    assert.doesNotMatch(other, /pâtes/, "ni la question ni la réponse dans l'autre conversation")

    await page.click('.workspace__list li:nth-child(1) .workspace__item')
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('une recette de pâtes'))
    await page.waitForFunction(() => document.querySelector('.chat-panel__thread').textContent.includes('Des pâtes, du sel.'))

    await page.evaluate(() => window.__answer('Des pâtes, du sel.'))
    await page.waitForFunction(() => !document.querySelector('.chat-panel__message--pending'))
    const texts = await page.$$eval('.chat-panel__message', (nodes) => nodes.map((n) => n.textContent))
    assert.equal(texts.filter((t) => t.includes('une recette de pâtes')).length, 1, 'question une seule fois')
    assert.equal(texts.filter((t) => t.includes('Des pâtes, du sel.')).length, 1, 'réponse une seule fois')
  })
})

test('étape 426 (« fais comme ChatGPT ») : accueil d’une seule phrase avec le prénom ; « Copier » sous la réponse ; mise en garde sous le champ', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message')
    // Dans une conversation : la mise en garde sous le champ, et « Copier » toujours visible sous la dernière réponse.
    assert.equal(await page.textContent('.chat-panel__disclaimer'), 'Jaris peut faire des erreurs. Vérifie les informations importantes.')
    const disclaimer = await page.$eval('.chat-panel__disclaimer', (el) => el.getBoundingClientRect().top)
    const composer = await page.$eval('.composer', (el) => el.getBoundingClientRect().bottom)
    assert.ok(disclaimer >= composer, 'sous le champ')
    await page.evaluate(() => {
      window.__copied = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => (window.__copied.push(text), Promise.resolve()) } })
    })
    const last = page.locator('.chat-panel__reply-actions--last')
    assert.equal(await last.count(), 1)
    assert.equal(await last.evaluate((el) => getComputedStyle(el).opacity), '1', 'visible sous la dernière réponse')
    await page.getByRole('button', { name: 'Copier la réponse' }).last().click()
    await page.getByRole('button', { name: 'Copié' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.__copied), ['Voilà ton image.'])
    // Une réponse plus ancienne : « Copier » n'apparaît qu'au survol.
    const older = page.locator('.chat-panel__message--assistant').first()
    assert.equal(await older.locator('.chat-panel__reply-actions').evaluate((el) => getComputedStyle(el).opacity), '0')
    await older.hover()
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.chat-panel__message--assistant .chat-panel__reply-actions')).opacity === '1')

    // Nouvelle conversation : seulement la phrase d'accueil, avec le prénom, sans logo, texte ni suggestions.
    await page.click('.workspace__new')
    await page.waitForSelector('.empty-state--minimal')
    assert.equal(await page.textContent('.empty-state__title'), 'Que puis-je faire pour toi, Léo ?')
    assert.equal(await page.locator('.empty-state__logo, .empty-state__description, .empty-state__suggestion').count(), 0)
    assert.equal(await page.locator('.chat-panel__disclaimer').count(), 0, 'pas de mise en garde sur une conversation vide (comme ChatGPT)')
  })
})

// Étape 548 (Léo : « un petit bouton sous les textes comme sur Claude et ChatGPT pour écouter à voix haute »).
test('étape 548 : « Lire à voix haute » sous une réponse — préparation, lecture, arrêt ; la vraie raison d’un échec', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.chat-panel__message')
    // La lecture elle-même est simulée (pas de haut-parleur ici) : play() noté, « ended » envoyé par le test.
    // Étape 554 : un faux lecteur entier, plus le vrai <audio> de Chromium — il décodait les 4 octets du faux son et le
    // navigateur de test a planté deux fois sur ce test pendant la suite complète (« Target crashed », sous charge).
    await page.evaluate(() => {
      window.__played = 0
      window.Audio = class {
        constructor() {
          this.src = ''
          this.onended = null
        }
        play() {
          window.__played += 1
          window.__player = this
          return Promise.resolve()
        }
        pause() {
          window.__paused = (window.__paused ?? 0) + 1
        }
      }
    })
    const read = page.getByRole('button', { name: 'Lire à voix haute' }).last()
    await read.waitFor()
    await read.click()
    // Pendant la préparation de la voix : le bouton est marqué et « respire ».
    await page.waitForSelector('.chat-panel__reply-action--loading')
    assert.deepEqual(await page.evaluate(() => window.__readAloud), ['Voilà ton image.'])
    await page.evaluate(() => window.__finishReadAloud())
    const stop = page.getByRole('button', { name: 'Arrêter la lecture' })
    await stop.waitFor()
    assert.equal(await page.evaluate(() => window.__played), 1)
    assert.equal(await stop.getAttribute('aria-pressed'), 'true')
    // Un clic l'arrête.
    await stop.click()
    await page.getByRole('button', { name: 'Lire à voix haute' }).last().waitFor()
    assert.ok(await page.evaluate(() => window.__paused >= 1))
    // Fin de la lecture : le bouton revient tout seul.
    await page.getByRole('button', { name: 'Lire à voix haute' }).last().click()
    await page.evaluate(() => window.__finishReadAloud())
    await stop.waitFor()
    await page.evaluate(() => window.__player.onended())
    await page.getByRole('button', { name: 'Lire à voix haute' }).last().waitFor()
    // Échec de la synthèse : la vraie raison, sous la réponse.
    await page.evaluate(() => (window.__readAloudError = 'La voix de Jaris ne répond pas.'))
    await page.getByRole('button', { name: 'Lire à voix haute' }).last().click()
    await page.waitForSelector('.chat-panel__reply-error')
    assert.equal(await page.textContent('.chat-panel__reply-error'), 'La voix de Jaris ne répond pas.')
  })
})

// Étape 548 (Léo : « PDF / Word dans le Chat »).
test('étape 548 / 550 : « Joindre une image ou un fichier » (un document) — son nom dans le champ, envoyé seul ou avec une question, la vraie raison d’un refus', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__new')
    await page.waitForSelector('.empty-state--minimal')
    // Un refus du main (PDF scanné…) : sa vraie raison, rien de joint.
    await page.evaluate(() => (window.__documentError = 'Ce PDF ne contient pas de texte lisible : c’est sans doute une image scannée.'))
    await page.getByRole('button', { name: 'Ajouter' }).click()
    await page.getByRole('menuitem', { name: /Joindre une image ou un fichier/ }).click()
    await page.waitForSelector('.chat-panel__error, [role="alert"]')
    assert.match(await page.textContent('.chat-panel'), /image scannée/)
    assert.equal(await page.locator('.composer__attachment--document').count(), 0)
    // Un document lu : son nom dans le champ ; « Envoyer » actif même sans texte.
    await page.evaluate(() => {
      window.__documentError = null
      window.__document = { id: 'doc-1', name: 'facture.pdf', truncated: false }
    })
    await page.getByRole('button', { name: 'Ajouter' }).click()
    await page.getByRole('menuitem', { name: /Joindre une image ou un fichier/ }).click()
    await page.waitForSelector('.composer__attachment--document')
    assert.equal(await page.textContent('.composer__attachment--document .composer__attachment-name'), 'facture.pdf')
    assert.equal(await page.locator('.composer__send').isDisabled(), false)
    await page.fill('.composer__input', 'Quel est le montant ?')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => (window.__sentDocuments ?? []).length === 1)
    assert.deepEqual(await page.evaluate(() => window.__sentDocuments), [['Quel est le montant ?', 'doc-1']])
    // Le fil montre le nom du document puis la question ; le champ est vidé.
    assert.match(await page.textContent('.chat-panel__message--user'), /📄 facture\.pdf\s*Quel est le montant \?/)
    assert.equal(await page.locator('.composer__attachment--document').count(), 0)
    // La croix retire un document choisi.
    await page.getByRole('button', { name: 'Ajouter' }).click()
    await page.getByRole('menuitem', { name: /Joindre une image ou un fichier/ }).click()
    await page.getByRole('button', { name: 'Retirer le document' }).click()
    assert.equal(await page.locator('.composer__attachment--document').count(), 0)
  })
})

// Étape 550 (Léo : un PDF glissé était refusé) : un PDF déposé dans le champ du Chat est lu ; un fichier inconnu dit
// pourquoi.
test('étape 550 : un PDF glissé dans le champ du Chat est joint ; un fichier inconnu donne la vraie raison', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__new')
    await page.waitForSelector('.empty-state--minimal')
    const dropFile = (name, type) =>
      page.evaluate(
        ([name, type]) => {
          const data = new DataTransfer()
          data.items.add(new File([new Uint8Array([37, 80, 68, 70])], name, { type }))
          document.querySelector('.composer').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
        },
        [name, type]
      )
    await dropFile('facture.pdf', 'application/pdf')
    await page.waitForSelector('.composer__attachment--document')
    assert.equal(await page.textContent('.composer__attachment--document .composer__attachment-name'), 'facture.pdf')
    assert.deepEqual(await page.evaluate(() => window.__dropped), [['facture.pdf', 4]])
    await dropFile('programme.exe', 'application/octet-stream')
    await page.waitForFunction(() => /Jaris lit les PDF/.test(document.querySelector('.chat-panel').textContent))
  })
})

// Étape 426 → 571 : la recherche n'est plus dans la liste « Récents » mais dans une fenêtre pour tout Jaris (la loupe du
// haut de la colonne) — vérifiée par test-window-chrome-ui.mjs. Ici : plus de seconde recherche dans la liste.
test('étape 571 : plus de recherche dans la liste « Récents » (remplacée par la fenêtre de recherche de tout Jaris)', options, async () => {
  await withPage(async (page) => {
    await page.waitForSelector('.workspace__item')
    assert.equal(await page.locator('.workspace__search-toggle, .workspace__search').count(), 0)
  })
})

test('étape 428 : menu « + » façon ChatGPT — au-dessus du champ, à la taille de son contenu, ce que Jaris sait faire, les services connectés ; un choix pose son début de phrase', options, async () => {
  await withPage(async (page) => {
    await page.click('.workspace__new')
    await page.waitForSelector('.empty-state--minimal')
    await page.getByRole('button', { name: 'Ajouter' }).click()
    const menu = page.getByRole('menu', { name: 'Ajouter' })
    await menu.waitFor()
    const labels = await page.$$eval('.composer__menu-label', (els) => els.map((el) => el.textContent))
    assert.deepEqual(labels, ['Joindre une image ou un fichier', 'Créer une image', 'Recherche sur le web', 'Regarder mon écran', 'Rappel', 'Canva'], 'Notion (à connecter) n’y est pas')
    const geometry = await page.evaluate(() => {
      const m = document.querySelector('.composer__menu').getBoundingClientRect()
      const c = document.querySelector('.composer').getBoundingClientRect()
      // Étape 545 (Léo : « la taille est un peu abusée ») : aligné à gauche sur le champ, à la taille de son contenu.
      const fits = [...document.querySelectorAll('.composer__menu-item')].every((item) => item.scrollWidth <= item.clientWidth + 1)
      return { narrow: m.width < c.width * 0.6, left: Math.abs(m.left - c.left) < 1.5, fits, above: m.bottom <= c.top, logo: document.querySelector('.composer__menu-logo')?.naturalWidth ?? 0 }
    })
    assert.deepEqual(geometry, { narrow: true, left: true, fits: true, above: true, logo: 64 })
    // Un choix pose son début de phrase, le champ garde le focus : la lettre tapée juste après n'est pas perdue.
    await page.getByRole('menuitem', { name: /Recherche sur le web/ }).click()
    await page.keyboard.type('météo à Laval')
    assert.equal(await page.inputValue('.composer__input'), 'Cherche sur internet : météo à Laval')
    // Devant un texte déjà écrit, et jamais en double.
    await page.fill('.composer__input', 'une affiche de concert')
    await page.getByRole('button', { name: 'Ajouter' }).click()
    await page.getByRole('menuitem', { name: /Canva/ }).click()
    assert.equal(await page.inputValue('.composer__input'), 'Avec Canva, une affiche de concert')
    await page.getByRole('button', { name: 'Ajouter' }).click()
    await page.getByRole('menuitem', { name: /Canva/ }).click()
    assert.equal(await page.inputValue('.composer__input'), 'Avec Canva, une affiche de concert')
  })
})
