import { CHECKPOINT_GB, CONTEXT_STEPS, contextGrowthGb, contextStepsOf } from '../../shared/contextMemory'
import type { ContextSettings, ContextStepChoice, ModelContextSetting, Profile } from '../../shared/ipc'
import { CONTEXT_CHECKPOINTS, detectFreeRamGb, detectRamGb, promptCacheGb } from './systemResources'
import { detectGpu, fitFor, getLiveGpuStatus, listCatalogNeeds, modelRoleUsage, memoryBudgets, type MemoryBudgets } from './hardwareScan'
import { choiceTarget } from './modelChoice'
import { listInstalledModels, loadedOllamaModels, type ContextLimit } from './ollama'

/**
 * Étape 609 (Léo : « dans paramètres, choisir le contexte max de chaque modèle… ça doit voir le matériel de l'utilisateur
 * et pas proposer 1M de contexte s'il a un PC nul ») : ce que CE PC peut tenir, modèle par modèle et taille par taille.
 * Le poids d'une taille = le poids à 16 384 (mesuré) + ce que le contexte ajoute (shared/contextMemory.ts).
 */

/** Sans choix de la personne, le contexte ne dépasse jamais 64k : au-delà, relire la conversation prend trop longtemps. */
export const AUTOMATIC_MAX = 65536
/** Un contexte qui n'ajoute pas plus de 10 % au poids du modèle ne change presque rien, même quand la place manque. */
const LIGHT_GROWTH = 1.1
/** Mode Code, sans choix de la personne : les fenêtres d'avant l'étape 609 (codeGenerator.ts, githubSession.ts). */
const CODE_APP_MAX = 65536
const CODE_AGENT_CONTEXT = 32768

/** La mémoire de ce PC, et ce qu'Ollama y garde en plus du modèle (promptCacheGb). */
export interface PcMemory extends MemoryBudgets {
  cacheGb: number
}

/**
 * Chaque taille de contexte du modèle, avec sa mémoire et ce qu'elle donne sur ce PC. Étape 610 : une taille au-dessus de
 * la première doit aussi laisser la place des conversations et des points de reprise qu'Ollama garde en RAM. Pure.
 */
export function contextChoices(model: string, needGb: number, memory: PcMemory): ContextStepChoice[] {
  const besideGb = memory.cacheGb + CONTEXT_CHECKPOINTS * (CHECKPOINT_GB[model] ?? 0)
  return contextStepsOf(model).flatMap((tokens, index) => {
    const growth = contextGrowthGb(model, tokens)
    if (growth === null) return []
    const gb = Math.round((needGb + growth) * 10) / 10
    const fit = fitFor(gb, memory)
    return [{ tokens, gb, fit: index > 0 && fit === 'ram' && gb + besideGb > memory.totalGb ? 'none' : fit }]
  })
}

/**
 * Le contexte qu'une conversation peut remplir sans que rien ne ralentisse : tout tient sur la carte — ou, pour un modèle
 * qui déborde déjà sur la RAM, le contexte ne pèse presque rien. Jamais moins que le premier palier. Pure.
 */
export function automaticContext(choices: ContextStepChoice[]): number {
  const first = choices[0]
  if (!first) return CONTEXT_STEPS[0]
  const light = choices.filter(
    (choice) => choice.tokens <= AUTOMATIC_MAX && (choice.fit === 'gpu' || (first.fit === 'ram' && choice.fit === 'ram' && choice.gb <= first.gb * LIGHT_GROWTH))
  )
  return (light[light.length - 1] ?? first).tokens
}

/**
 * La plus grande taille que la mémoire de ce PC peut tenir (au moins le premier palier). Un modèle déjà plus lourd que la
 * place prévue (petit PC, ou choisi quand même) garde les tailles qui n'y ajoutent presque rien. Pure.
 */
export function largestContext(choices: ContextStepChoice[]): number {
  const first = choices[0]
  const possible = choices.filter((choice) => choice.fit !== 'none' || (first.fit === 'none' && choice.gb <= first.gb * LIGHT_GROWTH))
  return (possible[possible.length - 1] ?? choices[0])?.tokens ?? CONTEXT_STEPS[0]
}

/**
 * Les limites qui en découlent. Sans choix : la conversation reste entière jusqu'à la taille automatique, et un long
 * document peut aller jusqu'à ce que la mémoire tient. Avec un choix : c'est lui, partout — ramené à ce que ce PC peut
 * tenir (réglage fait sur une autre machine, carte changée). Pure.
 */
export function contextLimits(choices: ContextStepChoice[], chosen: number | null): ContextLimit {
  const largest = largestContext(choices)
  if (chosen === null) return { ceiling: largest, comfort: automaticContext(choices), chosen: false }
  const allowed = choices.filter((choice) => choice.tokens <= Math.min(chosen, largest))
  const max = (allowed[allowed.length - 1] ?? choices[0])?.tokens ?? largest
  return { ceiling: max, comfort: max, chosen: true }
}

const bareName = (model: string): string => model.replace(/:latest$/, '')

function chosenFor(profile: Profile | null | undefined, model: string): number | null {
  const value = profile?.contextMax?.[bareName(model)]
  return typeof value === 'number' && value > 0 ? value : null
}

/**
 * La mémoire de ce PC, relevée une fois : ces limites servent à CHAQUE demande, et lire la carte lance un programme
 * (jusqu'à plusieurs secondes sans carte NVIDIA). Aucune carte trouvée peut venir d'une lecture ratée : elle est refaite
 * en arrière-plan toutes les 10 minutes, sans jamais faire attendre une demande.
 */
const RECHECK_MS = 10 * 60_000
let cached: { budgets: PcMemory; at: number } | null = null
let reading: Promise<PcMemory> | null = null

export function pcMemoryBudgets(): Promise<PcMemory> {
  const read = (): Promise<PcMemory> =>
    (reading ??= detectGpu()
      .then(({ vramGb }) => {
        const ramGb = detectRamGb()
        const budgets = { ...memoryBudgets(vramGb, ramGb), cacheGb: promptCacheGb(ramGb) }
        cached = { budgets, at: Date.now() }
        return budgets
      })
      .finally(() => {
        reading = null
      }))
  if (!cached) return read()
  if (cached.budgets.gpuGb === 0 && Date.now() - cached.at > RECHECK_MS) void read().catch(() => {})
  return Promise.resolve(cached.budgets)
}

/** Les limites d'un modèle sur ce PC ; `null` : Jaris ne connaît pas son poids (modèle hors du catalogue). */
export async function contextLimitFor(model: string, profile: Profile | null): Promise<ContextLimit | null> {
  const need = listCatalogNeeds().find((entry) => entry.model === bareName(model))
  if (!need) return null
  const choices = contextChoices(need.model, need.needGb, await pcMemoryBudgets())
  return choices.length ? contextLimits(choices, chosenFor(profile, need.model)) : null
}

/** Mémoire libre jamais prise par un plus grand contexte : Windows et les autres logiciels respirent (Go). */
const FREE_MARGIN_GB = 1

/**
 * Étape 610 : les limites ci-dessus comptent sur un PC où seul Jaris travaille. Un jeu ou un navigateur ouvert peut avoir
 * pris la place : avant d'AGRANDIR le contexte d'un modèle, la mémoire LIBRE est relue, et la taille ramenée à ce qui
 * tient maintenant (jamais moins que la première). Appelée seulement quand la fenêtre grandit (ollama.ts).
 */
export async function contextFittingNow(model: string, tokens: number): Promise<number> {
  const need = listCatalogNeeds().find((entry) => entry.model === bareName(model))
  if (!need) return tokens
  const memory = await pcMemoryBudgets()
  const [loaded, gpu] = await Promise.all([loadedOllamaModels(), memory.gpuGb > 0 ? getLiveGpuStatus() : null])
  // Ollama ne répond pas : rien à comparer.
  if (!loaded) return tokens
  // Agrandir recharge le modèle : la place qu'il occupe déjà est rendue d'abord. Celle des autres aussi avec une carte
  // graphique (Ollama 0.40.25 les décharge quand le nouveau n'y tient pas, server/sched.go) ; sans carte, non.
  const heldGb = loaded
    .filter((entry) => memory.gpuGb > 0 || bareName(entry.model) === need.model)
    .reduce((sum, entry) => sum + entry.sizeGb, 0)
  const roomGb = detectFreeRamGb() + (gpu?.freeVramGb ?? 0) + heldGb - FREE_MARGIN_GB
  const choices = contextChoices(need.model, need.needGb, memory)
  const wanted = choices.find((choice) => choice.tokens >= tokens)
  if (!wanted || wanted.gb <= roomGb) return tokens
  const fitting = choices.filter((choice) => choice.tokens < tokens && choice.gb <= roomGb)
  return Math.min(tokens, (fitting[fitting.length - 1] ?? choices[0]).tokens)
}

/**
 * Tout ce que l'écran affiche : les modèles utilisés d'abord, puis les autres INSTALLÉS qui tournent ici, du plus léger au
 * plus lourd. Étape 612 (Léo : « enlève ça, en plus on croit que c'est nos modèles ») : tout le catalogue y était, même
 * les modèles jamais téléchargés. Ollama ne répond pas : seulement les modèles utilisés.
 */
export async function getContextSettings(profile: Profile | null): Promise<ContextSettings> {
  const budgets = await pcMemoryBudgets()
  const [{ usage, models: active }, installed] = await Promise.all([modelRoleUsage(profile), listInstalledModels().catch((): string[] => [])])
  const chatModel = choiceTarget(profile, 'chat') ?? active.medium
  const own = new Set([...usage.keys(), ...installed.map(bareName), bareName(chatModel), active.code])
  const order = [...usage.keys()]
  const rank = (model: string): number => (usage.has(model) ? order.indexOf(model) : order.length)
  const models = listCatalogNeeds()
    .filter(({ model }) => own.has(model))
    .map(({ model, needGb }): ModelContextSetting => {
      const steps = contextChoices(model, needGb, budgets)
      const limits = contextLimits(steps, chosenFor(profile, model))
      return {
        model,
        usedIn: usage.get(model) ?? [],
        steps,
        automatic: automaticContext(steps),
        largest: largestContext(steps),
        chosen: limits.chosen ? limits.comfort : null,
        limits: {
          chat: limits.comfort,
          app: limits.chosen ? limits.comfort : Math.min(CODE_APP_MAX, limits.ceiling),
          agent: limits.chosen ? limits.comfort : Math.min(CODE_AGENT_CONTEXT, limits.ceiling)
        }
      }
    })
    // Un modèle trop gros pour ce PC n'a aucune taille à régler, sauf s'il est utilisé quand même (choix de la personne).
    .filter((entry) => entry.steps.length > 0 && (entry.usedIn.length > 0 || entry.steps[0].fit !== 'none'))
    .sort((a, b) => rank(a.model) - rank(b.model) || a.steps[0].gb - b.steps[0].gb)
  return {
    models,
    gpuGb: budgets.gpuGb,
    totalGb: budgets.totalGb,
    chatModel,
    codeModel: active.code
  }
}

/**
 * Le réglage envoyé par l'écran, revérifié ici : un modèle du catalogue, une taille qui existe pour lui et que ce PC peut
 * tenir. `null`, ou la taille automatique : plus de réglage, Jaris décide. `undefined` : demande refusée.
 */
export async function checkedContextMax(profile: Profile | null, model: unknown, tokens: unknown): Promise<Record<string, number> | undefined> {
  const entry = listCatalogNeeds().find((candidate) => candidate.model === model)
  if (!entry) return undefined
  const { [entry.model]: _previous, ...rest } = profile?.contextMax ?? {}
  if (tokens === null) return rest
  const choices = contextChoices(entry.model, entry.needGb, await pcMemoryBudgets())
  const step = choices.find((choice) => choice.tokens === tokens && choice.tokens <= largestContext(choices))
  if (!step) return undefined
  return step.tokens === automaticContext(choices) ? rest : { ...rest, [entry.model]: step.tokens }
}
