import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 346 — bugs de la voix trouvés par la chasse aux bugs (« ouvre bloc note… Jaris ne répond pas ») :
 * « @ » à la place de mots courants, relance complète quand on reparle pendant la réflexion (actions refaites),
 * réveil par sa propre voix, « J'écoute » bloqué, et ce qui est dit à voix haute absent du Chat.
 */
class FakeVoiceClient extends EventEmitter {
  static last = null
  constructor() {
    super()
    this.paused = false
    this.status = 'ready'
    FakeVoiceClient.last = this
  }
  start() {
    return Promise.resolve()
  }
  stop() {}
  setWakePaused(paused) {
    this.paused = paused
  }
  getStatus() {
    return { state: this.status }
  }
  triggerWake(patient = false) {
    this.triggers = (this.triggers ?? 0) + 1
    this.patient = [...(this.patient ?? []), patient]
  }
}

const noop = () => {}
const harness = { converse: async () => 'Réponse.', describeImage: async () => 'Vu.', exchanges: [], audio: null, journal: [], ttsError: null }
const { VoicePipeline, normalizeSpokenSymbols, isPresenceCheck, wavDurationMs, speechFallbackIdleMs } = loadTsModule('electron/services/voicePipeline.ts', {
  events: { EventEmitter },
  crypto: { randomUUID: () => 'id' },
  './voiceClient': {
    VoiceClient: FakeVoiceClient,
    listeningUnavailableReason: (status) => (status.state === 'ready' ? null : `écoute ${status.state}`)
  },
  './tts': { synthesizeSpeech: async () => { if (harness.ttsError) throw new Error(harness.ttsError); return harness.audio ?? Buffer.from([1, 2, 3, 4]) } },
  './conversationStore': { appendConversationEntry: async () => {}, getActiveConversationId: async () => 'conv' },
  './assistant': {
    converse: (...args) => harness.converse(...args),
    LOOKUP_TOOLS: new Set(['search_web', 'read_web_page', 'recall_memory', 'get_system_stats']),
    stripMarkdownForVoice: (text) => text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^[-*]\s+/gm, '').replace(/\n+/g, ' ').trim()
  },
  './conversationSession': { VOICE_CONTEXT_MAX_AGE_MS: 1, clearSessionHistory: noop, getSessionHistory: async () => [], pushSessionExchange: noop },
  './memoryExtractor': { cancelMemoryExtraction: noop, extractMemoryFromExchange: noop },
  './profileStore': { getProfile: async () => ({ voiceCorrectionEnabled: false }) },
  './hardwareScan': { getLiveGpuStatus: async () => ({ freeVramGb: null, tempC: null }), getModelGpuStatus: async () => ({ freeVramGb: null, tempC: null }) },
  './resourceMonitor': { checkGpuTempSafety: () => ({ action: 'ok' }) },
  './transcriptCorrector': { buildLexicon: () => ({ words: [] }), correctTranscript: (text) => ({ text, changed: false, replaced: [] }) },
  './appLauncher': { installedAppNames: async () => [] },
  './memoryStore': { listMemoryTitles: async () => [] },
  './ollama': { structuredChat: async () => '', preferLoadedModel: async (_c, preferred) => preferred },
  '../config': { config: { ollama: { model: 'm', numCtx: 8192, visionModel: 'vision-par-defaut' } } },
  './vision': { IMAGE_VOICE_SYSTEM_PROMPT: 'prompt-image-voix', describeImage: (...args) => harness.describeImage(...args) },
  './requestJournal': { appendJournal: async (lines) => { harness.journal.push(...lines) }, formatElapsed: () => '' },
  '../../shared/voiceActivity': { activityFromLog: () => null, formatActivity: () => '', thinkingActivity: () => '' }
})

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function started() {
  const pipeline = new VoicePipeline()
  const emotions = []
  pipeline.on('emotion', (emotion) => emotions.push(emotion))
  pipeline.on('exchange', (exchange) => harness.exchanges.push(exchange))
  await pipeline.start()
  return { pipeline, voice: FakeVoiceClient.last, emotions }
}

test('« arobase » n’est remplacé que dans une adresse : les mots courants restent intacts', () => {
  for (const phrase of ['la cuisine arabe est bonne', 'un arbre tombe', "c'est probable", 'une grosse voiture robuste', 'de la prose', 'il faut arroser', 'comment on écrit arobase ?', 'le symbole arobas est rond']) {
    assert.equal(normalizeSpokenSymbols(phrase), phrase)
  }
  assert.equal(normalizeSpokenSymbols('jean point dupont arobase gmail point com'), 'jean point dupont @ gmail point com')
  assert.equal(normalizeSpokenSymbols('écris à paul rubaze exemple.fr'), 'écris à paul @ exemple.fr')
  assert.equal(normalizeSpokenSymbols('marie arobaz mondomaine point fr'), 'marie @ mondomaine point fr')
})

test('une vérification de présence pendant la réflexion ne relance rien', async () => {
  assert.ok(isPresenceCheck('Jaris'))
  assert.ok(isPresenceCheck("Tu m'entends ?"))
  assert.ok(isPresenceCheck('Allô Jaris ?'))
  assert.ok(!isPresenceCheck("En fait l'ethereum"))
  let release
  let calls = 0
  harness.converse = async (question, _name, _rem, _log, _history, signal) => {
    calls++
    await new Promise((done) => (release = done))
    assert.equal(signal.aborted, false, 'la réflexion n’a pas été annulée')
    return `Réponse à ${question}`
  }
  const { voice } = await started()
  voice.emit('transcript', 'Quel temps fait-il ?')
  await wait(10)
  voice.emit('transcript', "Tu m'entends ?")
  await wait(10)
  release()
  await wait(20)
  assert.equal(calls, 1)
})

test('après une action sur le PC, une nouvelle phrase devient une nouvelle demande au lieu de tout relancer', async () => {
  const asked = []
  let release
  harness.converse = async (question, _name, _rem, onLog, _history, signal) => {
    asked.push(question)
    if (asked.length === 1) {
      onLog('Outil appelé : set_reminder({"message":"linge","delay_minutes":10})')
      await new Promise((done) => (release = done))
      assert.equal(signal.aborted, false)
    }
    return 'Fait.'
  }
  const { voice } = await started()
  voice.emit('transcript', 'Rappelle-moi le linge dans 10 minutes')
  await wait(10)
  voice.emit('transcript', 'Et quelle heure est-il ?')
  await wait(10)
  release()
  await wait(30)
  assert.deepEqual(asked, ['Rappelle-moi le linge dans 10 minutes', 'Et quelle heure est-il ?'], 'le rappel n’est pas reposé une seconde fois')
})

test('sans action, une phrase dite juste après se fusionne toujours avec la question (comportement d’avant)', async () => {
  const asked = []
  harness.converse = async (question, _n, _r, _l, _h, signal) => {
    asked.push(question)
    if (asked.length === 1) await new Promise((done) => signal.addEventListener('abort', done))
    if (signal.aborted) throw new Error('annulé')
    return 'ok'
  }
  const { voice } = await started()
  voice.emit('transcript', 'Quel est le prix du bitcoin')
  await wait(10)
  voice.emit('transcript', "en fait l'ethereum")
  await wait(30)
  assert.deepEqual(asked, ['Quel est le prix du bitcoin', "Quel est le prix du bitcoin. en fait l'ethereum"])
})

test('Jaris ne s’écoute pas parler : l’écoute du nom est coupée pendant la réponse, puis reprise au repos', async () => {
  harness.converse = async () => 'Je suis Jaris.'
  harness.exchanges = []
  const { pipeline, voice } = await started()
  voice.emit('transcript', 'Comment tu t’appelles ?')
  await wait(30)
  assert.equal(voice.paused, true, 'pendant la lecture')
  pipeline.notifyAudioEnded()
  await wait(450)
  assert.equal(voice.paused, false, 'repris après la fin de la lecture')
  assert.deepEqual(harness.exchanges, [{ transcript: 'Comment tu t’appelles ?', reply: 'Je suis Jaris.' }], 'le Chat est prévenu')
  // Suspendue (Chat ouvert), l'écoute reste coupée même après la fin de la lecture.
  pipeline.setListeningSuspended(true)
  assert.equal(voice.paused, true)
})

test('« J’écoute » ne reste jamais bloqué : suspension, phrase ignorée, programme d’écoute arrêté', async () => {
  const { pipeline, voice, emotions } = await started()
  voice.emit('wake')
  assert.equal(emotions.at(-1), 'listening')
  pipeline.setListeningSuspended(true)
  await wait(5)
  assert.equal(emotions.at(-1), 'idle', 'suspendu en pleine écoute')

  pipeline.setListeningSuspended(false)
  voice.emit('wake')
  // La phrase arrive juste après la suspension, sans passer par setListeningSuspended (course entre les deux).
  pipeline.suspended = true
  voice.emit('transcript', 'bonjour')
  await wait(5)
  assert.equal(emotions.at(-1), 'idle', 'phrase reçue pendant la suspension')

  pipeline.setListeningSuspended(false)
  voice.emit('wake')
  voice.status = 'failed'
  voice.emit('status')
  await wait(5)
  assert.equal(emotions.at(-1), 'idle', 'programme d’écoute en échec')
})

test('le retour au repos vient toujours du processus principal : plus de minuteur local dans l’écran', async () => {
  const { readFileSync } = await import('node:fs')
  const store = readFileSync(new URL('../src/store/useJarisStore.ts', import.meta.url), 'utf8')
  assert.ok(!/setTimeout/.test(store), 'aucun minuteur qui remettrait « idle » sans prévenir le processus principal')
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  assert.match(main, /pipeline\.on\('exchange',[\s\S]{0,200}chatSession\.addSpokenExchange\(transcript, reply\)[\s\S]{0,80}chatHistoryChanged/)
})

test('« + » sans réponse du programme d’écoute (micro débranché) : retour au repos, jamais un widget déplié pour rien', async (t) => {
  const { pipeline, voice, emotions } = await started()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  pipeline.triggerWake()
  assert.equal(voice.triggers, 1)
  const before = emotions.length
  t.mock.timers.tick(3_900)
  assert.equal(emotions.length, before, 'pas avant le délai')
  t.mock.timers.tick(200)
  t.mock.timers.tick(0)
  assert.equal(emotions.length, before + 1, 'retour au repos annoncé : le widget se replie')
  assert.equal(emotions.at(-1), 'idle')

  // Le programme répond « wake » : le délai est annulé, l'écoute continue normalement.
  pipeline.triggerWake()
  voice.emit('wake')
  const listening = emotions.length
  t.mock.timers.tick(10_000)
  assert.equal(emotions[listening - 1], 'listening')
  assert.equal(emotions.length, listening, 'l’écoute n’est pas coupée par le délai de « + »')
  pipeline.stop()
})


test('programme d’écoute arrêté tout seul après avoir marché : « crashed » (relancé par main.ts), jamais un échec au démarrage', async () => {
  const { pipeline, voice } = await started()
  const crashes = []
  pipeline.on('crashed', () => crashes.push(1))
  voice.status = 'failed'
  voice.emit('status', { state: 'failed' })
  assert.equal(crashes.length, 0, 'jamais vu prêt : un échec au démarrage n’est pas relancé en boucle')
  voice.status = 'ready'
  voice.emit('status', { state: 'ready' })
  voice.status = 'failed'
  voice.emit('status', { state: 'failed' })
  assert.equal(crashes.length, 1)
  pipeline.stop()
  voice.emit('status', { state: 'failed' })
  assert.equal(crashes.length, 1, 'un arrêt voulu n’est pas un plantage')

  const main = (await import('node:fs')).readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const handler = main.slice(main.indexOf("pipeline.on('crashed'"), main.indexOf("pipeline.on('crashed'") + 600)
  assert.match(handler, /VOICE_RESTART_MIN_INTERVAL_MS/, 'au plus une relance par minute')
  assert.match(handler, /startVoicePipeline\(\)/)
})

/** Un WAV PCM 8 bits mono à 1 000 Hz (petit, mais d'une durée réelle de `ms`), avec un bloc `LIST` avant les données comme en écrivent certains outils. */
function wav(ms, { list = false, lyingSize = false } = {}) {
  const rate = 1000
  const data = Math.round((ms / 1000) * rate)
  const extra = list ? 8 + 4 : 0
  const b = Buffer.alloc(44 + extra + data, 128)
  b.write('RIFF', 0, 'ascii')
  b.writeUInt32LE(36 + extra + data, 4)
  b.write('WAVE', 8, 'ascii')
  b.write('fmt ', 12, 'ascii')
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate, 28)
  b.writeUInt16LE(1, 32)
  b.writeUInt16LE(8, 34)
  let at = 36
  if (list) {
    b.write('LIST', at, 'ascii')
    b.writeUInt32LE(4, at + 4)
    b.write('INFO', at + 8, 'ascii')
    at += 12
  }
  b.write('data', at, 'ascii')
  b.writeUInt32LE(lyingSize ? 0xffffffff : data, at + 4)
  return b
}

test('étape 413 : la durée d’un WAV est lue dans ses en-têtes (bloc en plus, taille fausse d’un fichier écrit en flux, pas un WAV)', () => {
  assert.equal(wavDurationMs(wav(61_500)), 61_500)
  assert.equal(wavDurationMs(wav(3_000, { list: true })), 3_000)
  assert.equal(wavDurationMs(wav(2_000, { lyingSize: true })), 2_000)
  assert.equal(wavDurationMs(Buffer.from([1, 2, 3, 4])), null)
  assert.equal(wavDurationMs(Buffer.from('RIFF....WAVEdata')), null)
  // Filet : la durée du son + 5 s, jamais moins de 20 s ; son illisible → estimée d'après le texte.
  assert.equal(speechFallbackIdleMs(wav(61_500), ''), 66_500)
  assert.equal(speechFallbackIdleMs(wav(4_000), ''), 20_000)
  assert.equal(speechFallbackIdleMs(Buffer.from([1]), 'x'.repeat(600)), 65_000)
})

test('étape 413 : une réponse parlée d’une minute ne repasse PAS au repos au bout de 20 s, seulement à la fin de la lecture', async (t) => {
  harness.audio = wav(60_000)
  harness.converse = async () => 'Une très longue réponse.'
  try {
    const { pipeline, voice, emotions } = await started()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const replied = new Promise((done) => pipeline.once('reply', done))
    voice.emit('transcript', 'Raconte-moi une longue histoire')
    for (let i = 0; i < 50 && !voice.paused; i++) {
      t.mock.timers.tick(100)
      await new Promise((done) => setImmediate(done))
    }
    await replied
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done))
    assert.equal(voice.paused, true, 'l’écoute du nom est coupée pendant que Jaris parle')
    const spoken = emotions.length
    t.mock.timers.tick(30_000)
    assert.ok(!emotions.slice(spoken).includes('idle'), 'toujours en train de parler à 30 s')
    assert.equal(voice.paused, true, 'l’écoute du nom ne se rouvre pas en pleine phrase')
    t.mock.timers.tick(25_000)
    assert.ok(!emotions.slice(spoken).includes('idle'), 'ni à 55 s')
    // La vraie fin de lecture arrive du renderer : retour au repos juste après.
    pipeline.notifyAudioEnded()
    t.mock.timers.tick(500)
    assert.equal(emotions.at(-1), 'idle')
    assert.equal(voice.paused, false, 'écoute du nom rouverte après la phrase')
  } finally {
    harness.audio = null
  }
})

test('étape 413 : sans signal de fin de lecture (fenêtre fermée), le filet attend la durée du son + 5 s', async (t) => {
  harness.audio = wav(45_000)
  harness.converse = async () => 'Réponse longue.'
  try {
    const { pipeline, voice, emotions } = await started()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const replied = new Promise((done) => pipeline.once('reply', done))
    voice.emit('transcript', 'Explique-moi tout')
    for (let i = 0; i < 50 && !voice.paused; i++) {
      t.mock.timers.tick(100)
      await new Promise((done) => setImmediate(done))
    }
    await replied
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done))
    const spoken = emotions.length
    t.mock.timers.tick(49_000)
    assert.ok(!emotions.slice(spoken).includes('idle'), 'pas avant la fin du son + marge')
    t.mock.timers.tick(1_500)
    assert.equal(emotions.at(-1), 'idle')
  } finally {
    harness.audio = null
  }
})

// Étape 505 (Léo : « je demande des questions, ça fait toujours Oups, et dans Demandes je vois les réponses ») : la réponse
// était donnée, la lecture à voix haute échouait — sans que sa raison soit écrite dans le journal des demandes.
test('étape 505 : lecture à voix haute impossible — « Oups », et la VRAIE raison écrite dans le journal des demandes', async () => {
  harness.converse = async () => 'Il est 19 h 35.'
  harness.journal = []
  harness.ttsError = 'Le modèle de voix est introuvable : C:\\Users\\leo\\.jaris\\supertonic'
  try {
    const { voice, emotions } = await started()
    voice.emit('transcript', 'Quelle heure est-il ?')
    await wait(50)
    assert.equal(emotions.at(-1), 'surprised')
    assert.ok(harness.journal.includes(`Voix — lecture à voix haute impossible : ${harness.ttsError}`), harness.journal.join(' | '))
    // Et une erreur du programme d'écoute aussi.
    voice.emit('error', new Error('micro débranché'))
    await wait(10)
    assert.ok(harness.journal.includes("Voix — erreur de l'écoute : micro débranché"))
  } finally {
    harness.ttsError = null
  }
})

// Étape 542 (« Montrer à Jaris ») : la zone entourée part avec la phrase dite suivante vers le modèle de vision (même
// chemin que l'image jointe du Chat), puis elle est oubliée — jamais réutilisée pour une demande sans rapport.
test('étape 542 : la zone montrée est lue avec la phrase suivante, une seule fois', async () => {
  const asked = []
  const seen = []
  harness.converse = async (question) => {
    asked.push(question)
    return 'Réponse normale.'
  }
  harness.describeImage = async (image, question, model, prompt) => {
    seen.push([image, question, model, prompt])
    return 'C’est un tableau de Van Gogh.'
  }
  const { pipeline, voice } = await started()
  const announced = []
  pipeline.on('shownImage', (image) => announced.push(image))
  pipeline.setShownImage('ZONE')
  voice.emit('transcript', 'C’est quel tableau ?')
  await wait(30)
  assert.deepEqual(seen, [['ZONE', 'C’est quel tableau ?', 'vision-par-defaut', 'prompt-image-voix']])
  assert.deepEqual(asked, [], 'la conversation normale n’a pas répondu à la place de la vision')
  assert.deepEqual(announced, ['ZONE', null], 'la vignette disparaît une fois la zone lue')
  voice.emit('transcript', 'Et quelle heure est-il ?')
  await wait(30)
  assert.equal(seen.length, 1, 'la zone n’est pas relue pour la demande suivante')
  assert.deepEqual(asked, ['Et quelle heure est-il ?'])
})

test('étape 542 : une zone montrée sans phrase dite est oubliée', async () => {
  harness.describeImage = async () => assert.fail('rien à lire')
  const { pipeline, voice } = await started()
  const announced = []
  pipeline.on('shownImage', (image) => announced.push(image))
  pipeline.setShownImage('ZONE')
  voice.emit('transcript', '')
  await wait(30)
  assert.deepEqual(announced, ['ZONE', null])
})

// Étape 545 (audit) : si le modèle de vision échouait, la zone restait en attente — toutes les demandes vocales
// suivantes (« ouvre Spotify », « quelle heure est-il ») repartaient vers la vision avec l'ancienne capture.
test('étape 545 : une lecture de la zone qui échoue l’oublie quand même ; la demande suivante va à la conversation', async () => {
  const asked = []
  let reads = 0
  harness.converse = async (question) => {
    asked.push(question)
    return 'Réponse normale.'
  }
  harness.describeImage = async () => {
    reads++
    throw new Error('modèle de vision introuvable')
  }
  const { pipeline, voice } = await started()
  const announced = []
  pipeline.on('shownImage', (image) => announced.push(image))
  pipeline.setShownImage('ZONE')
  voice.emit('transcript', 'C’est quoi ce bouton ?')
  await wait(30)
  assert.deepEqual(announced, ['ZONE', null], 'zone oubliée malgré l’échec')
  voice.emit('transcript', 'Ouvre Spotify')
  await wait(30)
  assert.equal(reads, 1)
  assert.deepEqual(asked, ['Ouvre Spotify'])
})

// Étape 545 (audit) : la réponse sur la zone montrée est DITE — sans gras ni puces lus à voix haute.
test('étape 545 : la réponse sur la zone montrée est dite sans mise en forme', async () => {
  harness.describeImage = async () => '**Le bouton** sert à :\n- envoyer'
  const { pipeline, voice } = await started()
  const replies = []
  pipeline.on('reply', (payload) => replies.push(payload.text ?? payload))
  pipeline.setShownImage('ZONE')
  voice.emit('transcript', 'C’est quoi ?')
  await wait(30)
  assert.ok(harness.exchanges.some((e) => e.reply === 'Le bouton sert à : envoyer'), JSON.stringify(harness.exchanges.at(-1)))
})

// Étape 545 (audit) : l'écoute qui échoue (« Oups ») ou suspendue ne garde pas la zone pour une demande future.
test('étape 545 : une erreur d’écoute oublie la zone montrée', async () => {
  const { pipeline, voice } = await started()
  const announced = []
  pipeline.on('shownImage', (image) => announced.push(image))
  pipeline.setShownImage('ZONE')
  voice.emit('error', new Error('micro débranché'))
  assert.deepEqual(announced, ['ZONE', null])
})

test('étape 542 : après « Montrer à Jaris », l’écoute est patiente ; la touche + reste immédiate', async () => {
  const { pipeline, voice } = await started()
  pipeline.triggerWake()
  pipeline.triggerWake(true)
  assert.deepEqual(voice.patient, [false, true])
})

// Étape 547 (audit) : « Jaris, tu m'entends ? » pendant une longue réflexion laissait « J'écoute » affiché jusqu'à la
// réponse ; un rappel qui sonnait pendant la réflexion repliait le widget au repos alors que Jaris travaillait encore.
test('étape 547 : pendant la réflexion, l’orbe revient à « réfléchit » après le mot d’activation ou un rappel', async () => {
  let release
  harness.converse = async () => {
    await new Promise((done) => (release = done))
    return 'Voilà.'
  }
  const { pipeline, voice, emotions } = await started()
  // try/finally : une assertion ratée ne doit pas laisser la réflexion en attente (node --test ne finirait jamais).
  try {
    voice.emit('transcript', 'Quel temps fait-il ?')
    await wait(10)
    voice.emit('wake')
    assert.equal(emotions.at(-1), 'listening')
    voice.emit('transcript', "Tu m'entends ?")
    await wait(10)
    assert.equal(emotions.at(-1), 'thinking', 'Jaris réfléchit toujours')
    await pipeline.announceReminder('Sortir le linge')
    // La lecture du rappel est finie (l'écran prévient) : retour à l'état réel.
    pipeline.notifyAudioEnded()
    await wait(500)
    assert.equal(emotions.at(-1), 'thinking', 'le rappel dit, Jaris réfléchit toujours')
  } finally {
    release?.()
    await wait(30)
    pipeline.stop()
  }
})

// --- Étape 589 (Léo : « quand on clique sur l'orbe, il doit s'arrêter s'il est en train de bosser, ou écouter s'il ne
// fait rien ») ---

test('étape 589 : clic sur l’orbe pendant la réflexion — tout s’arrête, rien n’est dit ni relancé', async () => {
  let signalSeen = null
  let release
  harness.converse = async (_q, _n, _r, _log, _h, signal) => {
    signalSeen = signal
    await new Promise((done) => {
      release = done
      signal.addEventListener('abort', () => done())
    })
    throw new Error('aborted')
  }
  const replies = []
  const { pipeline, voice, emotions } = await started()
  pipeline.on('reply', (r) => replies.push(r))
  voice.emit('transcript', 'Ouvre le Bloc-notes et écris un poème')
  await wait(10)
  voice.emit('transcript', 'et ajoute un titre') // phrase gardée pour après : elle ne doit PAS repartir
  await wait(10)
  assert.equal(pipeline.stopCurrent(), true)
  assert.equal(signalSeen.aborted, true, 'la réflexion (et le pilotage) reçoivent l’annulation')
  assert.equal(emotions.at(-1), 'idle', 'l’orbe repasse au repos tout de suite')
  await wait(30)
  assert.equal(replies.length, 0, 'rien n’est dit')
  assert.equal(emotions.at(-1), 'idle', 'pas de relance avec la phrase gardée')
  assert.equal(pipeline.stopCurrent(), false, 'plus rien à arrêter : le clic suivant écoute')
  release?.()
})

test('étape 589 : clic pendant que Jaris parle — il se tait (repos) ; au repos, rien à arrêter', async () => {
  harness.converse = async () => 'Voici la réponse.'
  const { pipeline, voice, emotions } = await started()
  assert.equal(pipeline.stopCurrent(), false, 'au repos : le clic sert à écouter')
  voice.emit('transcript', 'Quelle heure est-il ?')
  await wait(30)
  assert.equal(emotions.at(-1), 'happy', 'Jaris parle')
  assert.equal(pipeline.stopCurrent(), true)
  assert.equal(emotions.at(-1), 'idle', 'repos : l’écran coupe la voix')
  assert.equal(voice.paused, false, 'l’écoute du nom reprend')
})
