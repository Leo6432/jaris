import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Reproduit en usage réel (Léo, "si on relance jarvis, on a plus rien dans le chat") : chatSession.ts
 * repartait toujours d'un fil vide au démarrage, même si conversation-history.json contenait déjà des
 * échanges (voix ET chat, voir étape 47). Vérifie que getVisibleMessages()/send() amorcent bien ce fil
 * depuis l'historique partagé, une seule fois, exactement comme conversationSession.ts le fait déjà pour
 * le contexte envoyé au modèle — mêmes mocks no-op qu'ailleurs pour les dépendances non testées ici.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/chatSession.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

const USAGE = { model: 'm', window: 65536, used: 5000, parts: { instructions: 4000, conversation: 500, documents: 0, reply: 500 } }

function setup(pastEntries, { historyDelayMs = 0, onConverse = null, store = null } = {}) {
  const appended = []
  const calls = { converse: 0, vision: [], exchanges: [], memoryCancels: 0, cancelsSeenByConverse: [], documents: [], recaps: [] }
  const modules = {
    './assistant': {
      // Étape 548 : la question sur un document joint (sans outils), et ce que garde le contexte de la suite.
      answerAboutDocument: async (document, question, history, _signal, onToken) => {
        calls.documents.push({ name: document.name, question, history: history.length })
        onToken?.('Le montant est ')
        return 'Le montant est de 1 250 €.'
      },
      documentPrompt: (document, question) => `Document « ${document.name} » :\n<<<\n${document.text}\n>>>\n\n${question}`,
      converse: async (prompt, ...rest) => {
        calls.converse += 1
        calls.cancelsSeenByConverse.push(calls.memoryCancels)
        // Étape 173 : dernier argument = onImage, appelé quand generate_image a dessiné une image.
        // Étape 272 : une réponse longue, que le bouton « Arrêter » interrompt après un premier morceau.
        // rest[4] = signal, rest[7] = onToken (voir la signature de converse()).
        if (prompt.startsWith('longue')) {
          rest[7]?.('Bonjour, voici le début ')
          return new Promise((_resolve, reject) => {
            rest[4].addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })))
          })
        }
        // Certains outils RÉPONDENT au lieu d'échouer quand on les arrête (« Recherche annulée. », assistant.ts).
        if (prompt.startsWith('cherche')) {
          return new Promise((resolve) => rest[4].addEventListener('abort', () => resolve('Recherche annulée.')))
        }
        // Étape 273 : rest[11] = onWebActivity, appelé par l'outil search_web.
        if (prompt.startsWith('météo')) {
          rest[11]?.({ kind: 'search', query: 'météo Rennes', results: [], pending: true })
          rest[11]?.({ kind: 'search', query: 'météo Rennes', results: [{ title: 'Météo Rennes', url: 'https://meteofrance.com/rennes' }] })
          return 'Il fera 17 °C.'
        }
        // Étape 608 : rest[12] = onNotice (réponse coupée, début de la conversation pas relu) ; un texte trop long échoue.
        if (prompt.startsWith('roman')) {
          rest[12]?.('cut')
          return 'Il était une fois'
        }
        if (prompt.startsWith('livre entier')) throw Object.assign(new Error('Ton texte est trop long pour ce modèle.'), { name: 'PromptTooLongError' })
        // Étape 609 : rest[13] = la conversation selon le contexte du modèle, et ce qui le remplit (jauge).
        if (prompt.startsWith('jauge')) {
          calls.budgets = [await rest[13].history(65536), await rest[13].history(null)]
          rest[13].onUsage(USAGE)
          return 'mesurée'
        }
        if (onConverse) return onConverse(prompt)
        if (prompt.startsWith('dessine')) {
          rest[9]({ path: '/donnees/generated-images/chat.png', fileName: 'chat.png' })
          return 'Voilà ton image.'
        }
        return 'réponse test'
      }
    },
    // Étape 91 : une image jointe part au modèle de VISION, jamais au modèle de conversation (qui ne sait
    // pas lire une image, et ne tient de toute façon pas en VRAM en même temps que lui).
    '../config': { config: { ollama: { visionModel: 'vision-par-defaut' } } },
    './vision': {
      IMAGE_CHAT_SYSTEM_PROMPT: 'prompt-image-chat',
      describeImage: async (imageBase64, question, model, systemPrompt) => {
        calls.vision.push({ imageBase64, question, model, systemPrompt })
        return "C'est une photo de chat."
      }
    },
    './conversationStore': {
      getConversationHistory: async () => {
        if (historyDelayMs) await new Promise((resolve) => setTimeout(resolve, historyDelayMs))
        // `store` : plusieurs conversations, et ce qui est enregistré se relit (fil quitté puis rouvert).
        return store ? appended.filter((entry) => entry.conversationId === store.active) : pastEntries
      },
      getActiveConversationId: async () => store?.active ?? 'conv-A',
      appendConversationEntry: async (entry, conversationId) => { appended.push({ ...entry, conversationId }) }
    },
    './conversationSession': {
      clearSessionHistory: () => {},
      chatHistoryBudget: (tokens) => tokens * 2,
      getChatHistory: async (budget) => (budget === undefined ? [] : [budget]),
      pushSessionExchange: (prompt, reply) => { calls.exchanges.push([prompt, reply]) }
    },
    './conversationRecap': { updateConversationRecap: async (id) => { calls.recaps.push(id) } },
    // Étape 606 : le résumé de la conversation passe dans la file de la mémoire automatique, avant elle.
    './memoryExtractor': { extractMemoryFromExchange: async (_prompt, _reply, _onLog, _id, first) => { await first?.(new AbortController().signal) }, cancelMemoryExtraction: () => { calls.memoryCancels += 1 } },
    './hardwareScan': { getLiveGpuStatus: async () => ({ freeVramGb: null, tempC: null }), getModelGpuStatus: async () => ({ freeVramGb: null, tempC: null }) },
    './profileStore': { getProfile: async () => null },
    './resourceMonitor': { checkGpuTempSafety: () => ({ action: 'ok', message: '' }) },
    './imageGenerator': {
      readGeneratedImageDataUrl: async (fileName) => (fileName === 'chat.png' ? 'data:image/png;base64,UE5H' : null)
    }
  }
  const exports = {}
  vm.runInNewContext(source, {
    exports,
    module: { exports },
    // Étape 272 : le bouton « Arrêter » utilise AbortController, global de Node absent d'un contexte vm neuf.
    AbortController,
    setTimeout,
    require: withI18n((name) => modules[name] ?? nodeRequire(name))
  })
  return { chatSession: exports.chatSession, appended, calls }
}

// Comparé via JSON.stringify plutôt que assert.deepEqual : les objets renvoyés par le module transpilé
// viennent d'un autre "royaume" JS (vm.runInNewContext, un Array/Object distinct de celui de ce fichier),
// ce qui fait échouer deepStrictEqual (utilisé par assert/strict) malgré un contenu visuellement identique.
test('getVisibleMessages() amorce le fil depuis conversation-history.json au premier appel', async () => {
  const { chatSession } = setup([
    { id: '1', timestamp: 't1', transcript: 'dit à voix haute plus tôt', reply: 'réponse vocale' }
  ])
  const messages = await chatSession.getVisibleMessages()
  assert.equal(
    JSON.stringify(messages),
    JSON.stringify([
      { role: 'user', content: 'dit à voix haute plus tôt' },
      { role: 'assistant', content: 'réponse vocale' }
    ])
  )
})

test("un nouveau message envoyé s'ajoute à la suite de l'historique restauré, pas à la place", async () => {
  const { chatSession, appended } = setup([{ id: '1', timestamp: 't1', transcript: 'ancien', reply: 'vieille réponse' }])
  await chatSession.send(
    'nouvelle question',
    () => {},
    () => {}
  )
  const messages = await chatSession.getVisibleMessages()
  assert.equal(
    JSON.stringify(messages),
    JSON.stringify([
      { role: 'user', content: 'ancien' },
      { role: 'assistant', content: 'vieille réponse' },
      { role: 'user', content: 'nouvelle question' },
      { role: 'assistant', content: 'réponse test' }
    ])
  )
  assert.equal(appended.length, 1)
})

test('une nouvelle demande (Chat ou téléphone) arrête la mémoire automatique AVANT de réfléchir', async () => {
  const { chatSession, calls } = setup([])
  await chatSession.send('première question', () => {}, () => {})
  // Le téléphone passe par le même send(), avec ses restrictions.
  await chatSession.send('depuis le téléphone', () => {}, () => {}, undefined, undefined, undefined, { allowedTools: new Set(), note: '', refusal: '' })
  assert.deepEqual([...calls.cancelsSeenByConverse], [1, 2], 'arrêtée avant chaque réflexion, pas après')
})

test('un historique vide (premier lancement) donne un fil vide, pas une erreur', async () => {
  const { chatSession } = setup([])
  const messages = await chatSession.getVisibleMessages()
  assert.equal(messages.length, 0)
})

test("clear() vide le fil et n'est pas réamorcé automatiquement", async () => {
  const { chatSession } = setup([{ id: '1', timestamp: 't1', transcript: 'ancien', reply: 'vieille réponse' }])
  await chatSession.getVisibleMessages()
  chatSession.clear()
  const messages = await chatSession.getVisibleMessages()
  assert.equal(messages.length, 0)
})

/**
 * Étape 91 — image jointe. Le point à ne jamais casser : le modèle de CONVERSATION ne doit pas être appelé
 * du tout quand une image accompagne le message. Il ne sait pas lire une image, et charger les deux modèles
 * (conversation + vision) l'un après l'autre ferait un rechargement complet en VRAM pour rien — même
 * raisonnement que le court-circuit look_at_screen (assistant.ts).
 */
test('une image jointe part au modèle de vision, jamais au modèle de conversation', async () => {
  const { chatSession, calls, appended } = setup([])
  const reply = await chatSession.send(
    'Il y a quoi sur cette photo ?',
    () => {},
    () => {},
    undefined,
    undefined,
    'BASE64IMAGE'
  )

  assert.equal(calls.converse, 0, 'converse() ne doit pas être appelé quand une image est jointe')
  assert.equal(calls.vision.length, 1)
  assert.equal(calls.vision[0].imageBase64, 'BASE64IMAGE')
  assert.equal(calls.vision[0].question, 'Il y a quoi sur cette photo ?')
  assert.equal(calls.vision[0].systemPrompt, 'prompt-image-chat')
  assert.equal(reply.content, "C'est une photo de chat.")

  // L'échange rejoint l'historique sous forme de TEXTE : une question de suivi garde le contexte, sans que
  // conversation-history.json ne grossisse jamais de l'image elle-même.
  assert.equal(appended.length, 1)
  assert.equal(appended[0].transcript, 'Il y a quoi sur cette photo ?')
  assert.equal(appended[0].reply, "C'est une photo de chat.")
  assert.equal(JSON.stringify(appended[0]).includes('BASE64IMAGE'), false)
})

test('sans image, le modèle de conversation reste le chemin normal', async () => {
  const { chatSession, calls } = setup([])
  await chatSession.send('Bonjour', () => {}, () => {})
  assert.equal(calls.converse, 1)
  assert.equal(calls.vision.length, 0)
})

test('une image sans texte est acceptée : la question devient une demande de description', async () => {
  const { chatSession, calls } = setup([])
  await chatSession.send('', () => {}, () => {}, undefined, undefined, 'BASE64IMAGE')
  assert.equal(calls.vision[0].question, 'Décris cette image.')
})

test('image dessinée (étape 173) : affichée sous la réponse, enregistrée par son NOM de fichier seulement', async () => {
  const { chatSession, appended } = setup([])
  const reply = await chatSession.send('dessine-moi un chat', () => {}, () => {})
  assert.equal(reply.content, 'Voilà ton image.')
  assert.equal(reply.image, 'data:image/png;base64,UE5H')
  assert.equal(appended[0].image, 'chat.png', 'le nom du fichier, jamais les octets de l’image')
})

test('image dessinée : réaffichée après un redémarrage, et absente sans erreur si le fichier a été effacé', async () => {
  const { chatSession } = setup([
    { id: '1', timestamp: 't1', transcript: 'dessine-moi un chat', reply: 'Voilà ton image.', image: 'chat.png' },
    { id: '2', timestamp: 't2', transcript: 'dessine-moi un chien', reply: 'Voilà ton image.', image: 'efface.png' }
  ])
  const messages = await chatSession.getVisibleMessages()
  assert.equal(messages[1].image, 'data:image/png;base64,UE5H')
  assert.equal(messages[3].image, undefined)
  assert.equal(messages[0].image, undefined, 'jamais sur le message de l’utilisateur')
})

// Bornés à 5 s : un arrêt qui ne marche plus ferait sinon attendre la réponse indéfiniment.
test('« Arrêter » (étape 272) : la réponse s’interrompt, le début déjà écrit est gardé, sans erreur', { timeout: 5000 }, async () => {
  const { chatSession, appended, calls } = setup([])
  const cues = []
  const tokens = []
  const pending = chatSession.send('longue histoire', () => {}, () => {}, (cue) => cues.push(cue), (t) => tokens.push(t))
  await new Promise((r) => setTimeout(r, 20))
  chatSession.cancel()
  const reply = await pending
  assert.equal(JSON.stringify(reply), JSON.stringify({ role: 'assistant', content: 'Bonjour, voici le début', stopped: true }))
  assert.equal(tokens.join(''), 'Bonjour, voici le début ', 'le texte en direct n’arrive plus à l’écran')
  assert.ok(!cues.includes('error'), 'son d’erreur pour un arrêt voulu')
  // Le début rejoint l'historique comme un échange normal : le modèle le voit au tour suivant.
  assert.equal(JSON.stringify(calls.exchanges), JSON.stringify([['longue histoire', 'Bonjour, voici le début']]))
  assert.equal(appended.length, 1)
  assert.equal(appended[0].reply, 'Bonjour, voici le début')
})

// Étape 551 : le Chat montre « Jaris réfléchit… » et le carré « Arrêter » pour une question venue du téléphone —
// le bouton doit donc l'arrêter aussi (avant, seules les questions du Chat et du widget s'arrêtaient).
test('étape 551 : « Arrêter » arrête aussi une question venue du téléphone', { timeout: 5000 }, async () => {
  const { chatSession } = setup([])
  const phone = { allowedTools: new Set(), note: '', refusal: '' }
  const pending = chatSession.send('longue histoire', () => {}, () => {}, undefined, undefined, undefined, phone)
  await new Promise((r) => setTimeout(r, 20))
  chatSession.cancel()
  const reply = await pending
  assert.equal(reply.stopped, true, 'la question du téléphone continue malgré « Arrêter »')
})

test('« Arrêter » avant tout texte : « Réponse arrêtée. », et rien d’enregistré', { timeout: 5000 }, async () => {
  const { chatSession, appended, calls } = setup([])
  const pending = chatSession.send('cherche le prix du pain', () => {}, () => {})
  await new Promise((r) => setTimeout(r, 20))
  chatSession.cancel()
  const reply = await pending
  // L'outil a « répondu » (Recherche annulée.) : c'est quand même un arrêt, pas une réponse à afficher.
  assert.equal(JSON.stringify(reply), JSON.stringify({ role: 'assistant', content: 'Réponse arrêtée.', stopped: true }))
  assert.equal(calls.exchanges.length, 0)
  assert.equal(appended.length, 0)
  // Le message suivant repart normalement (plus rien d'arrêté en mémoire).
  const next = await chatSession.send('bonjour', () => {}, () => {})
  assert.equal(next.content, 'réponse test')
})

test('recherches web (étape 273) : jointes à la réponse, relayées en direct, enregistrées et réaffichées', async () => {
  const { chatSession, appended } = setup([])
  const live = []
  const reply = await chatSession.send('météo demain', () => {}, () => {}, undefined, undefined, undefined, undefined, 'chat', (a) => live.push(a))
  const expected = [{ kind: 'search', query: 'météo Rennes', results: [{ title: 'Météo Rennes', url: 'https://meteofrance.com/rennes' }] }]
  // En direct : le début (en cours) puis la fin ; avec la réponse : seulement la version terminée.
  assert.equal(JSON.stringify(live), JSON.stringify([{ kind: 'search', query: 'météo Rennes', results: [], pending: true }, ...expected]), 'pas relayé en direct')
  assert.equal(JSON.stringify(reply.web), JSON.stringify(expected), 'pas joint à la réponse')
  assert.equal(JSON.stringify(appended[0].web), JSON.stringify(expected), 'pas enregistré')

  // Après un redémarrage, le bloc revient avec la réponse.
  const restarted = setup([{ id: '1', timestamp: 't', transcript: 'météo demain', reply: 'Il fera 17 °C.', web: expected }])
  const messages = await restarted.chatSession.getVisibleMessages()
  assert.equal(JSON.stringify(messages[1].web), JSON.stringify(expected))
  // Une réponse sans recherche n'a pas de bloc (pas de « web: [] » qui afficherait un bloc vide).
  const plain = await chatSession.send('bonjour', () => {}, () => {})
  assert.equal('web' in plain, false)
})

// Étape 328 : une réponse arrivée après un changement de fil s'écrivait et s'affichait dans le NOUVEAU fil.
test('changer de fil pendant une réponse : elle va dans SA conversation, jamais dans le fil affiché ensuite', async () => {
  let release
  const { chatSession, appended, calls } = setup([], { onConverse: () => new Promise((resolve) => (release = resolve)) })
  const sending = chatSession.send('Et pour 8 personnes ?', () => {}, () => {})
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5))
  chatSession.reset() // « Nouvelle conversation » pendant que Jaris réfléchit
  release('Double les doses.')
  const reply = await sending
  assert.equal(reply.content, 'Double les doses.')
  assert.equal(appended.length, 1)
  assert.equal(appended[0].conversationId, 'conv-A', 'enregistrée dans la conversation où la question a été posée')
  assert.equal(JSON.stringify(await chatSession.getVisibleMessages()), '[]', 'le nouveau fil affiché reste vide')
  assert.equal(calls.exchanges.length, 0, 'le contexte du nouveau fil ne la reçoit pas')
})

// Étape 328 : un envoi pendant la lecture du fil (téléphone, widget) disparaissait de l'écran à la fin de la lecture.
test('un message envoyé pendant la lecture du fil reste affiché après elle', async () => {
  const { chatSession } = setup([{ id: '1', timestamp: 't1', transcript: 'ancienne', reply: 'ancienne réponse' }], { historyDelayMs: 30 })
  // Étape 618 : lu une fois l'envoi ET la lecture finis, pas après 60 ms — sur la CI Windows chargée, ce délai a expiré en
  // même temps que les 30 ms de la lecture, avant que l'envoi ne soit affiché.
  await Promise.all([chatSession.getVisibleMessages(), chatSession.send('nouvelle', () => {}, () => {})])
  const messages = await chatSession.getVisibleMessages()
  assert.deepEqual(JSON.parse(JSON.stringify(messages)).map((m) => m.content), ['ancienne', 'ancienne réponse', 'nouvelle', 'réponse test'])
})

// Étape 346 (« ce qui a été dit à la voix n'apparaît pas dans le Chat ») : un échange dit à voix haute rejoint le fil
// déjà affiché, une seule fois, et rien n'est ajouté tant que le fil n'a jamais été chargé (il sera lu du disque).
test('étape 346 : un échange dit à voix haute rejoint le fil du Chat déjà affiché, sans doublon', async () => {
  const { chatSession } = setup([{ id: '1', timestamp: 't1', transcript: 'ancien', reply: 'vieille réponse' }])
  assert.equal(await chatSession.addSpokenExchange('quelle heure ?', 'Il est 10 h.'), false, 'fil pas encore chargé')
  await chatSession.getVisibleMessages()
  assert.equal(await chatSession.addSpokenExchange('quelle heure ?', 'Il est 10 h.'), true)
  assert.equal(await chatSession.addSpokenExchange('quelle heure ?', 'Il est 10 h.'), false, 'déjà présent')
  const messages = await chatSession.getVisibleMessages()
  assert.equal(
    JSON.stringify(messages.slice(-2)),
    JSON.stringify([{ role: 'user', content: 'quelle heure ?' }, { role: 'assistant', content: 'Il est 10 h.' }])
  )
  assert.equal(messages.length, 4)
})

// Étape 346 : le Chat (ouvert pendant qu'une question posée depuis le widget réfléchit) doit savoir qu'une réponse
// arrive — annoncé dès que la question est affichée, et terminé même quand la réponse échoue.
test('une réponse en cours est annoncée (question affichée), puis sa fin — même après un échec', async () => {
  let release
  const { chatSession } = setup([], {
    onConverse: (prompt) => {
      if (prompt === 'échec') throw new Error('Ollama ne répond pas')
      return new Promise((resolve) => (release = () => resolve('ok')))
    }
  })
  const seen = []
  chatSession.onBusyChange((busy) => seen.push(busy))
  assert.equal(chatSession.busy, false)
  const pending = chatSession.send('attente longue', () => {}, () => {})
  for (let i = 0; i < 50 && !release; i++) await new Promise((done) => setTimeout(done, 5))
  assert.equal(chatSession.busy, true)
  assert.deepEqual(seen, [true])
  const shown = await chatSession.getVisibleMessages()
  assert.equal(shown.at(-1).content, 'attente longue', 'annoncé avant que la question soit dans le fil')
  release()
  await pending
  assert.equal(chatSession.busy, false)
  assert.equal(JSON.stringify(seen), '[true,false]')
  await chatSession.send('échec', () => {}, () => {})
  assert.equal(chatSession.busy, false)
  assert.equal(JSON.stringify(seen), '[true,false,true,false]')
})

// Léo : « j'envoie un message, je vais dans une autre conversation, mon message a disparu ». L'échange n'est écrit sur le
// disque qu'avec sa réponse : le fil relu en revenant n'avait plus la question, puis la réponse arrivait seule.
test('quitter le fil pendant la réponse puis y revenir : la question est toujours là, puis la réponse', async () => {
  let release
  const store = { active: 'conv-A' }
  const { chatSession, appended } = setup([], { store, onConverse: () => new Promise((resolve) => (release = resolve)) })
  await chatSession.getVisibleMessages()
  const sending = chatSession.send('Une recette de crêpes ?', () => {}, () => {})
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5))
  const contents = async () => JSON.parse(JSON.stringify(await chatSession.getVisibleMessages())).map((m) => m.content)

  store.active = 'conv-B'
  chatSession.reset()
  assert.deepEqual(await contents(), [], "la question n'apparaît pas dans l'autre conversation")
  store.active = 'conv-A'
  chatSession.reset()
  assert.deepEqual(await contents(), ['Une recette de crêpes ?'], 'la question est toujours là au retour')

  release('Farine, œufs, lait.')
  await sending
  assert.deepEqual(await contents(), ['Une recette de crêpes ?', 'Farine, œufs, lait.'])
  assert.equal(appended.length, 1)
  chatSession.reset()
  assert.deepEqual(await contents(), ['Une recette de crêpes ?', 'Farine, œufs, lait.'], 'relu du disque : sans doublon')
})

test("réponse arrivée pendant qu'on est ailleurs : retrouvée en revenant, une seule fois", async () => {
  let release
  const store = { active: 'conv-A' }
  const { chatSession } = setup([], { store, onConverse: () => new Promise((resolve) => (release = resolve)) })
  await chatSession.getVisibleMessages()
  const sending = chatSession.send('Quelle heure ?', () => {}, () => {})
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5))
  store.active = 'conv-B'
  chatSession.reset()
  await chatSession.getVisibleMessages()
  release('Midi.')
  await sending
  assert.equal(JSON.stringify(await chatSession.getVisibleMessages()), '[]', 'rien dans le fil B')
  store.active = 'conv-A'
  chatSession.reset()
  const back = JSON.parse(JSON.stringify(await chatSession.getVisibleMessages())).map((m) => m.content)
  assert.deepEqual(back, ['Quelle heure ?', 'Midi.'])
})

// Étape 547 (audit) : une tâche planifiée écrit son résultat sur le disque, sans passer par chatSession. Si sa
// conversation est celle affichée, le fil est relu ; sinon rien ne change (et jamais le fil d'une autre conversation).
test('étape 547 : résultat d’une tâche planifiée écrit dans la conversation affichée — relu au prochain affichage', async () => {
  const store = { active: 'conv-A' }
  const { chatSession, appended } = setup([], { store })
  appended.push({ id: '1', timestamp: 't1', transcript: 'avant', reply: 'ok', conversationId: 'conv-A' })
  assert.equal((await chatSession.getVisibleMessages()).length, 2)
  // La tâche écrit dans une AUTRE conversation : rien à relire.
  appended.push({ id: '2', timestamp: 't2', transcript: 'Météo', reply: 'Soleil', conversationId: 'conv-T' })
  chatSession.reloadIfShowing('conv-T')
  assert.equal((await chatSession.getVisibleMessages()).length, 2)
  // Puis dans celle affichée : le résultat apparaît.
  appended.push({ id: '3', timestamp: 't3', transcript: 'Nouvelles', reply: 'Rien de neuf', conversationId: 'conv-A' })
  assert.equal((await chatSession.getVisibleMessages()).length, 2, 'sans relecture, le résultat n’apparaissait pas')
  chatSession.reloadIfShowing('conv-A')
  const after = await chatSession.getVisibleMessages()
  assert.equal(JSON.stringify(after.map((m) => m.content)), JSON.stringify(['avant', 'ok', 'Nouvelles', 'Rien de neuf']))
})

// Étape 548 (Léo : « PDF / Word dans le Chat ») : la question part avec le document (jamais vers converse : ni outils ni
// recherche web, rien n'est repéré dans le contenu du document) ; le fil et l'historique montrent seulement son nom ;
// le contexte de la suite garde son texte (« et la date ? » se comprend au tour suivant).
test('étape 548 : un document joint — réponse tirée du document, nom affiché, texte gardé pour la suite', async () => {
  const { chatSession, appended, calls } = setup([])
  await chatSession.getVisibleMessages()
  const document = { name: 'facture.pdf', text: 'Montant total : 1 250,00 €', truncated: false }
  const tokens = []
  const reply = await chatSession.send('Quel est le montant ?', () => {}, () => {}, undefined, (delta) => tokens.push(delta), undefined, undefined, 'chat', undefined, document)
  assert.equal(reply.content, 'Le montant est de 1 250 €.')
  assert.equal(calls.converse, 0, 'jamais par converse (outils, recherche web)')
  assert.equal(JSON.stringify(calls.documents), JSON.stringify([{ name: 'facture.pdf', question: 'Quel est le montant ?', history: 0 }]))
  assert.equal(tokens.join(''), 'Le montant est ', 'la réponse s’affiche au fil de l’eau')
  const visible = await chatSession.getVisibleMessages()
  assert.equal(visible[0].content, '📄 facture.pdf\n\nQuel est le montant ?')
  assert.equal(appended[0].transcript, '📄 facture.pdf\n\nQuel est le montant ?', 'l’historique sur le disque ne garde pas tout le texte')
  assert.match(calls.exchanges[0][0], /<<<\nMontant total : 1 250,00 €\n>>>\n\nQuel est le montant \?/)
  // Un document envoyé seul est résumé.
  await chatSession.send('', () => {}, () => {}, undefined, undefined, undefined, undefined, 'chat', undefined, document)
  assert.equal(calls.documents[1].question, 'Résume ce document.')
})

// Étape 608 (Léo : « ça se passe quoi si le contexte est au max ? ») : plus jamais une coupe passée sous silence.
test('étape 608 : réponse coupée — l’avertissement suit la réponse, est enregistré, et revient après un redémarrage', async () => {
  const { chatSession, appended } = setup([])
  const message = await chatSession.send('roman sur un phare', () => {}, () => {})
  assert.equal(message.notice, 'cut')
  assert.equal(appended[0].notice, 'cut')
  const restarted = setup([{ id: '1', timestamp: 't1', transcript: 'roman', reply: 'Il était une fois', notice: 'cut' }])
  assert.equal((await restarted.chatSession.getVisibleMessages())[1].notice, 'cut')
  // Une réponse normale n'en a pas.
  assert.equal('notice' in (await chatSession.send('bonjour', () => {}, () => {})), false)
})

test('étape 608 : texte trop long — le message dit seul quoi faire, sans « Je n’arrive pas à réfléchir »', async () => {
  const { chatSession, appended } = setup([])
  const message = await chatSession.send('livre entier', () => {}, () => {})
  assert.match(message.content, /Ton texte est trop long pour ce modèle\.$/)
  assert.doesNotMatch(message.content, /réfléchir/)
  assert.equal(appended.length, 0, 'un échec n’est pas enregistré comme une réponse')
})

test('étape 609 : la place prise dans le contexte suit la réponse, est enregistrée, et revient après un redémarrage', async () => {
  const { chatSession, appended, calls } = setup([])
  const message = await chatSession.send('jauge', () => {}, () => {})
  assert.deepEqual(message.context, USAGE)
  assert.deepEqual(appended[0].context, USAGE)
  assert.deepEqual(calls.budgets.map((sent) => [...sent]), [[131072], []], 'la conversation est demandée à la taille du modèle ; inconnue : comme avant')
  const restarted = setup([{ id: '1', timestamp: 't1', transcript: 'a', reply: 'b', context: USAGE }])
  assert.deepEqual((await restarted.chatSession.getVisibleMessages())[1].context, USAGE)
  assert.equal('context' in (await chatSession.send('bonjour', () => {}, () => {})), false)
})
