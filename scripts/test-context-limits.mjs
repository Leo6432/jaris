import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import { i18nModule } from './i18n-test-module.mjs'

/**
 * Étape 608 (Léo : « ça se passe quoi si le contexte est au max ? », puis « ajoute les deux ») : par défaut, Ollama coupe
 * en silence le début d'une demande trop longue et répond quand même (vu avec un vrai Ollama 0.40.25). Ici : la demande
 * part avec `truncate: false`, la fenêtre s'agrandit d'après le compte exact, et l'utilisateur est prévenu quand le
 * modèle ne peut vraiment pas tout lire, ou quand sa réponse reste coupée.
 */
const chats = []
let respond = () => new Response('{}', { status: 200 })
let modelMax = 262144
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  if (String(url).endsWith('/api/show')) return new Response(JSON.stringify({ model_info: { 'test.context_length': modelMax } }), { status: 200 })
  const body = JSON.parse(init.body)
  chats.push(body)
  return respond(body)
}
test.after(() => {
  globalThis.fetch = realFetch
})

const loadOllama = () =>
  loadTsModule('electron/services/ollama.ts', {
    '../config': { config: { ollama: { host: 'http://ollama.test', model: 'm', numCtx: 8192 } } },
    '../../shared/effort': { parseModelThinking: () => null },
    './systemResources': { DISK_SAFETY_MARGIN_GB: 5, detectFreeDiskGb: async () => null, getDownloadBudgetGb: async () => null },
    './huggingFaceImport': { importHuggingFaceModel: async () => undefined }
  })

/** Un faux Ollama qui compte vraiment : 1 token pour `chars` caractères ; refuse ou coupe comme le vrai. */
const ollamaCounting = (chars, { reply = 'ok', done = 'stop' } = {}) => (body) => {
  const tokens = Math.ceil(body.messages.reduce((n, m) => n + m.content.length, 0) / chars)
  if (tokens >= body.options.num_ctx && body.truncate === false) {
    return new Response(JSON.stringify({ error: `request (${tokens} tokens) exceeds the available context size (${body.options.num_ctx} tokens), try increasing it` }), { status: 400 })
  }
  return new Response(`${JSON.stringify({ message: { role: 'assistant', content: reply }, done: true, done_reason: done, eval_count: 3 })}\n`, { status: 200 })
}

async function ask(messages, { numCtx } = {}) {
  chats.length = 0
  const notices = []
  const ollama = loadOllama()
  const run = ollama.chatWithOllama(messages, undefined, 'm', 'low', undefined, numCtx, undefined, undefined, (metrics) => {
    if (metrics.notice) notices.push(metrics.notice)
  })
  const [message, error] = await run.then((m) => [m, null], (e) => [null, e])
  return { message, error, notices, sent: chats.map((body) => [body.options.num_ctx, body.truncate]) }
}

test('chaque modèle du catalogue a son contexte maximal, écrit comme on l’écrit partout (1M, 256k, 500k, 128k)', () => {
  const source = readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8')
  const catalogue = [...new Set([...source.matchAll(/\{ model: '([^']+)', vramGb/g)].map((m) => m[1]))]
  assert.ok(catalogue.length >= 20, `${catalogue.length} modèles lus`)
  const { MODEL_CONTEXT_TOKENS, formatContext } = loadTsModule('shared/modelContexts.ts')
  assert.deepEqual(catalogue.filter((model) => !MODEL_CONTEXT_TOKENS[model]), [], 'modèles sans contexte')
  assert.deepEqual(Object.keys(MODEL_CONTEXT_TOKENS).filter((model) => !catalogue.includes(model)), [], 'modèles retirés du catalogue')
  assert.deepEqual([1048576, 524288, 500000, 262144, 131072, 128000].map(formatContext), ['1M', '512k', '500k', '256k', '128k', '128k'])
})

test('estimation trop courte (japonais) : refusée par Ollama, renvoyée avec la bonne fenêtre, sans rien dire', async () => {
  modelMax = 262144
  // 18 000 caractères à 1 token chacun : l'estimation (2,5 caractères par token) tient dans 16 384, pas le vrai texte.
  respond = ollamaCounting(1)
  const { message, sent, notices } = await ask([{ role: 'user', content: 'あ'.repeat(18000) }])
  assert.equal(message.content, 'ok')
  assert.deepEqual(sent, [[16384, false], [32768, false]])
  assert.deepEqual(notices, [], 'tout a été lu : aucun avertissement')
})

test('texte plus long que tout ce que le modèle peut lire : dit clairement, avec sa taille et ce qui passe', async () => {
  modelMax = 32768
  respond = ollamaCounting(3)
  const { error, sent } = await ask([{ role: 'user', content: 'a'.repeat(300000) }])
  assert.equal(error?.name, 'PromptTooLongError')
  const text = error.message.replace(/\s/g, ' ')
  assert.match(text, /300 000 caractères/)
  // 32 768 tokens moins la place de répondre, à 3 caractères par token : environ 95 000, arrondi vers le bas.
  assert.match(text, /environ 9\d 000 en une fois/)
  assert.match(text, /plusieurs parties/)
  assert.equal(sent.length, 1, 'aucun nouvel essai inutile (ni sans réflexion)')
  assert.equal(sent.some(([, truncate]) => truncate !== false), false, 'jamais coupé en silence')
})

test('anciens messages trop longs, question courte : répond, et dit que le début n’a pas été relu', async () => {
  modelMax = 32768
  respond = ollamaCounting(3)
  const { message, sent, notices } = await ask([
    { role: 'system', content: 'Tu es Jaris.' },
    { role: 'user', content: 'a'.repeat(200000) },
    { role: 'assistant', content: 'Résumé.' },
    { role: 'user', content: 'Merci, et 2 et 2 ?' }
  ])
  assert.equal(message.content, 'ok')
  assert.deepEqual(notices, ['forgot'])
  assert.deepEqual(sent.at(-1), [32768, true], 'Ollama laisse les anciens messages de côté')
})

test('étape 609 : la fenêtre ne dépasse jamais ce que la mémoire du PC ou le réglage permet, et monte jusqu’à 1M sinon', async () => {
  modelMax = 1048576
  respond = ollamaCounting(3)
  const long = 'a'.repeat(1_200_000)
  const open = async (limit) => {
    chats.length = 0
    const ollama = loadOllama()
    if (limit) ollama.setContextLimitSource(async () => limit)
    let window
    await ollama.chatWithOllama([{ role: 'user', content: long }], undefined, 'm', 'low', undefined, undefined, undefined, undefined, (metrics) => (window = metrics.window)).catch(() => {})
    return { max: Math.max(...chats.map((body) => body.options.num_ctx)), window }
  }
  assert.equal((await open({ ceiling: 1048576, comfort: 65536, chosen: false })).max, 524288, '400 000 tokens : la taille juste au-dessus')
  assert.equal((await open({ ceiling: 1048576, comfort: 65536, chosen: false })).window, 524288, 'la fenêtre ouverte est donnée à la jauge')
  assert.equal((await open({ ceiling: 131072, comfort: 131072, chosen: true })).max, 131072)
  assert.equal((await open(null)).max, 262144, 'poids inconnu : la limite d’avant')
})

test('réponse encore coupée après deux suites : rendue, avec l’avertissement', async () => {
  modelMax = 262144
  respond = ollamaCounting(3, { reply: 'a', done: 'length' })
  const { message, notices } = await ask([{ role: 'user', content: 'raconte' }])
  assert.equal(message.content, 'aaa')
  assert.deepEqual(notices, ['cut'])
})

test('fenêtre fixée par l’appelant (mode Code) : le refus lui revient, et il demande plus grand comme pour une fenêtre pleine', async () => {
  modelMax = 262144
  respond = ollamaCounting(1)
  const { error, sent } = await ask([{ role: 'user', content: 'a'.repeat(20000) }], { numCtx: 16384 })
  assert.equal(error?.name, 'PromptTooLongError')
  assert.deepEqual(sent, [[16384, false]])
  const code = readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8')
  assert.match(code, /name === 'ContextFullError' \|\| name === 'PromptTooLongError'/)
})

test('plus aucun conseil vers le réglage « longueur de mémoire », retiré : le modèle trop lent propose un modèle plus léger', () => {
  const removed = { fr: /longueur de mémoire/, en: /memory length/, de: /Gedächtnislänge/, es: /longitud de memoria/, it: /lunghezza della memoria/ }
  for (const [language, pattern] of Object.entries(removed)) {
    const file = language === 'fr' ? '../shared/i18n/fr.ts' : `../shared/i18n/locales/${language}.json`
    const line = readFileSync(new URL(file, import.meta.url), 'utf8').split(/\r?\n/).find((l) => l.includes('"ollama.tooSlow"'))
    assert.doesNotMatch(line, pattern, language)
  }
  assert.match(i18nModule.t('ollama.tooSlow'), /modèle plus léger/)
})

test('étape 610 : mémoire refusée par Ollama — la taille du dessous, sans rien dire, et pas redemandée aussitôt', async () => {
  modelMax = 262144
  const refusing = (max) => (body) =>
    body.options.num_ctx > max
      ? new Response(JSON.stringify({ error: 'llama-server process has terminated: exit status 1: ggml_aligned_malloc: insufficient memory (attempted to allocate 22528.00 MB)' }), { status: 500 })
      : ollamaCounting(3)(body)
  const run = async (ollama, numCtx, content = 'bonjour') => {
    chats.length = 0
    const [message, error] = await ollama.chatWithOllama([{ role: 'user', content }], undefined, 'm', 'low', undefined, numCtx).then((m) => [m, null], (e) => [null, e])
    return { reply: message?.content, error, windows: chats.map((body) => body.options.num_ctx) }
  }
  respond = refusing(32768)
  const ollama = loadOllama()
  assert.deepEqual(await run(ollama, 131072), { reply: 'ok', error: null, windows: [131072, 65536, 32768] })
  assert.deepEqual((await run(ollama, 131072)).windows, [32768], 'directement la bonne taille ensuite')
  assert.deepEqual((await run(loadOllama(), undefined, 'a'.repeat(70000))).windows, [65536, 32768], 'fenêtre automatique aussi')
  const preloading = loadOllama()
  respond = refusing(32768)
  assert.equal(await preloading.preloadModel('m', 65536), false)
  assert.deepEqual((await run(preloading, 65536)).windows, [32768], 'préchargement refusé : retenu aussi')
  respond = refusing(0)
  const none = await run(loadOllama(), undefined)
  assert.equal(none.error?.name, 'MemoryRefusedError')
  assert.match(none.error.message, /^Pas assez de mémoire pour charger « m ».*ferme les jeux/)
  assert.deepEqual(none.windows, [16384], 'aucun essai de plus')
})

test('étape 610 : la mémoire libre n’est relue que si la fenêtre grandit', async () => {
  modelMax = 262144
  respond = ollamaCounting(3)
  const ollama = loadOllama()
  const asked = []
  ollama.setFreeMemorySource(async (_model, numCtx) => {
    asked.push(numCtx)
    return Math.min(numCtx, 65536)
  })
  const open = async (numCtx) => {
    chats.length = 0
    await ollama.chatWithOllama([{ role: 'user', content: 'bonjour' }], undefined, 'm', 'low', undefined, numCtx)
    return chats.at(-1).options.num_ctx
  }
  assert.equal(await open(16384), 16384)
  assert.deepEqual(asked, [], 'première taille : rien à vérifier')
  assert.equal(await open(131072), 65536)
  assert.equal(await open(65536), 65536)
  assert.deepEqual(asked, [131072], 'déjà chargé à cette taille : pas relue')
})
