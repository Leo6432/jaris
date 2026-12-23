import { getConversationHistory, getConversationRecap } from './conversationStore'
import type { OllamaMessage } from './ollama'

/**
 * Derniers échanges (user/assistant) gardés en mémoire courte, pour que Jaris comprenne une
 * correction/précision ("répète juste l'adresse") sans devoir tout redire depuis le début. Une fenêtre
 * glissante plutôt qu'un vrai reset explicite : le contexte ancien sort tout seul au fil des échanges,
 * pas besoin de deviner "quand" une conversation est vraiment terminée.
 */
const MAX_HISTORY_MESSAGES = 12

/**
 * Étape 606, Chat : ces derniers échanges partent toujours ENTIERS ; les plus anciens passent par un résumé
 * (conversationRecap.ts). En attendant qu'il soit écrit, jusqu'à CHAT_KEPT_EXCHANGES partent entiers — sauf au-delà de
 * CHAT_HISTORY_MAX_CHARS : la conversation doit tenir dans la fenêtre de 16 384 tokens, sinon Ollama recharge le modèle
 * avec le double de mémoire.
 */
export const CHAT_WHOLE_EXCHANGES = MAX_HISTORY_MESSAGES / 2
const CHAT_KEPT_EXCHANGES = 12
export const CHAT_HISTORY_MAX_CHARS = 4800
/** Étape 609 : assez d'échanges relus pour qu'une longue conversation parte entière à un modèle au grand contexte. */
const CHAT_LOADED_EXCHANGES = 300

/**
 * Étape 609 (Léo : « voir le contexte comme Claude, et choisir le contexte max ») : ces 4 800 caractères valaient pour
 * TOUS les modèles — un modèle à 1M de contexte oubliait la conversation aussi vite qu'un modèle à 16k. Elle reste
 * maintenant entière tant qu'elle tient dans le contexte prévu pour le modèle (contextLimits.ts), et n'est résumée
 * qu'ensuite. Déduits : la place de la réponse et de la réflexion (8 192, comme ollama.ts) et celle des consignes et des
 * outils ; à 2,5 caractères par token, 16 384 redonnent exactement les 4 800 d'avant.
 */
const RESERVED_TOKENS = 14464
export function chatHistoryBudget(contextTokens: number): number {
  return Math.max(CHAT_HISTORY_MAX_CHARS, Math.floor((contextTokens - RESERVED_TOKENS) * 2.5))
}

/**
 * Étape 47 : session PARTAGÉE entre le pipeline vocal et le mode Chat (auparavant deux copies indépendantes,
 * chacune chargée séparément à son propre premier usage — voicePipeline.ts et chatSession.ts avaient chacun
 * leur `private history`). Passer de l'un à l'autre en pleine conversation ne voyait donc pas forcément le
 * tout dernier échange de l'autre canal, alors que les deux écrivent déjà dans le même
 * conversation-history.json. Un seul état ici, partagé par les deux : parler à voix haute puis enchaîner par
 * écrit (ou l'inverse) continue vraiment la même conversation, dans les deux sens, immédiatement.
 */
/** Un échange et son heure : l'âge décide s'il fait encore partie de la conversation vocale (étape 253). */
interface TimedExchange {
  prompt: string
  reply: string
  at: number
}

let exchanges: TimedExchange[] = []
let loaded = false

async function ensureLoaded(): Promise<void> {
  if (loaded) return
  loaded = true
  const pastEntries = await getConversationHistory(CHAT_LOADED_EXCHANGES)
  exchanges = pastEntries.map((entry) => ({ prompt: entry.transcript, reply: entry.reply, at: Date.parse(entry.timestamp) || 0 }))
}

/**
 * Étape 253, Léo : « dès qu'il y a un peu de conversation en historique, il se focalise sur les anciennes, il me parle
 * de la recette de tiramisu quand je lui demande de cliquer sur la vidéo ». Son journal : la recette datait de 18 h,
 * la vidéo de 21 h 34 — mais les 6 derniers échanges partaient au modèle quel que soit leur âge, rechargés même
 * après un redémarrage, et un petit modèle local s'accroche à ce qu'il voit. À la voix, une conversation est faite
 * d'échanges rapprochés : au-delà de ce délai, l'échange ne lui est plus montré (il reste sur le disque et à
 * l'écran). Le Chat n'est pas concerné : son fil est affiché, l'utilisateur y voit ce qu'il continue.
 */
export const VOICE_CONTEXT_MAX_AGE_MS = 10 * 60 * 1000

/**
 * Amorcée depuis conversation-history.json (déjà tenu à jour par appendConversationEntry, voix comme chat)
 * au premier appel seulement : sans ça, redémarrer l'appli (ou revenir le lendemain) effaçait tout le
 * contexte d'un coup, alors que pour l'utilisateur c'est juste une pause dans la même conversation.
 */
export async function getSessionHistory(options: { maxAgeMs?: number; now?: number } = {}): Promise<OllamaMessage[]> {
  await ensureLoaded()
  const now = options.now ?? Date.now()
  const last = exchanges.slice(-MAX_HISTORY_MESSAGES / 2)
  return asMessages(options.maxAgeMs === undefined ? last : last.filter((e) => now - e.at <= options.maxAgeMs!))
}

function asMessages(list: TimedExchange[]): OllamaMessage[] {
  return list.flatMap((e): OllamaMessage[] => [
    { role: 'user', content: e.prompt },
    { role: 'assistant', content: e.reply }
  ])
}

/**
 * Étape 606 : ce que le modèle voit de la conversation au Chat — le résumé de son début, puis les échanges qui n'y sont
 * pas. Le résumé est un échange comme un autre (question + accusé de réception) : un message « système » au milieu est
 * refusé par le gabarit de certains modèles. Étape 609 : `budgetChars` (chatHistoryBudget) selon le modèle qui répond ;
 * une conversation qui y tient part entière, même si un résumé existe déjà pour un modèle plus petit.
 */
export async function getChatHistory(budgetChars: number = CHAT_HISTORY_MAX_CHARS): Promise<OllamaMessage[]> {
  await ensureLoaded()
  const chars = (list: TimedExchange[]): number => list.reduce((sum, e) => sum + e.prompt.length + e.reply.length, 0)
  const large = budgetChars > CHAT_HISTORY_MAX_CHARS
  if (large && exchanges.length < CHAT_LOADED_EXCHANGES && chars(exchanges) <= budgetChars) return asMessages(exchanges)
  const recap = await getConversationRecap().catch(() => null)
  const through = recap ? Date.parse(recap.through) || 0 : 0
  const uncovered = exchanges.filter((e) => e.at > through)
  // Jamais moins que les derniers échanges, même déjà résumés : « répète juste l'adresse » porte sur eux.
  let sent = uncovered.length >= CHAT_WHOLE_EXCHANGES ? uncovered : exchanges.slice(-CHAT_WHOLE_EXCHANGES)
  if (!large) sent = sent.slice(-CHAT_KEPT_EXCHANGES)
  let total = chars(sent)
  while (sent.length > CHAT_WHOLE_EXCHANGES && total > budgetChars) {
    total -= chars(sent.slice(0, 1))
    sent = sent.slice(1)
  }
  if (!recap) return asMessages(sent)
  return [
    { role: 'user', content: `Pour mémoire, le résumé du début de notre conversation :\n${recap.text}` },
    { role: 'assistant', content: "D'accord, je m'en souviens." },
    ...asMessages(sent)
  ]
}

/** Ajoute un échange et retaille la fenêtre glissante — appelé par le canal (voix ou chat) qui vient de répondre. */
export function pushSessionExchange(prompt: string, reply: string, at = Date.now()): void {
  exchanges.push({ prompt, reply, at })
  exchanges.splice(0, Math.max(0, exchanges.length - CHAT_LOADED_EXCHANGES))
}

/** Vidé en même temps que conversation-history.json (voir clearConversationHistory), depuis le menu Options. */
export function clearSessionHistory(): void {
  exchanges = []
  loaded = false
}
