import { config } from '../config'
import { parseModelThinking, type ModelThinking, type ThinkValue } from '../../shared/effort'
import { DISK_SAFETY_MARGIN_GB, detectFreeDiskGb, getDownloadBudgetGb } from './systemResources'
import { importHuggingFaceModel } from './huggingFaceImport'
import { formatDecimal, t } from '../../shared/i18n'
import type { ModelPullProgress, ReplyNotice } from '../../shared/ipc'

export interface OllamaToolCall {
  function: { name: string; arguments: Record<string, unknown> }
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: OllamaToolCall[]
  /**
   * Raisonnement caché des modèles qui en produisent un (`think`), documenté par l'API Ollama comme
   * "the model's thinking process". Jamais affiché ni renvoyé à l'utilisateur — mais, en streaming, c'est
   * le SEUL signe de vie pendant les longues secondes où le modèle réfléchit avant d'écrire quoi que ce
   * soit (voir onThinking plus bas, étape 99).
   */
  thinking?: string
  /** Images jointes (base64), pour un modèle de vision. */
  images?: string[]
  /** Résultat d'outil (`role: 'tool'`) : le nom de l'outil qui l'a produit — posé à l'envoi par nameToolMessages. */
  tool_name?: string
}

/**
 * Étape 605 (Léo, à la voix avec Muse Glimmer 1.5 : la Calculatrice s'ouvre, puis « Ollama a répondu 500 :
 * glimmer: tool message has no name or call ID ») : le gabarit de ce modèle REFUSE un résultat d'outil qui ne dit pas
 * de quel outil il vient ; les autres s'en passent, donc Jaris ne l'avait jamais précisé. Reproduit avec Ollama
 * 0.40.25 (un petit modèle créé avec le gabarit `glimmer-1.5`) : `tool_name` suffit — le champ documenté par l'API
 * d'Ollama ; `name`, à la façon d'OpenAI, est refusé pareil.
 *
 * Fait ICI, à l'envoi, par où passent toutes les conversations (voix, Chat, téléphone, agent du mode Code, outils MCP
 * rejoués) : chaque résultat prend le nom de l'appel correspondant du message `assistant` qui le précède, dans
 * l'ordre. Un résultat déjà nommé est gardé ; sans appel à qui le rattacher, il part tel quel. Pure.
 */
export function nameToolMessages(messages: OllamaMessage[]): OllamaMessage[] {
  if (!messages.some((message) => message.role === 'tool' && !message.tool_name)) return messages
  let pending: string[] = []
  let last: string | undefined
  return messages.map((message) => {
    if (message.role === 'assistant') {
      pending = (message.tool_calls ?? []).map((call) => call.function.name)
      return message
    }
    if (message.role !== 'tool') return message
    // Plus de résultats que d'appels (ne devrait pas arriver) : le dernier outil appelé, plutôt qu'un refus du modèle.
    const name = message.tool_name ?? pending.shift() ?? last
    if (message.tool_name) pending.shift()
    last = name ?? last
    return name && !message.tool_name ? { ...message, tool_name: name } : message
  })
}

export interface OllamaTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

interface OllamaChatResponse {
  message?: OllamaMessage
  /** Présent sur le dernier fragment : "stop" (fin normale) ou "length" (fenêtre de contexte pleine). */
  done_reason?: string
  // Mesures d'Ollama, en nanosecondes, présentes sur la réponse finale (documentées par /api/chat).
  load_duration?: number
  prompt_eval_count?: number
  prompt_eval_duration?: number
  eval_count?: number
  eval_duration?: number
}

/**
 * Étape 245 : où est passé le temps d'un appel, d'après Ollama lui-même — chargement du modèle en mémoire,
 * lecture de la conversation, écriture (réflexion comprise). En millisecondes. Sert au journal des demandes.
 */
export interface ChatMetrics {
  loadMs?: number
  promptTokens?: number
  promptMs?: number
  outputTokens?: number
  outputMs?: number
  /** Étape 609 : la fenêtre de contexte ouverte pour cette demande. */
  window?: number
  thinkingChars: number
  /** Étape 608 : ce que l'utilisateur doit savoir de cette réponse (coupée, ou début de la conversation pas relu). */
  notice?: ReplyNotice
}

/**
 * Étape 389 : Ollama n'envoie les en-têtes d'une réponse qu'avec son PREMIER fragment. Une demande qui attend son tour
 * (modèle en cours de chargement, toutes les places parallèles prises — 6 modèles sur une seule carte pendant une série
 * de duels) ne reçoit donc rien pendant de longues minutes, et le fetch de Node l'abandonnait au bout de 5 minutes
 * (headersTimeout d'undici) : tout le travail repartait de zéro. Constaté chez Léo : « 500 | 5m0s » dans le journal
 * d'Ollama. main.ts branche ici un dispatcher sans cette limite (une annulation reste possible par le signal).
 */
let chatDispatcher: object | undefined
export function setChatDispatcher(dispatcher: object | undefined): void {
  chatDispatcher = dispatcher
}

function reportMetrics(metrics: ChatMetrics, onMetrics?: (metrics: ChatMetrics) => void): void {
  // Étape 514 : plus aucune vitesse enregistrée pendant l'usage (des questions différentes pour chaque modèle) : seul le
  // test de vitesse (speedTest.ts) en donne une.
  onMetrics?.(metrics)
}

function metricsOf(data: OllamaChatResponse, thinkingChars: number): ChatMetrics {
  const ms = (ns?: number): number | undefined => (typeof ns === 'number' ? Math.round(ns / 1e6) : undefined)
  return {
    loadMs: ms(data.load_duration),
    promptTokens: data.prompt_eval_count,
    promptMs: ms(data.prompt_eval_duration),
    outputTokens: data.eval_count,
    outputMs: ms(data.eval_duration),
    thinkingChars
  }
}

/**
 * Le modèle a rempli TOUTE sa fenêtre de contexte (`done_reason: "length"`) sans rien écrire. Reproduit ici
 * avec un vrai Ollama et un modèle de la famille qwen3.5 (étape 159) : une demande de modification en mode
 * Code (code existant + consigne) plus la réflexion cachée remplissaient les 16384 tokens avant le premier
 * caractère de réponse. Les modèles qwen3.5/3.6 ne peuvent pas « faire glisser » leur contexte (couches
 * récurrentes), donc Ollama s'arrête net au lieu de continuer. Distincte de la réponse vide ordinaire : le
 * modèle est bien installé et a bien travaillé, il a juste manqué de place — l'ancien message (« bien
 * installé ? ») envoyait sur une fausse piste.
 */
/**
 * Étape 452 : le modèle a fini sans rien écrire ni rien appeler (souvent après avoir agi : qwen3.5:9b ouvre le
 * Bloc-notes puis rend une réponse vide). Reconnue par son nom (`name`), pour que converse() puisse annoncer
 * l'action faite au lieu d'une panne.
 */
export class EmptyReplyError extends Error {
  constructor(readonly model: string) {
    super(t('ollama.empty', { model }))
    this.name = 'EmptyReplyError'
  }
}

export class ContextFullError extends Error {
  constructor(
    readonly model: string,
    readonly numCtx: number
  ) {
    super(t('ollama.contextFull', { model, tokens: numCtx }))
    this.name = 'ContextFullError'
  }
}

/**
 * Étape 608 (Léo : « ça se passe quoi si le contexte est au max ? ») : la demande elle-même ne tient pas dans la fenêtre.
 * Par défaut, Ollama coupe alors le DÉBUT du texte sans rien dire et répond quand même (vérifié avec un vrai Ollama
 * 0.40.25 : le code donné en première ligne est « oublié », HTTP 200). Avec `truncate: false`, il refuse et donne le
 * compte exact : requestChat agrandit la fenêtre, et ne montre cette erreur que si le modèle ne peut vraiment pas tout
 * lire. `tokens` : le compte d'Ollama, `null` s'il ne l'a pas donné.
 */
export class PromptTooLongError extends Error {
  constructor(
    readonly model: string,
    readonly numCtx: number,
    readonly tokens: number | null,
    size?: { chars: number; max: number }
  ) {
    super(
      size
        ? t('ollama.promptTooLong', { count: formatDecimal(size.chars, 0), max: formatDecimal(size.max, 0) })
        : t('ollama.promptTooLongUnknown')
    )
    this.name = 'PromptTooLongError'
  }
}

/**
 * Étape 610 : Ollama n'a pas pu réserver la mémoire du modèle avec cette fenêtre. Vu avec le vrai Ollama 0.40.25 : il ne
 * vérifie rien avant, et répond en 500 « insufficient memory (attempted to allocate 22528.00 MB) ».
 */
const MEMORY_REFUSED = /insufficient memory|(?:failed|unable) to allocate|out of memory|not enough memory|requires more system memory/i
export class MemoryRefusedError extends Error {
  constructor(model: string) {
    super(t('ollama.noMemory', { model }))
    this.name = 'MemoryRefusedError'
  }
}

/** Le refus d'Ollama : « request (4024 tokens) exceeds the available context size (2048 tokens) », ou sans les comptes. */
const PROMPT_TOO_LONG = /exceeds? (?:the )?(?:available |maximum )?context/i
const PROMPT_TOKENS = /request \((\d+) tokens\)/i

export type ThinkLevel = 'low' | 'medium' | 'high'

/**
 * Étape 314 : K2 Horizon laisse parfois sa balise de fin de réflexion dans la réponse visible
 * (« </ifm|think>D'accord, ton rappel est programmé… »), quand Ollama n'a pas reconnu le début de la réflexion —
 * 3 réponses de la 7B dans les demandes complètes de Léo du 14/10/2026. Lue à voix haute, la balise devient du
 * charabia ; et tout ce qui la PRÉCÈDE est de la réflexion (en anglais chez la 0.9B), jamais une réponse.
 * `</think>` est traité pareil : même fuite possible chez les modèles qui l'utilisent.
 */
const THINK_END_TAGS = ['</ifm|think>', '</think>']
const LEAKED_THINK_END = /<\/(?:ifm\|)?think>/gi

export function stripLeakedThinking(content: string): string {
  let end = -1
  for (const match of content.matchAll(LEAKED_THINK_END)) end = (match.index ?? 0) + match[0].length
  return end < 0 ? content : content.slice(end).trimStart()
}

/**
 * Ce qui peut déjà s'afficher pendant le streaming : la réponse sans la réflexion fuitée, en retenant une fin qui
 * pourrait être le début d'une balise (« </if » arrivé seul) jusqu'au fragment suivant.
 */
export function visibleReplySoFar(content: string): string {
  const visible = stripLeakedThinking(content)
  // Une balise n'a qu'un « < » : seul le dernier peut commencer une balise encore incomplète.
  const start = visible.lastIndexOf('<')
  const tail = start < 0 ? '' : visible.slice(start).toLowerCase()
  return tail && THINK_END_TAGS.some((tag) => tag.startsWith(tail)) ? visible.slice(0, start) : visible
}

/**
 * `onToken` (étape 48) bascule cet appel en streaming NDJSON (`stream: true`) plutôt que la réponse d'un
 * bloc habituelle : chaque fragment de `message.content` est relayé au fil de l'eau, en plus d'accumuler la
 * réponse complète comme avant (tool_calls compris, présents dans un des derniers fragments plutôt que
 * construits token par token). Sans `onToken` (comportement historique, voix comprise), tout reste identique
 * — un seul appel non-streamé, la réponse complète d'un bloc.
 */
/**
 * Léo (« tout automatique », comme le mode Code) : sans fenêtre imposée par l'appelant, Jaris la calcule pour CHAQUE
 * demande d'après ce qu'il y a à lire (conversation, outils, pages web), plus une réserve pour la réflexion et la
 * réponse, arrondie au palier du dessus. Ollama recharge un modèle dont la fenêtre change (server/sched.go) : la
 * fenêtre ne redescend donc pas tant que le modèle est encore en mémoire (5 min, sa durée de garde par défaut) — elle
 * ne change qu'en franchissant un palier, rarement. Jamais plus que ce que le modèle accepte.
 */
// Premier palier 16k : consignes + outils de Jaris pèsent déjà ~4 500 tokens, plus la réflexion et la réponse —
// presque toute demande de conversation y arrive. Le même plancher pour le préchargement, la vision et la correction
// de la voix évite qu'un modèle partagé soit rechargé entre deux usages (8k pour l'un, 16k pour l'autre).
// Étape 609 (Léo : « pourquoi il va pas jusqu'à 1M même s'il peut ? ») : jusqu'à 1M, si le modèle et la mémoire du PC
// le permettent (contextLimitOf). Mêmes tailles que shared/contextMemory.ts (imposé par test-context-memory.mjs).
export const AUTO_CONTEXT_STEPS = [16384, 32768, 65536, 131072, 262144, 524288, 1048576]
/** Un modèle dont Jaris ne connaît pas le poids : la limite d'avant l'étape 609. */
const UNKNOWN_CONTEXT_MAX = 262144
/** Réflexion + réponse : qwen3.5:9b a rempli 8192 tokens à réfléchir (capture de Léo). */
const AUTO_REPLY_RESERVE = 8192
/** Prudent, comme le mode Code (étape 159) : mieux vaut un palier de trop qu'une fenêtre pleine. */
const AUTO_CHARS_PER_TOKEN = 2.5
const AUTO_STICKY_MS = 5 * 60_000
const recentWindows = new Map<string, { numCtx: number; at: number }>()

/** Tokens estimés d'une demande ; les images (base64) ne comptent pas, elles ne sont pas du texte. */
export function estimateRequestTokens(payload: unknown): number {
  const text = JSON.stringify(payload ?? '', (key, value) => (key === 'images' ? undefined : value)) ?? ''
  return Math.ceil(text.length / AUTO_CHARS_PER_TOKEN)
}

/** Le plus petit palier qui contient `needTokens`. */
export function autoContextStep(needTokens: number): number {
  return AUTO_CONTEXT_STEPS.find((step) => step >= needTokens) ?? AUTO_CONTEXT_STEPS[AUTO_CONTEXT_STEPS.length - 1]
}

/** Fenêtre avec laquelle le modèle est sans doute encore chargé (0 si aucune demande récente). */
function stickyWindow(model: string): number {
  const recent = recentWindows.get(model)
  return recent && Date.now() - recent.at < AUTO_STICKY_MS ? recent.numCtx : 0
}

function rememberWindow(model: string, numCtx: number): void {
  recentWindows.set(model, { numCtx, at: Date.now() })
}

/**
 * Fenêtre automatique pour `model` : sans `payload`, celle avec laquelle il tourne déjà (ou le premier palier) — pour
 * la vision ou le préchargement, qui ne doivent jamais faire recharger un modèle partagé avec la conversation.
 */
export async function autoContextFor(model: string, payload?: unknown): Promise<number> {
  const need = payload === undefined ? 0 : estimateRequestTokens(payload) + AUTO_REPLY_RESERVE
  return fitToModelContext(model, Math.max(autoContextStep(need), stickyWindow(model)))
}

/**
 * Étape 532 (Léo : « tu encourages un modèle qui ne fait que réfléchir avec deux fois plus de place, et pour un modèle
 * qui a commencé, tu ne fais rien… même pour le code, il doit terminer ») : une réponse COMMENCÉE puis coupée par la
 * fenêtre (`done_reason: "length"`) n'est plus gardée coupée. Le modèle la CONTINUE, avec une fenêtre plus grande : la
 * partie déjà écrite lui est renvoyée comme début de SA réponse (dernier message « assistant »), et Ollama enchaîne au
 * caractère près — mesuré avec un vrai Ollama 0.40.18 (lfm3:1.7b, page HTML coupée au milieu d'une règle CSS : suite
 * exacte, avec ou sans réflexion). Une consigne « continue » faisait tout recommencer depuis le début. La suite est
 * relayée à l'écran à la suite du texte déjà affiché. Au plus CONTINUE_MAX fois, et jamais au-delà de CONTINUE_MAX_CTX.
 */
const CONTINUE_MAX = 2
const CONTINUE_MAX_CTX = 65536
/** Réponses rendues coupées par la fenêtre (texte commencé) : marquées ici, sans rien ajouter au message lui-même. */
const cutReplies = new WeakSet<OllamaMessage>()

/** Étape 608 : place gardée pour répondre quand la conversation remplit la plus grande fenêtre du modèle. */
const MIN_REPLY_ROOM = 1024

/**
 * Étape 608 : la demande dépasse la plus grande fenêtre possible. Est-ce le DERNIER message (il ne sera jamais lu en
 * entier : on le dit, avec ce que le modèle peut lire), ou seulement les anciens (Ollama peut les laisser de côté) ?
 * Mesuré avec le compte exact d'Ollama, réparti selon la longueur de chaque partie. `null` : le dernier message tient.
 */
function lastMessageOverflow(body: Record<string, unknown>, numCtx: number, tokens: number | null): { chars: number; max: number } | null {
  const messages = (body.messages as OllamaMessage[] | undefined) ?? []
  const last = messages.map((m) => m.role).lastIndexOf('user')
  if (last < 0) return null
  const estimated = estimateRequestTokens({ messages, tools: body.tools })
  const real = (part: unknown): number => (estimateRequestTokens(part) * (tokens ?? estimated)) / Math.max(1, estimated)
  const chars = messages[last].content.length
  const own = real(messages[last].content)
  const instructions = real({ messages: messages.filter((m) => m.role === 'system'), tools: body.tools })
  const room = numCtx - MIN_REPLY_ROOM - instructions
  if (own <= room || chars === 0) return null
  // Arrondi vers le bas à deux chiffres : « environ 480 000 caractères ».
  const max = Math.max(0, (room / own) * chars)
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, max))) - 1)
  return { chars, max: Math.floor(max / unit) * unit }
}

/** Étape 610 : la taille juste en dessous (jamais moins que le premier palier). */
function autoContextBelow(numCtx: number): number {
  return [...AUTO_CONTEXT_STEPS].reverse().find((step) => step < numCtx) ?? AUTO_CONTEXT_STEPS[0]
}

async function requestChat(
  body: Record<string, unknown>,
  model: string,
  signal?: AbortSignal,
  onToken?: (delta: string) => void,
  onThinking?: (delta: string) => void,
  reportTo?: (metrics: ChatMetrics) => void
): Promise<OllamaMessage> {
  let measured: ChatMetrics | undefined
  const onMetrics = (metrics: ChatMetrics): void => {
    // Étape 609 : la fenêtre ouverte pour cet appel, pour la jauge du contexte.
    measured = { ...metrics, window: numCtx }
    reportTo?.(measured)
  }
  const options = body.options as { num_ctx?: number } | undefined
  const auto = options?.num_ctx === undefined
  // Étape 299 : jamais plus que ce que le modèle lui-même accepte (voir fitToModelContext).
  let numCtx = auto
    ? await autoContextFor(model, { messages: body.messages, tools: body.tools })
    : await fitToModelContext(model, options.num_ctx as number)
  /** La fenêtre suivante : le palier du dessus (automatique) ou le double (fixée par l'appelant), plafonnée. */
  const larger = async (current: number): Promise<number> =>
    fitToModelContext(model, Math.min(auto ? autoContextStep(current + 1) : current * 2, Math.max(current, CONTINUE_MAX_CTX)))
  // Étape 608 : le début de la conversation laissé de côté par Ollama, faute de place (voir send ci-dessous).
  let forgot = false
  /**
   * Étape 608 : Ollama refuse la demande trop longue au lieu de la couper en silence. Fenêtre automatique : agrandie
   * d'après le compte EXACT (l'estimation est trop courte pour le chinois ou le japonais) ; déjà la plus grande : les
   * anciens messages sont laissés de côté si le dernier tient en entier, sinon l'erreur dit ce que le modèle peut lire.
   * Fenêtre fixée par l'appelant (mode Code) : c'est à lui d'en demander une plus grande.
   */
  const send = async (): Promise<OllamaMessage> => {
    for (;;) {
      try {
        return await requestChatWith(body, model, numCtx, signal, onToken, onThinking, onMetrics)
      } catch (err) {
        // Étape 610 : le PC n'a pas la mémoire de cette fenêtre (rien n'est chargé, rien n'est affiché) : la taille du
        // dessous, retenue ensuite (fitToModelContext). Déjà la plus petite : l'erreur dit quoi faire.
        if (err instanceof MemoryRefusedError && numCtx > AUTO_CONTEXT_STEPS[0]) {
          numCtx = autoContextBelow(numCtx)
          continue
        }
        if (!auto || (err as { name?: string } | null)?.name !== 'PromptTooLongError') throw err
        const { tokens } = err as PromptTooLongError
        const bigger = await fitToModelContext(model, autoContextStep((tokens ?? numCtx) + AUTO_REPLY_RESERVE))
        if (bigger > numCtx) {
          numCtx = bigger
          continue
        }
        const overflow = lastMessageOverflow(body, numCtx, tokens)
        if (overflow) throw new PromptTooLongError(model, numCtx, tokens, overflow)
        forgot = true
        return requestChatWith({ ...body, truncate: true }, model, numCtx, signal, onToken, onThinking, onMetrics)
      }
    }
  }
  let message: OllamaMessage
  try {
    message = await send()
  } catch (err) {
    // Fenêtre automatique remplie (souvent par la réflexion) : un seul nouvel essai au palier suivant, que le modèle
    // garde ensuite. Rien n'a été affiché (la fenêtre pleine n'est signalée que sans texte ni outil).
    if (!auto || (err as { name?: string } | null)?.name !== 'ContextFullError') throw err
    const bigger = await fitToModelContext(model, autoContextStep(numCtx + 1))
    if (bigger <= numCtx) throw err
    numCtx = bigger
    message = await send()
  }
  for (let attempt = 0; attempt < CONTINUE_MAX && cutReplies.has(message) && !message.tool_calls?.length; attempt++) {
    const bigger = await larger(numCtx)
    if (bigger <= numCtx) break
    numCtx = bigger
    const messages = [...((body.messages as OllamaMessage[] | undefined) ?? []), { role: 'assistant' as const, content: message.content }]
    let rest: OllamaMessage
    try {
      rest = await requestChatWith({ ...body, messages }, model, numCtx, signal, onToken, onThinking, onMetrics)
    } catch (err) {
      // La suite n'a rien donné (vide, ou fenêtre encore pleine) : la réponse commencée reste ce qu'on a de mieux.
      const name = (err as { name?: string } | null)?.name
      if (name === 'EmptyReplyError' || name === 'ContextFullError' || name === 'PromptTooLongError' || name === 'MemoryRefusedError') break
      throw err
    }
    const joined: OllamaMessage = {
      ...rest,
      content: message.content + rest.content,
      ...(message.thinking || rest.thinking ? { thinking: `${message.thinking ?? ''}${rest.thinking ?? ''}` } : {})
    }
    if (cutReplies.has(rest)) cutReplies.add(joined)
    message = joined
  }
  // Étape 608 : dit à l'appelant, qui l'écrit sous la réponse (Chat) — plus jamais une coupe passée sous silence.
  const notice: ReplyNotice | undefined = cutReplies.has(message) ? 'cut' : forgot ? 'forgot' : undefined
  if (notice) reportTo?.({ ...(measured ?? { thinkingChars: 0 }), notice })
  return message
}

async function requestChatWith(
  body: Record<string, unknown>,
  model: string,
  numCtx: number,
  signal?: AbortSignal,
  onToken?: (delta: string) => void,
  onThinking?: (delta: string) => void,
  onMetrics?: (metrics: ChatMetrics) => void
): Promise<OllamaMessage> {
  // Étape 346 : TOUJOURS en flux côté Ollama, même quand l'appelant attend la réponse entière (voix, mémoire). Sans flux,
  // Ollama ne répond qu'à la toute fin : au-delà de 5 minutes de réflexion (PC sans carte graphique), Node coupait la
  // connexion et Jaris affirmait à tort qu'Ollama n'était pas lancé. En flux, chaque fragment garde la connexion vivante.
  const relays = Boolean(onToken || onThinking)
  const options = body.options as { num_ctx?: number } | undefined
  // Ollama charge le modèle avec cette fenêtre : la suivante en tiendra compte pour ne pas le recharger.
  rememberWindow(model, numCtx)
  // Étape 387 : toujours la même valeur pour un même modèle (Ollama le recharge sinon, comme pour num_ctx).
  const numThread = config.ollama.threadsFor?.(model)
  let response: Response
  try {
    response = await fetch(`${config.ollama.host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Étape 608 : une demande trop longue est refusée, avec son compte exact, au lieu d'être coupée en silence.
        truncate: false,
        ...body,
        // Étape 605 : chaque résultat d'outil dit de quel outil il vient (exigé par Muse Glimmer 1.5).
        ...(Array.isArray(body.messages) ? { messages: nameToolMessages(body.messages as OllamaMessage[]) } : {}),
        ...(options
          ? {
              options: {
                ...options,
                num_ctx: numCtx,
                // Léo (capture d'un duel Code : « Réfléchit… 39 min 41 · 671 122 caractères de réflexion ») : sans
                // limite, Ollama fait glisser la fenêtre d'un modèle qui tourne en rond et il réfléchit SANS FIN. Une
                // réponse (réflexion comprise) ne dépasse jamais sa fenêtre ; arrivée au bout, elle est signalée
                // comme une fenêtre pleine (ContextFullError) au lieu de tourner des heures.
                num_predict: (options as { num_predict?: number }).num_predict ?? numCtx,
                ...(numThread ? { num_thread: numThread } : {})
              }
            }
          : {}),
        stream: true
      }),
      signal,
      ...(chatDispatcher ? { dispatcher: chatDispatcher } : {})
    } as RequestInit)
  } catch (err) {
    throw describeChatFailure(err)
  }

  if (!response.ok) {
    const detail = await response.text()
    if (response.status === 400 && PROMPT_TOO_LONG.test(detail)) {
      throw new PromptTooLongError(model, numCtx, Number(PROMPT_TOKENS.exec(detail)?.[1]) || null)
    }
    if (response.status >= 500 && MEMORY_REFUSED.test(detail)) {
      rememberRefused(model, numCtx)
      throw new MemoryRefusedError(model)
    }
    throw new Error(t('ollama.httpError', { status: response.status, body: detail }))
  }

  if (!response.body) {
    const data = (await response.json()) as OllamaChatResponse
    if (data.done_reason === 'length' && !data.message?.content && !data.message?.tool_calls?.length) {
      throw new ContextFullError(model, numCtx)
    }
    if (!data.message) throw new EmptyReplyError(model)
    reportMetrics(metricsOf(data, data.message.thinking?.length ?? 0), onMetrics)
    const whole: OllamaMessage = { ...data.message, content: stripLeakedThinking(data.message.content ?? '') }
    if (data.done_reason === 'length' && whole.content) cutReplies.add(whole)
    return whole
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  // Étape 314 : ce qui a déjà été relayé à l'écran (jamais la réflexion fuitée, voir visibleReplySoFar).
  let shown = ''
  let toolCalls: OllamaToolCall[] | undefined
  let role: OllamaMessage['role'] = 'assistant'
  let doneReason: string | undefined
  let thinking = ''
  let finalChunk: OllamaChatResponse | undefined

  const handleLine = (raw: string): void => {
    const line = raw.trim()
    if (!line) return
    let chunk: OllamaChatResponse
    try {
      chunk = JSON.parse(line)
    } catch {
      return
    }
    if (chunk.message?.content) {
      content += chunk.message.content
      if (onToken) {
        // Une balise arrivée APRÈS du texte déjà affiché ne peut plus l'effacer à l'écran : la réponse finale
        // (sans la réflexion) le remplace de toute façon à la fin du tour.
        const visible = visibleReplySoFar(content)
        if (visible.length > shown.length && visible.startsWith(shown)) {
          onToken(visible.slice(shown.length))
          shown = visible
        }
      }
    }
    // Jamais accumulé dans la réponse rendue : sert de signe de vie pendant la réflexion (mode Code, étape 99), où
    // plusieurs minutes peuvent s'écouler avant le premier caractère de code.
    if (chunk.message?.thinking) {
      thinking += chunk.message.thinking
      onThinking?.(chunk.message.thinking)
    }
    // Étape 530 : en flux, chaque fragment ne porte que les appels d'outil QU'IL vient de terminer (Ollama,
    // server/routes.go : le parseur rend les appels au fil de l'eau ; sans flux, il les ADDITIONNE). Les remplacer
    // gardait seulement le dernier : « Lance Spotify et monte le son » en un seul message n'ouvrait jamais Spotify.
    if (chunk.message?.tool_calls?.length) toolCalls = [...(toolCalls ?? []), ...chunk.message.tool_calls]
    if (chunk.message?.role) role = chunk.message.role
    if (chunk.done_reason) doneReason = chunk.done_reason
    if (chunk.eval_count !== undefined || chunk.load_duration !== undefined) finalChunk = chunk
  }

  for (;;) {
    let read: Awaited<ReturnType<typeof reader.read>>
    try {
      read = await reader.read()
    } catch (err) {
      throw describeChatFailure(err)
    }
    if (read.done) break
    buffer += decoder.decode(read.value, { stream: true })
    let newlineIndex: number
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      handleLine(buffer.slice(0, newlineIndex))
      buffer = buffer.slice(newlineIndex + 1)
    }
  }
  // Une dernière ligne sans retour à la ligne final n'est jamais perdue.
  handleLine(buffer + decoder.decode())

  content = stripLeakedThinking(content)
  if (!content && !toolCalls) {
    if (doneReason === 'length') throw new ContextFullError(model, numCtx)
    throw new EmptyReplyError(model)
  }
  if (finalChunk) reportMetrics(metricsOf(finalChunk, thinking.length), onMetrics)
  // Sans relais (voix, mémoire), la forme d'avant le flux : la réflexion reste jointe au message, comme une réponse
  // d'un bloc — le canal voix la garde entre deux appels d'outils (étape 233).
  const reply: OllamaMessage = { role, content, tool_calls: toolCalls, ...(!relays && thinking ? { thinking } : {}) }
  // Étape 532 : coupée par la fenêtre après avoir commencé — requestChat la fait continuer.
  if (doneReason === 'length' && content) cutReplies.add(reply)
  return reply
}

/**
 * Étape 346 : une connexion coupée par un DÉLAI (modèle très lent sur cette machine) n'est pas un Ollama arrêté. Seul
 * un refus de connexion (rien n'écoute) dit « pas lancé » ; un délai dit que le modèle est trop lent ; le reste garde
 * son vrai message. Une annulation demandée repart telle quelle.
 */
export class OllamaTooSlowError extends Error {
  constructor() {
    super(t('ollama.tooSlow'))
    this.name = 'OllamaTooSlowError'
  }
}

function describeChatFailure(err: unknown): unknown {
  if ((err as { name?: string } | null)?.name === 'AbortError') return err
  const cause = (err as { cause?: { code?: string } } | null)?.cause
  const code = cause?.code ?? (err as { code?: string } | null)?.code
  if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return new OllamaTooSlowError()
  if (!code || code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EADDRNOTAVAIL') {
    return new Error(t(config.ollama.remote ? 'machine.remote.unreachable' : 'ollama.unreachable', { host: config.ollama.host }))
  }
  return new Error(t('ollama.connectionLost', { detail: code }))
}

/**
 * Un tour d'échange avec Ollama : envoie l'historique (+ outils dispo) et renvoie le message du modèle.
 *
 * Certains modèles (constaté au benchmark local : granite4, entre autres) n'ont pas de mode réflexion et
 * rejettent carrément l'appel avec une erreur si `think` est présent, contrairement à qwen3.5/gemma4 qui le
 * supportent tous les deux. Plutôt que de maintenir à la main une liste des modèles compatibles (fragile,
 * à mettre à jour à chaque nouveau modèle ajouté aux paliers), on retente une fois sans `think` si le
 * premier essai échoue : ça couvre aussi bien les modèles qui le supportent que ceux qui ne le supportent
 * pas, sans avoir à savoir lequel est lequel à l'avance.
 */
export async function chatWithOllama(
  messages: OllamaMessage[],
  tools?: OllamaTool[],
  model: string = config.ollama.model,
  // Étape 191 : aussi un niveau propre au modèle (« xhigh »…) ou true/false, voir shared/effort.ts.
  think: ThinkLevel | ThinkValue = 'medium',
  signal?: AbortSignal,
  // Surcharge ponctuelle de la fenêtre de contexte : la conversation normale tient largement dans la
  // valeur par défaut (OLLAMA_NUM_CTX), mais la génération de code (étape 30) produit un fichier complet
  // puis le relit en entier pour le corriger, ce qui dépasse nettement 4096 tokens.
  // Léo (« tout automatique ») : absent = fenêtre calculée pour cette demande (voir autoContextFor).
  numCtx?: number,
  // Étape 48 : présent uniquement côté Chat (jamais à la voix, qui attend le texte complet avant de le lire
  // à voix haute) — voir requestChat ci-dessus. Un tour qui appelle un outil ne "raconte" en général rien
  // (content vide, tout est dans tool_calls) : ce callback ne reçoit donc quelque chose de visible que sur
  // le tour qui répond vraiment, sans traitement spécial à faire ici pour distinguer les deux cas.
  onToken?: (delta: string) => void,
  /**
   * Fragments du raisonnement caché (étape 99), uniquement consommés comme signe de vie par le mode Code —
   * jamais affichés. Fournir ce callback suffit à passer l'appel en streaming, même sans `onToken`.
   */
  onThinking?: (delta: string) => void,
  /** Étape 245 : mesures d'Ollama pour cet appel (journal des demandes). */
  onMetrics?: (metrics: ChatMetrics) => void
): Promise<OllamaMessage> {
  // Étape 585 (premier essai d'un ami de Léo : « Ollama a répondu 500 … Jinja Exception: System message must be at the
  // beginning ») : le modèle de conversation de certains modèles (les GGUF de Hugging Face rendus par leur gabarit Jinja,
  // Qwen récents en tête) REFUSE toute consigne système qui n'est pas en premier — or Jaris en ajoute en cours de tour
  // (relances, dernière réponse sans outil). Ces modèles-là, reconnus à ce refus, reçoivent désormais UNE consigne
  // système en tête, qui reprend les suivantes à la fin. Ici, la seule porte de toutes les demandes de conversation.
  if (strictSystemModels.has(model)) messages = systemFirst(messages)
  try {
    return await chatWithThinkFallback(messages, tools, model, think, signal, numCtx, onToken, onThinking, onMetrics)
  } catch (err) {
    if (!strictSystemModels.has(model) && SYSTEM_NOT_FIRST.test(err instanceof Error ? err.message : String(err)) && hasLateSystem(messages)) {
      strictSystemModels.add(model)
      return chatWithThinkFallback(systemFirst(messages), tools, model, think, signal, numCtx, onToken, onThinking, onMetrics)
    }
    throw err
  }
}

/** Étape 585 : le refus du gabarit Jinja (Qwen et autres) quand une consigne système n'est pas la première. */
const SYSTEM_NOT_FIRST = /System message must be at the beginning/i
/** Les modèles qui ont refusé une consigne système tardive (le temps que Jaris tourne). */
const strictSystemModels = new Set<string>()

function hasLateSystem(messages: OllamaMessage[]): boolean {
  return messages.some((m, i) => m.role === 'system' && i > 0)
}

/**
 * Toutes les consignes système réunies en UNE, en tête — la première d'abord, les suivantes à la fin, dans leur
 * ordre ; le reste de la conversation inchangé. Sans consigne tardive, les messages sont rendus tels quels.
 */
export function systemFirst(messages: OllamaMessage[]): OllamaMessage[] {
  if (!hasLateSystem(messages)) return messages
  const systems = messages.filter((m) => m.role === 'system').map((m) => m.content).filter((c) => c.trim())
  const rest = messages.filter((m) => m.role !== 'system')
  return systems.length ? [{ role: 'system', content: systems.join('\n\n') }, ...rest] : rest
}

async function chatWithThinkFallback(
  messages: OllamaMessage[],
  tools: OllamaTool[] | undefined,
  model: string,
  think: ThinkLevel | ThinkValue,
  signal: AbortSignal | undefined,
  numCtx: number | undefined,
  onToken: ((delta: string) => void) | undefined,
  onThinking: ((delta: string) => void) | undefined,
  onMetrics: ((metrics: ChatMetrics) => void) | undefined
): Promise<OllamaMessage> {
  const baseBody = { model, messages, tools, options: { num_ctx: numCtx } }
  try {
    // Le raisonnement caché aide nettement à décider d'appeler un outil plutôt que de "raconter" une
    // action sans l'exécuter ; le niveau (low/medium/high) vient du palier de complexité choisi pour la
    // question (voir assistant.ts), pas d'une valeur fixe.
    return await requestChat({ ...baseBody, think }, model, signal, onToken, onThinking, onMetrics)
  } catch (firstErr) {
    // Une requête annulée (l'utilisateur a ajouté une précision pendant la réflexion, voir voicePipeline.ts)
    // ne doit jamais déclencher le second essai sans `think` : ce serait un appel Ollama inutile pour une
    // réponse qui va de toute façon être remplacée par la relance avec la phrase fusionnée.
    if (firstErr instanceof Error && firstErr.name === 'AbortError') throw firstErr
    // Même fenêtre, même modèle : sans `think`, qwen3.5/3.6 réfléchissent quand même (c'est leur mode par
    // défaut) et rempliraient la fenêtre exactement pareil. C'est à l'appelant d'en demander une plus grande.
    if ((firstErr as { name?: string } | null)?.name === 'ContextFullError') throw firstErr
    // Étape 608 : la même demande, sans réflexion, serait tout aussi longue.
    if ((firstErr as { name?: string } | null)?.name === 'PromptTooLongError') throw firstErr
    // Étape 610 : la mémoire manque même avec la plus petite fenêtre ; la réflexion n'y change rien.
    if (firstErr instanceof MemoryRefusedError) throw firstErr
    // Étape 346 : après un délai dépassé, un second essai referait attendre aussi longtemps pour rien.
    if ((firstErr as { name?: string } | null)?.name === 'OllamaTooSlowError') throw firstErr
    try {
      // Sans `think`, aucun fragment de raisonnement n'arrivera : onThinking est quand même
      // transmis, il ne sera simplement jamais appelé.
      return await requestChat(baseBody, model, signal, onToken, onThinking, onMetrics)
    } catch (secondErr) {
      // Le premier message d'erreur est généralement le plus informatif — sauf quand il dit seulement que le
      // modèle refuse la réflexion (ministral, granite...) : la vraie cause est alors la seconde. Vu le
      // 04/10/2026 : un appel d'outil mal formé de ministral-3:3b (500) s'affichait « does not support thinking ».
      throw THINK_REFUSED.test(firstErr instanceof Error ? firstErr.message : String(firstErr)) ? secondErr : firstErr
    }
  }
}

/** Erreur d'Ollama quand un modèle n'a pas de mode réflexion (le champ `think` est alors refusé). */
const THINK_REFUSED = /does not support thinking|thinking is not supported/i

interface OllamaTagsResponse {
  models?: Array<{ name: string; size?: number }>
}

/**
 * Étape 207 : une réponse courte au format imposé (sortie structurée d'Ollama, `format` = schéma JSON), sans
 * réflexion ni outils, à température 0 — pour un petit travail mécanique comme corriger une transcription, où
 * le modèle ne doit rien inventer. Renvoie le texte brut (le JSON), à valider par l'appelant. Même second essai
 * sans `think` que chatWithOllama pour les modèles qui refusent ce champ.
 */
export async function structuredChat(
  messages: OllamaMessage[],
  model: string,
  schema: Record<string, unknown>,
  signal?: AbortSignal,
  /**
   * Étape 294 : la MÊME fenêtre que la conversation quand le modèle est le même. Ollama recharge entièrement un
   * modèle dont la fenêtre demandée change (`needsReload`, server/sched.go) : la correction en 2048 puis la réponse
   * en 8192 rechargeaient le modèle rapide deux fois par phrase dite à Jaris.
   */
  numCtx?: number
): Promise<string> {
  const body = { model, messages, format: schema, options: { temperature: 0, num_ctx: numCtx } }
  try {
    return (await requestChat({ ...body, think: false }, model, signal)).content ?? ''
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) throw err
    return (await requestChat(body, model, signal)).content ?? ''
  }
}

/**
 * Étape 294 — démarrage : attend qu'Ollama réponde (`true`), ou abandonne après `timeoutMs` (`false`). Ne lève jamais.
 */
export async function waitForOllama(timeoutMs: number, intervalMs = 500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const response = await fetch(`${config.ollama.host}/api/tags`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return true
    } catch {
      // Pas encore lancé : on réessaie jusqu'au délai.
    }
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

/**
 * Étape 294 — charge un modèle en mémoire sans rien lui demander (requête vide, méthode documentée par Ollama), pour
 * que la première question n'attende pas son chargement. `numCtx` doit être EXACTEMENT celui des vraies demandes :
 * une autre valeur ferait recharger le modèle à la première question, préchargement perdu. `true` si chargé.
 */
export async function preloadModel(model: string, numCtx?: number, timeoutMs = 120_000, signal?: AbortSignal): Promise<boolean> {
  try {
    // La même fenêtre que les vraies demandes (requestChat) : sinon Ollama rechargerait le modèle.
    const fitted = numCtx === undefined ? await autoContextFor(model) : await fitToModelContext(model, numCtx)
    rememberWindow(model, fitted)
    const response = await fetch(`${config.ollama.host}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: '', options: { num_ctx: fitted } }),
      // Étape 520 (audit) : « Arrêter » n'attend plus la fin d'un chargement (jusqu'à 15 min pour un gros modèle).
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      // Étape 610 : la première question demandera tout de suite la taille du dessous.
      if (response.status >= 500 && MEMORY_REFUSED.test(await response.text().catch(() => ''))) rememberRefused(model, fitted)
      return false
    }
    await response.json().catch(() => null)
    return true
  } catch {
    return false
  }
}

/**
 * Rien n'écoute à l'adresse d'Ollama (serveur arrêté ou pas encore démarré) : fetch lève alors « fetch failed »,
 * un message que personne ne comprend (Léo, « Retester la configuration » sur un autre PC). Remplacé par une phrase
 * qui dit ce qui se passe ; toute autre erreur passe telle quelle.
 */
export function explainOllamaUnreachable(err: unknown): unknown {
  if (!(err instanceof TypeError && err.message === 'fetch failed')) return err
  // Étape 377 : l'Ollama d'une autre machine (duel) — « redémarre ton PC » n'y changerait rien.
  return new Error(t(config.ollama.remote ? 'machine.remote.unreachable' : 'ollama.unreachable', { host: config.ollama.host }))
}

/**
 * Étape 377 : la version d'un Ollama (`GET /api/version`), pour savoir s'il répond et quels modèles il sait charger.
 * Lève une erreur claire s'il ne répond pas, ou si quelque chose d'autre répond à sa place (mauvais port, page d'erreur).
 */
export async function fetchOllamaVersion(timeoutMs = 10_000): Promise<string> {
  const response = await fetch(`${config.ollama.host}/api/version`, { signal: AbortSignal.timeout(timeoutMs) }).catch((err: unknown) => {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(t('machine.remote.timeout', { host: config.ollama.host }))
    }
    if (err instanceof TypeError && err.message === 'fetch failed') throw new Error(t('machine.remote.unreachable', { host: config.ollama.host }))
    throw err
  })
  if (!response.ok) throw new Error(t('machine.remote.http', { status: response.status }))
  const data = (await response.json().catch(() => null)) as { version?: unknown } | null
  if (!data || typeof data.version !== 'string' || !data.version.trim()) throw new Error(t('machine.remote.notOllama'))
  return data.version.trim()
}

export async function listInstalledModels(): Promise<string[]> {
  const response = await fetch(`${config.ollama.host}/api/tags`).catch((err: unknown) => {
    throw explainOllamaUnreachable(err)
  })
  if (!response.ok) throw new Error(t('ollama.listFailed', { status: response.status }))
  const data = (await response.json()) as OllamaTagsResponse
  return (data.models ?? []).map((m) => m.name)
}

/**
 * Métadonnées d'architecture d'un modèle (`POST /api/show`). Les clés de `model_info` sont préfixées par
 * l'architecture du modèle ("llama.block_count", "qwen3.attention.head_count_kv"...) — jamais un nom fixe.
 */
export async function getModelInfo(model: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(`${config.ollama.host}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model })
  })
  if (!response.ok) return null
  const data = (await response.json()) as { model_info?: Record<string, unknown> }
  return data.model_info ?? null
}

/**
 * Étape 191 : ce qu'Ollama annonce de la réflexion d'un modèle (`/api/show` : `capabilities` et, sur les
 * versions récentes, `thinking: { values, default }` — format de la documentation officielle d'Ollama). Mis en
 * cache : la réponse ne change pas tant que le modèle n'est pas retéléchargé, et elle est lue à chaque message.
 */
const thinkingCache = new Map<string, ModelThinking>()

/**
 * Étape 299 (Léo : « on est d'accord que tous les modèles n'ont pas le même contexte ? ») : chaque modèle a son propre
 * maximum (`model_info["<architecture>.context_length"]` dans `/api/show`). La mémoire réglée dans Options vaut pour
 * TOUS les modèles de conversation : sans plafond, un petit modèle pouvait recevoir une fenêtre plus grande que ce
 * qu'il sait lire. Mis en cache par modèle (une seule
 * lecture) ; une lecture impossible ne plafonne rien, exactement le comportement d'avant.
 */
const nativeContextCache = new Map<string, number | null>()

/** Le maximum natif lu dans la réponse de `/api/show`, quelle que soit l'architecture. Pure. */
export function nativeContextFromModelInfo(modelInfo: unknown): number | null {
  if (!modelInfo || typeof modelInfo !== 'object') return null
  for (const [key, value] of Object.entries(modelInfo as Record<string, unknown>)) {
    if (key.endsWith('.context_length') && typeof value === 'number' && value > 0) return value
  }
  return null
}

export async function modelNativeContext(model: string): Promise<number | null> {
  if (nativeContextCache.has(model)) return nativeContextCache.get(model) ?? null
  try {
    const response = await fetch(`${config.ollama.host}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model })
    })
    if (!response.ok) return null
    const data = (await response.json()) as { model_info?: unknown }
    const native = nativeContextFromModelInfo(data?.model_info)
    nativeContextCache.set(model, native)
    return native
  } catch {
    // Ollama injoignable : pas mis en cache, on réessaiera au prochain appel.
    return null
  }
}

/**
 * Étape 609 : ce que ce PC et la personne autorisent pour un modèle (contextLimits.ts, branché par main.ts). `ceiling` :
 * jamais une fenêtre plus grande ; `comfort` : la taille qu'une conversation remplit avant d'être résumée ; `chosen` :
 * réglé dans Options → Modèles, plutôt qu'automatique.
 */
export interface ContextLimit {
  ceiling: number
  comfort: number
  chosen: boolean
}
let contextLimitSource: ((model: string) => Promise<ContextLimit | null>) | null = null
export function setContextLimitSource(source: ((model: string) => Promise<ContextLimit | null>) | null): void {
  contextLimitSource = source
}

/** `null` : limites inconnues (modèle hors du catalogue, lecture ratée), ou travail envoyé à une autre machine. */
export async function contextLimitOf(model: string): Promise<ContextLimit | null> {
  if (!contextLimitSource || config.ollama.remote) return null
  return contextLimitSource(model).catch(() => null)
}

/** Étape 610 : la fenêtre que la mémoire LIBRE permet maintenant (contextFittingNow, contextLimits.ts). */
let freeMemorySource: ((model: string, numCtx: number) => Promise<number>) | null = null
export function setFreeMemorySource(source: ((model: string, numCtx: number) => Promise<number>) | null): void {
  freeMemorySource = source
}
/** Fenêtres refusées faute de mémoire : pas redemandées tout de suite (la mémoire peut se libérer ensuite). */
const REFUSED_MS = 10 * 60_000
const refusedWindows = new Map<string, { numCtx: number; at: number }>()
function rememberRefused(model: string, numCtx: number): void {
  recentWindows.delete(model)
  refusedWindows.set(model, { numCtx, at: Date.now() })
}

/** La fenêtre demandée, ramenée au maximum du modèle, à ce que la mémoire du PC tient et au réglage de la personne. */
export async function fitToModelContext(model: string, numCtx: number): Promise<number> {
  const [native, limit] = await Promise.all([modelNativeContext(model), contextLimitOf(model)])
  const refused = refusedWindows.get(model)
  const belowRefused = refused && Date.now() - refused.at < REFUSED_MS ? autoContextBelow(refused.numCtx) : Number.POSITIVE_INFINITY
  const fitted = Math.min(numCtx, native ?? Number.POSITIVE_INFINITY, limit?.ceiling ?? UNKNOWN_CONTEXT_MAX, belowRefused)
  // La mémoire libre n'est relue que si la fenêtre GRANDIT : un modèle déjà chargé avec elle a déjà sa place.
  if (!freeMemorySource || config.ollama.remote || fitted <= AUTO_CONTEXT_STEPS[0] || fitted <= stickyWindow(model)) return fitted
  return Math.min(fitted, await freeMemorySource(model, fitted).catch(() => fitted))
}

export async function getModelThinking(model: string): Promise<ModelThinking | null> {
  const cached = thinkingCache.get(model)
  if (cached) return cached
  try {
    const response = await fetch(`${config.ollama.host}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model })
    })
    if (!response.ok) return null
    const meta = parseModelThinking(await response.json())
    thinkingCache.set(model, meta)
    return meta
  } catch {
    return null
  }
}

interface OllamaPullProgress {
  status?: string
  /** Couche du modèle concernée : Ollama télécharge les couches l'une après l'autre, chacune avec son total. */
  digest?: string
  total?: number
  completed?: number
  error?: string
}

/** Avancement d'un téléchargement (configuration, CapacityScan.tsx) ; `null` quand il est fini, réussi ou non. */
export type PullProgressListener = (progress: ModelPullProgress | null) => void

/**
 * Pourcentage AFFICHÉ d'un téléchargement, à partir des octets reçus et du total connu jusqu'ici. Ollama télécharge
 * les fichiers d'un modèle l'un après l'autre sans annoncer les suivants : le total grandit en route, et le
 * pourcentage brut recule (100 % → 87 % quand le lecteur d'images de MAI-UI 8B commence). Celui-ci ne recule jamais,
 * plafonne à 99 % tant que le téléchargement n'est pas fini (Ollama vérifie encore les fichiers après le dernier
 * octet), et `nextFile` dit qu'un fichier de plus est en cours pendant que la barre attend que les octets la
 * rattrapent — sans quoi une barre immobile se lirait comme un blocage.
 */
export function createPullPercent(): (completed: number, total: number) => { percent: number; nextFile: boolean } {
  let shown = 0
  return (completed, total) => {
    const raw = total > 0 ? Math.floor((Math.min(completed, total) / total) * 100) : 0
    const nextFile = raw < shown
    shown = Math.min(99, Math.max(shown, raw))
    return { percent: shown, nextFile }
  }
}

/**
 * Levée par pullModelIfMissing quand la taille réelle du modèle (révélée par le manifeste Ollama en plein
 * téléchargement) dépasse VRAM+RAM combinées de la machine : ce modèle ne pourrait de toute façon jamais
 * tourner ici, quelle que soit la vitesse acceptée. `requiredGb`/`budgetGb` exposés pour que l'appelant
 * puisse construire son propre message (ex: "aucun modèle ne rentre du tout" si même le plus petit candidat
 * d'un palier déclenche cette erreur).
 */
export class ModelTooLargeError extends Error {
  readonly model: string
  readonly requiredGb: number
  readonly budgetGb: number

  constructor(model: string, requiredGb: number, budgetGb: number) {
    super(t('ollama.tooLarge', { model, required: formatDecimal(requiredGb, 1), budget: formatDecimal(budgetGb, 1) }))
    this.name = 'ModelTooLargeError'
    this.model = model
    this.requiredGb = requiredGb
    this.budgetGb = budgetGb
  }
}

/**
 * Levée par pullModelIfMissing quand la taille réelle du modèle dépasse l'espace disque LIBRE de la
 * machine — contrainte distincte de ModelTooLargeError (VRAM+RAM, "peut-il tourner ?") : un modèle peut très
 * bien tenir en RAM une fois chargé tout en étant impossible à télécharger faute de place sur le disque.
 */
export class DiskFullError extends Error {
  readonly model: string
  readonly requiredGb: number
  readonly freeDiskGb: number

  constructor(model: string, requiredGb: number, freeDiskGb: number) {
    super(t('ollama.diskFull', { model, required: formatDecimal(requiredGb, 1), free: formatDecimal(freeDiskGb, 1) }))
    this.name = 'DiskFullError'
    this.model = model
    this.requiredGb = requiredGb
    this.freeDiskGb = freeDiskGb
  }
}

/**
 * Télécharge `model` via Ollama s'il n'est pas déjà installé, avec une vraie progression (%) affichée au
 * fil de l'eau. `stream: true` (et non `false` comme avant) : un modèle de plusieurs Go pouvant prendre
 * plusieurs minutes, une requête non-streamée reste bloquée en silence jusqu'à la toute fin du
 * téléchargement, sans aucun retour visuel entre-temps — donnant l'impression que rien ne se passe alors
 * que ça télécharge bien en arrière-plan. Ollama renvoie une ligne JSON par mise à jour (format NDJSON),
 * une par "couche" du modèle (le pourcentage repart donc à 0 à chaque nouvelle couche, comme dans `ollama
 * pull` en ligne de commande).
 *
 * Deux filtres de taille universels, vérifiés dès que le manifeste révèle la taille réelle du modèle
 * (`progress.total`, disponible avant la fin du téléchargement) : VRAM+RAM combinées (peut-il TOURNER, voir
 * getDownloadBudgetGb) et espace disque libre (peut-il seulement être TÉLÉCHARGÉ, voir detectFreeDiskGb) —
 * deux contraintes indépendantes, un modèle peut échouer l'une sans échouer l'autre. `detectFreeDiskGb` est
 * relu à CHAQUE appel (pas mis en cache) : contrairement à la VRAM/RAM, l'espace disque diminue au fil des
 * téléchargements successifs, donc chaque nouveau modèle doit revérifier l'état actuel, pas une valeur
 * figée au tout début. Quel que soit l'appelant (choix automatique d'un palier, mode Code, benchmark...),
 * aucun modèle n'y échappe : ces filets de sécurité vivent ici, au point d'entrée unique de tout
 * téléchargement de Jaris.
 */
/** Ollama liste un modèle sans tag sous `:latest` (`hf.co/org/depot` -> `hf.co/org/depot:latest`). */
function withTag(model: string): string {
  const lastSegment = model.slice(model.lastIndexOf('/') + 1)
  return lastSegment.includes(':') ? model : `${model}:latest`
}

/**
 * Étape 289 : réparation branchée par main.ts (ollamaModelsVariable.repairOllamaModelsView), pour ne pas importer ici
 * le démarrage d'Ollama. Vrai si Ollama, qui ne voyait plus aucun modèle du disque, les voit de nouveau.
 */
let modelsViewRepair: (() => Promise<boolean>) | null = null
export function setModelsViewRepair(repair: (() => Promise<boolean>) | null): void {
  modelsViewRepair = repair
}

/**
 * Étape 313 : la même vérification avant le test des modèles, dont le script télécharge lui-même (sans passer par
 * pullModelIfMissing). Après une mise à jour d'Ollama, son appli relance le serveur avec SON réglage d'emplacement :
 * chez Léo, trois modèles téléchargés pour rien puis « model not found » sur toutes leurs questions.
 */
export async function repairModelsViewIfNeeded(): Promise<boolean> {
  try {
    return modelsViewRepair ? await modelsViewRepair() : false
  } catch {
    return false
  }
}

export async function pullModelIfMissing(
  model: string,
  onStatus?: (message: string) => void,
  onProgress?: PullProgressListener,
  // Étape 355 (Duel) : arrêter la session arrête aussi le téléchargement en cours.
  signal?: AbortSignal
): Promise<boolean> {
  // Étape 365 : `true` seulement si le modèle a vraiment été téléchargé ; `false` s'il était déjà là (le Duel ne propose
  // de supprimer que ce qu'il a lui-même téléchargé, jamais un modèle présent avant la session).
  let installed = await listInstalledModels()
  // Aucun modèle annoncé alors qu'il y en a sur le disque : Ollama regarde le mauvais chemin (étape 289, Léo : un
  // téléchargement « réussi » en 2 s, puis « model not found »). Retélécharger n'y changerait rien.
  // Étape 377 : jamais pour l'Ollama d'une autre machine — la réparation agit sur le dossier et l'Ollama de CE PC.
  if (installed.length === 0 && !config.ollama.remote && modelsViewRepair && (await modelsViewRepair())) installed = await listInstalledModels()
  if (installed.includes(model) || installed.includes(withTag(model))) return false

  try {
    await pullWithOllama(model, onStatus, onProgress, signal)
    return true
  } catch (err) {
    if (signal?.aborted) throw err
    // Étape 139 : Ollama 0.34.2 bloque tout `pull hf.co/...` (redirection entre hôtes, voir
    // huggingFaceImport.ts). Plutôt que d'abandonner ce modèle, Jaris le récupère lui-même depuis Hugging
    // Face, à l'identique. Jamais pour un manque de place (VRAM/disque) : réessayer n'y changerait rien.
    if (!model.startsWith('hf.co/') || err instanceof ModelTooLargeError || err instanceof DiskFullError) throw err
    // Phrase courte : l'erreur brute d'Ollama contient une URL de plusieurs centaines de caractères.
    onProgress?.(null)
    onStatus?.(t('ollama.pull.hfFallback', { model }))
    try {
      await importHuggingFaceModel(model, onStatus, signal)
      return true
    } catch (importErr) {
      if (signal?.aborted) throw importErr
      if (importErr instanceof ModelTooLargeError || importErr instanceof DiskFullError) throw importErr
      // Les deux voies ont échoué : on remonte l'erreur d'ORIGINE (celle d'Ollama, que runQuickSetup sait
      // reconnaître pour retomber sur le modèle suivant), complétée de la raison du second échec.
      throw new Error(
        t('ollama.importAlsoFailed', {
          error: err instanceof Error ? err.message : String(err),
          importError: importErr instanceof Error ? importErr.message : String(importErr)
        })
      )
    }
  } finally {
    // Fin de ce téléchargement, réussi ou non : la barre de progression disparaît (sinon elle resterait affichée,
    // figée, pendant l'installation du modèle suivant ou du modèle d'image).
    onProgress?.(null)
  }
}

async function pullWithOllama(
  model: string,
  onStatus?: (message: string) => void,
  onProgress?: PullProgressListener,
  signal?: AbortSignal
): Promise<void> {

  // Étape 377 : sur une autre machine, ni la mémoire ni le disque de CE PC ne comptent — son Ollama refuse lui-même un
  // téléchargement qui ne tient pas sur SON disque.
  const remote = config.ollama.remote
  const budgetGb = remote ? Number.POSITIVE_INFINITY : await getDownloadBudgetGb()
  const freeDiskGb = remote ? null : await detectFreeDiskGb()

  onStatus?.(t('ollama.pull.start', { model }))
  const controller = new AbortController()
  const response = await fetch(`${config.ollama.host}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: model, stream: true }),
    signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  }).catch((err: unknown) => {
    throw explainOllamaUnreachable(err)
  })
  if (!response.ok || !response.body) {
    throw new Error(t('ollama.pull.httpError', { model, status: response.status }))
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let sizeChecked = false
  // Ollama envoie l'avancement couche par couche (le gros fichier du modèle, puis quelques petits fichiers) : la
  // taille affichée porte sur le TOTAL, sinon elle retombait à 0 % après le gros fichier.
  const layers = new Map<string, { completed: number; total: number }>()
  // Ce total grandit à chaque nouveau fichier, qu'Ollama n'annonce pas d'avance (il les télécharge l'un après
  // l'autre, server/images.go). Un second GROS fichier (le lecteur d'images de MAI-UI 8B : 0,75 Go après 5,0 Go)
  // ferait retomber le pourcentage de 100 à 87 : celui qu'on affiche ne recule jamais, et reste sous 100 tant que
  // le téléchargement n'est pas fini (vérification comprise).
  const shown = createPullPercent()
  let lastPercentSaid = -1
  let nextFileSaid = false
  let lastStep = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let newlineIndex: number
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIndex).trim()
      buffer = buffer.slice(newlineIndex + 1)
      if (!line) continue

      let progress: OllamaPullProgress
      try {
        progress = JSON.parse(line)
      } catch {
        continue
      }

      if (progress.error) throw new Error(t('ollama.pull.failed', { model, error: progress.error }))

      if (!sizeChecked && progress.total) {
        sizeChecked = true
        const requiredGb = progress.total / 1024 ** 3
        if (requiredGb > budgetGb) {
          controller.abort()
          throw new ModelTooLargeError(model, requiredGb, budgetGb)
        }
        if (freeDiskGb !== null) {
          const diskBudgetGb = Math.max(0, freeDiskGb - DISK_SAFETY_MARGIN_GB)
          if (requiredGb > diskBudgetGb) {
            controller.abort()
            throw new DiskFullError(model, requiredGb, diskBudgetGb)
          }
        }
      }

      if (progress.total && progress.completed !== undefined) {
        layers.set(progress.digest ?? progress.status ?? '', { completed: Math.min(progress.completed, progress.total), total: progress.total })
        let completed = 0
        let total = 0
        for (const layer of layers.values()) {
          completed += layer.completed
          total += layer.total
        }
        const { percent, nextFile } = shown(completed, total)
        // La ligne de texte (journal, mode Code) : chaque pourcentage une seule fois, et « fichier suivant » une fois
        // par fichier — jamais « 99 % » répété après, qui ferait une ligne de plus sans rien apprendre.
        if (nextFile && !nextFileSaid) onStatus?.(t('ollama.pull.nextFile', { model }))
        else if (!nextFile && percent > lastPercentSaid) {
          lastPercentSaid = percent
          onStatus?.(t('ollama.pull.progress', { model, percent }))
        }
        nextFileSaid = nextFile
        // Au millième près : pendant un fichier suivant, le pourcentage ne bouge plus, la taille reçue si.
        const step = `${percent}|${nextFile}|${Math.floor((completed / total) * 1000)}`
        if (step !== lastStep) {
          lastStep = step
          onProgress?.({ model, completed, total, percent, nextFile })
        }
      } else if (progress.status) {
        onStatus?.(t('common.labelValue', { label: model, value: progress.status }))
      }
    }
  }
}

/**
 * Désinstalle `model` via l'API HTTP d'Ollama (DELETE /api/delete), plutôt qu'en lançant `ollama rm` en
 * sous-process : reste cohérent avec le reste de ce fichier (tout en HTTP) et évite tout risque de fenêtre
 * de console qui flashe sous Windows pour un simple appel de nettoyage.
 */
export async function deleteModel(model: string): Promise<void> {
  const response = await fetch(`${config.ollama.host}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: model })
  })
  if (!response.ok) {
    throw new Error(t('ollama.delete.failed', { model, status: response.status }))
  }
}

/**
 * Le modèle est-il déjà chargé en mémoire (`/api/ps`) ? Étape 291 (Léo : « pourquoi tu mets aucune nouvelle du modèle
 * depuis 20 s, et après il écrit ») : avant son premier mot, un modèle peut passer de longues secondes à se charger,
 * puis à lire la demande — sans rien envoyer. Le savoir permet de DIRE « Charge le modèle… » au lieu d'un silence
 * annoncé comme suspect. `null` si Ollama ne répond pas (on ne sait pas).
 */
export async function isModelLoaded(model: string): Promise<boolean | null> {
  try {
    const response = await fetch(`${config.ollama.host}/api/ps`, { signal: AbortSignal.timeout(2000) })
    if (!response.ok) return null
    const data = (await response.json()) as { models?: { name?: string; model?: string }[] }
    const wanted = withTag(model)
    return (data.models ?? []).some((m) => withTag(m.model ?? m.name ?? '') === wanted)
  } catch {
    return null
  }
}

/**
 * Modèles qu'Ollama garde chargés (`/api/ps`), avec la mémoire vidéo qu'ils occupent — et (étape 456) leur taille
 * totale : un modèle dont la taille dépasse sa part en mémoire vidéo déborde sur le processeur. `null` si Ollama ne
 * répond pas.
 */
export async function loadedOllamaModels(): Promise<{ model: string; vramGb: number; sizeGb: number }[] | null> {
  try {
    const response = await fetch(`${config.ollama.host}/api/ps`, { signal: AbortSignal.timeout(2000) })
    if (!response.ok) return null
    const data = (await response.json()) as { models?: { name?: string; model?: string; size?: number; size_vram?: number }[] }
    return (data.models ?? [])
      .map((m) => {
        const vramGb = Math.max(0, Number(m.size_vram) || 0) / 1024 ** 3
        return { model: m.model ?? m.name ?? '', vramGb, sizeGb: Math.max(vramGb, (Number(m.size) || 0) / 1024 ** 3) }
      })
      .filter((m) => m.model)
  } catch {
    return null
  }
}

/**
 * Étape 346 (« chaque phrase dite à voix haute recharge deux modèles ») : parmi les modèles de Jaris, celui qu'Ollama a
 * déjà en mémoire — sinon `preferred`. Sur une carte où le Rapide et le Moyen ne tiennent pas ensemble, utiliser le
 * Rapide pour corriger la phrase puis le Moyen pour répondre les rechargeait tous les deux à chaque phrase.
 */
export async function preferLoadedModel(candidates: string[], preferred: string): Promise<string> {
  const loaded = await loadedOllamaModels()
  if (!loaded?.length) return preferred
  const wanted = new Set(candidates.map(withTag))
  if (loaded.some((m) => withTag(m.model) === withTag(preferred))) return preferred
  const hit = loaded.find((m) => wanted.has(withTag(m.model)))
  return hit ? (candidates.find((c) => withTag(c) === withTag(hit.model)) ?? preferred) : preferred
}

/**
 * Décharge de la mémoire (carte graphique et RAM) tous les modèles qu'Ollama garde « au chaud » (étape 173,
 * génération d'images) : Ollama garde un modèle chargé plusieurs minutes après une réponse, et le modèle de
 * dessin ne tiendrait pas en plus sur une carte 8 Go. `keep_alive: 0` sur /api/generate est la méthode
 * documentée par Ollama pour décharger un modèle tout de suite. Ne lève jamais : Ollama injoignable = rien
 * de chargé, donc rien à libérer. Renvoie les modèles déchargés (pour le journal).
 */
export async function unloadOllamaModels(): Promise<string[]> {
  try {
    const response = await fetch(`${config.ollama.host}/api/ps`)
    if (!response.ok) return []
    const data = (await response.json()) as { models?: { name?: string; model?: string }[] }
    const loaded = (data.models ?? []).map((m) => m.model ?? m.name ?? '').filter(Boolean)
    await Promise.all(
      loaded.map((model) =>
        fetch(`${config.ollama.host}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, keep_alive: 0 })
        }).catch(() => undefined)
      )
    )
    return loaded
  } catch {
    return []
  }
}
