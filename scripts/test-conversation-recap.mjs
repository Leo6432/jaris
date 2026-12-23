import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 606 : au Chat, seuls les 6 derniers échanges partaient au modèle — au 7e, ce que Léo avait dit au premier
 * n'existait plus pour lui. Le début passe maintenant dans un résumé, écrit après la réponse.
 */
const at = (minute) => new Date(Date.UTC(2026, 11, 21, 10, minute)).toISOString()
const entry = (i, reply = `réponse ${i}`) => ({ id: String(i), timestamp: at(i), transcript: `question ${i}`, reply })
const entries = (count) => Array.from({ length: count }, (_, i) => entry(i))

function load({ stored = [], recap = null, answer = () => 'Résumé écrit.' } = {}) {
  const calls = []
  const written = []
  const store = {
    getConversationHistory: async (limit) => stored.slice(-limit),
    getConversationEntries: async () => stored,
    getConversationRecap: async () => recap,
    setConversationRecap: async (id, value) => { written.push({ id, ...value }) }
  }
  const session = loadTsModule('electron/services/conversationSession.ts', { './conversationStore': store })
  const module = loadTsModule('electron/services/conversationRecap.ts', {
    '../config': { config: { ollama: { model: 'modele-par-defaut' } } },
    './ollama': {
      contextLimitOf: async () => null,
      preferLoadedModel: async (_candidates, preferred) => preferred,
      chatWithOllama: async (messages, tools, model, think, signal) => {
        calls.push({ messages, tools, model, think })
        return { role: 'assistant', content: await answer(signal) }
      }
    },
    './conversationStore': store,
    './modelChoice': { choiceTarget: () => null },
    './profileStore': { getProfile: async () => ({ name: 'Léo', models: { medium: 'granite4.2:8b' } }) },
    './assistant': { isToolFailureText: (text) => text.startsWith('ÉCHEC') },
    './conversationSession': session
  })
  return { ...module, session, calls, written }
}
const signal = () => new AbortController().signal

test('rien à résumer tant que les derniers échanges suffisent ; ensuite, un résumé tous les 4 échanges', () => {
  const { entriesToRecap } = load()
  for (let count = 0; count < 10; count++) assert.deepEqual(entriesToRecap(entries(count), null), [], `${count} échanges`)
  assert.deepEqual(entriesToRecap(entries(10), null).map((e) => e.id), ['0', '1', '2', '3'])
  const recap = { text: 'x', through: at(3) }
  assert.deepEqual(entriesToRecap(entries(13), recap), [], 'le résumé couvre déjà le début')
  assert.deepEqual(entriesToRecap(entries(14), recap).map((e) => e.id), ['4', '5', '6', '7'], 'seulement ce qui n’y est pas encore')
})

test('de longues réponses se résument sans attendre : la conversation doit tenir dans la fenêtre du modèle', () => {
  const { entriesToRecap } = load()
  const long = entries(7).map((e) => ({ ...e, reply: 'mot '.repeat(400) }))
  assert.deepEqual(entriesToRecap(long, null).map((e) => e.id), ['0'])
})

test('le résumé est écrit par le modèle déjà chargé, sans outil ni réflexion, et retient jusqu’où il va', async () => {
  const { updateConversationRecap, calls, written } = load({ stored: [...entries(9), entry(9)] })
  await updateConversationRecap('conv-A', signal())
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tools, undefined)
  assert.equal(calls[0].model, 'granite4.2:8b')
  assert.equal(calls[0].think, false)
  assert.match(calls[0].messages[1].content, /question 0[\s\S]*question 3/)
  assert.doesNotMatch(calls[0].messages[1].content, /question 4/, 'les derniers échanges partent entiers, pas dans le résumé')
  assert.deepEqual(written, [{ id: 'conv-A', text: 'Résumé écrit.', through: at(3) }])
})

test('le résumé suivant complète le précédent, et ignore les échecs d’outils', async () => {
  const stored = entries(14).map((e) => (e.id === '5' ? { ...e, reply: 'ÉCHEC de la recherche' } : e))
  const { updateConversationRecap, calls, written } = load({ stored, recap: { text: 'Budget : 200 €.', through: at(3) } })
  await updateConversationRecap('conv-A', signal())
  const asked = calls[0].messages[1].content
  assert.match(asked, /Résumé actuel :\nBudget : 200 €\./)
  assert.match(asked, /question 4/)
  assert.doesNotMatch(asked, /question 5|question 3\b/)
  assert.equal(written[0].through, at(7))
})

test('une nouvelle demande arrête le résumé ; une réponse vide ou une panne n’efface jamais l’ancien', async () => {
  const controller = new AbortController()
  const stopped = load({ stored: entries(10), answer: () => { controller.abort(); return 'trop tard' } })
  await stopped.updateConversationRecap('conv-A', controller.signal)
  assert.deepEqual(stopped.written, [])
  const empty = load({ stored: entries(10), answer: () => '  ' })
  await empty.updateConversationRecap('conv-A', signal())
  assert.deepEqual(empty.written, [])
  const broken = load({ stored: entries(10), answer: () => { throw new Error('Ollama ne répond plus') } })
  await broken.updateConversationRecap('conv-A', signal())
  assert.deepEqual(broken.written, [])
})

test('un résumé trop long est coupé : il part avec chaque message', async () => {
  const { updateConversationRecap, written, RECAP_MAX_CHARS } = load({ stored: entries(10), answer: () => 'a'.repeat(9000) })
  await updateConversationRecap('conv-A', signal())
  assert.ok(written[0].text.length <= RECAP_MAX_CHARS + 10)
})

const contents = (messages) => messages.map((m) => m.content)

test('Chat : le résumé part en tête, puis les échanges qu’il ne couvre pas', async () => {
  const { session } = load({ stored: entries(11), recap: { text: 'Budget : 200 €.', through: at(3) } })
  const history = await session.getChatHistory()
  assert.match(history[0].content, /Budget : 200 €\./)
  assert.deepEqual(history.map((m) => m.role).slice(0, 4), ['user', 'assistant', 'user', 'assistant'], 'jamais un message « system » au milieu')
  assert.equal(history[2].content, 'question 4')
  assert.equal(history.at(-1).content, 'réponse 10')
  assert.equal(history.length, 2 + 7 * 2)
})

test('Chat : sans résumé encore, jusqu’à 12 échanges partent entiers — la voix garde ses 6', async () => {
  const { session } = load({ stored: entries(20) })
  assert.equal((await session.getChatHistory()).length, 24)
  assert.deepEqual(contents(await session.getSessionHistory()).slice(0, 1), ['question 14'])
})

test('Chat : les 6 derniers échanges sont toujours là, même déjà résumés ou très longs', async () => {
  const covered = load({ stored: entries(8), recap: { text: 'Tout.', through: at(7) } })
  assert.equal((await covered.session.getChatHistory())[2].content, 'question 2')
  const long = load({ stored: entries(12).map((e) => ({ ...e, reply: 'mot '.repeat(500) })) })
  assert.equal((await long.session.getChatHistory()).length, 12, 'au-delà de la limite, seuls les 6 derniers')
})

test('Chat : un résumé illisible n’empêche jamais de répondre', async () => {
  const session = loadTsModule('electron/services/conversationSession.ts', {
    './conversationStore': { getConversationHistory: async () => entries(2), getConversationRecap: async () => { throw new Error('disque') } }
  })
  assert.equal((await session.getChatHistory()).length, 4)
})
