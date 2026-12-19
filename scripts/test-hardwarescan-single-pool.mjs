import assert from 'node:assert/strict'
import { REAL_SCORES_MODULE, SCORES_WITHOUT_REMEASURE, scoresModule } from './verified-scores-for-tests.mjs'
import { ALL_CANDIDATE_MODELS, withCodeForAll } from './scores-with-code.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Étape 160, Léo : « que tous les modèles soient au même endroit, pas des modèles code, pas des modèles
 * rapide : Jaris choisit le plus rapide dans tous les modèles, le meilleur pour le code — ça peut être des
 * modèles puissants ». Déclencheur : le modèle Code (qwen3.6:35b-a3b, Intelligence 18) était moins fort que le
 * Puissant (qwen3.8:27b, 34), parce que chaque rôle ne cherchait que dans sa propre liste.
 *
 * Tests sur les VRAIS scores du dépôt (scripts/verified-tool-scores.md), pas sur des scores inventés : ce qui
 * est vérifié ici, c'est ce que Jaris choisira réellement pour une machine donnée.
 * Étape 555 : les choix partent des vraies notes d'Artificial Analysis (shared/modelScores.ts) — plus d'UGI ni de duels.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
// Étape 531 : sans les 54 modèles « à remesurer » (voir verified-scores-for-tests.mjs).
const REAL_SCORES = SCORES_WITHOUT_REMEASURE
/** Étape 463 : les vrais scores, avec un score de code pour chaque modèle (le test de code est proposé à tous). */
const SCORES_CODE_FOR_ALL = withCodeForAll(REAL_SCORES)

/**
 * Vitesses d'exemple (tokens/s), comme si chaque modèle avait déjà été mesuré sur le PC : les tests du plancher de
 * vitesse de Faible et Moyen en ont besoin. Figées (étape 498 : plus aucune vitesse publiée dans Jaris). Étape 555 :
 * reprises telles quelles de l'ancien example-duels.mjs, supprimé avec les duels.
 */
const EXAMPLE_SPEEDS = new Map([
  // Étape 555 : seulement les modèles encore au catalogue (les autres, retirés, ne sont plus jamais lus).
  ['qwen3.8:27b', 45.2],
  ['muse-glimmer:30b', 124.1],
  ['gemma4:26b', 79],
  ['gemma4:31b', 35.9],
  ['gemma4:e4b', 38.5],
  ['nemotron-3.5-lightning:30b', 287.3],
  ['north-mini-code-1.0', 59],
  ['lfm3:1.7b', 148]
])

/** Étape 555 : des vitesses d'exemple propres à un test (remplacent EXAMPLE_SPEEDS pour ce scan). */
function withSpeeds(scan, speeds) {
  scan.setLocalSpeedResolver((model) => (speeds.has(model) ? { speed: speeds.get(model), kind: 'measured' } : { speed: null, kind: null }))
  return scan
}
const K2_TINY = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
const K2_SMALL = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
const K2_MID = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
const K2_LARGE = 'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M'
const MUSE_15 = 'hf.co/meta-models/Muse-Glimmer-1.5-30B-GGUF:latest'
const NANBEIGE = 'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M'

// Étape 533 : `scores` (nos tests) ne servent plus qu'aux listes de modèles à tester. Étape 555 : `notes` = les notes
// d'Artificial Analysis qui choisissent les modèles (module shared/modelScores.ts), au lieu des notes UGI.
function setup({ vramMib, ramGb = 32, scores = REAL_SCORES, notes = REAL_SCORES_MODULE } = {}) {
  // Marque [util.promisify.custom] indispensable (voir test-hardwarescan-tiebreak.mjs) : sans elle, detectGpu()
  // ignorerait silencieusement la VRAM simulée.
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, `Fake GPU, ${vramMib}\n`, '')
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('verified-tool-scores.md')) return scores
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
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
  // Étape 358 : les exemples réels de ce fichier testent la mécanique du choix avec des vitesses d'exemple (étape 555 :
  // plus de duels d'exemple).
  exports.setLocalSpeedResolver((model) => (EXAMPLE_SPEEDS.has(model) ? { speed: EXAMPLE_SPEEDS.get(model), kind: 'measured' } : { speed: null, kind: null }))
  return exports
}

/**
 * Étape 533 : une table « | modèle | 6/6 | » de ce fichier devient une table de notes proportionnelles (6/6 → 20) : deux
 * modèles à égalité le restent. Étape 555 : au format de shared/modelScores.ts (une seule note pour tous les rôles) ;
 * plus de duels d'exemple pour départager deux modèles à égalité.
 */
function asScores(md) {
  const scores = {}
  for (const [, model, ok, total] of md.matchAll(/^\| ([^|]+?) \| (\d+)\/(\d+) \|$/gm)) scores[model] = Math.round((2000 * Number(ok)) / Number(total)) / 100
  return scoresModule(scores)
}

async function picksFor(vramGb, ramGb, options = {}) {
  const scan = setup({ vramMib: vramGb * 1024, ramGb, ...options })
  if (options.ollamaVersion) scan.setOllamaVersionSource(() => options.ollamaVersion)
  const r = await scan.pickBestModelsFromBenchmark()
  return { ...r.models, vision: r.visionModel, code: r.codeModel }
}

test('machine de Léo (8 Go de VRAM) : Code prend le plus intelligent de TOUS les modèles, comme Puissant', async () => {
  const picks = await picksFor(8, 32)
  // Test version 6 (03/10/2026) : qwen3.8:27b (77/78, Intelligence 33,7) bat qwen3.5:27b (78/78) — une réponse
  // d'écart sur 78 est une égalité (TOOL_SCORE_TOLERANCE), l'intelligence départage.
  // Étape 555 : le mieux noté qui tient dans carte + RAM (7 + 32 − 16 = 23 Go). Étape 556 : remesuré avec Ollama 0.40.21,
  // Inkling 2 Mini (20) ne prend plus que 19,8 Go (23,1 mesurés en 0.40.18) — il tient, et passe devant qwen3.8:27b (18) ;
  // Nanbeige4.3-33B (20 aussi) prend 25,3 Go. (Sans vitesse publiée branchée dans ce test.)
  // Étape 590 : Muse Glimmer 1.5 (31, 16,9 Go mesurés) tient aussi et passe devant Inkling 2 Mini (20).
  assert.equal(picks.large, MUSE_15)
  // Avant l'étape 160 : qwen3.6:35b-a3b (Intelligence 18), le seul choix possible dans la liste « code ». Étape 555 : une
  // seule note pour tous les rôles — Code = Puissant, hors de la liste « code » (Inkling 2 Mini n'y est pas).
  assert.equal(picks.code, MUSE_15, `Code attendu : le même que Puissant, obtenu ${picks.code}`)
  assert.doesNotMatch(source.match(/const CODE_CANDIDATES[\s\S]*?\n\]/)[0], /Muse-Glimmer-1\.5/, 'pris hors de la liste « code »')
})

test('Rapide sur 8 Go, seuil de 50 % (Léo, 04/10/2026) : le plus intelligent parmi ceux qui restent assez rapides', async () => {
  const picks = await picksFor(8, 32)
  // Étape 348 : vitesses relues le 23/10/2026. Référence : ministral-3:8b (113,8), le plus rapide des 78/78 ;
  // plancher 56,9. granite4.2:8b (97,3, il était à 47,1) repasse au-dessus et a la meilleure note de ceux qui restent
  // (qwen3.5:9b, 58,8, passe aussi mais il est moins fiable : 74/78).
  // Étape 471 : avec la mémoire réelle à 16 384, granite4.2:8b (8,3 Go) et qwen3.5:9b (7,7 Go) ne tiennent plus sur les
  // 7 Go utiles : granite4.2:3b (3,8 Go). Sans version d'Ollama connue, K2 Horizon est écarté (étape 312).
  // Étape 533 : granite4.2:3b n'a pas de note UGI ; qwen3.5:4b, noté, assez rapide et le mieux noté de ceux qui tiennent.
  // Étape 555 : qwen3.5:4b n'a pas de note d'Artificial Analysis (retiré). Une version d'Ollama encore inconnue n'écarte
  // plus rien du choix (modelsTooNewForChoice) : même choix qu'avec Ollama 0.40.18 — le seuil décide. Référence : LFM3 1.7B (148 tokens/s), seul mesuré parmi ceux qui ont
  // au moins la moitié de la meilleure note ; K2 Horizon 3.7B (8), mieux noté, n'a pas de vitesse mesurée : il ne peut pas
  // prouver qu'il est rapide. LFM3 1.7B (6) passe devant K2 Horizon 0.9B (3).
  // Étape 573 : avec Ollama 0.40.18, Nanbeige4.3-3B (15, exige 0.40.19) est écarté : rien ne change, LFM3 1.7B.
  assert.equal((await picksFor(8, 32, { ollamaVersion: '0.40.18' })).flash, 'lfm3:1.7b')
  // Avec lui (version inconnue), la meilleure note passe à 15 : le seuil de la moitié (7,5) écarte LFM3 (6). Ici aucun
  // modèle restant n'a de vitesse (K2 Horizon 3.7B n'en a pas dans ce test) : la règle retombe sur la meilleure note.
  // Avec les vitesses publiées, c'est K2 Horizon 3.7B (8, 69,4 tokens/s) — grille de l'étape 573.
  assert.equal(picks.flash, 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', 'version inconnue : Nanbeige4.3-3B compte dans le seuil')
})

// Étape 555 : le test « note UGI et duels en balance » est retiré avec UGI et les duels.

// Étape 533 : nos scores (verified-tool-scores.md) ne choisissent plus rien : avec, sans, ou inversés, mêmes modèles.
test('étape 533 : nos scores ne changent plus aucun choix', async () => {
  const picks = async (scores) => {
    const r = await setup({ vramMib: 12 * 1024, ramGb: 32, scores }).pickBestModelsFromBenchmark()
    return JSON.stringify([r.models, r.visionModel, r.codeModel])
  }
  const reversed = REAL_SCORES.replace(/\| (\d+)\/(\d+) \|/g, (_all, ok, total) => `| ${Number(total) - Number(ok)}/${total} |`)
  assert.notEqual(reversed, REAL_SCORES)
  const real = await picks(REAL_SCORES)
  assert.equal(await picks(''), real)
  assert.equal(await picks(reversed), real)
})

/**
 * Étape 161, Léo : « il ne faut pas le plus rapide sans regarder l'intelligence, par exemple un modèle qui a
 * 5 points d'intelligence en plus mais ne perd que 3 points de vitesse ». À l'époque, granite4.2:3b face à ministral-3:3b
 * (9 contre 5 d'intelligence, 218 contre 221 de vitesse) ; les deux sont retirés depuis l'étape 555.
 */
test('Rapide : un modèle nettement plus intelligent et un peu plus lent l’emporte sur le plus rapide', async () => {
  // Étape 340 : l'exemple de Léo (granite4.2:3b, 218 contre 221) ne tient plus — sa vitesse publiée est tombée à
  // 51,7. Même règle avec les vitesses du 21/10/2026 : gemma4:12b (114,9, 58 % de ministral-3:3b à 197,9) est bien
  // plus fort (14,2 contre 4,8) ; qwen3.5:9b (64,4, 33 %) reste trop lent pour compter comme « rapide ».
  // Étape 555 : les trois étaient à égalité (6/6) et les duels d'exemple faisaient la différence ; plus de duels, donc des
  // notes différentes. Mêmes rôles sur des modèles encore au catalogue (Ollama 0.40.18) : LFM3 (le plus rapide, 206,8),
  // K2 Horizon 3.7B (119,8 : au-dessus du plancher de 103,4, et bien plus fort) et gemma4:e4b (58,8 : trop lent).
  const notes = scoresModule({ 'lfm3:1.7b': 9, [K2_SMALL]: 14, 'gemma4:e4b': 13 })
  const scan = withSpeeds(setup({ vramMib: 12 * 1024, notes }), new Map([['lfm3:1.7b', 206.8], [K2_SMALL, 119.8], ['gemma4:e4b', 58.8]]))
  scan.setOllamaVersionSource(() => '0.40.18')
  const r = await scan.pickBestModelsFromBenchmark()
  assert.equal(r.models.flash, K2_SMALL, 'un peu plus lent mais bien plus intelligent : il doit gagner')
  assert.notEqual(r.models.flash, 'gemma4:e4b')
})

test('Rapide : un modèle plus intelligent mais bien plus lent ne passe JAMAIS devant', async () => {
  // Étape 555 : ministral-3:3b, qwen3.5:9b et granite4.2:8b (retirés) deviennent LFM3, gemma4:e4b et K2 Horizon 7B — les
  // deux derniers mieux notés, mais sous la moitié de la vitesse de LFM3. 10 Go : les trois tiennent sur la carte (7,4 et
  // 8,3 Go chargés).
  const notes = scoresModule({ 'lfm3:1.7b': 20, 'gemma4:e4b': 25, [K2_MID]: 22 })
  const scan = withSpeeds(setup({ vramMib: 10 * 1024, notes }), new Map([['lfm3:1.7b', 148], ['gemma4:e4b', 38.5], [K2_MID, 60]]))
  scan.setOllamaVersionSource(() => '0.40.18')
  const r = await scan.pickBestModelsFromBenchmark()
  assert.equal(r.models.flash, 'lfm3:1.7b')
})

test('Rapide et Médium ne débordent JAMAIS sur la RAM, même avec beaucoup de RAM', async () => {
  const scan = setup({ vramMib: 8 * 1024, ramGb: 128 })
  // Étape 555 : Ollama 0.40.18 — sans version connue, aucun modèle noté par Artificial Analysis ne tient dans les 7 Go
  // utiles et c'est le repli des petites cartes qui décide (voir « Rapide sur 8 Go » plus haut), pas la règle testée ici.
  scan.setOllamaVersionSource(() => '0.40.18')
  const r = await scan.pickBestModelsFromBenchmark()
  const overview = await scan.getModelOverview()
  const vramOf = (m) => overview.entries.find((e) => e.model === m).vramGb
  assert.ok(vramOf(r.models.flash) <= 7, `Rapide ${r.models.flash} ne tient pas sur la carte`)
  assert.ok(vramOf(r.models.medium) <= 7, `Médium ${r.models.medium} ne tient pas sur la carte`)
  // Étape 166 : granite4.2:8b (17/17) passe devant qwen3.5:9b (16/17) — la fiabilité départage d'abord.
  // Étape 471 : avec la mémoire réelle à 16 384, ni l'un ni l'autre ne tient sur 8 Go (8,3 et 7,7 Go chargés).
  // Étape 533 : granite4.2:3b n'a pas de note UGI — qwen3.5:4b, le mieux noté qui tient entièrement sur la carte.
  // Étape 555 (qwen3.5:4b → K2 Horizon 3.7B) : qwen3.5:4b n'a pas de note d'Artificial Analysis ; K2 Horizon 3.7B (8, 5,8 Go
  // chargé) est le mieux noté qui tient ; K2 Horizon 7B (11) prend 8,3 Go, Nanbeige4.3-33B (20) déborderait sur la RAM.
  assert.equal(r.models.medium, 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', 'Médium = la meilleure note qui tient ENTIÈREMENT sur la carte')
})

test('Médium peut être un « gros » modèle quand la carte le permet (plus de liste réservée)', async () => {
  const picks = await picksFor(24, 64)
  // Étape 348 : un « gros » modèle redevient le choix de Médium quand il tient sur la carte. Étape 556 : Inkling 2 Mini
  // (20, 19,8 Go remesurés) tient sur les 23 Go utiles et passe devant qwen3.8:27b (18).
  // Étape 590 : Muse Glimmer 1.5 (31, 16,9 Go) tient lui aussi sur la carte et passe devant.
  assert.equal(picks.medium, MUSE_15, `24 Go : le plus intelligent qui tient sur la carte, obtenu ${picks.medium}`)
})

test('Vision ne choisit QUE parmi les modèles qui lisent une image', async () => {
  const scan = setup({ vramMib: 24 * 1024, ramGb: 64 })
  const r = await scan.pickBestModelsFromBenchmark()
  const overview = await scan.getModelOverview()
  assert.equal(overview.entries.find((e) => e.model === r.visionModel)?.readsImages, true, `${r.visionModel} ne lit pas les images`)
})

test('repli en direct : le modèle choisi est gardé tant qu\'il tient dans la VRAM libre', () => {
  const { pickSafeModel } = setup({ vramMib: 8 * 1024 })
  // Étape 555 : ministral-3:3b, qwen3.5:9b et qwen3.5:4b (retirés) deviennent LFM3, gemma4:e4b et K2 Horizon 3.7B.
  const installed = ['lfm3:1.7b', 'gemma4:e4b', K2_SMALL]
  // Rapide (1,7 Go chargé) tient dans 7 Go libres : jamais remplacé par un plus gros modèle installé (plus lent).
  assert.equal(pickSafeModel(7, installed, 'lfm3:1.7b'), 'lfm3:1.7b')
  // Médium (gemma4:e4b, 7,4 Go chargé) ne tient plus dans 6,5 Go libres (0,5 Go de marge) : le plus gros modèle de
  // conversation installé qui tient (K2 Horizon 3.7B, 5,8 Go chargé).
  assert.equal(pickSafeModel(6.5, installed, 'gemma4:e4b'), K2_SMALL)
})

test('« Tous les modèles » : chaque modèle une seule fois, avec son étiquette affichée', async () => {
  const overview = await setup({ vramMib: 8 * 1024 }).getModelOverview()
  const models = overview.entries.map((e) => e.model)
  assert.equal(new Set(models).size, models.length)
  assert.ok(overview.entries.every((e) => ['Rapide', 'Moyen', 'Puissant'].includes(e.category)))
  assert.equal(overview.groups, undefined, 'plus de groupes par palier')
  // Étape 533 : plus aucun de nos scores affiché. Étape 555 : la note d'Artificial Analysis de chaque modèle (Intelligence
  // Index), lue dans le vrai module shared/modelScores.ts ; un modèle sans note n'est plus au catalogue (granite4.2:8b).
  const byModel = new Map(overview.entries.map((e) => [e.model, e]))
  const real = REAL_SCORES_MODULE.MODEL_SCORES
  assert.equal(byModel.get('qwen3.8:27b').intelligence, real['qwen3.8:27b'].intelligence)
  assert.ok(real['qwen3.8:27b'].intelligence > 10)
  assert.equal(real['granite4.2:8b'], undefined, 'granite4.2:8b n’a pas de note')
  assert.equal(byModel.get('granite4.2:8b'), undefined, 'retiré du catalogue (étape 555)')
  for (const entry of overview.entries) {
    assert.equal(entry.intelligence, real[entry.model].intelligence, `${entry.model} : sa note`)
    for (const key of ['toolCalling', 'toolScores', 'demands', 'ugi', 'note', 'coding']) assert.equal(key in entry, false, `${entry.model} : ${key}`)
  }
  // La carte « Modèles utilisés sur ta machine » aussi, que le modèle soit le choix idéal ou celui du profil.
  const scan = setup({ vramMib: 8 * 1024 })
  const ideal = await scan.getMyModelPicks()
  assert.equal(ideal.large.intelligence, real[ideal.large.model].intelligence)
  assert.equal((await scan.getMyModelPicks({ models: { large: 'gemma4:31b' } })).large.intelligence, real['gemma4:31b'].intelligence)
  // Un modèle retiré du catalogue (étape 555) mais encore dans le profil : affiché, sans note.
  assert.equal((await scan.getMyModelPicks({ models: { large: 'granite4.2:30b' } })).large.intelligence, null)
})

// Étape 168 : la liste que teste le bouton « Tester les modèles ». Étape 230 : rôle par rôle, et un score de
// conversation de l'ANCIEN test (sur 17) compte comme à refaire.
// Étape 333 : modèles ajoutés sans score, en attente du test de Léo. Retirer un modèle de cette liste quand ses
// scores sont recopiés dans verified-tool-scores.md (Muse Glimmer et Ornith 1.5 : tous notés à l'étape 335).
// Étape 376 : tous les modèles passent le test d'appel d'outils — les modèles de vision et de code, jamais testés en
// conversation, attendent le test de Léo (du plus léger au plus lourd).
// Étape 442 : qwen3-vl:4b et 8b, qwen2.5-coder:7b et gemma4:31b ont désormais tous leurs scores.
// Étape 445 : qwen3-vl:2b et qwen2.5-coder:14b aussi.
// Étape 448 : north-mini-code-1.0, qwen2.5-coder:32b et qwen3.6:35b-a3b ont désormais tous leurs scores.
// Étape 449 : devstral-small-2:24b aussi. Étape 454 : qwen3-coder:30b aussi.
// Étape 462 : GLM-4.6V-Flash retiré de Jaris — plus aucun modèle n'attend le test de Léo.
// Étape 473 : Qwen3.5-0.8B corrigé, ajouté (469), noté (472) puis retiré — plus aucun modèle n'attend le test de Léo.
// Étape 497 : LFM3 1.7B, mesuré dans le conteneur de Claude, attend d'être remesuré sur le PC de Léo — mais il exige
// Ollama 0.40.13 (étape 501) : avec une version inconnue (ces tests), il n'est jamais proposé.
// Étape 555 : les modèles ajoutés (« tous les modèles de l'image à moins de 40B ») n'ont encore passé aucune épreuve de
// Jaris. Avec une version d'Ollama inconnue, seul nemotron-3-nano:4b (aucune version exigée) est proposé ; les autres
// exigent 0.40.13 à 0.40.21 (la liste des modèles à TESTER reste prudente).
const AWAITING = ['nemotron-3-nano:4b']
// Étape 526 : Nanbeige4.3-33B avait ses scores sauf le code (Edge de la version Store). Étape 528 : code mesuré le 27/11 —
// plus aucun modèle n'attend le test de code.
const CODE_AWAITING = ['nemotron-3-nano:4b']
const notAwaiting = (models) => [...models].filter((m) => !AWAITING.includes(m))

test('modèles à tester : tous les modèles de conversation notés à l’ancien test, du plus léger au plus lourd', () => {
  const conversationModels = new Set(
    [...source.matchAll(/const (?:FLASH|MEDIUM|LARGE)_CANDIDATES[\s\S]*?\n\]/g)].flatMap((m) => [...m[0].matchAll(/model: '([^']+)'/g)].map((x) => x[1]))
  )
  const visionOnly = new Set([...source.match(/const VISION_CANDIDATES[\s\S]*?\n\]/)[0].matchAll(/model: '([^']+)'/g)].map((x) => x[1]))
  const codeOnly = new Set([...source.match(/const CODE_CANDIDATES[\s\S]*?\n\]/)[0].matchAll(/model: '([^']+)'/g)].map((x) => x[1]))
  // Étape 312 : K2 Horizon n'est proposé au test qu'une fois Ollama 0.40.4 installé — version inconnue ici, donc
  // jamais (test-hardwarescan-min-ollama.mjs vérifie le cas où la version suffit).
  for (const model of setup({ vramMib: 8 * 1024 }).modelsNeedingNewerOllama(null)) {
    conversationModels.delete(model)
    visionOnly.delete(model)
    codeOnly.delete(model)
  }
  // Scores du dépôt après la campagne de Léo (05/10/2026) puis le test de vision version 4 : tout est noté (phi4-mini,
  // redevenu candidat à l'étape 316, mesuré à l'étape 317 ; Muse Glimmer et Ornith 1.5 à l'étape 335).
  assert.deepEqual([...setup({ vramMib: 8 * 1024, scores: SCORES_CODE_FOR_ALL }).getUnscoredModels()], AWAITING)
  // Sans ces trois nouvelles épreuves (vision, code, demandes complètes), tout repasse.
  const before = REAL_SCORES.replace(/## Vision[\s\S]*$/, '')
  assert.deepEqual(new Set(setup({ vramMib: 8 * 1024, scores: before }).getUnscoredModels()), new Set([...conversationModels, ...visionOnly, ...codeOnly]))
  // Une fois les trois nouvelles épreuves notées, plus rien à tester.
  // Étape 442 : des modèles de vision et de code ont désormais un score de conversation : leurs demandes aussi.
  const table = (heading, models, score) => `\n\n## ${heading}\n\n| Modèle | Score |\n|---|---|\n${[...models].map((m) => `| ${m} | ${score} |`).join('\n')}\n`
  const allNew =
    REAL_SCORES.replace(/## Vision[\s\S]*$/, '') +
    table('Vision — compréhension', visionOnly, '30/34') +
    // Étape 463 : le test de code concerne tous les modèles.
    table('Code — génération', new Set([...conversationModels, ...visionOnly, ...codeOnly]), '4/5') +
    table('Demandes complètes', new Set([...conversationModels, ...visionOnly, ...codeOnly]), '40/48')
  assert.deepEqual(notAwaiting(setup({ vramMib: 8 * 1024, scores: allNew }).getUnscoredModels()), [])
  // Avec les scores de l'ancien test (sur 17 et sur 3), tout repasse.
  const old = before.replace(/\| (\d+)\/78 \|/g, '| 16/17 |').replace(/\| (\d+)\/18 \|/g, '| 3/3 |')
  const unscored = [...setup({ vramMib: 8 * 1024, scores: old }).getUnscoredModels()]
  // Étape 555 : 7 (gemma4:e4b, gemma4:26b, qwen3.8:27b, Muse Glimmer, Nanbeige4.3-33B, Nemotron 3.5 Lightning, et
  // Nemotron 3 Nano 4B ajouté avec « tous les modèles de l'image à moins de 40B ») — les modèles sans note d'Artificial
  // Analysis sont retirés du catalogue ; K2 Horizon (MoVA compris), LFM3, MiniCPM5-15B, Qwen4 et Inkling 2 Mini sont
  // retirés plus haut avec les modèles qui exigent un Ollama récent (version inconnue ici).
  assert.equal(conversationModels.size, 7)
  for (const model of conversationModels) assert.ok(unscored.includes(model), `${model} doit repasser le nouveau test`)
  // Étape 230 : le test de vision a changé aussi (6 images × 3, l'ancien était sur 3) — chaque candidat Vision
  // repasse, y compris ceux qui ne servent qu'à la vision (qwen3-vl, GLM-4.6V, gemma4:31b).
  const visionModels = new Set([...source.match(/const VISION_CANDIDATES[\s\S]*?\n\]/)[0].matchAll(/model: '([^']+)'/g)].map((x) => x[1]))
  // Étape 347 : Nemotron 3.5 Bolt E4B (vision) exige Ollama 0.40.10 — version inconnue ici, donc jamais proposé.
  for (const model of setup({ vramMib: 8 * 1024 }).modelsNeedingNewerOllama(null)) visionModels.delete(model)
  for (const model of visionModels) assert.ok(unscored.includes(model), `${model} doit repasser le test de vision`)
  // Étape 232 : le test de code a changé aussi (sur 5) — les modèles de code seuls repassent eux aussi.
  assert.equal(unscored.length, new Set([...conversationModels, ...visionModels, ...codeOnly]).size)
})

test('un score de conversation du test actuel (sur 78) dispense du test ; vision et code, rôle par rôle', () => {
  const lines = [
    // Étape 555 : ministral-3:3b et qwen3:1.7b (retirés) deviennent north-mini-code-1.0 et nemotron-3.5-lightning:30b, deux
    // modèles qui ne lisent pas les images (aucune épreuve de vision à passer).
    '## Conversation', '', '| Modèle | Fiabilité |', '|---|---|', '| north-mini-code-1.0 | 70/78 |', '| nemotron-3.5-lightning:30b | 16/17 |', '',
    // Étape 232 : les deux épreuves de conversation comptent.
    '## Demandes complètes', '', '| Modèle | Réussite |', '|---|---|', '| north-mini-code-1.0 | 40/48 |', '| nemotron-3.5-lightning:30b | 40/48 |', '',
    // Étape 463 : le code concerne tous les modèles.
    '## Code — génération', '', '| Modèle | Score |', '|---|---|', '| north-mini-code-1.0 | 4/5 |', '| nemotron-3.5-lightning:30b | 4/5 |',
    '',
    // Sans score de vision, un candidat Vision est à tester même s'il a tous ses autres scores.
    '## Conversation (suite)', '', '| Modèle | Fiabilité |', '|---|---|', '| qwen3.8:27b | 70/78 |'
  ]
  const unscored = [...setup({ vramMib: 8 * 1024, scores: lines.join('\n') }).getUnscoredModels()]
  assert.ok(!unscored.includes('north-mini-code-1.0'), 'score du test actuel : rien à refaire')
  assert.ok(unscored.includes('nemotron-3.5-lightning:30b'), 'score de l’ancien test : à refaire')
  assert.ok(unscored.includes('qwen3.8:27b'))
})

// Léo, 04/10/2026 : Rapide 50 %, Médium 20 %, les autres sans minimum. Référence de vitesse : le plus rapide parmi
// les meilleurs aux outils (ici granite4.2:3b, 221) ; plancher de Médium : 44.
test('Médium : les modèles vraiment lents sont écartés (moins de 20 %), Puissant n’a pas de minimum', async () => {
  // Étape 555 : les deux étaient à égalité (78/78) et les duels d'exemple faisaient de qwen3.5:4b le plus fort ; plus de
  // duels, donc des notes différentes. ministral-3:3b et qwen3.5:4b (retirés) deviennent LFM3 (10, référence : au moins la
  // moitié de la meilleure note) et K2 Horizon 3.7B (15), avec les mêmes vitesses d'exemple. 10 Go, Ollama 0.40.18.
  const notes = scoresModule({ 'lfm3:1.7b': 10, [K2_SMALL]: 15 })
  const scan = withSpeeds(setup({ vramMib: 10 * 1024, notes }), new Map([['lfm3:1.7b', 206.8], [K2_SMALL, 16.4]]))
  scan.setOllamaVersionSource(() => '0.40.18')
  const r = await scan.pickBestModelsFromBenchmark()
  // K2 Horizon 3.7B est plus fort mais à 16,4 tokens/s, sous le plancher de Médium (20 % de 206,8 = 41,4).
  assert.equal(r.models.medium, 'lfm3:1.7b')
  assert.equal(r.models.large, K2_SMALL)
})

test('Médium : un modèle sans vitesse publiée reste candidat (choix de Léo), contrairement à Rapide', async () => {
  // Étape 555 : ministral-3:3b et granite4.1:8b (retirés) deviennent LFM3 (148 tokens/s d'exemple) et K2 Horizon 7B (aucune
  // vitesse), à égalité. 10 Go, pour que K2 Horizon 7B (8,3 Go chargé) tienne vraiment sur la carte ; Ollama 0.40.18.
  const scores = ['## Conversation', '| Modèle | Fiabilité |', '|---|---|', '| lfm3:1.7b | 78/78 |', `| ${K2_MID} | 78/78 |`].join('\n')
  const scan = setup({ vramMib: 10 * 1024, notes: asScores(scores) })
  scan.setOllamaVersionSource(() => '0.40.18')
  const r = await scan.pickBestModelsFromBenchmark()
  // K2 Horizon 7B (aucune vitesse mesurée) l'emporte en Médium (à note égale, le plus gros), mais ne peut pas être Rapide.
  assert.equal(r.models.medium, K2_MID)
  assert.equal(r.models.flash, 'lfm3:1.7b')
})

// Léo, 05/10/2026 : « fais-moi le bouton test, pour que je teste les derniers modèles ». Après une campagne, le
// bouton ne propose que ce qui reste à faire d'après le fichier brut — pas les 42 modèles dont les scores ne sont
// pas encore recopiés.
test('modèles à tester après une campagne : seulement les sautés, les délais dépassés et les plantages pas encore rejoués', () => {
  // Étape 555 : mêmes cas sur des modèles encore au catalogue (Ollama 0.40.18, qui charge K2 Horizon, LFM3 et Inkling).
  // Les rôles : A fini ses demandes ; B coupé par le délai ; C (lit les images) planté sans rejeu, vision faite ; D planté
  // puis rejoué (replanté) ; E une vraie erreur du modèle ; F arrêté par l'ancien regard sur l'écran ; G arrêté puis
  // refait après le correctif ; H vision faite ; I, J, K les trois dont ce test regarde le code.
  const A = 'nemotron-3.5-lightning:30b'
  const B = NANBEIGE
  const C = 'gemma4:26b'
  const D = 'north-mini-code-1.0'
  const E = K2_LARGE
  const F = K2_MID
  const G = K2_SMALL
  const H = 'gemma4:31b'
  const [I, J, K] = ['lfm3:1.7b', K2_TINY, 'muse-glimmer:30b']
  // Scores d'avant la campagne : ni demandes complètes ni code notés, c'est le fichier brut qui décide.
  // Étape 463 : un score de code pour tous, sauf les trois modèles dont ce test regarde justement le code.
  const scan = setup({ vramMib: 8 * 1024, scores: withCodeForAll(REAL_SCORES.replace(/## Vision[\s\S]*$/, ''), '5/5', [I, J, K]) })
  scan.setOllamaVersionSource(() => '0.40.18')
  const versions = { conversation: 6, demandes: scan.SCENARIO_TEST_VERSION, vision: scan.VISION_TEST_VERSION, code: scan.CODE_TEST_VERSION }
  const lines = [{ type: 'campagne', versions }]
  const demandes = (model, bad = {}) => {
    for (let i = 0; i < scan.SCENARIO_TEST_TOTAL; i++) lines.push({ type: 'demande', model, id: `d${i % 40}`, pass: i < 40 ? 1 : 2, ok: true, reason: null, ...(i === 0 ? bad : {}) })
  }
  const vision = (model, bad = {}) => {
    for (let i = 0; i < scan.VISION_TEST_TOTAL; i++) lines.push({ type: 'vision', model, kind: 'lecture', file: `f${i % 17}.png`, id: null, pass: i < 17 ? 1 : 2, ok: true, ...(i === 0 ? bad : {}) })
  }
  const code = (model, bad = {}) => {
    for (let i = 0; i < scan.CODE_TEST_TOTAL; i++) lines.push({ type: 'code', model, id: `c${i}`, ok: true, ...(i === 0 ? bad : {}) })
  }
  demandes(A)
  demandes(B, { ok: false, reason: 'erreur : délai dépassé', timeout: true })
  demandes(C, { ok: false, reason: 'erreur : 500 invalid character' })
  vision(C)
  demandes(D, { ok: false, reason: 'erreur : 500 XML' })
  // Plantage déjà rejoué une fois : la ligne de rejeu, qui a replanté, est la dernière — rien de plus à faire.
  lines.push({ type: 'demande', model: D, id: 'd0', pass: 1, ok: false, reason: 'erreur : 500 XML', replay: true })
  demandes(E, { ok: false, reason: 'faux : appel non prévu' })
  // Étape 242 : « regarder l'écran » en pleine tâche avait arrêté Jaris (avant le correctif) — à refaire. Le même
  // regard dans une demande refaite après le correctif (pas de court-circuit) ne l'est plus.
  const looked = (shortCircuit) => ({
    ok: false,
    reason: 'faux : appel non prévu : look_at_screen',
    turns: [{ user: 'Ouvre Discord puis écris que je serai en retard ce soir.', shortCircuit }],
    calls: [{ turn: 0, name: 'open_app' }, { turn: 0, name: 'type_text' }, { turn: 0, name: 'look_at_screen' }]
  })
  demandes(F, looked(true))
  demandes(G, looked(true))
  lines.push({ type: 'demande', model: G, id: 'd0', pass: 1, replay: true, ...looked(false), ok: true, reason: null })
  vision(H)
  code(I)
  code(J, { ok: false, reason: "erreur : Cannot read properties of undefined (reading 'map')" })
  // Une campagne d'une AUTRE version du test ne compte pas.
  lines.push({ type: 'campagne', versions: { ...versions, code: 999 } })
  code(K)
  const done = scan.campaignCompletion(lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.deepEqual([...done.scenarios].sort(), [A, D, E, G].sort())
  assert.deepEqual([...done.vision].sort(), [C, H].sort())
  assert.deepEqual([...done.code].sort(), [I])
  const toTest = scan.getUnscoredModels(done)
  for (const model of [B, C, J, K, F]) assert.ok(toTest.includes(model), `${model} reste à faire`)
  for (const model of [A, D, E, G]) assert.ok(!toTest.includes(model), `${model} est fini`)
  // H (vision) et I (code) ont fini LEUR épreuve (done.vision, done.code) ; étape 376 : il leur reste le test d'appel
  // d'outils, que tous les modèles passent.
  for (const model of [H, I]) assert.ok(toTest.includes(model), `${model} : appel d'outils à faire`)
})

test('les versions de test connues de Jaris sont celles des scripts', async () => {
  const scan = setup({ vramMib: 8 * 1024 })
  const scenarios = readFileSync(new URL('./benchmark-scenarios.mjs', import.meta.url), 'utf8')
  const vision = readFileSync(new URL('./benchmark-vision.mjs', import.meta.url), 'utf8')
  const code = readFileSync(new URL('./benchmark-code.mjs', import.meta.url), 'utf8')
  assert.equal(Number(scenarios.match(/export const SCENARIO_TEST_VERSION = (\d+)/)[1]), scan.SCENARIO_TEST_VERSION)
  assert.equal(Number(vision.match(/export const VISION_TEST_VERSION = (\d+)/)[1]), scan.VISION_TEST_VERSION)
  assert.equal(Number(code.match(/export const CODE_TEST_VERSION = (\d+)/)[1]), scan.CODE_TEST_VERSION)
  const cases = readFileSync(new URL('./benchmark-cases.mjs', import.meta.url), 'utf8')
  assert.equal(Number(cases.match(/export const CONVERSATION_TEST_VERSION = (\d+)/)[1]), scan.CONVERSATION_TEST_VERSION)
})

// Étape 244, Léo : « je vois pas tester les modèles avec la dernière version ». Les modèles des demandes arrêtées par
// l'ancien regard sur l'écran avaient déjà un score sur 48 recopié : le bouton ne les proposait pas.
test('modèles à tester : un cas à refaire compte même quand le score est déjà recopié (vrai fichier de scores)', () => {
  const scan = setup({ vramMib: 8 * 1024, scores: SCORES_CODE_FOR_ALL })
  const lines = [{ type: 'campagne', versions: { conversation: 6, demandes: scan.SCENARIO_TEST_VERSION, vision: scan.VISION_TEST_VERSION, code: scan.CODE_TEST_VERSION } }]
  for (let i = 0; i < scan.SCENARIO_TEST_TOTAL; i++) {
    const looked = i === 0
    lines.push({
      type: 'demande', model: 'nemotron-3.5-lightning:30b', id: `d${i % 40}`, pass: i < 40 ? 1 : 2, ok: !looked,
      turns: [{ user: 'Ouvre Discord puis écris que je serai en retard ce soir.', shortCircuit: looked }],
      calls: looked ? [{ turn: 0, name: 'open_app' }, { turn: 0, name: 'type_text' }, { turn: 0, name: 'look_at_screen' }] : []
    })
  }
  const campaign = scan.campaignCompletion(lines.map((l) => JSON.stringify(l)).join('\n'))
  // Étape 555 : granite4.2:8b et gemma4:12b (retirés) deviennent nemotron-3.5-lightning:30b et gemma4:26b.
  assert.ok(REAL_SCORES.includes('| nemotron-3.5-lightning:30b |'), 'nemotron-3.5-lightning:30b a déjà ses scores recopiés')
  const toTest = scan.getUnscoredModels(campaign)
  assert.ok(toTest.includes('nemotron-3.5-lightning:30b'), 'le cas à refaire doit le faire proposer')
  assert.ok(!toTest.includes('gemma4:26b'), 'un modèle sans rien à refaire reste fini')
  // Étape 431 : l'écran dit POURQUOI — quelques questions à refaire, pas une épreuve jamais passée.
  const described = scan.describeModelsToTest(campaign)
  assert.deepEqual(described.map((m) => m.model), toTest, 'même liste, même ordre')
  assert.equal(JSON.stringify(described.find((m) => m.model === 'nemotron-3.5-lightning:30b').needs), JSON.stringify([{ test: 'tools', reason: 'redo' }]))
})

// Étape 431, Léo : « il n'y a pas 31 modèles qui manquent un ou deux scores ? ». Sur les vrais scores, sans campagne :
// les modèles de vision et de code (étape 376 : tout le monde passe les outils) n'ont que l'épreuve « outils » à passer.
test('étape 431 : chaque modèle à tester dit ce qui lui manque', () => {
  // Étape 462 : plus aucun modèle sans score dans le vrai fichier — un modèle de vision, privé ici de ses scores d'outils,
  // fait l'exemple d'un modèle de vision jamais passé aux outils. Étape 555 : muse-glimmer:30b à la place de qwen3-vl:8b
  // (retiré).
  const VL = 'muse-glimmer:30b'
  const withoutVlTools = SCORES_CODE_FOR_ALL.replace(/^\| muse-glimmer:30b \| \d+\/(78|48) \|\r?\n/gm, '')
  assert.ok(withoutVlTools.length < SCORES_CODE_FOR_ALL.length, 'lignes d’outils de muse-glimmer:30b introuvables')
  const scan = setup({ vramMib: 24 * 1024, scores: withoutVlTools })
  const described = scan.describeModelsToTest()
  const needs = (model) => JSON.stringify(described.find((m) => m.model === model)?.needs)
  assert.equal(needs(VL), JSON.stringify([{ test: 'tools', reason: 'missing' }]))
  assert.equal(needs('hf.co/ggml-org/GLM-4.6V-Flash-GGUF:Q4_K_M'), undefined, 'étape 462 : GLM-4.6V-Flash retiré')
  assert.equal(needs('north-mini-code-1.0'), undefined)
  // Un modèle de vision sans score de vision : les deux épreuves, dans l'ordre outils puis vision.
  const scores = withoutVlTools.replace(/^\| muse-glimmer:30b \| \d+\/34 \|\r?\n/m, '')
  assert.notEqual(scores, withoutVlTools, 'ligne vision de muse-glimmer:30b introuvable')
  const noVision = setup({ vramMib: 24 * 1024, scores }).describeModelsToTest()
  assert.equal(
    JSON.stringify(noVision.find((m) => m.model === VL).needs),
    JSON.stringify([{ test: 'tools', reason: 'missing' }, { test: 'vision', reason: 'missing' }])
  )
  assert.equal(needs('nemotron-3.5-lightning:30b'), undefined, 'un modèle qui a tous ses scores n’apparaît pas')
  assert.ok(described.every((m) => m.needs.length > 0))
})

// Étape 315 : le 14/10/2026, les 5 applis de code de K2 Horizon 0.9B ont reçu « model not found » (Ollama ne
// retrouvait pas le modèle), y compris à leur rejeu. Comptées comme « rejouées », elles faisaient croire que la 0.9B
// avait fini son code : le bouton ne la proposait plus, alors qu'elle n'avait jamais écrit une seule appli.
test('modèles à tester : « model not found » reste à faire même après un rejeu, une vraie erreur du modèle non', () => {
  const scan = setup({ vramMib: 8 * 1024 })
  scan.setOllamaVersionSource(() => '0.40.4')
  const lines = [{ type: 'campagne', versions: { conversation: 6, demandes: scan.SCENARIO_TEST_VERSION, vision: scan.VISION_TEST_VERSION, code: scan.CODE_TEST_VERSION } }]
  const ids = ['compteur', 'addition', 'convertisseur', 'liste-taches', 'formulaire-contact']
  const missing = (model) => `erreur : 404 {"error":"model '${model}' not found"}`
  const tiny = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
  for (const replay of [false, true]) for (const id of ids) lines.push({ type: 'code', model: tiny, id, ok: false, reason: missing(tiny), ...(replay ? { replay } : {}) })
  // Une vraie erreur du modèle, déjà rejouée une fois : finie (comportement d'avant).
  for (const id of ids) lines.push({ type: 'code', model: 'qwen2.5-coder:7b', id, ok: id !== 'addition', reason: id === 'addition' ? 'erreur : 500 invalid character' : null, ...(id === 'addition' ? { replay: true } : {}) })
  const campaign = scan.campaignCompletion(lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.ok(!campaign.code.has(tiny), 'jamais « fini » sur des « model not found »')
  assert.ok(campaign.todo.code.has(tiny))
  assert.ok(campaign.code.has('qwen2.5-coder:7b') && !campaign.todo.code.has('qwen2.5-coder:7b'))
  assert.ok(scan.getUnscoredModels(campaign).includes(tiny), 'la 0.9B est de nouveau proposée au test')
})

// Étape 322, Léo : « ça change pas mon pc et ton pc pour les scores tu es sûr ? », puis « oui » pour retester K2
// Horizon 3.7B, mesuré sur le PC de Claude. Section « À remesurer » : le bouton le propose comme s'il n'avait aucun
// score, Jaris garde ses scores pour choisir en attendant, et une fois TOUT passé, le bouton ne le propose plus,
// 78 questions comprises (avant, seules les demandes, la vision et le code étaient suivies dans le fichier du test).
// Étape 323 : la 3.7B est remesurée et la section du vrai fichier est vide ; elle y est remise pour ce test.
test('modèle à remesurer : proposé au test, plus proposé une fois tout passé', async () => {
  const k2 = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
  const scores = SCORES_CODE_FOR_ALL.replace(/(## À remesurer[^\n]*\n[\s\S]*?\|---\|---\|\r?\n)/, `$1| ${k2} | exemple |\n`)
  assert.notEqual(scores, SCORES_CODE_FOR_ALL, 'section « À remesurer » introuvable dans le vrai fichier')
  // Étape 471 : 8 Go — K2 Horizon 3.7B prend 5,8 Go chargé, plus que les 5 Go utiles d'une carte de 6 Go.
  const scan = setup({ vramMib: 8 * 1024, ramGb: 16, scores })
  // 0.40.4 : la version qui charge K2 Horizon, mais pas encore Spark-X2.6 (0.40.5) ni Bolt E4B (0.40.10), ajoutés
  // sans score à l'étape 347 — ce test ne porte que sur le modèle à remesurer.
  scan.setOllamaVersionSource(() => '0.40.4')
  assert.ok(scan.parseModelsToRemeasure().has(k2))
  assert.match(REAL_SCORES, /^\| hf\.co\/IFM\/K2-Horizon-3\.7B-GGUF:Q4_K_M \| \d+\/78 \|/m, 'ses scores restent dans le fichier')
  assert.deepEqual(notAwaiting(scan.getUnscoredModels()), [k2], 'seul modèle proposé')
  // Étape 533 : nos scores ne choisissent plus. Étape 555 : K2 Horizon 3.7B a une note d'Artificial Analysis (8) — être
  // « à remesurer » ne l'écarte pas : le mieux noté qui tient sur la carte, il reste choisi en Moyen en attendant.
  const { models } = await scan.pickBestModelsFromBenchmark()
  assert.equal(models.medium, k2)
  const lines = [{ type: 'campagne', versions: { conversation: scan.CONVERSATION_TEST_VERSION, demandes: scan.SCENARIO_TEST_VERSION, vision: scan.VISION_TEST_VERSION, code: scan.CODE_TEST_VERSION } }]
  for (let index = 0; index < 26; index++) for (let pass = 1; pass <= 3; pass++) lines.push({ type: 'question', model: k2, index, pass, ok: true })
  for (let i = 0; i < scan.SCENARIO_TEST_TOTAL; i++) lines.push({ type: 'demande', model: k2, id: `d${i % 24}`, pass: i < 24 ? 1 : 2, ok: true, turns: [], calls: [] })
  for (const id of ['compteur', 'addition', 'convertisseur', 'liste-taches', 'formulaire-contact']) lines.push({ type: 'code', model: k2, id, ok: true })
  // Étape 528 : les applications coupées à refaire, déjà refaites (avec le nouvel essai) — ce test porte sur K2.
  for (const [model, id] of scan.CODE_CASES_TO_REDO) lines.push({ type: 'code', model, id, ok: false, ctxRetry: scan.CODE_CTX_RETRY })
  const traces = (rows) => rows.map((l) => JSON.stringify(l)).join('\n')
  assert.deepEqual(notAwaiting(scan.getUnscoredModels(scan.campaignCompletion(traces(lines)))), [], 'tout passé : plus proposé')
  const withoutQuestions = lines.filter((l) => l.type !== 'question')
  assert.deepEqual(notAwaiting(scan.getUnscoredModels(scan.campaignCompletion(traces(withoutQuestions)))), [k2], 'les 78 questions manquent encore')
})

// Étape 555 : le test « « n'invente pas » départage gemma4:12b et granite4.2:8b » est retiré : l'indice « n'invente pas »
// (Omniscience d'Artificial Analysis) n'existe plus depuis l'étape 498, et depuis, seuls les duels d'exemple départageaient
// ces deux modèles à égalité.

test('sans carte graphique, le Code ne tombe pas sur K2 Horizon 0.9B (1/5 au test de code) quand un petit modèle est mieux noté', async () => {
  // Ollama 0.40.5 : sinon K2 Horizon serait écarté d'office (étape 312) et le test ne prouverait rien.
  const scan = setup({ vramMib: 0, ramGb: 16 })
  scan.setOllamaVersionSource(() => '0.40.5')
  const r = await scan.pickBestModelsFromBenchmark()
  // Étape 466 : qwen3.5:0.8b a désormais son vrai score de code (0/5) ; qwen3:1.7b (5/5) le remplace.
  // Étape 471 : mémoire réelle à 16 384 — le gabarit des petits (deux fois K2 Horizon 0.9B, 1,7 Go chargé) va jusqu'à
  // 3,4 Go ; la meilleure note de code y est celle de LFM2.5-2.6B (2,1 Go, 4/5). Jamais K2 Horizon 0.9B.
  // Étape 533 : K2 Horizon 0.9B et LFM2.5-2.6B n'ont pas de note UGI ; dans le gabarit des petits notés (deux fois
  // qwen3.5:0.8b), qwen3.5:2b a la meilleure note de code avec les duels d'exemple.
  // Étape 555 (qwen3.5:2b → K2 Horizon 0.9B) : avec Ollama 0.40.5, LFM3 (0.40.13) est écarté : K2 Horizon 0.9B est le
  // seul modèle noté du gabarit des petits.
  assert.equal(r.codeModel, K2_TINY)
  // Étape 555 : avec Ollama 0.40.18, le gabarit des petits (deux fois 1,7 Go) contient LFM3 1.7B (6) et K2 Horizon 0.9B
  // (3) : le mieux noté des petits, jamais le plus léger par défaut (étape 318). Une seule note pour tous les rôles.
  const noted = setup({ vramMib: 0, ramGb: 16 })
  noted.setOllamaVersionSource(() => '0.40.18')
  assert.equal((await noted.pickBestModelsFromBenchmark()).codeModel, 'lfm3:1.7b')
})

test('machine de Léo (8 Go, 32 Go de RAM) : modèles attendus', async () => {
  // Ollama 0.40.5, comme chez Léo : sans version connue, K2 Horizon n'est jamais choisi (étape 312).
  const scan = setup({ vramMib: 8 * 1024, ramGb: 32 })
  scan.setOllamaVersionSource(() => '0.40.5')
  const r = await scan.pickBestModelsFromBenchmark()
  const picks = { ...r.models, vision: r.visionModel, code: r.codeModel }
  assert.deepEqual(JSON.parse(JSON.stringify(picks)), {
    // Étape 340 : granite4.2:8b → qwen3.5:9b en Faible ; étape 348 : retour à granite4.2:8b (sa vitesse publiée est
    // passée de 47,1 à 97,3 tokens/s le 23/10/2026).
    // Étape 471 (Léo : la mémoire réelle « aussi pour les choix ») : granite4.2:8b (8,3 Go) et K2 Horizon 7B (8,3 Go)
    // chargés avec un contexte de 16 384 dépassent les 7 Go utiles et débordaient sur le processeur.
    // Étape 533 : K2 Horizon 3.7B n'a pas de note UGI ; qwen3.5:4b, le mieux noté qui tient sur la carte.
    // Étape 555 (notes d'Artificial Analysis) : qwen3.5:4b n'est pas noté. Notés et tenant dans les 7 Go : K2 Horizon 0.9B
    // (3) et 3.7B (8) — LFM3 exige Ollama 0.40.13, gemma4:e4b prend 7,4 Go. Faible (qwen3.5:4b → K2 Horizon 0.9B) : aucun
    // des deux n'a de vitesse mesurée, la légèreté décide (le mieux noté des « petits », jusqu'à deux fois 1,7 Go).
    // Moyen (qwen3.5:4b → K2 Horizon 3.7B) : la meilleure note qui tient sur la carte.
    flash: 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M',
    medium: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
    // Élevé et Vision : qwen3.8:27b (18), le mieux noté qui tient dans carte + RAM (Nanbeige4.3-33B, 20, prend 25,3 Go).
    large: 'qwen3.8:27b',
    vision: 'qwen3.8:27b',
    // Code : la même note qu'Élevé (Intelligence Index, étape 555), le même choix.
    code: 'qwen3.8:27b'
  })
})

// Étape 433 (Léo : « ajoute le temps estimé dans les modèles à faire ») : la durée vient des temps déjà mesurés sur
// SON PC (champ `ms` de chaque cas dans le fichier brut) — la sienne pour un modèle déjà passé, sinon celle des
// modèles mesurés de taille voisine, à l'échelle de la taille.
test('étape 433 : durée estimée de chaque modèle à tester, d’après les temps mesurés sur ce PC', () => {
  // Étape 555 : modèles encore au catalogue — gemma4:e4b (6,6 Go) mesuré ici ; north-mini-code-1.0 (18,6 Go), privé de
  // ses scores d'outils, jamais passé ; Nanbeige4.3-33B (20,8 Go), plus gros, pour comparer.
  const NEVER = 'north-mini-code-1.0'
  const withoutTools = (scores, model) => scores.replace(new RegExp(`^\\| ${model.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} \\| \\d+\\/(78|48) \\|\\r?\\n`, 'gm'), '')
  const withoutNeverTools = withoutTools(SCORES_CODE_FOR_ALL, NEVER)
  assert.ok(withoutNeverTools.length < SCORES_CODE_FOR_ALL.length, `lignes d’outils de ${NEVER} introuvables`)
  const scan = setup({ vramMib: 24 * 1024, scores: withoutNeverTools })
  const versions = { conversation: scan.CONVERSATION_TEST_VERSION, demandes: scan.SCENARIO_TEST_VERSION, vision: scan.VISION_TEST_VERSION, code: scan.CODE_TEST_VERSION }
  const lines = [{ type: 'campagne', versions }]
  // gemma4:e4b (6,6 Go) : questions à 2 s, demandes à 10 s ; une demande coupée par le délai (ne compte pas dans la
  // moyenne) reste à refaire.
  for (let i = 0; i < 6; i++) lines.push({ type: 'question', model: 'gemma4:e4b', index: i, pass: 1, ok: true, ms: 2000 })
  for (let i = 0; i < 4; i++) lines.push({ type: 'demande', model: 'gemma4:e4b', id: `d${i}`, pass: 1, ok: true, ms: 10_000 })
  lines.push({ type: 'demande', model: 'gemma4:e4b', id: 'd9', pass: 1, ok: false, timeout: true, ms: 600_000 })
  const traces = lines.map((l) => JSON.stringify(l)).join('\n')
  const described = scan.describeModelsToTest(scan.campaignCompletion(traces), scan.caseTimesFromTraces(traces))
  const of = (model) => described.find((m) => m.model === model)

  // Son propre temps : 1 demande à refaire × 10 s (le délai de 600 s n'entre pas dans la moyenne).
  assert.equal(JSON.stringify(of('gemma4:e4b').needs), JSON.stringify([{ test: 'tools', reason: 'redo' }]))
  assert.equal(of('gemma4:e4b').estimatedMs, 10_000)
  // Jamais passé : 78 questions + 48 demandes, au temps de gemma4:e4b ramené à sa taille (18,6 Go au lieu de 6,6).
  const expected = Math.round(78 * (2000 / 6.6) * 18.6 + 48 * (10_000 / 6.6) * 18.6)
  assert.equal(of(NEVER).estimatedMs, expected)
  // Un plus gros modèle, lui aussi privé de ses lignes d'appel d'outils.
  const withoutBiggerTools = withoutTools(withoutNeverTools, NANBEIGE)
  assert.equal(withoutNeverTools.length - withoutBiggerTools.length > 0, true, 'lignes de Nanbeige4.3-33B introuvables')
  const bigger = setup({ vramMib: 24 * 1024, scores: withoutBiggerTools }).describeModelsToTest(scan.campaignCompletion(traces), scan.caseTimesFromTraces(traces))
  const big = bigger.find((m) => m.model === NANBEIGE)
  assert.ok(big.estimatedMs > of(NEVER).estimatedMs, 'un plus gros modèle prend plus longtemps')

  // Rien de mesuré sur ce PC : pas de durée inventée.
  assert.ok(scan.describeModelsToTest().every((m) => m.estimatedMs === null))
})

// Étape 437 : une carte louée va bien plus vite que celle de ce PC — les durées estimées ne mélangent jamais les deux.
test('étape 437 : les durées estimées viennent seulement de la machine qui fera le test', () => {
  const scan = setup({ vramMib: 24 * 1024 })
  const lines = [
    { type: 'campagne', machine: { rented: null } },
    { type: 'question', model: 'granite4.2:8b', index: 0, pass: 1, ok: true, ms: 9000 },
    { type: 'campagne', machine: { rented: 'http://10.0.0.5:11434' } },
    { type: 'question', model: 'granite4.2:8b', index: 0, pass: 1, ok: true, ms: 1000 },
    // Une ancienne campagne, sans le champ : faite sur ce PC.
    { type: 'campagne', machine: { platform: 'win32' } },
    { type: 'question', model: 'granite4.2:8b', index: 1, pass: 1, ok: true, ms: 11000 }
  ]
  const traces = lines.map((l) => JSON.stringify(l)).join('\n')
  assert.equal(JSON.stringify([...scan.caseTimesFromTraces(traces)]), JSON.stringify([['conversation|granite4.2:8b', { ms: 20000, count: 2 }]]))
  assert.equal(JSON.stringify([...scan.caseTimesFromTraces(traces, 'http://10.0.0.5:11434')]), JSON.stringify([['conversation|granite4.2:8b', { ms: 1000, count: 1 }]]))
  assert.equal(scan.caseTimesFromTraces(traces, 'http://autre:11434').size, 0, 'une autre machine : rien de mesuré')
})

// Étape 463 (Léo : « pourquoi tout le monde n'a pas de score code ? on peut faire réellement tous les tests code ») :
// chaque modèle sans score de code est proposé au test de code — plus seulement ceux de la liste Code.
test('étape 463 : le test de code est proposé à TOUS les modèles qui n’ont pas de score de code', () => {
  const scan = setup({ vramMib: 24 * 1024 })
  const described = scan.describeModelsToTest()
  const codeSection = REAL_SCORES.slice(REAL_SCORES.indexOf('## Code'), REAL_SCORES.indexOf('\n## ', REAL_SCORES.indexOf('## Code') + 1))
  const tooNew = scan.modelsNeedingNewerOllama(null)
  const withoutCode = ALL_CANDIDATE_MODELS.filter((m) => !codeSection.includes(`| ${m} |`) && !tooNew.has(m))
  // Étape 466 : 25 modèles ont depuis leur score de code. Étape 470 : les 12 rejoués aussi. Plus aucun modèle sans
  // score de code. Étapes 521 et 526 : sauf les nouveaux candidats dont le code reste à mesurer.
  assert.deepEqual(withoutCode, CODE_AWAITING)
  for (const model of withoutCode) {
    const entry = described.find((m) => m.model === model)
    assert.ok(entry?.needs.some((n) => n.test === 'code' && n.reason === 'missing'), `${model} : test de code à faire`)
  }
  // Un modèle qui a déjà son score de code n'a pas à le repasser.
  assert.ok(!described.find((m) => m.model === 'qwen3-coder:30b'), 'qwen3-coder:30b a tous ses scores')
})

// Étape 528 (Léo : « il a pas faux, c'est juste coupé… pour tous les votes coupés à cause de ça ») : une application
// coupée (fenêtre pleine) avant que le test ne réessaie comme Jaris est à refaire UNE fois — le bouton la propose,
// même quand le score de code du modèle est déjà recopié, et même quand elle n'est pas dans les traces.
test('étape 528 : les applications coupées avant le nouvel essai de Jaris sont à refaire une fois', () => {
  const scan = setup({ vramMib: 24 * 1024 })
  // Étape 555 : il ne reste dans la liste que les 2 pages coupées d'Inkling 2 Mini (Spark-X2.6 et qwen3-vl:2b sont retirés),
  // qu'Ollama 0.40.18 sait charger.
  scan.setOllamaVersionSource(() => '0.40.18')
  const INKLING = 'inkling-2-mini:26b-a5b-iq4_NL'
  const versions = { type: 'campagne', versions: { conversation: scan.CONVERSATION_TEST_VERSION, demandes: scan.SCENARIO_TEST_VERSION, vision: scan.VISION_TEST_VERSION, code: scan.CODE_TEST_VERSION } }
  const traces = (rows) => [versions, ...rows].map((l) => JSON.stringify(l)).join('\n')
  // Sans traces : les cas listés sont à refaire.
  const empty = scan.campaignCompletion(traces([]))
  assert.deepEqual([...empty.todo.code].sort(), [...new Set(scan.CODE_CASES_TO_REDO.map(([m]) => m))].sort())
  // Étape 532 : Jaris CONTINUE désormais une page commencée puis coupée — les 2 pages coupées d'Inkling sont à refaire.
  assert.equal(empty.todoCases.get(`code|${INKLING}`), 2)
  // Proposé au bouton (score déjà recopié) : seulement le code, en « à refaire ».
  const needs = scan.describeModelsToTest(empty).find((m) => m.model === INKLING)?.needs
  assert.equal(JSON.stringify(needs), JSON.stringify([{ test: 'code', reason: 'redo' }]))
  // Refaits avec le nouvel essai (même ratés) : plus rien à refaire.
  const redone = scan.CODE_CASES_TO_REDO.map(([model, id]) => ({ type: 'code', model, id, ok: false, ctxRetry: scan.CODE_CTX_RETRY }))
  assert.equal(scan.campaignCompletion(traces(redone)).todo.code.size, 0)
  // Toute autre application ratée ET coupée, écrite avant le nouvel essai : à refaire ; juste, ou pas coupée : non.
  const other = 'gemma4:e4b'
  const cut = (extra) => scan.campaignCompletion(traces([...redone, { type: 'code', model: other, id: 'addition', ...extra }])).todo.code.has(other)
  assert.equal(cut({ ok: false, meta: { done_reason: 'length' }, response: { content: '' } }), true)
  // La réflexion fuitée seule (avant « </think> ») ne compte pas comme une page commencée, comme dans Jaris.
  assert.equal(cut({ ok: false, meta: { done_reason: 'length' }, response: { content: 'je réfléchis…</think>\n' } }), true)
  assert.equal(cut({ ok: false, meta: { done_reason: 'length' }, response: { content: '```html\n<!DOCTYPE html><html><body>' } }), true, 'page commencée : Jaris la continue désormais (étape 532)')
  assert.equal(cut({ ok: true, meta: { done_reason: 'length' }, response: { content: '' } }), false)
  assert.equal(cut({ ok: false, meta: { done_reason: 'stop' }, response: { content: '' } }), false)
  assert.equal(cut({ ok: false, meta: { done_reason: 'length' }, response: { content: '' }, ctxRetry: scan.CODE_CTX_RETRY }), false, 'déjà réessayée : jamais deux fois')
})

test('étape 528 : la règle des applications à refaire est la même dans Jaris et dans le script du test', async () => {
  const scan = setup({ vramMib: 24 * 1024 })
  const script = await import('./benchmark-code.mjs')
  assert.equal(JSON.stringify(scan.CODE_CASES_TO_REDO), JSON.stringify(script.CODE_CASES_TO_REDO))
  assert.equal(scan.CODE_CTX_RETRY, script.CODE_CTX_RETRY)
  const rows = [
    { type: 'code', model: 'inkling-2-mini:26b-a5b-iq4_NL', id: 'liste-taches', ok: false },
    { type: 'code', model: 'inkling-2-mini:26b-a5b-iq4_NL', id: 'liste-taches', ok: false, ctxRetry: 3 },
    { type: 'code', model: 'inkling-2-mini:26b-a5b-iq4_NL', id: 'liste-taches', ok: false, ctxRetry: 2 },
    { type: 'code', model: 'x', id: 'addition', ok: false, meta: { done_reason: 'length' } },
    { type: 'code', model: 'x', id: 'addition', ok: false, meta: { done_reason: 'length' }, response: { content: 'a</think>b' } },
    { type: 'code', model: 'x', id: 'addition', ok: false, meta: { done_reason: 'length' }, response: { content: 'a</ifm|think>  ' } },
    { type: 'code', model: 'x', id: 'addition', ok: true, meta: { done_reason: 'length' } },
    { type: 'code', model: 'x', id: 'addition', ok: false, meta: { done_reason: 'stop' } },
    { type: 'vision', model: 'x', ok: false, meta: { done_reason: 'length' } }
  ]
  for (const row of rows) assert.equal(scan.codeCutToRedo(row), script.codeCutToRedo(row), JSON.stringify(row))
})
