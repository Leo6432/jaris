import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'
import { REAL_SCORES_MODULE, scoresModule } from './verified-scores-for-tests.mjs'

/**
 * Reproduit la question de Léo ("pourquoi on regarde pas les vrais benchmarks pour départager les 6/6 ?") :
 * quand deux candidats du palier Puissant sont tous les deux à "6/6" (verified-tool-scores.md), l'ancien
 * comportement départageait par MMLU-Pro puis par VRAM. L'Intelligence Index d'Artificial Analysis est passé devant un
 * temps, puis a été retiré (étape 498), MMLU-Pro aussi (étape 499, Léo : « il faut qu'on garde seulement les éléments
 * visibles dans le tableau ») : seule la VRAM départage. Mêmes mocks no-op qu'ailleurs pour fs/child_process/systemResources.
 * Étape 533 : l'égalité porte maintenant sur la note UGI (scripts/ugi-scores.md), toujours départagée par la VRAM.
 * Étape 555 : sur la note d'Artificial Analysis (shared/modelScores.ts), toujours départagée par la VRAM.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function setup({ notes = scoresModule({}), vramMib = 30 * 1024, ramGb = 32 } = {}) {
  // hardwareScan.ts appelle exec() via util.promisify (execAsync = promisify(exec)), qui résout normalement
  // vers {stdout, stderr} grâce à la marque [util.promisify.custom] posée par le VRAI child_process.exec de
  // Node — un mock sans cette marque fait résoudre promisify vers un tableau [stdout, stderr] à la place,
  // donc `const { stdout } = await execAsync(...)` recevrait `undefined` et detectGpu() retomberait
  // silencieusement sur {name: null, vramGb: null} (rattrapé par son propre try/catch) sans jamais lire la
  // VRAM simulée ci-dessous. Reposer la même marque ici reproduit fidèlement ce que Node fait pour de vrai.
  const exec = (_cmd, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb
    callback(null, `Fake GPU, ${vramMib}\n`, '')
  }
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })

  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: () => {
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      }
    },
    '../../shared/modelScores': notes,
    '../paths': { resourcesRoot: () => '/fake/resources' },
    './dataLocation': { getDataRoot: () => '/fake/data' },
    './systemResources': { RESOURCE_SAFETY_MARGIN_GB: 4, detectRamGb: () => ramGb },
    // Curseur de longueur de contexte : hardwareScan.ts importe désormais ces deux fonctions d'ollama.ts,
    // jamais appelées par les tests de ce fichier (aucune assertion ici ne porte dessus) — sans ce stub,
    // le require shim ne trouve pas './ollama' et fait échouer tout le module à charger.
    './ollama': { getModelInfo: async () => null, getInstalledModelSizeBytes: async () => null }
  }
  const exports = {}
  vm.runInNewContext(source, {
    exports,
    module: { exports },
    require: withI18n((name) => modules[name] ?? nodeRequire(name))
  })
  return exports
}

test('à note égale : le plus gros', async () => {
  const { pickBestModelsFromBenchmark } = setup({ notes: scoresModule({ 'muse-glimmer:30b': 30, 'qwen3.8:27b': 30 }) })
  const result = await pickBestModelsFromBenchmark()
  // Étapes 498-499 : plus d'autre table pour départager. Le plus gros chargé l'emporte : qwen3.8:27b (19,6 Go contre
  // 19,2 pour muse-glimmer:30b). Étape 555 : qwen3.5:27b, l'ancien adversaire, est retiré (pas de note).
  assert.equal(result.models.large, 'qwen3.8:27b')
  assert.doesNotMatch(source, /MMLU_PRO/, 'plus de table MMLU-Pro')
})

test('à note EXACTEMENT égale, en Code aussi : le plus gros', async () => {
  // gemma4:e4b et north-mini-code-1.0, même note (étape 555 : plus de duels) : seule la taille départage (étape 125).
  // Deux modèles sans version d'Ollama exigée : la version n'est pas connue dans ce test.
  const { pickBestModelsFromBenchmark } = setup({ notes: scoresModule({ 'gemma4:e4b': 20, 'north-mini-code-1.0': 20 }) })
  const result = await pickBestModelsFromBenchmark()
  assert.equal(result.codeModel, 'north-mini-code-1.0')
})

// Étape 498 (Léo : « supprime toutes les vitesses, tous les trucs d'Artificial Analysis, ça sert à rien ») : plus aucune
// note publiée par Artificial Analysis n'est gardée ni montrée — ni Intelligence Index, ni vitesse, ni Omniscience, ni
// Terminal-Bench. La vitesse affichée est celle mesurée sur le PC (aucune ici : `null`).
// Étape 555 (Léo : « on utilise Artificial Analysis ») : l'Intelligence Index v5.0.2 revient, et lui seul — lu dans
// shared/modelScores.ts, la même note pour tous les rôles (plus de note de code à part). Toujours ni vitesse, ni
// Omniscience, ni Terminal-Bench. Le catalogue ne garde que des modèles notés : aucune ligne sans note.
test('seule la note d’Artificial Analysis de shared/modelScores.ts (Intelligence Index) arrive à l’écran', async () => {
  const { getModelOverview } = setup({ notes: REAL_SCORES_MODULE })
  const overview = await getModelOverview()
  assert.ok(overview.entries.length >= 10)
  const real = REAL_SCORES_MODULE.MODEL_SCORES
  for (const entry of overview.entries) {
    for (const key of ['artificialAnalysisIndex', 'artificialAnalysisSpeed', 'omniscience', 'terminalBench', 'coding']) {
      assert.equal(key in entry, false, `${entry.model} : ${key}`)
    }
    assert.equal(entry.intelligence, real[entry.model]?.intelligence ?? null, `${entry.model} : Intelligence`)
    assert.notEqual(entry.intelligence, null, `${entry.model} : au catalogue sans note`)
    assert.equal(entry.localSpeed, null, `${entry.model} : aucune vitesse sans mesure sur ce PC`)
  }
  assert.doesNotMatch(source, /ARTIFICIAL_ANALYSIS_/, 'anciennes tables d’Artificial Analysis retirées')
})

// Étape 572 (Léo : « ajoute Nanbeige4.3-3B comme modèle à tester en vitesse ») : proposé au test de vitesse, mais sans
// note d'Artificial Analysis il n'entre ni au catalogue, ni au Classement, ni dans les choix de modèles.
test('Nanbeige4.3-3B : au test de vitesse seulement, jamais choisi ni au Classement', async () => {
  const NB3B = 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M'
  for (const vramMib of [4096, 8192, 24576]) {
    const scan = setup({ notes: REAL_SCORES_MODULE, vramMib })
    const speed = scan.getSpeedTestCandidateSizes()
    assert.equal(speed.filter((c) => c.model === NB3B).map((c) => `${c.model} ${c.sizeGb}`).join(), `${NB3B} 2.8`)
    assert.equal(new Set(speed.map((c) => c.model)).size, speed.length, 'aucun modèle en double')
    for (const id of scan.getAllCandidateModelIds()) assert.ok(speed.some((c) => c.model === id), `${id} absent du test de vitesse`)
    assert.ok(!scan.getAllCandidateModelIds().includes(NB3B), 'pas au catalogue sans note')
    const overview = await scan.getModelOverview()
    assert.ok(!overview.entries.some((e) => e.model === NB3B), 'pas au Classement')
    const picks = await scan.pickBestModelsFromBenchmark()
    assert.ok(!JSON.stringify(picks).includes(NB3B), `${vramMib} Mio : jamais choisi`)
  }
})

// Étape 136, Léo : "Rajoute les 2 model". Une autre IA avait retiré G9v3-3B et GLM-4.6V-Flash (et
// interdit tout import hf.co/ par un test) à cause d'un bug d'Ollama 0.34.2 sur les redirections Hugging Face.
// Le risque est désormais traité là où il se produit — runQuickSetup retombe sur le modèle suivant si le
// téléchargement échoue (test-benchmark-runner-cleanup.mjs) — donc les deux modèles restent candidats.
// Étape 462 (Léo : « retire-le ») : GLM-4.6V-Flash retiré pour une autre raison — il répète ses actions sans fin sous
// Ollama. Étape 555 : G9v3-3B retiré à son tour (aucune note d'Artificial Analysis) ; les imports Hugging Face notés
// (K2 Horizon, Nanbeige4.3) restent candidats.
test('les imports Hugging Face notés restent candidats malgré le bug Ollama 0.34.2 ; GLM-4.6V-Flash et G9v3-3B retirés', async () => {
  const { getModelOverview } = setup()
  const overview = await getModelOverview()
  const entry = (model) => overview.entries.find((e) => e.model === model)
  assert.ok(entry('hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'), 'K2 Horizon 3.7B (hf.co/) doit rester candidat')
  assert.ok(entry('hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M'), 'Nanbeige4.3-33B (hf.co/) doit rester candidat')
  assert.equal(entry('hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M'), undefined, 'GLM-4.6V-Flash retiré')
  assert.equal(entry('hf.co/bartowski/ai9stars_G9v3-3B-GGUF'), undefined, 'G9v3-3B retiré (étape 555)')
})

test('indique tous les paliers qui utilisent réellement chaque modèle du profil actif', async () => {
  const { getModelOverview } = setup()
  const overview = await getModelOverview({
    name: 'Léo',
    models: { flash: 'lfm3:1.7b', medium: 'gemma4:e4b', large: 'qwen3.8:27b' },
    visionModel: 'gemma4:e4b',
    codeModel: 'north-mini-code-1.0'
  })
  // Étape 160 : une seule liste, donc une seule ligne par modèle, qui porte tous ses rôles à la fois.
  const e4bEntries = overview.entries.filter((entry) => entry.model === 'gemma4:e4b')
  assert.equal(e4bEntries.length, 1, 'chaque modèle apparaît une seule fois dans la liste unique')
  assert.deepEqual(Array.from(e4bEntries[0].usedIn), ['Moyen', 'Vision'])
  assert.deepEqual(Array.from(overview.entries.find((entry) => entry.model === 'north-mini-code-1.0').usedIn), ['Code'])

  const unused = overview.entries.find((entry) => entry.model === 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M')
  assert.deepEqual(Array.from(unused.usedIn), [])
})

/**
 * Étape 127 : qwen3.8:27b, proposé par ChatGPT puis vérifié, reste au catalogue — et il est bien reconnu comme lisant
 * les images (support vérifié sur sa fiche Ollama). Étape 555 : granite4.2:3b, proposé en même temps, est retiré
 * (aucune note d'Artificial Analysis).
 */
test('qwen3.8:27b reste au catalogue et lit les images ; granite4.2:3b retiré (étape 555)', async () => {
  const { getModelOverview } = setup()
  const overview = await getModelOverview()
  assert.ok(!overview.entries.some((e) => e.model === 'granite4.2:3b'))
  assert.equal(overview.entries.find((e) => e.model === 'qwen3.8:27b')?.readsImages, true)
  assert.equal(overview.entries.find((e) => e.model === 'north-mini-code-1.0')?.readsImages, false, 'texte seul')
})
