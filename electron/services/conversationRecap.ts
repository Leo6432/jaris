import { config } from '../config'
import { chatWithOllama, contextLimitOf, preferLoadedModel, type OllamaMessage } from './ollama'
import { getConversationEntries, getConversationRecap, setConversationRecap } from './conversationStore'
import { getProfile } from './profileStore'
import { choiceTarget } from './modelChoice'
import { isToolFailureText } from './assistant'
import type { ConversationEntry, ConversationRecap, Profile } from '../../shared/ipc'
import { CHAT_HISTORY_MAX_CHARS, CHAT_WHOLE_EXCHANGES, chatHistoryBudget } from './conversationSession'

/**
 * Étape 606 : le début d'une longue conversation du Chat, résumé. Jaris n'envoyait au modèle que les 6 derniers
 * échanges : au 7e, ce que Léo avait dit au premier (« c'est pour ma sœur, budget 200 € ») n'existait plus pour lui, alors
 * que le fil l'affichait toujours. Maintenant, ce qui sort des derniers échanges passe d'abord dans un résumé, écrit par
 * le même modèle APRÈS sa réponse (jamais pendant que Léo attend), et envoyé avec les échanges entiers.
 */

/** Autant d'échanges sortis des derniers avant de résumer : un résumé tous les 4 échanges, pas un à chaque message. */
export const RECAP_BATCH = 4
/** Autant d'échanges au plus par demande de résumé : elle doit rester petite. */
const RECAP_MAX_ENTRIES = 24
/** Étape 609 : une longue conversation gardée entière jusque-là se résume en plusieurs fois, du début vers la fin. */
const RECAP_MAX_PASSES = 4
/** Ce qui est donné au modèle de chaque échange, et ce qui est gardé de sa réponse. */
const PROMPT_LIMIT = 700
const REPLY_LIMIT = 700
export const RECAP_MAX_CHARS = 1800

const exchangeChars = (entry: ConversationEntry): number => entry.transcript.length + entry.reply.length

/**
 * Les échanges à résumer maintenant (vide : rien à faire). Les derniers restent entiers ; les autres, pas encore dans le
 * résumé, attendent d'être assez nombreux — sauf si le tout devient trop long pour la fenêtre du modèle. Étape 609 : avec
 * un plus grand contexte (`budgetChars`), rien n'est résumé tant que la conversation y tient entière.
 */
export function entriesToRecap(
  entries: ConversationEntry[],
  recap: ConversationRecap | null,
  budgetChars: number = CHAT_HISTORY_MAX_CHARS
): ConversationEntry[] {
  const uncovered = recap ? entries.filter((entry) => entry.timestamp > recap.through) : entries
  const older = uncovered.slice(0, Math.max(0, uncovered.length - CHAT_WHOLE_EXCHANGES))
  if (!older.length) return []
  const tooLong = uncovered.reduce((sum, entry) => sum + exchangeChars(entry), 0) > budgetChars
  const enough = budgetChars === CHAT_HISTORY_MAX_CHARS && older.length >= RECAP_BATCH
  return enough || tooLong ? older : []
}

/** La place de la conversation chez le plus petit des modèles qui peuvent répondre au Chat : c'est lui qui a besoin du résumé. */
async function smallestBudget(profile: Profile | null): Promise<number> {
  const chosen = choiceTarget(profile, 'chat')
  const models = chosen ? [chosen] : Object.values(profile?.models ?? {})
  const limits = await Promise.all(models.map((model) => contextLimitOf(model)))
  return Math.min(...limits.map((limit) => (limit ? chatHistoryBudget(limit.comfort) : CHAT_HISTORY_MAX_CHARS)), models.length ? Infinity : CHAT_HISTORY_MAX_CHARS)
}

const shorten = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)} […]` : text)

export function recapMessages(older: ConversationEntry[], recap: ConversationRecap | null): OllamaMessage[] {
  // Un échec d'outil d'il y a dix messages n'apprend rien au modèle, et l'inciterait à le répéter (comme dans converse()).
  const exchanges = older
    .filter((entry) => !isToolFailureText(entry.reply))
    .map((entry) => `Utilisateur : ${shorten(entry.transcript, PROMPT_LIMIT)}\nJaris : ${shorten(entry.reply, REPLY_LIMIT)}`)
  return [
    {
      role: 'system',
      content:
        "Tu tiens à jour le résumé d'une conversation entre un utilisateur et Jaris, son assistant. Jaris n'aura plus que ce " +
        "résumé pour se souvenir du début. Garde ce qui servira pour la suite : ce que l'utilisateur veut, ce qu'il a dit de " +
        'lui et de ses proches, ses choix et ses préférences, ce qui a été décidé, trouvé ou fait. Recopie exactement les noms, ' +
        'nombres, prix, dates et adresses. Dis qui est chaque personne pour lui. Laisse de côté les politesses et les ' +
        "explications générales. N'ajoute ni conseil ni idée de ta part. Écris dans la langue de la conversation, en phrases " +
        "complètes et courtes, 150 mots au plus. Exemple : « L'utilisateur cherche un vélo pour son fils Hugo, 9 ans. Il habite à " +
        "Lyon. Ils ont choisi le modèle bleu à 180 €. » Réponds " +
        'seulement avec le résumé complet.'
    },
    {
      role: 'user',
      content:
        (recap ? `Résumé actuel :\n${recap.text}\n\nÉchanges suivants, à y ajouter :\n\n` : 'Échanges à résumer :\n\n') + exchanges.join('\n\n')
    }
  ]
}

/**
 * Met le résumé d'une conversation à jour si c'est utile. Lancé par la file de la mémoire automatique
 * (extractMemoryFromExchange) : le signal est le sien, une nouvelle demande l'arrête, et il sera refait après la réponse
 * suivante. Ne lève jamais : sans résumé, le Chat envoie les derniers échanges comme avant.
 */
export async function updateConversationRecap(conversationId: string, signal: AbortSignal): Promise<void> {
  try {
    const [entries, saved, profile] = await Promise.all([getConversationEntries(conversationId, 300), getConversationRecap(conversationId), getProfile()])
    const older = entriesToRecap(entries, saved, await smallestBudget(profile)).slice(-RECAP_MAX_ENTRIES * RECAP_MAX_PASSES)
    if (!older.length || signal.aborted) return
    // Le modèle déjà chargé (celui qui vient de répondre), comme la mémoire automatique : jamais un rechargement de plus.
    const model = await preferLoadedModel(Object.values(profile?.models ?? {}), profile?.models?.medium ?? config.ollama.model)
    let recap = saved
    // Enregistré après chaque passe : une nouvelle demande peut arrêter la suite, reprise là après la réponse suivante.
    for (let from = 0; from < older.length; from += RECAP_MAX_ENTRIES) {
      if (signal.aborted) return
      const batch = older.slice(from, from + RECAP_MAX_ENTRIES)
      const message = await chatWithOllama(recapMessages(batch, recap), undefined, model, false, signal)
      const text = message.content.trim()
      if (signal.aborted || !text) return
      recap = { text: shorten(text, RECAP_MAX_CHARS), through: batch[batch.length - 1].timestamp }
      await setConversationRecap(conversationId, recap)
    }
  } catch (err) {
    if (!signal.aborted) console.info(`[résumé] conversation non résumée : ${err instanceof Error ? err.message : String(err)}`)
  }
}
