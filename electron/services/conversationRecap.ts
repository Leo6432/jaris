import { config } from '../config'
import { chatWithOllama, preferLoadedModel, type OllamaMessage } from './ollama'
import { getConversationEntries, getConversationRecap, setConversationRecap } from './conversationStore'
import { getProfile } from './profileStore'
import { isToolFailureText } from './assistant'
import type { ConversationEntry, ConversationRecap } from '../../shared/ipc'
import { CHAT_HISTORY_MAX_CHARS, CHAT_WHOLE_EXCHANGES } from './conversationSession'

/**
 * Étape 606 : le début d'une longue conversation du Chat, résumé. Jaris n'envoyait au modèle que les 6 derniers
 * échanges : au 7e, ce que Léo avait dit au premier (« c'est pour ma sœur, budget 200 € ») n'existait plus pour lui, alors
 * que le fil l'affichait toujours. Maintenant, ce qui sort des derniers échanges passe d'abord dans un résumé, écrit par
 * le même modèle APRÈS sa réponse (jamais pendant que Léo attend), et envoyé avec les échanges entiers.
 */

/** Autant d'échanges sortis des derniers avant de résumer : un résumé tous les 4 échanges, pas un à chaque message. */
export const RECAP_BATCH = 4
/** Une vieille conversation jamais résumée : ses derniers échanges seulement, la demande doit rester petite. */
const RECAP_MAX_ENTRIES = 24
/** Ce qui est donné au modèle de chaque échange, et ce qui est gardé de sa réponse. */
const PROMPT_LIMIT = 700
const REPLY_LIMIT = 700
export const RECAP_MAX_CHARS = 1800

const exchangeChars = (entry: ConversationEntry): number => entry.transcript.length + entry.reply.length

/**
 * Les échanges à résumer maintenant (vide : rien à faire). Les derniers restent entiers ; les autres, pas encore dans le
 * résumé, attendent d'être assez nombreux — sauf si le tout devient trop long pour la fenêtre du modèle.
 */
export function entriesToRecap(entries: ConversationEntry[], recap: ConversationRecap | null): ConversationEntry[] {
  const uncovered = recap ? entries.filter((entry) => entry.timestamp > recap.through) : entries
  const older = uncovered.slice(0, Math.max(0, uncovered.length - CHAT_WHOLE_EXCHANGES))
  if (!older.length) return []
  const tooLong = uncovered.reduce((sum, entry) => sum + exchangeChars(entry), 0) > CHAT_HISTORY_MAX_CHARS
  return older.length >= RECAP_BATCH || tooLong ? older : []
}

const shorten = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)} […]` : text)

export function recapMessages(older: ConversationEntry[], recap: ConversationRecap | null): OllamaMessage[] {
  // Un échec d'outil d'il y a dix messages n'apprend rien au modèle, et l'inciterait à le répéter (comme dans converse()).
  const exchanges = older
    .filter((entry) => !isToolFailureText(entry.reply))
    .slice(-RECAP_MAX_ENTRIES)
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
    const [entries, recap] = await Promise.all([getConversationEntries(conversationId, 300), getConversationRecap(conversationId)])
    const older = entriesToRecap(entries, recap)
    if (!older.length || signal.aborted) return
    const profile = await getProfile()
    // Le modèle déjà chargé (celui qui vient de répondre), comme la mémoire automatique : jamais un rechargement de plus.
    const model = await preferLoadedModel(Object.values(profile?.models ?? {}), profile?.models?.medium ?? config.ollama.model)
    if (signal.aborted) return
    const message = await chatWithOllama(recapMessages(older, recap), undefined, model, false, signal)
    const text = message.content.trim()
    if (signal.aborted || !text) return
    await setConversationRecap(conversationId, { text: shorten(text, RECAP_MAX_CHARS), through: older[older.length - 1].timestamp })
  } catch (err) {
    if (!signal.aborted) console.info(`[résumé] conversation non résumée : ${err instanceof Error ? err.message : String(err)}`)
  }
}
