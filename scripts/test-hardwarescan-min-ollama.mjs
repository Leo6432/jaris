import assert from 'node:assert/strict'
import { REAL_UGI_FILE, SCORES_WITHOUT_REMEASURE, ugiTable } from './verified-scores-for-tests.mjs'
import { withCodeForAll } from './scores-with-code.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Étape 312 (Léo : « ajoute sur tous les modèles test comme d'habitude, 3.7b, 0.9b, 7b et 32b ») : K2 Horizon
 * n'est chargé qu'à partir d'Ollama 0.40.4. Verrouillé ici : avec une version plus ancienne (ou inconnue),
 * Jaris ne le choisit pour AUCUN rôle et ne le propose pas au test — il téléchargerait des Go pour un modèle qui
 * ne démarre pas. Dès 0.40.4 (pré-version comprise), il redevient un candidat comme les autres.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
// Étape 531 : sans les 54 modèles « à remesurer » (voir verified-scores-for-tests.mjs).
const REAL_SCORES = SCORES_WITHOUT_REMEASURE

const K2 = {
  tiny: 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M',
  small: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
  mid: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M',
  large: 'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M'
}
const ALL_K2 = Object.values(K2)
// Étape 347 : deux autres modèles exigent une version d'Ollama (vérifiée pour de vrai, voir hardwareScan.ts).
const SPARK = 'hf.co/XHToken/Spark-X2.6-4B-GGUF:Q4_K_M'
const BOLT = 'nemotron-3.5-bolt:e4b'
const INKLING = 'inkling-2-mini:26b-a5b-iq4_NL'
const NANBEIGE = 'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M'
const onlyK2 = (models) => [...models].filter((m) => ALL_K2.includes(m)).sort()

// Étape 533 : le choix des modèles part des notes UGI (`ugi`) ; nos scores (`scores`) ne servent plus qu'à la liste des
// modèles à tester.
function setup({ scores, ugi = REAL_UGI_FILE, vramMib, ramGb = 32, ollamaVersion }) {
  // Même marque que les autres tests de ce module : sans elle, promisify(exec) résout vers un tableau et la VRAM
  // simulée est ignorée en silence.
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, `Fake GPU, ${vramMib}\n`, '')
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('verified-tool-scores.md')) return scores
        if (String(path).includes('ugi-scores.md')) return ugi
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    },
    '../paths': { resourcesRoot: () => '/fake/resources' },
    './dataLocation': { getDataRoot: () => '/fake/data' },
    './systemResources': { RESOURCE_SAFETY_MARGIN_GB: 16, detectRamGb: () => ramGb },
    './ollama': { getModelInfo: async () => null, getInstalledModelSizeBytes: async () => null, listInstalledModels: async () => [] }
  }
  const exports = {}
  vm.runInNewContext(source, { exports, module: { exports }, require: withI18n((name) => modules[name] ?? nodeRequire(name)) })
  if (ollamaVersion !== undefined) exports.setOllamaVersionSource(() => ollamaVersion)
  return exports
}

const picked = (result) => [result.models.flash, result.models.medium, result.models.large, result.visionModel, result.codeModel]

test('les quatre K2 Horizon exigent Ollama 0.40.4 ; la pré-version rc1 suffit', () => {
  const { modelsNeedingNewerOllama } = setup({ scores: '', vramMib: 8192 })
  assert.deepEqual(onlyK2(modelsNeedingNewerOllama('0.40.3')), [...ALL_K2].sort())
  assert.deepEqual(onlyK2(modelsNeedingNewerOllama('0.34.2')), [...ALL_K2].sort())
  assert.deepEqual(onlyK2(modelsNeedingNewerOllama('0.40.4-rc1')), [])
  assert.deepEqual(onlyK2(modelsNeedingNewerOllama('0.40.4')), [])
  assert.equal(modelsNeedingNewerOllama('0.41.0').size, 0)
  // Version inconnue (Ollama pas encore interrogé) : prudence, rien de K2 Horizon.
  assert.deepEqual(onlyK2(modelsNeedingNewerOllama(null)), [...ALL_K2].sort())
})

test('Spark-X2.6 exige Ollama 0.40.5 et Nemotron 3.5 Bolt E4B 0.40.10 (versions vérifiées pour de vrai)', () => {
  const { modelsNeedingNewerOllama } = setup({ scores: '', vramMib: 8192 })
  const needs = (version) => [...modelsNeedingNewerOllama(version)]
  assert.ok(needs('0.40.4').includes(SPARK) && needs('0.40.4').includes(BOLT))
  assert.ok(!needs('0.40.5').includes(SPARK) && needs('0.40.5').includes(BOLT))
  assert.ok(needs('0.40.9').includes(BOLT), '0.40.9 < 0.40.10 : la comparaison doit être numérique, pas alphabétique')
  // Étape 501 : LFM3 déclare « requires 0.40.13 » (registre d'Ollama) — le test de Léo s'arrêtait sur « code 1 ».
  // Étape 521 : Inkling 2 Mini (tag GGUF) déclare « requires 0.40.18 ».
  assert.deepEqual(needs('0.40.10'), ['lfm3:1.7b', INKLING])
  assert.ok(needs('0.40.12').includes('lfm3:1.7b'))
  assert.deepEqual(needs('0.40.13'), [INKLING])
  assert.deepEqual(needs('0.40.17'), [INKLING])
  assert.deepEqual(needs('0.40.18'), [])
  // Version inconnue : prudence, les deux restent de côté.
  assert.ok(needs(null).includes(SPARK) && needs(null).includes(BOLT))
})

test('Ollama 0.40.3 : aucun rôle ne tombe sur K2 Horizon, quelle que soit la carte', async () => {
  for (const vramMib of [4096, 6144, 8192, 12288, 24576]) {
    const { pickBestModelsFromBenchmark } = setup({ scores: REAL_SCORES, vramMib, ollamaVersion: '0.40.3' })
    const roles = picked(await pickBestModelsFromBenchmark())
    assert.deepEqual(roles.filter((m) => ALL_K2.includes(m)), [], `${vramMib} Mio : ${roles.join(', ')}`)
  }
})

test('dès Ollama 0.40.4, K2 Horizon redevient un candidat comme les autres', async () => {
  // Étape 533 : notes UGI fictives (UGI ne note pas K2 Horizon) — K2 Horizon 3.7B devant qwen2.5-coder:7b.
  const scores = ''
  const ugi = ugiTable({ [K2.small]: 30, 'qwen2.5-coder:7b': 14 })
  const tooOld = setup({ scores, ugi, vramMib: 8192, ollamaVersion: '0.40.3' })
  assert.equal((await tooOld.pickBestModelsFromBenchmark()).codeModel, 'qwen2.5-coder:7b')
  assert.equal(await tooOld.pickBestCodeModel(), 'qwen2.5-coder:7b')
  const recent = setup({ scores, ugi, vramMib: 8192, ollamaVersion: '0.40.4-rc1' })
  assert.equal((await recent.pickBestModelsFromBenchmark()).codeModel, K2.small)
  assert.equal(await recent.pickBestCodeModel(), K2.small)
  // Version inconnue : prudence, comme une version trop ancienne.
  const unknown = setup({ scores, ugi, vramMib: 8192, ollamaVersion: null })
  assert.equal(await unknown.pickBestCodeModel(), 'qwen2.5-coder:7b')
})

test('le bouton de test ne propose K2 Horizon qu’une fois Ollama capable de le charger', () => {
  // Étape 315 : les scores de la 7B et de la 32B ont été recopiés depuis ; ce test porte sur la version d'Ollama, il
  // repart donc de l'état de l'étape 312 (seule la 3.7B mesurée). Étape 322 : sans la section « À remesurer », qui
  // fait de nouveau proposer la 3.7B (mesurée sur le PC de Claude).
  const scores = REAL_SCORES.split(/\r?\n## À remesurer/)[0]
    .split('\n')
    .filter((line) => !/K2-Horizon-(0\.9B|7B|32B)/.test(line))
    .join('\n')
  assert.ok(REAL_SCORES.includes('## À remesurer') && !scores.includes('## À remesurer'))
  const tooOld = setup({ scores, vramMib: 8192, ollamaVersion: '0.40.3' })
  // Recopiés dans ce realm : vm.runInNewContext a ses propres prototypes (deepEqual échouerait sinon).
  assert.deepEqual([...tooOld.getUnscoredModels()].filter((m) => ALL_K2.includes(m)), [])
  const recent = setup({ scores, vramMib: 8192, ollamaVersion: '0.40.4' })
  const offered = [...recent.getUnscoredModels()]
  // 3.7B a déjà ses trois scores (mesurés à l'étape 312) ; les trois autres tailles restent à mesurer.
  assert.deepEqual(ALL_K2.filter((m) => offered.includes(m)).sort(), [K2.tiny, K2.mid, K2.large].sort())
})

// Étape 521 (Léo : « oui fais-le, et ajoute l'analyse pour que je la fasse ») : Inkling 2 Mini et Nanbeige4.3-33B sortent
// des futurs modèles. Proposés à l'analyse (Inkling seulement avec Ollama 0.40.18, sinon la vraie raison), jamais
// choisis tant qu'ils n'ont pas de score, même sur une carte où ils tiennent.
test('étape 521 : Inkling 2 Mini et Nanbeige4.3 proposés à l’analyse tant qu’un score manque ; Inkling exige Ollama 0.40.18', async () => {
  // Étape 528 : leur code est mesuré (27/11) — ce test porte sur la version d'Ollama : il repart de l'état d'avant
  // (sans leurs lignes de code), comme les tests de Bolt et de K2 Horizon.
  const withoutCode = REAL_SCORES.split(/\r?\n/)
    .filter((line) => !(/^\| (inkling-2-mini:26b-a5b-iq4_NL|hf\.co\/bartowski\/Nanbeige_Nanbeige4\.3-33B-GGUF:Q4_K_M) \| \d\/5 \|/.test(line)))
    .join('\n')
  assert.notEqual(withoutCode, REAL_SCORES.split(/\r?\n/).join('\n'), 'leurs lignes de code existent')
  const recent = setup({ scores: withoutCode, vramMib: 48 * 1024, ramGb: 64, ollamaVersion: '0.40.18' })
  const offered = [...recent.getUnscoredModels()]
  assert.ok(offered.includes(INKLING) && offered.includes(NANBEIGE), offered.join(' | '))
  for (const model of [INKLING, NANBEIGE]) {
    const needs = recent.describeModelsToTest().find((m) => m.model === model)?.needs.map((n) => n.test)
    assert.equal(JSON.stringify(needs), JSON.stringify(['code']), model)
  }
  const old = setup({ scores: withoutCode, vramMib: 48 * 1024, ramGb: 64, ollamaVersion: '0.40.17' })
  assert.ok(![...old.getUnscoredModels()].includes(INKLING), 'pas proposé : cet Ollama ne le charge pas')
  assert.ok([...old.getUnscoredModels()].includes(NANBEIGE), 'architecture llama : proposé')
  // Tous leurs scores mesurés : plus rien à leur faire passer.
  const done = setup({ scores: REAL_SCORES, vramMib: 48 * 1024, ramGb: 64, ollamaVersion: '0.40.18' })
  assert.ok(![...done.getUnscoredModels()].includes(INKLING) && ![...done.getUnscoredModels()].includes(NANBEIGE))
  const entry = (await recent.getModelOverview()).entries.find((e) => e.model === INKLING)
  assert.equal(JSON.stringify({ vramGb: entry.vramGb, quantization: entry.quantization }), JSON.stringify({ vramGb: 23.1, quantization: 'IQ4_NL' }), 'mémoire chargée mesurée avec Ollama 0.40.18')
})

// Étape 347 : avec un Ollama assez récent, le bouton propose les deux nouveaux modèles — et eux seuls — mais aucun rôle
// ne les choisit tant qu'ils n'ont pas de score (jamais un modèle non testé à la place d'un modèle mesuré).
test('Ollama 0.40.10 : Bolt E4B proposé au test (Spark-X2.6 tout noté), aucun des deux choisi', async () => {
  // Étape 445 : Bolt E4B a depuis tous ses scores (vision 20/34, code 5/5) ; ce test porte sur la version d'Ollama, il
  // repart donc de l'état d'avant (ni vision ni code pour Bolt), comme celui de K2 Horizon plus bas.
  // Étape 463 : le code est proposé à tous — ce test porte sur la version d'Ollama, chacun reçoit ici un score de code.
  const boltUnscored = withCodeForAll(REAL_SCORES, '5/5', [BOLT]).split(/\r?\n/)
    .filter((line) => !/^\| nemotron-3\.5-bolt:e4b \| \d+\/(34|5) \|/.test(line))
    .join('\n')
  assert.notEqual(boltUnscored, REAL_SCORES.split(/\r?\n/).join('\n'), 'les lignes vision et code de Bolt existent')
  const offered = [...setup({ scores: boltUnscored, vramMib: 8192, ollamaVersion: '0.40.10' }).getUnscoredModels()]
  // Étape 376 : avec eux, les modèles de vision et de code, jamais passés au test d'appel d'outils.
  // Étape 442 : Spark-X2.6 (code 3/5), qwen3-vl:4b et 8b, qwen2.5-coder:7b et gemma4:31b ont tous leurs scores.
  // Étape 445 : qwen3-vl:2b et qwen2.5-coder:14b aussi. Étape 448 : qwen2.5-coder:32b, north-mini-code-1.0 et
  // qwen3.6:35b-a3b aussi. Étape 449 : devstral-small-2:24b aussi. Étape 454 : qwen3-coder:30b aussi.
  // Étape 462 : GLM-4.6V-Flash retiré de Jaris.
  // Étape 497 : LFM3 1.7B est « À remesurer » — mais il exige Ollama 0.40.13 (étape 501) : pas proposé avec 0.40.10.
  // Étape 526 : Nanbeige4.3-33B a ses scores (sauf le code, donné à tous ici).
  const visionAndCode = []
  assert.deepEqual(offered.sort(), [BOLT, ...visionAndCode].sort())
  // Avec les vrais scores, Bolt n'a plus rien à passer : il n'est plus proposé.
  const now = [...setup({ scores: withCodeForAll(REAL_SCORES), vramMib: 8192, ollamaVersion: '0.40.10' }).getUnscoredModels()]
  assert.deepEqual(now.sort(), [...visionAndCode].sort())
  for (const vramMib of [0, 4096, 6144, 8192, 12288, 24576]) {
    const roles = picked(await setup({ scores: REAL_SCORES, vramMib, ollamaVersion: '0.40.10' }).pickBestModelsFromBenchmark())
    assert.ok(!roles.includes(SPARK) && !roles.includes(BOLT), `${vramMib} Mio : ${roles.join(', ')}`)
  }
})

// Étape 346 : la version d'Ollama compte dans le choix des modèles — elle est relue AVANT « Retester la configuration »,
// et connue dès qu'Ollama répond, sans attendre la comparaison avec GitHub.
test('la version d’Ollama est relue avant de choisir, sans attendre GitHub', async () => {
  const { readFileSync: read } = await import('node:fs')
  const main = read(new URL('../electron/main.ts', import.meta.url), 'utf8')
  assert.match(main, /setOllamaVersionSource\(\(\) => getLocalOllamaVersion\(\)\)/)
  const handler = main.slice(main.indexOf('IPC_CHANNELS.runQuickSetup, async'))
  assert.ok(handler.indexOf('await refreshLocalOllamaVersion()') < handler.indexOf('return runQuickSetup('))
  const deps = read(new URL('../electron/services/dependencyServices.ts', import.meta.url), 'utf8')
  const local = deps.slice(deps.indexOf('async function readLocalOllamaVersion'), deps.indexOf('export function getLocalOllamaVersion'))
  assert.match(local, /knownLocalVersion = version/, 'gardée dès la lecture locale, avant tout appel à GitHub')
})
