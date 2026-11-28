import assert from 'node:assert/strict'
import { ugiTable } from './verified-scores-for-tests.mjs'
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
 * Le plus de modèles (carte + RAM pour tous les rôles et tous les modèles). Notes UGI fictives, carte de 8 Go, 32 Go de RAM.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

// qwen3.5:4b tient sur la carte ; qwen3.5:9b (7,7 Go chargé) non ; gpt-oss:20b est fait pour déborder sur la RAM ;
// gemma4:31b ne déborde qu'en « Le plus de modèles ».
// qwen3.5:0.8b : le plus léger noté, pour que le repli des toutes petites cartes (étape 332) ne décide pas à la place.
const UGI = ugiTable({ 'qwen3.5:0.8b': 6, 'qwen3.5:4b': 20, 'qwen3.5:9b': 25, 'gpt-oss:20b': 27, 'gemma4:31b': 39 })

const REAL_MARGIN_GB = Number(
  /export const RESOURCE_SAFETY_MARGIN_GB = (\d+)/.exec(readFileSync(new URL('../electron/services/systemResources.ts', import.meta.url), 'utf8'))[1]
)

function setup({ vramMib = 8 * 1024, ramGb = 32 } = {}) {
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, '', '')
  exec[promisify.custom] = (cmd) =>
    // nvidia-smi : la carte (nom, taille), ou sa mémoire libre et sa température (3 Go libres, 60 °C).
    Promise.resolve({ stdout: vramMib === null ? '' : String(cmd).includes('memory.free') ? '3072, 60\n' : `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('ugi-scores.md')) return UGI
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    },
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
  assert.deepEqual(before, { medium: 'qwen3.5:4b', large: 'gpt-oss:20b', vision: 'qwen3.5:4b', code: 'gpt-oss:20b' })
})

test('étape 534 : Le plus rapide = tous les rôles sur la carte graphique', async () => {
  assert.deepEqual(await picks('fast'), { medium: 'qwen3.5:4b', large: 'qwen3.5:4b', vision: 'qwen3.5:4b', code: 'qwen3.5:4b' })
})

test('étape 534 : Le plus de modèles = la RAM pour tous les rôles et tous les modèles', async () => {
  assert.deepEqual(await picks('models'), { medium: 'gemma4:31b', large: 'gemma4:31b', vision: 'gemma4:31b', code: 'gemma4:31b' })
})

test('étape 534 : sans carte graphique, « Le plus rapide » ne bloque pas tout (la RAM est la seule mémoire)', async () => {
  const cardless = { vramMib: null, ramGb: 32 }
  assert.deepEqual(await picks('fast', cardless), await picks('balanced', cardless))
})

test('étape 534 : les duels suivent le réglage — Le plus rapide ne propose que ce qui tient sur la carte', async () => {
  const m = setup()
  const fits = async (memoryMode) =>
    (await m.getDuelModelList('conversation', { name: 'Léo', memoryMode })).filter((o) => o.reason === null).map((o) => o.model)
  const fast = await fits('fast')
  const balanced = await fits('balanced')
  const models = await fits('models')
  assert.ok(!fast.includes('gpt-oss:20b') && balanced.includes('gpt-oss:20b'), 'gpt-oss:20b déborde : seulement hors « Le plus rapide »')
  assert.ok(!balanced.includes('gemma4:31b') && models.includes('gemma4:31b'), 'gemma4:31b : seulement « Le plus de modèles »')
  assert.ok(fast.length < balanced.length && balanced.length < models.length)
})

test('étape 536 : la marge de RAM du test est la vraie (16 Go)', () => {
  assert.equal(REAL_MARGIN_GB, 16)
})

test('étape 536 : PC de 16 Go (carte de 8 Go) — « Le plus de modèles » garde 6 Go pour Windows et propose plus gros', async () => {
  const léo = { vramMib: 8176, ramGb: 15.9 }
  const fast = await picks('fast', léo)
  // Équilibré garde 16 Go libres : sur 16 Go, rien ne déborde, donc comme « Le plus rapide » (choix de Léo).
  assert.deepEqual(await picks('balanced', léo), fast)
  const models = await picks('models', léo)
  assert.notDeepEqual(models, fast, 'les trois choix donnaient les mêmes modèles')
  // Carte : 7 Go utilisables ; RAM : 15,9 − 6 = 9,9 Go. gpt-oss:20b (≈ 14 Go chargé) tient, gemma4:31b non.
  assert.equal(models.large, 'gpt-oss:20b', 'un modèle qui déborde sur la RAM permise')
  assert.ok(!Object.values(models).includes('gemma4:31b'), 'gemma4:31b dépasse la carte + 9,9 Go')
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
