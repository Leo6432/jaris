import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import { loadModelChoice } from './load-model-choice.mjs'

/**
 * Étape 609 (Léo : « choisir le contexte max de chaque modèle… ça doit voir le matériel de l'utilisateur et pas proposer 1M
 * de contexte s'il a un PC nul… Jaris sait ou pas le poids avec chacun des contextes ? ») : la mémoire de chaque taille,
 * et ce qu'un PC donné a le droit de choisir.
 */
const nodeRequire = createRequire(import.meta.url)
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const modelContexts = loadTsModule('shared/modelContexts.ts')
const contextMemory = loadTsModule('shared/contextMemory.ts', { './modelContexts': modelContexts })
const { CONTEXT_STEPS, CONTEXT_PLAN_GB, contextStepsOf, contextGrowthGb } = contextMemory

const NEEDS = [
  { model: 'lfm3:1.7b', needGb: 2.2 },
  { model: 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', needGb: 6.2 },
  { model: 'muse-glimmer-1.5:30b-q4_K', needGb: 20 },
  { model: 'qwen4:35b-a3b', needGb: 37.4 }
]
const [LFM, NANBEIGE, GLIMMER, QWEN] = NEEDS.map(({ model }) => model)
const fitFor = (gb, budgets) => (gb <= budgets.gpuGb ? 'gpu' : gb <= budgets.totalGb ? 'ram' : 'none')

/** contextLimits.ts sur un PC donné : `gpuGb` et `totalGb`, la mémoire que les modèles peuvent y prendre. */
function pc(gpuGb, totalGb, { cacheGb = 0, freeRamGb = 999, freeVramGb = 0, loaded = [], needs = NEEDS, installed = needs.map(({ model }) => model) } = {}) {
  const seen = { reads: 0 }
  const module = loadTsModule('electron/services/contextLimits.ts', {
    '../../shared/contextMemory': contextMemory,
    './systemResources': { detectRamGb: () => 32, promptCacheGb: () => cacheGb, detectFreeRamGb: () => freeRamGb, CONTEXT_CHECKPOINTS: 4 },
    './ollama': {
      loadedOllamaModels: async () => loaded,
      listInstalledModels: async () => {
        if (!installed) throw new Error('Ollama injoignable')
        return installed
      }
    },
    './modelChoice': loadModelChoice(),
    './hardwareScan': {
      detectGpu: async () => {
        seen.reads++
        return { vramGb: gpuGb || null }
      },
      memoryBudgets: () => ({ gpuGb, totalGb }),
      fitFor,
      getLiveGpuStatus: async () => ({ freeVramGb, tempC: null }),
      listCatalogNeeds: () => needs,
      modelRoleUsage: async (profile) => ({
        models: { flash: LFM, medium: NANBEIGE, large: GLIMMER, vision: GLIMMER, code: GLIMMER, ...profile?.models },
        usage: new Map([[LFM, ['Faible']], [NANBEIGE, ['Moyen']], [GLIMMER, ['Élevé', 'Code']]])
      })
    }
  })
  return { ...module, seen }
}

test('chaque modèle du catalogue a sa mémoire pour chaque taille de contexte, jusqu’à son maximum', () => {
  const names = [...new Set([...read('electron/services/hardwareScan.ts').match(/const MODEL_MEMORY_16K_GB[\s\S]*?\n\}/)[0].matchAll(/^\s+'([^']+)':/gm)].map((m) => m[1]))]
  assert.ok(names.length >= 20, `${names.length} modèles lus dans hardwareScan.ts`)
  for (const model of names) {
    const steps = contextStepsOf(model)
    assert.ok(steps.length > 0, `${model} : contexte maximal inconnu`)
    assert.equal(CONTEXT_PLAN_GB[model]?.length, steps.length, `${model} : une mémoire par taille (${steps.join(', ')})`)
    const plan = CONTEXT_PLAN_GB[model]
    assert.ok(plan.every((gb, i) => i === 0 || gb > plan[i - 1]), `${model} : un plus grand contexte pèse plus`)
    assert.equal(contextGrowthGb(model, 16384), 0)
  }
  for (const model of Object.keys(CONTEXT_PLAN_GB)) assert.ok(names.includes(model), `${model} n'est plus au catalogue`)
})

test('les tailles sont les mêmes que celles qu’Ollama ouvre vraiment', () => {
  const opened = JSON.parse(read('electron/services/ollama.ts').match(/AUTO_CONTEXT_STEPS = (\[[\d, ]+\])/)[1])
  assert.deepEqual([...CONTEXT_STEPS], opened)
})

test('un petit PC ne se voit jamais proposer un contexte qu’il ne peut pas tenir', async () => {
  const { getContextSettings, checkedContextMax } = pc(7, 33)
  const { models } = await getContextSettings(null)
  const nanbeige = models.find((entry) => entry.model === NANBEIGE)
  // 27,1 Go à 128k ; 51 Go à 256k, 98,8 Go à 512k.
  assert.equal(nanbeige.largest, 131072)
  assert.deepEqual(nanbeige.steps.map((step) => step.fit), ['gpu', 'ram', 'ram', 'ram', 'none', 'none'])
  assert.equal(models.find((entry) => entry.model === GLIMMER).largest, 524288, '1M : 35,8 Go, trop pour 33')
  assert.equal(models.some((entry) => entry.model === QWEN), false, 'un modèle trop gros et pas utilisé n’est pas montré')
  // Et le main refuse ce que l'écran n'aurait pas dû envoyer.
  for (const [model, tokens] of [[NANBEIGE, 262144], [NANBEIGE, 20000], [NANBEIGE, '32768'], ['inconnu', 32768], [NANBEIGE, undefined]]) {
    assert.equal(await checkedContextMax(null, model, tokens), undefined, `${model} ${tokens}`)
  }
})

test('sans réglage : le plus grand contexte qui ne ralentit rien, jamais plus de 64k', async () => {
  const limit = async (machine, model) => (await machine.contextLimitFor(model, null)).comfort
  const small = pc(7, 33)
  assert.equal(await limit(small, LFM), 65536, 'tient sur la carte à 64k (et à 256k : ce serait plus long à relire)')
  assert.equal(await limit(small, NANBEIGE), 16384, 'à 32k il déborderait de la carte')
  assert.equal(await limit(small, GLIMMER), 65536, 'déjà sur la RAM : 64k n’ajoute presque rien')
  assert.equal(await limit(pc(23, 81), NANBEIGE), 65536)
  // Trop juste même au premier palier (8 Go de RAM, sans carte) : Jaris reste au plus petit.
  assert.deepEqual(await pc(0, 2).contextLimitFor(LFM, null), { ceiling: 32768, comfort: 16384, chosen: false })
  // Un long document peut quand même aller jusqu'à ce que la mémoire tient.
  assert.equal((await small.contextLimitFor(NANBEIGE, null)).ceiling, 131072)
  assert.equal(await small.contextLimitFor('modele-perso', null), null, 'poids inconnu : aucune limite inventée')
})

test('la taille choisie vaut partout ; Auto l’efface ; un autre PC la ramène à ce qu’il peut tenir', async () => {
  const machine = pc(7, 64)
  const contextMax = await machine.checkedContextMax({ contextMax: { [LFM]: 131072 } }, NANBEIGE, 262144)
  assert.deepEqual(contextMax, { [LFM]: 131072, [NANBEIGE]: 262144 })
  const profile = { contextMax }
  assert.deepEqual(await machine.contextLimitFor(NANBEIGE, profile), { ceiling: 262144, comfort: 262144, chosen: true })
  assert.deepEqual(await machine.contextLimitFor(`${LFM}`, profile), { ceiling: 131072, comfort: 131072, chosen: true })
  const entry = (await machine.getContextSettings(profile)).models.find(({ model }) => model === NANBEIGE)
  assert.equal(entry.chosen, 262144)
  assert.deepEqual(entry.limits, { chat: 262144, app: 262144, agent: 262144 })
  assert.deepEqual(await pc(7, 33).contextLimitFor(NANBEIGE, profile), { ceiling: 131072, comfort: 131072, chosen: true })
  assert.deepEqual(await machine.checkedContextMax(profile, NANBEIGE, null), { [LFM]: 131072 })
  assert.deepEqual(await machine.checkedContextMax(profile, NANBEIGE, 16384), { [LFM]: 131072 }, 'la taille automatique = plus de réglage')
})

test('la jauge connaît le vrai modèle derrière « Élevé », et la carte n’est lue qu’une fois', async () => {
  const machine = pc(7, 64)
  assert.equal((await machine.getContextSettings(null)).chatModel, NANBEIGE)
  const chosen = await machine.getContextSettings({ models: { flash: LFM, medium: NANBEIGE, large: GLIMMER }, modelChoices: { chat: 'role:large' } })
  assert.equal(chosen.chatModel, GLIMMER)
  await Promise.all([machine.contextLimitFor(LFM, null), machine.contextLimitFor(GLIMMER, null)])
  assert.equal(machine.seen.reads, 1)
})

// Étape 612, Léo (capture : 22 modèles sous « Voir les autres modèles », 2 utilisés) : « enlève ça, en plus on croit que
// c'est nos modèles ».
test('étape 612 : seulement les modèles utilisés ou installés, jamais tout le catalogue', async () => {
  const needs = [...NEEDS, { model: 'gemma4:e4b', needGb: 8.2 }, { model: 'north-mini-code-1.0', needGb: 20.5 }]
  const shown = async (options, profile = null) => (await pc(7, 64, { needs, ...options }).getContextSettings(profile)).models.map((entry) => entry.model)
  assert.deepEqual(await shown({ installed: [LFM, NANBEIGE, GLIMMER] }), [LFM, NANBEIGE, GLIMMER])
  // Installé sans servir à un rôle : montré, après les autres. Ollama écrit `:latest` un modèle sans version.
  assert.deepEqual(await shown({ installed: [LFM, NANBEIGE, GLIMMER, 'north-mini-code-1.0:latest', 'un-autre:7b'] }), [LFM, NANBEIGE, GLIMMER, 'north-mini-code-1.0'])
  // Ollama ne répond pas : les modèles utilisés, et celui choisi pour le Chat (la jauge en a besoin).
  assert.deepEqual(await shown({ installed: null }), [LFM, NANBEIGE, GLIMMER])
  assert.deepEqual(await shown({ installed: null }, { modelChoices: { chat: 'gemma4:e4b' } }), [LFM, NANBEIGE, GLIMMER, 'gemma4:e4b'])
})

test('étape 612 : la liste est relue après une suppression ou « Retester la configuration »', () => {
  const main = read('electron/main.ts')
  for (const channel of ['deleteUnusedModel', 'runQuickSetup']) {
    const start = main.indexOf(`ipcMain.handle(IPC_CHANNELS.${channel}`)
    const handler = main.slice(start, main.indexOf('ipcMain.handle(', start + 20))
    assert.ok(start > 0 && handler.includes('broadcast(IPC_CHANNELS.modelChoiceChanged)'), channel)
  }
})

// Étape 610 (Léo : « faut pas qu'un PC se retrouve avec des paramètres qu'il ne peut pas assumer ») : ce qu'Ollama garde en
// RAM en plus du modèle, et la mémoire vraiment libre.
test('étape 610 : la place des conversations et des points de reprise gardés par Ollama est comptée', async () => {
  const largest = async (options) => (await pc(7, 28, options).getContextSettings(null)).models.find((entry) => entry.model === NANBEIGE).largest
  assert.equal(await largest({}), 131072, '27,1 Go tiennent tout juste dans 28')
  assert.equal(await largest({ cacheGb: 2 }), 65536, 'mais pas avec 2 Go de conversations gardées en plus')
  const GEMMA = 'gemma4:31b'
  const gemma = pc(7, 40, { cacheGb: 2, needs: [{ model: GEMMA, needGb: 24 }] })
  // 64k : 28,5 Go + 2 + 4 points de reprise de 1,68 = 37,2 ; 128k : 34,5 + 8,7 = 43,2.
  assert.equal((await gemma.contextLimitFor(GEMMA, null)).ceiling, 65536)
  // Un modèle déjà utilisé n'est jamais retiré pour ça : sa première taille garde le verdict du catalogue.
  const tight = pc(7, 25, { cacheGb: 2, needs: [{ model: GEMMA, needGb: 24 }] })
  assert.deepEqual(await tight.contextLimitFor(GEMMA, null), { ceiling: 16384, comfort: 16384, chosen: false })
})

test('étape 610 : un jeu ouvert a pris la mémoire — le contexte ne grandit que jusqu’à ce qui tient maintenant', async () => {
  const now = (options, tokens = 131072) => pc(7, 64, options).contextFittingNow(NANBEIGE, tokens)
  assert.equal(await now({ freeRamGb: 40, freeVramGb: 7 }), 131072)
  assert.equal(await now({ freeRamGb: 10, freeVramGb: 1 }), 32768, '9,2 Go tiennent dans 10, pas 15,2')
  assert.equal(await now({ freeRamGb: 10, freeVramGb: 1, loaded: [{ model: NANBEIGE, vramGb: 5, sizeGb: 6 }] }), 65536, 'sa place actuelle est rendue avant')
  const other = { freeRamGb: 12, freeVramGb: 1, loaded: [{ model: GLIMMER, vramGb: 6, sizeGb: 20 }] }
  assert.equal(await now(other), 131072, 'avec une carte, Ollama décharge l’autre modèle')
  assert.equal(await pc(0, 64, other).contextFittingNow(NANBEIGE, 131072), 32768, 'sans carte, il le garde')
  assert.equal(await now({ freeRamGb: 1, freeVramGb: 0 }), 16384, 'jamais moins que la première taille')
  assert.equal(await now({ freeRamGb: 10, freeVramGb: 1 }, 20480), 20480, 'une taille entre deux paliers (mode Code)')
  assert.equal(await now({ freeRamGb: 1, loaded: null }), 131072, 'Ollama ne répond pas : rien à comparer')
  assert.equal(await pc(7, 64, { freeRamGb: 1 }).contextFittingNow('modele-perso', 65536), 65536)
})

test('étape 610 : Ollama reçoit ses limites selon la RAM du PC, et les mêmes sont comptées', () => {
  const { promptCacheGb, CONTEXT_CHECKPOINTS } = loadTsModule('electron/services/systemResources.ts', Object.fromEntries(['child_process', 'fs', 'os', 'path', 'util'].map((name) => [name, nodeRequire(name)])))
  assert.deepEqual([7.8, 15.8, 31.8, 63, 127].map(promptCacheGb), [0.5, 1, 2, 4, 4])
  assert.equal(CONTEXT_CHECKPOINTS, 4)
})
