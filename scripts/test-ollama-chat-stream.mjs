import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 346 — « réponse très longue : au bout de 10 minutes, Jaris dit à tort qu'Ollama n'est pas lancé ». Sans flux,
 * Ollama ne répond qu'à la fin ; Node coupe une réponse muette au bout de 5 minutes, et le second essai « sans
 * réflexion » refaisait attendre 5 minutes. Toute erreur de connexion devenait « Ollama n'est pas lancé ».
 */
const calls = []
let respond = async () => new Response('{}', { status: 200 })
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null, dispatcher: init.dispatcher })
  return respond(String(url), init)
}
test.after(() => {
  globalThis.fetch = realFetch
})

const ollama = loadTsModule('electron/services/ollama.ts', {
  '../config': { config: { ollama: { host: 'http://ollama.test', model: 'modele-defaut', numCtx: 8192 } } },
  '../../shared/effort': { parseModelThinking: () => null },
  './systemResources': { DISK_SAFETY_MARGIN_GB: 5, detectFreeDiskGb: async () => null, getDownloadBudgetGb: async () => null },
  './huggingFaceImport': { importHuggingFaceModel: async () => undefined }
})

const ndjson = (lines, { trailingNewline = true } = {}) => lines.map((line) => JSON.stringify(line)).join('\n') + (trailingNewline ? '\n' : '')
const chats = () => calls.filter((call) => call.url.endsWith('/api/chat'))
const noShow = (url) => url.endsWith('/api/show') && new Response('{}', { status: 200 })

test('voix et mémoire (aucun relais) : demandé en flux, réponse entière et réflexion jointe comme avant', async () => {
  calls.length = 0
  respond = async (url) =>
    noShow(url) ||
    new Response(
      ndjson([
        { message: { role: 'assistant', content: '', thinking: 'Je réfléchis' } },
        { message: { role: 'assistant', content: 'Bon' } },
        { message: { role: 'assistant', content: 'jour.' } },
        { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 3 }
      ]),
      { status: 200 }
    )
  const message = await ollama.chatWithOllama([{ role: 'user', content: 'salut' }], undefined, 'qwen3.5:4b', 'low')
  assert.equal(chats()[0].body.stream, true, 'toujours en flux : la connexion n’est jamais muette')
  assert.equal(message.content, 'Bonjour.')
  assert.equal(message.thinking, 'Je réfléchis', 'la réflexion reste jointe (canal voix, étape 233)')
})

test('une dernière ligne sans retour à la ligne n’est jamais perdue', async () => {
  respond = async (url) => noShow(url) || new Response(ndjson([{ message: { role: 'assistant', content: 'ok' }, done: true }], { trailingNewline: false }), { status: 200 })
  assert.equal((await ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'qwen3.5:4b', 'low')).content, 'ok')
})

const fetchFailure = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) })

test('délai dépassé : « trop lent sur ce PC », jamais « pas lancé », et pas de second essai qui refait attendre', async () => {
  calls.length = 0
  respond = async (url) => {
    if (url.endsWith('/api/show')) return new Response('{}', { status: 200 })
    throw fetchFailure('UND_ERR_HEADERS_TIMEOUT')
  }
  await assert.rejects(ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'qwen3.5:4b', 'low'), (err) => {
    assert.equal(err.name, 'OllamaTooSlowError')
    assert.match(err.message, /trop longtemps/)
    assert.doesNotMatch(err.message, /pas lancé/)
    return true
  })
  assert.equal(chats().length, 1, 'aucun second essai « sans réflexion » après un délai')
})

test('rien n’écoute : « pas lancé » ; connexion coupée en route : le dit, sans prétendre qu’Ollama est arrêté', async () => {
  respond = async (url) => {
    if (url.endsWith('/api/show')) return new Response('{}', { status: 200 })
    throw fetchFailure('ECONNREFUSED')
  }
  await assert.rejects(ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'm', 'low'), /pas lancé/)

  respond = async (url) => {
    if (url.endsWith('/api/show')) return new Response('{}', { status: 200 })
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ message: { role: 'assistant', content: 'Début' } })}\n`))
        controller.error(Object.assign(new TypeError('terminated'), { cause: { code: 'UND_ERR_SOCKET' } }))
      }
    })
    return new Response(body, { status: 200 })
  }
  await assert.rejects(ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'm', 'low'), (err) => {
    assert.match(err.message, /coupée en pleine réponse/)
    assert.doesNotMatch(err.message, /pas lancé/)
    return true
  })
})

test('une annulation demandée repart telle quelle', async () => {
  const controller = new AbortController()
  respond = async (url, init) => {
    if (url.endsWith('/api/show')) return new Response('{}', { status: 200 })
    controller.abort()
    init.signal.throwIfAborted()
    return new Response('{}')
  }
  await assert.rejects(ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'm', 'low', controller.signal), { name: 'AbortError' })
})

test('étape 389 : le dispatcher sans limite d’attente des en-têtes part avec chaque demande au modèle', async () => {
  const dispatcher = { nom: 'agent-sans-limite' }
  ollama.setChatDispatcher(dispatcher)
  try {
    calls.length = 0
    respond = async (url) => noShow(url) || new Response(ndjson([{ message: { role: 'assistant', content: 'ok' }, done: true }]), { status: 200 })
    await ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'qwen3.5:4b', 'low')
    assert.equal(chats()[0].dispatcher, dispatcher, 'sinon Node abandonne au bout de 5 minutes une demande qui attend son tour')
  } finally {
    ollama.setChatDispatcher(undefined)
  }
})

test('étape 389 : main.ts branche un Agent d’undici dont l’attente des en-têtes dépasse 5 minutes', async () => {
  const { readFileSync } = await import('node:fs')
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  assert.match(main, /import \{ Agent as UndiciAgent \} from 'undici'/)
  const set = main.match(/setChatDispatcher\(new UndiciAgent\(\{ headersTimeout: ([\d_ *]+) \}\)\)/)
  assert.ok(set, 'dispatcher branché au démarrage')
  assert.ok(Function(`return ${set[1].replace(/_/g, '')}`)() > 5 * 60_000)
})

// Étape 530 (relecture du test des modèles) : en flux, Ollama envoie chaque appel d'outil dans le fragment où il se
// termine (server/routes.go) ; sans flux, il les additionne. Jaris gardait seulement ceux du DERNIER fragment.
test('plusieurs appels d’outil en flux, chacun dans son fragment : tous gardés, dans l’ordre', async () => {
  respond = async (url) =>
    noShow(url) ||
    new Response(
      ndjson([
        { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'open_app', arguments: { app: 'Spotify' } } }] } },
        { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'media_control', arguments: { action: 'volume_up' } } }] } },
        { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 3 }
      ]),
      { status: 200 }
    )
  const message = await ollama.chatWithOllama([{ role: 'user', content: 'Lance Spotify et monte le son.' }], [{ type: 'function', function: { name: 'open_app' } }], 'qwen3.5:4b', 'low')
  assert.equal(JSON.stringify(message.tool_calls.map((c) => c.function.name)), JSON.stringify(['open_app', 'media_control']))
})

// Étape 532 (Léo : « pour un modèle qui a commencé, tu ne fais rien… même pour le code, il doit terminer ») : une
// réponse COMMENCÉE puis coupée par la fenêtre est CONTINUÉE — sa partie écrite renvoyée comme début de la réponse du
// modèle (dernier message « assistant »), fenêtre plus grande, et la suite relayée à l'écran à la suite.
test('réponse commencée puis coupée par la fenêtre : continuée avec une fenêtre plus grande, affichée à la suite', async () => {
  calls.length = 0
  let n = 0
  respond = async (url) =>
    noShow(url) ||
    new Response(
      n++ === 0
        ? ndjson([{ message: { role: 'assistant', content: 'Bon' } }, { message: { role: 'assistant', content: '' }, done: true, done_reason: 'length', eval_count: 3 }])
        : ndjson([{ message: { role: 'assistant', content: 'jour.' } }, { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 3 }]),
      { status: 200 }
    )
  let shown = ''
  const message = await ollama.chatWithOllama([{ role: 'user', content: 'salut' }], undefined, 'qwen3.5:4b', 'low', undefined, 4096, (d) => (shown += d))
  assert.equal(message.content, 'Bonjour.')
  assert.equal(shown, 'Bonjour.', 'la suite s’affiche à la suite, sans rien répéter')
  const [first, second] = chats()
  assert.equal(JSON.stringify([first.body.options.num_ctx, second.body.options.num_ctx]), JSON.stringify([4096, 8192]), 'fenêtre doublée')
  assert.deepEqual(second.body.messages.at(-1), { role: 'assistant', content: 'Bon' }, 'la partie écrite, comme début de la réponse')
  assert.equal(chats().length, 2)
})

test('réponse coupée encore et encore : au plus 2 suites, puis la réponse telle qu’elle est (jamais une erreur)', async () => {
  calls.length = 0
  respond = async (url) =>
    noShow(url) || new Response(ndjson([{ message: { role: 'assistant', content: 'a' } }, { message: { role: 'assistant', content: '' }, done: true, done_reason: 'length' }]), { status: 200 })
  const message = await ollama.chatWithOllama([{ role: 'user', content: 'x' }], undefined, 'qwen3.5:4b', 'low', undefined, 4096)
  assert.equal(message.content, 'aaa')
  assert.equal(chats().length, 3)
})

// Étape 605 (Léo, à la voix avec Muse Glimmer 1.5) : « Ollama a répondu 500 : glimmer: tool message has no name or
// call ID » juste après l'ouverture de la Calculatrice. Reproduit avec Ollama 0.40.25 : `tool_name` suffit.
test('étape 605 : chaque résultat d’outil part avec le nom de son outil (exigé par Muse Glimmer 1.5)', async () => {
  calls.length = 0
  respond = async (url) => noShow(url) || new Response(ndjson([{ message: { role: 'assistant', content: 'ok' }, done: true }]), { status: 200 })
  const call = (name) => ({ function: { name, arguments: {} } })
  const messages = [
    { role: 'user', content: 'ouvre la calculatrice puis cherche la météo' },
    { role: 'assistant', content: '', tool_calls: [call('open_app'), call('search_web')] },
    { role: 'tool', content: 'Calculatrice a été lancé.' },
    { role: 'tool', content: 'Beau temps.' },
    { role: 'assistant', content: '', tool_calls: [call('read_web_page')] },
    { role: 'tool', content: 'Page lue.' }
  ]
  await ollama.chatWithOllama(messages, undefined, 'muse-glimmer-1.5:30b-q4_K', 'low')
  const sent = chats()[0].body.messages
  assert.deepEqual(sent.filter((m) => m.role === 'tool').map((m) => m.tool_name), ['open_app', 'search_web', 'read_web_page'])
  // Le reste part tel quel, et la liste de l'appelant n'est pas modifiée (elle est rejouée au tour suivant).
  assert.deepEqual(sent.map((m) => m.content), messages.map((m) => m.content))
  assert.equal(messages.some((m) => 'tool_name' in m), false)
})

test('étape 605 : nameToolMessages — un nom déjà posé est gardé, rien à nommer = la même liste', () => {
  const call = (name) => ({ function: { name, arguments: {} } })
  const plain = [{ role: 'user', content: 'salut' }, { role: 'assistant', content: 'bonjour' }]
  assert.equal(ollama.nameToolMessages(plain), plain)
  const named = ollama.nameToolMessages([
    { role: 'assistant', content: '', tool_calls: [call('a'), call('b')] },
    { role: 'tool', content: '1', tool_name: 'a' },
    { role: 'tool', content: '2' },
    // Plus de résultats que d'appels : le dernier outil connu, jamais un message sans nom (refusé par le modèle).
    { role: 'tool', content: '3' }
  ])
  assert.deepEqual(named.filter((m) => m.role === 'tool').map((m) => m.tool_name), ['a', 'b', 'b'])
})
