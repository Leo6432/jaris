import { mkdir, readdir, readFile, rm, writeFile } from 'fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'path'
import { config } from '../config'
import { contextUsageOf } from './contextUsage'
import { chatWithOllama, contextLimitOf, fitToModelContext, getModelInfo, getModelThinking, isModelLoaded, listInstalledModels, pullModelIfMissing, ModelTooLargeError, DiskFullError, type ChatMetrics, type OllamaMessage, type OllamaTool, type ThinkLevel } from './ollama'
import { chosenThink, equivalentThink, type ThinkValue } from '../../shared/effort'
import { addCssFix, extractCssFix, fixMessages } from './appearanceFix'
import { pickBestCodeModel } from './hardwareScan'
import { getProfile } from './profileStore'
import { IMAGE_FOR_CODE_SYSTEM_PROMPT, describeImage } from './vision'
import type { CodeActivity, CodeGenProgress, CodeLiveWrite, ContextUsage, GeneratedApp, GeneratedAppSummary, Profile } from '../../shared/ipc'
import { diffLines } from '../../shared/lineDiff'
import { getDataRoot } from './dataLocation'
import { writeFileAtomic } from './atomicFile'
import type { CodeHistoryEntry } from '../../shared/codeConversations'
import { findInlineScriptSyntaxErrors, type InlineScriptProblem } from './scriptSyntax'
import { formatDecimal, t } from '../../shared/i18n'

/**
 * Fenêtre de contexte dédiée à la génération de code : le modèle doit produire un fichier HTML complet
 * (souvent 200+ lignes), puis le relire EN ENTIER pour le corriger à la passe suivante. La valeur par
 * défaut de la conversation tronquerait le fichier en pleine relecture.
 *
 * Étape 159 (Léo : une application générée, puis une demande de correction → « Réponse vide d'Ollama ») :
 * une fenêtre FIXE de 16384 ne suffisait plus dès qu'on modifie une application existante. Le fichier
 * actuel entre dans la demande, le fichier modifié doit en ressortir, et la réflexion cachée passe avant :
 * reproduit avec un vrai Ollama et un modèle qwen3.5, la réflexion remplissait la fenêtre avant le premier
 * caractère de code (`done_reason: "length"`, 0 caractère écrit). Pire, une demande PLUS grande que la
 * fenêtre est coupée sans prévenir par Ollama (mesuré : 2 500 tokens envoyés, 1 026 lus) — le modèle ne
 * voit alors plus qu'une partie du code. La fenêtre est donc désormais calculée d'après ce qui doit
 * réellement y tenir (computeCodeNumCtx), jamais en dessous de l'ancienne valeur fixe.
 */
const CODE_NUM_CTX_MIN = 16384
/**
 * Plafond : au-delà, une seule application ne devrait jamais en avoir besoin, et le cache K/V d'un modèle
 * classique (non hybride) coûterait plusieurs Go de mémoire vidéo de plus. Abaissé encore à la limite du
 * modèle lui-même quand Ollama la donne.
 */
const CODE_NUM_CTX_MAX = 65536
/**
 * Caractères par token, volontairement pessimiste : mesuré avec le tokenizer qwen3.5 (étape 159), du CSS
 * donne 2,9 caractères par token, du JavaScript 3,6, du français 3,8. Un HTML généré est surtout du CSS et
 * du JavaScript — 2,5 laisse de la marge sans surestimer grossièrement.
 */
const CODE_CHARS_PER_TOKEN = 2.5
/**
 * Place gardée pour la réflexion cachée (`think: 'high'`), qui passe AVANT le premier caractère de code. Sa
 * longueur réelle varie d'une demande à l'autre : si elle déborde, la nouvelle tentative de runModelStep
 * (fenêtre doublée) prend le relais.
 */
const CODE_THINKING_RESERVE_TOKENS = 8192
/**
 * Taille attendue d'une application NOUVELLE (aucun fichier existant pour s'en faire une idée). Avec les
 * consignes réelles (~4 000 caractères), une nouvelle application retombe exactement sur l'ancienne fenêtre
 * de 16384 — celle qui fonctionnait déjà : seules les modifications et les relectures de gros fichiers
 * reçoivent plus.
 */
const NEW_APP_EXPECTED_CHARS = 12000
/** Arrondi de la fenêtre : un multiple rond évite de recharger le modèle pour quelques tokens d'écart. */
const CODE_NUM_CTX_GRANULARITY = 4096

/**
 * La fenêtre de contexte d'un appel : la demande (messages) + la réponse attendue (le fichier complet, avec
 * 30 % de marge pour ce que la modification ajoute) + la réflexion. Fonction pure, testée à part.
 */
export function computeCodeNumCtx(messages: OllamaMessage[], expectedOutputChars: number, modelMax: number | null = null, max = CODE_NUM_CTX_MAX): number {
  const promptChars = messages.reduce((total, message) => total + message.content.length, 0)
  const needed =
    Math.ceil(promptChars / CODE_CHARS_PER_TOKEN) +
    Math.ceil((expectedOutputChars * 1.3) / CODE_CHARS_PER_TOKEN) +
    CODE_THINKING_RESERVE_TOKENS
  const rounded = Math.ceil(needed / CODE_NUM_CTX_GRANULARITY) * CODE_NUM_CTX_GRANULARITY
  const ceiling = modelMax && modelMax > 0 ? Math.min(max, modelMax) : max
  return Math.max(CODE_NUM_CTX_MIN, Math.min(rounded, ceiling))
}

/** Limite de contexte du modèle lui-même (`*.context_length` dans `/api/show`), `null` si inconnue. */
export async function readModelMaxContext(model: string): Promise<number | null> {
  try {
    const info = await getModelInfo(model)
    for (const [key, value] of Object.entries(info ?? {})) {
      if (key.endsWith('.context_length') && typeof value === 'number' && value > 0) return value
    }
  } catch {
    // Diagnostic indisponible : le plafond général s'applique.
  }
  return null
}

/**
 * Étape 609 : les fenêtres du mode Code pour ce modèle. Sans réglage : celles d'avant (64k pour une application,
 * `agentDefault` pour l'agent), jamais plus que ce que la mémoire de ce PC tient. Avec un contexte choisi dans Options →
 * Modèles : le sien, pour les deux — l'agent l'ouvre d'un coup, pour ne jamais recharger le modèle en route. Étape 610 :
 * ramenées à ce que la mémoire libre permet, ici et pas seulement à l'appel : l'agent résume son travail d'après elles.
 */
export async function codeWindows(model: string, agentDefault: number): Promise<{ modelMax: number | null; app: number; agent: number }> {
  const [modelMax, limit] = await Promise.all([readModelMaxContext(model), contextLimitOf(model)])
  const most = Math.min(modelMax ?? Number.POSITIVE_INFINITY, limit?.ceiling ?? Number.POSITIVE_INFINITY)
  const window = (byDefault: number): number => Math.min(limit?.chosen ? limit.comfort : byDefault, most)
  const [app, agent] = await Promise.all([window(CODE_NUM_CTX_MAX), window(agentDefault)].map((tokens) => fitToModelContext(model, tokens)))
  return { modelMax, app, agent }
}

/**
 * Reconnu par son nom, pour la même raison qu'isAbortError ci-dessous (realm des tests, classe importée). Étape 608 :
 * une demande refusée car trop longue pour sa fenêtre se traite pareil — une fenêtre plus grande, sinon le vrai message.
 */
function isContextFullError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name
  return name === 'ContextFullError' || name === 'PromptTooLongError'
}

/** Rythme du battement de cœur d'avancement pendant une étape (voir runModelStep, étape 99). */
const PROGRESS_HEARTBEAT_MS = 1000
/** Fréquence maximale des messages d'avancement déclenchés par les fragments reçus du modèle. */
const PROGRESS_THROTTLE_MS = 200
/** Ce que l'écran garde de la réflexion en cours : la fin seulement (elle peut faire des dizaines de milliers de mots). */
export const THINKING_TAIL_CHARS = 4000

/**
 * Un abandon volontaire (bouton "Arrêter"), reconnu SANS `instanceof Error` : `fetch` rejette avec une
 * `DOMException` sur un signal annulé, et un test qui charge ce module dans un realm séparé (`vm`) crée ses
 * erreurs avec un AUTRE constructeur Error — `instanceof` y répond false pour une erreur pourtant bien
 * réelle. Le seul critère fiable est donc le NOM, jamais la classe.
 */
export function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

/**
 * Options d'une génération (étape 99). En objet plutôt qu'en paramètres positionnels supplémentaires :
 * `generateApp` en avait déjà quatre.
 */
export interface GenerateAppOptions {
  /** Avancement EN DIRECT de l'étape en cours — remplace le précédent, ne s'empile pas. */
  onProgress?: (progress: CodeGenProgress) => void
  /** Ce qui a été écrit dans index.html (étape 286) : « Modifié index.html +500 −3 » dans la conversation. */
  onActivity?: (activity: CodeActivity) => void
  /** index.html pendant qu'il s'écrit, ligne par ligne (étape 288) ; `null` entre deux étapes. */
  onLive?: (live: CodeLiveWrite | null) => void
  /** Arrêt demandé par l'utilisateur (bouton "Arrêter"). */
  signal?: AbortSignal
  /**
   * Étape 355 (Duel) : CE modèle écrit l'application, avec la réflexion habituelle du mode Code (jamais un réglage
   * choisi pour un autre modèle), et rien n'est enregistré dans « Tes applications » (`persist: false`).
   */
  model?: string
  persist?: boolean
  /** Étape 365 (Duel) : la réflexion imposée, la même pour les deux modèles (equivalentThink). */
  think?: ThinkLevel | ThinkValue
  /** Étape 386 (Duel) : même fenêtre de contexte pour toutes les étapes (voir ModelStepRunnerOptions.minNumCtx). */
  minNumCtx?: number
  /** Étape 416 : « Écrire le code maintenant » (voir ModelStepRunnerOptions.writeNow). */
  writeNow?: AbortSignal
  /**
   * Étape 560 (Léo : « une conversation, a en fait 2 ») : le dossier de l'application MODIFIÉE (déjà vérifié par
   * assertGeneratedAppDir). La nouvelle version y remplace index.html — une application garde un seul dossier, donc
   * une seule entrée dans « Récents » — et l'ancienne est gardée dans `versions/` (jamais perdue). Absent : nouvelle
   * application, dans un nouveau dossier.
   */
  appDir?: string
  /**
   * Étape 561 : les demandes précédentes de CETTE application (la plus ancienne = sa demande d'origine). Sans elles,
   * la relecture d'une modification prenait « il y a un bug » pour la demande initiale — et sa consigne de SUPPRIMER
   * tout ce qui n'a pas été demandé pouvait effacer des fonctionnalités de l'application.
   */
  history?: CodeHistoryEntry[]
  /**
   * Étape 561 : lance l'application (cachée) et rend ses erreurs réelles d'exécution (appRuntimeCheck.ts), renvoyées
   * au modèle avec les défauts détectés par le texte. Absent (tests, ou hors d'Electron) : pas de vérification.
   */
  runtimeCheck?: (html: string) => Promise<string[]>
  /**
   * Étape 606 : ce que l'on VOIT de l'application en l'ouvrant : ses défauts d'affichage mesurés (lookAtApp, appRuntimeCheck.ts ;
   * `null` : pas pu regarder). Absent : l'application est livrée sans être regardée.
   */
  look?: (html: string) => Promise<string[] | null>
}

/** Levée quand l'utilisateur arrête lui-même la génération : ce n'est pas une panne, juste un arrêt. */
export class GenerationStoppedError extends Error {
  constructor() {
    super(t('codegen.stopped'))
  }
}

/** Étape en cours et nombre d'étapes prévu, partagés par toutes les étapes d'une même génération. */
export interface GenerationSteps {
  index: number
  count: number
  /**
   * Étape 606 : la fenêtre déjà ouverte pour chaque modèle pendant cette génération. Une étape plus petite que la
   * précédente la garde : Ollama recharge tout le modèle dès qu'elle change, même pour en demander moins.
   */
  windows?: Map<string, number>
  /** Étape 609 : ce qui remplissait le contexte au dernier appel terminé (jauge du mode Code). */
  context?: ContextUsage
}

export interface ModelStepRunnerOptions {
  model: string
  /** Réflexion demandée à Ollama (étape 191 : effort choisi par Léo, sinon « high » comme avant). */
  think?: ThinkLevel | ThinkValue
  modelMaxContext: number | null
  /** Étape 609 : la plus grande fenêtre permise (codeWindows) ; absente : CODE_NUM_CTX_MAX. */
  maxNumCtx?: number
  /**
   * Étape 386 (Duel) : fenêtre de contexte MINIMALE pour toutes les étapes. Ollama recharge un modèle dès qu'une demande
   * arrive avec une autre fenêtre — et attend pour ça que toutes ses autres demandes en cours finissent. Dans une série
   * qui fait écrire 4 duels à la fois au même modèle, chaque relecture plus grande que l'écriture bloquait les autres.
   */
  minNumCtx?: number
  steps: GenerationSteps
  onStatus: (message: string) => void
  onProgress?: (progress: CodeGenProgress) => void
  signal?: AbortSignal
  /**
   * Étape 416 (Léo : « un bouton : arrête ta réflexion et écris le code ») : déclenché pendant que le modèle réfléchit,
   * il coupe cette réflexion et relance la même étape SANS réflexion, avec la fin de ce que le modèle avait pensé, pour
   * qu'il écrive tout de suite. Les étapes suivantes de la même génération partent aussi sans réflexion. Sans effet
   * une fois que le modèle écrit (couper l'écriture ferait perdre du code).
   */
  writeNow?: AbortSignal
}

/** Étape 416 : ce qu'on garde de la réflexion coupée pour le nouvel essai (la fin : là où le modèle en était). */
export const WRITE_NOW_NOTES_CHARS = 6000

/** Étape 416 : la demande, avec ce que le modèle avait déjà pensé et la consigne d'écrire maintenant. */
export function withWriteNowNote(messages: OllamaMessage[], notes: string): OllamaMessage[] {
  const lastUser = messages.map((m) => m.role).lastIndexOf('user')
  if (lastUser < 0) return messages
  const trimmed = notes.trim()
  const note =
    '\n\n---\nTu as déjà réfléchi à cette demande' +
    (trimmed ? ` ; voici la fin de ta réflexion :\n<<<\n${trimmed}\n>>>\n` : '.\n') +
    "Ne réfléchis plus : écris MAINTENANT directement ta réponse complète, dans le format demandé."
  return messages.map((m, i) => (i === lastUser ? { ...m, content: `${m.content}${note}` } : m))
}

/**
 * Étape 192 : la réflexion choisie pour le modèle du mode Code, si elle a été
 * choisie pour CE modèle et qu'il l'accepte ; « high » comme avant sinon.
 */
export async function resolveCodeThink(profile: Profile | null, model: string): Promise<ThinkLevel | ThinkValue> {
  const choice = profile?.thinkChoices?.code
  if (!choice) return 'high'
  const think = chosenThink(choice, model, await getModelThinking(model))
  if (think === undefined) return 'high'
  // Étape 286 (Léo : « enlève l'autre carré ») : plus de ligne « Réflexion de … » dans la conversation — un
  // réglage technique, pas une action de Jaris. Le choix reste visible dans le sélecteur du champ.
  return think
}

/** Message final quand même la plus grande fenêtre permise ne suffit pas : lisible, et avec quoi faire. */
function contextTooSmallError(numCtx: number): Error {
  return new Error(t('codegen.contextFull', { tokens: numCtx }))
}

/**
 * Un appel au modèle de code avec avancement et arrêt (extrait à l'étape 189 pour le Montage, retiré à l'étape
 * 200 ; reste utilisé par le mode Code).
 */
export function createModelStepRunner({ model, think = 'high', modelMaxContext, maxNumCtx = CODE_NUM_CTX_MAX, minNumCtx, steps, onStatus, onProgress, signal, writeNow }: ModelStepRunnerOptions) {
  // Étape 416 : une fois « Écrire le code maintenant » demandé, toute la suite de la génération part sans réflexion.
  let hurried = false
  let noThink: Promise<ThinkLevel | ThinkValue> | null = null
  const thinkOff = (): Promise<ThinkLevel | ThinkValue> =>
    (noThink ??= getModelThinking(model)
      .catch(() => null)
      .then((meta) => equivalentThink('off', meta)))
  /**
   * Un appel au modèle, avec un vrai signe de vie pendant qu'il travaille.
   *
   * Le cœur du problème signalé par Léo : chacun de ces appels peut durer plusieurs minutes, et rien
   * n'arrivait entre le "Génération de l'application…" du début et la ligne suivante. Deux signaux ici :
   * `charsWritten`, qui monte tant que le modèle écrit (la preuve que ça avance), et un battement de cœur
   * toutes les secondes qui porte `idleMs` — le temps écoulé depuis le dernier fragment reçu, seul moyen de
   * distinguer "ça travaille" de "c'est bloqué".
   */
  // `tools` (étape 277) : seulement pour l'agent qui travaille sur un dépôt GitHub (repoAgent.ts). Absent, l'appel
  // reste exactement celui d'avant, sans outils.
  // `onDelta` (étape 286) : le texte reçu, fragment par fragment, pour que l'agent affiche sa phrase pendant qu'il l'écrit.
  return async (
    label: string,
    messages: OllamaMessage[],
    expectedOutputChars: number,
    tools?: OllamaTool[],
    onDelta?: (delta: string) => void
  ): Promise<OllamaMessage> => {
    steps.index += 1
    const currentStep = steps.index
    let charsWritten = 0
    let thinking = true
    let thoughts = ''
    // Étape 365 : toute la réflexion reçue, pas seulement la fin gardée dans `thoughts`.
    let thinkingChars = 0
    let lastActivity = Date.now()
    // Étape 325 : début de l'appel, pour dire depuis combien de temps le modèle se charge, lit ou réfléchit.
    let startedAt = lastActivity
    // Étape 291 : avant le premier mot, le modèle se charge, puis lit — rien n'arrive, et c'est normal.
    let phase: CodeGenProgress['phase'] = 'reading'
    let checkingLoad = false
    // Une réponse de /api/ps arrivée après la fin de l'étape ne doit plus rien annoncer.
    let callDone = false
    const checkLoaded = (): void => {
      if (checkingLoad || (phase !== 'reading' && phase !== 'loading')) return
      checkingLoad = true
      void isModelLoaded(model)
        .then((loaded) => {
          const next = loaded === false ? 'loading' : 'reading'
          if (!callDone && (phase === 'reading' || phase === 'loading') && next !== phase) {
            phase = next
            emit()
          }
        })
        .finally(() => {
          checkingLoad = false
        })
    }

    let lastEmit = 0
    const emit = (throttled = false): void => {
      const now = Date.now()
      // Un modèle écrit par petits fragments très rapprochés : sans ce filtre, l'IPC recevrait des milliers
      // de messages pour un seul fichier généré.
      if (throttled && now - lastEmit < PROGRESS_THROTTLE_MS) return
      lastEmit = now
      onProgress?.({
        label,
        stepIndex: currentStep,
        stepCount: steps.count,
        charsWritten,
        thinking,
        idleMs: now - lastActivity,
        elapsedMs: now - startedAt,
        phase,
        thinkingChars,
        ...(phase === 'thinking' && thoughts ? { thinkingText: thoughts } : {}),
        ...(steps.context ? { context: steps.context } : {})
      })
    }
    emit()
    // Deux sources d'avancement, complémentaires : les fragments reçus (ça avance, avec le compteur qui
    // monte) et ce battement de cœur (même quand plus rien n'arrive, `idleMs` continue de grandir — c'est
    // ce qui permet de dire "bloqué" au lieu de laisser un écran figé sans explication).
    checkLoaded()
    const heartbeat = setInterval(() => {
      // Tant qu'il se charge, on regarde chaque seconde s'il a fini : il passe alors à la lecture.
      if (phase === 'loading') checkLoaded()
      emit()
    }, PROGRESS_HEARTBEAT_MS)
    if (writeNow?.aborted) hurried = true
    let stepThink: ThinkLevel | ThinkValue = hurried ? await thinkOff() : think
    let stepMessages = messages
    // Étape 416 : la fin de la réflexion de CETTE étape, assez longue pour servir de notes au nouvel essai.
    let notes = ''
    let hurryNow = false
    const onMetrics = (metrics: ChatMetrics): void => {
      steps.context = contextUsageOf(model, stepMessages, tools, metrics) ?? steps.context
    }
    const onToken = (delta: string): void => {
      // Étape 325 : un changement de phase part tout de suite (jamais étranglé) — c'est lui qui fait passer la ligne
      // de « Réfléchit… » à « Écrit index.html », annoncé juste après par `onDelta`.
      const changed = phase !== 'writing'
      thinking = false
      phase = 'writing'
      charsWritten += delta.length
      lastActivity = Date.now()
      emit(!changed)
      onDelta?.(delta)
    }
    // Raisonnement caché : aucun caractère de code, mais ça prouve que le modèle est bien en train de
    // travailler — sans ça, une longue réflexion est indiscernable d'un blocage.
    const onThinking = (delta: string): void => {
      const changed = phase !== 'writing' && phase !== 'thinking'
      if (phase !== 'writing') phase = 'thinking'
      thoughts = (thoughts + delta).slice(-THINKING_TAIL_CHARS)
      notes = (notes + delta).slice(-WRITE_NOW_NOTES_CHARS)
      thinkingChars += delta.length
      lastActivity = Date.now()
      emit(!changed)
    }
    const ask = (numCtx: number): Promise<OllamaMessage> => {
      // Sans bouton « Écrire le code maintenant » (ou déjà utilisé), l'appel reste exactement celui d'avant.
      if (!writeNow || hurried) return chatWithOllama(stepMessages, tools, model, stepThink, signal, numCtx, onToken, onThinking, onMetrics)
      const inner = new AbortController()
      const stop = (): void => inner.abort()
      const hurry = (): void => {
        if (phase === 'writing' || hurried) return
        hurryNow = true
        inner.abort()
      }
      if (signal?.aborted) inner.abort()
      signal?.addEventListener('abort', stop)
      writeNow.addEventListener('abort', hurry)
      // Déjà demandé avant cet appel (pendant la lecture d'une étape précédente) : coupé tout de suite.
      if (writeNow.aborted) hurry()
      return chatWithOllama(stepMessages, tools, model, stepThink, inner.signal, numCtx, onToken, onThinking, onMetrics).finally(() => {
        signal?.removeEventListener('abort', stop)
        writeNow.removeEventListener('abort', hurry)
      })
    }
    const call = async (numCtx: number): Promise<OllamaMessage> => {
      try {
        return await ask(numCtx)
      } catch (err) {
        if (!hurryNow || signal?.aborted) throw err
        // « Écrire le code maintenant » : même étape, sans réflexion, avec ce qu'il avait déjà pensé.
        hurryNow = false
        hurried = true
        stepThink = await thinkOff()
        stepMessages = withWriteNowNote(messages, notes)
        notes = ''
        charsWritten = 0
        thinking = true
        thoughts = ''
        phase = 'reading'
        lastActivity = Date.now()
        emit()
        return ask(numCtx)
      }
    }
    try {
      const computed = computeCodeNumCtx(messages, expectedOutputChars, modelMaxContext, maxNumCtx)
      const floor = minNumCtx ? Math.min(minNumCtx, modelMaxContext ?? maxNumCtx, maxNumCtx) : 0
      const windows = (steps.windows ??= new Map())
      const numCtx = Math.max(computed, floor, windows.get(model) ?? 0)
      windows.set(model, numCtx)
      let message: OllamaMessage
      try {
        message = await call(numCtx)
      } catch (err) {
        // Filet de sécurité : l'estimation ci-dessus peut rester trop juste si le modèle réfléchit bien plus
        // longtemps que prévu. Une seule nouvelle tentative, avec le double (dans la limite du modèle) — et
        // seulement si ça change vraiment quelque chose.
        const larger = Math.min(numCtx * 2, modelMaxContext ?? maxNumCtx, maxNumCtx)
        if (!isContextFullError(err)) throw err
        if (larger <= numCtx) throw contextTooSmallError(numCtx)
        windows.set(model, larger)
        onStatus(t('codegen.retryMoreMemory'))
        // Même étape (le travail à faire n'a pas changé), compteurs repartis de zéro.
        charsWritten = 0
        thinking = true
        thoughts = ''
        thinkingChars = 0
        phase = 'reading'
        lastActivity = Date.now()
        startedAt = lastActivity
        emit()
        try {
          message = await call(larger)
        } catch (retryErr) {
          if (isContextFullError(retryErr)) throw contextTooSmallError(larger)
          throw retryErr
        }
      }
      // État final de l'étape, sans étranglement : les tout derniers fragments arrivent souvent dans les
      // 200 ms qui précèdent la fin, donc sans cet envoi le compteur resterait figé sur une valeur d'avant.
      emit()
      return message
    } catch (err) {
      // Un arrêt ne veut pas dire "panne" : c'est l'utilisateur qui a cliqué sur "Arrêter".
      if (isAbortError(err)) throw new GenerationStoppedError()
      throw err
    } finally {
      clearInterval(heartbeat)
      callDone = true
    }
  }
}

/**
 * Consignes strictes partagées par les deux passes (génération et critique) — c'est le "scaffolding" qui
 * fait la différence entre un appel LLM brut et un vrai générateur d'applications : sans ces règles, un
 * modèle local produit typiquement une page grise sans style, avec un `<script src>` vers un CDN qui ne
 * chargera jamais (Jaris est 100% local et l'aperçu tourne dans une iframe sans accès réseau).
 */
const APP_RULES = [
  "Produis UN SEUL fichier HTML complet et autonome, commençant par <!DOCTYPE html> et finissant par </html>.",
  "Le fichier tourne dans un NAVIGATEUR WEB (HTML/CSS/JavaScript uniquement), jamais dans un autre langage : " +
    "même pour un jeu ou un programme dont l'implémentation la plus connue dans les tutoriels est ailleurs " +
    "(ex: un Snake, un Tetris ou un Pong en Python/tkinter/pygame), écris-le TOUJOURS en HTML/CSS/JavaScript " +
    "(un <canvas> pour un jeu en 2D), jamais dans ce langage d'origine, même s'il te semble plus naturel " +
    "pour ce cas précis.",
  "Fais EXACTEMENT ce qui est demandé, rien de plus : n'invente aucune fonctionnalité, aucun titre, aucun " +
    "texte d'ambiance ni aucun élément d'interface qui n'a pas été demandé. Une demande simple (un bouton) " +
    "doit donner une page simple. Soigner le design ne veut pas dire ajouter du contenu en plus. Quand " +
    "l'utilisateur précise un libellé, une couleur ou un comportement, reprends-le au mot près.",
  "N'utilise JAMAIS de classe CSS venant d'une bibliothèque externe (Bootstrap, Tailwind, Font Awesome, " +
    "Material Icons, Bootstrap Icons...) : ces bibliothèques ne sont pas chargées dans le fichier, donc ces " +
    "classes n'ont aucun effet. En particulier, aucune police d'icônes : une icône s'écrit en SVG inline, " +
    "directement dans le HTML. Écris toi-même chaque règle CSS que tu utilises, dans la balise <style>.",
  "AUCUNE ressource externe : pas de <script src>, pas de <link href> vers un CDN, pas de police Google " +
    "Fonts, pas d'image distante, pas de fetch vers une API. Tout (CSS, JavaScript, icônes) doit être écrit " +
    "en dur dans le fichier. Pour les icônes et les illustrations, utilise du SVG inline. Pour les données " +
    "d'exemple, écris-les en dur dans le JavaScript.",
  "JavaScript classique uniquement (pas de React, Vue, ni aucun framework, pas de syntaxe de modules " +
    "import/export) : le fichier doit fonctionner en l'ouvrant directement dans un navigateur.",
  "TOUT le JavaScript doit être à l'intérieur d'une balise <script> placée juste avant </body>, et tout le " +
    "CSS à l'intérieur d'une balise <style> dans le <head>. Aucune ligne de code ne doit se retrouver " +
    "directement dans le <body> : elle s'afficherait alors comme du texte à l'écran au lieu de s'exécuter.",
  "Écris le code sur plusieurs lignes correctement indentées, jamais tout sur une seule ligne. Dans le " +
    "JavaScript, utilise uniquement des commentaires /* ... */ et jamais // : si le code se retrouve " +
    "malgré tout sur une seule ligne, un // commenterait tout le reste de la ligne et casserait la page.",
  "Soigne le design : palette cohérente, vraie hiérarchie typographique, espacements réguliers, coins " +
    "arrondis, états au survol, et une mise en page responsive (grid ou flex) qui tient aussi sur mobile.",
  "Structure le code en sections claires et commentées, avec des noms de fonctions et de classes CSS " +
    "explicites, plutôt qu'un seul bloc monolithique.",
  "Gère les cas limites visibles par l'utilisateur : liste vide, champ non rempli, saisie invalide, action " +
    "impossible. L'interface ne doit jamais rester silencieuse ou cassée après une action.",
  "Si l'application a besoin de garder des données entre deux ouvertures, utilise localStorage, en " +
    "protégeant chaque lecture/écriture par un try/catch.",
  "N'utilise JAMAIS `overflow: hidden` combiné à une hauteur fixe (`height: 100vh`, `height: 100%`) sur " +
    "<html> ou <body> : l'aperçu dans lequel cette page s'affiche est PLUS PETIT qu'une fenêtre de " +
    "navigateur classique, donc tout contenu qui dépasse cette hauteur (souvent un bouton en bas de page) " +
    "devient invisible ET impossible à cliquer, sans aucun moyen de faire défiler pour l'atteindre. Laisse " +
    "toujours la page défiler normalement (`overflow-y: auto`, ou pas de règle d'overflow du tout) si son " +
    "contenu peut dépasser la hauteur disponible."
]

const GENERATE_SYSTEM_PROMPT =
  "Tu es un développeur front-end expert. Tu génères des applications web complètes et fonctionnelles à " +
  "partir d'une description en langage naturel.\n\n" +
  `Règles impératives :\n${APP_RULES.map((r) => `- ${r}`).join('\n')}\n\n` +
  "Réponds UNIQUEMENT avec le code du fichier, dans un bloc ```html. Aucune explication avant ou après."

const CRITIQUE_SYSTEM_PROMPT =
  "Tu es un relecteur de code front-end exigeant. On te donne le code d'une application web générée par un " +
  "autre développeur, et la demande initiale de l'utilisateur. Ton travail est de livrer une version " +
  "corrigée et améliorée de ce fichier.\n\n" +
  "Vérifie et corrige en priorité :\n" +
  "- les erreurs de syntaxe HTML/CSS/JavaScript, les balises non fermées, les fonctions appelées mais " +
  "jamais définies, les identifiants référencés dans le JavaScript mais absents du HTML ;\n" +
  "- toute ressource externe qui aurait été laissée (CDN, police distante, image distante, appel réseau) : " +
  "supprime-la et remplace-la par un équivalent écrit en dur dans le fichier ;\n" +
  "- les éléments affichés mais jamais mis en forme, ou visuellement incohérents avec le reste ;\n" +
  "- les cas limites non gérés (liste vide, champ non rempli, saisie invalide) ;\n" +
  "- l'écart avec la demande initiale, DANS LES DEUX SENS : une fonctionnalité demandée mais absente doit " +
  "être ajoutée, et tout ce qui a été inventé sans avoir été demandé (titre, texte d'ambiance, compteur, " +
  "fonctionnalité en plus) doit être SUPPRIMÉ. Les libellés que l'utilisateur a précisés doivent " +
  "apparaître au mot près.\n\n" +
  `Le fichier corrigé doit toujours respecter ces règles :\n${APP_RULES.map((r) => `- ${r}`).join('\n')}\n\n` +
  "Réponds UNIQUEMENT avec le fichier complet corrigé, dans un bloc ```html. Aucune explication, aucun " +
  "commentaire de relecture, aucun résumé des changements."

/**
 * Étape 561 : la relecture d'une MODIFICATION. Celle d'une nouvelle application retire ce qui n'a pas été demandé ;
 * ici, l'application existait déjà avec ses fonctionnalités — rien ne doit disparaître sans avoir été demandé.
 */
const CRITIQUE_EDIT_SYSTEM_PROMPT =
  "Tu es un relecteur de code front-end exigeant. On te donne une application web EXISTANTE qui vient d'être " +
  "MODIFIÉE à la demande de l'utilisateur, ce qu'il avait demandé avant, et sa dernière demande. Ton travail est " +
  "de livrer une version corrigée de ce fichier.\n\n" +
  "Vérifie et corrige en priorité :\n" +
  "- que la dernière demande est entièrement faite ;\n" +
  "- les erreurs de syntaxe HTML/CSS/JavaScript, les balises non fermées, les fonctions appelées mais jamais " +
  "définies, les identifiants référencés dans le JavaScript mais absents du HTML ;\n" +
  "- toute ressource externe (CDN, police distante, image distante, appel réseau) : remplace-la par un équivalent " +
  "écrit en dur dans le fichier.\n\n" +
  "GARDE toutes les fonctionnalités, tous les textes et tous les éléments existants : ne supprime RIEN que la " +
  "dernière demande ne vise pas. Ne réécris pas ce qui fonctionne.\n\n" +
  `Le fichier corrigé doit toujours respecter ces règles :\n${APP_RULES.map((r) => `- ${r}`).join('\n')}\n\n` +
  "Réponds UNIQUEMENT avec le fichier complet corrigé, dans un bloc ```html. Aucune explication, aucun " +
  "commentaire de relecture, aucun résumé des changements."

/**
 * Ce qu'une application « contient » de reconnaissable : ses identifiants (`id="score"`) et ses fonctions nommées. Sert
 * à refuser une relecture qui en ferait disparaître (étape 561). Pur.
 */
export function appFeatures(html: string): Set<string> {
  const features = new Set<string>()
  for (const match of html.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)) features.add(`#${match[1]}`)
  for (const match of html.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) features.add(`${match[1]}()`)
  for (const match of html.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g)) features.add(`${match[1]}()`)
  return features
}

/**
 * Ce que la relecture d'une modification ferait disparaître : présent AVANT la modification ET dans sa version
 * modifiée (donc pas retiré à la demande), mais absent de la version relue. Vide : la relecture peut être gardée.
 */
export function featuresLostInReview(before: string, modified: string, reviewed: string): string[] {
  const kept = appFeatures(reviewed)
  const modifiedFeatures = appFeatures(modified)
  return [...appFeatures(before)].filter((feature) => modifiedFeatures.has(feature) && !kept.has(feature))
}

/** Les demandes précédentes, en liste numérotée (la première = la demande d'origine de l'application). */
function earlierRequests(history: CodeHistoryEntry[] | undefined): string {
  return (history ?? []).map((entry, index) => `${index + 1}. ${entry.request.trim()}`).join('\n')
}

/** Étape 606 : quelques lignes de défauts, puis quelques règles CSS — jamais un fichier entier. */
const APPEARANCE_FIX_EXPECTED_CHARS = 2500

const REPAIR_SYSTEM_PROMPT =
  "Tu répares un fichier HTML autonome dont les défauts ont déjà été identifiés. On te donne le fichier et " +
  "la liste précise des problèmes détectés automatiquement. Corrige EXACTEMENT ces problèmes, sans " +
  "réécrire ni redesigner le reste de la page.\n\n" +
  `Le fichier réparé doit respecter ces règles :\n${APP_RULES.map((r) => `- ${r}`).join('\n')}\n\n` +
  "Réponds UNIQUEMENT avec le fichier complet réparé, dans un bloc ```html. Aucune explication."

/**
 * Les blocs d'un texte qui vont d'une ouverture à la PREMIÈRE fermeture qui suit, exactement comme
 * `/ouverture[\s\S]*?fermeture/g` — en temps linéaire. Quand une ouverture n'a aucune fermeture derrière elle,
 * l'expression relisait toute la fin du texte depuis CHACUNE des ouvertures suivantes : un temps au carré de la taille
 * (`<!--` répété : 1 s pour 160 000 caractères, processus principal figé). Or aucune ouverture plus loin n'a de
 * fermeture non plus : la recherche s'arrête là, mêmes blocs trouvés. `ouverture` et `fermeture` doivent avoir le drapeau `g`.
 * `untilTagEnd` : le contenu ne commence qu'au premier `>` après l'ouverture (`<style …>`), comme `ouverture[^>]*>`.
 */
function findBlocks(
  text: string,
  open: RegExp,
  close: RegExp,
  untilTagEnd = false
): { start: number; contentStart: number; contentEnd: number; end: number }[] {
  const blocks: { start: number; contentStart: number; contentEnd: number; end: number }[] = []
  open.lastIndex = 0
  for (let found = open.exec(text); found; found = open.exec(text)) {
    let contentStart = found.index + found[0].length
    if (untilTagEnd) {
      const tagEnd = text.indexOf('>', contentStart)
      // Pas de `>` après cette ouverture : pas après les suivantes non plus.
      if (tagEnd === -1) break
      contentStart = tagEnd + 1
    }
    close.lastIndex = contentStart
    const closing = close.exec(text)
    if (!closing) break
    const end = closing.index + closing[0].length
    blocks.push({ start: found.index, contentStart, contentEnd: closing.index, end })
    open.lastIndex = end
  }
  return blocks
}

/** `text.replace(/ouverture[\s\S]*?fermeture/g, ' ')`, en temps linéaire (voir findBlocks). */
function removeBlocks(text: string, open: RegExp, close: RegExp): string {
  let kept = ''
  let copied = 0
  for (const block of findBlocks(text, open, close)) {
    kept += `${text.slice(copied, block.start)} `
    copied = block.end
  }
  return kept + text.slice(copied)
}

/**
 * Les règles `sélecteur { déclarations }` d'une feuille de style, exactement comme `/([^{}]+)\{([^}]*)\}/g`, en temps
 * linéaire. L'expression relisait jusqu'à la prochaine accolade depuis chaque caractère d'un long passage sans règle
 * complète (du texte sans `{`, ou une `{` jamais refermée) : 10 s pour une feuille de style de 160 000 caractères.
 */
function cssRules(css: string): [selector: string, declarations: string][] {
  const rules: [string, string][] = []
  const brace = /[{}]/g
  let at = 0
  for (;;) {
    brace.lastIndex = at
    const found = brace.exec(css)
    if (!found) break
    // `}`, ou `{` sans sélecteur avant elle : aucune règle ne commence ici ni avant cette accolade.
    if (found[0] === '}' || found.index === at) {
      at = found.index + 1
      continue
    }
    const close = css.indexOf('}', found.index + 1)
    // `{` jamais refermée : aucune règle ne peut plus se terminer.
    if (close === -1) break
    rules.push([css.slice(at, found.index), css.slice(found.index + 1, close)])
    at = close + 1
  }
  return rules
}

/**
 * Vérification structurelle du fichier produit, avant tout affichage : un petit modèle local se trompe
 * régulièrement de façon *visible mais mécaniquement détectable* — typiquement en laissant le JavaScript
 * dans le <body> au lieu d'une balise <script>, où il s'affiche comme un pavé de texte au milieu de la
 * page. Renvoie la liste des problèmes trouvés, formulée pour être renvoyée telle quelle au modèle
 * (passe de réparation) et affichée à l'utilisateur si elle persiste.
 */
function structuralIssues(html: string): string[] {
  const issues: string[] = []

  if (!/<html[\s>]/i.test(html)) issues.push(t('codegen.issue.noHtml'))
  if (!/<body[\s>]/i.test(html)) issues.push(t('codegen.issue.noBody'))

  const opened = (html.match(/<script[\s>]/gi) ?? []).length
  const closed = (html.match(/<\/script>/gi) ?? []).length
  if (opened !== closed) {
    issues.push(t('codegen.issue.scripts', { opened, closed }))
  }

  // Classes de bibliothèques jamais chargées ici : sans leur CSS, une classe d'icône n'affiche pas
  // d'icône mais le nom de sa ligature en texte brut (souvent rogné par la taille du bouton, ce qui donne
  // une lettre isolée au milieu d'un élément vide) — un défaut invisible pour le modèle qui relit, mais
  // parfaitement repérable ici.
  // Volontairement restreint aux marqueurs sans ambiguïté : un préfixe court comme "fa-" ou "bi-" seul
  // signalerait à tort des classes maison parfaitement légitimes ("fa-brique", "bi-couleur"). Font Awesome
  // et Bootstrap Icons imposent de toute façon leur classe de famille ("fa"/"fas"/"bi") à côté de l'icône.
  const GHOST_PREFIXES = /^(?:material-icons|material-symbols|glyphicon|fa-(?:solid|regular|brands|light|thin|duotone))/i
  const GHOST_EXACT = new Set(['fa', 'fas', 'far', 'fab', 'bi', 'mdi'])
  const ghostClasses = [
    ...new Set(
      (html.match(/class\s*=\s*["']([^"']*)/gi) ?? [])
        .flatMap((attr) => attr.replace(/^class\s*=\s*["']/i, '').split(/\s+/))
        .filter((token) => token && (GHOST_PREFIXES.test(token) || GHOST_EXACT.has(token.toLowerCase())))
    )
  ]
  if (ghostClasses.length) {
    issues.push(t('codegen.issue.ghostClasses', { classes: ghostClasses.slice(0, 4).join(', ') }))
  }

  const external = [...new Set(html.match(/(?:src|href)\s*=\s*["']https?:\/\/[^"']+/gi) ?? [])]
  if (external.length) {
    issues.push(t('codegen.issue.external', { resources: external.slice(0, 3).join(', ') }))
  }

  // Texte réellement affiché à l'écran : tout ce qui reste une fois le code (script/style), les
  // commentaires et les balises retirés. Y trouver plusieurs marqueurs de JavaScript signifie que du code
  // a été écrit hors d'une balise <script> et sera donc affiché tel quel au lieu de s'exécuter.
  // Étape 554 (CodeQL « Bad HTML filtering regexp ») : un navigateur ferme aussi `</script >`, `</SCRIPT foo>` et un
  // commentaire par `--!>` — sans ça, la fin d'un script ou d'un commentaire écrit ainsi passait pour du texte affiché.
  const withoutCode = removeBlocks(
    removeBlocks(removeBlocks(html, /<script/gi, /<\/script[^>]*>/gi), /<style/gi, /<\/style[^>]*>/gi),
    /<!--/g,
    /--!?>/g
  )
  // Une balise retirée finit toujours par `>` : après le DERNIER `>`, rien ne peut l'être, le texte reste tel quel. Sans
  // cette coupure, chaque `<lettre` d'une fin jamais fermée relisait toute la fin de la page (la page piégée de
  // scriptSyntax.ts : 0,8 s pour 80 000 caractères, un temps qui grandit au carré de sa taille). Même texte obtenu.
  const lastTagEnd = withoutCode.lastIndexOf('>') + 1
  const visibleText = withoutCode.slice(0, lastTagEnd).replace(/<[^>]+>/g, ' ') + withoutCode.slice(lastTagEnd)

  const jsSignals = [
    /document\.(addEventListener|querySelector|getElementById)/,
    /\bfunction\s+\w+\s*\(/,
    /=>\s*\{/,
    /\b(?:const|let|var)\s+\w+\s*=/,
    /\.addEventListener\s*\(/
  ]
  // Deux marqueurs minimum : un seul pourrait apparaître par hasard dans un texte qui parle de code.
  if (jsSignals.filter((pattern) => pattern.test(visibleText)).length >= 2) {
    issues.push(t('codegen.issue.looseJs'))
  }

  // Reproduit en usage réel (Léo, un jeu Snake généré) : `body { height: 100vh; overflow: hidden; }` est un
  // motif très courant pour une page "plein écran sans défilement", mais l'aperçu de Jaris (iframe) est
  // PLUS PETIT qu'une vraie fenêtre de navigateur — tout ce qui dépasse cette hauteur (ici, le bouton
  // "Jouer"/"Rejouer") devient invisible ET incliquable, sans aucun moyen de faire défiler pour l'atteindre.
  // Vérifié UNIQUEMENT à l'intérieur des balises <style> (jamais sur le HTML brut autour) : sans ça, la
  // toute première règle CSS du fichier capture aussi tout ce qui la précède dans la recherche du sélecteur
  // (`[^{}]+` remonte jusqu'au début du document faute d'accolade avant), et "<!DOCTYPE html><html>..."
  // contient lui-même le mot "html" — un faux positif certain sur CHAQUE fichier généré, détecté en testant
  // ce correctif avant de le considérer terminé plutôt qu'après. Vérifié sur toute règle dont le sélecteur
  // mentionne html/body (pas seulement une règle "body {" isolée : un fichier généré écrit parfois
  // "html, body { ... }" en un seul bloc).
  // Lus sans expression à retour arrière (findBlocks, cssRules) : `<style` ou une accolade répétés sans fin coûtaient
  // jusqu'à 10 s pour 160 000 caractères.
  const styleContent = findBlocks(html, /<style/gi, /<\/style>/gi, true)
    .map((block) => html.slice(block.contentStart, block.contentEnd))
    .join(' ')
  const htmlOrBodyDeclarations = cssRules(styleContent)
    .filter(([selector]) => /\b(?:html|body)\b/i.test(selector))
    .map(([, declarations]) => declarations)
    .join(' ')
  const hasFixedViewportHeight = /height\s*:\s*100(?:vh|%)/i.test(htmlOrBodyDeclarations)
  const hasHiddenOverflow = /overflow(?:-y)?\s*:\s*hidden/i.test(htmlOrBodyDeclarations)
  if (hasFixedViewportHeight && hasHiddenOverflow) {
    issues.push(t('codegen.issue.fixedHeight'))
  }

  return issues
}

/**
 * Bug vu en vrai : une application livrée avec `function toggleAlarm(false) {` — « Unexpected token 'false' ». Tout
 * le script était mort (aucun bouton ne marchait) et Jaris l'a présentée comme terminée : les motifs de texte
 * ci-dessus ne compilent jamais le JavaScript. Chaque script écrit dans la page est donc COMPILÉ (sans être exécuté,
 * voir scriptSyntax.ts). Le message au modèle est précis (script, ligne, erreur du moteur, ligne fautive) ; celui
 * montré à l'utilisateur, s'il reste, est écrit pour quelqu'un qui ne code pas (syntaxIssueForUser).
 */
function syntaxIssueForModel(problem: InlineScriptProblem): string {
  const where = problem.line === null ? '' : `, ligne ${problem.line} de ce script (ligne ${problem.fileLine} du fichier)`
  const source = problem.sourceLine ? ` La ligne fautive : ${problem.sourceLine}` : ''
  return (
    `erreur de syntaxe JavaScript dans le script n°${problem.script}${where} : « ${problem.message} ».${source} — ` +
    "une seule erreur de syntaxe empêche TOUT ce script de s'exécuter (aucun bouton ne marche) : corrige-la sans " +
    "rien changer d'autre"
  )
}

/** Étape 561 : une erreur relevée en lançant l'application (appRuntimeCheck.ts), formulée pour la réparation. */
function runtimeIssueForModel(message: string): string {
  return `erreur à l'exécution (relevée en lançant la page, en cliquant ses boutons et en pressant des touches) : « ${message} » — corrige sa cause`
}

function syntaxIssueForUser(problem: InlineScriptProblem): string {
  return t('codegen.issue.scriptBroken', { line: problem.fileLine ?? '?', message: problem.message })
}

interface HtmlInspection {
  structural: string[]
  syntax: InlineScriptProblem[]
}

function inspectGeneratedHtml(html: string): HtmlInspection {
  return { structural: structuralIssues(html), syntax: findInlineScriptSyntaxErrors(html) }
}

const issuesForModel = (found: HtmlInspection): string[] => [...found.structural, ...found.syntax.map(syntaxIssueForModel)]
const issuesForUser = (found: HtmlInspection): string[] => [...found.structural, ...found.syntax.map(syntaxIssueForUser)]

/**
 * Tous les défauts mécaniquement détectables du fichier, formulés pour le modèle (passe de réparation) : motifs de
 * texte, puis erreurs de syntaxe des scripts.
 */
export function validateGeneratedHtml(html: string): string[] {
  return issuesForModel(inspectGeneratedHtml(html))
}

/**
 * Récupère le code d'un bloc ```html (ou ``` tout court) dans la réponse du modèle. Certains modèles
 * répondent avec le HTML brut sans bloc de code malgré la consigne : on le détecte alors directement au
 * <!DOCTYPE ou au <html, plutôt que de renvoyer une erreur pour une réponse en réalité exploitable.
 */
function extractHtml(raw: string): string | null {
  const fences = [...raw.matchAll(/```(?:html)?\s*\n([\s\S]*?)```/gi)].map((match) => match[1].trim())

  // Un petit modèle ignore régulièrement la consigne "un seul bloc" et découpe le fichier sur plusieurs
  // blocs de code successifs (le <head> dans l'un, le <body> dans le suivant). Ne garder que le premier
  // bloc donnait alors un document tronqué, sans <body> — la concaténation reconstitue le vrai fichier.
  // Elle est essayée en DERNIER pour que deux versions complètes proposées en alternative gardent la
  // première plutôt que de se retrouver collées bout à bout.
  const candidates = fences.length ? [...fences] : [raw]
  if (fences.length > 1) candidates.push(fences.join('\n'))

  const documents = candidates
    .map((candidate) => {
      const start = candidate.search(/<!DOCTYPE html|<html[\s>]/i)
      return start === -1 ? null : candidate.slice(start).trim()
    })
    .filter((document): document is string => document !== null)

  if (!documents.length) return null

  // Le meilleur candidat est le plus complet : un document qui a vraiment un <body> et une fermeture
  // </html> vaut mieux qu'un fragment qui commence bien mais s'arrête au milieu.
  const score = (document: string): number =>
    (/<body[\s>]/i.test(document) ? 2 : 0) + (/<\/html>/i.test(document) ? 1 : 0)

  return documents.reduce((best, document) => (score(document) > score(best) ? document : best))
}

/**
 * Convertit une erreur de téléchargement (modèle trop gros pour VRAM+RAM, ou pas assez d'espace disque) en
 * message lisible pour l'utilisateur — partagé par les deux tentatives de resolveCodeModel ci-dessous (choix
 * explicite ET choix automatique), pour ne jamais dupliquer ce texte deux fois.
 */
function describeDownloadFailure(err: unknown): Error | null {
  if (err instanceof ModelTooLargeError) {
    return new Error(t('codegen.tooLarge', { model: err.model, required: formatDecimal(err.requiredGb, 1), budget: formatDecimal(err.budgetGb, 1) }))
  }
  if (err instanceof DiskFullError) {
    return new Error(t('codegen.diskFull', { model: err.model, required: formatDecimal(err.requiredGb, 1), free: formatDecimal(err.freeDiskGb, 1) }))
  }
  return null
}

/**
 * Choisit le modèle de code à utiliser : le meilleur candidat qui tient réellement dans la VRAM+RAM de cette
 * machine, EXACTEMENT comme les paliers flash/médium/puissant/vision — pas de choix manuel dans Options, à
 * la demande explicite de Léo ("pourquoi mettre un menu déroulant, et pas directement mettre les meilleurs
 * modèles par palier comme vision"). `profile.codeModel` est le pick déjà calculé et enregistré par
 * runQuickSetup (benchmarkRunner.ts) — lu directement ici sans le recalculer, exactement
 * comme `profile.visionModel` (voir assistant.ts). `pickBestCodeModel()` ne sert plus que de repli pour un
 * profil créé avant l'étape 46 (jamais passé par un scan qui l'aurait renseigné).
 */
export async function resolveCodeModel(onStatus: (message: string) => void, profile: Profile | null): Promise<string> {
  const savedCodeModel = profile?.codeModel
  const installed = await listInstalledModels().catch(() => [] as string[])

  // Étape 201 (Léo) : le mode Code utilise TOUJOURS le modèle Code — plus de choix à la main (étape 141), même
  // un ancien choix enregistré est ignoré, comme le mode Image avec son modèle de dessin.

  const model = savedCodeModel ?? (await pickBestCodeModel(profile))

  // Étape 286 (Léo : « enlève […] Modèle de code choisi automatiquement pour cette machine ») : rien à dire
  // quand le modèle est déjà là. Seul un téléchargement, long et visible, mérite une ligne.
  if (installed.includes(model)) return model

  onStatus(t('codegen.downloadingModel', { model }))
  try {
    await pullModelIfMissing(model, onStatus)
    return model
  } catch (err) {
    // `model` vient déjà du candidat le plus léger qui existe (CODE_CANDIDATES) si rien d'autre ne tient :
    // s'il échoue quand même, aucun modèle de code ne peut tourner sur cette machine.
    const readable = describeDownloadFailure(err)
    throw readable
      ? new Error(`${readable.message} ${t('codegen.cannotRun')}`)
      : err
  }
}

/** Nom de dossier lisible et sans surprise pour le système de fichiers, dérivé de la demande. */
export function slugify(description: string): string {
  const slug = description
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug || 'app'
}

/** Sous-dossier d'une application où ses versions précédentes sont gardées (`<horodatage>.html`, étape 560). */
export const APP_VERSIONS_DIR = 'versions'

/**
 * Étape 560 : une modification remplace index.html DANS le dossier de l'application. L'ancienne version est d'abord
 * copiée dans `versions/<horodatage>.html` (l'horodatage dit aussi quand l'application a changé, voir
 * listGeneratedApps), puis la nouvelle est écrite d'un seul tenant (fichier temporaire + renommage). Avant, chaque
 * modification créait un NOUVEAU dossier : une conversation apparaissait deux fois dans « Récents ».
 */
async function replaceAppVersion(appDir: string, html: string): Promise<void> {
  await mkdir(join(appDir, APP_VERSIONS_DIR), { recursive: true })
  try {
    await writeFile(join(appDir, APP_VERSIONS_DIR, `${Date.now()}.html`), await readFile(join(appDir, 'index.html')))
  } catch (err) {
    // Plus de index.html (effacé à la main) : rien à garder, la nouvelle version le recrée.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  await writeFileAtomic(join(appDir, 'index.html'), html)
}

/** Dernière modification d'une application : le plus récent `versions/<horodatage>.html`, sinon sa création. */
async function lastAppChange(appDir: string, createdAt: number): Promise<number> {
  let names: string[]
  try {
    names = await readdir(join(appDir, APP_VERSIONS_DIR))
  } catch {
    return createdAt
  }
  return names.reduce((latest, name) => {
    const match = name.match(/^(\d+)\.html$/)
    return match ? Math.max(latest, Number(match[1])) : latest
  }, createdAt)
}

/** Dossier où toutes les applications générées sont enregistrées (une par sous-dossier horodaté). */
export function getGeneratedAppsDir(): string {
  return join(getDataRoot(), 'generated-apps')
}

/**
 * Applications déjà générées, les plus récentes en premier — repéré par Léo en usage réel ("si on relance
 * jarvis, on a plus rien dans le code") : chaque génération est bien enregistrée sur le disque
 * (`<horodatage>-<slug>/index.html`), mais rien n'exposait cette liste avant, donc `CodePanel.tsx` repartait
 * toujours d'un écran vide après un redémarrage même si le fichier existait toujours. Le libellé est dérivé
 * du nom de dossier (déjà lisible, voir `slugify` plus haut) : pas besoin de stocker la description à part.
 */
export async function listGeneratedApps(limit = 20): Promise<GeneratedAppSummary[]> {
  let entries: string[]
  try {
    entries = await readdir(getGeneratedAppsDir())
  } catch {
    return []
  }

  const apps = entries
    .map((name): GeneratedAppSummary | null => {
      const match = name.match(/^(\d+)-(.+)$/)
      if (!match) return null
      return { path: join(getGeneratedAppsDir(), name), label: match[2].replace(/-/g, ' '), timestamp: Number(match[1]) }
    })
    .filter((summary): summary is GeneratedAppSummary => summary !== null)
  // Étape 560 : une application modifiée remonte en tête, comme une conversation du Chat (date de son dernier changement).
  const dated = await Promise.all(apps.map(async (app) => ({ ...app, timestamp: await lastAppChange(app.path, app.timestamp) })))
  return dated.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit)
}

/**
 * Le chemin d'une application vient du RENDERER : seul un ENFANT DIRECT du dossier des applications générées est
 * accepté — ni le dossier lui-même, ni un sous-dossier plus profond, ni quoi que ce soit en dehors. Chaîne vide = le
 * dossier racine ; ".." = en dehors ; un séparateur = plus profond. isAbsolute couvre le cas Windows d'un autre disque
 * (D:\... depuis C:\...), où `relative` renvoie un chemin absolu plutôt qu'une suite de "..".
 * Étape 328 : partagé par la suppression, la réouverture et « Ouvrir le dossier » — les deux derniers lisaient ou
 * ouvraient n'importe quel chemin reçu (« Ouvrir le dossier » lançait même un programme s'il désignait un .exe).
 */
export function assertGeneratedAppDir(path: string): string {
  const root = resolve(getGeneratedAppsDir())
  const target = resolve(path)
  const inside = relative(root, target)
  if (!inside || inside.startsWith('..') || isAbsolute(inside) || inside.includes(sep)) {
    throw new Error(t('codegen.notGenerated'))
  }
  return target
}

/** Recharge une application déjà générée depuis son dossier, pour la remontrer dans l'aperçu (voir ci-dessus). */
export async function loadGeneratedApp(path: string): Promise<GeneratedApp> {
  const dir = assertGeneratedAppDir(path)
  const html = await readFile(join(dir, 'index.html'), 'utf-8')
  // Rouvrir une application dont le JavaScript ne compile pas ne doit pas la présenter comme intacte : l'avertissement
  // de sa génération ne reviendrait sinon jamais.
  const syntax = findInlineScriptSyntaxErrors(html)
  return { html, path, issues: syntax.map(syntaxIssueForUser), scriptErrors: syntax.length, reopened: true }
}

/**
 * Supprime définitivement une application générée (son dossier entier), à la demande de Léo — la liste
 * s'allongeait sans aucun moyen de faire le ménage autrement qu'en ouvrant l'explorateur de fichiers.
 *
 * Le chemin vient du RENDERER : il est donc vérifié ici, jamais supprimé tel quel. Un effacement récursif
 * est l'opération la plus irréversible de tout le programme — un chemin inattendu (bogue d'appel, chemin
 * bricolé, `..` dans la chaîne) effacerait de vrais dossiers de Léo sans aucun moyen de revenir en arrière.
 * Seul un ENFANT DIRECT du dossier des applications générées est accepté : ni le dossier lui-même (qui
 * effacerait tout d'un coup), ni un sous-dossier plus profond, ni quoi que ce soit en dehors.
 */
export async function deleteGeneratedApp(path: string): Promise<void> {
  await rm(assertGeneratedAppDir(path), { recursive: true, force: true })
}

/**
 * Image jointe (étape 91) : le modèle de vision la traduit en texte AVANT que le modèle de code soit chargé — deux
 * étapes strictement séquentielles, jamais deux modèles en mémoire à la fois. Partagé par une nouvelle application
 * et, depuis l'étape 298, par le travail sur un dépôt GitHub.
 */
export async function describeImageForCode(imageBase64: string, visionModel: string, onStatus: (message: string) => void): Promise<string> {
  onStatus(t('codegen.readingImage'))
  return describeImage(imageBase64, "Décris cette interface pour qu'elle puisse être reconstruite fidèlement.", visionModel, IMAGE_FOR_CODE_SYSTEM_PROMPT)
}

/** La demande, suivie de la description de l'image jointe quand il y en a une. */
export function withImageDescription(base: string, imageDescription: string | undefined): string {
  return imageDescription
    ? `${base}\n\nL'utilisateur a joint une image (maquette ou capture à reproduire). En voici la ` +
        `description fidèle, faite par un modèle de vision :\n\n${imageDescription}\n\n` +
        'Reproduis cette interface le plus fidèlement possible : même disposition, mêmes textes, mêmes ' +
        'couleurs.'
    : base
}

/**
 * Génère une application web autonome à partir d'une description, en deux passes façon Lovable/Emergent
 * plutôt qu'un simple appel LLM brut :
 *  1. génération, guidée par un prompt système enrichi de consignes strictes (APP_RULES) ;
 *  2. critique : un second passage relit le code produit pour corriger la syntaxe, retirer les dépendances
 *     externes oubliées et combler les écarts avec la demande, avant tout affichage.
 * Si la passe de critique échoue ou renvoie quelque chose d'inexploitable, on garde le premier jet plutôt
 * que de faire échouer toute la génération.
 *
 * `currentHtml` (modification d'une application déjà générée) est le "contexte ciblé" : on envoie
 * exactement le fichier à modifier et la nouvelle demande, jamais tout l'historique de la discussion.
 */
export async function generateApp(
  description: string,
  onStatus: (message: string) => void,
  currentHtml?: string,
  imageBase64?: string,
  options: GenerateAppOptions = {}
): Promise<GeneratedApp> {
  const { onProgress, onActivity, onLive, signal, persist = true, appDir } = options

  /**
   * Étape 288 (Léo : « mets ce qu'il fait en direct, par exemple code index.html plus 20 lignes ») : chaque ligne du
   * fichier reçue du modèle fait avancer « Écrit index.html · +N lignes ». La ligne disparaît à la fin de l'étape.
   *
   * Étape 325 : le fichier n'est annoncé qu'au PREMIER fragment de texte reçu, jamais au début de l'étape. Annoncé
   * d'avance, « Écrit index.html » restait figé pendant que le modèle se chargeait, lisait ou réfléchissait (30 s à
   * 2 min pour un gros modèle) et cachait ces phases et leur durée (étape 291).
   */
  const liveStep = async (step: () => Promise<OllamaMessage>): Promise<OllamaMessage> => {
    if (!onLive) return step()
    try {
      return await step()
    } finally {
      onLive(null)
    }
  }
  const countLines = (kind: CodeLiveWrite['kind']): ((delta: string) => void) | undefined => {
    if (!onLive) return undefined
    let lines = -1
    return (delta) => {
      let added = 0
      for (const char of delta) if (char === '\n') added += 1
      if (lines >= 0 && added === 0) return
      lines = Math.max(lines, 0) + added
      onLive({ kind, path: 'index.html', lines })
    }
  }
  const profile = await getProfile()

  /**
   * Étapes annoncées d'avance (étape 99) : sans ce "sur 2", impossible de savoir s'il reste 10 secondes ou
   * 3 minutes. Ne comptent ici que les étapes qui font VRAIMENT travailler le modèle (écriture, puis
   * relecture, plus la lecture de l'image quand il y en a une) — la vérification structurelle, elle, est
   * instantanée. Une relance ou une réparation ajoutent leur étape au moment où elles deviennent
   * nécessaires, plutôt que d'être comptées d'avance alors qu'elles n'arrivent pas la plupart du temps.
   */
  const steps: GenerationSteps = { index: 0, count: imageBase64 ? 3 : 2 }

  /**
   * Image jointe (étape 91) : le modèle de code ne sait pas lire une image, et un modèle de vision ne tient
   * pas en VRAM en même temps que lui sur une carte 8 Go (voir assistant.ts). L'image est donc d'abord
   * traduite en texte par le modèle de vision, AVANT que le modèle de code soit chargé — deux étapes
   * strictement séquentielles, jamais deux modèles en mémoire à la fois. Le modèle de code ne reçoit ensuite
   * que du texte, comme pour n'importe quelle demande écrite.
   */
  let imageDescription: string | undefined
  if (imageBase64) {
    // Compte comme l'étape 1 sur 4 pour que la numérotation des suivantes reste juste. Pas d'avancement en
    // direct ici : describeImage ne streame pas, donc il n'y a rien de vrai à afficher — le journal dit
    // simplement ce qui se passe, comme avant.
    steps.index = 1
    imageDescription = await describeImageForCode(imageBase64, profile?.visionModel ?? config.ollama.visionModel, onStatus)
  }

  const model = options.model ?? (await resolveCodeModel(onStatus, profile))
  const { modelMax: modelMaxContext, app: maxNumCtx } = await codeWindows(model, CODE_NUM_CTX_MAX)

  const think = options.think ?? (options.model ? 'high' : await resolveCodeThink(profile, model))
  const runModelStep = createModelStepRunner({ model, think, modelMaxContext, maxNumCtx, minNumCtx: options.minNumCtx, steps, onStatus, onProgress, signal, writeNow: options.writeNow })

  const withImage = (base: string): string => withImageDescription(base, imageDescription)

  const earlier = earlierRequests(options.history)
  const userPrompt = currentHtml
    ? withImage(
        `Voici le fichier actuel de l'application :\n\n\`\`\`html\n${currentHtml}\n\`\`\`\n\n` +
          (earlier ? `Demandes précédentes pour cette application (déjà faites) :\n${earlier}\n\n` : '') +
          `Modification demandée : ${description}\n\n` +
          "Renvoie le fichier complet modifié, pas seulement les parties changées."
      )
    : withImage(`Application à créer : ${description}`)

  // Plus de ligne de journal ici : le bandeau d'avancement annonce déjà cette étape, et la répéter dans un
  // second cadre juste en dessous donnait deux rectangles qui racontent la même chose (étape 101, Léo).
  const generateMessages: OllamaMessage[] = [
    { role: 'system', content: GENERATE_SYSTEM_PROMPT },
    { role: 'user', content: userPrompt }
  ]
  const expectedChars = currentHtml ? currentHtml.length : NEW_APP_EXPECTED_CHARS
  const writeKind: CodeLiveWrite['kind'] = currentHtml ? 'edit' : 'write'
  const first = await liveStep(() =>
    runModelStep(
      currentHtml ? "Modification de l'application" : "Écriture de l'application",
      generateMessages,
      expectedChars,
      undefined,
      countLines(writeKind)
    )
  )
  let draft = extractHtml(first.content)
  if (!draft) {
    // Cause réelle identifiée en usage réel (Léo, "un jeu Snake") : le modèle a ignoré la consigne HTML et
    // répondu en Python/tkinter — l'implémentation la plus connue de Snake dans les tutoriels, malgré la
    // consigne explicite. Une seule relance avec une consigne corrective ciblée (même logique que
    // nudgedForEmail/nudgedForPromise dans assistant.ts) plutôt qu'échouer directement : un petit modèle
    // qui a fait cette erreur une fois se corrige généralement en la voyant nommée explicitement.
    const wrongLanguage = first.content.match(/```(\w+)/)?.[1]?.toLowerCase()
    onStatus(
      wrongLanguage && wrongLanguage !== 'html'
        ? t('codegen.wrongLanguage', { language: wrongLanguage })
        : t('codegen.unusable')
    )
    const retryMessages: OllamaMessage[] = [
      ...generateMessages,
      first,
      {
        role: 'user',
        content:
          "Ta réponse n'est PAS un fichier HTML" +
          (wrongLanguage && wrongLanguage !== 'html' ? ` (tu as répondu en ${wrongLanguage})` : '') +
          ". Cette application doit tourner dans un NAVIGATEUR WEB : réponds UNIQUEMENT avec un fichier " +
          "HTML complet (HTML + CSS + JavaScript, tout dans le même fichier), dans un bloc ```html, en " +
          "respectant exactement les mêmes règles que précédemment — jamais dans un autre langage, même " +
          "si ce langage te semblait plus naturel pour cette demande précise."
      }
    ]
    // La relance compte comme une étape à part : elle repart de zéro et dure aussi longtemps que la
    // première — l'annoncer évite de laisser croire que l'étape en cours patine. Le total prévu monte
    // d'autant : mieux vaut un total qui s'ajuste qu'une "étape 4 sur 3".
    steps.count += 1
    const retry = await liveStep(() => runModelStep('Nouvelle tentative', retryMessages, expectedChars, undefined, countLines(writeKind)))
    draft = extractHtml(retry.content)
    if (!draft) {
      // Un message générique ("reformule, ou relance") ne dit rien de la VRAIE cause si ça se reproduit :
      // même logique que pour un outil qui échoue (voir assistant.ts/webSearch.ts) — montrer ce que le
      // modèle a RÉELLEMENT répondu plutôt que de laisser deviner, pour diagnostiquer avec des faits.
      const raw = retry.content.trim()
      const preview = raw.slice(0, 300)
      throw new Error(
        `${t('codegen.noHtml')} ${preview ? t('codegen.noHtml.preview', { preview: `${preview}${raw.length > 300 ? '…' : ''}` }) : t('codegen.noHtml.empty')}`
      )
    }
  }

  let final = draft
  try {
    const critiqueMessages: OllamaMessage[] = currentHtml
      ? [
          { role: 'system', content: CRITIQUE_EDIT_SYSTEM_PROMPT },
          {
            role: 'user',
            content:
              (earlier ? `Ce qui avait été demandé pour cette application (déjà fait) :\n${earlier}\n\n` : '') +
              `Dernière demande (la modification) : ${description}\n\nCode à relire :\n\n\`\`\`html\n${draft}\n\`\`\``
          }
        ]
      : [
          { role: 'system', content: CRITIQUE_SYSTEM_PROMPT },
          {
            role: 'user',
            content: `Demande initiale de l'utilisateur : ${description}\n\nCode à relire :\n\n\`\`\`html\n${draft}\n\`\`\``
          }
        ]
    const reviewed = await liveStep(() => runModelStep('Relecture du code', critiqueMessages, draft.length, undefined, countLines('review')))
    const reviewedHtml = extractHtml(reviewed.content)
    // Étape 561 : une relecture qui ferait disparaître ce que l'application avait déjà (et que la modification a
    // gardé) n'est pas une correction : la version modifiée reste.
    const lost = currentHtml && reviewedHtml ? featuresLostInReview(currentHtml, draft, reviewedHtml) : []
    if (reviewedHtml && lost.length > 0) {
      onStatus(t('codegen.reviewDropped', { features: lost.slice(0, 5).join(', ') }))
    } else if (reviewedHtml) {
      final = reviewedHtml
    } else {
      onStatus(t('codegen.reviewUnusable'))
    }
  } catch (err) {
    // Un arrêt demandé par l'utilisateur n'est PAS un échec de relecture à absorber : sans ce relais, le
    // clic sur "Arrêter" pendant la relecture aurait été avalé ici et la génération aurait continué
    // jusqu'au bout comme si de rien n'était.
    if (err instanceof GenerationStoppedError) throw err
    onStatus(t('codegen.reviewFailed', { error: err instanceof Error ? err.message : String(err) }))
  }

  // Vérification structurelle : la relecture ci-dessus est faite "au jugé" par le modèle, qui laisse
  // régulièrement passer des défauts pourtant mécaniquement détectables (code hors <script>, balises non
  // appariées, CDN oublié). Ici on les détecte pour de vrai, et on les renvoie au modèle avec la liste
  // exacte de ce qui ne va pas — beaucoup plus efficace qu'une nouvelle demande de relecture générique.
  // Étape 561 : en plus de ce que le texte révèle, ce que l'application fait VRAIMENT quand on la lance (une page dont
  // un script ne compile pas n'a pas besoin d'être lancée : la syntaxe dit déjà tout).
  const runtimeIssues = async (html: string, inspection: HtmlInspection): Promise<string[]> => {
    if (!options.runtimeCheck || inspection.syntax.length > 0) return []
    try {
      return await options.runtimeCheck(html)
    } catch {
      return []
    }
  }
  /**
   * Étape 606 : regarde la page, demande une correction CSS des défauts vus, et ne la garde que si un nouveau regard
   * montre qu'elle améliore vraiment la page. Rien ici ne peut faire échouer la génération (sauf « Arrêter »). Sans
   * réflexion : quelques règles CSS, dont le résultat est mesuré.
   */
  const fixAppearance = async (html: string, look: NonNullable<GenerateAppOptions['look']>): Promise<{ html: string; remaining: string[] }> => {
    const quick = createModelStepRunner({ model, think: false, modelMaxContext, maxNumCtx, minNumCtx: options.minNumCtx, steps, onStatus, onProgress, signal })
    let before: string[] = []
    try {
      before = (await look(html)) ?? []
      if (!before.length) return { html, remaining: [] }
      steps.count += 1
      const reply = await quick("Correction de l'affichage", fixMessages(html, before), APPEARANCE_FIX_EXPECTED_CHARS)
      const css = extractCssFix(reply.content)
      if (!css) return { html, remaining: before }
      const corrected = addCssFix(html, css)
      const after = await look(corrected)
      if (!after || after.length >= before.length) return { html, remaining: before }
      onStatus(t('codegen.look.fixed'))
      return { html: corrected, remaining: after }
    } catch (err) {
      if (err instanceof GenerationStoppedError) throw err
      return { html, remaining: before }
    }
  }

  let found = inspectGeneratedHtml(final)
  let runtime = await runtimeIssues(final, found)
  let issues = [...issuesForModel(found), ...runtime.map(runtimeIssueForModel)]
  if (issues.length) {
    const detected = issues.length
    try {
      const repairMessages: OllamaMessage[] = [
        { role: 'system', content: REPAIR_SYSTEM_PROMPT },
        {
          role: 'user',
          content:
            `Problèmes détectés :\n${issues.map((i) => `- ${i}`).join('\n')}\n\n` +
            `Fichier à réparer :\n\n\`\`\`html\n${final}\n\`\`\``
        }
      ]
      steps.count += 1
      const repaired = await runModelStep('Réparation des problèmes détectés', repairMessages, final.length)
      const repairedHtml = extractHtml(repaired.content)
      // La réparation n'est gardée que si elle améliore vraiment les choses : un modèle peut très bien
      // renvoyer une version differemment cassée, auquel cas on garde la précédente.
      if (repairedHtml) {
        const after = inspectGeneratedHtml(repairedHtml)
        const afterRuntime = runtime.length > 0 || after.syntax.length === 0 ? await runtimeIssues(repairedHtml, after) : []
        const remaining = [...issuesForModel(after), ...afterRuntime.map(runtimeIssueForModel)]
        // Une erreur de syntaxe tue TOUT le script : une réparation qui en retire une est gardée même si elle laisse
        // autant de défauts au total (un défaut mineur à la place d'une page dont aucun bouton ne marche).
        const fewerFatal = after.syntax.length < found.syntax.length && remaining.length <= issues.length
        if (remaining.length < issues.length || fewerFatal) {
          final = repairedHtml
          found = after
          runtime = afterRuntime
          issues = remaining
        }
      }
      // Une seule ligne, et en français courant : le détail technique ("les balises <script> ne sont pas
      // appariées (1 ouvrante(s), 0 fermante(s))") ne veut rien dire pour Léo, surtout une fois le problème
      // corrigé. Ce qui reste vraiment cassé est de toute façon affiché à part (GeneratedApp.issues).
      onStatus(
        issues.length
          ? t('codegen.repaired.partial', { found: detected, fixed: detected - issues.length })
          : t('codegen.repaired.all', { found: detected })
      )
    } catch (err) {
      if (err instanceof GenerationStoppedError) throw err
      onStatus(t('codegen.repairFailed', { error: err instanceof Error ? err.message : String(err) }))
    }
  }

  // Étape 606 (« Jaris regarde l'appli et corrige ce qui est moche ou coupé ») : le dernier regard. Une page
  // dont un script ne compile pas a un problème plus grave que son apparence.
  let stillSeen: string[] = []
  if (options.look && found.syntax.length === 0) {
    const looked = await fixAppearance(final, options.look)
    final = looked.html
    stillSeen = looked.remaining
  }

  // Étape 355 (Duel) : l'application d'un duel n'est que montrée, jamais rangée parmi celles de Léo.
  const dir = !persist ? '' : appDir ?? join(getGeneratedAppsDir(), `${Date.now()}-${slugify(description)}`)
  if (persist && appDir) await replaceAppVersion(appDir, final)
  else if (persist) {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.html'), final, 'utf-8')
  }
  const written = diffLines(currentHtml ?? null, final)
  onActivity?.({ kind: currentHtml ? 'edit' : 'create', path: 'index.html', added: written.added, removed: written.removed })

  const userIssues = [...issuesForUser(found), ...runtime.map((message) => t('codegen.issue.runtime', { message }))]
  // Étape 606 : une seule phrase simple pour tous les défauts d'affichage restants, leur détail est écrit pour un modèle.
  if (stillSeen.length) userIssues.push(t('codegen.issue.look'))
  return { html: final, path: dir, issues: userIssues, scriptErrors: found.syntax.length }
}
