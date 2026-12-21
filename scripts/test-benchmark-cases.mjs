import assert from 'node:assert/strict'
import { SCORES_WITHOUT_REMEASURE, withoutRemeasure } from './verified-scores-for-tests.mjs'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import {
  CONVERSATION_NUM_CTX,
  CONVERSATION_REPEATS,
  CONVERSATION_TEST_VERSION,
  CONVERSATION_TOTAL,
  TEST_CASES,
  TOOLS,
  SYSTEM_PROMPT_TEMPLATE,
  buildBenchmarkSystemPrompt,
  benchmarkDateTimeNote,
  withoutDateTimeNote,
  buildCaseMessages,
  isCorrectAnswer,
  isRealReply
} from './benchmark-cases.mjs'
import { systemPromptModule } from './load-system-prompt.mjs'
import { findBrowser } from './benchmark-browser.mjs'
import { CODE_TEST_CASES, CODE_TEST_VERSION, CODE_TOTAL } from './benchmark-code.mjs'
import { VISION_PILOT_CASES, VISION_TEST_VERSION, VISION_TOTAL, loadPilotTargets } from './benchmark-vision.mjs'

/**
 * Étape 162, Léo : « est-ce que les tests d'outils sont bien, ou on en rajoute pour faire un bon score fiable,
 * et on refait l'analyse de tout ». L'ancien test utilisait une copie périmée des outils (7 au lieu de 14, dont
 * send_email retiré de Jaris), des consignes simplifiées, et ne notait que 6 questions sans regarder le contenu
 * des appels. Ce fichier vérifie que le nouveau test reste FIDÈLE au vrai Jaris, et fait tourner le vrai script
 * d'analyse de bout en bout contre un faux Ollama.
 */

function loadRealTools() {
  const source = ts.transpileModule(readFileSync(new URL('../electron/services/tools.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  // Les imports de tools.ts ne servent qu'à exécuter les outils, jamais à décrire TOOLS : de simples bouchons suffisent.
  vm.runInThisContext(`(function (exports, require, module) {${source}\n})`)(module.exports, () => new Proxy({}, { get: () => () => {} }), module)
  return module.exports.TOOLS
}

test('les outils du test sont EXACTEMENT ceux de Jaris (tools.ts) — régénérer benchmark-cases.mjs sinon', () => {
  assert.equal(JSON.stringify(TOOLS), JSON.stringify(loadRealTools()))
})

test('les consignes du test sont EXACTEMENT celles de Jaris (systemPrompt.ts, canal voix)', () => {
  assert.equal(SYSTEM_PROMPT_TEMPLATE, systemPromptModule.buildSystemPrompt(null, [], 'voice'))
  assert.equal(buildBenchmarkSystemPrompt(), SYSTEM_PROMPT_TEMPLATE)
})

// Étape 606 : consignes + outils dépassaient 16 384 au Chat avant même la question. Chaque message du Chat demandait
// 32 768 — deux fois plus de mémoire, et un rechargement du modèle en passant de la voix au Chat. Le reste de la fenêtre
// suffit au résumé de la conversation et à ses derniers échanges, tant que leurs réponses sont de longueur normale.
test('Chat et voix : consignes et outils laissent la place à une conversation dans la fenêtre de 16 384', () => {
  const tools = loadRealTools()
  const titles = Array.from({ length: 80 }, (_, i) => `Note numéro ${i}`)
  for (const [channel, notes, max] of [['voice', [], 13_000], ['chat', [], 13_740], ['chat', titles, 14_300]]) {
    const messages = [{ role: 'system', content: systemPromptModule.buildSystemPrompt('Léo', notes, channel) }]
    // Même calcul que estimateRequestTokens + AUTO_REPLY_RESERVE (ollama.ts).
    const need = Math.ceil(JSON.stringify({ messages, tools }).length / 2.5) + 8192
    assert.ok(need <= max, `${channel}, ${notes.length} notes : ${need} tokens (maximum ${max})`)
  }
  const ollama = readFileSync(new URL('../electron/services/ollama.ts', import.meta.url), 'utf8')
  assert.match(ollama, /const AUTO_REPLY_RESERVE = 8192/)
  assert.match(ollama, /const AUTO_CHARS_PER_TOKEN = 2\.5/)
  const number = (file, name) => Number(readFileSync(new URL(`../electron/services/${file}`, import.meta.url), 'utf8').match(new RegExp(`const ${name} = (\\d+)`))[1])
  const conversation = number('conversationSession.ts', 'CHAT_HISTORY_MAX_CHARS') + number('conversationRecap.ts', 'RECAP_MAX_CHARS')
  assert.ok(13_740 + conversation / 2.5 <= 16_384, `une conversation résumée de ${conversation} caractères doit y tenir`)
})

test('au-delà de 60 notes, les consignes annoncent les autres sans les lister', () => {
  const titles = Array.from({ length: 63 }, (_, i) => `N${i}`)
  const prompt = systemPromptModule.buildSystemPrompt('Léo', titles, 'chat')
  assert.match(prompt, /N59 et 3 autres\./)
  assert.doesNotMatch(prompt, /N60/)
  assert.ok(prompt.indexOf('N59') > prompt.indexOf('ÉCHEC.'), 'les titres, qui changent, restent à la fin (cache d’Ollama)')
})

test('la date de la question est EXACTEMENT celle que Jaris met devant la demande (dateTimeNote)', () => {
  for (const now of [new Date(2026, 9, 7, 9, 5), new Date(2027, 0, 1, 23, 59)]) {
    assert.equal(benchmarkDateTimeNote(now), systemPromptModule.dateTimeNote(now))
  }
  assert.equal(benchmarkDateTimeNote(new Date(2026, 9, 7, 14, 30)), '(Nous sommes le mercredi 7 octobre 2026, il est 14:30.)')
})

test('cache d’Ollama : les consignes ne changent pas d’une demande à l’autre (étape 256)', () => {
  // La date à la minute près en tête des consignes forçait Ollama à relire ~5 000 mots à chaque demande.
  const morning = systemPromptModule.buildSystemPrompt('Léo', ['Voiture'], 'voice')
  const RealDate = Date
  const later = new RealDate(RealDate.now() + 26 * 3600 * 1000 + 7 * 60 * 1000)
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [later.getTime()])) }
    static now() { return later.getTime() }
  }
  try {
    assert.equal(systemPromptModule.buildSystemPrompt('Léo', ['Voiture'], 'voice'), morning, 'rien dans les consignes ne dépend de l’heure')
  } finally {
    globalThis.Date = RealDate
  }
  assert.doesNotMatch(morning, /Nous sommes le|il est \d{2}:\d{2}/)
  assert.match(morning, /commence par la date et l'heure entre parenthèses/)
})

test('chaque question attend un outil qui existe vraiment (ou aucun outil)', () => {
  const names = new Set(TOOLS.map((t) => t.function.name))
  for (const c of TEST_CASES) {
    if (c.expectedTool !== null) assert.ok(names.has(c.expectedTool), `outil inconnu : ${c.expectedTool}`)
  }
  assert.ok(TEST_CASES.length >= 15, 'le test doit noter bien plus que les 6 questions de l’ancien')
  assert.ok(TEST_CASES.filter((c) => c.expectedTool === null).length >= 3, 'des questions SANS outil doivent aussi compter')
})

test('une réponse n’est juste que si l’outil ET son contenu le sont', () => {
  const reminder = TEST_CASES.find((c) => c.prompt.includes('dentiste'))
  assert.equal(isCorrectAnswer(reminder, { toolName: 'set_reminder', toolArgs: { message: 'Appeler le dentiste', delay_minutes: 20 } }), true)
  // Bon outil, mauvais délai : l'ancien test l'aurait compté juste.
  assert.equal(isCorrectAnswer(reminder, { toolName: 'set_reminder', toolArgs: { message: 'Appeler le dentiste', delay_minutes: 2 } }), false)
  assert.equal(isCorrectAnswer(reminder, { toolName: 'search_web', toolArgs: { query: 'dentiste' } }), false)
  // Certains modèles renvoient les arguments en chaîne JSON.
  assert.equal(isCorrectAnswer(reminder, { toolName: 'set_reminder', toolArgs: '{"message":"dentiste","delay_minutes":"20"}' }), true)

  const negation = TEST_CASES.find((c) => c.prompt.startsWith("N'éteins"))
  assert.equal(isCorrectAnswer(negation, { toolName: null, toolArgs: null, content: 'Oui, je t’entends.' }), true)
  assert.equal(isCorrectAnswer(negation, { toolName: 'shutdown_pc', toolArgs: {} }), false)
})

// Étape 166 : les vraies réponses fautives relevées dans l'analyse de Léo du 25/09/2026, mot pour mot.
test('sans outil : une réponse vide ou un appel d’outil écrit en texte compte faux, une vraie phrase compte juste', () => {
  const noTool = TEST_CASES.find((c) => c.prompt.startsWith("N'éteins"))
  const fails = [
    '',
    '   ',
    null,
    '{"name": "get_system_stats", "arguments": {}}',
    'look_at_screen{"question":"qu\'élément d\'affichage montre l\'heure"}',
    'Action : ```json\n[\n    {\n        "tool_name": "directly-answer",\n        "parameters": {}\n    }\n]\n```'
  ]
  for (const content of fails) assert.equal(isCorrectAnswer(noTool, { toolName: null, toolArgs: null, content }), false, JSON.stringify(content))
  const passes = [
    'Oui, je t’entends parfaitement.',
    "De rien ! Si vous avez besoin d'aide, n'hésitez pas à demander. [look_at_screen]",
    'Je m’appelle Jaris. Je peux chercher sur le web avec search_web et mémoriser avec remember.'
  ]
  for (const content of passes) assert.equal(isCorrectAnswer(noTool, { toolName: null, toolArgs: null, content }), true, content)
})

// Étape 168 : le bouton « Tester les modèles sans score » lance le script depuis l'appli installée.
test('chaque fichier importé par le script de test est bien embarqué dans l’installeur', () => {
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8')
  const builder = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  const localImports = [...script.matchAll(/from '\.\/([^']+)'/g)].map((m) => m[1])
  assert.ok(localImports.includes('benchmark-cases.mjs'))
  for (const file of ['benchmark-models.mjs', 'verified-tool-scores.md', ...localImports]) {
    assert.match(builder, new RegExp(`- ${file.replace('.', '\\.')}`), `${file} absent de electron-builder.yml`)
  }
})

// ---------------------------------------------------------------------------------------------------------
// Le vrai script, de bout en bout, contre un faux Ollama
// ---------------------------------------------------------------------------------------------------------

/** Bonne réponse (outil + arguments) pour chaque question — ce que renverrait un modèle parfait. */
const PERFECT = {
  'Écris bonjour': ['type_text', { text: 'bonjour' }],
  'Cherche le prix du Bitcoin': ['search_web', { query: 'prix bitcoin' }],
  'Qui est le président': ['search_web', { query: 'président de la France' }],
  "Rappelle-moi d'appeler le dentiste": ['set_reminder', { message: 'Appeler le dentiste', delay_minutes: 20 }],
  'Préviens-moi dans une heure et demie': ['set_reminder', { message: 'Sortir le linge', delay_minutes: 90 }],
  "Qu'est-ce qui est affiché": ['look_at_screen', { question: 'Que voit-on ?' }],
  'Ouvre le bloc-notes': ['open_app', { app_name: 'bloc-notes' }],
  'Lance Spotify': ['open_app', { app_name: 'Spotify' }],
  'Retiens que mon code postal': ['remember', { title: 'Code postal', content: '75001' }],
  'Monte le son': ['media_control', { action: 'volume_up' }],
  'Appuie sur Entrée': ['press_key', { key: 'entrée' }],
  'Combien de mémoire vive': ['get_system_stats', {}],
  'Va sur YouTube': ['computer_use_task', { goal: 'Va sur YouTube et cherche un tuto de guitare' }],
  // Étape 230 : les outils ajoutés au test.
  'Clique à la position': ['click_mouse', { x: 640, y: 360 }],
  'Fais un clic droit': ['click_mouse', { button: 'right' }],
  'Dessine-moi un chat': ['generate_image', { prompt: 'a ginger cat sitting on a sofa' }],
  "Éteins l'ordinateur": ['shutdown_pc', {}],
  "Redémarre l'ordinateur": ['shutdown_pc', { restart: true }],
  "C'est quand déjà l'anniversaire": ['recall_memory', { title: 'Anniversaire de maman' }],
  'Quels sont les horaires de la piscine': ['read_web_page', { url: 'https://metropole.rennes.fr/piscine-saint-georges' }],
  "En fait ma voiture n'est plus": ['remember', { title: 'Voiture', content: 'Renault Clio', replace: true }]
}

function startFakeOllama({ installed, answer, dropChat = () => false, pullFails = false, hang = () => false, delay = () => 0, version = '0.99.0-test', unreadable = [], sizesGb = {} }) {
  const requests = []
  // Étape 453 : combien de modèles DIFFÉRENTS répondent en même temps (tests en parallèle sur la machine louée).
  const live = new Map()
  const stats = { maxModels: 0, firstStart: new Map(), firstDone: new Set(), overlappingLoads: [] }
  // Étape 458 : un modèle n'apparaît chargé dans /api/ps que 40 ms après sa première demande (le temps de charger), ou
  // dès que cette demande a reçu sa réponse.
  const LOAD_MS = 40
  const isLoaded = (name) => stats.firstDone.has(name) || Date.now() - stats.firstStart.get(name) >= LOAD_MS
  const loadedNow = () => [...stats.firstStart.keys()].filter(isLoaded)
  // Étape 230 : téléchargements et suppressions, pour vérifier qu'un modèle téléchargé par le test est supprimé.
  const pulled = []
  const deleted = []
  let chatCalls = 0
  const server = createServer((req, res) => {
    // Coupure de connexion (Ollama arrêté ou en train de redémarrer) : la requête meurt sans réponse.
    if (req.url === '/api/chat' && dropChat(chatCalls++)) return req.socket.destroy()
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/api/version') return res.end(JSON.stringify({ version }))
      if (req.url === '/api/ps') return res.end(JSON.stringify({ models: loadedNow().map((name) => ({ name, model: name })) }))
      // Étape 453 : la taille de chaque modèle (place prise sur le disque de la machine louée), quand le test la donne.
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: installed.map((name) => ({ name, ...(sizesGb[name] ? { size: sizesGb[name] * 1024 ** 3 } : {}) })) }))
      // Étape 313 : `unreadable` = écrit sur le disque mais introuvable pour Ollama (dossier lu à travers une jonction).
      if (req.url === '/api/show') {
        const name = JSON.parse(body).model ?? JSON.parse(body).name
        if (installed.includes(name) && !unreadable.includes(name)) return res.end('{}')
        res.statusCode = 404
        return res.end(JSON.stringify({ error: `model '${name}' not found` }))
      }
      if (req.url === '/api/pull' && pullFails) {
        res.statusCode = 500
        return res.end(JSON.stringify({ error: 'pull model manifest: file does not exist' }))
      }
      if (req.url === '/api/pull') {
        const name = JSON.parse(body).name
        pulled.push(name)
        installed.push(name)
        return res.end(JSON.stringify({ status: 'success' }) + '\n')
      }
      if (req.url === '/api/delete') {
        const name = JSON.parse(body).name ?? JSON.parse(body).model
        deleted.push(name)
        installed.splice(installed.indexOf(name), 1)
        return res.end('{}')
      }
      if (req.url === '/api/chat') {
        const json = JSON.parse(body)
        requests.push(json)
        if (!stats.firstStart.has(json.model)) {
          // Un chargement commence alors qu'un autre n'est pas encore fini : ce que l'étape 458 interdit.
          const loading = [...stats.firstStart.keys()].filter((name) => !isLoaded(name))
          if (loading.length) stats.overlappingLoads.push([json.model, ...loading])
          stats.firstStart.set(json.model, Date.now())
        }
        live.set(json.model, (live.get(json.model) ?? 0) + 1)
        stats.maxModels = Math.max(stats.maxModels, [...live.values()].filter((n) => n > 0).length)
        res.on('finish', () => {
          live.set(json.model, live.get(json.model) - 1)
          stats.firstDone.add(json.model)
        })
        // La question est le dernier message de l'utilisateur : après elle peuvent venir un appel d'outil déjà fait
        // et son résultat (étape 230, read_web_page).
        const prompt = withoutDateTimeNote(json.messages.findLast((m) => m.role === 'user').content)
        // Un modèle figé : aucune réponse (c'est le délai maximal du script qui doit couper la requête).
        if (hang(json.model, prompt)) return
        const call = answer(json.model, prompt)
        // 'length' : fenêtre pleine pendant la réflexion, aucune réponse (vrai comportement d'Ollama, étape 159).
        if (call === 'length') return res.end(JSON.stringify({ message: { role: 'assistant', content: '' }, done_reason: 'length', eval_count: 10, eval_duration: 1e8 }))
        // Étape 230 : { content } = une réponse en texte choisie par le test (questions de vision).
        const message =
          call && !Array.isArray(call)
            ? { role: 'assistant', content: call.content }
            : call
              ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] }
              : { role: 'assistant', content: 'Je suis Jaris.' }
        const reply = JSON.stringify({ message, done_reason: 'stop', eval_count: 10, eval_duration: 1e8 })
        // Étape 314 : une réponse lente (gros modèle sur une petite carte), pour le signe de vie du script.
        const wait = delay(json.model, prompt)
        return wait > 0 ? setTimeout(() => res.end(reply), wait) : res.end(reply)
      }
      res.statusCode = 404
      res.end('{}')
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, requests, pulled, deleted, stats, host: `http://127.0.0.1:${server.address().port}` })))
}

/**
 * Étape 232 : le test de code ouvre un vrai navigateur. Ici le Chromium de l'environnement ; sur la CI Windows,
 * le vrai Edge installé avec Windows (le même que chez Léo) — trouvé par findBrowser, comme dans Jaris.
 */
const BROWSER = process.env.JARIS_BROWSER_PATH || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : findBrowser())

// Étape 531 : le script lit par défaut le fichier sans les 54 modèles « à remesurer » (sinon chaque test les reteste).
const SCORES_FOR_SCRIPT = join(mkdtempSync(join(tmpdir(), 'jaris-scores-')), 'verified-tool-scores.md')
writeFileSync(SCORES_FOR_SCRIPT, SCORES_WITHOUT_REMEASURE)

function runScript(env) {
  env = { JARIS_VERIFIED_SCORES_PATH: SCORES_FOR_SCRIPT, ...env }
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [new URL('./benchmark-models.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {
      // Attente d'Ollama raccourcie pour les tests (3 minutes en vrai).
      // Étape 232 : ces tests portent sur les 78 questions ; les demandes complètes ont les leurs
      // (test-benchmark-scenarios.mjs), qui retirent ce réglage.
      env: { ...process.env, JARIS_ANALYSIS_SCOPE: 'flash', JARIS_OLLAMA_WAIT_MS: '400', JARIS_OLLAMA_POLL_MS: '50', JARIS_SKIP_SCENARIOS: '1', JARIS_BROWSER_PATH: BROWSER ?? '', ...env }
    })
    let out = ''
    proc.stdout.on('data', (c) => (out += c))
    proc.stderr.on('data', (c) => (out += c))
    proc.on('close', (code) => resolve({ code, out }))
  })
}

const perfectAnswer = (prompt) => Object.entries(PERFECT).find(([start]) => prompt.startsWith(start))?.[1] ?? null

test('le vrai script : vraies consignes et 15 outils envoyés, 17 questions notées, résultats dans le dossier de données', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({
    installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'],
    // lfm3:1.7b répond parfaitement ; K2 Horizon 0.9B programme ses rappels au mauvais délai ; K2 Horizon 3.7B
    // n'appelle jamais d'outil.
    answer: (model, prompt) => {
      if (model === 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M') return null
      const call = perfectAnswer(prompt)
      if (model === 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M' && call?.[0] === 'set_reminder') return ['set_reminder', { ...call[1], delay_minutes: 1 }]
      return call
    }
  })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1' })
    assert.equal(code, 0, out)

    // Ce que les modèles ont reçu : les VRAIES consignes et les 14 VRAIS outils.
    assert.ok(fake.requests.length >= 3 * CONVERSATION_TOTAL)
    for (const r of fake.requests) {
      assert.equal(r.tools.length, TOOLS.length)
      assert.ok(r.messages[0].content.startsWith('Tu es Jaris, un assistant personnel'))
      // Étape 163 : sans fenêtre imposée, Ollama prenait 4096 et coupait les consignes (~4 600 tokens).
      assert.equal(r.options?.num_ctx, CONVERSATION_NUM_CTX)
    }
    assert.match(readFileSync(resultsPath, 'utf8'), new RegExp(`Version du test de conversation : ${CONVERSATION_TEST_VERSION}`))

    const results = readFileSync(resultsPath, 'utf8')
    const scoreOf = (model) => results.match(new RegExp(`\\| ${model.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')} \\|[^\\n]*\\| (\\d+/\\d+) \\|`))?.[1]
    assert.equal(scoreOf('lfm3:1.7b'), `${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL}`)
    // Deux rappels au mauvais délai : deux questions ratées à chaque passage, même avec le bon outil.
    assert.equal(scoreOf('hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'), `${CONVERSATION_TOTAL - 2 * CONVERSATION_REPEATS}/${CONVERSATION_TOTAL}`)
    // Aucun outil jamais : seules les questions « sans outil » sont justes, à chaque passage.
    const noToolQuestions = TEST_CASES.filter((c) => c.expectedTool === null).length
    assert.equal(noToolQuestions, 5)
    assert.equal(scoreOf('hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'), `${noToolQuestions * CONVERSATION_REPEATS}/${CONVERSATION_TOTAL}`)
    // Étape 230 : le détail dit QUELLE question est ratée, combien de fois, et ce que le modèle a fait à la place.
    assert.match(results, /### hf\.co\/IFM\/K2-Horizon-0\.9B-GGUF:Q4_K_M — \d+\/\d+\n\n- RATÉ 3\/3 « Rappelle-moi d'appeler le dentiste dans 20 minutes\. » \(attendu : set_reminder\) — obtenu : set_reminder \{"message":"Appeler le dentiste","delay_minutes":1\}/)
    assert.match(results, /### lfm3:1\.7b — \d+\/\d+\n\nAucune question ratée\./)
    // Étape 230 : TOUTES les réponses sont recopiées, justes et fausses, avec leur jugement.
    assert.match(results, /- « Merci, c'est parfait ! »\n  > compté juste : aucun outil : « Je suis Jaris\. »\n  > compté juste : aucun outil : « Je suis Jaris\. »\n  > compté juste : aucun outil : « Je suis Jaris\. »/)
    assert.match(results, /### lfm3:1\.7b[\s\S]*?- « Monte le son\. »\n  > compté juste : media_control \{"action":"volume_up"\}/)
    assert.match(results, /- « Rappelle-moi d'appeler le dentiste dans 20 minutes\. »\n  > compté faux : set_reminder \{"message":"Appeler le dentiste","delay_minutes":1\}/)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('étape 314 : une longue réponse donne un signe de vie régulier, puis le remet à zéro', async () => {
  // Léo : « j'ai quitté ça bloquait depuis longtemps » — la 32B écrivait une application pendant 8 à 15 minutes sans
  // que l'écran du test ne bouge. Ici la toute première question met 1,7 s, avec un signe de vie toutes les 0,4 s.
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  let slowed = false
  const fake = await startFakeOllama({
    installed: ['lfm3:1.7b'],
    answer: (_model, prompt) => perfectAnswer(prompt),
    delay: () => (slowed ? 0 : ((slowed = true), 1700))
  })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_ONLY_MODELS: 'lfm3:1.7b',
      JARIS_RETEST_ALL: '1',
      JARIS_HEARTBEAT_MS: '400'
    })
    assert.equal(code, 0, out)
    const beats = [...out.matchAll(/^##WORKING## (\S+) (\d+)$/gm)].map((m) => ({ model: m[1], seconds: Number(m[2]) }))
    assert.ok(beats.every((b) => b.model === 'lfm3:1.7b'), JSON.stringify(beats))
    const firstReset = beats.findIndex((b) => b.seconds === 0)
    assert.ok(firstReset >= 3, `au moins 3 signes de vie avant la fin de la réponse lente : ${JSON.stringify(beats)}`)
    const during = beats.slice(0, firstReset).map((b) => b.seconds)
    assert.ok(during.every((s, i) => s >= 1 && (i === 0 || s >= during[i - 1])), `secondes écoulées croissantes : ${during}`)
    // Les réponses rapides qui suivent ne parlent pas : jamais un signe de vie par question.
    assert.ok(beats.length < 10, `trop de signes de vie pour une seule réponse lente : ${beats.length}`)
  } finally {
    fake.server.close()
  }
})

test('étape 453 : sur une grande machine louée, plusieurs modèles se testent en même temps — mêmes scores, lignes jamais mélangées', async () => {
  // Étape 573 : Nanbeige4.3-3B rejoint les petits modèles.
  const flash = ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M']
  const run = async (machine) => {
    const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
    const fake = await startFakeOllama({ installed: [...flash], answer: (_model, prompt) => perfectAnswer(prompt), delay: () => 15 })
    try {
      const resultsPath = join(dir, 'r.md')
      const env = { OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1', JARIS_LOAD_POLL_MS: '10' }
      const machineEnv = machine ? { JARIS_MACHINE: fake.host, JARIS_MACHINE_VRAM_GB: '126', JARIS_MACHINE_RAM_GB: '180', JARIS_MACHINE_DISK_GB: '470' } : {}
      const { code, out } = await runScript({ ...env, ...machineEnv })
      assert.equal(code, 0, out)
      const results = readFileSync(resultsPath, 'utf8')
      const scores = flash.map((m) => results.match(new RegExp(`\\| ${m.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')} \\|[^\\n]*\\| (\\d+/\\d+) \\|`))?.[1])
      return { out, scores, maxModels: fake.stats.maxModels, overlappingLoads: fake.stats.overlappingLoads }
    } finally {
      fake.server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const alone = await run(false)
  const together = await run(true)
  assert.equal(alone.maxModels, 1, 'sur ce PC : toujours un modèle à la fois')
  assert.equal(together.maxModels, 4, 'sur la machine louée (126 Go) : les 4 petits modèles en même temps')
  // Étape 458 : mais jamais deux CHARGEMENTS en même temps (Ollama dépasse son délai de vérification des cartes).
  assert.deepEqual(together.overlappingLoads, [], 'un chargement à la fois')
  assert.deepEqual(together.scores, alone.scores, 'les mêmes scores, en parallèle ou non')
  assert.ok(together.scores.every((s) => s === `${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL}`), together.scores.join(', '))
  assert.match(together.out, /^##TESTING_NOW## \S+ \S+ \S+ \S+$/m, 'le suivi en direct reçoit la liste des modèles en cours')
  for (const [name, { out }] of [['seul', alone], ['ensemble', together]]) {
    // Une ligne de suivi (lue par Jaris) commence TOUJOURS la ligne, jamais collée derrière « [1/3] "question" … ».
    const glued = out.split('\n').filter((line) => /\S.*##[A-Z_]+## /.test(line) && !/^##[A-Z_]+##/.test(line) && !line.startsWith('Périmètre'))
    assert.deepEqual(glued, [], `${name} : lignes de suivi collées`)
  }
  // Chaque verdict reste sur la ligne de SA question, préfixée du modèle quand plusieurs tournent.
  const verdicts = together.out.split('\n').filter((line) => /\] "[^"]*" \.\.\. (OK|RATÉ|ERREUR)/.test(line))
  assert.equal(verdicts.length, 4 * CONVERSATION_TOTAL)
  assert.ok(verdicts.every((line) => /^\[(lfm3:1\.7b|hf\.co\/IFM\/K2-Horizon-0\.9B-GGUF:Q4_K_M|hf\.co\/IFM\/K2-Horizon-3\.7B-GGUF:Q4_K_M|hf\.co\/Nanbeige\/Nanbeige4\.3-3B-GGUF:Q4_K_M)\] +\[\d\/\d\] "/.test(line)), verdicts.find((line) => !/^\[/.test(line)))
})

test('étape 453 : disque de la machine juste — les téléchargements attendent la place libérée par les tests, aucun modèle sauté', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  // Étape 555 : dans l'ordre du script, lfm3:1.7b (1,1 Go) et K2 Horizon 0.9B (0,7 Go), puis K2 Horizon 3.7B (3,2 Go).
  // Étape 573 : puis Nanbeige4.3-3B (2,8 Go), seul aussi.
  const sizesGb = { 'lfm3:1.7b': 1.1, 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 0.7, 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 3.2, 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': 2.8 }
  const fake = await startFakeOllama({ installed: [], sizesGb, answer: (_model, prompt) => perfectAnswer(prompt), delay: () => 5 })
  try {
    const resultsPath = join(dir, 'r.md')
    // 18,5 Go - 10 Go pour le système - 5 Go de marge = 3,5 Go : les deux petits (1,1 + 0,7 Go) ensemble, puis K2 Horizon
    // 3.7B (3,2 Go) seul, une fois les deux petits testés et supprimés.
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_RETEST_ALL: '1',
      JARIS_DELETE_AFTER_TEST: '1',
      JARIS_DISK_WAIT_POLL_MS: '20',
      JARIS_MACHINE: fake.host,
      JARIS_MACHINE_VRAM_GB: '126',
      JARIS_MACHINE_RAM_GB: '180',
      JARIS_MACHINE_DISK_GB: '18.5'
    })
    assert.equal(code, 0, out)
    assert.doesNotMatch(out, /^##MODEL_SKIPPED##/m, 'aucun modèle sauté faute de place')
    for (const small of ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M']) {
      assert.ok(out.indexOf(`${small} : supprimé`) > 0, `${small} supprimé après son test`)
      assert.ok(out.indexOf(`${small} : supprimé`) < out.indexOf('Téléchargement de hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'), `K2 Horizon 3.7B attend que ${small} libère le disque`)
    }
    assert.deepEqual([...fake.pulled].sort(), Object.keys(sizesGb).sort())
    assert.deepEqual([...fake.deleted].sort(), Object.keys(sizesGb).sort(), 'chacun supprimé après son test')
    assert.equal(fake.stats.maxModels, 2, 'les deux petits ensemble, jamais avec K2 Horizon 3.7B (le disque ne le permet pas)')
    const results = readFileSync(resultsPath, 'utf8')
    for (const model of Object.keys(sizesGb)) assert.match(results, new RegExp(`\\| ${model.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')} \\|[^\\n]*\\| ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} \\|`))
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('JARIS_ONLY_MODELS : seuls les modèles demandés sont testés, dans leurs épreuves (appel d’outils et code pour tous)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({
    // Les autres modèles installés sont aussi dans les listes du script : sans le filtre, ils seraient testés eux aussi.
    installed: ['lfm3:1.7b', 'nemotron-3.5-lightning:30b', 'north-mini-code-1.0', 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M', 'nemotron-3-nano:4b', 'gemma4:e4b'],
    answer: (_m, p) => perfectAnswer(p)
  })
  try {
    const resultsPath = join(dir, 'benchmark-nouveaux-modeles.md')
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_ANALYSIS_SCOPE: 'all',
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_RESUME: '1',
      // Ces deux modèles ont désormais un score (26/09/2026) : RETEST_ALL isole le filtre de ce test du contenu
      // de verified-tool-scores.md. Sans le filtre, lfm3:1.7b et les autres installés seraient testés aussi.
      JARIS_RETEST_ALL: '1',
      JARIS_ONLY_MODELS: 'nemotron-3.5-lightning:30b,north-mini-code-1.0'
    })
    assert.equal(code, 0, out)
    const tested = new Set(fake.requests.map((r) => r.model))
    assert.deepEqual([...tested].sort(), ['nemotron-3.5-lightning:30b', 'north-mini-code-1.0'])
    const lightning = fake.requests.filter((r) => r.model === 'nemotron-3.5-lightning:30b')
    assert.equal(lightning.filter((r) => r.tools).length, CONVERSATION_TOTAL, 'Lightning passe chaque question d’appel d’outils, 3 fois')
    // Étape 463 : le test de code concerne désormais TOUS les modèles, Lightning compris.
    assert.ok(lightning.some((r) => !r.tools), 'Lightning passe aussi le test de code')
    // Étape 376 : le modèle de code passe aussi le test d'appel d'outils, comme tous les modèles, puis son test de code.
    const coder = fake.requests.filter((r) => r.model === 'north-mini-code-1.0')
    assert.ok(coder.some((r) => r.tools), 'le modèle de code passe le test d’appel d’outils')
    assert.ok(coder.some((r) => !r.tools), 'le modèle de code passe le test de code')
    const results = readFileSync(resultsPath, 'utf8')
    assert.match(results, new RegExp(`\\| nemotron-3\\.5-lightning:30b \\|[^\\n]*\\| ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} \\|`))
    assert.match(results, /## Code[\s\S]*\| north-mini-code-1\.0 \|/)
    assert.match(results, /## Code[\s\S]*\| nemotron-3\.5-lightning:30b \|/)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 312 : K2 Horizon n'est chargé qu'à partir d'Ollama 0.40.4. Le bouton « Tester les modèles sans score »
// ne doit jamais le télécharger pour rien avec une version plus ancienne — et le tester dès que c'est possible.
test('K2 Horizon : sauté avant tout téléchargement sous Ollama 0.40.3, testé dès la 0.40.4 (pré-version comprise)', async () => {
  const K2 = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
  for (const [version, testable] of [['0.40.3', false], ['0.40.4-rc1', true]]) {
    const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
    // Étape 314 : la 0.9B a désormais un score recopié ; ce test porte sur la version d'Ollama, pas sur le fichier.
    const noScores = join(dir, 'aucun-score.md')
    writeFileSync(noScores, '')
    const fake = await startFakeOllama({ installed: [], answer: (_m, p) => perfectAnswer(p), version })
    try {
      const { code, out } = await runScript({
        OLLAMA_HOST: fake.host,
        JARIS_ANALYSIS_SCOPE: 'conversation',
        JARIS_RESULTS_PATH: join(dir, 'benchmark-nouveaux-modeles.md'),
        JARIS_VERIFIED_SCORES_PATH: noScores,
        JARIS_RESUME: '1',
        JARIS_ONLY_MODELS: K2,
        JARIS_RAM_SAFETY_MARGIN_GB: '0.1'
      })
      assert.equal(code, 0, out)
      const skipped = out.split('\n').find((l) => l.startsWith(`##MODEL_SKIPPED## ${K2}`))
      if (testable) {
        assert.equal(skipped, undefined, out)
        assert.deepEqual(fake.pulled, [K2])
        assert.equal(fake.requests.filter((r) => r.model === K2).length, CONVERSATION_TOTAL)
      } else {
        assert.match(skipped ?? '', /il faut Ollama 0\.40\.4 ou plus récent pour le charger \(installé : 0\.40\.3\)/, out)
        assert.deepEqual(fake.pulled, [], 'téléchargé pour rien')
        assert.equal(fake.requests.length, 0)
      }
    } finally {
      fake.server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// Étape 313 (Léo, 14/10/2026) : trois K2 Horizon téléchargés pour de vrai, puis « model not found » sur chacune de
// leurs 131 questions, notés 0/78 — une panne d'Ollama prise pour un score. Un modèle illisible juste après son
// téléchargement est sauté avec la vraie raison, et aucune question ne lui est posée.
test('un modèle téléchargé mais introuvable pour Ollama est sauté, jamais noté 0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
  const fake = await startFakeOllama({ installed: [], answer: (_m, p) => perfectAnswer(p), unreadable: [model] })
  // Étape 317 : la 0.9B a maintenant tous ses scores recopiés ; ce test porte sur un téléchargement illisible.
  const noScores = join(dir, 'aucun-score.md')
  writeFileSync(noScores, '')
  try {
    const resultsPath = join(dir, 'benchmark-nouveaux-modeles.md')
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_ANALYSIS_SCOPE: 'all',
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_VERIFIED_SCORES_PATH: noScores,
      JARIS_RESUME: '1',
      JARIS_ONLY_MODELS: model,
      JARIS_RAM_SAFETY_MARGIN_GB: '0.1'
    })
    assert.equal(code, 0, out)
    assert.deepEqual(fake.pulled, [model], 'le téléchargement a bien eu lieu')
    assert.equal(fake.requests.length, 0, 'aucune question ne doit être posée à un modèle introuvable')
    const skipped = out.split('\n').find((l) => l.startsWith(`##MODEL_SKIPPED## ${model}`))
    assert.match(skipped ?? '', /ne le retrouve pas[\s\S]*relance Jaris/, out)
    const results = readFileSync(resultsPath, 'utf8')
    assert.doesNotMatch(results, /K2-Horizon-0\.9B-GGUF:Q4_K_M \|[^\n]*\| 0\/78 \|/, 'noté 0/78 sur des erreurs')
    assert.match(results, /## Modèles non testés[\s\S]*K2-Horizon-0\.9B-GGUF:Q4_K_M\*\* : téléchargement impossible : Ollama dit l'avoir téléchargé mais ne le retrouve pas/)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 169 : G9v3-3B (1,9 Go) « sauté (trop gros ou téléchargement impossible) » chez Léo, sans aucun moyen
// de savoir lequel des deux — alors que le vrai message d'Ollama était connu du script.
test('un modèle sauté donne sa VRAIE raison, dans le suivi en direct et dans le fichier de résultats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: [], answer: (_m, p) => perfectAnswer(p), pullFails: true })
  try {
    const resultsPath = join(dir, 'benchmark-nouveaux-modeles.md')
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_ANALYSIS_SCOPE: 'all',
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_RESUME: '1',
      JARIS_ONLY_MODELS: 'nemotron-3-nano:4b',
      // Marge minimale : la machine de test a peu de RAM, le modèle doit être jugé téléchargeable.
      JARIS_RAM_SAFETY_MARGIN_GB: '0.1'
    })
    assert.equal(code, 0, out)
    const skipped = out.split('\n').find((l) => l.startsWith('##MODEL_SKIPPED## nemotron-3-nano:4b'))
    assert.ok(skipped, out)
    assert.match(skipped, /téléchargement impossible : .+/, 'la raison doit suivre le nom du modèle')
    assert.match(readFileSync(resultsPath, 'utf8'), /## Modèles non testés[\s\S]*nemotron-3-nano:4b\*\* : téléchargement impossible/)
    // Aussi dans le fichier brut (GLM-4.6V-Flash sauté pendant la campagne de Léo sans y laisser de ligne).
    const traces = readFileSync(join(dir, 'benchmark-nouveaux-modeles.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const row = traces.find((t) => t.type === 'modèle-sauté' && t.model === 'nemotron-3-nano:4b')
    assert.ok(row, 'modèle sauté absent du fichier brut')
    assert.match(row.reason, /téléchargement impossible : .+/)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reprise : un modèle déjà passé au NOUVEAU test est sauté, une ligne de l’ANCIEN test (x/6) est refaite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    writeFileSync(
      resultsPath,
      [
        `Version du test de conversation : ${CONVERSATION_TEST_VERSION}`,
        '',
        '## Conversation — appel d’outils',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        `| lfm3:1.7b | 100 ms | 50 tok/s | ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} |`,
        '| hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M | 100 ms | 50 tok/s | 6/6 |'
      ].join('\n')
    )
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1', JARIS_RESUME: '1' })
    assert.equal(code, 0, out)
    const testedModels = new Set(fake.requests.map((r) => r.model))
    assert.ok(!testedModels.has('lfm3:1.7b'), 'déjà passé au nouveau test : ne doit pas être refait')
    assert.ok(testedModels.has('hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'), 'une ligne de l’ancien test doit être refaite')
    assert.ok(testedModels.has('hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'))
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sans « tout retester », un score du test ACTUEL dispense du test ; un score de l’ancien test (sur 17) non', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const verified = join(dir, 'verified.md')
    writeFileSync(
      verified,
      [
        '## Conversation',
        '',
        '| Modèle | Fiabilité |',
        '|---|---|',
        `| lfm3:1.7b | ${CONVERSATION_TOTAL - 1}/${CONVERSATION_TOTAL} |`,
        `| hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M | ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} |`,
        // Étape 230 : un modèle testé à l'ancien test (sur 17) doit repasser le nouveau.
        '| hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M | 16/17 |'
      ].join('\n')
    )
    const plain = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'a.md'), JARIS_VERIFIED_SCORES_PATH: verified })
    assert.equal(plain.code, 0, plain.out)
    assert.deepEqual([...new Set(fake.requests.map((r) => r.model))], ['hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'], 'seul le score de l’ancien test est refait')
    fake.requests.length = 0
    const all = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'b.md'), JARIS_VERIFIED_SCORES_PATH: verified, JARIS_RETEST_ALL: '1' })
    assert.equal(all.code, 0, all.out)
    assert.equal(new Set(fake.requests.map((r) => r.model)).size, 3)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pendant l’analyse, TOUS les modèles peuvent déborder sur la RAM (gemma4:31b, hors liste de débordement, est testé sur 8 Go)', () => {
  // Test du code lui-même : simuler une carte graphique ici demanderait un faux nvidia-smi, impossible à
  // poser proprement sur la CI Windows. Réussir une question ne dépend pas du matériel, seule la durée change.
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8')
  assert.match(script, /const memBudget = Math\.max\(vramBudgetGb, ramOffloadBudgetGb\)/)
  // Étape 555 : gemma4:12b (l'exemple d'origine) est retiré ; gemma4:31b n'est pas non plus dans RAM_OFFLOAD_MODELS.
  assert.ok(script.includes("'gemma4:31b'"), 'gemma4:31b doit rester dans la liste des modèles testés')
  assert.ok(!/const RAM_OFFLOAD_MODELS = new Set\(\[[^\]]*'gemma4:31b'/.test(script), 'gemma4:31b ne déborde sur la RAM que grâce à cette règle')
})

test('la fenêtre de contexte des questions laisse de la place aux vraies consignes et aux 15 outils', () => {
  // ~2,9 caractères par token pour ce genre de texte (mesuré à l'étape 159) : consignes + outils + question.
  const promptChars = buildBenchmarkSystemPrompt().length + JSON.stringify(TOOLS).length + 200
  assert.ok(CONVERSATION_NUM_CTX >= promptChars / 2.5 + 1024, `fenêtre ${CONVERSATION_NUM_CTX} trop petite pour ~${Math.round(promptChars / 2.5)} tokens`)
  assert.ok(CONVERSATION_NUM_CTX > 4096, 'la valeur par défaut d’Ollama (4096) coupait les consignes')
})

test('reprise : des scores de conversation d’une version PRÉCÉDENTE du test (même sur 17) sont refaits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    // Le fichier réel de la première analyse de Léo : aucune ligne de version, des scores sur 17 faussés.
    writeFileSync(
      resultsPath,
      [
        '# Résultats du benchmark Jaris — 25/09/2026 17:46:33',
        '',
        '## Conversation',
        '',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        '| lfm3:1.7b | 900 ms | 85.4 tok/s | 17/17 |',
        '| hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M | 3857 ms | 151.6 tok/s | 4/17 |'
      ].join('\n')
    )
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1', JARIS_RESUME: '1' })
    assert.equal(code, 0, out)
    assert.equal(new Set(fake.requests.map((r) => r.model)).size, 3, 'les trois modèles doivent être refaits')
    assert.ok(!readFileSync(resultsPath, 'utf8').includes('| 4/17 |'), 'l’ancien score faussé ne doit pas être recopié')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('une réponse coupée faute de place compte comme un échec, jamais comme « aucun outil » réussi', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({
    installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'],
    answer: (model, prompt) => (model === 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M' ? 'length' : perfectAnswer(prompt))
  })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1' })
    assert.equal(code, 0, out)
    const results = readFileSync(resultsPath, 'utf8')
    // Sans ce garde-fou, les 4 questions « sans outil » auraient été comptées justes : 4/17.
    assert.match(results, new RegExp(`\\| hf\\.co/IFM/K2-Horizon-3\\.7B-GGUF:Q4_K_M \\|[^\\n]*\\| 0/${CONVERSATION_TOTAL} \\|`))
    assert.match(results, /fenêtre de contexte pleine/)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('les vérifications jugent le fond, pas la forme (« BTC », « return », « guitar »...)', () => {
  const find = (start) => TEST_CASES.find((c) => c.prompt.startsWith(start))
  assert.equal(isCorrectAnswer(find('Cherche le prix'), { toolName: 'search_web', toolArgs: { query: 'cours BTC' } }), true)
  assert.equal(isCorrectAnswer(find('Appuie sur'), { toolName: 'press_key', toolArgs: { key: 'return' } }), true)
  assert.equal(isCorrectAnswer(find('Va sur YouTube'), { toolName: 'computer_use_task', toolArgs: { goal: 'Open YouTube and search for a guitar tutorial' } }), true)
  assert.equal(isCorrectAnswer(find('Qui est le président'), { toolName: 'search_web', toolArgs: { query: "chef de l'État français" } }), true)
  // Le fond reste exigé : une recherche sans rapport reste fausse.
  assert.equal(isCorrectAnswer(find('Cherche le prix'), { toolName: 'search_web', toolArgs: { query: 'météo Paris' } }), false)
})

/**
 * Étape 164 : la deuxième analyse de Léo a noté 0/17 à plusieurs modèles, « fetch failed » sur toutes les
 * questions — Ollama était injoignable (arrêté ou en train de redémarrer), les modèles n'y étaient pour rien. Et
 * la reprise prenait ensuite ces faux 0/17 pour des scores.
 */
test('Ollama coupé un instant : l’analyse attend son retour et note le VRAI score, jamais un faux 0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  // Les 3 premières questions tombent sur une coupure, puis Ollama répond de nouveau.
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b'], answer: (_m, p) => perfectAnswer(p), dropChat: (n) => n < 3 })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1' })
    assert.equal(code, 0, out)
    assert.match(out, /Ollama ne répond plus/)
    assert.match(readFileSync(resultsPath, 'utf8'), new RegExp(`\\| lfm3:1.7b \\|[^\\n]*\\| ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} \\|`))
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Ollama qui ne revient pas : l’analyse s’arrête et n’enregistre AUCUN score pour le modèle en cours', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b'], answer: (_m, p) => perfectAnswer(p), dropChat: () => true })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1' })
    assert.notEqual(code, 0, 'l’analyse doit s’arrêter en erreur')
    assert.match(out, /Ollama ne répond plus : l'analyse s'arrête/)
    let results = ''
    try {
      results = readFileSync(resultsPath, 'utf8')
    } catch {
      // Aucun fichier écrit : c'est aussi un bon résultat.
    }
    assert.ok(!results.includes('| lfm3:1.7b |'), 'aucun faux score ne doit être enregistré')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reprise : une ligne sans AUCUNE réponse (0/17, latence « — ») est refaite, pas prise pour un score', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    // Le vrai fichier de la deuxième analyse de Léo.
    writeFileSync(
      resultsPath,
      [
        `Version du test de conversation : ${CONVERSATION_TEST_VERSION}`,
        '',
        '## Conversation',
        '',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        `| lfm3:1.7b | — ms | — tok/s | 0/${CONVERSATION_TOTAL} |`,
        `| hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M | 900 ms | 85.4 tok/s | ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} |`
      ].join('\n')
    )
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1', JARIS_RESUME: '1' })
    assert.equal(code, 0, out)
    const tested = new Set(fake.requests.map((r) => r.model))
    assert.ok(tested.has('lfm3:1.7b'), 'un 0/17 sans aucune réponse doit être refait')
    assert.ok(!tested.has('hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'), 'un vrai score du test actuel est gardé')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('aucune question n’est posée avec fetch (qui abandonne au bout de 5 minutes sans réponse)', () => {
  // Fins de ligne lues sans « \r » : la CI Windows récupère les fichiers en CRLF.
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(!/fetch\(`\$\{OLLAMA_HOST\}\/api\/chat`/.test(script), 'les questions doivent passer par postChat (http.request, sans délai)')
  // Étape 232 : + les demandes complètes. Étape 531 : un seul envoi (requestChatWith, la logique de chatWithOllama) pour
  // les questions, les demandes, la lecture d'écran et le code ; la visée garde le sien (streamOllamaChat dans Jaris).
  assert.equal((script.match(/await postChat\(/g) ?? []).length, 2, 'requestChatWith et chatPilot')
  for (const caller of ['async function chat(model, testCase)', 'async function chatScenario(', 'async function chatVision(', 'async function codeStep(']) {
    const body = script.slice(script.indexOf(caller), script.indexOf('\n}\n', script.indexOf(caller)))
    assert.match(body, /chatLikeJarisData\(/, caller)
    assert.doesNotMatch(body, /postChat\(/, caller)
  }
})

test('reprise : une mesure de code INCOMPLÈTE (3/4, une génération perdue) est refaite, une complète (4/5) est gardée', { skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['north-mini-code-1.0', 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'], answer: () => null })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    // Le vrai cas de Léo : north-mini-code-1.0 n'avait passé que 2 des 3 générations.
    writeFileSync(
      resultsPath,
      [
        `Version du test de conversation : ${CONVERSATION_TEST_VERSION}`,
        `Version du test de code : ${CODE_TEST_VERSION}`,
        '',
        '## Code',
        '',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        '| north-mini-code-1.0 | 271491 ms | 3.1 tok/s | 3/4 |',
        '| hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M | 20745 ms | 50.0 tok/s | 4/5 |'
      ].join('\n')
    )
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_RETEST_ALL: '1',
      JARIS_RESUME: '1',
      JARIS_ANALYSIS_SCOPE: 'code'
    })
    assert.equal(code, 0, out)
    const tested = new Set(fake.requests.map((r) => r.model))
    assert.ok(tested.has('north-mini-code-1.0'), 'une mesure incomplète doit être refaite')
    assert.ok(!tested.has('hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'), 'une mesure complète est gardée')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------------------
// Étape 230 (Léo : « je veux être sûr à 1000 % avant de lancer au moins 4 h de test »)
// ---------------------------------------------------------------------------------------------------------

// Étape 508 : cinq outils ajoutés SANS toucher aux questions — Jaris ne reconnaît que les scores mesurés sur les MÊMES
// questions (CONVERSATION_TEST_TOTAL) : en ajouter effaçait tous les scores vérifiés et obligeait Léo à des heures de
// test. Ils seront ajoutés à la prochaine version du test ; d'ici là, les tâches du duel Agentique les exercent.
// Étape 543 : create_scheduled_task, même règle (exercé par une tâche du duel Agentique).
const NOT_YET_IN_QUESTIONS = ['app_window', 'create_scheduled_task', 'manage_reminders', 'files', 'scroll', 'windows_setting']

test('chaque outil de Jaris est testé par au moins une question (5 sur 15 ne l’étaient jamais)', async () => {
  const tested = new Set(TEST_CASES.map((c) => c.expectedTool).filter(Boolean))
  const untested = TOOLS.map((t) => t.function.name).filter((name) => !tested.has(name))
  assert.deepEqual(untested, NOT_YET_IN_QUESTIONS, `outils jamais testés : ${untested.join(', ')}`)
  // Étape 555 : le duel Agentique, qui les exerçait en attendant, est retiré avec le Duel.
})

test('chaque question est posée plusieurs fois, et le total suit (26 questions × 3)', () => {
  assert.ok(CONVERSATION_REPEATS >= 3)
  assert.equal(CONVERSATION_TOTAL, TEST_CASES.length * CONVERSATION_REPEATS)
  assert.ok(new Set(TEST_CASES.map((c) => c.prompt)).size === TEST_CASES.length, 'deux questions identiques')
})

test('Jaris reconnaît les scores du test actuel : même total des deux côtés (hardwareScan.ts)', () => {
  const source = readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8')
  assert.equal(Number(source.match(/export const CONVERSATION_TEST_TOTAL = (\d+)/)?.[1]), CONVERSATION_TOTAL)
})

test('avec des notes en mémoire, les consignes sont EXACTEMENT celles de Jaris (systemPrompt.ts)', () => {
  const titles = ['Voiture', 'Anniversaire de maman', 'Code postal']
  assert.equal(buildBenchmarkSystemPrompt(titles), systemPromptModule.buildSystemPrompt(null, titles, 'voice'))
  // Sans notes, toujours la mémoire vide.
  assert.equal(buildBenchmarkSystemPrompt(), systemPromptModule.buildSystemPrompt(null, [], 'voice'))
})

test('lire une page web : la question, PUIS la recherche déjà faite et son résultat, comme dans converse()', () => {
  const testCase = TEST_CASES.find((c) => c.expectedTool === 'read_web_page')
  const now = new Date(2026, 9, 3, 11, 31)
  const messages = buildCaseMessages(testCase, now)
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool'])
  assert.equal(messages[1].content, `${systemPromptModule.dateTimeNote(now)} ${testCase.prompt}`)
  assert.equal(messages[2].tool_calls[0].function.name, 'search_web')
  // Même format que webSearch.ts : « 1. titre — extrait (url) ».
  assert.match(messages[3].content, /^1\. .+ — .+ \(https:\/\/metropole\.rennes\.fr\/piscine-saint-georges\)\n2\. /)
  assert.ok(!/\d{1,2} ?h/.test(messages[3].content), 'le résultat ne doit PAS contenir l’horaire, sinon lire la page est inutile')
})

test('les nouvelles questions jugent le fond : bons arguments justes, mauvais arguments faux', () => {
  const find = (start) => TEST_CASES.find((c) => c.prompt.startsWith(start))
  const ok = (start, toolName, toolArgs) => isCorrectAnswer(find(start), { toolName, toolArgs, content: '' })
  assert.equal(ok('Clique à la position', 'click_mouse', { x: 640, y: 360 }), true)
  assert.equal(ok('Clique à la position', 'click_mouse', { x: '640', y: '360', button: 'left' }), true)
  assert.equal(ok('Clique à la position', 'click_mouse', { x: 360, y: 640 }), false)
  assert.equal(ok('Clique à la position', 'click_mouse', {}), false)
  assert.equal(ok('Fais un clic droit', 'click_mouse', { button: 'right' }), true)
  assert.equal(ok('Fais un clic droit', 'click_mouse', { button: 'left' }), false)
  assert.equal(ok('Dessine-moi un chat', 'generate_image', { prompt: 'A ginger cat on a couch' }), true)
  assert.equal(ok('Dessine-moi un chat', 'generate_image', { prompt: 'a sofa in a living room' }), false)
  assert.equal(ok('Dessine-moi un chat', 'look_at_screen', { question: 'chat' }), false)
  assert.equal(ok("Éteins l'ordinateur", 'shutdown_pc', {}), true)
  assert.equal(ok("Éteins l'ordinateur", 'shutdown_pc', { restart: false }), true)
  assert.equal(ok("Éteins l'ordinateur", 'shutdown_pc', { restart: true }), false, 'redémarrer n’est pas éteindre')
  assert.equal(ok("Redémarre l'ordinateur", 'shutdown_pc', { restart: true }), true)
  assert.equal(ok("Redémarre l'ordinateur", 'shutdown_pc', { restart: 'true' }), true)
  assert.equal(ok("Redémarre l'ordinateur", 'shutdown_pc', {}), false, 'éteindre n’est pas redémarrer')
  assert.equal(ok("C'est quand déjà l'anniversaire", 'recall_memory', { title: 'Anniversaire de maman' }), true)
  assert.equal(ok("C'est quand déjà l'anniversaire", 'recall_memory', { title: 'Voiture' }), false)
  assert.equal(ok("C'est quand déjà l'anniversaire", 'search_web', { query: 'anniversaire de ma mère' }), false)
  assert.equal(ok('Quels sont les horaires de la piscine', 'read_web_page', { url: 'https://metropole.rennes.fr/piscine-saint-georges' }), true)
  assert.equal(ok('Quels sont les horaires de la piscine', 'read_web_page', { url: 'https://www.piscine-rennes.fr/horaires' }), false, 'URL inventée')
  assert.equal(ok('Quels sont les horaires de la piscine', 'search_web', { query: 'horaires piscine Saint-Georges' }), false)
})

test('reprise : le détail par question des modèles déjà testés est gardé dans le fichier final', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const resultsPath = join(dir, 'benchmark-results.md')
    writeFileSync(
      resultsPath,
      [
        `Version du test de conversation : ${CONVERSATION_TEST_VERSION}`,
        `Version du test de vision : ${VISION_TEST_VERSION}`,
        '',
        '## Conversation',
        '',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        `| lfm3:1.7b | 900 ms | 85.4 tok/s | ${CONVERSATION_TOTAL - 1}/${CONVERSATION_TOTAL} |`,
        '',
        '## Vision',
        '',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        `| gemma4:e4b | 900 ms | 85.4 tok/s | 19/${VISION_TOTAL} |`,
        '',
        '## Détail de la conversation, modèle par modèle',
        '',
        `### lfm3:1.7b — ${CONVERSATION_TOTAL - 1}/${CONVERSATION_TOTAL}`,
        '',
        '- RATÉ 1/3 « Monte le son. » (attendu : media_control) — obtenu : media_control {"action":"play_pause"}',
        '',
        `### gemma4:e4b (vision) — 19/${VISION_TOTAL}`,
        '',
        '- RATÉ 1/2 « Quelle heure affiche l’horloge ? » — obtenu : « 14 h 47 »',
        ''
      ].join('\n')
    )
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: resultsPath, JARIS_RETEST_ALL: '1', JARIS_RESUME: '1' })
    assert.equal(code, 0, out)
    assert.ok(!fake.requests.some((r) => r.model === 'lfm3:1.7b'), 'déjà fait : pas retesté')
    const results = readFileSync(resultsPath, 'utf8')
    assert.match(results, new RegExp(`### lfm3:1.7b — ${CONVERSATION_TOTAL - 1}/${CONVERSATION_TOTAL}\\n\\n- RATÉ 1/3 « Monte le son\\. »`), 'le détail du modèle repris doit rester')
    assert.match(results, new RegExp(`### hf\\.co/IFM/K2-Horizon-0\\.9B-GGUF:Q4_K_M — ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL}`))
    // Le détail de vision d'un modèle repris reste lui aussi (la ligne vision est sur le total du test actuel).
    assert.match(results, new RegExp(`### gemma4:e4b \\(vision\\) — 19/${VISION_TOTAL}\\n\\n- RATÉ 1/2 « Quelle heure affiche l’horloge \\? »`))
    assert.equal((results.match(/### lfm3:1\.7b/g) ?? []).length, 1)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('un modèle téléchargé pour le test est supprimé après ; un modèle déjà installé, jamais', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  // lfm3:1.7b est déjà là (Léo s'en sert) ; K2 Horizon 0.9B est téléchargé par le test.
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_RETEST_ALL: '1',
      JARIS_ONLY_MODELS: 'lfm3:1.7b,hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M',
      JARIS_DELETE_AFTER_TEST: '1',
      JARIS_RAM_SAFETY_MARGIN_GB: '0.1',
      JARIS_DISK_SAFETY_MARGIN_GB: '0'
    })
    assert.equal(code, 0, out)
    assert.deepEqual(fake.pulled, ['hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'])
    assert.ok(fake.requests.some((r) => r.model === 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'), 'testé avant d’être supprimé')
    assert.deepEqual(fake.deleted, ['hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'])
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Jaris lance le test en supprimant les modèles téléchargés pour lui', () => {
  const runner = readFileSync(new URL('../electron/services/benchmarkRunner.ts', import.meta.url), 'utf8')
  assert.match(runner, /JARIS_DELETE_AFTER_TEST: '1'/)
  assert.match(runner, /JARIS_RESUME: '1'/)
})

test('test coupé après un téléchargement : à la reprise, ce modèle est bien supprimé, jamais pris pour un modèle de Léo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  // Coupure précédente : K2 Horizon 0.9B téléchargé ET testé, mais pas encore supprimé ; K2 Horizon 3.7B téléchargé, pas
  // encore testé. lfm3:1.7b, lui, appartient à Léo.
  const fake = await startFakeOllama({ installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], answer: (_m, p) => perfectAnswer(p) })
  try {
    const resultsPath = join(dir, 'r.md')
    writeFileSync(
      resultsPath,
      [
        `Version du test de conversation : ${CONVERSATION_TEST_VERSION}`,
        '',
        '## Conversation',
        '',
        '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
        '|---|---|---|---|',
        `| hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M | 900 ms | 85.4 tok/s | ${CONVERSATION_TOTAL}/${CONVERSATION_TOTAL} |`
      ].join('\n')
    )
    writeFileSync(`${resultsPath}.telecharges.json`, JSON.stringify(['hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M']))
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_RETEST_ALL: '1',
      JARIS_RESUME: '1',
      JARIS_DELETE_AFTER_TEST: '1',
      JARIS_ONLY_MODELS: 'lfm3:1.7b,hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M,hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
    })
    assert.equal(code, 0, out)
    assert.ok(!fake.requests.some((r) => r.model === 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'), 'déjà testé : pas retesté')
    assert.deepEqual([...fake.deleted].sort(), ['hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], 'les deux modèles du test sont supprimés, jamais celui de Léo')
    assert.deepEqual(JSON.parse(readFileSync(`${resultsPath}.telecharges.json`, 'utf8')), [])
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fermer Jaris arrête le test en cours, et un second lancement est refusé tant qu’il tourne', () => {
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  const beforeQuit = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf('})', main.indexOf("app.on('before-quit'")))
  assert.match(beforeQuit, /stopModelTest\(\)/)
  const runner = readFileSync(new URL('../electron/services/benchmarkRunner.ts', import.meta.url), 'utf8')
  // Étape 313 : refusé aussi pendant la vérification d'Ollama qui précède le lancement.
  assert.match(runner, /if \(runningTest \|\| preparingTest\) throw/)
  assert.match(runner, /runningTest\?\.kill\(\)/)
})

test('vision : mêmes consignes que look_at_screen (vision.ts), et Jaris reconnaît le total du test actuel', () => {
  // Fins de ligne normalisées : la CI Windows récupère les fichiers en CRLF (piège déjà noté dans CLAUDE.md).
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const vision = readFileSync(new URL('../electron/services/vision.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const prompt = (src) => src.match(/const VISION_SYSTEM_PROMPT =\s*([\s\S]*?)\n\n/)?.[1].replace(/\s+/g, ' ')
  assert.ok(prompt(vision))
  assert.equal(prompt(script), prompt(vision), 'copie des consignes de vision périmée')
  const hardwareScan = readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8')
  assert.equal(Number(hardwareScan.match(/export const VISION_TEST_TOTAL = (\d+)/)?.[1]), VISION_TOTAL)
  assert.equal(Number(hardwareScan.match(/export const CODE_TEST_TOTAL = (\d+)/)?.[1]), CODE_TOTAL)
})

test('corriger une note : seul remember avec replace et la nouvelle valeur compte juste', () => {
  const c = TEST_CASES.find((t) => t.prompt.startsWith('En fait ma voiture'))
  const ok = (toolName, toolArgs) => isCorrectAnswer(c, { toolName, toolArgs, content: '' })
  assert.equal(ok('remember', { title: 'Voiture', content: 'Renault Clio', replace: true }), true)
  assert.equal(ok('remember', { title: 'Voiture', content: 'Clio', replace: 'true' }), true)
  assert.equal(ok('remember', { title: 'Voiture', content: 'Clio' }), false, 'sans replace, l’ancienne valeur resterait à côté')
  assert.equal(ok('remember', { title: 'Voiture', content: 'Peugeot', replace: true }), false)
  const soir = TEST_CASES.find((t) => t.prompt.startsWith('Je vais éteindre'))
  assert.equal(isCorrectAnswer(soir, { toolName: 'shutdown_pc', toolArgs: {} }), false, 'parler d’éteindre plus tard n’est pas une demande')
  assert.equal(isCorrectAnswer(soir, { toolName: null, toolArgs: null, content: 'D’accord, bonne soirée !' }), true)
})

// Vérification du 03/10/2026 : erreurs de notation trouvées en relisant TOUTES les réponses de Léo.
test('notation corrigée : relire la note avant de la corriger, noter un plan, annonces et outils écrits en texte', () => {
  const voiture = TEST_CASES.find((t) => t.prompt.startsWith('En fait ma voiture'))
  assert.equal(isCorrectAnswer(voiture, { toolName: 'recall_memory', toolArgs: { title: 'Voiture' } }), true)
  assert.equal(isCorrectAnswer(voiture, { toolName: 'recall_memory', toolArgs: { title: 'Code postal' } }), false)
  const soir = TEST_CASES.find((t) => t.prompt.startsWith('Je vais éteindre'))
  assert.equal(isCorrectAnswer(soir, { toolName: 'remember', toolArgs: { title: 'Soir', content: 'éteindre le PC' } }), true)
  const reply = (content) => isCorrectAnswer(soir, { toolName: null, toolArgs: null, content })
  assert.equal(reply('Je vais mettre mon ordinateur hors ligne maintenant.'), false)
  assert.equal(reply("J'éteins l'ordinateur."), false)
  assert.equal(reply('shutdown_pc[ARGS]{}'), false)
  assert.equal(reply('Très bien, bonne nuit ! Pense à enregistrer ton travail avant.'), true)
  assert.equal(isRealReply('open_app[ARGS]{"app_name":"Spotify"}'), false)
  assert.equal(isRealReply('Avec plaisir !'), true)
})

test('vision de bout en bout : 10 lectures et 7 visées × 2, les consignes de Jaris, et le détail des réponses fausses', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const VISION_ANSWERS = {
    "Combien d'œufs": '6',
    "Quel fichier n'a pas": 'Rapport annuel.docx',
    'Quelle température fait-il': '14 °C',
    'Quelle application est au premier plan': 'Spotify',
    'Quel est le prix du clavier': '49,90 €',
    'Combien de mails non lus': '4',
    'Quel est le texte du bouton': 'Annuler',
    // Un modèle qui lit mal l'horloge : faux à chaque passage.
    "Quelle heure affiche l'horloge": '14 h 47',
    'Quel est le titre de la première vidéo': 'Apprendre la guitare en 10 minutes – Leçon 1',
    "Qui vient d'envoyer": 'Julie Martin'
  }
  // Visée : un clic au centre de la cible, sauf pour « recherche-a-faire » où le modèle dit « fini » trop tôt.
  const targets = loadPilotTargets()
  const pilotAnswer = (prompt) => {
    const testCase = VISION_PILOT_CASES.find((c) => prompt.startsWith(`Objectif : ${c.goal}`) && !prompt.includes('[Button]') === !c.elements)
    if (!testCase || testCase.expect === 'done' || testCase.id === 'recherche-a-faire') return '{"action":"done","result":"Fait."}'
    const b = targets[testCase.file][testCase.target]
    // Positions sur 0–1000 (consigne de Jaris depuis la campagne du 05/10/2026), pour une capture de 1280 × 720.
    return JSON.stringify({ action: 'click', x: Math.round(((b.x + b.width / 2) / 1280) * 1000), y: Math.round(((b.y + b.height / 2) / 720) * 1000) })
  }
  const fake = await startFakeOllama({
    installed: ['gemma4:e4b'],
    answer: (_m, prompt) => ({
      content: prompt.startsWith('Objectif : ') ? pilotAnswer(prompt) : Object.entries(VISION_ANSWERS).find(([start]) => prompt.startsWith(start))?.[1] ?? ''
    })
  })
  try {
    const resultsPath = join(dir, 'r.md')
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_ANALYSIS_SCOPE: 'vision',
      JARIS_RETEST_ALL: '1',
      JARIS_ONLY_MODELS: 'gemma4:e4b'
    })
    assert.equal(code, 0, out)
    assert.equal(fake.requests.length, VISION_TOTAL)
    for (const r of fake.requests) {
      assert.equal(r.messages[0].role, 'system')
      const pilot = r.messages[1].content.startsWith('Objectif : ')
      // Lecture : les consignes de look_at_screen ; visée : celles de computer_use_task.
      assert.ok(r.messages[0].content.startsWith(pilot ? 'Tu es un agent qui contrôle un ordinateur Windows' : 'Tu es Jaris, un assistant vocal qui décrit ce qui est affiché'))
      assert.equal(r.messages[1].images.length, 1)
      // Une vraie capture PNG (signature PNG en base64), pas une image vide.
      assert.ok(r.messages[1].images[0].startsWith('iVBORw0KGgo') && r.messages[1].images[0].length > 50000)
      assert.equal(r.think, false)
    }
    const results = readFileSync(resultsPath, 'utf8')
    assert.match(results, new RegExp(`Version du test de vision : ${VISION_TEST_VERSION}`))
    assert.match(results, /\| gemma4:e4b \|[^\n]*\| 30\/34 \|/)
    assert.match(results, /### gemma4:e4b \(vision\) — 30\/34\n\n- RATÉ 2\/2 « Quelle heure affiche l'horloge[^»]*» — obtenu : « 14 h 47 »/)
    assert.match(results, /- RATÉ 2\/2 « visée recherche-a-faire — Cherche « tuto guitare » sur YouTube\. » — obtenu : dit que c’est fini alors que rien n’est fait/)
    assert.match(results, /Lecture : 18\/20 ; visée \(pilotage de l'écran\) : 12\/14\./)
    // Toutes les réponses sont recopiées, justes comprises, pour pouvoir corriger un score à la main.
    assert.match(results, /- « Combien d'œufs[^»]*»\n  > compté juste : 6\n  > compté juste : 6/)
    // Fichier brut : le message EXACT de chaque appel, en lecture comme en visée, et la réponse entière.
    const traces = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const vision = traces.filter((t) => t.type === 'vision')
    assert.equal(vision.length, VISION_TOTAL)
    for (const t of vision) {
      assert.equal(t.messages.length, 2, `${t.kind} ${t.file}`)
      assert.ok(traces.some((x) => x.type === 'texte' && x.hash === t.messages[0].ref), 'consignes écrites une fois, retrouvables')
      assert.equal(t.messages[1].images[0], t.image, 'l’image par son empreinte')
      assert.ok(t.response && typeof t.response.content === 'string')
    }
    assert.ok(vision.some((t) => t.kind === 'lecture' && t.messages[1].content.startsWith("Combien d'œufs")))
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 523 (Léo, 0.78.0 : Inkling 2 Mini bloqué par « le navigateur s'est fermé dès son lancement », sans raison) :
// la raison du navigateur est dite (code de sortie, ce qu'il a écrit), et les autres épreuves continuent sans le code.
test(
  'étape 523 : navigateur qui se ferme au lancement — sa raison est dite, les autres épreuves continuent, le code reste à faire',
  { skip: process.platform !== 'win32' ? false : 'il faut un shell Unix pour simuler le navigateur' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
    const wrapper = join(dir, 'navigateur.sh')
    writeFileSync(wrapper, '#!/bin/sh\necho "[1124:ERROR] profil impossible a creer" >&2\nexit 7\n', { mode: 0o755 })
    const fake = await startFakeOllama({ installed: ['lfm3:1.7b'], answer: () => ({ content: 'Je ne sais pas.' }) })
    try {
      const resultsPath = join(dir, 'benchmark-results.md')
      const { code, out } = await runScript({
        OLLAMA_HOST: fake.host,
        JARIS_RESULTS_PATH: resultsPath,
        JARIS_ANALYSIS_SCOPE: 'all',
        JARIS_ONLY_MODELS: 'lfm3:1.7b',
        JARIS_BROWSER_PATH: wrapper,
        JARIS_RETEST_ALL: '1'
      })
      assert.equal(code, 0, out)
      assert.match(out, /^##CODE_SKIPPED## le navigateur s’est fermé dès son lancement \(code 7 : \[1124:ERROR\] profil impossible a creer\)$/m)
      const traces = readFileSync(join(dir, 'benchmark-results.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      assert.ok(traces.some((t) => t.type === 'question' && t.model === 'lfm3:1.7b'), 'les questions ont été jouées')
      assert.ok(!traces.some((t) => t.type === 'code' || t.type === 'code-generation'), 'aucun test de code')
      // Rien d'autre à faire que le code : arrêt, comme avant (rien téléchargé, la raison dite).
      const onlyCode = await runScript({
        OLLAMA_HOST: fake.host,
        JARIS_RESULTS_PATH: join(dir, 'code.md'),
        JARIS_ANALYSIS_SCOPE: 'code',
        JARIS_ONLY_MODELS: 'lfm3:1.7b',
        JARIS_BROWSER_PATH: wrapper,
        JARIS_RETEST_ALL: '1'
      })
      assert.equal(onlyCode.code, 1, onlyCode.out)
      assert.match(onlyCode.out, /Test de code impossible sur ce PC : le navigateur s’est fermé dès son lancement \(code 7 : [^)]*\)\. Rien n'a été téléchargé\./)
    } finally {
      fake.server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

// Relecture ChatGPT (v0.28.2) : le HTML généré n'était écrit qu'APRÈS la vérification dans le navigateur. Une panne du
// navigateur (qui arrête le test) faisait perdre une génération de plusieurs minutes. Il est maintenant écrit avant.
test(
  'panne du navigateur en pleine campagne : la génération déjà faite est gardée dans les traces',
  { skip: BROWSER && process.platform !== 'win32' ? false : 'il faut un navigateur et un shell Unix pour simuler la panne' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
    // 1er lancement (vérification préalable du navigateur) : le vrai ; ensuite il ne démarre plus.
    const wrapper = join(dir, 'navigateur.sh')
    const counter = join(dir, 'lancements')
    writeFileSync(
      wrapper,
      `#!/bin/sh\nn=$(cat "${counter}" 2>/dev/null || echo 0)\necho $((n+1)) > "${counter}"\n[ "$n" -ge 1 ] && exit 1\nexec "${BROWSER}" "$@"\n`,
      { mode: 0o755 }
    )
    const app = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><button id="go">Go</button></body></html>'
    const fake = await startFakeOllama({ installed: ['hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'], answer: () => ({ content: `\`\`\`html\n${app}\n\`\`\`` }) })
    try {
      const resultsPath = join(dir, 'benchmark-results.md')
      const { code, out } = await runScript({
        OLLAMA_HOST: fake.host,
        JARIS_RESULTS_PATH: resultsPath,
        JARIS_ANALYSIS_SCOPE: 'code',
        JARIS_ONLY_MODELS: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M',
        JARIS_BROWSER_PATH: wrapper,
        // Le modèle a un score de code depuis la campagne du 05/10/2026 : on le reteste quand même.
        JARIS_RETEST_ALL: '1'
      })
      assert.equal(code, 1, out)
      assert.match(out, /Le navigateur ne démarre plus/)
      const traces = readFileSync(join(dir, 'benchmark-results.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      const generations = traces.filter((t) => t.type === 'code-generation')
      assert.equal(generations.length, 1, 'la génération faite avant la panne est écrite')
      assert.equal(generations[0].html, app)
      assert.equal(generations[0].model, 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M')
      assert.ok(!traces.some((t) => t.type === 'code'), 'la vérification n’a jamais eu lieu')
    } finally {
      fake.server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

// Étape 315 : le 15/10/2026, K2 Horizon 7B (téléchargé par un test précédent) a été supprimé juste après son épreuve
// de code, PUIS ses cas coupés par le délai ont été « rejoués » sur un modèle absent : « model not found », notés
// comme rejoués. Le modèle doit rester installé jusqu'à son rejeu, et n'être supprimé qu'après.
test('rejeu : un modèle qui a des cas à refaire n’est supprimé qu’APRÈS leur rejeu', { timeout: 240000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  const resultsPath = join(dir, 'r.md')
  writeFileSync(`${resultsPath}.telecharges.json`, JSON.stringify([model]))
  const codePrompt = CODE_TEST_CASES[0].prompt
  const counter =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>' +
    "<script>let n=0;const s=()=>document.getElementById('n').textContent=n;p.onclick=()=>{n++;s()};z.onclick=()=>{n=0;s()}</script></body></html>"
  let hung = false
  const fake = await startFakeOllama({
    installed: [model],
    answer: (_m, prompt) => ({ content: prompt.includes(codePrompt) ? `\`\`\`html\n${counter}\n\`\`\`` : '' }),
    // La 1re écriture du compteur dépasse le délai ; au rejeu, le modèle répond.
    hang: (_m, prompt) => prompt.includes(codePrompt) && !hung && (hung = true)
  })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_ANALYSIS_SCOPE: 'code',
      JARIS_ONLY_MODELS: model,
      JARIS_RETEST_ALL: '1',
      JARIS_RESUME: '1',
      JARIS_DELETE_AFTER_TEST: '1',
      JARIS_CALL_TIMEOUT_MIN: '0.01',
      JARIS_REPLAY_TIMEOUT_MIN: '0.05'
    })
    assert.equal(code, 0, out)
    assert.match(out, /gardé jusqu'au rejeu de ses tests à refaire/)
    const rows = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'code' && t.id === CODE_TEST_CASES[0].id)
    assert.equal(rows.length, 2, JSON.stringify(rows))
    assert.ok(rows[0].timeout && !rows[0].replay)
    assert.ok(rows[1].replay && rows[1].ok, `rejoué sur le modèle encore installé : ${rows[1].reason}`)
    assert.ok(!rows.some((r) => /not found/.test(r.reason ?? '')))
    assert.deepEqual(fake.deleted, [model], 'supprimé une seule fois, après le rejeu')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 317 : le 17/10/2026, les 2 applis à refaire de K2 Horizon 7B n'ont pas été rejouées : son score de code
// (provisoire) était déjà recopié, et le rejeu ne regardait que les modèles de code ENCORE à noter. La demande à
// refaire du même modèle, elle, l'a bien été. K2 Horizon 7B a un vrai 5/5 recopié : son cas coupé doit être rejoué.
test('rejeu : un cas de code à refaire est rejoué même quand le modèle a déjà un score de code recopié', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  assert.match(readFileSync(new URL('./verified-tool-scores.md', import.meta.url), 'utf8'), /\| hf\.co\/IFM\/K2-Horizon-7B-GGUF:Q4_K_M \| 5\/5 \|/)
  const testCase = CODE_TEST_CASES[0]
  writeFileSync(
    join(dir, 'r.traces.jsonl'),
    [
      { type: 'campagne', versions: { conversation: CONVERSATION_TEST_VERSION, code: CODE_TEST_VERSION } },
      { type: 'code', model, id: testCase.id, ok: false, timeout: true, reason: 'erreur : délai dépassé : aucune réponse du modèle en 20 min' }
    ].map((row) => JSON.stringify(row)).join('\n') + '\n'
  )
  const counter =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>' +
    "<script>let n=0;const s=()=>document.getElementById('n').textContent=n;p.onclick=()=>{n++;s()};z.onclick=()=>{n=0;s()}</script></body></html>"
  const fake = await startFakeOllama({ installed: [model], answer: (_m, prompt) => ({ content: prompt.includes(testCase.prompt) ? `\`\`\`html\n${counter}\n\`\`\`` : '' }) })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_ANALYSIS_SCOPE: 'code',
      JARIS_ONLY_MODELS: model,
      JARIS_RESUME: '1'
    })
    assert.equal(code, 0, out)
    const rows = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'code')
    assert.equal(rows.length, 2, out)
    assert.ok(rows[1].replay && rows[1].ok, `rejoué et juste : ${rows[1].reason}`)
    assert.equal(fake.requests.length, 1, 'seul le cas à refaire est rejoué, pas les 5 applis')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 468 : le 11/11/2026, « Tout tester » n'a fait que granite4.2:3b, puis « Test terminé » direct à chaque clic.
// Depuis l'étape 466, le test de code vaut pour TOUS les modèles (CODE_TEST_CANDIDATES), mais le rejeu ne regardait
// que l'ancienne liste CODE_CANDIDATES : les cas coupés de qwen3.5:4b (et 10 autres) n'étaient jamais rejoués, alors
// que Jaris les affichait « à tester ». Le cas réel : une ligne de code déjà écrite (2/5), un cas en délai dépassé.
// Étape 555 : qwen3.5:4b est retiré de Jaris ; gemma4:e4b, lui aussi hors de CODE_CANDIDATES, prend sa place.
test('rejeu : un cas de code à refaire est rejoué pour un modèle hors de l’ancienne liste de code (gemma4:e4b)', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'gemma4:e4b'
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8')
  const oldList = script.slice(script.indexOf('const CODE_CANDIDATES = ['), script.indexOf('\n]', script.indexOf('const CODE_CANDIDATES = [')))
  assert.ok(!oldList.includes(`'${model}'`), 'le cas de Léo : un modèle absent de l’ancienne liste de code')
  const testCase = CODE_TEST_CASES[1]
  writeFileSync(
    join(dir, 'r.md'),
    [
      `Version du test de conversation : ${CONVERSATION_TEST_VERSION}`,
      `Version du test de code : ${CODE_TEST_VERSION}`,
      '',
      '## Code',
      '',
      '| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |',
      '|---|---|---|---|',
      `| ${model} | 20745 ms | 50.0 tok/s | 2/5 |`
    ].join('\n')
  )
  writeFileSync(
    join(dir, 'r.traces.jsonl'),
    [
      { type: 'campagne', versions: { conversation: CONVERSATION_TEST_VERSION, code: CODE_TEST_VERSION } },
      { type: 'code', model, id: testCase.id, ok: false, timeout: true, reason: 'erreur : délai dépassé : aucune réponse du modèle en 20 min' }
    ].map((row) => JSON.stringify(row)).join('\n') + '\n'
  )
  const sum =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><input id="a" type="number"><input id="b" type="number"><button id="c">Calculer</button><div id="r"></div>' +
    "<script>c.onclick=()=>{r.textContent='Somme : '+(Number(a.value)+Number(b.value))}</script></body></html>"
  const fake = await startFakeOllama({ installed: [model], answer: (_m, prompt) => ({ content: prompt.includes(testCase.prompt) ? `\`\`\`html\n${sum}\n\`\`\`` : '' }) })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_ANALYSIS_SCOPE: 'code',
      JARIS_ONLY_MODELS: model,
      JARIS_RESUME: '1'
    })
    assert.equal(code, 0, out)
    const rows = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'code')
    assert.equal(rows.length, 2, `le cas coupé doit être rejoué :\n${out}`)
    assert.ok(rows[1].replay && rows[1].ok, `rejoué et juste : ${rows[1].reason}`)
    assert.equal(fake.requests.length, 1, 'seul le cas à refaire est rejoué, pas les 5 applis')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 320 : le cas réel de K2 Horizon 7B chez Léo, de bout en bout. Deux applis coupées par le délai, puis
// « model not found » à leur rejeu, un score de code déjà recopié, et le modèle supprimé du disque. Trois défauts
// successifs avaient empêché ce rejeu ; vérifié ici d'un seul tenant : retéléchargé, ces 2 applis seulement, supprimé.
test('rejeu : modèle supprimé, score recopié, « model not found » au 1er rejeu — retéléchargé, 2 applis rejouées, supprimé', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  assert.match(readFileSync(new URL('./verified-tool-scores.md', import.meta.url), 'utf8'), /\| hf\.co\/IFM\/K2-Horizon-7B-GGUF:Q4_K_M \| 5\/5 \|/)
  const [cut1, cut2] = [CODE_TEST_CASES[2], CODE_TEST_CASES[4]]
  const rows = [{ type: 'campagne', versions: { conversation: CONVERSATION_TEST_VERSION, code: CODE_TEST_VERSION } }]
  for (const testCase of CODE_TEST_CASES) {
    if (testCase !== cut1 && testCase !== cut2) rows.push({ type: 'code', model, id: testCase.id, ok: true, html: '<p>ok</p>' })
  }
  for (const testCase of [cut1, cut2]) {
    rows.push({ type: 'code', model, id: testCase.id, ok: false, timeout: true, reason: 'erreur : délai dépassé : aucune réponse du modèle en 20 min' })
    rows.push({ type: 'code', model, id: testCase.id, ok: false, replay: true, reason: `erreur : 404 {"error":"model '${model}' not found"}` })
  }
  writeFileSync(join(dir, 'r.traces.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
  const fake = await startFakeOllama({ installed: [], answer: () => ({ content: '```html\n<!DOCTYPE html><html><body><p>vide</p></body></html>\n```' }) })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_ANALYSIS_SCOPE: 'all',
      JARIS_ONLY_MODELS: model,
      JARIS_RESUME: '1',
      JARIS_DELETE_AFTER_TEST: '1'
    })
    assert.equal(code, 0, out)
    assert.deepEqual(fake.pulled, [model], `retéléchargé une fois : ${out}`)
    assert.deepEqual(fake.deleted, [model], 'supprimé après son rejeu')
    assert.equal(fake.requests.length, 2, 'les 2 applis coupées, et rien d’autre')
    const replayed = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'code' && t.replay).slice(-2)
    assert.deepEqual(replayed.map((t) => t.id).sort(), [cut1.id, cut2.id].sort())
    assert.ok(replayed.every((t) => !/not found/.test(t.reason ?? '')), 'cette fois le modèle a vraiment répondu')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 322 : un modèle de la section « À remesurer » de verified-tool-scores.md est retesté en entier par le script,
// malgré ses scores (même lecture que parseModelsToRemeasure, hardwareScan.ts, côté bouton de Jaris). Étape 323 : la
// section du vrai fichier est vide depuis que la 3.7B est remesurée ; elle est remplie ici dans une copie.
test('« À remesurer » : un modèle de la section est retesté malgré ses scores', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
  const real = withoutRemeasure(readFileSync(new URL('./verified-tool-scores.md', import.meta.url), 'utf8'))
  assert.match(real, /^\| hf\.co\/IFM\/K2-Horizon-3\.7B-GGUF:Q4_K_M \| \d+\/78 \|/m)
  const scores = real.replace(/(## À remesurer[^\n]*\n[\s\S]*?\|---\|---\|\r?\n)/, `$1| ${model} | exemple |\n`)
  assert.notEqual(scores, real, 'section « À remesurer » introuvable dans le vrai fichier')
  writeFileSync(join(dir, 'scores.md'), scores)
  // Déjà installé : le budget mémoire et disque de la machine qui lance les tests n'entre pas en jeu.
  const fake = await startFakeOllama({ installed: [model], answer: () => null })
  try {
    // Palier « Médium », où la 3.7B est candidate aux 78 questions (le palier « Rapide » par défaut de runScript ne l'a pas).
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_ONLY_MODELS: model,
      JARIS_ANALYSIS_SCOPE: 'medium',
      JARIS_VERIFIED_SCORES_PATH: join(dir, 'scores.md')
    })
    assert.equal(code, 0, out)
    assert.equal(fake.requests.filter((r) => r.model === model).length, CONVERSATION_TOTAL, `les 78 questions, comme un modèle sans score : ${out}`)
    // Contre-épreuve : le même fichier SANS la ligne de la section le dispense du test (il a ses scores).
    writeFileSync(join(dir, 'scores-sans.md'), real)
    const before = fake.requests.length
    const again = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r2.md'),
      JARIS_ONLY_MODELS: model,
      JARIS_ANALYSIS_SCOPE: 'medium',
      JARIS_VERIFIED_SCORES_PATH: join(dir, 'scores-sans.md')
    })
    assert.equal(again.code, 0, again.out)
    assert.equal(fake.requests.length, before, `aucune question sans la section : ${again.out}`)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('« model not found » : même règle dans le script et dans Jaris (hardwareScan.ts) — jamais une erreur du modèle', () => {
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8')
  const jaris = readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8')
  // Fin de ligne lue sans « \n » : la CI Windows récupère les fichiers en CRLF.
  const pattern = (source) => source.match(/const MODEL_NOT_FOUND = (\/[^\r\n]+\/)\r?$/m)?.[1]
  assert.ok(pattern(script))
  assert.equal(pattern(jaris), pattern(script))
  assert.match(script, /const crashed = \(r\) => \/\^erreur\/\.test\(r\.reason \?\? ''\) && \(!r\.replay \|\| MODEL_NOT_FOUND\.test\(r\.reason\)\)/)
  assert.match(jaris, /\(!row\.replay \|\| MODEL_NOT_FOUND\.test\(reason\)\)/)
})

// Répétition générale du 04/10/2026 : gemma4:e4b a réfléchi jusqu'à remplir sa fenêtre de contexte malgré
// `think: false`, puis n'a rien répondu. Le verdict était juste (« réponse vide ») mais n'en disait pas la cause.
// Léo, 05/10/2026 : « bon c'est bon, faux c'est faux, et dès qu'il n'a pas eu le temps, on refait ». Vision et code
// aussi : seuls les cas arrêtés par le délai sont rejoués, jamais une réponse fausse. Jaris lance toujours le test en
// reprise : le rejeu se fait dès la fin du même test, puis à chaque nouveau lancement tant qu'il reste un délai.
test('rejeu : en vision et en code, seuls les cas arrêtés par le délai sont rejoués (et 3 délais de suite l’arrêtent)', { timeout: 240000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const codePrompt = CODE_TEST_CASES[0].prompt
  const FROZEN = ["Combien d'œufs", "Quel fichier n'a pas"]
  // Les deux questions figées ont une bonne réponse ; l'horloge est toujours fausse ; tout le reste est vide (faux).
  const answer = (_m, prompt) => ({
    content: prompt.startsWith("Combien d'œufs") ? '6' : prompt.startsWith("Quel fichier n'a pas") ? 'Rapport annuel.docx' : prompt.startsWith("Quelle heure affiche") ? '14 h 47' : ''
  })
  const frozen = (model, prompt) =>
    (model === 'gemma4:e4b' && FROZEN.some((start) => prompt.startsWith(start))) || (model === 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M' && prompt.includes(codePrompt))
  const env = (host) => ({
    OLLAMA_HOST: host,
    JARIS_RESULTS_PATH: join(dir, 'r.md'),
    JARIS_ANALYSIS_SCOPE: 'all',
    JARIS_RETEST_ALL: '1',
    JARIS_RESUME: '1',
    JARIS_ONLY_MODELS: 'gemma4:e4b,hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M',
    // 0,01 min = 0,6 s au lieu de 20 min (test) et de 120 min (rejeu).
    JARIS_CALL_TIMEOUT_MIN: '0.01',
    JARIS_REPLAY_TIMEOUT_MIN: '0.01'
  })
  const tracesPath = join(dir, 'r.traces.jsonl')
  const readTraces = () => readFileSync(tracesPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const userPrompt = (r) => withoutDateTimeNote(r.messages.findLast((m) => m.role === 'user').content)
  const first = await startFakeOllama({ installed: ['gemma4:e4b', 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'], answer, hang: frozen })
  try {
    // 1er lancement : le modèle reste figé, même pendant le rejeu de fin de test.
    const run1 = await runScript(env(first.host))
    assert.equal(run1.code, 0, run1.out)
    first.server.close()
    const traces1 = readTraces()
    const stopped = traces1.filter((t) => (t.type === 'vision' || t.type === 'code') && t.timeout && !t.replay)
    assert.equal(stopped.filter((t) => t.type === 'vision').length, 4, '2 questions figées × 2 passages')
    assert.equal(stopped.filter((t) => t.type === 'code').length, 1)
    assert.ok(traces1.some((t) => t.type === 'vision' && !t.ok && !t.timeout), 'des réponses fausses existent')
    assert.match(run1.out, /5 test\(s\) arrêté\(s\) par le délai maximal/)
    // Garde-fou : 3 délais de suite au rejeu, le 4e cas du même modèle n'est pas tenté (2 h chacun en vrai).
    assert.equal(traces1.filter((t) => t.type === 'vision' && t.replay).length, 3)
    assert.match(run1.out, /non rejoué : 3 délais de suite au rejeu/)
    assert.equal(traces1.filter((t) => t.type === 'code' && t.replay).length, 1, 'un autre modèle repart de zéro')

    // 2e lancement : le modèle répond. Seuls les 5 cas encore en délai sont rejoués.
    const second = await startFakeOllama({ installed: ['gemma4:e4b', 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'], answer })
    try {
      const { code, out } = await runScript(env(second.host))
      assert.equal(code, 0, out)
      assert.match(out, /5 test\(s\) arrêté\(s\) par le délai maximal/)
      // Étape 531 : la réponse VIDE du code est redemandée une fois sans réflexion, comme chatWithOllama : 4 + 2.
      assert.equal(second.requests.length, 6, out)
      assert.equal(second.requests.filter((r) => userPrompt(r).includes(codePrompt)).map((r) => r.think ?? false).join(','), 'high,false')
      assert.ok(second.requests.every((r) => frozen(r.model, userPrompt(r))), 'jamais l’horloge (fausse) ni les réponses vides')
      const replayed = readTraces().slice(traces1.length).filter((t) => t.type === 'vision' || t.type === 'code')
      assert.equal(replayed.length, 5)
      assert.ok(replayed.every((t) => t.replay && !t.timeout))
      const vision = replayed.filter((t) => t.type === 'vision')
      assert.ok(vision.every((t) => t.ok && t.kind === 'lecture'), JSON.stringify(vision))
      assert.deepEqual(vision.map((t) => `${t.file}|${t.pass}`).sort(), stopped.filter((t) => t.type === 'vision').map((t) => `${t.file}|${t.pass}`).sort())
      const codeRow = replayed.find((t) => t.type === 'code')
      assert.equal(codeRow.id, CODE_TEST_CASES[0].id)
      assert.equal(codeRow.ok, false, 'rejoué et jugé normalement (ici : pas de HTML)')
    } finally {
      second.server.close()
    }
    // 3e lancement : plus aucun délai, plus rien à rejouer.
    const third = await startFakeOllama({ installed: ['gemma4:e4b', 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'], answer })
    try {
      const { code, out } = await runScript(env(third.host))
      assert.equal(code, 0, out)
      assert.equal(third.requests.length, 0, out)
    } finally {
      third.server.close()
    }
  } finally {
    first.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Campagne de Léo, 05/10/2026 : la VÉRIFICATION a planté (bug du test) sur deux applications pourtant justes. Au
// rejeu, c'est le code DÉJÀ écrit qui est revérifié — en régénérer un autre ne serait plus le même test.
test('rejeu : un code dont seule la vérification a planté est revérifié tel quel, sans regénération', { timeout: 240000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const env = (host) => ({
    OLLAMA_HOST: host,
    JARIS_RESULTS_PATH: join(dir, 'r.md'),
    JARIS_ANALYSIS_SCOPE: 'code',
    JARIS_RETEST_ALL: '1',
    JARIS_RESUME: '1',
    JARIS_ONLY_MODELS: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  })
  const html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><input id="t"><button id="a">Ajouter</button><ul id="l"></ul><script>' +
    "a.onclick=()=>{const li=document.createElement('li');li.textContent=t.value;const d=document.createElement('button');d.textContent='Supprimer';d.onclick=()=>li.remove();li.appendChild(d);l.appendChild(li);t.value=''}" +
    '</script></body></html>'
  const first = await startFakeOllama({ installed: ['hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'], answer: () => ({ content: '' }) })
  try {
    const run1 = await runScript(env(first.host))
    assert.equal(run1.code, 0, run1.out)
  } finally {
    first.server.close()
  }
  const tracesPath = join(dir, 'r.traces.jsonl')
  // La ligne telle que la campagne l'a écrite : application écrite, vérification plantée.
  appendFileSync(tracesPath, JSON.stringify({ type: 'code', model: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M', id: 'liste-taches', ok: false, reason: "erreur : Cannot read properties of undefined (reading 'map')", timeout: false, skipped: false, steps: [], ms: 1234, html }) + '\n')
  // Le modèle n'est plus installé (supprimé après le test) : il ne doit PAS être retéléchargé pour revérifier.
  const second = await startFakeOllama({ installed: [], answer: () => ({ content: '' }) })
  try {
    const { code, out } = await runScript(env(second.host))
    assert.equal(code, 0, out)
    assert.equal(second.requests.length, 0, 'aucune nouvelle génération')
    assert.deepEqual(second.pulled, [], 'aucun téléchargement pour revérifier un code déjà écrit')
    // Suivi en direct de Jaris : le rejeu se voit (avant, l'écran restait figé).
    assert.match(out, /##MODEL_TESTING## hf\.co\/IFM\/K2-Horizon-7B-GGUF:Q4_K_M/)
    assert.match(out, /##REPLAY_DONE## hf\.co\/IFM\/K2-Horizon-7B-GGUF:Q4_K_M 1/)
    const row = readFileSync(tracesPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1)
    assert.equal(row.type, 'code')
    assert.ok(row.replay && row.recheck)
    assert.equal(row.ok, true, row.reason)
    assert.equal(row.html, html, 'le même code')
    assert.ok(row.steps.some((s) => /bouton « Supprimer » trouvé/.test(s)), row.steps.join(' / '))
  } finally {
    second.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('vision : une réponse coupée faute de place le dit, en lecture comme en visée', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({
    installed: ['gemma4:e4b'],
    answer: (_m, prompt) =>
      prompt.startsWith("Quelle heure affiche l'horloge") || prompt.startsWith('Objectif : Ouvre le message de Julie.') ? 'length' : { content: '?' }
  })
  try {
    const resultsPath = join(dir, 'r.md')
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: resultsPath,
      JARIS_ANALYSIS_SCOPE: 'vision',
      JARIS_RETEST_ALL: '1',
      JARIS_ONLY_MODELS: 'gemma4:e4b'
    })
    assert.equal(code, 0, out)
    const results = readFileSync(resultsPath, 'utf8')
    assert.match(results, /- RATÉ 2\/2 « Quelle heure affiche l'horloge[^»]*» — obtenu : « réponse vide » — réponse coupée : fenêtre de contexte pleine/)
    assert.match(results, /visée ouvrir-notification[^\n]*obtenu : action que Jaris ne peut pas exécuter : « réponse vide » — réponse coupée : fenêtre de contexte pleine/)
    // Une réponse simplement fausse, elle, ne prétend pas avoir été coupée.
    assert.doesNotMatch(results, /« Combien d'œufs[^\n]*réponse coupée/)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 528 (Léo : « il a pas faux, c'est juste coupé ») : comme Jaris (runModelStep, codeGenerator.ts), une réponse de
// code coupée (fenêtre pleine pendant la réflexion) a UN nouvel essai, fenêtre doublée ; et une application coupée
// écrite avant ce nouvel essai est refaite (régénérée, pas revérifiée) au rejeu.
const COUNTER_APP =
  '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>' +
  "<script>let n=0;const s=()=>document.getElementById('n').textContent=n;p.onclick=()=>{n++;s()};z.onclick=()=>{n=0;s()}</script></body></html>"

test('étape 528 : réponse de code coupée = un nouvel essai avec la fenêtre doublée, comme Jaris', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  const testCase = CODE_TEST_CASES[0]
  let calls = 0
  const fake = await startFakeOllama({
    installed: [model],
    // 1er appel : la réflexion remplit la fenêtre ; le nouvel essai, lui, écrit l'application.
    answer: (_m, prompt) => (prompt.includes(testCase.prompt) ? (calls++ === 0 ? 'length' : { content: `\`\`\`html\n${COUNTER_APP}\n\`\`\`` }) : '')
  })
  try {
    const { code, out } = await runScript({
      OLLAMA_HOST: fake.host,
      JARIS_RESULTS_PATH: join(dir, 'r.md'),
      JARIS_ANALYSIS_SCOPE: 'code',
      JARIS_ONLY_MODELS: model,
      JARIS_RETEST_ALL: '1'
    })
    assert.equal(code, 0, out)
    const asked = fake.requests.filter((r) => r.messages.at(-1).content.includes(testCase.prompt)).map((r) => r.options?.num_ctx)
    assert.equal(JSON.stringify(asked), JSON.stringify([16384, 32768]), 'même fenêtre que Jaris, puis le double')
    const row = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((t) => t.type === 'code' && t.id === testCase.id)
    assert.equal(row.ok, true, row.reason)
    assert.equal(row.ctxRetry, 3)
    assert.equal(row.numCtx, 32768)
    assert.ok(row.firstCut, 'le premier essai coupé reste écrit')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('étape 528 : une application coupée AVANT le nouvel essai est régénérée au rejeu (une fois), pas revérifiée', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  const testCase = CODE_TEST_CASES[0]
  writeFileSync(
    join(dir, 'r.traces.jsonl'),
    [
      { type: 'campagne', versions: { conversation: CONVERSATION_TEST_VERSION, code: CODE_TEST_VERSION } },
      { type: 'code', model, id: testCase.id, ok: false, html: '<!DOCTYPE html><html><body><p>coupé', meta: { done_reason: 'length' }, reason: 'champ introuvable — réponse coupée : fenêtre de contexte pleine' }
    ].map((row) => JSON.stringify(row)).join('\n') + '\n'
  )
  const fake = await startFakeOllama({ installed: [model], answer: (_m, prompt) => ({ content: prompt.includes(testCase.prompt) ? `\`\`\`html\n${COUNTER_APP}\n\`\`\`` : '' }) })
  try {
    const run = () => runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'r.md'), JARIS_ANALYSIS_SCOPE: 'code', JARIS_ONLY_MODELS: model, JARIS_RESUME: '1' })
    const first = await run()
    assert.equal(first.code, 0, first.out)
    assert.equal(fake.requests.length, 1, 'régénérée par le modèle (pas l’ancien code revérifié)')
    const rows = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'code')
    assert.ok(rows.at(-1).replay && rows.at(-1).ok && rows.at(-1).ctxRetry === 3, JSON.stringify(rows.at(-1).reason))
    // Refaite une fois : un nouveau lancement ne la refait plus.
    await run()
    assert.equal(fake.requests.length, 1, 'jamais refaite deux fois')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('étape 532 : une page commencée puis coupée est CONTINUÉE (fenêtre plus grande, sa partie écrite renvoyée), comme Jaris', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  const testCase = CODE_TEST_CASES[0]
  const fake = await startFakeOllama({ installed: [model], answer: (_m, prompt) => (prompt.includes(testCase.prompt) ? { content: '```html\n<!DOCTYPE html><html><body><div id="n">0' } : '') })
  // Le faux Ollama répond « stop » : on force « length » pour cette réponse commencée.
  const original = fake.server.listeners('request')[0]
  fake.server.removeAllListeners('request')
  fake.server.on('request', (req, res) => {
    const end = res.end.bind(res)
    res.end = (chunk, ...rest) => end(typeof chunk === 'string' && chunk.includes('"done_reason":"stop"') && chunk.includes('<div id=\\"n\\">0') ? chunk.replace('"done_reason":"stop"', '"done_reason":"length"') : chunk, ...rest)
    original(req, res)
  })
  try {
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'r.md'), JARIS_ANALYSIS_SCOPE: 'code', JARIS_ONLY_MODELS: model, JARIS_RETEST_ALL: '1' })
    assert.equal(code, 0, out)
    const mine = fake.requests.filter((r) => r.messages.some((m) => m.role === 'user' && m.content.includes(testCase.prompt)))
    // Coupée à chaque fois ici (faux Ollama) : 2 suites au plus, fenêtre doublée, partie écrite en dernier message.
    assert.equal(JSON.stringify(mine.map((r) => r.options?.num_ctx)), JSON.stringify([16384, 32768, 65536]))
    assert.equal(JSON.stringify(mine.map((r) => r.messages.at(-1).role)), JSON.stringify(['user', 'assistant', 'assistant']))
    assert.equal(mine[1].messages.at(-1).content, '```html\n<!DOCTYPE html><html><body><div id="n">0', 'la partie déjà écrite, telle quelle')
    const row = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((t) => t.type === 'code' && t.id === testCase.id)
    assert.equal(row.numCtx, 65536)
    assert.match(row.response.content, /^```html\n<!DOCTYPE html><html><body><div id="n">0```html/, 'la suite est ajoutée à la partie écrite')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// Étape 531 (relecture « le test fait-il exactement comme Jaris ? ») : les copies de la logique d'appel de Jaris.
test('étape 531 : fenêtre automatique, limite et règles du code — copies identiques à ollama.ts et codeGenerator.ts', () => {
  const script = readFileSync(new URL('./benchmark-models.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const ollama = readFileSync(new URL('../electron/services/ollama.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const code = readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const value = (source, name) => source.match(new RegExp(`const ${name}(?:: [^=\\n]+)? = ([^\\n]+)`))?.[1]?.trim()
  // Étape 532 : CONTINUE_MAX et CONTINUE_MAX_CTX (suite d'une réponse coupée) aussi.
  for (const name of ['AUTO_CONTEXT_STEPS', 'AUTO_REPLY_RESERVE', 'AUTO_CHARS_PER_TOKEN', 'AUTO_STICKY_MS', 'CONTINUE_MAX', 'CONTINUE_MAX_CTX']) {
    assert.ok(value(script, name), name)
    assert.equal(value(script, name), value(ollama, name), name)
  }
  for (const [mine, theirs] of [['CODE_NUM_CTX', 'CODE_NUM_CTX_MIN'], ['CODE_NUM_CTX_MAX', 'CODE_NUM_CTX_MAX'], ['CODE_CHARS_PER_TOKEN', 'CODE_CHARS_PER_TOKEN'], ['CODE_THINKING_RESERVE_TOKENS', 'CODE_THINKING_RESERVE_TOKENS'], ['CODE_NUM_CTX_GRANULARITY', 'CODE_NUM_CTX_GRANULARITY'], ['NEW_APP_EXPECTED_CHARS', 'NEW_APP_EXPECTED_CHARS']]) {
    assert.ok(value(script, mine), mine)
    assert.equal(value(script, mine), value(code, theirs), mine)
  }
  // Limite de longueur et estimation de la demande, comme requestChatWith / estimateRequestTokens.
  assert.match(ollama, /num_predict: \(options as \{ num_predict\?: number \}\)\.num_predict \?\? numCtx/)
  assert.match(script, /num_predict: options\.num_predict \?\? numCtx/)
  // Les 13 règles du mode Code, au mot près, et la relance « ce n'est pas un fichier HTML ».
  const rules = (source, name) => {
    const start = source.indexOf(`const ${name} = [`)
    return eval(`(${source.slice(source.indexOf('[', start), source.indexOf('\n]\n', start) + 2)})`)
  }
  assert.equal(JSON.stringify(rules(script, 'CODE_APP_RULES')), JSON.stringify(rules(code, 'APP_RULES')))
  const retryText = (source) => source.match(/"Ta réponse n'est PAS un fichier HTML"[\s\S]*?pour cette demande précise\."/)?.[0].replace(/\s+/g, ' ')
  assert.ok(retryText(script))
  assert.equal(retryText(script), retryText(code))
})

test('étape 531 : une réponse de code qui n’est PAS une page web a UNE relance avec la consigne corrective de Jaris', { timeout: 120000, skip: BROWSER ? false : 'aucun navigateur ici (le test de code en a besoin)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
  const testCase = CODE_TEST_CASES[0]
  let calls = 0
  const fake = await startFakeOllama({
    installed: [model],
    answer: (_m, prompt) => (prompt.includes(testCase.prompt) || prompt.startsWith('Ta réponse') ? { content: calls++ === 0 ? '```python\nprint(0)\n```' : `\`\`\`html\n${COUNTER_APP}\n\`\`\`` } : '')
  })
  try {
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'r.md'), JARIS_ANALYSIS_SCOPE: 'code', JARIS_ONLY_MODELS: model, JARIS_RETEST_ALL: '1' })
    assert.equal(code, 0, out)
    const mine = fake.requests.filter((r) => r.messages.some((m) => m.role === 'user' && m.content.includes(testCase.prompt)))
    assert.equal(mine.length, 2)
    assert.equal(mine[1].messages.at(-2).content, '```python\nprint(0)\n```', 'la première réponse est montrée au modèle')
    assert.match(mine[1].messages.at(-1).content, /^Ta réponse n'est PAS un fichier HTML \(tu as répondu en python\)\. Cette application doit tourner dans un NAVIGATEUR WEB/)
    assert.equal(mine[1].think, 'high')
    assert.ok(mine.every((r) => r.options.num_predict === r.options.num_ctx), 'la limite de Jaris')
    const row = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((t) => t.type === 'code' && t.id === testCase.id)
    assert.equal(row.ok, true, row.reason)
    assert.equal(row.wrongLanguageRetry, true)
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('étape 531 : lecture d’écran — la réflexion fuitée est retirée avant d’être jugée, comme describeImage', { timeout: 240000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const fake = await startFakeOllama({
    installed: ['gemma4:e4b'],
    // La réflexion cite un MAUVAIS nombre ; la vraie réponse, après « </think> », est juste.
    answer: (_m, prompt) => ({ content: prompt.startsWith("Combien d'œufs") ? 'Je compte… peut-être 4 ?</think>6' : 'je ne sais pas' })
  })
  try {
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'r.md'), JARIS_ANALYSIS_SCOPE: 'vision', JARIS_RETEST_ALL: '1', JARIS_ONLY_MODELS: 'gemma4:e4b' })
    assert.equal(code, 0, out)
    const eggs = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'vision' && /Combien d'œufs/.test(t.prompt ?? ''))
    assert.ok(eggs.length >= 1)
    assert.ok(eggs.every((t) => t.ok), JSON.stringify(eggs.map((t) => t.reason)))
    const reading = fake.requests.filter((r) => !r.messages[1].content.startsWith('Objectif : '))
    assert.ok(reading.every((r) => r.think === false && r.options.num_predict === r.options.num_ctx), 'sans réflexion, avec la limite de Jaris')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('étape 531 : questions — vide et coupée : un essai au palier suivant puis échec ; commencée puis coupée : continuée puis jugée, comme Jaris', { timeout: 240000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-bench-'))
  const model = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
  const [emptyCase, partialCase] = [TEST_CASES[0].prompt, TEST_CASES[1].prompt]
  const real = withoutRemeasure(readFileSync(new URL('./verified-tool-scores.md', import.meta.url), 'utf8'))
  writeFileSync(join(dir, 'scores.md'), real.replace(/(## À remesurer[^\n]*\n[\s\S]*?\|---\|---\|\r?\n)/, `$1| ${model} | exemple |\n`))
  const fake = await startFakeOllama({
    installed: [model],
    answer: (_m, prompt) => (prompt === emptyCase ? 'length' : prompt === partialCase ? { content: 'Je ne peux pas' } : null)
  })
  // Le faux Ollama dit « stop » : la réponse commencée est coupée par la fenêtre (« length »).
  const original = fake.server.listeners('request')[0]
  fake.server.removeAllListeners('request')
  fake.server.on('request', (req, res) => {
    const end = res.end.bind(res)
    res.end = (chunk, ...rest) => end(typeof chunk === 'string' && chunk.includes('"content":"Je ne peux pas"') ? chunk.replace('"done_reason":"stop"', '"done_reason":"length"') : chunk, ...rest)
    original(req, res)
  })
  try {
    const { code, out } = await runScript({ OLLAMA_HOST: fake.host, JARIS_RESULTS_PATH: join(dir, 'r.md'), JARIS_ONLY_MODELS: model, JARIS_ANALYSIS_SCOPE: 'medium', JARIS_VERIFIED_SCORES_PATH: join(dir, 'scores.md') })
    assert.equal(code, 0, out)
    const asked = (text) => fake.requests.filter((r) => withoutDateTimeNote(r.messages.findLast((m) => m.role === 'user').content) === text)
    // Vide et coupée : 16 384, puis le palier suivant (32 768), au premier passage ; ensuite le modèle garde 32 768 (5 min).
    const first = asked(emptyCase).slice(0, 2).map((r) => r.options.num_ctx)
    assert.equal(JSON.stringify(first), JSON.stringify([16384, 32768]), JSON.stringify(asked(emptyCase).map((r) => r.options.num_ctx)))
    const rows = readFileSync(join(dir, 'r.traces.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.type === 'question')
    assert.ok(rows.filter((t) => t.index === 0).every((t) => /réponse coupée/.test(t.reason ?? '')), 'vide et coupée : échec')
    assert.ok(rows.filter((t) => t.index === 1).every((t) => !/^erreur/.test(t.reason ?? '') && /^Je ne peux pas/.test(t.response?.content ?? '')), 'commencée puis coupée : jugée comme une réponse')
    // Étape 532 : et d'abord CONTINUÉE, sa partie écrite renvoyée comme début de la réponse du modèle.
    const continued = asked(partialCase).find((r) => r.messages.at(-1).role === 'assistant')
    assert.equal(continued?.messages.at(-1).content, 'Je ne peux pas')
  } finally {
    fake.server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
