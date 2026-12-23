import type { ContextUsage } from '../../shared/ipc'
import type { ChatMetrics, OllamaMessage } from './ollama'

/**
 * Étape 609 (Léo : « ajoute un truc pour voir le contexte, comme Claude ») : ce qui remplit le contexte du modèle, pour la
 * jauge du Chat et du mode Code. Les totaux sont ceux d'Ollama (`prompt_eval_count` compte TOUTE la demande, partie en
 * cache comprise, étape 299) ; Ollama ne dit pas ce que pèse chaque partie : son total est réparti selon leur longueur.
 */

/** Un résultat d'outil de l'agent du mode Code (repoAgent.ts), ou un document joint au Chat (documentPrompt). */
const FILE_MESSAGE = /^(?:Résultat de \S+ :|Document « )/
/** Un fichier donné au modèle dans la demande (mode Code : la page actuelle). */
const FENCED = /```[\s\S]*?(?:```|$)/g

export function contextUsageOf(
  model: string,
  messages: Pick<OllamaMessage, 'role' | 'content' | 'tool_calls'>[],
  tools: unknown,
  metrics: ChatMetrics | undefined
): ContextUsage | null {
  if (!metrics?.promptTokens || !metrics.window) return null
  let instructions = tools ? JSON.stringify(tools).length : 0
  let documents = 0
  let conversation = 0
  for (const message of messages) {
    const length = message.content.length + (message.tool_calls?.length ? JSON.stringify(message.tool_calls).length : 0)
    if (message.role === 'system') instructions += length
    else if (message.role === 'tool' || FILE_MESSAGE.test(message.content)) documents += length
    else {
      const files = message.role === 'user' ? [...message.content.matchAll(FENCED)].reduce((sum, match) => sum + match[0].length, 0) : 0
      documents += files
      conversation += length - files
    }
  }
  const total = Math.max(1, instructions + documents + conversation)
  const share = (chars: number): number => Math.round((metrics.promptTokens! * chars) / total)
  const reply = metrics.outputTokens ?? 0
  const parts = { instructions: share(instructions), documents: share(documents), conversation: 0, reply }
  // Le reste, pour que la somme des parties soit exactement le total d'Ollama malgré les arrondis.
  parts.conversation = Math.max(0, metrics.promptTokens - parts.instructions - parts.documents)
  return { model, window: metrics.window, used: metrics.promptTokens + reply, parts }
}
