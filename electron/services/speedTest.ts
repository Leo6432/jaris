import { config, runWithLocalOllama } from '../config'
import { deleteModel, fetchOllamaVersion, fitToModelContext, listInstalledModels, loadedOllamaModels, preloadModel, pullModelIfMissing, unloadOllamaModels } from './ollama'
import { detectGpu, getLiveGpuStatus, getSpeedTestCandidateSizes, modelsNeedingNewerOllama } from './hardwareScan'
import { detectFreeRamGb, detectRamGb } from './systemResources'
import { getProfile } from './profileStore'
import { getModelMemories, getSpeedResults, saveModelMemory, saveSpeedResult } from './speedStore'
import { PUBLISHED_MEMORY } from '../../shared/publishedMemory'
import { SPEED_TEST_OPTIONS, SPEED_TEST_PROMPTS, SPEED_TEST_VERSION, median, speedKey, speedOfAnswer } from '../../shared/localSpeed'
import { PUBLISHED_SPEEDS } from '../../shared/publishedSpeeds'
import type { SpeedTestEvent, SpeedTestModel } from '../../shared/ipc'
import type { SpeedTestMemory } from '../../shared/localSpeed'
import { t } from '../../shared/i18n'

/**
 * Étape 514 (Léo : « un bouton pour tester la vitesse de tous les modèles, pouvoir choisir ceux que je veux ou tout, et
 * les mêmes questions pour tout le monde… comme l'analyse mais pour la vitesse ») : chaque modèle choisi reçoit les
 * MÊMES questions avec les MÊMES réglages (SPEED_TEST_PROMPTS / SPEED_TEST_OPTIONS) ; sa vitesse est la médiane de ses
 * réponses (tokens écrits par seconde, mesurés par Ollama). Comme le test des modèles : un modèle absent est téléchargé,
 * puis supprimé après le test s'il ne sert à aucun rôle de Jaris. Toujours sur CE PC (runWithLocalOllama) : c'est la
 * vitesse « sur ton PC ».
 */

/** Sans un seul fragment de réponse pendant ce temps, la question est abandonnée (inactivité, jamais durée totale). */
export const SPEED_IDLE_MS = 180_000
/** Chargement d'un gros modèle débordant sur la RAM : plusieurs minutes possibles. */
const LOAD_TIMEOUT_MS = 15 * 60_000
const THINK_REFUSED = /does not support thinking|thinking is not supported/i

let running: AbortController | null = null
/** Étape 520 (audit) : la fin du test en cours, nettoyage compris — attendue avant de quitter ou de déplacer les données. */
let finished: Promise<unknown> = Promise.resolve()

export function isSpeedTestRunning(): boolean {
  return running !== null
}

/** Les modèles de Jaris, du plus petit au plus gros, avec ce que l'écran doit savoir. */
export async function getSpeedTestModels(): Promise<SpeedTestModel[]> {
  const installed = await runWithLocalOllama(() => listInstalledModels()).catch(() => [] as string[])
  const installedKeys = new Set(installed.map(speedKey))
  const results = getSpeedResults()
  const memories = getModelMemories()
  // Étape 520 (audit) : jamais proposer un modèle que cet Ollama ne sait pas charger (plusieurs Go téléchargés pour
  // rien, puis « chargement impossible »).
  const tooNew = modelsNeedingNewerOllama()
  return getSpeedTestCandidateSizes()
    .filter(({ model }) => !tooNew.has(model))
    .map(({ model, sizeGb }) => {
      const result = results[speedKey(model)]
      return {
        model,
        sizeGb,
        installed: installedKeys.has(speedKey(model)),
        speed: result?.speed ?? null,
        testedAt: result?.testedAt ?? null,
        published: PUBLISHED_SPEEDS[speedKey(model)] !== undefined,
        // Étape 601 : le poids mesuré sur ce PC (bouton « Mesurer le poids »), et s'il est déjà publié par Jaris.
        memoryGb: memories[speedKey(model)]?.memoryGb ?? null,
        memoryPublished: PUBLISHED_MEMORY[speedKey(model)] !== undefined
      }
    })
    .sort((a, b) => a.sizeGb - b.sizeGb)
}

/** Les modèles que Jaris utilise pour un rôle : jamais supprimés après le test. */
async function modelsInUse(): Promise<Set<string>> {
  const profile = await getProfile().catch(() => null)
  const used = new Set<string>()
  const add = (model: unknown): void => {
    if (typeof model === 'string' && model) used.add(speedKey(model))
  }
  for (const tiers of [profile?.models, profile?.voiceModels]) for (const model of Object.values(tiers ?? {})) add(model)
  add(profile?.visionModel)
  add(profile?.codeModel)
  add(profile?.pilotModel)
  return used
}

/** Une question posée au modèle (flux NDJSON d'Ollama) : tokens écrits et durée d'écriture, mesurés par Ollama. */
async function ask(model: string, prompt: string, numCtx: number, signal: AbortSignal, think = true): Promise<{ tokens?: number; ns?: number }> {
  const idle = new AbortController()
  const both = AbortSignal.any([signal, idle.signal])
  let timer: ReturnType<typeof setTimeout> | undefined
  const alive = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(), SPEED_IDLE_MS)
  }
  alive()
  try {
    const response = await fetch(`${config.ollama.host}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: true,
        ...(think ? { think: false } : {}),
        keep_alive: '10m',
        options: { ...SPEED_TEST_OPTIONS, num_ctx: numCtx }
      }),
      signal: both
    })
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '')
      // Un modèle sans mode réflexion refuse le champ `think` : même question sans lui.
      if (think && THINK_REFUSED.test(text)) return ask(model, prompt, numCtx, signal, false)
      throw new Error(t('speed.ollamaError', { status: response.status, detail: text.slice(0, 200) || '?' }))
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let last: { eval_count?: number; eval_duration?: number; error?: string } = {}
    let ended = false
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      alive()
      buffer += decoder.decode(value, { stream: true })
      let newline: number
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        const data = JSON.parse(line) as typeof last & { done?: boolean }
        if (data.error) throw new Error(data.error)
        if (data.done) {
          last = data
          ended = true
        }
      }
    }
    if (buffer.trim()) {
      const data = JSON.parse(buffer) as typeof last & { done?: boolean }
      if (data.error) throw new Error(data.error)
      if (data.done) {
        last = data
        ended = true
      }
    }
    // Étape 520 (audit) : une réponse coupée (Ollama arrêté en route) n'est pas « trop courte » : on dit ce qui s'est passé.
    if (!ended) throw new Error(t('speed.cutOff'))
    return { tokens: last.eval_count, ns: last.eval_duration }
  } catch (err) {
    if (idle.signal.aborted && !signal.aborted) throw new Error(t('speed.stalled', { seconds: Math.round(SPEED_IDLE_MS / 1000) }))
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** La vitesse d'un modèle : chargé d'abord (jamais compté), puis les mêmes questions que pour tous les autres. */
async function measure(model: string, signal: AbortSignal, onEvent: (event: SpeedTestEvent) => void): Promise<number> {
  const numCtx = await fitToModelContext(model, SPEED_TEST_OPTIONS.num_ctx)
  const loaded = await preloadModel(model, numCtx, LOAD_TIMEOUT_MS, signal)
  if (signal.aborted) throw new DOMException('stopped', 'AbortError')
  if (!loaded) throw new Error(t('speed.loadFailed'))
  const speeds: number[] = []
  for (const [index, prompt] of SPEED_TEST_PROMPTS.entries()) {
    if (signal.aborted) throw new DOMException('stopped', 'AbortError')
    onEvent({ type: 'measuring', model, question: index + 1, total: SPEED_TEST_PROMPTS.length })
    const { tokens, ns } = await ask(model, prompt, numCtx, signal)
    const speed = speedOfAnswer(tokens, ns)
    if (speed !== null) speeds.push(speed)
  }
  const result = median(speeds)
  if (result === null) throw new Error(t('speed.tooShort'))
  return result
}

/**
 * Étape 601 (Léo : « poids il fait poids et vitesse fait vitesse ») : le poids d'un modèle — chargé, pesé, rien d'autre
 * (aucune question posée : quelques secondes par modèle une fois téléchargé).
 */
async function weigh(model: string, signal: AbortSignal, onEvent: (event: SpeedTestEvent) => void): Promise<SpeedTestMemory> {
  const numCtx = await fitToModelContext(model, SPEED_TEST_OPTIONS.num_ctx)
  onEvent({ type: 'weighing', model })
  // La mémoire libre AVANT le chargement (aucun autre modèle n'est chargé), puis juste APRÈS.
  const before = await freeMemory()
  const loaded = await preloadModel(model, numCtx, LOAD_TIMEOUT_MS, signal)
  const after = loaded ? await freeMemory() : null
  if (signal.aborted) throw new DOMException('stopped', 'AbortError')
  if (!loaded) throw new Error(t('speed.loadFailed'))
  const memory = await loadedMemory(model, numCtx, before, after)
  if (!memory) throw new Error(t('weigh.unreadable'))
  return memory
}

type FreeMemory = { ramGb: number; vramGb: number | null }

/** La mémoire libre maintenant : celle du PC (toujours connue) et celle de la carte (`null` sans carte NVIDIA). */
async function freeMemory(): Promise<FreeMemory> {
  const gpu = await getLiveGpuStatus().catch(() => ({ freeVramGb: null }))
  return { ramGb: detectFreeRamGb(), vramGb: gpu.freeVramGb }
}

/**
 * Étape 599, corrigée à l'étape 600 (fichier de Léo du 20/12 : Muse Glimmer 1.5, 19 Go de fichiers, relevé à
 * « 2,6 Go ») : le chiffre venait de `/api/ps`, et le moteur llama-server d'Ollama 0.40.25 y annonce une taille fausse
 * pour ce modèle (vérifié ici sur qwen3.5:4b : `size_vram` = 2,5 Go sur une machine SANS carte graphique). La mémoire
 * est donc MESURÉE : ce qui a disparu de la mémoire libre du PC et de la carte entre « avant le chargement » et
 * « juste après » (aucun autre modèle n'est chargé pendant le test). `memoryGb` = total, `vramGb` = part sur la carte,
 * au dixième de Go. Ce qu'Ollama annonce est gardé à côté (`reportedGb`), pour comparer — jamais pour décider.
 * Limite dite : un autre logiciel qui prend ou rend de la mémoire pendant ces secondes fausse la mesure d'autant.
 */
async function loadedMemory(model: string, numCtx: number, before: FreeMemory, after: FreeMemory | null): Promise<SpeedTestMemory | null> {
  if (!after) return null
  const round = (value: number): number => Math.round(value * 10) / 10
  const ramGb = Math.max(0, before.ramGb - after.ramGb)
  const vramGb = before.vramGb !== null && after.vramGb !== null ? Math.max(0, before.vramGb - after.vramGb) : 0
  const total = round(ramGb + vramGb)
  // Rien n'a bougé (lecture impossible, modèle déjà en mémoire) : pas une mesure.
  if (!(total > 0)) return null
  const listed = (await loadedOllamaModels().catch(() => null))?.find((m) => speedKey(m.model) === speedKey(model))
  return { memoryGb: total, vramGb: round(vramGb), numCtx, ...(listed && listed.sizeGb > 0 ? { reportedGb: round(listed.sizeGb) } : {}) }
}

/** Décharge un modèle tout de suite (keep_alive 0, méthode documentée par Ollama) : le suivant a toute la carte. */
async function unload(model: string): Promise<void> {
  await fetch(`${config.ollama.host}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: 0 })
  }).catch(() => undefined)
}

/**
 * Teste `chosen` (seulement des modèles de Jaris : un nom venu de l'écran qui n'en est pas est ignoré). Résout à la fin,
 * `stopped` si l'utilisateur a arrêté. Chaque vitesse est enregistrée dès que son modèle est fini.
 */
export async function runSpeedTest(
  chosen: readonly string[],
  onEvent: (event: SpeedTestEvent) => void,
  // Étape 601 : `weigh` = mesurer le poids des modèles au lieu de leur vitesse (même déroulé, même arrêt, même ménage).
  mode: 'speed' | 'weigh' = 'speed'
): Promise<{ tested: number; stopped?: boolean }> {
  if (running) throw new Error(t('speed.running'))
  const known = new Set(getSpeedTestCandidateSizes().map((c) => c.model))
  const models = [...new Set(chosen)].filter((m) => known.has(m))
  const controller = new AbortController()
  running = controller
  const run = runModels(models, controller, onEvent, mode)
  finished = run.catch(() => undefined)
  try {
    return await run
  } finally {
    if (running === controller) running = null
  }
}

async function runModels(
  models: readonly string[],
  controller: AbortController,
  onEvent: (event: SpeedTestEvent) => void,
  mode: 'speed' | 'weigh'
): Promise<{ tested: number; stopped?: boolean }> {
  let tested = 0
  {
    return await runWithLocalOllama(async () => {
      // Une carte libre pour tout le monde : aucun autre modèle chargé ne fausse la mesure.
      await unloadOllamaModels()
      for (const [index, model] of models.entries()) {
        if (controller.signal.aborted) break
        onEvent({ type: 'progress', done: index, total: models.length })
        let downloaded = false
        try {
          downloaded = await pullModelIfMissing(
            model,
            undefined,
            (progress) => progress && onEvent({ type: 'downloading', model, percent: progress.percent }),
            controller.signal
          )
        } catch (err) {
          if (controller.signal.aborted) break
          onEvent({ type: 'skipped', model, reason: err instanceof Error ? err.message : String(err) })
          continue
        }
        try {
          if (mode === 'weigh') {
            const memory = await weigh(model, controller.signal, onEvent)
            await saveModelMemory(model, memory)
            tested++
            onEvent({ type: 'weighed', model, memoryGb: memory.memoryGb, vramGb: memory.vramGb })
          } else {
            const speed = await measure(model, controller.signal, onEvent)
            await saveSpeedResult(model, speed)
            tested++
            onEvent({ type: 'done', model, speed })
          }
        } catch (err) {
          if (controller.signal.aborted) break
          onEvent({ type: 'skipped', model, reason: err instanceof Error ? err.message : String(err) })
        } finally {
          await unload(model)
          // Comme le test des modèles : un modèle téléchargé POUR le test, et qui ne sert à aucun rôle, est supprimé.
          // Étape 520 (audit) : les rôles relus À CE MOMENT — le test dure des heures, et « Retester la configuration »
          // a pu entre-temps choisir ce modèle déjà téléchargé (il était supprimé sous les pieds de Jaris).
          if (downloaded && !(await modelsInUse()).has(speedKey(model))) await deleteModel(model).catch(() => undefined)
        }
      }
      if (controller.signal.aborted) return { tested, stopped: true }
      onEvent({ type: 'progress', done: models.length, total: models.length })
      return { tested }
    })
  }
}

/**
 * Le bouton « Arrêter » : la question en cours est abandonnée, ce qui est déjà mesuré reste. Résout quand le test est
 * vraiment fini, nettoyage compris (étape 520 : quitter ou déplacer les données l'attend, sinon le modèle téléchargé
 * pour le test restait sur le disque, Ollama déjà arrêté).
 */
export async function stopSpeedTest(): Promise<void> {
  running?.abort()
  await finished
}

/**
 * Étape 516 (Léo : « je vais te donner les résultats et personne ne va faire de test : quand il installe, il voit tous
 * les scores, de duel, de vitesse, de tout ; l'utilisateur ne fait rien ») : comme le fichier de l'analyse, le fichier
 * des vitesses que Léo m'envoie, avec ce qui les rend lisibles ailleurs : la carte graphique, la mémoire, Ollama,
 * Jaris, la version du test. `null` : aucune vitesse mesurée.
 */
export async function buildSpeedExport(appVersion: string): Promise<{ json: string; models: number } | null> {
  const results = getSpeedResults()
  // Étape 601 : les poids mesurés partent dans le même fichier (`memory`), même sans aucune vitesse mesurée ici.
  const memory = getModelMemories()
  const models = new Set([...Object.keys(results), ...Object.keys(memory)]).size
  if (!models) return null
  const gpu = await detectGpu().catch(() => ({ name: null, vramGb: null }))
  const ollama = await runWithLocalOllama(() => fetchOllamaVersion()).catch(() => null)
  const file = {
    kind: 'jaris-speed-test',
    testVersion: SPEED_TEST_VERSION,
    jaris: appVersion,
    ollama,
    gpu: gpu.name,
    vramGb: gpu.vramGb,
    ramGb: detectRamGb(),
    exportedAt: new Date().toISOString(),
    results,
    memory
  }
  return { json: JSON.stringify(file, null, 2), models }
}
