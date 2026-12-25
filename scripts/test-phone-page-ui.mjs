import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadPhoneModules, makeWav } from './phone-test-loader.mjs'
import { i18nModule } from './i18n-test-module.mjs'
import { readFileSync } from 'node:fs'

/**
 * Étapes 214-215 : la page du téléphone, ouverte dans un vrai navigateur au format téléphone, contre le VRAI
 * serveur (seule la réponse de Jaris est simulée). Le micro est un faux micro de Chromium : le message vocal
 * parcourt donc vraiment tout le chemin — enregistrement, décodage, conversion en WAV 16 kHz par la page,
 * contrôle du format par le serveur.
 */

let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}
const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }
const PAGE_DIR = fileURLToPath(new URL('../phone/', import.meta.url))
const SHOTS = process.env.PHONE_SHOTS || null
/** Une vraie petite image (1x1) : la galerie doit vraiment l'afficher, pas seulement créer la balise. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPn/HwAFAAJ/wlZ9CwAAAABJRU5ErkJggg==', 'base64')
/** Faux sélecteur du PC : mêmes règles que main.ts (rôle installé obligatoire, réflexion selon le modèle). */
function fakeModelChoices() {
  const state = { chat: { model: null, think: null }, voice: { model: null, think: null } }
  const calls = []
  const roles = [
    { value: 'role:flash', label: 'Faible', model: 'qwen3.5:4b', installed: true },
    { value: 'role:medium', label: 'Moyen', model: 'qwen3.5:9b', installed: true },
    { value: 'role:large', label: 'Élevé', model: 'qwen3.8:27b', installed: false }
  ]
  // Étape 617 : tous les modèles installés, ceux des trois niveaux compris (comme buildModelChoiceInfo).
  const models = [
    { model: 'qwen3.5:4b', title: 'qwen3.5:4b' },
    { model: 'qwen3.5:9b', title: 'qwen3.5:9b' },
    { model: 'muse-glimmer-1.5:30b-q4_K', title: 'Muse Glimmer 1.5' }
  ]
  const info = (mode) => ({
    selected: state[mode].model,
    installed: models.map((m) => m.model),
    autoModel: null,
    roles,
    models,
    thinking: state[mode].model
      ? {
          model: roles.find((r) => r.value === state[mode].model)?.model ?? state[mode].model,
          kind: 'levels',
          options: [
            { value: false, label: 'Aucune' },
            { value: 'low', label: 'Faible' },
            { value: 'high', label: 'Élevé' }
          ],
          selected: state[mode].think
        }
      : null
  })
  return {
    calls,
    getModelChoice: async (mode) => info(mode),
    setModelChoice: async (mode, model) => {
      calls.push(['model', mode, model])
      if (model !== null && !roles.find((r) => r.value === model && r.installed) && !models.some((m) => m.model === model)) throw new Error(`Le modèle du rôle ${model} n'est pas installé dans Ollama.`)
      state[mode] = { model, think: null }
    },
    setThinkChoice: async (mode, think) => {
      calls.push(['think', mode, think])
      if (!state[mode].model) throw new Error("Choisis d'abord un modèle : en Auto, il change selon la question.")
      state[mode].think = think
    }
  }
}

const READY = {
  image: { ready: true, reason: null },
  video: { ready: true, reason: null, qualities: [{ id: 'q6', label: 'Équilibrée' }, { id: 'q8', label: 'Fidèle' }], durations: [1, 2, 3, 4, 5] }
}

async function withPhone(run, overrides = {}) {
  const { load } = loadPhoneModules()
  const { PhoneServer } = load('phoneServer')
  const { PhoneDeviceStore } = load('phoneDevices')
  const dir = mkdtempSync(join(tmpdir(), 'jaris-phone-ui-'))
  const devices = new PhoneDeviceStore(join(dir, 'devices.json'))
  const models = fakeModelChoices()
  const received = { power: [], messages: [], modes: [], wavBytes: [], spoken: [], images: [], videos: [] }
  const exchanges = []
  const conversations = {
    active: 'c1',
    list: [
      { id: 'c1', title: 'Recette du pain', createdAt: '', updatedAt: '', messageCount: 2 },
      { id: 'c2', title: 'Vacances en Bretagne', createdAt: '', updatedAt: '', messageCount: 4 }
    ]
  }
  const images = [
    { fileName: '2026-09-30T08-00-00-un-phare.png', label: 'un phare', timestamp: Date.parse('2026-09-30T08:00:00Z') },
    { fileName: '2026-09-29T08-00-00-une-foret.png', label: 'une forêt', timestamp: Date.parse('2026-09-29T08:00:00Z') }
  ]
  const videos = [{ fileName: '2026-09-30T08-00-00-des-vagues.webm', label: 'des vagues', timestamp: Date.parse('2026-09-30T08:00:00Z') }]
  const server = new PhoneServer({
    devices,
    pageDir: PAGE_DIR,
    history: async () => exchanges.slice(),
    // Étape 583 : les conversations du Chat (menu de gauche).
    listConversations: async () => ({ activeId: conversations.active, conversations: conversations.list.slice() }),
    selectConversation: async (id) => {
      conversations.active = id
      received.selected = id
      exchanges.length = 0
      exchanges.push({ role: 'user', content: 'message de ' + id })
    },
    createConversation: async () => {
      const id = 'c' + (conversations.list.length + 1)
      conversations.list.unshift({ id, title: '', createdAt: '', updatedAt: '', messageCount: 0 })
      conversations.active = id
      exchanges.length = 0
    },
    transcribe: async (wav) => {
      received.wavBytes.push(wav.length)
      return 'allume la lumière'
    },
    sendMessage: async (text, onStatus, mode) => {
      received.messages.push(text)
      received.modes.push(mode)
      onStatus('Recherche sur le web…')
      await new Promise((r) => setTimeout(r, 300))
      if (text.includes('pain')) {
        const reply = '### Le pain maison\n\n> Selon la source *meilleurdchef.com* :\n> - moule à pain,\n> - banneton.\n\n1. Mélange la **farine** et l’eau.\n2. Laisse lever.\n\nCuis à `230 °C`.'
        exchanges.push({ role: 'user', content: text }, { role: 'assistant', content: reply })
        return { reply }
      }
      const reply = text.includes('chat') ? { reply: 'Voici ton **chat**.', image: 'data:image/png;base64,' + PNG.toString('base64') } : { reply: `Réponse à : ${text}` }
      exchanges.push({ role: 'user', content: text }, { role: 'assistant', content: reply.reply })
      return reply
    },
    speak: async (text) => {
      received.spoken.push(text)
      return makeWav(400)
    },
    studio: async () => READY,
    generateImage: async (prompt, onStatus) => {
      received.images.push(prompt)
      onStatus('Dessin : étape 2 sur 4')
      await new Promise((r) => setTimeout(r, 600))
      const made = { fileName: '2026-10-01T09-00-00-un-chat.png', label: 'un chat', timestamp: Date.now() }
      images.unshift(made)
      return made
    },
    generateVideo: async (prompt, seconds, quality, onStatus) => {
      received.videos.push({ prompt, seconds, quality })
      onStatus('Vidéo : étape 1 sur 8')
      await new Promise((r) => setTimeout(r, 400))
      const made = { fileName: '2026-10-01T09-00-00-un-volcan.webm', label: 'un volcan', timestamp: Date.now() }
      videos.unshift(made)
      return made
    },
    listImages: async () => images.slice(),
    listVideos: async () => videos.slice(),
    readImage: async () => PNG,
    readImageThumbnail: async () => PNG,
    readVideo: async () => Buffer.from('1a45dfa3', 'hex'),
    ...models,
    shutdown: async (seconds) => {
      received.power.push(['shutdown', seconds])
    },
    cancelShutdown: async () => {
      received.power.push(['cancel'])
    },
    ...overrides
  })
  const port = await server.listen()
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=user-gesture-required']
  })
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    await context.grantPermissions(['microphone'], { origin: `http://127.0.0.1:${port}` })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await run({ page, server, devices, received, models, base: `http://127.0.0.1:${port}` })
    assert.deepEqual(errors, [], 'aucune erreur JavaScript dans la page')
  } finally {
    await browser.close()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

async function open(page, server, base) {
  const { code } = server.createPairingCode()
  await page.goto(`${base}/#code=${code}`)
  await page.waitForSelector('#app:not([hidden])')
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png') })
}

test('sans appairage : écran de code ; le lien du QR connecte tout seul et efface le code de l’adresse', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await page.goto(base + '/')
    await page.waitForSelector('#pair:not([hidden])')
    assert.equal(await page.isVisible('#app'), false)
    await open(page, server, base)
    assert.equal(new URL(page.url()).hash, '', 'le code ne reste pas dans l’adresse')
    // Attendu plutôt que lu tout de suite : sous la charge de la suite complète, le mot d'accueil arrivait parfois après.
    await page.waitForFunction(() => /Écris à Jaris/.test(document.querySelector('.messages')?.textContent ?? ''))
  })
})

test('mauvais code tapé : message clair, on reste sur l’écran de code', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    const { code } = server.createPairingCode()
    await page.goto(base + '/')
    await page.fill('#pair-code', code === '00000000' ? '11111111' : '00000000')
    await page.click('#pair-submit')
    await page.waitForSelector('#pair-error:not([hidden])')
    assert.match(await page.textContent('#pair-error'), /Code incorrect/)
    await page.fill('#pair-code', code)
    await page.click('#pair-submit')
    await page.waitForSelector('#app:not([hidden])')
  })
})

test('Chat : plus de dictaphone ; écrire affiche la progression puis la réponse (gras et image compris)', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    assert.equal(await page.locator('#mic, #recording, .composer__mic').count(), 0, 'le micro du Chat a été retiré')
    await page.fill('#input', 'dessine un chat')
    await page.click('#send')
    await page.waitForSelector('.message--pending')
    await page.waitForFunction(() => /Recherche sur le web/.test(document.querySelector('.message--pending')?.textContent || ''))
    await page.waitForSelector('.message--assistant:not(.message--pending) img')
    const last = page.locator('.message--assistant').last()
    assert.equal(await last.locator('strong').textContent(), 'chat', 'le gras est mis en forme')
    assert.deepEqual(received.messages, ['dessine un chat'])
    assert.deepEqual(received.modes, ['chat'])
    await shot(page, 'phone-chat')

    // La réponse reste dans la conversation : un rechargement la montre encore (même conversation que le PC).
    await page.reload()
    await page.waitForFunction(() => document.querySelectorAll('.message').length >= 2)
    assert.match(await page.textContent('.messages'), /dessine un chat/)
  })
})

// Le serveur répond 404 avec un message TRADUIT (« Message not found. ») quand Jaris a redémarré entre-temps. Jusqu'à la
// version 0.49.1, la page cherchait « introuvable » dans ce message : hors français, elle réessayait sans fin et la
// conversation restait « occupée », même après rechargement (le travail était gardé dans sessionStorage).
test('Chat, en anglais : un travail disparu du PC (Jaris redémarré) libère la conversation au lieu de réessayer sans fin', options, async () => {
  i18nModule.setLanguage('en', JSON.parse(readFileSync(new URL('../shared/i18n/locales/en.json', import.meta.url), 'utf8')))
  let release = null
  try {
    await withPhone(
      async ({ page, server, base }) => {
        await open(page, server, base)
        await page.fill('#input', 'hello')
        await page.click('#send')
        await page.waitForSelector('.message--pending')
        assert.equal(await page.isDisabled('#send'), true)
        server.jobs.clear()
        await page.waitForSelector('.message--pending', { state: 'detached', timeout: 10000 })
        assert.equal(await page.isDisabled('#send'), false, 'la conversation n’est plus « occupée »')
        assert.equal(await page.evaluate(() => sessionStorage.getItem('jaris.phone.job')), null, 'plus de travail fantôme au rechargement')
        assert.doesNotMatch(await page.textContent('#top-status'), /Connection lost/i)
      },
      { sendMessage: () => new Promise((resolve) => (release = resolve)) }
    )
  } finally {
    release?.({ reply: 'ok' })
    i18nModule.setLanguage('fr')
  }
})

test('Chat : un envoi qui échoue remet le texte dans le champ au lieu de le perdre', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.route('**/api/message', (route) => route.abort())
    await page.fill('#input', 'un long message important')
    await page.click('#send')
    await page.waitForSelector('.message--error')
    assert.equal(await page.inputValue('#input'), 'un long message important')
    assert.equal(await page.locator('.message--user').count(), 0, 'pas de bulle pour un message qui n’est pas parti')
    assert.equal(await page.isDisabled('#send'), false)
    await page.unroute('**/api/message')
    await page.click('#send')
    await page.waitForFunction(() => /Réponse à : un long message important/.test(document.querySelector('.messages')?.textContent || ''))
    assert.deepEqual(received.messages, ['un long message important'])
  })
})

test('le texte de Jaris n’est jamais interprété comme du HTML', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    await page.fill('#input', '<img src=x onerror="window.__pwned=1">')
    await page.click('#send')
    await page.waitForFunction(() => document.querySelectorAll('.message--assistant:not(.message--pending)').length >= 1)
    assert.equal(await page.evaluate(() => window.__pwned), undefined)
    assert.equal(await page.locator('.messages img').count(), 0)
  })
})

test('Vocal : toucher Jaris, parler, il envoie après la pause et répond à voix haute', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.click('.tabbar__item[data-target="voice"]')
    await page.waitForSelector('#tab-voice:not([hidden])')
    assert.match(await page.textContent('#voice-state'), /Touche Jaris pour parler/)
    await shot(page, 'phone-voice')
    await page.click('#voice-orb')
    await page.waitForFunction(() => /écoute/.test(document.querySelector('#voice-state').textContent))
    assert.equal(await page.isVisible('#voice-cancel'), true)
    await page.waitForTimeout(1300)
    // Toucher encore Jaris envoie (la pause, elle, n'arrive pas forcément avec le faux micro du navigateur).
    if ((await page.getAttribute('#voice-orb', 'class')).includes('listening')) await page.click('#voice-orb')
    await page.waitForFunction(() => /Réponse à : allume la lumière/.test(document.querySelector('#voice-reply').textContent))
    assert.equal(await page.textContent('#voice-transcript'), 'allume la lumière')
    assert.equal(received.wavBytes.length, 1)
    // ~1 à 2 s à 16 kHz mono 16 bits : bien le format attendu, pas le webm d'origine.
    assert.ok(received.wavBytes[0] > 10_000 && received.wavBytes[0] < 200_000, `taille WAV ${received.wavBytes[0]}`)
    assert.deepEqual(received.modes, ['voice'], 'réponse prévue pour être lue à voix haute')
    assert.deepEqual(received.spoken, ['Réponse à : allume la lumière'])
    // La voix est jouée par le lecteur « ouvert » pendant le toucher, puis Jaris se remet au repos.
    await page.waitForFunction(() => document.querySelector('#voice-audio').src.startsWith('blob:'))
    await page.waitForFunction(() => /Touche Jaris pour reparler$/.test(document.querySelector('#voice-state').textContent), null, { timeout: 8000 })
    assert.equal(await page.isVisible('#voice-replay'), true, 'on peut toujours réécouter')
    await shot(page, 'phone-voice-done')

    // L'échange fait partie de la conversation : le Chat le montre en y revenant.
    await page.click('.tabbar__item[data-target="chat"]')
    await page.waitForFunction(() => /allume la lumière/.test(document.querySelector('.messages').textContent))
  })
})

test('Vocal : Annuler n’envoie rien au PC', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.click('.tabbar__item[data-target="voice"]')
    await page.click('#voice-orb')
    await page.waitForSelector('#voice-cancel:not([hidden])')
    await page.waitForTimeout(400)
    await page.click('#voice-cancel')
    await page.waitForTimeout(800)
    assert.equal(received.wavBytes.length, 0)
    assert.match(await page.textContent('#voice-state'), /Touche Jaris pour parler/)
  })
})

test('Image : la galerie montre les images du PC ; créer affiche l’avancement puis ouvre l’image', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.click('.tabbar__item[data-target="image"]')
    await page.waitForFunction(() => document.querySelectorAll('#image-gallery .tile img').length === 2)
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('#image-gallery .tile img')].every((img) => img.complete && img.naturalWidth > 0)), 'vignettes vraiment affichées')
    assert.match(await page.textContent('#image-gallery'), /un phare/)
    await shot(page, 'phone-image')

    await page.fill('#image-prompt', 'un chat astronaute')
    await page.click('#image-create')
    await page.waitForSelector('#image-progress:not([hidden])')
    await page.waitForFunction(() => /étape 2 sur 4/.test(document.querySelector('#image-status').textContent))
    await page.waitForSelector('#viewer:not([hidden]) .viewer__media img')
    assert.deepEqual(received.images, ['un chat astronaute'])
    assert.equal(await page.textContent('#viewer-title'), 'un chat')
    assert.equal(await page.getAttribute('#viewer-save', 'download'), '2026-10-01T09-00-00-un-chat.png')
    assert.match(await page.getAttribute('#viewer-save', 'href'), /^blob:/, 'jamais une adresse publique du fichier')
    await shot(page, 'phone-image-viewer')
    await page.click('#viewer-close')
    assert.equal(await page.isVisible('#viewer'), false)
    assert.equal(await page.locator('#image-gallery .tile').count(), 3, 'la nouvelle image rejoint la galerie')
    assert.equal(await page.isVisible('#image-progress'), false)
  })
})

test('Image : pas prête sur le PC -> la raison s’affiche et rien ne peut être lancé', options, async () => {
  await withPhone(
    async ({ page, server, base }) => {
      await open(page, server, base)
      await page.click('.tabbar__item[data-target="image"]')
      await page.waitForSelector('#image-unavailable:not([hidden])')
      assert.match(await page.textContent('#image-unavailable'), /installe-le une fois depuis Jaris sur ton PC/)
      assert.equal(await page.isVisible('#image-form'), false)
    },
    {
      studio: async () => ({
        image: { ready: false, reason: 'Le mode Image n’est pas encore installé : installe-le une fois depuis Jaris sur ton PC (mode Image).' },
        video: { ready: false, reason: 'Pas prêt.', qualities: [], durations: [1, 2, 3, 4, 5] }
      })
    }
  )
})

test('Vidéo : qualités installées et durées en choix ; la durée choisie part bien au PC', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.click('.tabbar__item[data-target="video"]')
    await page.waitForSelector('#video-qualities .chip')
    assert.deepEqual(await page.locator('#video-qualities .chip').allTextContents(), ['Équilibrée', 'Fidèle'])
    assert.deepEqual(await page.locator('#video-durations .chip').allTextContents(), ['1 s', '2 s', '3 s', '4 s', '5 s'])
    assert.equal(await page.textContent('#video-durations .chip--active'), '2 s', 'durée par défaut')
    await page.click('#video-durations .chip:has-text("4 s")')
    await page.click('#video-qualities .chip:has-text("Fidèle")')
    await page.waitForSelector('#video-gallery .tile--video')
    await shot(page, 'phone-video')
    await page.fill('#video-prompt', 'un volcan')
    await page.click('#video-create')
    await page.waitForSelector('#viewer:not([hidden]) video')
    assert.deepEqual(received.videos, [{ prompt: 'un volcan', seconds: 4, quality: 'q8' }])
    // Les choix sont gardés pour la prochaine fois.
    await page.click('#viewer-close')
    await page.reload()
    await page.waitForSelector('#video-durations .chip--active')
    assert.equal(await page.textContent('#video-durations .chip--active'), '4 s')
  })
})

test('Vidéo : « Arrêter » arrête vraiment la création sur le PC', options, async () => {
  let aborted = false
  await withPhone(
    async ({ page, server, base }) => {
      await open(page, server, base)
      await page.click('.tabbar__item[data-target="video"]')
      await page.waitForSelector('#video-qualities .chip')
      await page.fill('#video-prompt', 'un volcan')
      await page.click('#video-create')
      await page.waitForSelector('#video-progress:not([hidden])')
      await page.click('#video-stop')
      await page.waitForSelector('#video-error:not([hidden])')
      assert.match(await page.textContent('#video-error'), /Création arrêtée/)
      assert.equal(aborted, true)
      assert.equal(await page.isDisabled('#video-create'), false, 'on peut relancer')
    },
    {
      generateVideo: (prompt, seconds, quality, onStatus, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => {
            aborted = true
            reject(new Error('arrêtée'))
          })
        )
    }
  )
})

test('téléphone déconnecté depuis le PC : retour à l’écran de code avec l’explication', options, async () => {
  await withPhone(async ({ page, server, base, devices }) => {
    await open(page, server, base)
    const [device] = await devices.list()
    await devices.remove(device.id)
    await page.fill('#input', 'tu es là ?')
    await page.click('#send')
    await page.waitForSelector('#pair:not([hidden])')
    assert.match(await page.textContent('#pair-error'), /déconnecté depuis le PC/)
  })
})

test('mise en page téléphone : barre d’onglets flottante en bas, rien ne déborde, cibles tactiles de 44 px', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    for (const tab of ['chat', 'voice', 'image', 'video']) {
      await page.click(`.tabbar__item[data-target="${tab}"]`)
      await page.waitForSelector(`#tab-${tab}:not([hidden])`)
      const layout = await page.evaluate((tab) => {
        const bar = document.querySelector('.tabbar').getBoundingClientRect()
        const items = [...document.querySelectorAll('.tabbar__item')].map((b) => b.getBoundingClientRect())
        const visible = document.querySelectorAll('[data-tab]:not([hidden])')
        const active = document.querySelector('.tabbar__item--active').getAttribute('data-target')
        return {
          bottom: bar.bottom,
          height: window.innerHeight,
          scrollW: document.documentElement.scrollWidth,
          width: window.innerWidth,
          smallest: Math.min(...items.map((r) => Math.min(r.width, r.height))),
          visible: visible.length,
          active,
          send: tab === 'chat' ? document.querySelector('#send').getBoundingClientRect().width : 44
        }
      }, tab)
      // Étape 582 (Léo : « en bas, un Liquid Glass comme Apple ») : la barre flotte juste au-dessus du bord, entière.
      assert.ok(layout.bottom <= layout.height && layout.height - layout.bottom <= 24, `${tab} : barre flottante en bas (${layout.height - layout.bottom} px du bord)`)
      assert.ok(layout.scrollW <= layout.width, `${tab} : pas de défilement horizontal`)
      assert.ok(layout.smallest >= 44, `${tab} : onglets assez grands au doigt`)
      assert.equal(layout.visible, 1, `${tab} : un seul onglet affiché`)
      assert.equal(layout.active, tab)
      assert.ok(layout.send >= 44)
    }
    // L'onglet choisi est retrouvé à la réouverture.
    await page.reload()
    await page.waitForSelector('#tab-video:not([hidden])')
  })
})

test('Modèle : choisir le modèle puis la réflexion depuis le téléphone, comme sur le PC', options, async () => {
  await withPhone(async ({ page, server, base, models }) => {
    await open(page, server, base)
    await page.waitForFunction(() => document.querySelector('#chat-model .model-chip__label').textContent === 'Auto')
    await page.click('#chat-model')
    await page.waitForSelector('#sheet:not([hidden]) .sheet__row')
    assert.match(await page.textContent('#sheet-scope'), /Chat du PC/)
    assert.deepEqual(await page.locator('.sheet__row-label').allTextContents(), ['Auto', 'Faible', 'Moyen', 'Élevé', 'Muse Glimmer 1.5'], 'étape 617 : les autres modèles installés après les trois niveaux')
    assert.equal(await page.isDisabled('.sheet__row:has-text("Élevé")'), true, 'un modèle pas installé ne se choisit pas')
    assert.match(await page.textContent('#sheet-think-note'), /Choisis d’abord un modèle/)
    await shot(page, 'phone-model-auto')
    // Thème clair (Léo, Windows en clair) : l'explication de la ligne choisie (« Jaris choisit le modèle… ») restait à
    // 4,1:1 sur le gris de la sélection. Au moins 4,5:1 dans les deux thèmes.
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme })
      const ratio = await page.$eval('.sheet__row--active .sheet__row-hint', (el) => {
        const parse = (c) => { const p = c.match(/[\d.]+/g).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 } }
        const lum = ({ r, g, b }) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
        const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 })
        const layers = []
        for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) layers.push(c); if (c.a === 1) break }
        let bg = { r: 255, g: 255, b: 255, a: 1 }
        for (const c of layers.reverse()) bg = blend(c, bg)
        const fg = blend(parse(getComputedStyle(el).color), bg)
        const [x, y] = [lum(fg), lum(bg)].sort((m, n) => n - m)
        return (x + 0.05) / (y + 0.05)
      })
      assert.ok(ratio >= 4.5, `${scheme} : explication de la ligne choisie à ${ratio.toFixed(2)}:1`)
    }
    await page.emulateMedia({ colorScheme: null })

    await page.click('.sheet__row:has-text("Moyen")')
    await page.waitForSelector('#sheet-thinks .chip')
    assert.deepEqual(await page.locator('#sheet-thinks .chip').allTextContents(), ['Auto', 'Aucune', 'Faible', 'Élevé'])
    await page.click('#sheet-thinks .chip:has-text("Élevé")')
    await page.waitForFunction(() => document.querySelector('#chat-model .model-chip__label').textContent === 'Moyen · Élevé')
    await shot(page, 'phone-model-chosen')
    assert.deepEqual(models.calls, [
      ['model', 'chat', 'role:medium'],
      ['think', 'chat', 'high']
    ])
    await page.click('#sheet-close')
    assert.equal(await page.isVisible('#sheet'), false)

    // Le Vocal a son propre réglage, comme l'Agent vocal du PC.
    await page.click('.tabbar__item[data-target="voice"]')
    assert.equal(await page.textContent('#voice-model .model-chip__label'), 'Auto')
    await page.click('#voice-model')
    await page.waitForSelector('#sheet:not([hidden]) .sheet__row')
    assert.match(await page.textContent('#sheet-scope'), /Agent vocal du PC/)
    await page.click('.sheet__row:has-text("Faible")')
    await page.waitForFunction(() => document.querySelector('#voice-model .model-chip__label').textContent === 'Faible')
    assert.deepEqual(models.calls.at(-1), ['model', 'voice', 'role:flash'])
    await page.click('.sheet__row:has-text("Muse Glimmer 1.5")')
    await page.waitForFunction(() => document.querySelector('#voice-model .model-chip__label').textContent === 'Muse Glimmer 1.5')
    assert.deepEqual(models.calls.at(-1), ['model', 'voice', 'muse-glimmer-1.5:30b-q4_K'])
  })
})

test('l’icône Chat est un tracé complet, pas une bulle coupée', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    // Rendue en grand puis lue pixel par pixel : les quatre bords de la bulle doivent être dessinés.
    const edges = await page.evaluate(async () => {
      const svg = document.querySelector('.tabbar__item[data-target="chat"] svg').cloneNode(true)
      svg.setAttribute('width', '240')
      svg.setAttribute('height', '240')
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      svg.querySelector('path').setAttribute('fill', '#000')
      const img = new Image()
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML)
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 240
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const ink = (x, y) => ctx.getImageData(x, y, 1, 1).data[3] > 128
      // Milieu de chaque bord de la bulle (bulle de 2 à 22 sur 2 à 18 dans la grille 24, épaisseur 2).
      return { left: ink(30, 90), right: ink(210, 90), top: ink(120, 30), bottom: ink(120, 170) }
    })
    assert.deepEqual(edges, { left: true, right: true, top: true, bottom: true })
  })
})

test('Chat : la réponse en Markdown s’affiche mise en forme (listes, citation, titre), jamais avec des « > - » bruts', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    await page.fill('#input', 'comment faire du pain')
    await page.click('#send')
    await page.waitForSelector('.message--assistant:not(.message--pending) blockquote')
    const last = page.locator('.message--assistant').last()
    assert.equal(await last.locator('blockquote ul li').count(), 2, 'la liste dans la citation est une vraie liste')
    assert.equal(await last.locator('ol li').count(), 2)
    assert.equal(await last.locator('.md-heading').textContent(), 'Le pain maison')
    assert.equal(await last.locator('strong').textContent(), 'farine')
    assert.equal(await last.locator('em').textContent(), 'meilleurdchef.com')
    assert.equal(await last.locator('code').textContent(), '230 °C')
    const text = await last.textContent()
    assert.doesNotMatch(text, /(^|\s)[>#](\s|$)|^\s*-\s/m, 'aucun symbole Markdown brut à l’écran')
    assert.doesNotMatch(text, /\*\*|`/)
    await shot(page, 'phone-markdown')
  })
})

test('PC allumé : point vert ; « Éteindre » demande confirmation, compte à rebours, puis Annuler', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.waitForFunction(() => document.querySelector('#top-status').textContent === 'PC allumé')
    assert.match(await page.getAttribute('#pc-dot', 'class'), /pc-dot--on/)
    await page.click('#power')
    await page.waitForSelector('#power-sheet:not([hidden])')
    assert.deepEqual(received.power, [], 'ouvrir le panneau n’éteint rien : il faut confirmer')
    await shot(page, 'phone-power-confirm')
    await page.click('#power-confirm')
    await page.waitForSelector('#power-cancel:not([hidden])')
    assert.deepEqual(received.power, [['shutdown', 60]])
    await page.waitForFunction(() => /Extinction du PC dans 0:[0-5]\d/.test(document.querySelector('#top-status').textContent))
    assert.match(await page.getAttribute('#pc-dot', 'class'), /pc-dot--pending/)
    await shot(page, 'phone-power-pending')
    await page.click('#power-cancel')
    await page.waitForSelector('#power-sheet', { state: 'hidden' })
    await page.waitForFunction(() => document.querySelector('#top-status').textContent === 'PC allumé')
    assert.deepEqual(received.power, [['shutdown', 60], ['cancel']])
  })
})

test('PC éteint : la page s’ouvre quand même (copie sur le téléphone) et le dit clairement', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    // La copie de la page doit être en place (sinon, PC éteint, le téléphone n'aurait qu'une erreur).
    await page.waitForFunction(() => Boolean(navigator.serviceWorker && navigator.serviceWorker.controller), null, { timeout: 10000 })
    await page.waitForFunction(() => document.querySelector('#top-status').textContent === 'PC allumé')
    // Le PC s'éteint : plus rien ne répond à son adresse.
    await server.close()
    await page.reload()
    await page.waitForSelector('#app:not([hidden])')
    await page.waitForSelector('#offline:not([hidden])')
    assert.match(await page.textContent('#offline'), /Ton PC ne répond pas : il est éteint/)
    assert.equal(await page.textContent('#top-status'), 'PC éteint ou injoignable')
    assert.match(await page.getAttribute('#pc-dot', 'class'), /pc-dot--off/)
    assert.equal(await page.isDisabled('#power'), true, 'rien à éteindre')
    await shot(page, 'phone-offline')
    // Écrire quand même : un message clair, pas « Load failed ».
    await page.fill('#input', 'tu es là ?')
    await page.click('#send')
    await page.waitForSelector('.message--error')
    assert.match(await page.textContent('.message--error'), /Ton PC ne répond pas/)
  })
})

test('design de Jaris (étape 373) : gris neutres, aucune couleur vive, et le thème du téléphone suivi', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    for (const scheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme: scheme })
      for (const tab of ['chat', 'voice', 'image', 'video']) {
        await page.click(`.tabbar__item[data-target="${tab}"]`)
        await page.waitForSelector(`#tab-${tab}:not([hidden])`)
        await shot(page, `phone-theme-${scheme}-${tab}`)
        const found = await page.evaluate(() => {
          const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 4).map(Number)
          const vivid = []
          for (const el of document.querySelectorAll('#app *:not(svg *):not(img)')) {
            const box = el.getBoundingClientRect()
            if (!box.width || !box.height) continue
            const cs = getComputedStyle(el)
            for (const prop of ['color', 'background-color', 'border-top-color']) {
              const [r, g, b, a = 1] = rgb(cs[prop])
              if (a < 0.05) continue
              // Les couleurs de sens (point vert du PC allumé) sont permises ; aucune autre teinte vive.
              if (el.classList.contains('pc-dot')) continue
              if (Math.max(r, g, b) - Math.min(r, g, b) > 40) vivid.push(`${el.className || el.tagName} ${prop} ${cs[prop]}`)
            }
          }
          const [br, bg, bb] = rgb(getComputedStyle(document.body).backgroundColor)
          return { vivid, bodyLight: (br + bg + bb) / 3 }
        })
        assert.deepEqual(found.vivid, [], `${scheme}/${tab} : aucune couleur vive`)
        if (scheme === 'dark') assert.ok(found.bodyLight < 60, `${scheme} : fond sombre (${found.bodyLight})`)
        else assert.ok(found.bodyLight > 240, `${scheme} : fond clair (${found.bodyLight})`)
      }
    }
  })
})

test('façon Muse (étape 374) : carte d’action pendant le travail, réponse en carte, bouton Vocal dans la barre', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.fill('#input', scheme === 'light' ? 'comment faire du pain' : 'dessine un chat')
      await page.click('#send')
      // Pendant le travail : une carte avec l'orbe qui tourne, « Jaris » et l'étape en cours.
      await page.waitForFunction(() => /Recherche sur le web/.test(document.querySelector('.message--pending')?.textContent || ''))
      const card = await page.evaluate(() => {
        const item = document.querySelector('.message--pending')
        return {
          tile: Boolean(item.querySelector('.message__tile canvas')),
          title: item.querySelector('.message__title')?.textContent,
          status: item.querySelector('.message__body')?.textContent
        }
      })
      assert.deepEqual(card, { tile: true, title: 'Jaris', status: 'Recherche sur le web…' })
      await page.waitForTimeout(400)
      await shot(page, `phone-muse-${scheme}-working`)
      await page.waitForFunction(() => !document.querySelector('.message--pending'))
      await page.waitForTimeout(400)
      await shot(page, `phone-muse-${scheme}-reply`)
      // La réponse est une carte (fond et ombre), distincte de la page ; la demande, une bulle grise à droite.
      const look = await page.evaluate(() => {
        const reply = getComputedStyle(document.querySelector('.message--assistant:last-child'))
        const page = getComputedStyle(document.body).backgroundColor
        const user = document.querySelector('.message--user').getBoundingClientRect()
        return { replyBg: reply.backgroundColor, page, shadow: reply.boxShadow, userRight: window.innerWidth - user.right }
      })
      assert.notEqual(look.replyBg, look.page, `${scheme} : la réponse se détache de la page`)
      assert.notEqual(look.shadow, 'none', `${scheme} : la réponse a une ombre douce`)
      assert.ok(look.userRight < 30, `${scheme} : la demande est collée à droite`)
    }
  })
})

// Étape 584 (Léo : « sur le PC, le bouton à droite enregistre un vocal et l'écrit, puis on peut l'envoyer ; sur le
// téléphone ça met directement dans le mode vocal ») : le bouton du champ dicte, comme sur le PC.
test('étape 584 : le bouton du champ dicte — toucher, parler, toucher encore : le texte s’écrit dans le champ, rien n’est envoyé', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    await page.fill('#input', 'Note :')
    await page.click('#dictate')
    await page.waitForFunction(() => document.querySelector('#dictate').getAttribute('data-state') === 'recording')
    assert.equal(await page.getAttribute('#dictate', 'aria-pressed'), 'true')
    assert.equal(await page.isVisible('#tab-chat'), true, 'on reste dans le Chat (plus de saut vers le Vocal)')
    await page.waitForTimeout(1200) // le faux micro de Chromium envoie un son
    await page.click('#dictate')
    await page.waitForFunction(() => document.querySelector('#input').value.includes('allume la lumière'))
    assert.equal(await page.inputValue('#input'), 'Note : allume la lumière', 'ajouté au texte déjà tapé')
    assert.equal(received.wavBytes.length, 1, 'un WAV transcrit sur le PC')
    assert.equal(received.messages.length, 0, 'rien n’est envoyé à Jaris avant « Envoyer »')
    assert.equal(await page.getAttribute('#dictate', 'data-state'), 'idle')
    // Quitter le Chat pendant une dictée coupe le micro.
    await page.click('#dictate')
    await page.waitForFunction(() => document.querySelector('#dictate').getAttribute('data-state') === 'recording')
    await page.click('.tabbar__item[data-target="image"]')
    assert.equal(await page.getAttribute('#dictate', 'data-state'), 'idle')
  })
})

test('orbe (étape 391) : le même dessin animé que le PC, centré dans sa case, qui change pendant le travail', options, async () => {
  await withPhone(async ({ page, server, base }) => {
    await open(page, server, base)
    // Une orbe dessinée = des pixels de couleur au centre du canvas (jamais une image du logo qui tourne).
    const drawn = (selector) =>
      page.evaluate((sel) => {
        const canvas = document.querySelector(sel)
        if (!canvas || canvas.tagName !== 'CANVAS' || !canvas.width) return 0
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
        let lit = 0
        for (let i = 3; i < data.length; i += 4) if (data[i] > 40) lit++
        return lit
      }, selector)
    await page.waitForTimeout(300)
    assert.ok((await drawn('#top-orb')) > 50, 'l’orbe de l’en-tête est dessinée')
    assert.equal(await page.getAttribute('#top-orb', 'data-emotion'), 'idle')
    assert.equal(await page.$('img[src="/logo.png"]'), null, 'plus aucune image du logo à faire tourner')
    // Elle bouge : deux instants différents ne donnent pas la même image.
    const frame = () => page.evaluate(() => document.querySelector('#top-orb').toDataURL())
    const a = await frame()
    await page.waitForTimeout(400)
    assert.notEqual(await frame(), a, 'l’orbe est animée')

    await page.fill('#input', 'comment faire du pain')
    await page.click('#send')
    await page.waitForSelector('.message--pending .message__tile canvas')
    assert.equal(await page.getAttribute('#top-orb', 'data-emotion'), 'thinking', 'en-tête : Jaris réfléchit')
    const centered = await page.evaluate(() => {
      const tile = document.querySelector('.message--pending .message__tile').getBoundingClientRect()
      const orb = document.querySelector('.message--pending .message__tile canvas').getBoundingClientRect()
      return {
        dx: Math.abs(tile.left + tile.width / 2 - (orb.left + orb.width / 2)),
        dy: Math.abs(tile.top + tile.height / 2 - (orb.top + orb.height / 2))
      }
    })
    assert.ok(centered.dx < 0.6 && centered.dy < 0.6, `orbe centrée dans sa case (écart ${centered.dx}, ${centered.dy})`)
    await page.waitForTimeout(200)
    assert.ok((await drawn('.message--pending .message__tile canvas')) > 20, 'l’orbe de la carte est dessinée')
    // Étape 392 (Léo : « pourquoi il n'y a pas de cercle au milieu ») : même en petit, le centre est dessiné.
    const middle = await page.evaluate(() => {
      const canvas = document.querySelector('.message--pending .message__tile canvas')
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      const c = canvas.width / 2
      let lit = 0
      for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++)
          if (Math.hypot(x - c, y - c) < c * 0.28 && data[(y * canvas.width + x) * 4 + 3] > 60) lit++
      return lit
    })
    assert.ok(middle > 10, `le cercle du milieu est dessiné (${middle} pixels)`)
    await page.waitForFunction(() => !document.querySelector('.message--pending'))
    assert.equal(await page.getAttribute('#top-orb', 'data-emotion'), 'idle', 'en-tête : retour au repos')
  })
})

// Étape 582-583 (Léo, captures de Muse : « à gauche, c'est conversation ») : le menu en haut à gauche liste les conversations.
test('étape 583 : le menu (rond de verre) liste les conversations ; en ouvrir une ou en créer une affiche le Chat ; fond et Échap le ferment', options, async () => {
  await withPhone(async ({ page, server, base, received }) => {
    await open(page, server, base)
    assert.equal(await page.isVisible('#drawer'), false)
    const menu = await page.$eval('#menu', (b) => { const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, left: r.left } })
    assert.ok(menu.w >= 44 && menu.h >= 44 && menu.left < 30, 'bouton menu en haut à gauche, assez grand au doigt')
    await page.click('.tabbar__item[data-target="image"]')
    await page.click('#menu')
    await page.waitForSelector('.drawer__conversation')
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await shot(page, 'phone-drawer')
    assert.deepEqual(await page.$$eval('.drawer__conversation', (b) => b.map((x) => x.textContent)), ['Recette du pain', 'Vacances en Bretagne'])
    assert.equal(await page.textContent('.drawer__conversation--active'), 'Recette du pain')
    assert.equal(await page.locator('.drawer__item[data-target]').count(), 0, 'plus les sections de la barre du bas')
    await page.click('.drawer__conversation:has-text("Vacances")')
    await page.waitForSelector('#tab-chat:not([hidden])')
    assert.equal(received.selected, 'c2')
    assert.equal(await page.isVisible('#drawer'), false, 'le menu se ferme')
    await page.waitForFunction(() => /message de c2/.test(document.querySelector('#messages').textContent))
    // Nouvelle conversation : vide, active, en tête de liste.
    await page.click('#menu')
    await page.waitForSelector('.drawer__conversation')
    await page.click('#drawer-new')
    await page.waitForSelector('#drawer', { state: 'hidden' })
    await page.click('#menu')
    await page.waitForFunction(() => document.querySelectorAll('.drawer__conversation').length === 3)
    assert.equal(await page.textContent('.drawer__conversation--active'), 'Nouvelle conversation', 'sans titre : le nom par défaut')
    await page.keyboard.press('Escape')
    assert.equal(await page.isVisible('#drawer'), false, 'Échap ferme')
    await page.click('#menu')
    await page.mouse.click(380, 400)
    assert.equal(await page.isVisible('#drawer'), false, 'le fond ferme')
    // Le verre de la barre du bas : translucide et flouté.
    const glass = await page.$eval('.tabbar', (el) => { const cs = getComputedStyle(el); return { blur: cs.backdropFilter || cs.webkitBackdropFilter, radius: parseFloat(cs.borderTopLeftRadius) } })
    assert.match(glass.blur, /blur/)
    assert.ok(glass.radius >= 30, 'pilule arrondie')
  })
})
