import assert from 'node:assert/strict'
import { scoresModule } from './verified-scores-for-tests.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Étape 534 (Léo : « choisir la RAM à ajouter, ou juste 100 % VRAM pour être plus rapide, ou plus lent mais plus de
 * modèles », réponses : « 3 choix simples », « tous les rôles ») : Le plus rapide (carte seule), Équilibré (comme avant),
 * Le plus de modèles (carte + RAM pour tous les rôles et tous les modèles). Notes fictives (étape 555 : table au format
 * de shared/modelScores.ts au lieu d'UGI, sur des modèles encore au catalogue), carte de 10 Go, 32 Go de RAM.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

// Mémoire chargée (contexte 16 384, MODEL_MEMORY_16K_GB) : gemma4:e4b (7,4 Go, lit les images) tient sur une carte de
// 10 Go ; K2 Horizon 3.7B (5,8 Go) tient aussi sur la carte de 8 Go de Léo ; north-mini-code-1.0 (19,7 Go, texte seul) est
// fait pour déborder sur la RAM ; gemma4:31b (24,0 Go) ne déborde qu'en « Le plus de modèles ».
// K2 Horizon 0.9B : le plus léger noté, pour que le repli des toutes petites cartes (étape 332) ne décide pas à la place.
const K2_TINY = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
const K2_SMALL = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
const E4B = 'gemma4:e4b'
const NORTH = 'north-mini-code-1.0'
const SCORES = scoresModule({ [K2_TINY]: 6, [K2_SMALL]: 15, [E4B]: 20, [NORTH]: 27, 'gemma4:31b': 39 })

const REAL_MARGIN_GB = Number(
  /export const RESOURCE_SAFETY_MARGIN_GB = (\d+)/.exec(readFileSync(new URL('../electron/services/systemResources.ts', import.meta.url), 'utf8'))[1]
)

function setup({ vramMib = 10 * 1024, ramGb = 32, scores = SCORES } = {}) {
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, '', '')
  exec[promisify.custom] = (cmd) =>
    // nvidia-smi : la carte (nom, taille), ou sa mémoire libre et sa température (3 Go libres, 60 °C).
    Promise.resolve({ stdout: vramMib === null ? '' : String(cmd).includes('memory.free') ? '3072, 60\n' : `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    },
    '../../shared/modelScores': scores,
    '../paths': { resourcesRoot: () => '/fake/resources' },
    './dataLocation': { getDataRoot: () => '/fake/data' },
    // Étape 536 : la VRAIE marge (16 Go, relue dans systemResources.ts) — une fausse marge de 4 Go cachait qu'un PC de
    // 16 Go n'avait aucune RAM pour les modèles, donc trois choix identiques.
    './systemResources': { RESOURCE_SAFETY_MARGIN_GB: REAL_MARGIN_GB, detectRamGb: () => ramGb },
    './ollama': { getModelInfo: async () => null, getInstalledModelSizeBytes: async () => null, listInstalledModels: async () => [] }
  }
  const exports = {}
  vm.runInNewContext(source, { exports, module: { exports }, require: withI18n((name) => modules[name] ?? nodeRequire(name)) })
  exports.setOllamaVersionSource(() => '0.40.18')
  return exports
}

const picks = async (memoryMode, machine) => {
  const r = await setup(machine).pickBestModelsFromBenchmark(new Set(), memoryMode ? { name: 'Léo', memoryMode } : null)
  return { medium: r.models.medium, large: r.models.large, vision: r.visionModel, code: r.codeModel }
}

test('étape 534 : Équilibré = comme avant (sans réglage), Moyen sur la carte, Élevé et Code débordent sur la RAM', async () => {
  const before = await picks(undefined)
  assert.deepEqual(await picks('balanced'), before, 'sans réglage = Équilibré')
  assert.deepEqual(before, { medium: E4B, large: NORTH, vision: E4B, code: NORTH })
})

test('étape 534 : sans carte graphique, « Le plus rapide » ne bloque pas tout (la RAM est la seule mémoire)', async () => {
  const cardless = { vramMib: null, ramGb: 32 }
  assert.deepEqual(await picks('fast', cardless), await picks('balanced', cardless))
})

// Étape 555 : le test « les duels suivent le réglage » est retiré avec les duels (getDuelModelList n'existe plus).

test('étape 536 : la marge de RAM du test est la vraie (16 Go)', () => {
  assert.equal(REAL_MARGIN_GB, 16)
})

test('étape 536 : en « Le plus de modèles », la mémoire libre de la carte ne remplace plus le modèle choisi', async () => {
  const m = setup()
  let mode = 'balanced'
  m.setMemoryModeSource(async () => mode)
  assert.deepEqual({ ...(await m.getModelGpuStatus()) }, { freeVramGb: 3, tempC: 60 }, 'Équilibré : la carte libre compte')
  mode = 'models'
  assert.deepEqual({ ...(await m.getModelGpuStatus()) }, { freeVramGb: null, tempC: 60 }, 'Le plus de modèles : plus de repli, la chaleur compte')
  // Le profil illisible ne bloque rien : comme Équilibré.
  m.setMemoryModeSource(async () => {
    throw new Error('profil illisible')
  })
  assert.equal((await m.getModelGpuStatus()).freeVramGb, 3)
})

test('étape 537 : les réglages qui donnent les mêmes modèles, par groupe de 2 ou 3', async () => {
  const m = setup()
  const group = (byMode) => JSON.parse(JSON.stringify(m.groupSameMemoryModes((mode) => byMode[mode])))
  assert.deepEqual(group({ fast: 'a', balanced: 'b', models: 'c' }), [])
  assert.deepEqual(group({ fast: 'a', balanced: 'a', models: 'c' }), [['fast', 'balanced']])
  assert.deepEqual(group({ fast: 'a', balanced: 'b', models: 'b' }), [['balanced', 'models']])
  assert.deepEqual(group({ fast: 'a', balanced: 'a', models: 'a' }), [['fast', 'balanced', 'models']])
  // Le vrai calcul : PC de Léo (16 Go) → Rapide = Équilibré ; PC de 32 Go → les trois différents.
  const same = async (machine) => JSON.parse(JSON.stringify((await setup(machine).getMyModelPicks({ name: 'Léo' })).sameMemoryModes))
  assert.deepEqual(await same({ vramMib: 8176, ramGb: 15.9 }), [['fast', 'balanced']])
  assert.deepEqual(await same({ vramMib: 8 * 1024, ramGb: 32 }), [])
})

// Étape 587 (Léo : « mets juste Recommandé ou Personnalisé ») : les trois choix de mémoire sont remplacés — un ancien
// réglage « Le plus rapide » ou « Le plus de modèles » resté dans un profil ne change plus rien (Recommandé = Équilibré).
test('étape 587 : un ancien réglage de mémoire dans le profil ne change plus les modèles (Recommandé = Équilibré)', async () => {
  const recommended = await picks(undefined)
  assert.deepEqual(await picks('fast'), recommended)
  assert.deepEqual(await picks('models'), recommended)
})

test('étape 587 : Personnalisé — le modèle choisi remplace celui de Jaris, même trop gros ; hors catalogue ou Vision sans image : ignoré', async () => {
  const hs = setup()
  const base = await hs.pickBestModelsFromBenchmark(new Set(), null)
  const catalog = await hs.getModelCatalog(null)
  const tooBig = catalog.models.filter((m) => m.fit === 'none').at(-1)
  assert.ok(tooBig, 'un modèle trop gros existe pour ce PC dans le catalogue')
  const noImages = catalog.models.find((m) => !m.readsImages)
  const custom = await hs.pickBestModelsFromBenchmark(new Set(), {
    name: 'Léo',
    modelChoice: 'custom',
    customModels: { medium: tooBig.model, code: 'qwen9:999b-inventé', vision: noImages.model }
  })
  assert.equal(custom.models.medium, tooBig.model, 'même trop gros : la personne peut')
  assert.equal(custom.codeModel, base.codeModel, 'un modèle hors catalogue est ignoré')
  assert.equal(custom.visionModel, base.visionModel, 'Vision : seulement un modèle qui lit les images')
  assert.equal(custom.models.flash, base.models.flash, 'un rôle sans choix garde celui de Jaris')
  // Recommandé : la liste perso, même remplie, n'agit pas.
  const recommended = await hs.pickBestModelsFromBenchmark(new Set(), { name: 'Léo', modelChoice: 'recommended', customModels: { medium: tooBig.model } })
  assert.equal(recommended.models.medium, base.models.medium)
})

test('étape 587 : le catalogue — tous les modèles, du plus léger au plus lourd, chacun avec ce qu’il donne sur ce PC', async () => {
  const catalog = await setup().getModelCatalog({ name: 'Léo', modelChoice: 'custom', customModels: { large: 'inventé:1b' } })
  assert.equal(catalog.choice, 'custom')
  assert.equal(Object.keys(catalog.custom).length, 0, 'un choix hors catalogue n’est jamais rendu')
  const needs = catalog.models.map((m) => m.needGb)
  assert.equal(JSON.stringify(needs), JSON.stringify([...needs].sort((a, b) => a - b)))
  assert.equal([...new Set(catalog.models.map((m) => m.fit))].sort().join(','), 'gpu,none,ram', 'les trois badges existent sur cette machine')
  const firstRam = catalog.models.findIndex((m) => m.fit === 'ram')
  const firstNone = catalog.models.findIndex((m) => m.fit === 'none')
  assert.ok(catalog.models.slice(0, firstRam).every((m) => m.fit === 'gpu') && firstRam < firstNone, 'du plus rapide au trop gros')
  for (const role of ['flash', 'medium', 'large', 'vision', 'code']) assert.ok(catalog.recommended[role], role)
})

// Étape 598 (Léo, sur Muse Glimmer 1.5 que la machine de mesure n'a pas pu faire répondre : « Je teste sur mon PC ») :
// au catalogue, proposé en « Personnalisé », mais jamais choisi tout seul tant qu'il n'a pas été vu répondre.
test('étape 598 : Muse Glimmer 1.5 — au catalogue avec sa note, jamais choisi tout seul, accepté en Personnalisé', async () => {
  const MUSE_15 = 'muse-glimmer-1.5:30b-q4_K'
  // Sa note (31, capture de Léo) est dans le vrai tableau des notes ; les notes de ce fichier de tests sont fictives.
  assert.match(readFileSync(new URL('../shared/modelScores.ts', import.meta.url), 'utf8'), /'muse-glimmer-1\.5:30b-q4_K': \{ sourceName: 'Muse Glimmer 1\.5 \(xhigh\)', intelligence: 31 \}/)
  for (const machine of [{ vramMib: 8 * 1024, ramGb: 32 }, { vramMib: 24 * 1024, ramGb: 64 }, { vramMib: 48 * 1024, ramGb: 128 }, { vramMib: null, ramGb: 64 }]) {
    // La MEILLEURE note de tous (fictive, loin devant) et un Ollama assez récent : sans la règle « choix manuel
    // seulement », c'est lui que Jaris prendrait partout où il tient.
    const hs = setup({ ...machine, scores: scoresModule({ [K2_TINY]: 6, [K2_SMALL]: 15, [E4B]: 20, [NORTH]: 27, 'gemma4:31b': 39, [MUSE_15]: 99 }) })
    hs.setOllamaVersionSource(() => '0.40.25')
    assert.ok(hs.MANUAL_ONLY_MODELS.has(MUSE_15))
    const auto = await hs.pickBestModelsFromBenchmark(new Set(), null)
    const chosen = [auto.models.flash, auto.models.medium, auto.models.large, auto.visionModel, auto.codeModel]
    assert.equal(chosen.includes(MUSE_15), false, `${JSON.stringify(machine)} : choisi tout seul (${chosen.join(', ')})`)
    const catalog = await hs.getModelCatalog(null)
    assert.equal(Object.values(catalog.recommended).includes(MUSE_15), false, '« Recommandé » ne le propose pas non plus')
    const entry = catalog.models.find((m) => m.model === MUSE_15)
    assert.ok(entry, 'visible dans le catalogue de « Personnalisé »')
    assert.equal(entry.intelligence, 99)
    assert.equal(entry.readsImages, true)
    assert.equal(entry.needGb, 18.8)
    // La personne le choisit elle-même : accepté pour Élevé, Vision (il lit les images) et Code.
    const custom = await hs.pickBestModelsFromBenchmark(new Set(), { name: 'Léo', modelChoice: 'custom', customModels: { large: MUSE_15, vision: MUSE_15, code: MUSE_15 } })
    assert.deepEqual([custom.models.large, custom.visionModel, custom.codeModel], [MUSE_15, MUSE_15, MUSE_15])
    assert.equal(custom.models.medium, auto.models.medium, 'les rôles sans choix gardent celui de Jaris')
  }
})
