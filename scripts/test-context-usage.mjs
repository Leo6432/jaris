import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 609 (Léo : « ajoute un truc pour voir le contexte, comme Claude ») : ce que montre la jauge, et la conversation qui
 * reste entière tant qu'elle tient dans le contexte du modèle (avant : 4 800 caractères pour tous, même à 1M).
 */
const { contextUsageOf } = loadTsModule('electron/services/contextUsage.ts')

test('la jauge : le total est celui d’Ollama, réparti entre consignes, conversation, documents et réponse', () => {
  const usage = contextUsageOf(
    'm',
    [
      { role: 'system', content: 'c'.repeat(300) },
      { role: 'user', content: 'q'.repeat(100) },
      { role: 'assistant', content: 'r'.repeat(100) },
      { role: 'tool', content: 'p'.repeat(200) },
      { role: 'user', content: 'Document « a.pdf » :\n<<<\n'.padEnd(200, 'd') },
      { role: 'user', content: `Change la couleur.${'```html\n' + 'h'.repeat(71) + '\n```'}` }
    ],
    [],
    { promptTokens: 1000, outputTokens: 50, window: 16384, thinkingChars: 0 }
  )
  assert.equal(usage.used, 1050)
  assert.equal(usage.window, 16384)
  assert.equal(usage.parts.reply, 50)
  assert.equal(usage.parts.instructions + usage.parts.conversation + usage.parts.documents, 1000, 'la somme fait le total d’Ollama')
  const near = (value, expected, name) => assert.ok(Math.abs(value - expected) <= 3, `${name} : ${value} au lieu de ${expected}`)
  near(usage.parts.instructions, 302, 'consignes')
  near(usage.parts.documents, 482, 'page web, document joint et code')
  near(usage.parts.conversation, 216, 'conversation')
})

test('sans compte d’Ollama, pas de jauge inventée', () => {
  assert.equal(contextUsageOf('m', [], undefined, undefined), null)
  assert.equal(contextUsageOf('m', [], undefined, { window: 16384, thinkingChars: 0 }), null)
})

const at = (i) => new Date(Date.UTC(2026, 11, 23, 8, 0, i)).toISOString()
const entries = (count, chars = 40) => Array.from({ length: count }, (_, i) => ({ id: String(i), timestamp: at(i), transcript: `question ${i}`, reply: 'r'.repeat(chars) }))
function load({ stored = [], recap = null, limits = {}, profile = { models: { flash: 'petit', medium: 'grand' } } } = {}) {
  const asked = []
  let current = recap
  const store = {
    getConversationHistory: async (limit) => stored.slice(-limit),
    getConversationEntries: async (_id, limit) => stored.slice(-limit),
    getConversationRecap: async () => current,
    setConversationRecap: async (_id, value) => {
      current = value
    }
  }
  const session = loadTsModule('electron/services/conversationSession.ts', { './conversationStore': store })
  const module = loadTsModule('electron/services/conversationRecap.ts', {
    '../config': { config: { ollama: { model: 'm' } } },
    './ollama': {
      contextLimitOf: async (model) => (limits[model] ? { ceiling: limits[model], comfort: limits[model], chosen: false } : null),
      preferLoadedModel: async (_candidates, preferred) => preferred,
      chatWithOllama: async (messages) => {
        asked.push(messages[1].content)
        return { role: 'assistant', content: `résumé ${asked.length}` }
      }
    },
    './conversationStore': store,
    './profileStore': { getProfile: async () => profile },
    './modelChoice': { choiceTarget: (p, mode) => p.modelChoices?.[mode] ?? null },
    './assistant': { isToolFailureText: () => false },
    './conversationSession': session
  })
  return { ...module, ...session, asked, recap: () => current }
}

test('la place de la conversation suit le contexte du modèle, sans rien changer à 16k', () => {
  const { chatHistoryBudget } = load()
  assert.equal(chatHistoryBudget(16384), 4800)
  assert.equal(chatHistoryBudget(8192), 4800)
  assert.ok(chatHistoryBudget(65536) > 100_000)
  // La conversation, les consignes et la réponse tiennent dans la fenêtre annoncée.
  for (const tokens of [32768, 65536, 1048576]) assert.ok(chatHistoryBudget(tokens) / 2.5 + 8192 < tokens)
})

test('avec un grand contexte, toute la conversation part au modèle ; avec 16k, le résumé et les derniers échanges', async () => {
  const { getChatHistory, chatHistoryBudget } = load({ stored: entries(40), recap: { text: 'le début', through: at(31) } })
  const whole = await getChatHistory(chatHistoryBudget(65536))
  assert.equal(whole.length, 80)
  assert.equal(whole[0].content, 'question 0')
  const small = await getChatHistory()
  assert.match(small[0].content, /le début/)
  assert.equal(small.length, 2 + 8 * 2)
})

test('une conversation plus longue que le contexte garde sa fin, jamais plus que la place prévue', async () => {
  const { getChatHistory, chatHistoryBudget } = load({ stored: entries(200, 2000) })
  const budget = chatHistoryBudget(65536)
  const sent = await getChatHistory(budget)
  const chars = sent.reduce((sum, message) => sum + message.content.length, 0)
  assert.ok(chars <= budget && chars > budget - 5000, `${chars} caractères pour ${budget}`)
  assert.equal(sent[sent.length - 2].content, 'question 199')
})

test('le résumé attend que la conversation dépasse le plus petit contexte des modèles du Chat', async () => {
  const roomy = load({ stored: entries(40), limits: { petit: 65536, grand: 65536 } })
  await roomy.updateConversationRecap('c', new AbortController().signal)
  assert.equal(roomy.asked.length, 0, 'elle tient entière partout : rien à résumer')
  const tight = load({ stored: entries(40), limits: { petit: 16384, grand: 65536 } })
  await tight.updateConversationRecap('c', new AbortController().signal)
  assert.equal(tight.asked.length, 2, '34 échanges à résumer, 24 au plus par demande')
  assert.match(tight.asked[0], /question 0\b[\s\S]*question 23\b/)
  assert.match(tight.asked[1], /Résumé actuel :\nrésumé 1[\s\S]*question 24\b[\s\S]*question 33\b/)
  assert.deepEqual(tight.recap(), { text: 'résumé 2', through: at(33) })
  // Un seul modèle choisi dans le Chat : lui seul compte.
  const chosen = load({ stored: entries(40), limits: { petit: 16384, grand: 65536 }, profile: { models: { flash: 'petit', medium: 'grand' }, modelChoices: { chat: 'grand' } } })
  await chosen.updateConversationRecap('c', new AbortController().signal)
  assert.equal(chosen.asked.length, 0)
})
