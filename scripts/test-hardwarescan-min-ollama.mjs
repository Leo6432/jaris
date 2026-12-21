import assert from 'node:assert/strict'
import { REAL_SCORES_MODULE, SCORES_WITHOUT_REMEASURE, scoresModule } from './verified-scores-for-tests.mjs'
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
// Étapes 501 et 521 : deux autres modèles exigent une version d'Ollama (déclarée dans leur configuration du registre).
// Étape 555 : Spark-X2.6 et Nemotron 3.5 Bolt E4B (0.40.5 et 0.40.10) sont retirés de Jaris (pas de note d'Artificial
// Analysis) ; LFM3 et Inkling 2 Mini portent désormais la même règle.
const LFM3 = 'lfm3:1.7b'
const INKLING = 'inkling-2-mini:26b-a5b-iq4_NL'
const LFM3_VL = 'lfm3-vl:2b'
const MOVA = 'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M'
const MINICPM5 = 'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M'
const QWEN4 = 'qwen4:35b-a3b'
const NANBEIGE3B = 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M'
const NANBEIGE = 'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M'
const onlyK2 = (models) => [...models].filter((m) => ALL_K2.includes(m)).sort()

// Étape 533 : nos scores (`scores`) ne servent plus qu'à la liste des modèles à tester. Étape 555 : le choix des modèles
// part des notes d'Artificial Analysis (`notes`, module shared/modelScores.ts) au lieu des notes UGI.
function setup({ scores, notes = REAL_SCORES_MODULE, vramMib, ramGb = 32, ollamaVersion }) {
  // Même marque que les autres tests de ce module : sans elle, promisify(exec) résout vers un tableau et la VRAM
  // simulée est ignorée en silence.
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, `Fake GPU, ${vramMib}\n`, '')
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('verified-tool-scores.md')) return scores
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    },
    '../../shared/modelScores': notes,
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

test('versions d’Ollama exigées : LFM3 et LFM3-VL 0.40.13, Inkling 2 Mini 0.40.18, K2 MoVA 0.40.19, MiniCPM5-15B et Qwen4 0.40.21', () => {
  const { modelsNeedingNewerOllama } = setup({ scores: '', vramMib: 8192 })
  // Étape 598 : Muse Glimmer 1.5 demande 0.40.25 (0.40.24 refuse son lecteur d'images) — vérifié à part, ci-dessous,
  // pour laisser lisibles les paliers des autres modèles.
  const MUSE_15 = 'muse-glimmer-1.5:30b-q4_K'
  const all = (version) => [...modelsNeedingNewerOllama(version)]
  // Étape 607 : Mistral 5 Nano déclare aussi « requires 0.40.25 » (registre d'Ollama).
  const NANO = 'mistral-5-nano:95b-a7b-q4_K_M'
  for (const model of [MUSE_15, NANO]) {
    assert.ok(all('0.40.21').includes(model) && all('0.40.24').includes(model) && all(null).includes(model), model)
    assert.equal(all('0.40.25').includes(model), false, model)
  }
  assert.deepEqual(all('0.40.25'), [], 'avec 0.40.25, plus aucun modèle n’attend un Ollama plus récent')
  const needs = (version) => all(version).filter((model) => model !== MUSE_15 && model !== NANO).sort()
  // Étape 572 : Nanbeige4.3-3B (architecture `nanbeige`) chargé par 0.40.19, plus ancien non vérifié.
  const recent = [MOVA, MINICPM5, QWEN4, NANBEIGE3B]
  // Étape 501 : LFM3 déclare « requires 0.40.13 » (registre d'Ollama) — le test de Léo s'arrêtait sur « code 1 ».
  // Étape 521 : Inkling 2 Mini (tag GGUF) déclare « requires 0.40.18 ». Étape 555 : LFM3-VL 2B « requires 0.40.13 » ;
  // qwen4 « requires 0.40.21 » ; MiniCPM5-15B planté par le llama.cpp de 0.40.19, chargé par 0.40.21 ; K2 MoVA chargé
  // par 0.40.19.
  assert.deepEqual(needs('0.40.4'), [LFM3, LFM3_VL, INKLING, ...recent].sort(), 'K2 Horizon chargé dès 0.40.4, pas les autres')
  assert.ok(needs('0.40.9').includes(LFM3), '0.40.9 < 0.40.13 : la comparaison doit être numérique, pas alphabétique')
  assert.deepEqual(needs('0.40.10'), [LFM3, LFM3_VL, INKLING, ...recent].sort())
  assert.ok(needs('0.40.12').includes(LFM3))
  assert.deepEqual(needs('0.40.13'), [INKLING, ...recent].sort())
  assert.deepEqual(needs('0.40.17'), [INKLING, ...recent].sort())
  assert.deepEqual(needs('0.40.18'), recent.sort())
  assert.deepEqual(needs('0.40.19'), [MINICPM5, QWEN4].sort())
  assert.deepEqual(needs('0.40.20'), [MINICPM5, QWEN4].sort())
  assert.deepEqual(needs('0.40.21'), [])
  // Version inconnue : la liste des modèles à TESTER reste prudente (le choix, lui, n'écarte plus rien, étape 555).
  assert.ok(needs(null).includes(LFM3) && needs(null).includes(INKLING) && needs(null).includes(QWEN4))
})

test('Ollama 0.40.3 : aucun rôle ne tombe sur K2 Horizon, quelle que soit la carte', async () => {
  for (const vramMib of [4096, 6144, 8192, 12288, 24576]) {
    const { pickBestModelsFromBenchmark } = setup({ scores: REAL_SCORES, vramMib, ollamaVersion: '0.40.3' })
    const roles = picked(await pickBestModelsFromBenchmark())
    assert.deepEqual(roles.filter((m) => ALL_K2.includes(m)), [], `${vramMib} Mio : ${roles.join(', ')}`)
  }
})

test('dès Ollama 0.40.4, K2 Horizon redevient un candidat comme les autres', async () => {
  // Étape 533 : notes fictives — K2 Horizon 3.7B devant un modèle sans version exigée. Étape 555 : au format des notes
  // d'Artificial Analysis ; gemma4:e4b à la place de qwen2.5-coder:7b (retiré, sans note).
  const scores = ''
  const other = 'gemma4:e4b'
  const notes = scoresModule({ [K2.small]: 30, [other]: 14 })
  const tooOld = setup({ scores, notes, vramMib: 8192, ollamaVersion: '0.40.3' })
  assert.equal((await tooOld.pickBestModelsFromBenchmark()).codeModel, other)
  assert.equal(await tooOld.pickBestCodeModel(), other)
  const recent = setup({ scores, notes, vramMib: 8192, ollamaVersion: '0.40.4-rc1' })
  assert.equal((await recent.pickBestModelsFromBenchmark()).codeModel, K2.small)
  assert.equal(await recent.pickBestCodeModel(), K2.small)
  // Étape 555 : version inconnue (Ollama pas encore interrogé, ou pas encore installé : Jaris installera la dernière) —
  // le CHOIX n'écarte rien (tous les petits modèles notés exigent une version) ; tout téléchargement relit la version
  // avant de choisir (runQuickSetup, étape 346), et une version connue trop ancienne écarte toujours (ci-dessus).
  const unknown = setup({ scores, notes, vramMib: 8192, ollamaVersion: null })
  assert.equal((await unknown.pickBestModelsFromBenchmark()).codeModel, K2.small)
  assert.equal(await unknown.pickBestCodeModel(), K2.small)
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
  assert.equal(JSON.stringify({ vramGb: entry.vramGb, quantization: entry.quantization }), JSON.stringify({ vramGb: 20.4, quantization: 'IQ4_NL' }), 'mémoire chargée mesurée par Léo (étape 602 ; 19,8 estimés avant)')
})

// Étape 347 (Spark-X2.6 et Bolt E4B, retirés à l'étape 555) : un modèle que l'Ollama installé ne sait pas charger n'est
// ni proposé au test, ni choisi ; dès la bonne version, il redevient un candidat comme les autres. Même règle, portée
// aujourd'hui par LFM3 (0.40.13), le plus petit modèle noté avec K2 Horizon 0.9B.
test('LFM3 : ni proposé au test ni choisi avec Ollama 0.40.12, candidat comme les autres dès 0.40.13', async () => {
  // Ce test porte sur la version d'Ollama : LFM3 repart sans ses scores d'appel d'outils (comme Bolt à l'étape 445).
  const lfm3Unscored = REAL_SCORES.split(/\r?\n/).filter((line) => !/^\| lfm3:1\.7b \|/.test(line)).join('\n')
  assert.notEqual(lfm3Unscored, REAL_SCORES.split(/\r?\n/).join('\n'), 'les lignes de LFM3 existent')
  const old = [...setup({ scores: lfm3Unscored, vramMib: 8192, ollamaVersion: '0.40.12' }).getUnscoredModels()]
  assert.ok(!old.includes(LFM3), `pas proposé : cet Ollama ne le charge pas (${old.join(' | ')})`)
  const recent = [...setup({ scores: lfm3Unscored, vramMib: 8192, ollamaVersion: '0.40.13' }).getUnscoredModels()]
  assert.ok(recent.includes(LFM3), `proposé dès 0.40.13 (${recent.join(' | ')})`)
  // Choix des modèles (vraie table d'Artificial Analysis) : jamais LFM3 avec 0.40.12, quelle que soit la carte.
  for (const vramMib of [0, 2048, 4096, 6144, 8192, 12288, 24576]) {
    const roles = picked(await setup({ scores: REAL_SCORES, vramMib, ramGb: 16, ollamaVersion: '0.40.12' }).pickBestModelsFromBenchmark())
    assert.ok(!roles.includes(LFM3), `${vramMib} Mio : ${roles.join(', ')}`)
  }
  // Dès 0.40.13, LFM3 (note 6) passe devant K2 Horizon 0.9B (note 3) quand rien de plus gros ne tient sur la carte.
  const fresh = picked(await setup({ scores: REAL_SCORES, vramMib: 2048, ramGb: 16, ollamaVersion: '0.40.13' }).pickBestModelsFromBenchmark())
  assert.ok(fresh.includes(LFM3), `2 Go de VRAM, Ollama 0.40.13 : ${fresh.join(', ')}`)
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
