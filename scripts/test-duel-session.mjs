import assert from 'node:assert/strict'
import test from 'node:test'
import { i18nModules, loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 355 — une session de Duel de bout en bout, avec de faux Ollama/converse/profil : préparation (téléchargements
 * sans nom), A puis B (chacun avec SON modèle, sans raccourci de Jaris, jamais d'extinction du PC), vote, duel suivant,
 * fin avec les noms révélés et le choix de Jaris mis à jour, suppression des modèles téléchargés.
 *
 * Le point le plus important : l'écran ne reçoit JAMAIS le nom d'un modèle avant la fin (Léo : « anonyme »).
 */
const duelModule = loadTsModule('shared/duel.ts')
const effortModule = loadTsModule('shared/effort.ts')
/**
 * Étape 365 : ce que chaque faux modèle annonce de sa réflexion (`/api/show`) — un modèle à niveaux comme qwen3.8, un
 * modèle « avec ou sans » comme gemma4, un modèle sans réflexion, et un modèle à deux niveaux seulement.
 */
const THINKING = {
  // Les défauts tels qu'Ollama les annonce vraiment (server/model_thinking.go : « medium » pour qwen3.8, « activée »
  // pour un modèle avec ou sans comme gemma4).
  'alpha-model:3b': effortModule.parseModelThinking({ capabilities: ['thinking'], thinking: { values: [false, 'low', 'medium', 'xhigh'], default: 'medium' } }),
  'bravo-model:8b': effortModule.parseModelThinking({ capabilities: ['thinking'], thinking: { values: [false, true], default: true } }),
  'charlie-model:4b': effortModule.parseModelThinking({ capabilities: ['completion', 'tools'] }),
  'delta-model:7b': effortModule.parseModelThinking({ capabilities: ['thinking'], thinking: { values: ['low', 'high'], default: 'high' } })
}
/** La réflexion attendue pour chacun : l'équivalent de « moyen » dans SES réglages. */
const EXPECTED_THINK = { 'alpha-model:3b': 'medium', 'bravo-model:8b': true, 'charlie-model:4b': false, 'delta-model:7b': 'low' }
const MODELS = ['alpha-model:3b', 'bravo-model:8b', 'charlie-model:4b', 'delta-model:7b']
/** Étape 399 : le refus de Claude (classificateurs de sécurité) pour UN duel, comme le vrai duelJudge.ts. */
class JudgeRefusalError extends Error {
  constructor() {
    super('refusal')
    this.name = 'JudgeRefusalError'
  }
}
/** Étape 476 : une panne de l'API Claude, avec sa nature (comme le vrai duelJudge.ts). */
class JudgeStopError extends Error {
  constructor(message, kind = 'api') {
    super(message)
    this.name = 'JudgeStopError'
    this.kind = kind
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

async function waitFor(predicate, what) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return
    await tick()
  }
  // Étape 365 : la fausse génération de code attend une vraie mise à jour de l'écran (200 ms) — on patiente en vrai temps.
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`jamais arrivé : ${what}`)
}

/**
 * Étape 382 : un faux disque pour la série gardée (duelSeriesStore.ts), qui survit d'un « lancement de Jaris » (setup)
 * à l'autre quand on le passe au suivant. La vraie lecture (parseSeriesSnapshot) relit ce qui a été écrit, comme le
 * vrai fichier : un snapshot qui ne se relit pas ne reprendrait jamais.
 */
const seriesStoreModule = loadTsModule('electron/services/duelSeriesStore.ts', {
  'fs/promises': {},
  path: { join: (...parts) => parts.join('/') },
  './atomicFile': { UNREADABLE_DATA_DIR: 'x', readJsonDataFile: async () => ({ status: 'missing' }), writeFileAtomic: async () => {} },
  './dataLocation': { getDataRoot: () => '/donnees' },
  '../../shared/duel': duelModule
})
function newSeriesStore() {
  const store = { json: null, apps: new Map(), saves: 0, cleared: 0 }
  store.module = {
    SERIES_FORMAT: seriesStoreModule.SERIES_FORMAT,
    SERIES_VERSION: seriesStoreModule.SERIES_VERSION,
    saveSeries: async (snapshot) => {
      store.saves++
      store.json = JSON.stringify(snapshot)
    },
    loadSeries: async () => (store.json === null ? null : seriesStoreModule.parseSeriesSnapshot(JSON.parse(store.json))),
    clearSeries: async () => {
      store.cleared++
      store.json = null
      store.apps.clear()
    },
    saveSeriesApp: async (number, side, html) => {
      store.apps.set(`${number}-${side}`, html)
    },
    readSeriesApp: async (number, side) => store.apps.get(`${number}-${side}`) ?? null
  }
  Object.defineProperty(store, 'snapshot', { get: () => (store.json === null ? null : JSON.parse(store.json)) })
  return store
}

function setup({ installed = [], failPull = [], category = 'conversation', profile: initialProfile, converseImpl, ttsFails = false, blind = false, repairs = true, canDraw = true, vramGb = 8, generateGate = null, seriesStore = newSeriesStore(), freeDiskGb = 100, sizes = null, generateImpl = null, podDiskGb = null, priorVotes = [], judge = null, visionSamples = null } = {}) {
  const calls = { pulls: [], converse: [], generate: [], deleted: [], patches: [], speech: [], drawChecks: 0, awake: [], active: new Map(), mostModels: 0, pulled: [], vision: [] }
  let ollamaDown = false
  const votes = [...priorVotes]
  // Étape 399 : les votes proposés par Claude, et ce que le faux Claude a reçu.
  const reviews = []
  calls.judge = { questions: [], verdicts: [], advice: [], codeAdvice: [] }
  const apps = new Map()
  const emitted = []
  let profile = initialProfile ?? {
    name: 'Léo',
    models: { flash: 'alpha-model:3b', medium: 'alpha-model:3b', large: 'bravo-model:8b' },
    codeModel: 'bravo-model:8b'
  }
  let installedNow = [...installed]
  let uuid = 0
  const pullGates = new Map()
  const modules = {
    crypto: { randomUUID: () => `uuid-${uuid++}` },
    './assistant': {
      converse: async (...args) => {
        calls.converse.push(args)
        return converseImpl ? converseImpl(...args) : defaultConverse(...args)
      }
    },
    './codeGenerator': {
      generateApp: async (prompt, _onStatus, current, _image, options) => {
        calls.generate.push({ prompt, options, current })
        // Modèles différents qui écrivent en même temps (un même modèle n'est chargé qu'une fois par Ollama).
        calls.active.set(options.model, (calls.active.get(options.model) ?? 0) + 1)
        calls.mostModels = Math.max(calls.mostModels, calls.active.size)
        const done = () => {
          const left = (calls.active.get(options.model) ?? 1) - 1
          if (left > 0) calls.active.set(options.model, left)
          else calls.active.delete(options.model)
        }
        try {
          return await generateBody(prompt, options)
        } finally {
          done()
        }
      }
    },
    './generatedAppPreview': { createGeneratedAppPreview: (html) => { globalThis.__previewsMade = (globalThis.__previewsMade ?? 0) + 1; return `jaris-preview://app/${html.length}/index.html` }, previewAvailable: (url) => !globalThis.__previewsGone && Boolean(url) }
  }
  async function generateBody(prompt, options) {
    // Étape 382 : un modèle qui n'est pas sur le disque ne peut pas écrire (comme le vrai Ollama).
    if (!installedNow.includes(options.model)) {
      calls.notInstalled = (calls.notInstalled ?? 0) + 1
      throw new Error(`model '${options.model}' not found`)
    }
    // Étape 365 : un vrai avancement de génération (CodeGenProgress), réflexion comprise.
    options.onProgress?.({
      label: 'Génération',
      stepIndex: 1,
      stepCount: 2,
      charsWritten: 0,
      thinking: true,
      idleMs: 0,
      elapsedMs: 1000,
      phase: 'thinking',
      thinkingChars: 12400,
      thinkingText: `Je suis ${options.model} et je réfléchis`
    })
    // Le temps qu'une mise à jour parte vers l'écran (au plus une toutes les 120 ms).
    await new Promise((resolve) => setTimeout(resolve, 200))
    // Étape 379 : une génération qui attend qu'on la libère, pour voir A et B travailler en même temps.
    if (generateGate) await generateGate.promise
    if (options.signal?.aborted) throw Object.assign(new Error('arrêté'), { name: 'AbortError' })
    // Étape 382 : Ollama arrêté en pleine série, ou une génération propre au test.
    if (ollamaDown) throw new Error('Ollama ne répond pas')
    if (generateImpl) return generateImpl(prompt, options)
    return { html: `<html><body>${options.model.length}</body></html>`, issues: [], dir: '' }
  }
  Object.assign(modules, {
    // Étape 366 : ce que le PC peut faire tourner (dessin, modèle de vision par défaut).
    '../config': { config: { ollama: { visionModel: 'vision-model:8b' } }, runWithLocalOllama: (fn) => fn(), runWithOllamaHost: (_host, fn) => fn() },
    // Étape 437 : aucune machine louée connectée — tout se passe sur ce PC.
    './remoteMachine': { connectedMachine: () => null, machineFreeDiskGb: async () => null },
    './imageGenerator': {
      imageDrawingAvailable: async () => {
        calls.drawChecks++
        return canDraw
      }
    },
    './hardwareScan': {
      duelMachine: async () => ({ vramGb, ramGb: 32 }),
      duelPrior: (category) => () => (category === 'code' ? 20 : 10),
      getDuelCandidates: async () =>
        MODELS.map((model, index) => ({ model, vramGb: sizes?.[model] ?? index + 2, note: 10 - index, duels: 0, inUse: profile?.models && Object.values(profile.models).includes(model) })),
      imageReadingModels: () => ['vision-model:8b'],
      getDuelModelList: async () => [
        ...MODELS.map((model, index) => ({ model, vramGb: index + 2, reason: null })),
        { model: 'echo-model:70b', vramGb: 42, reason: { kind: 'tooBig', needGb: 42, budgetGb: 23 } }
      ],
      pickModelsForDuelCategory: async () => ({ flash: 'charlie-model:4b', medium: 'charlie-model:4b', large: 'bravo-model:8b', code: 'delta-model:7b', vision: 'charlie-model:4b' })
    },
    './ollama': {
      deleteModel: async (model) => {
        calls.deleted.push(model)
        installedNow = installedNow.filter((m) => m !== model)
      },
      // Étape 365 : `blind` = Ollama ne voit aucun modèle du disque (étapes 289/313) tant qu'il n'a pas été réparé.
      listInstalledModels: async () => (blind ? [] : [...installedNow]),
      repairModelsViewIfNeeded: async () => {
        calls.repairs = (calls.repairs ?? 0) + 1
        if (!repairs) return false
        blind = false
        return true
      },
      getModelThinking: async (model) => THINKING[model] ?? null,
      // Étape 475 : le Duel Vision parle directement au modèle (image + consigne), sans passer par converse().
      chatWithOllama: async (messages, tools, model, think, signal, numCtx, onToken) => {
        calls.vision.push({ messages, tools, model, think })
        onToken?.('Une ')
        await new Promise((resolve) => setTimeout(resolve, 30))
        if (signal?.aborted) throw Object.assign(new Error('arrêté'), { name: 'AbortError' })
        return { role: 'assistant', content: `Une photo décrite (${calls.vision.length}).` }
      },
      fetchOllamaVersion: async () => {
        if (ollamaDown) throw new Error('Ollama ne répond pas')
        return '0.40.10'
      },
      pullModelIfMissing: async (model, _onStatus, onProgress, signal) => {
        calls.pulls.push(model)
        // Comme le vrai : la vue est réparée, et un modèle déjà sur le disque n'est pas retéléchargé (`false`).
        blind = false
        if (installedNow.includes(model)) return false
        if (pullGates.has(model)) await pullGates.get(model).promise
        if (ollamaDown) throw new Error('fetch failed')
        if (signal?.aborted) throw new Error('arrêté')
        onProgress?.({ percent: 50 })
        if (failPull.includes(model)) throw new Error(`pull model manifest: ${model} introuvable`)
        // Étape 383 : le disque d'une machine louée, dont Jaris ne connaît pas la place libre, se remplit.
        if (podDiskGb !== null && installedNow.reduce((sum, m) => sum + (sizes?.[m] ?? 0), 0) + (sizes?.[model] ?? 0) > podDiskGb) {
          throw new Error(`write /root/.ollama/models/blobs/sha256-${model}-partial: no space left on device`)
        }
        installedNow.push(model)
        calls.pulled.push(model)
        return true
      }
    },
    './profileStore': {
      getProfile: async () => profile,
      patchProfile: async (change) => {
        calls.patches.push(change)
        profile = { ...profile, ...change }
        if ('voiceModels' in change && change.voiceModels === undefined) delete profile.voiceModels
        return profile
      }
    },
    './systemResources': {
      DISK_SAFETY_MARGIN_GB: 5,
      // Étape 382 : le disque se remplit à chaque modèle présent et se libère à chaque suppression.
      detectFreeDiskGb: async () => (podDiskGb !== null ? null : sizes ? freeDiskGb - installedNow.reduce((sum, m) => sum + (sizes[m] ?? 0), 0) : freeDiskGb)
    },
    './tools': {
      TOOLS: ['open_app', 'type_text', 'set_reminder', 'shutdown_pc', 'search_web', 'generate_image', 'look_at_screen', 'computer_use_task'].map((name) => ({
        function: { name }
      }))
    },
    './tts': {
      synthesizeSpeech: async (text) => {
        calls.speech.push(text)
        if (ttsFails) throw new Error('voix indisponible')
        return Buffer.from('RIFFwave')
      }
    },
    './claudeKey': { loadClaudeKey: async () => judge?.key ?? null },
    './duelJudge': {
      JUDGE_MODEL: 'claude-sonnet-5-5',
      JudgeRefusalError,
      JudgeStopError,
      // Étape 480 : l'avis sur les deux applications d'un Duel Code.
      adviseCodeDuel: async (key, input, signal) => {
        calls.judge.codeAdvice.push({ key, ...JSON.parse(JSON.stringify(input)) })
        // Étape 488 : le vote automatique fait plusieurs demandes ; chaque test choisit la réponse de la n-ième.
        if (judge?.codeAdviceImpl) return judge.codeAdviceImpl(calls.judge.codeAdvice.length, signal)
        return { outcome: 'b', reason: 'B a un vrai bouton Recommencer.' }
      },
      adviseVisionDuel: async (key, input) => {
        calls.judge.advice.push({ key, ...input })
        if (judge?.adviceImpl) return judge.adviceImpl()
        return { outcome: 'a', reason: 'A voit bien le chat.' }
      },
      writeDuelQuestion: async (key, tools, previous, signal) => {
        calls.judge.questions.push({ key, tools: tools.map((tool) => tool.name), previous: [...previous] })
        if (judge?.questionImpl) return judge.questionImpl(calls.judge.questions.length, signal)
        return `Demande numéro ${calls.judge.questions.length}`
      },
      judgeDuel: async (key, input, signal) => {
        const { prompt, a, b, tools, screens } = input
        calls.judge.verdicts.push({ key, prompt, a: JSON.parse(JSON.stringify(a)), b: JSON.parse(JSON.stringify(b)), tools: tools.map((tool) => tool.name), screens: screens ?? null, followUps: input.followUps ?? null, spoken: input.spoken ?? null, simulated: input.simulated ?? null, model: input.model ?? null, effort: input.effort ?? null })
        if (judge?.verdictImpl) return judge.verdictImpl(calls.judge.verdicts.length, signal)
        return { outcome: 'a', reason: 'A a vraiment ouvert l’application.' }
      }
    },
    './duelAgent': {
      // Étape 504 : le duel Agentique (PC simulé) ; les tests qui l'exercent remplacent runAgentTask.
      pickAgentTask: (played) => (played.has('ouvrir-bloc-notes') ? { id: 'chercher-mail', turns: ['Cherche le mail de Julie', 'Et réponds-lui oui'], variant: 1 } : { id: 'ouvrir-bloc-notes', turns: ['Ouvre le bloc-notes et écris bonjour'], variant: 0 }),
      agentTaskExists: (id) => ['ouvrir-bloc-notes', 'chercher-mail'].includes(id),
      agentTaskChoices: () => [{ id: 'ouvrir-bloc-notes', text: 'Ouvre le bloc-notes et écris bonjour' }, { id: 'chercher-mail', text: 'Cherche le mail de Julie' }],
      agentTaskById: (id) => ({ 'ouvrir-bloc-notes': { id, turns: ['Ouvre le bloc-notes et écris bonjour'], variant: 0 }, 'chercher-mail': { id, turns: ['Cherche le mail de Julie', 'Et réponds-lui oui'], variant: 1 } })[id] ?? null,
      runAgentTask: (...args) => (globalThis.__duelAgentRun ?? (async () => ({ replies: ['fait'], ok: true })))(...args),
      agentToolsForJudge: () => [{ name: 'open_app', description: 'Ouvre une application' }, { name: 'type_text', description: 'Tape du texte' }]
    },
    './duelStore': {
      addDuelReview: async (review) => {
        reviews.push(review)
      },
      getDuelReviews: () => reviews,
      decideDuelReview: async () => true,
      deleteDuelVotes: async () => 0,
      addDuelVote: async (vote) => {
        votes.push(vote)
      },
      getDuelVotes: () => votes,
      getRankingVotes: () => votes,
      getAllDuelVotes: () => votes,
      countPendingDuelVotes: () => 0,
      saveDuelApp: async (id, side, html) => {
        apps.set(`${id}-${side}`, html)
      },
      readDuelApp: async (id, side) => apps.get(`${id}-${side}`) ?? null
    },
    './duelSeriesStore': seriesStore.module,
    '../../shared/duel': duelModule,
    '../../shared/effort': effortModule
  })
  const session = loadTsModule('electron/services/duelSession.ts', modules)
  session.setJudgeScreenSettleMs(0)
  session.setDuelEnvironment({
    onReminderFire: () => {},
    emit: (view) => emitted.push(JSON.parse(JSON.stringify(view))),
    keepAwake: (on) => calls.awake.push(on),
    // Étape 484 : les images proposées des séries Vision.
    ...(visionSamples ? { visionSamples: async () => visionSamples } : {}),
    // Étape 399 : chaque capture rend une image numérotée, et dit ce que faisait le duel à ce moment-là.
    ...(judge?.screens
      ? {
          captureScreen: async () => {
            calls.screens = calls.screens ?? []
            const step = session.getDuelView()?.judge?.step ?? null
            calls.screens.push(step)
            return `image-${calls.screens.length}`
          }
        }
      : {})
  })
  return {
    session,
    calls,
    votes,
    reviews,
    apps,
    emitted,
    get profile() {
      return profile
    },
    get installed() {
      return installedNow
    },
    setOllamaDown(down) {
      ollamaDown = down
    },
    seriesStore,
    gatePull(model) {
      let release
      const promise = new Promise((resolve) => (release = resolve))
      pullGates.set(model, { promise })
      return release
    }
  }
}

/** Le modèle « fait » quelque chose de vérifiable (ouvre le Bloc-notes), écrit sa réponse au fil de l'eau, la rend. */
async function defaultConverse(_prompt, _name, _onReminder, onLog, _history, _signal, _live, _channel, onToken) {
  onLog?.('Modèle choisi à la main : quelque-chose (réflexion : medium)')
  onLog?.('Outil appelé : open_app({"app_name":"Bloc-notes"})')
  onLog?.("Résultat de l'outil : L'application Bloc-notes a été lancée.")
  onToken?.('C’est ')
  onToken?.('ouvert.')
  return 'C’est ouvert.'
}

/** Rien de ce que reçoit l'écran ne contient le nom d'un modèle (ni le tag complet, ni le nom sans tag). */
function assertAnonymous(views, when) {
  const text = JSON.stringify(views)
  for (const model of MODELS) {
    assert.ok(!text.includes(model), `${when} : « ${model} » envoyé à l’écran`)
    assert.ok(!text.includes(model.split(':')[0]), `${when} : « ${model.split(':')[0]} » envoyé à l’écran`)
  }
}

async function readySession(env, count = 4) {
  const started = await env.session.startDuel('conversation', count)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'session prête')
  return started
}

test('anonyme jusqu’au vote, puis noms révélés tout de suite (étape 358, comme Arena), puis duel suivant', async () => {
  const env = setup({ installed: ['alpha-model:3b', 'bravo-model:8b'] })
  const returned = [await readySession(env)]
  // Téléchargés : seulement les deux qui manquaient, et jamais un message qui les nomme.
  assert.deepEqual(env.calls.pulls.sort(), ['charlie-model:4b', 'delta-model:7b'])
  const preparing = env.emitted.filter((v) => v?.phase === 'preparing' && v.preparing)
  assert.ok(preparing.some((v) => v.preparing.total === 2), 'l’avancement du téléchargement est envoyé')

  returned.push(env.session.askDuel('Ouvre le Bloc-notes'))
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  returned.push(env.session.runDuelB())
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B a fini')
  const round = env.session.getDuelView().round
  assert.equal(round.a.text, 'C’est ouvert.')
  assert.deepEqual(round.a.actions, [{ tool: 'open_app', detail: 'Bloc-notes' }], 'ce qu’il a fait sur le PC, à vérifier')
  assertAnonymous(env.emitted, 'avant le vote')
  assertAnonymous(returned, 'réponses aux actions de l’écran avant le vote')
  const voted = await env.session.voteDuel('a')
  // Le vote est enregistré AVANT la révélation : seuls les votes à l'aveugle comptent.
  assert.equal(env.votes.length, 1)
  assert.equal(voted.round.number, 1, 'le même duel, noms révélés')
  assert.deepEqual([voted.round.revealed.a, voted.round.revealed.b, voted.round.revealed.outcome], [env.votes[0].modelA, env.votes[0].modelB, 'a'])
  await assert.rejects(env.session.voteDuel('b'), /déjà voté/, 'pas de second vote une fois les noms connus')
  const next = env.session.nextDuel()
  assert.equal(next.round.number, 2, 'duel suivant')
  assert.equal(next.round.prompt, null)
  assert.equal(next.round.revealed, null)
  assertAnonymous([next], 'duel suivant')
  // Le vote, lui, garde les vrais noms (dans le fichier des votes, jamais à l'écran).
  assert.equal(env.votes.length, 1)
  assert.ok(MODELS.includes(env.votes[0].modelA) && MODELS.includes(env.votes[0].modelB))
  assert.equal(env.votes[0].outcome, 'a')
  assert.equal(env.votes[0].prompt, 'Ouvre le Bloc-notes')
})

test('chaque côté répond avec SON modèle, sans raccourci de Jaris, et sans jamais pouvoir éteindre le PC', async () => {
  const env = setup({ installed: MODELS })
  await readySession(env)
  env.session.askDuel('Salut')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B a fini')
  const [a, b] = env.calls.converse.map((args) => args[11])
  assert.notEqual(a.model, b.model, 'deux modèles différents')
  assert.ok(MODELS.includes(a.model) && MODELS.includes(b.model))
  for (const restrictions of [a, b]) {
    assert.equal(restrictions.modelOnly, true, '« Salut » doit aller au modèle, pas à la réponse toute faite de Jaris')
    assert.equal(restrictions.allowedTools.has('shutdown_pc'), false)
    assert.equal(restrictions.allowedTools.has('open_app'), true)
    assert.equal(restrictions.note, '', 'aucune consigne en plus : le modèle répond comme d’habitude')
    assert.equal(restrictions.journalLabel, 'duel')
    assert.match(restrictions.refusal, /bloqué pendant un duel/)
  }
  // Aucun historique : chaque duel part de zéro, et rien n'entre dans la conversation du Chat.
  assert.deepEqual(env.calls.converse[0][4], [])
  assert.equal(env.calls.converse[0][7], 'chat', 'duel Conversation : comme dans le Chat')
})

test('l’ordre est tenu : B attend A, le vote attend les deux, une seule demande par duel', async () => {
  let releaseA
  const env = setup({
    installed: MODELS,
    converseImpl: (prompt) => (env.calls.converse.length === 1 ? new Promise((resolve) => (releaseA = () => resolve('fini'))) : Promise.resolve('fini'))
  })
  await readySession(env)
  assert.throws(() => env.session.askDuel('   '), /demande/)
  env.session.askDuel('Écris un poème')
  assert.throws(() => env.session.askDuel('Autre chose'), /déjà sa demande/)
  // Le modèle A est vraiment parti (après la lecture de sa réflexion et des outils de ce PC).
  await waitFor(() => env.session.getDuelView().round.a.status === 'running' && typeof releaseA === 'function', 'A tourne')
  assert.throws(() => env.session.runDuelB(), /A doit d.abord finir/)
  await assert.rejects(env.session.voteDuel('a'), /doivent d.abord finir/)
  releaseA()
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  await assert.rejects(env.session.voteDuel('b'), /doivent d.abord finir/, 'B n’a pas encore répondu')
  env.session.runDuelB()
  assert.throws(() => env.session.runDuelB(), /A doit d.abord finir/, 'B ne repart pas deux fois')
})

test('arrêter un modèle : son côté est « arrêté », pas en erreur, et le vote reste possible', async () => {
  const env = setup({
    installed: MODELS,
    converseImpl: (...args) =>
      new Promise((_resolve, reject) => args[5].addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
  })
  await readySession(env)
  env.session.askDuel('Long travail')
  await waitFor(() => env.session.getDuelView().round.a.status === 'running', 'A tourne')
  env.session.stopDuelRun()
  await waitFor(() => env.session.getDuelView().round.a.status === 'stopped', 'A arrêté')
  assert.equal(env.session.getDuelView().round.a.error, null)
})

test('étape 412 : « Changer de modèle » pour B — B bloqué est arrêté et refait par un AUTRE modèle, A garde sa réponse', async () => {
  const env = setup({
    installed: MODELS,
    converseImpl: (...args) =>
      // Le premier B « réfléchit » sans fin (capture de Léo : 39 min) ; tous les autres répondent.
      env.calls.converse.length === 2
        ? new Promise((_resolve, reject) => args[5].addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
        : Promise.resolve('fini')
  })
  await readySession(env)
  assert.throws(() => env.session.swapDuelModel('b'), /Aucun duel/, 'rien à remplacer avant la demande')
  env.session.askDuel('Salut')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'running' && env.calls.converse.length === 2, 'B bloqué')
  assert.equal(env.session.getDuelView().round.canSwap, true, 'le bouton est proposé')
  const firstB = env.calls.converse[1][11].model
  const firstA = env.calls.converse[0][11].model
  const view = env.session.swapDuelModel('b')
  assertAnonymous([view], 'après le changement')
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'le nouveau B a fini')
  assert.equal(env.calls.converse.length, 3, 'seul B est refait, A ne repart pas')
  const newB = env.calls.converse[2][11].model
  assert.notEqual(newB, firstB, 'un autre modèle')
  assert.notEqual(newB, firstA, 'jamais le modèle de A')
  assert.equal(env.calls.converse[2][0], 'Salut', 'même demande')
  const round = env.session.getDuelView().round
  assert.equal(round.a.text, 'fini', 'A garde sa réponse')
  assert.equal(round.b.text, 'fini')
  // Le vote compte la NOUVELLE paire.
  await env.session.voteDuel('b')
  const revealed = env.session.getDuelView().round.revealed
  assert.deepEqual([revealed.a, revealed.b], [firstA, newB])
  assert.equal(env.session.getDuelView().round.canSwap, false, 'après le vote : trop tard')
  assert.throws(() => env.session.swapDuelModel('b'), /déjà voté/)
})

test('étape 412 : « Changer de modèle » pour A pendant qu’il tourne — A repart avec un autre modèle, B attend toujours son tour', async () => {
  const env = setup({
    installed: MODELS,
    converseImpl: (...args) =>
      env.calls.converse.length === 1
        ? new Promise((_resolve, reject) => args[5].addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
        : Promise.resolve('fini')
  })
  await readySession(env)
  env.session.askDuel('Salut')
  await waitFor(() => env.session.getDuelView().round.a.status === 'running' && env.calls.converse.length === 1, 'A bloqué')
  const firstA = env.calls.converse[0][11].model
  env.session.swapDuelModel('a')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'le nouveau A a fini')
  // L'ancien A, arrêté, ne remet pas son « arrêté » par-dessus le nouveau côté.
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(env.session.getDuelView().round.a.status, 'done')
  assert.notEqual(env.calls.converse[1][11].model, firstA)
  assert.equal(env.session.getDuelView().round.b.status, 'idle', 'B attend que Léo le lance')
})

test('une erreur d’Ollama qui nomme le modèle n’est jamais affichée avec son nom', async () => {
  const env = setup({
    installed: MODELS,
    converseImpl: async (...args) => {
      const model = args[11].model
      throw new Error(`Ollama a répondu 404 : model '${model}' not found (${model.split(':')[0]})`)
    }
  })
  await readySession(env)
  env.session.askDuel('Bonjour')
  await waitFor(() => env.session.getDuelView().round.a.status === 'error', 'A en erreur')
  const error = env.session.getDuelView().round.a.error
  assert.match(error, /Modèle A/)
  assertAnonymous([env.session.getDuelView(), ...env.emitted], 'message d’erreur')
  // Un nom qui en contient un autre (« qwen3.5:9b » et « qwen3.5 ») : le plus long d'abord, rien ne reste à moitié.
  assert.equal(env.session.withoutModelNames("model 'qwen3.5:9b' / qwen3.5", ['qwen3.5:9b', 'qwen3.5:4b'], ['qwen3.5:9b', 'qwen3.5:4b']), "model 'Modèle A' / …")
  // Un nom sans tag (« :latest » ajouté par Ollama) et un import hf.co/ (deux « : » possibles dans le nom).
  assert.equal(env.session.withoutModelNames("model 'phi4-mini:latest'", ['phi4-mini', 'x:1b'], ['x:1b', 'phi4-mini']), "model 'Modèle B'")
  assert.equal(
    env.session.withoutModelNames('hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M a échoué', ['hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M', 'y:2b'], ['hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M', 'y:2b']),
    'Modèle A a échoué'
  )
})

test('un téléchargement impossible retire le modèle sans le nommer ; moins de deux modèles : la session s’arrête', async () => {
  const env = setup({ installed: ['alpha-model:3b', 'bravo-model:8b'], failPull: ['charlie-model:4b'] })
  await readySession(env)
  assert.equal(env.session.getDuelView().dropped, 1)
  assert.equal(env.session.getDuelView().modelCount, 3)
  assertAnonymous(env.emitted, 'modèle retiré')

  const env2 = setup({ installed: ['alpha-model:3b'], failPull: ['bravo-model:8b', 'charlie-model:4b', 'delta-model:7b'] })
  await env2.session.startDuel('conversation', 4)
  await waitFor(() => env2.session.getDuelView()?.phase === 'ended', 'session arrêtée')
  assert.match(env2.session.getDuelView().error, /Moins de deux modèles/)
  assert.equal(env2.session.getDuelView().round, null)
  // Étape 380 : la vraie raison est dite (ici « introuvable »), sans le nom du modèle qui a échoué.
  assert.match(env2.session.getDuelView().error, /Dernière erreur : pull model manifest: … introuvable/)
  assert.match(env.session.getDuelView().dropReason, /introuvable/)
  assertAnonymous(env2.emitted, 'raison d’un téléchargement raté')
})

test('« Arrêter la session » pendant un téléchargement l’arrête, et rien n’est voté', async () => {
  const env = setup({ installed: ['alpha-model:3b'] })
  const release = env.gatePull('bravo-model:8b')
  env.gatePull('charlie-model:4b')
  env.gatePull('delta-model:7b')
  await env.session.startDuel('conversation', 4)
  await waitFor(() => env.calls.pulls.length === 1, 'premier téléchargement')
  const summary = await env.session.endDuel()
  release()
  await tick()
  assert.equal(env.session.getDuelView().phase, 'ended')
  assert.deepEqual(summary.rounds, [])
  assert.deepEqual(summary.changes, [], 'sans vote, le choix de Jaris ne change pas')
  assert.equal(env.votes.length, 0)
  assert.equal(env.calls.pulls.length, 1, 'les téléchargements suivants ne partent pas')
})

test('fin de session : les noms sont révélés, le choix de Jaris suit les votes, seuls les modèles installés sont appliqués', async () => {
  const env = setup({ installed: ['alpha-model:3b', 'bravo-model:8b'] })
  await readySession(env)
  env.session.askDuel('Ouvre le Bloc-notes')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.voteDuel('b')
  const summary = await env.session.endDuel()
  assert.equal(summary.rounds.length, 1)
  assert.ok(MODELS.includes(summary.rounds[0].modelA), 'les noms sont donnés à la fin')
  // pickModelsForDuelCategory : Faible et Moyen passent à charlie (installé par la session), Élevé ne change pas.
  assert.deepEqual(
    summary.changes.map((c) => [c.role, c.from, c.to, c.applied]),
    [
      ['flash', 'alpha-model:3b', 'charlie-model:4b', true],
      ['medium', 'alpha-model:3b', 'charlie-model:4b', true]
    ]
  )
  assert.deepEqual(env.profile.models, { flash: 'charlie-model:4b', medium: 'charlie-model:4b', large: 'bravo-model:8b' })
  assert.equal(env.profile.voiceModels, undefined, 'un duel Conversation ne touche pas aux modèles de la voix')
  // Téléchargés pour la session : charlie est maintenant utilisé (jamais proposé à la suppression), delta non.
  assert.deepEqual(
    summary.downloaded.map((d) => [d.model, d.inUse]).sort(),
    [
      ['charlie-model:4b', true],
      ['delta-model:7b', false]
    ]
  )
})

test('suppression : seulement les modèles téléchargés par la session et dont Jaris ne se sert pas', async () => {
  const env = setup({ installed: ['alpha-model:3b', 'bravo-model:8b'] })
  await readySession(env)
  await assert.rejects(env.session.deleteDuelModels(['delta-model:7b']), /Aucune session/, 'pas pendant la session')
  await env.session.endDuel()
  const result = await env.session.deleteDuelModels(['delta-model:7b', 'alpha-model:3b', 'bravo-model:8b', 'inconnu:1b'])
  assert.deepEqual(result.deleted, ['delta-model:7b'], 'les autres sont à Léo ou utilisés : jamais effacés')
  assert.deepEqual(env.calls.deleted, ['delta-model:7b'])
  env.session.closeDuel()
  assert.equal(env.session.getDuelView(), null)
})

test('étape 504 : Discussion lue à voix haute (l’ancien duel Vocal) : la réponse est écrite pour la voix, lue, et une voix en panne n’efface jamais la réponse', async () => {
  const env = setup({ installed: MODELS })
  await env.session.startDuel('conversation', 4, undefined, undefined, false, true)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuel('Quel temps fera-t-il demain ?')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  assert.equal(env.calls.converse[0][7], 'voice', 'canal voix : pas de listes ni de gras')
  // Étape 531 : comme le vrai mode vocal (voicePipeline.ts), SANS relais du texte : la réflexion reste entre deux outils.
  assert.equal(env.calls.converse[0][8], undefined, 'aucun relais en voix')
  assert.equal(env.session.getDuelView().round.a.audio, true)
  assert.ok(env.session.duelAudio('a') instanceof Uint8Array)
  assert.equal(env.session.duelAudio('b'), null)

  const broken = setup({ installed: MODELS, ttsFails: true })
  await broken.session.startDuel('conversation', 4, undefined, undefined, false, true)
  await waitFor(() => broken.session.getDuelView()?.phase === 'ready', 'prête')
  broken.session.askDuel('Bonjour')
  await waitFor(() => broken.session.getDuelView().round.a.status === 'done', 'A')
  const a = broken.session.getDuelView().round.a
  assert.equal(a.text, 'C’est ouvert.')
  assert.equal(a.audio, false)
  assert.equal(a.audioError, 'voix indisponible')
})

test('étape 504 : Discussion lue à voix haute terminée : ce sont les modèles du Chat qui changent (la voix les utilise)', async () => {
  const env = setup({ installed: MODELS })
  await env.session.startDuel('conversation', 4, undefined, undefined, false, true)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  assert.equal(env.session.getDuelView().spoken, true)
  env.session.askDuel('Bonjour')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.voteDuel('tie')
  await env.session.endDuel()
  assert.deepEqual(env.profile.models, { flash: 'charlie-model:4b', medium: 'charlie-model:4b', large: 'bravo-model:8b' })
  assert.equal(env.profile.voiceModels, undefined, 'plus de modèles « Vocal » à part')
})

test('étape 504 : lire à voix haute, seulement en Discussion', async () => {
  const env = setup({ installed: MODELS })
  await assert.rejects(env.session.startDuel('code', 4, undefined, undefined, false, true))
  await assert.rejects(env.session.startDuel('agent', 4, undefined, undefined, false, true))
  assert.equal(env.session.getDuelView(), null, 'rien n’a démarré')
})

// Étape 504 (Léo : « oui, Discussion plus Agentique ») : une tâche du test, la même pour A et B, jouée sur le PC
// simulé l'une après l'autre sans attendre Léo ; le jugement automatique n'est montré qu'après son vote.
test('étape 504 : duel Agentique — la même tâche pour A puis B, tout seuls, verdict caché jusqu’au vote', async () => {
  const runs = []
  globalThis.__duelAgentRun = async (task, model, think, _signal, onStep) => {
    runs.push({ task: task.id, model, think })
    onStep({ kind: 'thinking', turn: 0 })
    onStep({ kind: 'tool', turn: 0, name: 'open_app', args: { app_name: 'Bloc-notes' }, result: 'Bloc-notes a été lancé.' })
    return { replies: [`Fait par ${model}`], ok: runs.length === 1 }
  }
  try {
    const env = setup({ installed: MODELS })
    await env.session.startDuel('agent', 4)
    await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
    assert.equal(env.session.getDuelView().spoken, false)
    env.session.askDuel('')
    // B part tout seul après A (rien n'agit sur le vrai PC) : jamais de runDuelB ici.
    await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
    const view = env.session.getDuelView()
    assert.equal(view.round.prompt, 'Ouvre le bloc-notes et écris bonjour')
    assert.deepEqual(runs.map((r) => r.task), ['ouvrir-bloc-notes', 'ouvrir-bloc-notes'], 'la même tâche pour les deux')
    assert.notEqual(runs[0].model, runs[1].model)
    assert.equal(env.calls.converse.length, 0, 'jamais converse() : aucun vrai outil')
    assert.equal(view.round.a.actions[0].tool, 'open_app')
    assert.match(view.round.a.text, /^Fait par /)
    assert.deepEqual([view.round.a.check, view.round.b.check], [null, null], 'le verdict ne souffle pas le vote')
    assert.throws(() => env.session.followUpDuel('Et ferme-le'), 'pas de suite : la tâche a ses propres messages')
    await env.session.voteDuel('b')
    const after = env.session.getDuelView()
    assert.deepEqual([after.round.a.check, after.round.b.check], [true, false], 'après le vote : réussie / ratée')
    assert.equal(env.votes.at(-1).category, 'agent')
    assert.equal(env.votes.at(-1).prompt, 'Ouvre le bloc-notes et écris bonjour')
  } finally {
    delete globalThis.__duelAgentRun
  }
})

// Étape 475 (Léo : « ajoute un Duel Vision, l'utilisateur met juste une image, et aucun prompt, et il doit décrire »).
const IMAGE = Buffer.from('une vraie image').toString('base64')
test('étape 475 : Duel Vision — une image, aucune question : chaque modèle décrit LA même image, sans outils ni suite', async () => {
  const env = setup({ installed: MODELS, profile: { name: 'Léo', models: { flash: 'alpha-model:3b', medium: 'alpha-model:3b', large: 'bravo-model:8b' }, visionModel: 'alpha-model:3b' } })
  await env.session.startDuel('vision', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  // Une question écrite, une image qui n'en est pas une (adresse, chemin, vide) : refusées par main.
  assert.throws(() => env.session.askDuel('Que vois-tu ?'), /Demande invalide|invalide/i)
  for (const bad of ['', 'file:///C:/secret.png', 'https://exemple.fr/a.png', 42, null]) assert.throws(() => env.session.askDuelImage(bad), /invalide/i, String(bad))
  env.session.askDuelImage(IMAGE)
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  assert.equal(env.calls.vision.length, 1, 'B attend A, comme les autres duels')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  const [a, b] = env.calls.vision
  for (const call of [a, b]) {
    assert.equal(call.tools, undefined, 'aucun outil : décrire seulement')
    assert.equal(call.messages.at(-1).content, 'Décris cette image.', 'la même consigne fixe, aucune question de Léo')
    assert.deepEqual(call.messages.at(-1).images, [IMAGE], 'la même image aux deux')
    assert.match(call.messages[0].content, /Décris-la précisément/)
    // Étape 531 : sans réflexion, comme partout où Jaris lit une image (describeImage, pilotage).
    assert.equal(call.think, false, 'jamais de réflexion : Jaris n’en donne jamais pour lire une image')
  }
  assert.notEqual(a.model, b.model, 'chaque côté avec SON modèle (jamais remplacé par un plus petit)')
  assert.equal(env.calls.converse.length, 0, 'jamais par converse() (outils, raccourcis de Jaris)')
  const round = env.session.getDuelView().round
  assert.equal(round.a.text, 'Une photo décrite (1).')
  assert.equal(round.b.text, 'Une photo décrite (2).')
  assert.equal(round.prompt, 'Décris cette image.')
  assert.ok(!JSON.stringify(env.session.getDuelView()).includes(IMAGE), 'l’image ne repart jamais vers l’écran à chaque mise à jour')
  // Pas de réponse de Léo aux modèles : le duel se juge sur la seule description.
  assert.throws(() => env.session.followUpDuel('Et la couleur ?'), /invalide/i)
  await env.session.voteDuel('b')
  assert.ok(!JSON.stringify(env.votes).includes(IMAGE), 'l’image n’est jamais gardée avec le vote')
  const summary = await env.session.endDuel()
  assert.equal(summary.category, 'vision')
  assert.deepEqual(summary.changes.map((c) => [c.role, c.from, c.to, c.applied]), [['vision', 'alpha-model:3b', 'charlie-model:4b', true]])
  assert.equal(env.profile.visionModel, 'charlie-model:4b', 'les votes Vision choisissent le modèle Vision')
  assert.deepEqual(env.profile.models, { flash: 'alpha-model:3b', medium: 'alpha-model:3b', large: 'bravo-model:8b' }, 'ni les rôles de conversation')
})

// Étape 476 (Léo : « mettre une API d'IA et à la fin lui demander laquelle elle préfère, pour t'aider à voter »).
test('étape 476 : avis de Claude au Duel Vision — après les deux descriptions, avec la clé, jamais compté comme vote', async () => {
  let advice = null
  const env = setup({
    installed: MODELS,
    profile: { name: 'Léo', models: { flash: 'alpha-model:3b', medium: 'alpha-model:3b', large: 'bravo-model:8b' }, visionModel: 'alpha-model:3b' },
    judge: { key: 'sk-ant-cle', adviceImpl: () => advice() }
  })
  await env.session.startDuel('vision', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), /Aucun duel|pas encore/i, 'rien à comparer avant l’image')
  env.session.askDuelImage(IMAGE)
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), /doivent d'abord finir/, 'B n’a pas encore décrit')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  advice = () => ({ outcome: 'b', reason: 'B voit le chat roux.' })
  // Étape 477 : seulement un modèle et un effort de la liste (revérifiés par main).
  for (const [model, effort] of [['gpt-5', 'medium'], ['claude-sonnet-5-5', 'ultra'], [undefined, undefined], ['claude-opus-5-5', 42]]) {
    await assert.rejects(() => env.session.adviseDuel(model, effort), /invalide/i, `${model} / ${effort}`)
  }
  assert.equal(env.calls.judge.advice.length, 0)
  assert.deepEqual(await env.session.adviseDuel('claude-opus-5-5', 'max'), { outcome: 'b', reason: 'B voit le chat roux.' })
  const sent = env.calls.judge.advice[0]
  assert.deepEqual([sent.model, sent.effort], ['claude-opus-5-5', 'max'], 'le modèle et l’effort choisis par Léo')
  assert.equal(sent.key, 'sk-ant-cle')
  assert.equal(sent.image, IMAGE, 'Claude voit la même image que les deux modèles')
  assert.deepEqual([sent.a, sent.b], ['Une photo décrite (1).', 'Une photo décrite (2).'])
  for (const name of MODELS) assert.ok(!JSON.stringify(sent).includes(name), `aucun nom de modèle envoyé (${name})`)
  // Les pannes : des mots pour CET écran (pas les « votes déjà faits » des duels automatiques).
  advice = () => {
    throw new JudgeRefusalError()
  }
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), /n'a pas voulu donner son avis/)
  advice = () => {
    throw new JudgeStopError('Impossible de joindre Anthropic (connexion internet ?). Les votes déjà faits sont gardés.', 'network')
  }
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), (err) => /joindre Anthropic/.test(err.message) && !/votes déjà faits/.test(err.message))
  advice = () => {
    throw new JudgeStopError('Ta clé API Claude est refusée par Anthropic.', 'key')
  }
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), /clé API Claude est refusée/)
  assert.equal(env.votes.length, 0, 'l’avis n’est jamais un vote')
  await env.session.voteDuel('a')
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), /déjà vot/i, 'plus d’avis une fois voté')
})

test('étape 476 : avis de Claude — sans clé, un message clair', async () => {
  const env = setup({ installed: MODELS, profile: { name: 'Léo', models: { flash: 'alpha-model:3b', medium: 'alpha-model:3b', large: 'bravo-model:8b' }, visionModel: 'alpha-model:3b' } })
  await env.session.startDuel('vision', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuelImage(IMAGE)
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await assert.rejects(() => env.session.adviseDuel('claude-sonnet-5-5', 'medium'), /Ajoute d'abord ta clé API Claude/)
  assert.equal(env.calls.judge.advice.length, 0)
})

// Étape 480 (Léo : « ajoute le système demander à Claude à Code aussi, et à Message et à Vocal, à tout, avec l'effort »).
test('étape 480 : avis de Claude en Conversation — ce que voit le juge (outils, résultats), les suites, le modèle et l’effort choisis', async () => {
  const chat = setup({ installed: MODELS, judge: { key: 'sk-ant-cle' } })
  await chat.session.startDuel('conversation', 4)
  await waitFor(() => chat.session.getDuelView()?.phase === 'ready', 'prête')
  chat.session.askDuel('Bonjour')
  await waitFor(() => chat.session.getDuelView().round.a.status === 'done', 'A')
  chat.session.runDuelB()
  await waitFor(() => chat.session.getDuelView().round.b.status === 'done', 'B')
  // Léo répond aux deux modèles, puis demande l'avis : Claude voit les deux tours de chacun.
  chat.session.followUpDuel('Et demain ?')
  await waitFor(() => chat.session.getDuelView().round.a.status === 'done', 'A (suite)')
  chat.session.runDuelB()
  await waitFor(() => chat.session.getDuelView().round.b.status === 'done', 'B (suite)')
  const before = chat.calls.judge.verdicts.length
  assert.deepEqual(await chat.session.adviseDuel('claude-opus-5-5', 'xhigh'), { outcome: 'a', reason: 'A a vraiment ouvert l’application.' })
  const sent = chat.calls.judge.verdicts[before]
  assert.equal(sent.key, 'sk-ant-cle')
  assert.equal(sent.prompt, 'Bonjour')
  assert.deepEqual(sent.followUps, ['Et demain ?'])
  assert.equal(sent.a.earlier.length, 1, 'la première réponse de A')
  assert.equal(sent.b.earlier.length, 1)
  assert.ok(Array.isArray(sent.a.toolLog), 'les outils appelés et leurs résultats, comme pour le juge')
  assert.ok(sent.tools.length > 0, 'les outils proposés pendant CE duel')
  assert.deepEqual([sent.model, sent.effort, sent.spoken], ['claude-opus-5-5', 'xhigh', false])
  assert.equal(chat.votes.length, 0, 'un avis n’est jamais un vote')
})

test('étape 480 : avis de Claude en Code — le code des deux applications, sans nom de modèle', async () => {
  const code = setup({ installed: MODELS, judge: { key: 'sk-ant-cle' } })
  await code.session.startDuel('code', 4)
  await waitFor(() => code.session.getDuelView()?.phase === 'ready', 'prête')
  code.session.askDuel('Un jeu de bowling')
  await waitFor(() => code.session.getDuelView().round.a.status === 'done', 'A')
  code.session.runDuelB()
  await waitFor(() => code.session.getDuelView().round.b.status === 'done', 'B')
  assert.deepEqual(await code.session.adviseDuel('claude-haiku-5-5', 'low'), { outcome: 'b', reason: 'B a un vrai bouton Recommencer.' })
  const [sent] = code.calls.judge.codeAdvice
  assert.equal(sent.prompt, 'Un jeu de bowling')
  assert.match(sent.a.html, /^<html>/)
  assert.match(sent.b.html, /^<html>/)
  assert.deepEqual([sent.model, sent.effort], ['claude-haiku-5-5', 'low'])
  for (const name of MODELS) assert.ok(!JSON.stringify(sent).includes(name), `aucun nom de modèle (${name})`)
  assert.equal(code.calls.judge.advice.length, 0, 'pas le chemin Vision')
})

test('étape 480 : avis de Claude en Discussion lue à voix haute — Claude sait que la réponse est LUE à voix haute', async () => {
  const env = setup({ installed: MODELS, judge: { key: 'sk-ant-cle' } })
  await env.session.startDuel('conversation', 4, undefined, undefined, false, true)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuel('Quel temps fera-t-il demain ?')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.adviseDuel('claude-sonnet-5-5', 'medium')
  const sent = env.calls.judge.verdicts.at(-1)
  assert.equal(sent.spoken, true)
  assert.equal(sent.prompt, 'Quel temps fera-t-il demain ?')
})

// Étape 482 (captures de Léo : aperçus tout blancs en série de duels Code, code pourtant lisible) : la mémoire des
// aperçus ne garde que les derniers ; le duel affiché refait le sien à partir du code gardé.
test('étape 482 : l’aperçu d’une application finie, effacé de la mémoire, est refait quand le duel s’affiche', async () => {
  const env = setup({ installed: MODELS })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuel('Un jeu de puissance 4')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  const before = env.calls.generate.length
  const made = globalThis.__previewsMade
  env.session.getDuelView()
  assert.equal(globalThis.__previewsMade, made, 'un aperçu encore là n’est pas refait')
  globalThis.__previewsGone = true
  try {
    const view = env.session.getDuelView()
    assert.equal(globalThis.__previewsMade, made + 1, 'un aperçu refait, pas une adresse morte')
    assert.match(view.round.a.previewUrl, /^jaris-preview:/)
    assert.equal(env.calls.generate.length, before, 'refait à partir du code gardé, sans réécrire l’application')
    assert.equal(view.round.b.previewUrl, null, 'B n’a rien écrit : pas d’aperçu inventé')
  } finally {
    globalThis.__previewsGone = false
  }
})

test('duel Code : l’application est écrite par CE modèle, montrée dans l’aperçu, jamais rangée dans « Tes applications »', async () => {
  const env = setup({ installed: MODELS })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuel('Un jeu du serpent')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  const call = env.calls.generate[0]
  assert.ok(MODELS.includes(call.options.model))
  assert.equal(call.options.persist, false)
  assert.match(env.session.getDuelView().round.a.previewUrl, /^jaris-preview:/)
  // Étape 364 : le code de A se lit une fois A fini ; B n'a encore rien écrit.
  assert.ok(env.session.duelSideCode('a').startsWith('<html>'))
  assert.equal(env.session.duelSideCode('b'), null)
  assert.equal(JSON.stringify(env.session.getDuelView()).includes('<html>'), false, 'le code ne voyage pas avec chaque mise à jour')
  // Étape 365 : pendant la génération, l'écran reçoit l'étape et les compteurs — jamais le texte de la réflexion.
  const live = env.emitted.map((v) => v?.round?.a?.activity).find((activity) => activity?.code)
  assert.deepEqual(
    { kind: live?.kind, ...live?.code },
    { kind: 'thinking', step: 1, steps: 2, charsWritten: 0, thinkingChars: 12400, idleMs: 0, elapsedMs: 1000 }
  )
  assert.equal(JSON.stringify(env.emitted).includes('je réfléchis'), false, 'la réflexion pourrait nommer le modèle')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.voteDuel('a')
  const summary = await env.session.endDuel()
  assert.deepEqual(summary.changes.map((c) => [c.role, c.to, c.applied]), [['code', 'delta-model:7b', true]])
  assert.equal(env.profile.codeModel, 'delta-model:7b')
})

test('étape 458 : un duel voté en un fichier — la demande, les deux codes avec leurs noms, le vote ; jamais avant le vote', async () => {
  const env = setup({
    installed: MODELS,
    // Du code qui contient lui-même des « ``` » : le bloc du fichier ne doit pas se refermer dessus.
    generateImpl: async (_prompt, options) => ({ html: `<html><body>${options.model}\n<pre>${'`'.repeat(4)}x</pre></body></html>`, issues: [], dir: '' })
  })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuel('Un jeu du serpent')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  assert.equal(env.session.getDuelView().round.revealed, null)
  // Étape 460 (« c'est pendant, pas après le vote ») : le fichier AVANT le vote, à l'aveugle — jamais un nom, même
  // dans le code (où le faux générateur a écrit le nom de son modèle).
  const blind = await env.session.duelExportFile()
  assert.ok(blind, 'les deux ont fini : le fichier est prêt avant le vote')
  assert.match(blind.text, /## Modèle A\n/)
  assert.match(blind.text, /## Modèle B\n/)
  assert.match(blind.text, /noms restent cachés/)
  for (const model of MODELS) assert.ok(!blind.text.includes(model), `${model} ne doit pas apparaître avant le vote`)
  assert.doesNotMatch(blind.text, /## Vote/, 'pas encore de vote')
  assert.match(blind.text, /`````html\n<html><body>/, 'les deux codes quand même')
  const voted = await env.session.voteDuel('b')
  const { a, b, voteId } = voted.round.revealed
  assert.ok(voteId, 'le duel voté donne de quoi faire son fichier')
  const file = await env.session.duelExportFile(voteId)
  assert.match(file.fileName, /^duel-code-\d{4}-\d{2}-\d{2}-un-jeu-du-serpent\.md$/)
  const text = file.text
  assert.match(text, /## Demande\n\nUn jeu du serpent/)
  assert.ok(text.includes(`## Modèle A : ${a}`) && text.includes(`## Modèle B : ${b}`), 'les deux noms, révélés')
  for (const model of [a, b]) {
    // Le code entier, dans un bloc plus long que les « ```` » qu'il contient.
    assert.ok(text.includes('`````html\n<html><body>' + model + '\n'), `code de ${model}`)
  }
  assert.match(text, /## Vote de l'utilisateur\n\nB est meilleur\n$/)
  assert.equal(await env.session.duelExportFile('inconnu'), null)
})

test('une seule session à la fois, et une catégorie ou une taille venues de l’écran sont revérifiées par main.ts', async () => {
  const env = setup({ installed: MODELS })
  await readySession(env)
  await assert.rejects(env.session.startDuel('code', 4), /déjà en cours/)
  const { readFileSync } = await import('node:fs')
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  assert.match(main, /if \(!isDuelCategory\(value\)\) throw new Error/)
  assert.match(main, /pick < 2 \|\| pick > 6\) throw new Error/)
  assert.match(main, /pick\.length > 200 \|\| !pick\.every/)
  assert.match(main, /if \(!isDuelOutcome\(outcome\)\) throw new Error/)
  // Un duel s'arrête avec Jaris et avant un « Déplacer » (les modèles écrivent sur le PC, un téléchargement remplit le disque).
  assert.equal((main.match(/abortDuel\(\)/g) ?? []).length, 2)
})

/** Un modèle qui cherche sur internet ; la recherche de JARIS échoue (moteur bloqué), comme assistant.ts le signale. */
function searchFails() {
  return async (...args) => {
    const onLog = args[3]
    const restrictions = args.at(-1)
    onLog?.('Outil appelé : search_web({"query":"météo Lyon"})')
    const err = new Error('Recherche impossible : DuckDuckGo a demandé une vérification anti-robot (modèle alpha-model:3b).')
    restrictions.onToolFailure?.('search_web', err)
    onLog?.(`Résultat de l'outil : Échec de l'outil : ${err.message}`)
    return `Échec de l'outil : ${err.message}`
  }
}

test('un outil de JARIS qui échoue (recherche bloquée) : pas la faute du modèle, le duel ne peut pas être voté', async () => {
  let failing = true
  const env = setup({
    installed: MODELS,
    converseImpl: (...args) => (failing ? searchFails()(...args) : defaultConverse(...args))
  })
  await readySession(env)
  env.session.askDuel('Quel temps fera-t-il demain ?')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  const a = env.session.getDuelView().round.a
  assert.equal(a.trouble.tool, 'search_web')
  assert.ok(!/qwen3\.5|alpha|bravo|charlie|delta/.test(a.trouble.message), 'le message ne nomme aucun modèle')
  assertAnonymous(env.emitted, 'avec un outil en panne')
  // B ne peut pas départager un duel déjà gâché, et aucun vote n'est accepté.
  await assert.rejects(env.session.voteDuel('b'), /un outil de Jaris a échoué/)
  assert.equal(env.votes.length, 0)

  // Rejouer : même paire, même demande, A recommence (la panne est réglée).
  const before = env.session.getDuelView().round
  const pairBefore = env.calls.converse.length
  failing = false
  env.session.retryDuel()
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A rejoué')
  const after = env.session.getDuelView().round
  assert.equal(after.number, before.number)
  assert.equal(after.prompt, before.prompt)
  assert.equal(after.a.trouble, null)
  assert.equal(env.calls.converse[pairBefore].at(-1).model, env.calls.converse[0].at(-1).model, 'le même modèle A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.voteDuel('a')
  assert.equal(env.votes.length, 1)
})

test('passer un duel gâché : aucun vote, la paire n’est pas comptée comme jouée, un autre duel commence', async () => {
  const env = setup({ installed: MODELS, converseImpl: searchFails() })
  await readySession(env)
  env.session.askDuel('Quel temps fera-t-il demain ?')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  // Sans panne de Jaris, « passer » est refusé (on vote).
  env.session.skipDuel()
  const view = env.session.getDuelView()
  assert.equal(view.round.prompt, null, 'nouveau duel')
  assert.equal(view.votes, 0)
  assert.equal(env.votes.length, 0)
})

test('rejouer ou passer sans panne de Jaris est refusé : un mauvais modèle ne s’efface pas', async () => {
  const env = setup({ installed: MODELS })
  await readySession(env)
  env.session.askDuel('Ouvre le Bloc-notes')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  assert.throws(() => env.session.retryDuel(), /invalide/)
  assert.throws(() => env.session.skipDuel(), /invalide/)
})

test('une page web « introuvable » (adresse inventée) ou une application inconnue restent la faute du modèle', () => {
  assert.equal(duelModule.isJarisToolFailure('read_web_page', 'PageHttpError'), false)
  assert.equal(duelModule.isJarisToolFailure('read_web_page', 'Error'), true)
  assert.equal(duelModule.isJarisToolFailure('search_web', 'Error'), true)
  assert.equal(duelModule.isJarisToolFailure('look_at_screen', 'Error'), true)
  assert.equal(duelModule.isJarisToolFailure('open_app', 'Error'), false)
  assert.equal(duelModule.isJarisToolFailure('type_text', 'Error'), false)
})

test('historique : chaque vote garde les deux réponses et ce qu’elles ont fait, avec les noms révélés au vote', async () => {
  const env = setup({ installed: MODELS })
  await readySession(env)
  env.session.askDuel('Ouvre le Bloc-notes')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.voteDuel('b')
  const stored = env.votes[0].sides
  assert.equal(stored.a.text, 'C’est ouvert.')
  assert.deepEqual(stored.b.actions, [{ tool: 'open_app', detail: 'Bloc-notes' }])
  assert.ok(stored.a.durationMs >= 0)
  assert.equal(stored.a.app, false)

  // Étape 358 : les noms sont révélés dès le vote, l'historique les montre donc aussi pendant la session.
  const after = env.session.duelHistory()
  assert.equal(after.length, 1)
  assert.ok(MODELS.includes(after[0].modelA) && MODELS.includes(after[0].modelB), 'noms révélés dès le vote')
  assert.equal(after[0].sides.b.text, 'C’est ouvert.')
})

test('historique Code : l’application de chaque côté est gardée et se rouvre dans l’aperçu isolé', async () => {
  const env = setup({ installed: MODELS })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  env.session.askDuel('Un jeu du serpent')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  await env.session.voteDuel('a')
  const id = env.votes[0].id
  assert.equal(env.votes[0].sides.a.app, true)
  assert.ok(env.apps.get(`${id}-a`).startsWith('<html>'))
  assert.match(await env.session.duelHistoryApp(id, 'a'), /^jaris-preview:/)
  assert.equal(await env.session.duelHistoryApp('inconnu', 'a'), null, 'un identifiant qui n’est pas un vote : rien')
  assert.ok((await env.session.duelHistoryCode(id, 'a')).startsWith('<html>'))
  assert.equal(await env.session.duelHistoryCode('inconnu', 'a'), null)
})

test('étape 363 : le plan montre TOUS les modèles, ceux que le PC ne peut pas faire tourner avec leur raison', async () => {
  const env = setup({ installed: ['alpha-model:3b'] })
  const plan = await env.session.planDuel('conversation')
  assert.equal(plan.models.length, MODELS.length + 1)
  const big = plan.models.find((m) => m.model === 'echo-model:70b')
  assert.equal(big.reason.kind, 'tooBig')
  assert.equal(plan.models.find((m) => m.model === 'alpha-model:3b').installed, true)
  assert.equal(plan.models.find((m) => m.model === 'bravo-model:8b').installed, false)
  assert.equal(plan.downloadBudgetGb, 95)
})

test('étape 363 : modèles choisis à la main — exactement ceux-là, au moins 4, jamais un modèle indisponible ou inventé', async () => {
  const env = setup({ installed: [] })
  await assert.rejects(env.session.startDuel('conversation', MODELS.slice(0, 3)), /au moins 4/)
  await assert.rejects(env.session.startDuel('conversation', [...MODELS.slice(0, 3), 'echo-model:70b']), /ne peut pas faire de duel/)
  await assert.rejects(env.session.startDuel('conversation', [...MODELS.slice(0, 3), 'inventé:1b']), /ne peut pas faire de duel/)
  // Un doublon ne compte qu'une fois.
  await assert.rejects(env.session.startDuel('conversation', [...MODELS.slice(0, 3), MODELS[0]]), /au moins 4/)
  const started = await env.session.startDuel('conversation', [...MODELS].reverse())
  assertAnonymous([started], 'session choisie')
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'session prête')
  // Exactement les modèles choisis : ce sont eux qui sont téléchargés, aucun autre.
  assert.deepEqual([...env.calls.pulls].sort(), [...MODELS].sort())
})

test('étape 363 : un modèle choisi et absent est téléchargé, sans jamais envoyer son nom à l’écran', async () => {
  const env = setup({ installed: MODELS.slice(0, 3) })
  await env.session.startDuel('conversation', MODELS)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'session prête')
  assert.deepEqual(env.calls.pulls, [MODELS[3]])
  // Étape 365 (Léo : « je choisis 7 modèles, ça met téléchargement des 5 ») : l'écran sait combien sont déjà là.
  const preparing = env.emitted.filter((v) => v?.preparing).map((v) => v.preparing)
  assert.ok(preparing.length > 0)
  assert.ok(preparing.every((p) => p.total === 1 && p.installed === 3), JSON.stringify(preparing))
  assertAnonymous(env.emitted, 'téléchargement')
})

test('étape 365 : en duel, tous les modèles reçoivent « moyen », traduit dans leurs propres réglages', async () => {
  // Conversation : la réflexion part avec les restrictions du duel, et l'emporte sur le palier de la question.
  const env = setup({ installed: MODELS })
  await env.session.startDuel('conversation', MODELS)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  for (let i = 0; i < 2; i++) {
    env.session.askDuel(`Question ${i}`)
    await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
    env.session.runDuelB()
    await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
    await env.session.voteDuel('tie')
    env.session.nextDuel()
  }
  assert.equal(env.calls.converse.length, 4)
  for (const args of env.calls.converse) {
    const { model, think } = args[11]
    assert.equal(think, EXPECTED_THINK[model], model)
  }
  // Code : la même règle, passée à la génération de l'application.
  const code = setup({ installed: MODELS })
  await code.session.startDuel('code', MODELS)
  await waitFor(() => code.session.getDuelView()?.phase === 'ready', 'prête')
  code.session.askDuel('Un compteur')
  await waitFor(() => code.session.getDuelView().round.a.status === 'done', 'A')
  code.session.runDuelB()
  await waitFor(() => code.session.getDuelView().round.b.status === 'done', 'B')
  for (const { options } of code.calls.generate) assert.equal(options.think, EXPECTED_THINK[options.model], options.model)
})

test('étape 365 : Ollama ne voit pas les modèles (étapes 289/313) — rien n’est annoncé à télécharger ni proposé à la suppression', async () => {
  // La vue est réparée avant de compter : les 4 modèles choisis sont déjà là, aucun téléchargement annoncé.
  const env = setup({ installed: MODELS, blind: true })
  await env.session.startDuel('conversation', MODELS)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  assert.ok(env.calls.repairs >= 1)
  assert.deepEqual(env.calls.pulls, [])
  assert.equal(env.emitted.some((v) => v?.preparing), false)
  // Réparation impossible au départ : les modèles passent par le téléchargement, qui les trouve déjà là — et la fin de
  // session ne les compte JAMAIS comme téléchargés pour elle (sinon proposés à la suppression : des Go qui étaient à Léo).
  const blindToTheEnd = setup({ installed: MODELS, blind: true, repairs: false })
  await blindToTheEnd.session.startDuel('conversation', MODELS)
  await waitFor(() => blindToTheEnd.session.getDuelView()?.phase === 'ready', 'prête')
  assert.equal(blindToTheEnd.calls.pulls.length, 4)
  const summary = await blindToTheEnd.session.endDuel()
  assert.deepEqual(summary.downloaded, [])
  const result = await blindToTheEnd.session.deleteDuelModels(MODELS)
  assert.deepEqual(result.deleted, [])
  assert.deepEqual(blindToTheEnd.calls.deleted, [])
})

/**
 * Étape 366 (capture de Léo, PC sans carte graphique) : un modèle a voulu dessiner, Jaris a répondu « ton PC n'a pas
 * assez de puissance », et le duel est devenu impossible à voter — « Rejouer » refaisait la même chose. Un outil que CE
 * PC ne peut jamais faire tourner n'est plus proposé, et le demander quand même est le choix du modèle.
 */
test('étape 366 : sur un PC qui ne peut pas dessiner, le dessin n’est pas proposé, et le demander quand même se vote', async () => {
  const env = setup({
    installed: [...MODELS, 'vision-model:8b'],
    canDraw: false,
    converseImpl: async (_prompt, _name, _onReminder, onLog, _history, _signal, _live, _channel, onToken, _onImage, _onWeb, restrictions) => {
      // Comme le vrai converse() : l'outil non proposé est annoncé, puis refusé sans être exécuté (jamais onToolFailure).
      onLog?.('Outil appelé : generate_image({"prompt":"A colorful slither.io game board"})')
      const refusal = restrictions.refusalFor('generate_image')
      onToken?.(refusal)
      return refusal
    }
  })
  await readySession(env)
  env.session.askDuel('Fais un jeu style slither.io')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B a fini')
  const [a, b] = env.calls.converse.map((args) => args[11])
  for (const restrictions of [a, b]) {
    assert.equal(restrictions.allowedTools.has('generate_image'), false, 'ce PC ne dessine pas : outil pas proposé')
    assert.equal(restrictions.allowedTools.has('look_at_screen'), true, 'le modèle de vision est installé')
    assert.equal(restrictions.allowedTools.has('shutdown_pc'), false)
    assert.equal(restrictions.refusalFor('generate_image'), 'Cet outil n’est pas disponible sur ce PC.'.replace('’', "'"))
    assert.match(restrictions.refusalFor('shutdown_pc'), /bloqué pendant un duel/)
  }
  assert.deepEqual([...a.allowedTools].sort(), [...b.allowedTools].sort(), 'A et B ont exactement les mêmes outils')
  assert.equal(env.calls.drawChecks, 1, 'lu une fois par duel, gardé pour B')
  const round = env.session.getDuelView().round
  assert.equal(round.a.trouble, null, 'pas une panne de Jaris : le modèle a choisi un outil absent')
  assert.equal(round.b.trouble, null)
  assert.equal(round.a.actions[0].tool, 'generate_image', 'Léo voit ce que le modèle a voulu faire')
  await env.session.voteDuel('a')
  assert.equal(env.votes.length, 1, 'le duel se vote')
})

test('étape 366 : PC qui dessine mais sans modèle de vision — dessin proposé, regarder l’écran non', async () => {
  const env = setup({ installed: MODELS, canDraw: true })
  await readySession(env)
  env.session.askDuel('Dessine un chat')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
  const restrictions = env.calls.converse[0][11]
  assert.equal(restrictions.allowedTools.has('generate_image'), true)
  assert.equal(restrictions.allowedTools.has('look_at_screen'), false)
  assert.equal(restrictions.allowedTools.has('computer_use_task'), false)
  assert.equal(restrictions.allowedTools.has('open_app'), true)
})


test('étape 379 : en Code, avec assez de mémoire pour les deux, A et B écrivent EN MÊME TEMPS ; « Arrêter » arrête les deux', async () => {
  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const env = setup({ installed: MODELS, vramGb: 80, generateGate: gate })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'session prête')
  assert.equal(env.session.getDuelView().round.together, true)
  const asked = env.session.askDuel('Un compteur')
  assert.equal(asked.round.a.status, 'running')
  assert.equal(asked.round.b.status, 'running', 'B n’attend pas A')
  await waitFor(() => env.calls.generate.length === 2, 'les deux générations lancées')
  assert.notEqual(env.calls.generate[0].options.model, env.calls.generate[1].options.model, 'chacun son modèle')
  assert.throws(() => env.session.runDuelB(), /finir/i, 'pas de second lancement de B')
  env.session.stopDuelRun()
  release()
  await waitFor(() => ['a', 'b'].every((s) => env.session.getDuelView().round[s].status === 'stopped'), 'les deux arrêtés')
  assertAnonymous(env.emitted, 'duel en parallèle')
})

test('étape 379 : en Code sans assez de mémoire, ou en Conversation même avec beaucoup de mémoire, B attend A', async () => {
  const small = setup({ installed: MODELS, vramGb: 8 })
  await small.session.startDuel('code', 4)
  await waitFor(() => small.session.getDuelView()?.phase === 'ready', 'session prête')
  assert.equal(small.session.getDuelView().round.together, false)
  const smallAsked = small.session.askDuel('Un compteur')
  assert.equal(smallAsked.round.b.status, 'idle')
  // En Conversation, les modèles agissent sur le PC : jamais deux à la fois, quelle que soit la carte.
  const big = setup({ installed: MODELS, vramGb: 288 })
  await readySession(big)
  assert.equal(big.session.getDuelView().round.together, false)
  assert.equal(big.session.askDuel('Ouvre le Bloc-notes').round.b.status, 'idle')
  await waitFor(() => big.session.getDuelView().round.a.status === 'done', 'A a fini')
  assert.equal(big.calls.converse.length, 1, 'B n’a pas commencé')
})

async function readyCode(env) {
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'session prête')
}

const running = (view) => view.batch.flatMap((r) => [r.a, r.b]).filter((s) => s === 'running').length

test('étape 381 : 6 demandes d’un coup — au plus 4 générations à la fois sur une grosse carte, puis vote duel par duel', async () => {
  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const env = setup({ installed: MODELS, vramGb: 80, generateGate: gate })
  await readyCode(env)
  const prompts = ['Un compteur', 'Une horloge', 'Un morpion', 'Un pendu', 'Un minuteur', 'Un dé']
  const started = env.session.startDuelBatch(prompts)
  assert.equal(started.round, null, 'Léo regarde la liste')
  assert.deepEqual(started.batch.map((r) => r.prompt), prompts)
  assert.equal(running(started), 4, 'quatre générations en même temps, pas plus')
  for (const r of started.batch) assert.notEqual(r.a, undefined)
  release()
  await waitFor(() => env.session.getDuelView().batch.every((r) => r.a === 'done' && r.b === 'done'), 'tous les duels finis')
  assert.equal(env.calls.generate.length, 12, 'deux générations par demande')
  assert.equal(env.votes.length, 0, 'rien n’est voté tout seul')
  assertAnonymous(env.emitted, 'file avant les votes')
  // Les paires varient, jamais la même deux fois d'affilée.
  const pairs = env.calls.generate.reduce((byPrompt, g) => ({ ...byPrompt, [g.prompt]: [...(byPrompt[g.prompt] ?? []), g.options.model] }), {})
  const keys = prompts.map((p) => [...pairs[p]].sort().join('|'))
  for (let i = 1; i < keys.length; i++) assert.notEqual(keys[i], keys[i - 1], 'deux duels de suite avec la même paire')

  for (const [index, item] of env.session.getDuelView().batch.entries()) {
    const opened = env.session.openBatchRound(item.number)
    assert.equal(opened.round.prompt, prompts[index])
    const voted = await env.session.voteDuel('a')
    assert.ok(voted.round.revealed, 'noms révélés après le vote')
    const back = env.session.nextDuel()
    if (index < prompts.length - 1) {
      assert.equal(back.round, null, 'retour à la liste')
      assert.equal(back.batch.filter((r) => r.revealed).length, index + 1)
    } else {
      assert.equal(back.batch, null, 'tout est voté : fin de la file')
      assert.equal(back.round.prompt, null, 'un duel ordinaire attend sa demande')
    }
  }
  assert.equal(env.votes.length, 6)
  assert.deepEqual(env.votes.map((v) => v.prompt), prompts)
})

/** Étape 488 : une file de 4 duels Code, tous finis, prête pour le vote automatique de Claude. */
async function readyBatch(env, prompts = ['Un compteur', 'Une horloge', 'Un morpion', 'Un pendu']) {
  await readyCode(env)
  env.session.startDuelBatch(prompts)
  await waitFor(() => env.session.getDuelView().batch.every((r) => r.a === 'done' && r.b === 'done'), 'tous les duels finis')
}
const autoVoteDone = (env) => env.session.getDuelView()?.autoVote?.running === false

test('étape 488 : « Faire voter Claude » — chaque duel prêt devient un vote marqué Claude, avec le modèle et l’effort choisis', async () => {
  const env = setup({
    installed: MODELS,
    vramGb: 80,
    judge: {
      key: 'sk-ant-cle',
      // Le 2e duel : Claude refuse d'en juger — il reste à Léo, les autres continuent.
      codeAdviceImpl: (n) => {
        if (n === 2) throw new JudgeRefusalError()
        return { outcome: n === 1 ? 'a' : 'tie', reason: `raison ${n}` }
      }
    }
  })
  await readyBatch(env)
  for (const [model, effort] of [['gpt-5', 'high'], ['claude-opus-5-5', 'extreme']]) {
    await assert.rejects(() => env.session.startDuelAutoVote(model, effort), /invalide/i, `${model} / ${effort} refusés`)
  }
  assert.equal(env.calls.judge.codeAdvice.length, 0)
  const started = await env.session.startDuelAutoVote('claude-opus-5-5', 'high')
  assert.equal(started.autoVote.running, true)
  await waitFor(() => autoVoteDone(env), 'Claude a fini')
  const view = env.session.getDuelView()
  assert.equal(env.calls.judge.codeAdvice.length, 4, 'une demande par duel prêt, jamais deux')
  for (const sent of env.calls.judge.codeAdvice) {
    assert.deepEqual([sent.model, sent.effort], ['claude-opus-5-5', 'high'], 'le modèle et l’effort choisis par Léo')
    for (const name of MODELS) assert.ok(!JSON.stringify(sent).includes(name), `aucun nom de modèle (${name})`)
  }
  assert.equal(env.votes.length, 3, 'trois votes comptés tout de suite (Léo : « comptent tout de suite »)')
  assert.ok(env.votes.every((vote) => vote.judge === 'claude-opus-5-5'), 'chaque vote dit qu’il vient de Claude, et de quel modèle')
  assert.deepEqual(env.votes.map((vote) => [vote.prompt, vote.outcome]), [['Un compteur', 'a'], ['Un morpion', 'tie'], ['Un pendu', 'tie']])
  assert.equal(env.reviews.length, 0, 'pas la file « à vérifier » de l’étape 399')
  assert.deepEqual([view.autoVote.voted, view.autoVote.skipped, view.autoVote.left, view.autoVote.error], [3, 1, 1, null])
  assert.deepEqual(view.batch.map((r) => Boolean(r.revealed)), [true, false, true, true], 'le duel refusé attend Léo')
  // Léo vote lui-même le duel laissé : la file se termine comme avant.
  env.session.openBatchRound(view.batch[1].number)
  await env.session.voteDuel('b')
  assert.equal(env.votes.at(-1).judge, undefined, 'le vote de Léo n’est pas marqué Claude')
  assert.equal(env.session.nextDuel().batch, null, 'tout est voté : fin de la file')
})

test('étape 488 : « Arrêter » abandonne la réponse en route ; un duel voté entre-temps par Léo n’est pas revoté', async () => {
  let answer
  const env = setup({
    installed: MODELS,
    vramGb: 80,
    judge: {
      key: 'sk-ant-cle',
      codeAdviceImpl: (n, signal) =>
        new Promise((resolve, reject) => {
          if (n === 1) answer = resolve
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        })
    }
  })
  await readyBatch(env)
  await env.session.startDuelAutoVote('claude-sonnet-5-5', 'medium')
  await waitFor(() => env.calls.judge.codeAdvice.length === 1, 'le 1er duel est chez Claude')
  assert.equal(env.session.getDuelView().autoVote.current, env.session.getDuelView().batch[0].number)
  // Léo vote lui-même ce duel pendant que Claude réfléchit : la réponse de Claude ne compte pas.
  env.session.openBatchRound(env.session.getDuelView().batch[0].number)
  await env.session.voteDuel('b')
  env.session.nextDuel()
  answer({ outcome: 'a', reason: 'trop tard' })
  await waitFor(() => env.calls.judge.codeAdvice.length === 2, 'Claude passe au duel suivant')
  assert.equal(env.votes.length, 1, 'un seul vote pour ce duel : celui de Léo')
  const stopped = env.session.stopDuelAutoVote()
  assert.equal(stopped.autoVote.stopping, true)
  await waitFor(() => autoVoteDone(env), 'arrêté')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(env.votes.length, 1, 'rien n’est voté après « Arrêter »')
  assert.equal(env.calls.judge.codeAdvice.length, 2, 'aucune nouvelle demande après « Arrêter »')
  assert.equal(env.session.getDuelView().autoVote.error, null, 'un arrêt voulu n’est pas une erreur')
  assert.equal(env.session.getDuelView().autoVote.left, 3, 'les trois autres attendent toujours')
})

test('étape 488 : une panne d’Anthropic arrête Claude avec un message clair ; les votes déjà faits restent', async () => {
  const env = setup({
    installed: MODELS,
    vramGb: 80,
    judge: {
      key: 'sk-ant-cle',
      codeAdviceImpl: (n) => {
        if (n === 2) throw new JudgeStopError('network', 'network')
        return { outcome: 'a', reason: 'ok' }
      }
    }
  })
  await readyBatch(env)
  await env.session.startDuelAutoVote('claude-haiku-5-5', 'low')
  await waitFor(() => autoVoteDone(env), 'arrêté par la panne')
  const view = env.session.getDuelView()
  assert.match(view.autoVote.error, /joindre Anthropic/, 'le vrai problème, en mots de Léo')
  assert.equal(env.votes.length, 1, 'le vote fait avant la panne reste')
  assert.equal(env.calls.judge.codeAdvice.length, 2, 'pas de nouvelle demande après la panne')
})

test('étape 488 : sans clé, sans duel prêt, hors d’une file ou pendant le juge automatique — refusé avec une raison', async () => {
  const noKey = setup({ installed: MODELS, vramGb: 80 })
  await readyBatch(noKey)
  await assert.rejects(() => noKey.session.startDuelAutoVote('claude-sonnet-5-5', 'medium'), /Ajoute d'abord ta clé API Claude/)
  assert.equal(noKey.session.getDuelView().autoVote, null)

  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const busy = setup({ installed: MODELS, vramGb: 80, generateGate: gate, judge: { key: 'sk-ant-cle' } })
  await readyCode(busy)
  busy.session.startDuelBatch(['Un', 'Deux'])
  await assert.rejects(() => busy.session.startDuelAutoVote('claude-sonnet-5-5', 'medium'), /Aucun duel n'est prêt/)
  release()

  const single = setup({ installed: MODELS, vramGb: 80, judge: { key: 'sk-ant-cle' } })
  await readyCode(single)
  await assert.rejects(() => single.session.startDuelAutoVote('claude-sonnet-5-5', 'medium'), /Aucun duel/)
})

test('étape 381 : sur une petite carte, un seul modèle à la fois — la file avance quand même jusqu’au bout', async () => {
  const env = setup({ installed: MODELS, vramGb: 8 })
  await readyCode(env)
  const started = env.session.startDuelBatch(['Un compteur', 'Une horloge'])
  assert.equal(running(started), 1, 'un seul à la fois')
  await waitFor(() => env.session.getDuelView().batch.every((r) => r.a === 'done' && r.b === 'done'), 'tout fini')
  // Jamais deux modèles DIFFÉRENTS à la fois sur 8 Go. Deux côtés du même modèle peuvent tourner ensemble (Ollama ne le
  // charge qu'une fois) : compter les côtés en cours rendait ce test aléatoire, selon les paires tirées.
  assert.equal(env.calls.mostModels, 1, 'jamais deux modèles à la fois sur 8 Go')
  // B ne se lance pas à la main dans une file : c'est Jaris qui le fait.
  env.session.openBatchRound(env.session.getDuelView().batch[0].number)
  assert.throws(() => env.session.runDuelB())
})

test('étape 381 : « Tout arrêter » retire ce qui n’est pas fini, garde ce qui est prêt pour le vote', async () => {
  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const env = setup({ installed: MODELS, vramGb: 80, generateGate: gate })
  await readyCode(env)
  env.session.startDuelBatch(['Un', 'Deux', 'Trois', 'Quatre'])
  env.session.stopDuelRun()
  release()
  // Tout tournait ou attendait : rien n'est prêt, la file disparaît et un duel ordinaire reprend.
  await waitFor(() => env.session.getDuelView().batch === null, 'file vidée')
  const view = env.session.getDuelView()
  assert.equal(view.round.prompt, null)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.ok(env.calls.generate.length <= 4, 'les demandes qui attendaient ne partent jamais')
  assert.equal(env.votes.length, 0)
})

test('étape 381 : arrêter un duel ouvert de la file n’arrête que lui ; les autres continuent', async () => {
  const env = setup({ installed: MODELS, vramGb: 80 })
  await readyCode(env)
  const started = env.session.startDuelBatch(['Un', 'Deux'])
  env.session.openBatchRound(started.batch[0].number)
  env.session.stopDuelRun()
  const after = env.session.getDuelView()
  assert.equal(after.round, null, 'retour à la liste')
  assert.deepEqual(after.batch.map((r) => r.prompt), ['Deux'])
  await waitFor(() => env.session.getDuelView().batch[0].a === 'done' && env.session.getDuelView().batch[0].b === 'done', 'l’autre a fini')
})

test('étape 381 : refusé en Conversation, sous 2 ou au-delà de 12 demandes, ou pendant une file', async () => {
  const conv = setup({ installed: MODELS, vramGb: 80 })
  await readySession(conv)
  assert.throws(() => conv.session.startDuelBatch(['Un', 'Deux']), /Code/)
  const env = setup({ installed: MODELS, vramGb: 80 })
  await readyCode(env)
  assert.throws(() => env.session.startDuelBatch(['Un', '   ']), /entre 2 et 12/)
  assert.throws(() => env.session.startDuelBatch(Array.from({ length: 13 }, (_, i) => `D${i}`)), /entre 2 et 12/)
  env.session.startDuelBatch(['Un', 'Deux'])
  assert.throws(() => env.session.startDuelBatch(['Trois', 'Quatre']))
})

// --- Étape 382 : la série de duels Code ---------------------------------------------------------------------------

/** Les modèles réellement utilisés par chaque génération, dans l'ordre. */
const generatedModels = (env) => env.calls.generate.map((g) => g.options.model)
const seriesDone = (env) => {
  const view = env.session.getDuelView()
  return Boolean(view?.batch?.length) && view.batch.every((r) => ['done', 'error'].includes(r.a) && ['done', 'error'].includes(r.b)) && !view.series?.active
}
const CODE_IDEAS = new Set(Array.from({ length: duelModule.DUEL_CODE_IDEAS }, (_, i) => i18nModules()['../../shared/i18n'].t(`duel.suggest.code.${i + 1}`)))

test('étape 382 : la série — chaque modèle au moins N duels, chaque modèle téléchargé une fois puis supprimé après son dernier duel', async () => {
  // Aucun modèle dont Jaris se sert parmi ceux de la série : tous peuvent être supprimés.
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' } })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const started = await env.session.startDuel('code', 4, 3)
  assert.equal(started.phase, 'ready')
  assert.ok(started.batch.length >= 6, 'au moins 4 × 3 / 2 duels')
  for (const item of started.batch) assert.ok(CODE_IDEAS.has(item.prompt), `une idée de la liste : ${item.prompt}`)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  const view = env.session.getDuelView()
  assert.equal(view.batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
  // Jamais une génération lancée avant que son modèle soit sur le disque.
  assert.equal(env.calls.notInstalled ?? 0, 0)
  // Au moins 3 duels par modèle.
  const counts = new Map()
  for (const model of generatedModels(env)) counts.set(model, (counts.get(model) ?? 0) + 1)
  for (const model of MODELS) assert.ok((counts.get(model) ?? 0) >= 3, `${model} : ${counts.get(model)} duels`)
  // Chaque modèle téléchargé UNE fois, supprimé ensuite, et plus jamais utilisé après sa suppression.
  assert.deepEqual([...env.calls.pulls].sort(), [...MODELS].sort())
  assert.deepEqual([...env.calls.deleted].sort(), [...MODELS].sort())
  assert.equal(view.series.deleted, 4)
  // Le PC reste éveillé pendant la série, plus après.
  assert.deepEqual(env.calls.awake, [true, false])
  // Anonymat : aucun nom de modèle n'est parti vers l'écran.
  const sent = JSON.stringify(env.emitted)
  for (const model of MODELS) assert.ok(!sent.includes(model), `nom envoyé à l'écran : ${model}`)
  // Gardée sur le disque à chaque étape.
  assert.ok(env.seriesStore.snapshot.rounds.length === view.batch.length)
  assert.ok(env.seriesStore.apps.size >= view.batch.length * 2 - 1)
})

test('étape 385 : série sur une grosse carte — plusieurs modèles en même temps, 4 duels au plus par modèle, chacun téléchargé une fois', async () => {
  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const env = setup({ category: 'code', vramGb: 140, profile: { name: 'Léo' }, generateGate: gate })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  let mostPerModel = 0
  const gen = env.calls.generate
  const pushGen = gen.push.bind(gen)
  gen.push = (entry) => {
    const n = pushGen(entry)
    mostPerModel = Math.max(mostPerModel, (env.calls.active.get(entry.options.model) ?? 0) + 1)
    return n
  }
  await env.session.startDuel('code', 4, 10)
  // Les générations attendent : le gardien a le temps de télécharger les autres modèles, qui démarrent à leur tour.
  await waitFor(() => env.calls.active.size === MODELS.length, 'les 4 modèles tournent ensemble')
  release()
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  assert.ok(mostPerModel <= 4, `${mostPerModel} duels à la fois pour un même modèle`)
  assert.equal(env.session.getDuelView().batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
  assert.equal(env.calls.notInstalled ?? 0, 0)
  assert.deepEqual([...env.calls.pulls].sort(), [...MODELS].sort())
  assert.deepEqual([...env.calls.deleted].sort(), [...MODELS].sort())
})

test('étape 382 : un modèle supprimé n’est plus jamais utilisé après, ni retéléchargé', async () => {
  const order = []
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' } })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const deleteModel = env.calls.deleted
  const pushed = deleteModel.push.bind(deleteModel)
  deleteModel.push = (model) => {
    order.push(['delete', model])
    return pushed(model)
  }
  const gen = env.calls.generate
  const pushGen = gen.push.bind(gen)
  gen.push = (entry) => {
    order.push(['use', entry.options.model])
    return pushGen(entry)
  }
  await env.session.startDuel('code', 4, 4)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  for (const model of MODELS) {
    const deletedAt = order.findIndex(([kind, m]) => kind === 'delete' && m === model)
    assert.ok(deletedAt >= 0, `${model} supprimé`)
    assert.ok(!order.slice(deletedAt).some(([kind, m]) => kind === 'use' && m === model), `${model} utilisé après sa suppression`)
  }
  assert.equal(env.calls.pulls.length, 4)
})

test('étape 382 : un modèle dont Jaris se sert, ou déjà sur le PC, n’est jamais supprimé', async () => {
  const env = setup({ category: 'code', vramGb: 8, installed: ['charlie-model:4b'] })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  await env.session.startDuel('code', 4, 2)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  // alpha et bravo servent à Jaris (profil), charlie était déjà là : seul delta part.
  assert.deepEqual(env.calls.deleted, ['delta-model:7b'])
  assert.ok(!env.calls.pulls.includes('charlie-model:4b') || env.installed.includes('charlie-model:4b'))
})

test('étape 382 : disque limité — jamais plus de modèles téléchargés qu’il n’en tient, et aucun duel abandonné', async () => {
  const sizes = Object.fromEntries(MODELS.map((m) => [m, 10]))
  // 5 Go de marge : 25 Go utilisables, soit 2 modèles de 10 Go à la fois.
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, sizes, freeDiskGb: 30 })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  let most = 0
  const pulls = env.calls.pulls
  const push = pulls.push.bind(pulls)
  pulls.push = (model) => {
    most = Math.max(most, env.installed.length + 1)
    return push(model)
  }
  await env.session.startDuel('code', 4, 3)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  assert.ok(most <= 2, `${most} modèles sur le disque en même temps`)
  assert.equal(env.session.getDuelView().dropped, 0)
  assert.equal(env.session.getDuelView().batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
})

test('étape 383 : disque plein sur une machine dont Jaris ne connaît pas la place — la série attend une suppression, puis reprend', async () => {
  const sizes = Object.fromEntries(MODELS.map((m) => [m, 10]))
  // 15 Go sur le « pod » : un seul modèle de 10 Go à la fois — le suivant est toujours refusé d'abord (avec 25 Go,
  // deux modèles tenaient et, selon le tirage du planning, aucun refus n'arrivait parfois). Jaris ne connaît pas cette place.
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, sizes, podDiskGb: 15 })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  await env.session.startDuel('code', 4, 3)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  const view = env.session.getDuelView()
  assert.equal(view.dropped, 0, 'aucun modèle abandonné : le disque s’est libéré')
  assert.equal(view.batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
  assert.deepEqual([...env.calls.pulled].sort(), [...MODELS].sort(), 'chaque modèle téléchargé une fois au bout du compte')
  assert.ok(env.calls.pulls.length > MODELS.length, 'au moins un téléchargement refusé par le disque, puis refait')
})

test('étape 383 : disque plein et rien à supprimer — les duels du modèle partent, avec une raison claire', async () => {
  const sizes = Object.fromEntries(MODELS.map((m) => [m, 10]))
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, sizes, podDiskGb: 5 })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  await env.session.startDuel('code', 4, 2)
  await waitFor(() => !env.session.getDuelView()?.series?.active, 'la série s’arrête au lieu d’attendre sans fin')
  const view = env.session.getDuelView()
  assert.ok(view.dropped > 0)
  assert.equal(view.dropReason, i18nModules()['../../shared/i18n'].t('duel.series.diskFull'))
  assert.equal(env.calls.pulled.length, 0)
})

test('étape 384 : la série déduit les duels déjà votés ; tout est déjà fait → refusée avec une explication', async () => {
  const [first, ...others] = MODELS
  const vote = (a, b) => ({ id: `v-${a}-${b}-${Math.random()}`, category: 'code', at: 0, sessionId: 's', modelA: a, modelB: b, outcome: 'a' })
  // Le premier modèle a déjà 3 duels Code (dont un compté sous « :latest »), un vote Conversation ne compte pas.
  const priorVotes = [vote(first, 'zz:1b'), vote('zz:1b', first), vote(`${first.split(':')[0]}:latest`, 'zz:1b'), { ...vote(others[0], 'zz:1b'), category: 'conversation' }]
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, priorVotes })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const started = await env.session.startDuel('code', [...MODELS], 3)
  assert.ok(started.batch.length > 0)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  const counts = new Map()
  for (const model of generatedModels(env)) counts.set(model, (counts.get(model) ?? 0) + 1)
  for (const m of others) assert.ok((counts.get(m) ?? 0) >= 3, `${m} : ${counts.get(m)}`)
  // Étape 455 : il ne rejoue que pour éviter qu'une paire se répète (les 3 autres n'ont que 2 adversaires chacun à
  // part lui) — au plus un duel contre chacun d'eux, jamais ses 3 duels refaits en entier.
  assert.ok((counts.get(first) ?? 0) <= others.length, `${first} avait déjà ses 3 duels : ${counts.get(first)} de plus`)

  const full = MODELS.flatMap((a) => MODELS.filter((b) => b !== a).map((b) => vote(a, b)))
  const done = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, priorVotes: full })
  await assert.rejects(() => done.session.startDuel('code', [...MODELS], 3), /déjà 3 duels/)
  assert.equal(done.session.getDuelView(), null, 'aucune session laissée derrière')
})

test('étape 382 : Ollama arrêté en pleine série — rien n’est compté comme une erreur du modèle, tout reprend quand il revient', async () => {
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' } })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20, ollamaRetryMs: 30 })
  await env.session.startDuel('code', 4, 2)
  await waitFor(() => env.calls.generate.length >= 1, 'une génération a commencé')
  env.setOllamaDown(true)
  await waitFor(() => env.session.getDuelView().series?.waiting === 'ollama', 'la série attend Ollama')
  env.setOllamaDown(false)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  const view = env.session.getDuelView()
  assert.equal(view.batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
  assert.equal(view.series.waiting, null)
})

test('étape 382 : « model not found » — le modèle est retéléchargé et le côté refait, pas compté comme une erreur', async () => {
  let failed = false
  const env = setup({
    category: 'code',
    vramGb: 8,
    profile: { name: 'Léo' },
    generateImpl: (_prompt, options) => {
      if (!failed && options.model === 'alpha-model:3b') {
        failed = true
        throw new Error("model 'alpha-model:3b' not found")
      }
      return { html: `<html><body>${options.model.length}</body></html>`, issues: [], dir: '' }
    }
  })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  await env.session.startDuel('code', 4, 2)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  assert.ok(failed)
  assert.equal(env.session.getDuelView().batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
})

// Étape 484 (Léo : « ajoute les séries dans Vision »).
const SAMPLES = [
  { name: 'chat-egyptien.jpg', base64: 'SU1HMQ==' },
  { name: 'iris.jpg', base64: 'SU1HMg==' },
  { name: 'meteo.jpg', base64: 'SU1HMw==' }
]
const VISION_PROFILE = { name: 'Léo', models: { flash: 'alpha-model:3b', medium: 'alpha-model:3b', large: 'bravo-model:8b' }, visionModel: 'alpha-model:3b' }

test('étape 484 : série Vision — chaque duel décrit une image proposée tirée au hasard, gardée par son NOM', async () => {
  const store = newSeriesStore()
  const env = setup({ installed: MODELS, profile: VISION_PROFILE, seriesStore: store, visionSamples: SAMPLES })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const started = await env.session.startDuel('vision', 4, 2)
  assert.equal(started.category, 'vision')
  assert.ok(started.batch.length >= 4)
  for (const item of started.batch) assert.ok(SAMPLES.some((s) => s.name === item.sample), `image proposée : ${item.sample}`)
  // Paquet mélangé : les 3 images sortent avant qu'une revienne.
  assert.equal(new Set(started.batch.slice(0, 3).map((item) => item.sample)).size, 3)
  await waitFor(() => seriesDone(env), 'la série Vision a fini de tourner')
  // Chaque modèle a décrit l'image de SON duel, avec la consigne fixe, sans outil.
  assert.equal(env.calls.vision.length, started.batch.length * 2)
  for (const call of env.calls.vision) {
    assert.equal(call.messages.at(-1).content, 'Décris cette image.')
    assert.ok(SAMPLES.some((s) => call.messages.at(-1).images[0] === s.base64))
    assert.equal(call.tools, undefined)
  }
  assert.equal(env.calls.converse.length, 0)
  // Gardée sur le disque : la catégorie et le nom de l'image, jamais l'image.
  assert.equal(store.snapshot.category, 'vision')
  assert.ok(store.snapshot.rounds.every((r) => SAMPLES.some((s) => s.name === r.sample)))
  assert.ok(!store.json.includes('SU1H'), 'aucune image dans le fichier de la série')
  // Le duel ouvert dit quelle image afficher ; le vote marche comme en Code.
  const first = env.session.getDuelView().batch[0]
  env.session.openBatchRound(first.number)
  assert.equal(env.session.getDuelView().round.sample, first.sample)
  await env.session.voteDuel('a')
  assert.equal(env.votes.at(-1).category, 'vision')
  assert.equal(JSON.stringify(env.votes).includes('SU1H'), false, 'l’image n’est jamais gardée avec le vote')
})

test('étape 484 : série Vision reprise après un redémarrage — images relues par leur nom ; sans image, le duel est retiré', async () => {
  const store = newSeriesStore()
  const first = setup({ installed: MODELS, profile: VISION_PROFILE, seriesStore: store, visionSamples: SAMPLES })
  first.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const started = await first.session.startDuel('vision', 4, 2)
  first.session.abortDuel()
  await waitFor(() => !first.session.getDuelView().series?.active, 'série arrêtée')
  const saved = store.snapshot
  // Jaris mis à jour sans l'image « iris.jpg » : ses duels sont retirés, les autres reprennent avec la bonne image.
  const kept = SAMPLES.filter((s) => s.name !== 'iris.jpg')
  const second = setup({ installed: MODELS, profile: VISION_PROFILE, seriesStore: store, visionSamples: kept })
  second.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  assert.equal(await second.session.restoreDuelSeries(), true)
  const restored = second.session.getDuelView()
  assert.equal(restored.category, 'vision')
  assert.equal(restored.batch.length, saved.rounds.filter((r) => r.sample !== 'iris.jpg').length)
  await waitFor(() => seriesDone(second), 'la série reprise a fini')
  for (const call of second.calls.vision) assert.ok(kept.some((s) => call.messages.at(-1).images[0] === s.base64))
  assert.ok(started.batch.length >= restored.batch.length)
})

// Étape 506 (Léo : « ajoute plein de propositions agentique, et aussi les séries dans Agentique »).
test('étape 506 : Agentique — la tâche choisie par Léo (son identifiant) ; inconnue = refusée ; la liste est dans la vue', async () => {
  const runs = []
  globalThis.__duelAgentRun = async (task) => {
    runs.push(task)
    return { replies: ['Oui, fait.'], ok: true }
  }
  try {
    const env = setup({ installed: MODELS })
    await env.session.startDuel('agent', 4)
    await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
    assert.deepEqual(env.session.getDuelView().agentTasks.map((x) => [x.id, x.played]), [['ouvrir-bloc-notes', false], ['chercher-mail', false]])
    assert.throws(() => env.session.askDuel('tache-inventee'))
    env.session.askDuel('chercher-mail')
    await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
    assert.deepEqual(runs.map((r) => r.id), ['chercher-mail', 'chercher-mail'])
    // Une tâche en deux messages : le deuxième part comme suite, le même pour les deux.
    assert.deepEqual(env.session.getDuelView().round.followUps, ['Et réponds-lui oui'])
    assert.equal(env.session.getDuelView().agentTasks.find((x) => x.id === 'chercher-mail').played, true)
    // Hors Agentique, pas de liste de tâches.
    const chat = setup({ installed: MODELS })
    await chat.session.startDuel('conversation', 4)
    assert.equal(chat.session.getDuelView().agentTasks, undefined)
  } finally {
    delete globalThis.__duelAgentRun
  }
})

test('étape 506 : série Agentique — une tâche par duel, jouée seule ; gardée par son identifiant avec actions et verdict, puis reprise', async () => {
  const store = newSeriesStore()
  globalThis.__duelAgentRun = async (task, model, _think, _signal, onStep) => {
    onStep({ kind: 'tool', turn: 0, name: 'open_app', args: { app_name: 'Bloc-notes' }, result: 'Bloc-notes a été lancé.' })
    return { replies: task.turns.map((_, i) => `Réponse ${i + 1} de ${model}`), ok: model < 'c' }
  }
  try {
    const env = setup({ installed: MODELS, seriesStore: store })
    env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
    const started = await env.session.startDuel('agent', 4, 2)
    assert.equal(started.category, 'agent')
    assert.ok(started.batch.length >= 4)
    // Paquet mélangé : les deux tâches sortent avant qu'une revienne.
    assert.deepEqual(new Set(started.batch.slice(0, 2).map((item) => item.prompt)), new Set(['Ouvre le bloc-notes et écris bonjour', 'Cherche le mail de Julie']))
    await waitFor(() => seriesDone(env), 'la série Agentique a fini de tourner')
    assert.equal(env.calls.converse.length, 0, 'jamais converse() : aucun vrai outil')
    // Gardée sur le disque : la catégorie, la tâche (identifiant et jeu de résultats), les actions et le verdict.
    assert.equal(store.snapshot.category, 'agent')
    // Une tâche en deux messages : les actions du premier sont dans « earlier », celles du dernier dans « actions ».
    const allActions = (side) => [...(side.earlier ?? []).flatMap((turn) => turn.actions), ...(side.actions ?? [])]
    for (const r of store.snapshot.rounds) {
      assert.ok(['ouvrir-bloc-notes', 'chercher-mail'].includes(r.task.id))
      assert.deepEqual(allActions(r.a), [{ tool: 'open_app', detail: 'Bloc-notes' }])
      assert.equal(typeof r.a.check, 'boolean')
    }
    // Ouvert : le verdict reste caché jusqu'au vote.
    const first = env.session.getDuelView().batch[0]
    env.session.openBatchRound(first.number)
    assert.deepEqual([env.session.getDuelView().round.a.check, env.session.getDuelView().round.b.check], [null, null])
    await env.session.voteDuel('a')
    assert.equal(typeof env.session.getDuelView().round.a.check, 'boolean')
    assert.equal(env.votes.at(-1).category, 'agent')
    // Jaris fermé puis rouvert : la série reprend avec ses tâches, actions et verdicts.
    env.session.abortDuel()
    await waitFor(() => !env.session.getDuelView().series?.active, 'série arrêtée')
    const second = setup({ installed: MODELS, seriesStore: store })
    second.session.setDuelSeriesDelays({ idleCheckMs: 20 })
    assert.equal(await second.session.restoreDuelSeries(), true)
    const restored = second.session.getDuelView()
    assert.equal(restored.category, 'agent')
    assert.equal(restored.batch.length, started.batch.length - 1)
    const next = restored.batch[0]
    second.session.openBatchRound(next.number)
    const round = second.session.getDuelView().round
    assert.deepEqual(allActions(round.a), [{ tool: 'open_app', detail: 'Bloc-notes' }])
    await second.session.voteDuel('b')
    assert.equal(typeof second.session.getDuelView().round.b.check, 'boolean', 'le verdict gardé est montré après le vote')
  } finally {
    delete globalThis.__duelAgentRun
  }
})

test('étape 484 : série Vision sans images proposées — refusée avec une phrase claire ; Conversation toujours refusée', async () => {
  const env = setup({ installed: MODELS, profile: VISION_PROFILE, visionSamples: [] })
  await assert.rejects(() => env.session.startDuel('vision', 4, 2), /images proposées sont introuvables/)
  const chat = setup({ installed: MODELS })
  await assert.rejects(() => chat.session.startDuel('conversation', 4, 2), /seulement en Code/)
})

test('étape 382 : Jaris fermé en pleine série, puis rouvert — les duels finis attendent le vote, les autres reprennent', async () => {
  const store = newSeriesStore()
  const first = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, seriesStore: store })
  first.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const started = await first.session.startDuel('code', 4, 3)
  const total = started.batch.length
  await waitFor(() => first.session.getDuelView().batch.filter((r) => r.a === 'done' && r.b === 'done').length >= 2, 'deux duels finis')
  // Un vote avant de fermer : il ne doit plus être dans la série gardée.
  const ready = first.session.getDuelView().batch.find((r) => r.a === 'done' && r.b === 'done')
  first.session.openBatchRound(ready.number)
  await first.session.voteDuel('a')
  // Gardé tout de suite après le vote, sans attendre la fermeture : une coupure de courant juste après ne le refait pas.
  await waitFor(() => !store.snapshot.rounds.some((r) => r.number === ready.number), 'vote retiré de la série gardée')
  first.session.abortDuel()
  await waitFor(() => !first.session.getDuelView().series?.active, 'série arrêtée')
  const saved = store.snapshot
  assert.ok(saved, 'la série est gardée sur le disque')
  assert.equal(saved.rounds.length, total - 1, 'le duel voté n’y est plus')
  assert.ok(!saved.rounds.some((r) => r.number === ready.number))

  // Nouveau lancement de Jaris, même disque.
  const second = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' }, seriesStore: store, installed: [...first.installed] })
  second.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  assert.equal(await second.session.restoreDuelSeries(), true)
  const restored = second.session.getDuelView()
  assert.equal(restored.category, 'code')
  assert.equal(restored.batch.length, total - 1)
  const finishedBefore = saved.rounds.filter((r) => r.a.status === 'done' && r.b.status === 'done').map((r) => r.number)
  for (const number of finishedBefore) {
    const item = restored.batch.find((r) => r.number === number)
    assert.equal(item.a, 'done')
    assert.equal(item.b, 'done')
  }
  await waitFor(() => seriesDone(second), 'la série reprise a fini')
  // Seuls les côtés pas encore faits sont refaits (un côté fini garde son application).
  const idleSides = saved.rounds.reduce((sum, r) => sum + (r.a.status === 'idle') + (r.b.status === 'idle'), 0)
  assert.ok(idleSides > 0, 'des côtés restaient à faire')
  assert.equal(second.calls.generate.length, idleSides)
  // Un duel fini avant la fermeture se rouvre avec son application.
  second.session.openBatchRound(finishedBefore[0])
  assert.ok(second.session.getDuelView().round.a.previewUrl)
  assert.ok(second.session.duelSideCode('a'))
})

test('étape 382 : tout voté — la série gardée est effacée ; « Terminer » l’efface aussi', async () => {
  const env = setup({ category: 'code', vramGb: 80, profile: { name: 'Léo' } })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  await env.session.startDuel('code', 4, 1)
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  for (const item of env.session.getDuelView().batch) {
    env.session.openBatchRound(item.number)
    await env.session.voteDuel('tie')
    env.session.nextDuel()
  }
  assert.equal(env.session.getDuelView().batch, null)
  assert.equal(env.seriesStore.json, null)
  assert.ok(env.seriesStore.cleared >= 1)

  const other = setup({ category: 'code', vramGb: 80, profile: { name: 'Léo' } })
  other.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  await other.session.startDuel('code', 4, 2)
  assert.ok(other.seriesStore.json)
  // Étape 388 : des duels pas votés — « Terminer » est refusé sans confirmation, et rien n'est effacé.
  await assert.rejects(other.session.endDuel(), /pas encore votés/)
  assert.ok(other.seriesStore.json, 'la série gardée n’est pas effacée sans confirmation')
  assert.ok(other.session.getDuelView().batch?.length, 'les duels sont toujours là')
  await other.session.endDuel(true)
  assert.equal(other.seriesStore.json, null)
})

test('étape 382 : « Tout arrêter » arrête la série (téléchargement compris) et garde ce qui est prêt', async () => {
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' } })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  const gates = new Map(MODELS.map((m) => [m, env.gatePull(m)]))
  await env.session.startDuel('code', 4, 3)
  // Les trois premiers modèles arrivent ; le quatrième reste en cours de téléchargement.
  for (let k = 1; k <= 3; k++) {
    await waitFor(() => env.calls.pulls.length >= k, `téléchargement ${k}`)
    gates.get(env.calls.pulls[k - 1])()
  }
  await waitFor(() => env.calls.pulls.length === 4, 'quatrième téléchargement en cours')
  const last = env.calls.pulls[3]
  await waitFor(() => env.session.getDuelView().batch.some((r) => r.a === 'done' && r.b === 'done'), 'un duel prêt pour le vote')
  env.session.stopDuelRun()
  gates.get(last)()
  await waitFor(() => !env.session.getDuelView().series?.active, 'série arrêtée')
  // Le téléchargement en cours est annulé : rien n'arrive sur le disque après « Tout arrêter ».
  assert.ok(!env.calls.pulled.includes(last), 'le téléchargement aurait dû être annulé')
  const view = env.session.getDuelView()
  assert.ok(view.batch.length > 0, 'les duels prêts restent à voter')
  assert.ok(view.batch.every((r) => r.a === 'done' && r.b === 'done'))
})

test('étape 382 : refusé hors Code, ou avec un nombre de duels par modèle impossible', async () => {
  const env = setup()
  await assert.rejects(env.session.startDuel('conversation', 4, 5))
  await assert.rejects(env.session.startDuel('code', 4, 0))
  await assert.rejects(env.session.startDuel('code', 4, 51))
  await assert.rejects(env.session.startDuel('code', 4, 2.5))
})

// --- Étape 399 : Claude juge les duels Conversation (clé API de Léo) ---------------------------------------------------

async function judgedSession(env, perModel = 1, screens = false) {
  const started = await env.session.startDuel('conversation', 4, undefined, perModel, screens)
  await waitFor(() => {
    const judge = env.session.getDuelView()?.judge
    return Boolean(judge && (judge.finished || judge.error || judge.stopped))
  }, 'duels jugés finis')
  return started
}

test('étape 399 : Claude écrit chaque demande, A puis B répondent, Claude vote — mis de côté, jamais compté', async () => {
  const env = setup({ installed: MODELS, judge: { key: 'sk-ant-cle-de-test' } })
  const started = await judgedSession(env, 2)
  const view = env.session.getDuelView()
  assert.ok(started.judge, 'la session annonce le juge')
  assert.equal(view.judge.finished, true)
  assert.equal(view.judge.error, null)
  const total = view.judge.total
  assert.ok(total >= 4, `au moins 2 duels par modèle sur 4 modèles (reçu ${total})`)
  assert.equal(env.reviews.length, total, 'un vote proposé par duel')
  assert.equal(env.votes.length, 0, 'aucun vote compté tant que Léo n’a pas vérifié')
  // Chaque modèle fait au moins 2 duels.
  const count = new Map()
  for (const r of env.reviews) for (const m of [r.modelA, r.modelB]) count.set(m, (count.get(m) ?? 0) + 1)
  for (const model of MODELS) assert.ok((count.get(model) ?? 0) >= 2, `${model} : au moins 2 duels`)
  const first = env.reviews[0]
  assert.equal(first.judge, 'claude-sonnet-5-5')
  assert.equal(first.outcome, 'a')
  assert.equal(first.prompt, 'Demande numéro 1')
  assert.equal(first.sides.a.text, 'C’est ouvert.')
  assert.deepEqual(first.sides.a.actions.map((a) => a.tool), ['open_app'])
  // A répond avant B, chacun avec SON modèle ; une demande écrite par Claude par duel.
  const asked = env.calls.converse.map((args) => [args[0], args.at(-1).model])
  assert.deepEqual(asked.slice(0, 2), [['Demande numéro 1', first.modelA], ['Demande numéro 1', first.modelB]])
  assert.equal(env.calls.judge.questions.length, total)
  // Claude voit ce que les outils ont VRAIMENT répondu, pas seulement ce que le modèle affirme.
  assert.ok(env.calls.judge.verdicts[0].a.toolLog.some((line) => /Résultat de l'outil : L'application Bloc-notes a été lancée/.test(line)))
  // Claude ne se répète pas : il reçoit les demandes déjà posées ; jamais l'outil d'extinction.
  assert.deepEqual(env.calls.judge.questions[1].previous, ['Demande numéro 1'])
  assert.ok(!env.calls.judge.questions[0].tools.includes('shutdown_pc'))
  assert.equal(env.calls.judge.questions[0].key, 'sk-ant-cle-de-test')
  // L'écran ne voit jamais un nom de modèle, et le PC reste éveillé le temps des duels.
  assertAnonymous(env.emitted, 'duels jugés par Claude')
  assert.deepEqual(env.calls.awake, [true, false])
  // Léo ne peut pas voter à la place de Claude pendant ce temps.
  assert.throws(() => env.session.askDuel('autre chose'))
})

test('étape 399 : sans clé, ou hors Conversation, rien ne démarre', async () => {
  const noKey = setup({ installed: MODELS })
  await assert.rejects(() => noKey.session.startDuel('conversation', 4, undefined, 2), /clé API Claude/)
  assert.equal(noKey.session.getDuelView(), null)
  const code = setup({ installed: MODELS, judge: { key: 'sk-ant-x' } })
  await assert.rejects(() => code.session.startDuel('code', 4, undefined, 2))
  await assert.rejects(() => code.session.startDuel('conversation', 4, undefined, 0))
})

test('étape 399 : « Arrêter » stoppe tout, les votes déjà proposés restent à vérifier', async () => {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const env = setup({
    installed: MODELS,
    judge: {
      key: 'sk-ant-x',
      questionImpl: async (n) => {
        if (n === 2) await gate
        return `Demande ${n}`
      }
    }
  })
  await env.session.startDuel('conversation', 4, undefined, 2)
  // Étape 455 : la deuxième demande est écrite pendant le premier duel ; on attend aussi le vote du premier.
  await waitFor(() => env.calls.judge.questions.length === 2 && env.reviews.length === 1, 'premier vote, deuxième demande en cours')
  env.session.stopDuelRun()
  release()
  await waitFor(() => env.session.getDuelView().judge.step === null, 'arrêté')
  const judge = env.session.getDuelView().judge
  assert.equal(judge.stopped, true)
  assert.equal(judge.finished, false)
  assert.equal(env.reviews.length, 1, 'le vote déjà proposé reste')
  const conversed = env.calls.converse.length
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(env.calls.converse.length, conversed, 'plus aucun modèle ne répond après « Arrêter »')
})

test('étape 455 : Claude écrit la demande suivante pendant le duel, et juge pendant que le duel suivant tourne', async () => {
  let env
  let release
  const gate = new Promise((resolve) => (release = resolve))
  // Combien de réponses de modèles avaient déjà eu lieu quand Claude a écrit chaque demande.
  const askedAfter = []
  env = setup({
    installed: MODELS,
    judge: {
      key: 'sk-ant-x',
      questionImpl: async (n) => {
        askedAfter[n] = env.calls.converse.length
        return `Demande numéro ${n}`
      },
      verdictImpl: async (n) => {
        if (n === 1) await gate
        return { outcome: 'b', reason: `vote ${n}` }
      }
    }
  })
  await env.session.startDuel('conversation', 4, undefined, 2)
  // Le duel 2 commence alors que Claude n'a pas fini de juger le duel 1.
  await waitFor(() => env.calls.converse.some((args) => args[0] === 'Demande numéro 2'), 'le duel 2 démarre')
  assert.equal(env.calls.judge.verdicts.length, 1)
  assert.equal(env.reviews.length, 0, 'le vote du duel 1 est encore en cours')
  // La demande 2 a été écrite avant que B ait répondu au duel 1 (au plus A avait commencé).
  assert.ok(askedAfter[2] <= 1, `demande 2 écrite après ${askedAfter[2]} réponses`)
  // Un seul jugement en attente : le duel 2 fini, Claude ne juge pas le 2 avant d'avoir fini le 1.
  await waitFor(() => env.calls.converse.filter((args) => args[0] === 'Demande numéro 2').length === 2, 'B du duel 2')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(env.calls.judge.verdicts.length, 1)
  release()
  await waitFor(() => env.session.getDuelView()?.judge?.finished, 'série finie')
  const judge = env.session.getDuelView().judge
  assert.equal(judge.error, null)
  assert.equal(env.reviews.length, judge.total, 'chaque duel a son vote, aucun perdu')
  assert.deepEqual(env.reviews.map((r) => r.prompt), env.reviews.map((_r, i) => `Demande numéro ${i + 1}`), 'dans l’ordre, chacun avec SA demande')
  assert.ok(env.reviews.every((r, i) => r.reason === `vote ${i + 1}`))
  assert.equal(env.calls.judge.questions.length, judge.total, 'aucune demande écrite pour rien')
})

test('étape 399 : une panne de Claude arrête avec son message ; un refus de Claude passe juste CE duel', async () => {
  const down = setup({
    installed: MODELS,
    judge: {
      key: 'sk-ant-x',
      verdictImpl: async () => {
        throw new Error('Ta clé API Claude est refusée par Anthropic.')
      }
    }
  })
  await judgedSession(down)
  assert.equal(down.session.getDuelView().judge.error, 'Ta clé API Claude est refusée par Anthropic.')
  assert.equal(down.reviews.length, 0)
  assert.equal(down.calls.judge.verdicts.length, 1, 'arrêt dès la première panne')

  const refused = setup({
    installed: MODELS,
    judge: {
      key: 'sk-ant-x',
      questionImpl: async (n) => {
        if (n === 1) throw new JudgeRefusalError()
        return `Demande ${n}`
      }
    }
  })
  await judgedSession(refused, 1)
  const judge = refused.session.getDuelView().judge
  assert.equal(judge.finished, true)
  assert.equal(judge.skipped, 1)
  assert.equal(refused.reviews.length, judge.total - 1)
})

test('étape 399 : un outil de JARIS en panne — le duel est rejoué une fois, puis passé sans vote de Claude', async () => {
  const env = setup({ installed: MODELS, judge: { key: 'sk-ant-x' }, converseImpl: searchFails() })
  await judgedSession(env, 1)
  const judge = env.session.getDuelView().judge
  assert.equal(judge.finished, true)
  assert.equal(judge.skipped, judge.total, 'chaque duel passé')
  assert.equal(env.reviews.length, 0)
  assert.equal(env.calls.judge.verdicts.length, 0, 'Claude ne juge jamais un duel gâché par Jaris')
  // Rejoué une fois : 2 tours × 2 modèles par duel.
  assert.equal(env.calls.converse.length, judge.total * 4)
})

test('étape 399 : Claude reçoit les outils de CE PC, et l’écran avant A, après A et après B quand Léo l’a choisi', async () => {
  const env = setup({ installed: MODELS, judge: { key: 'sk-ant-cle-de-test', screens: true } })
  await judgedSession(env, 1, true)
  const first = env.calls.judge.verdicts[0]
  assert.ok(first.tools.includes('open_app') && !first.tools.includes('shutdown_pc'), 'la notice liste les outils proposés')
  assert.deepEqual(first.screens, { before: 'image-1', afterA: 'image-2', afterB: 'image-3' })
  // Avant A : la demande est écrite, A n'a pas commencé ; après A : B n'a pas commencé ; après B : avant le vote.
  assert.deepEqual(env.calls.screens.slice(0, 3), ['question', 'a', 'b'])
  // Sans la case cochée : aucune capture, même si Jaris sait en prendre.
  const off = setup({ installed: MODELS, judge: { key: 'sk-ant-cle-de-test', screens: true } })
  await judgedSession(off, 1, false)
  assert.equal(off.calls.screens, undefined)
  assert.equal(off.calls.judge.verdicts[0].screens, null)
})

test('étape 401 : Léo répond aux deux modèles avant de voter, chacun garde SA conversation, le vote garde tout', async () => {
  // A demande la ville, B répond tout de suite : chaque côté a sa propre réponse, que l'autre ne voit jamais.
  const env = setup({
    installed: MODELS,
    converseImpl: async (prompt, _n, _r, _log, history, _s, _l, _c, onToken) => {
      const turn = env.calls.converse.length
      const reply = prompt === 'Quel temps fera-t-il ?' ? (turn === 1 ? 'Dans quelle ville es-tu ?' : 'Je ne sais pas où tu es.') : `Il fera beau à ${prompt} (${history.length} messages avant).`
      onToken?.(reply)
      return reply
    }
  })
  await readySession(env)
  env.session.askDuel('Quel temps fera-t-il ?')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
  assert.throws(() => env.session.followUpDuel('Lyon'), /fini|finir/, 'pas avant que les deux aient répondu')
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
  assert.throws(() => env.session.followUpDuel('   '), /demande/)

  const view = env.session.followUpDuel('Lyon')
  assert.deepEqual(view.round.followUps, ['Lyon'])
  assert.equal(view.round.b.status, 'idle', 'B attend que Léo ait vérifié A, comme pour la demande')
  assert.equal(view.round.b.earlier[0].text, 'Je ne sais pas où tu es.', 'la réponse d’avant reste affichée')
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A répond à Lyon')
  // A reçoit SA conversation : la demande, puis SA réponse — jamais celle de B.
  assert.equal(env.calls.converse[2][0], 'Lyon')
  assert.deepEqual(env.calls.converse[2][4], [
    { role: 'user', content: 'Quel temps fera-t-il ?' },
    { role: 'assistant', content: 'Dans quelle ville es-tu ?' }
  ])
  env.session.runDuelB()
  await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B répond à Lyon')
  assert.deepEqual(env.calls.converse[3][4][1], { role: 'assistant', content: 'Je ne sais pas où tu es.' })
  assert.equal(env.calls.converse[3][11].model, env.calls.converse[1][11].model, 'B reste le même modèle')
  const round = env.session.getDuelView().round
  assert.equal(round.a.text, 'Il fera beau à Lyon (2 messages avant).')
  assertAnonymous(env.emitted, 'pendant la réponse de Léo')

  await env.session.voteDuel('a')
  const vote = env.votes[0]
  assert.equal(vote.prompt, 'Quel temps fera-t-il ?')
  assert.deepEqual(vote.followUps, ['Lyon'])
  assert.equal(vote.sides.a.earlier[0].text, 'Dans quelle ville es-tu ?')
  assert.equal(vote.sides.a.text, 'Il fera beau à Lyon (2 messages avant).')
  assert.deepEqual(env.session.duelHistory()[0].followUps, ['Lyon'])
  // Relu depuis le disque : rien de perdu.
  const reread = duelModule.parseDuelVote(JSON.parse(JSON.stringify(vote)))
  assert.deepEqual(reread.followUps, ['Lyon'])
  assert.equal(reread.sides.b.earlier[0].text, 'Je ne sais pas où tu es.')
  assert.throws(() => env.session.followUpDuel('Paris'), /déjà voté/, 'plus de réponse une fois les noms connus')
})

test('étape 415 : en Code, le deuxième message modifie l’application de CHAQUE modèle (la sienne, jamais celle de l’autre)', async () => {
  let failB = false
  const code = setup({
    installed: MODELS,
    category: 'code',
    generateImpl: (prompt, options) => {
      if (failB && options.model === code.calls.generate[1].options.model) throw new Error('génération ratée')
      return { html: `<p>${options.model}|${prompt}</p>`, issues: [], dir: '' }
    }
  })
  await code.session.startDuel('code', 4)
  await waitFor(() => code.session.getDuelView()?.phase === 'ready', 'prête')
  code.session.askDuel('Un compteur')
  await waitFor(() => code.session.getDuelView().round.a.status === 'done', 'A')
  code.session.runDuelB()
  await waitFor(() => code.session.getDuelView().round.b.status === 'done', 'B')
  const [first, second] = code.calls.generate
  const modelA = first.options.model
  const modelB = second.options.model
  assert.equal(first.current, undefined, 'premier tour : une application neuve')

  const view = code.session.followUpDuel('Ajoute un bouton remise à zéro')
  assertAnonymous([view], 'après le deuxième message')
  await waitFor(() => code.session.getDuelView().round.a.status === 'done', 'A modifie')
  code.session.runDuelB()
  await waitFor(() => code.session.getDuelView().round.b.status === 'done', 'B modifie')
  const [, , editA, editB] = code.calls.generate
  assert.equal(editA.options.model, modelA)
  assert.equal(editA.prompt, 'Ajoute un bouton remise à zéro', 'le message seul : le fichier donne le contexte')
  assert.equal(editA.current, `<p>${modelA}|Un compteur</p>`, 'A modifie SON application')
  assert.equal(editB.current, `<p>${modelB}|Un compteur</p>`, 'B modifie la sienne, jamais celle de A')
  const round = code.session.getDuelView().round
  assert.equal(round.a.earlier.length, 1, 'la version d’avant est gardée comme tour précédent')
  assert.match(round.a.previewUrl, /^jaris-preview:/, 'l’aperçu montre la nouvelle version')

  // Un tour raté (rien d'écrit) : la modification suivante repart de la dernière application réussie.
  failB = true
  code.session.followUpDuel('Mets-le en vert')
  await waitFor(() => code.session.getDuelView().round.a.status === 'done', 'A')
  code.session.runDuelB()
  await waitFor(() => code.session.getDuelView().round.b.status === 'error', 'B échoue')
  failB = false
  code.session.followUpDuel('Et plus grand')
  await waitFor(() => code.session.getDuelView().round.a.status === 'done', 'A')
  code.session.runDuelB()
  await waitFor(() => code.session.getDuelView().round.b.status === 'done', 'B')
  const lastB = code.calls.generate.at(-1)
  assert.equal(lastB.options.model, modelB)
  assert.equal(lastB.current, `<p>${modelB}|Ajoute un bouton remise à zéro</p>`, 'la dernière version réussie de B')
  // Le vote garde la dernière application.
  await code.session.voteDuel('a')
})

test('étape 415 : en Code avec assez de mémoire pour les deux, le deuxième message fait repartir A ET B ensemble', async () => {
  const env = setup({ installed: MODELS, category: 'code', vramGb: 80 })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'session prête')
  assert.equal(env.session.getDuelView().round.together, true)
  env.session.askDuel('Un compteur')
  await waitFor(() => env.session.getDuelView().round.b.status === 'done' && env.session.getDuelView().round.a.status === 'done', 'les deux')
  const view = env.session.followUpDuel('Ajoute un bouton')
  assert.equal(view.round.a.status, 'running')
  assert.equal(view.round.b.status, 'running', 'B n’attend pas A')
  assert.throws(() => env.session.runDuelB(), /finir/i, 'pas de second lancement de B')
  await waitFor(() => env.session.getDuelView().round.b.status === 'done' && env.session.getDuelView().round.a.status === 'done', 'les deux modifient')
  assert.equal(env.calls.generate.length, 4)
})

test('étape 416 : « Écrire le code maintenant » — le côté en cours reçoit le signal, une fois ; jamais hors Code ni à l’arrêt', async () => {
  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const env = setup({ installed: MODELS, category: 'code', generateGate: gate })
  await env.session.startDuel('code', 4)
  await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
  assert.throws(() => env.session.writeNowDuel('a'), /invalide/, 'rien ne tourne')
  env.session.askDuel('Un compteur')
  await waitFor(() => env.calls.generate.length === 1, 'A écrit')
  const signal = env.calls.generate[0].options.writeNow
  assert.equal(signal.aborted, false)
  const view = env.session.writeNowDuel('a')
  assert.equal(signal.aborted, true, 'le générateur de A est prévenu')
  assert.equal(view.round.a.hurried, true, 'le bouton ne revient pas pendant ce tour')
  assertAnonymous([view], 'après « Écrire maintenant »')
  assert.throws(() => env.session.writeNowDuel('b'), /invalide/, 'B ne tourne pas')
  release()
  await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A fini')
  assert.throws(() => env.session.writeNowDuel('a'), /invalide/, 'plus rien à presser une fois fini')

  const chat = setup({ installed: MODELS, converseImpl: () => new Promise(() => {}) })
  await readySession(chat)
  chat.session.askDuel('Salut')
  await waitFor(() => chat.session.getDuelView().round.a.status === 'running', 'A tourne')
  assert.throws(() => chat.session.writeNowDuel('a'), /invalide/, 'pas en Conversation')
})

test('étape 415 : sans application à modifier, le modèle reçoit toute la demande, pas seulement « ajoute un bouton »', () => {
  const code415 = setup().session.codeAsk
  const round = { prompt: 'Un compteur', followUps: ['Ajoute un bouton', 'En vert'] }
  assert.equal(code415(round, { baseHtml: null }, 'En vert'), 'Un compteur\n\nAjoute un bouton\n\nEn vert')
  assert.equal(code415(round, { baseHtml: '<p>x</p>' }, 'En vert'), 'En vert')
  assert.equal(code415({ prompt: 'Un compteur', followUps: [] }, { baseHtml: null }, 'Un compteur'), 'Un compteur')
})

test('étape 401 : pas de réponse aux modèles au-delà de la limite', async () => {
  const env = setup({ installed: MODELS })
  await readySession(env)
  env.session.askDuel('Salut')
  for (let i = 0; i <= duelModule.DUEL_MAX_FOLLOW_UPS; i++) {
    await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A')
    env.session.runDuelB()
    await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
    if (i < duelModule.DUEL_MAX_FOLLOW_UPS) env.session.followUpDuel(`Réponse ${i}`)
  }
  assert.throws(() => env.session.followUpDuel('Encore'), new RegExp(String(duelModule.DUEL_MAX_FOLLOW_UPS)))
  assert.equal(env.session.getDuelView().round.a.earlier.length, duelModule.DUEL_MAX_FOLLOW_UPS)
})

// Étape 506 : le fichier d'une série Agentique ne garde qu'un identifiant de tâche — jamais un chemin ni autre chose.
test('étape 506 : série Agentique relue — identifiant de tâche et jeu de résultats vérifiés, actions raccourcies', () => {
  const base = (task, side = {}) => ({
    format: seriesStoreModule.SERIES_FORMAT,
    version: seriesStoreModule.SERIES_VERSION,
    id: 's',
    createdAt: 1,
    perModel: 2,
    remote: null,
    vramGb: 8,
    sizes: {},
    models: ['a:1b', 'b:2b'],
    downloaded: {},
    dropped: 0,
    dropReason: null,
    deleted: 0,
    category: 'agent',
    rounds: [{ number: 1, pair: ['a:1b', 'b:2b'], prompt: 'Coupe le son.', task, a: { status: 'done', text: 'Fait.', error: null, durationMs: 1, app: false, ...side }, b: { status: 'idle', text: '', error: null, durationMs: null, app: false } }]
  })
  const ok = seriesStoreModule.parseSeriesSnapshot(base({ id: 'duel-couper-son', variant: 0 }, { actions: [{ tool: 'media_control', detail: 'x'.repeat(900) }], check: true }))
  assert.equal(ok.category, 'agent')
  assert.deepEqual(ok.rounds[0].task, { id: 'duel-couper-son', variant: 0 })
  assert.equal(ok.rounds[0].a.actions[0].detail.length, 500)
  assert.equal(ok.rounds[0].a.check, true)
  for (const bad of [{ id: '../secret', variant: 0 }, { id: 'duel-pause', variant: 2 }, { id: '', variant: 0 }, null]) {
    assert.equal(seriesStoreModule.parseSeriesSnapshot(base(bad)), null, JSON.stringify(bad))
  }
})

// Étape 531 (relecture « les duels font-ils comme Jaris ? ») : l'avis de Claude sur un duel Agentique ne voyait que les
// actions du DERNIER message, sans leurs résultats, avec « aucun outil » dans sa notice et un PC présenté comme réel.
test('étape 531 : avis de Claude en Agentique — tous les outils de chaque message avec leurs résultats, PC simulé dit', async () => {
  globalThis.__duelAgentRun = async (task, model, _think, _signal, onStep) => {
    onStep({ kind: 'tool', turn: 0, name: 'search_mail', args: { from: 'Julie' }, result: 'Mail de Julie : « On dîne samedi ? »' })
    onStep({ kind: 'tool', turn: 1, name: 'send_mail', args: { to: 'Julie', text: 'Oui' }, result: 'Mail envoyé à Julie.' })
    return { replies: ['Trouvé.', `Répondu (${model}).`], ok: true }
  }
  try {
    const env = setup({ installed: MODELS, judge: { key: 'sk-ant-cle' } })
    await env.session.startDuel('agent', 4)
    await waitFor(() => env.session.getDuelView()?.phase === 'ready', 'prête')
    env.session.askDuel('chercher-mail')
    await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B')
    await env.session.adviseDuel('claude-sonnet-5-5', 'medium')
    const verdict = env.calls.judge.verdicts.at(-1)
    assert.equal(verdict.simulated, true, 'Claude sait que le PC est simulé')
    assert.deepEqual(verdict.tools, ['open_app', 'type_text'], 'les outils du PC simulé, plus « aucun outil »')
    assert.deepEqual(verdict.a.toolLog, [
      '[message 1] Outil appelé : search_mail({"from":"Julie"})',
      '[message 1] Résultat de l\'outil : Mail de Julie : « On dîne samedi ? »',
      '[message 2] Outil appelé : send_mail({"to":"Julie","text":"Oui"})',
      '[message 2] Résultat de l\'outil : Mail envoyé à Julie.'
    ])
  } finally {
    delete globalThis.__duelAgentRun
  }
})

test('étape 535 : une session ordinaire compte les duels déjà votés — la paire jamais jouée passe en premier', async () => {
  const vote = (a, b) => ({ id: `v-${a}-${b}-${Math.random()}`, category: 'conversation', at: 0, sessionId: 'ancienne', modelA: a, modelB: b, outcome: 'a' })
  const [alpha, bravo, charlie, delta] = MODELS
  const pairs = [[alpha, bravo], [alpha, charlie], [alpha, delta], [bravo, charlie], [bravo, delta]]
  // 10 duels déjà faits pour chaque paire, sauf charlie/delta (jamais) ; des votes Code ne comptent pas.
  const priorVotes = pairs.flatMap(([a, b]) => Array.from({ length: 10 }, () => vote(a, b)))
  priorVotes.push(...Array.from({ length: 30 }, () => ({ ...vote(charlie, delta), category: 'code' })))
  for (let attempt = 0; attempt < 4; attempt++) {
    const env = setup({ installed: MODELS, priorVotes })
    await readySession(env, 4)
    env.session.askDuel('Ouvre le Bloc-notes')
    await waitFor(() => env.session.getDuelView().round.a.status === 'done', 'A a fini')
    env.session.runDuelB()
    await waitFor(() => env.session.getDuelView().round.b.status === 'done', 'B a fini')
    const { revealed } = (await env.session.voteDuel('a')).round
    assert.deepEqual([revealed.a, revealed.b].sort(), [charlie, delta].sort(), 'la paire jamais jouée passe d’abord')
    await env.session.endDuel(true)
  }
})

// Étape 549 (Léo, série de duels Code : « pourquoi ça part dans d'autres duels, pourquoi il fait pas duel par duel ? Là
// je veux arrêter mais je dois attendre la fin, sinon ce serait gâché ») : le modèle B du duel n°1 attendait son
// téléchargement, et le duel n°2 démarrait à sa place — puis B attendait la fin du duel n°2 (une heure). Un duel commencé
// finit avant qu'un nouveau commence : à tout moment, arrêter ne perd qu'un duel en cours.
test('étape 549 : série sur une petite carte — duel par duel, jamais un nouveau duel tant qu’un commencé n’a pas ses deux côtés', async () => {
  const env = setup({ category: 'code', vramGb: 8, profile: { name: 'Léo' } })
  env.session.setDuelSeriesDelays({ idleCheckMs: 20 })
  // Les téléchargements arrivent en retard et dans le désordre : le cas où un côté attend son modèle.
  const releases = new Map(MODELS.map((model) => [model, env.gatePull(model)]))
  const order = []
  const gen = env.calls.generate
  const pushGen = gen.push.bind(gen)
  gen.push = (entry) => {
    order.push(entry.prompt)
    return pushGen(entry)
  }
  await env.session.startDuel('code', 4, 3)
  for (const model of [...MODELS].reverse()) {
    await new Promise((resolve) => setTimeout(resolve, 60))
    releases.get(model)()
  }
  await waitFor(() => seriesDone(env), 'la série a fini de tourner')
  // Chaque nouvelle demande ne commence qu'une fois les deux côtés de toutes les demandes d'avant lancés.
  const seen = new Map()
  for (const prompt of order) {
    if (!seen.has(prompt)) {
      for (const [earlier, count] of seen) assert.equal(count, 2, `« ${prompt} » a commencé avant la fin de « ${earlier} » (ordre : ${order.join(' → ')})`)
    }
    seen.set(prompt, (seen.get(prompt) ?? 0) + 1)
  }
  assert.equal(env.session.getDuelView().batch.filter((r) => r.a === 'error' || r.b === 'error').length, 0)
})

// Étape 549 : un côté de la file qui attend dit pourquoi (la mémoire est prise par un autre duel).
test('étape 549 : dans une file, le côté qui attend la mémoire dit quel duel il attend', async () => {
  let release
  const gate = { promise: new Promise((resolve) => (release = resolve)) }
  const env = setup({ installed: MODELS, vramGb: 8, generateGate: gate })
  await readyCode(env)
  env.session.startDuelBatch(['Un compteur', 'Une horloge'])
  const [first, second] = env.session.getDuelView().batch
  const one = env.session.openBatchRound(first.number)
  assert.equal(one.round.a.status, 'running')
  assert.equal(one.round.b.waitingFor, undefined, 'B attend son propre A : rien d’autre à dire')
  env.session.closeBatchRound()
  const two = env.session.openBatchRound(second.number)
  assert.deepEqual(two.round.a.waitingFor, { kind: 'memory', rounds: [first.number] }, 'le duel suivant attend que le premier libère la mémoire')
  release()
  await waitFor(() => env.session.getDuelView().batch.every((r) => r.a === 'done' && r.b === 'done'), 'tout fini')
})
