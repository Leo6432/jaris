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
 * Étape 318, Léo (« oui » à « prendre le meilleur des petits modèles au lieu du plus léger ») : sur une petite
 * machine, Jaris prenait le PLUS LÉGER des modèles notés sans regarder sa note — K2 Horizon 0.9B (0/48 aux demandes
 * complètes, 1/5 en code) partout sans carte graphique, et en Rapide sur une carte de 2 Go. Vrais scores du dépôt.
 * Étape 533 : le choix part des vraies notes UGI (scripts/ugi-scores.md) × les duels d'exemple ; K2 Horizon n'a pas de
 * note UGI, il n'est donc jamais choisi sans preuve des duels. La mécanique (gabarit des petits, repli) est la même.
 * Étape 555 : plus d'UGI ni de duels — les vraies notes d'Artificial Analysis (shared/modelScores.ts). K2 Horizon y est
 * noté (0.9B : 3, 3.7B : 8) : il redevient choisissable. Les vitesses d'exemple des duels ne changeaient aucun choix sur
 * ces petites machines avec cette table (vérifié) : elles sont retirées avec example-duels.mjs.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
// Étape 531 : sans les 54 modèles « à remesurer » (voir verified-scores-for-tests.mjs).
const REAL_SCORES = SCORES_WITHOUT_REMEASURE

function setup({ scores, notes = REAL_SCORES_MODULE, vramMib, ramGb = 32, ollamaVersion, speeds = null }) {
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
  // Étape 555 : vitesses mesurées d'exemple, seulement pour un test de mécanique qui en a besoin.
  if (speeds) exports.setLocalSpeedResolver((model) => (speeds.has(model) ? { speed: speeds.get(model), kind: 'measured' } : { speed: null, kind: null }))
  return exports
}

const TINY_K2 = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
const picks = async (vramMib, ramGb, ollamaVersion = '0.40.5') => {
  const { pickBestModelsFromBenchmark } = setup({ scores: REAL_SCORES, vramMib, ramGb, ollamaVersion })
  const result = await pickBestModelsFromBenchmark()
  return { flash: result.models.flash, medium: result.models.medium, large: result.models.large, vision: result.visionModel, code: result.codeModel }
}

// Étape 555 : titre « jamais le modèle qui rate toutes les demandes complètes » → « le mieux noté des petits » : ce qui
// écartait K2 Horizon 0.9B (0/48 aux demandes complètes), c'était son absence de note UGI ; Artificial Analysis le note (3).
test('sans carte graphique : le mieux noté du gabarit des petits (étape 318)', async () => {
  for (const ramGb of [8, 16]) {
    const chosen = await picks(0, ramGb)
    for (const role of ['flash', 'medium', 'large', 'code']) {
      // Étape 332 : avec sa vraie taille (1,4 Go et non 2), qwen3:1.7b (28/48) entre dans le gabarit des petits et
      // passe devant qwen3.5:0.8b (13/48) pour la conversation. Étape 466 : le Code aussi — qwen3.5:0.8b a son vrai
      // score de code (0/5), qwen3:1.7b le sien (5/5).
      // Étape 471 : avec la mémoire réelle à 16 384, le gabarit des petits (deux fois K2 Horizon 0.9B, 1,7 Go chargé) va
      // jusqu'à 3,4 Go ; les meilleures notes y sont MiniCPM5-2B (2,4 Go, 37/48) en conversation, LFM2.5-2.6B (2,1 Go,
      // 4/5) en code.
      // Étape 533 : parmi les petits notés par UGI (deux fois qwen3.5:0.8b, le plus léger), Nanbeige 4.1 3B a la
      // meilleure note avec les duels d'exemple ; en Code (duels d'exemple du Code), qwen3.5:2b.
      // Étape 555 (Nanbeige 4.1 3B et qwen3.5:2b → K2 Horizon 0.9B) : avec Ollama 0.40.5, K2 Horizon 0.9B est le seul
      // modèle noté du gabarit des petits (LFM3 exige 0.40.13). Le Code prend la même note que les autres rôles.
      assert.equal(chosen[role], TINY_K2, `${role} avec ${ramGb} Go de RAM`)
    }
    // Étape 555 : avec Ollama 0.40.18, LFM3 1.7B (6, 1,7 Go chargé) entre dans le gabarit et passe devant K2 Horizon 0.9B
    // (3) — jamais le plus léger par défaut. Code compris : une seule note pour tous les rôles.
    const recent = await picks(0, ramGb, '0.40.18')
    for (const role of ['flash', 'medium', 'large', 'code']) assert.equal(recent[role], 'lfm3:1.7b', `${role} avec ${ramGb} Go de RAM, Ollama 0.40.18`)
  }
})

test('petite carte (1 à 2 Go) : Rapide prend la meilleure note, plus le plus léger des plus fiables aux questions', async () => {
  // Étape 332 : sur 2 Go, seule K2 Horizon 0.9B (0/48) tient ; le gabarit des petits est appliqué quand même.
  // Étape 471 : MiniCPM5-2B (2,4 Go chargé), le meilleur du gabarit des petits avec la mémoire réelle (voir plus haut).
  // Étape 533 : le meilleur du gabarit des petits notés par UGI (voir plus haut).
  // Étape 555 (Nanbeige 4.1 3B → K2 Horizon 0.9B) : le seul modèle noté du gabarit des petits avec Ollama 0.40.5 (voir
  // plus haut) ; sur 3 Go (2 Go utiles), il est aussi le seul modèle noté qui tient.
  for (const vramMib of [1024, 2048]) assert.equal((await picks(vramMib, 8)).flash, TINY_K2, `${vramMib} Mo`)
  assert.equal((await picks(3072, 16)).flash, TINY_K2)
})

test('le gabarit « deux fois le plus léger » ne sert QUE quand rien ne tient : une carte de 8 Go garde un modèle qui tient', async () => {
  // Étape 555 : notes d'exemple, et la vitesse d'exemple de K2 Horizon 3.7B (16,4 tokens/s, comme les anciens duels
  // d'exemple). Gabarit des petits = deux fois K2 Horizon 0.9B (1,7 Go chargé), soit 3,4 Go ; K2 Horizon 3.7B (5,8 Go
  // chargé) en sort mais tient dans les 7 Go utiles de la carte. (Entre 3,4 et 5 Go, le catalogue n'a plus aucun modèle :
  // l'ancienne carte de 6 Go ne montre plus rien.)
  const K2_SMALL = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
  const notes = scoresModule({ [TINY_K2]: 6, [K2_SMALL]: 20 })
  const { pickBestModelsFromBenchmark } = setup({ scores: REAL_SCORES, notes, vramMib: 8192, ramGb: 16, ollamaVersion: '0.40.5', speeds: new Map([[K2_SMALL, 16.4]]) })
  const chosen = await pickBestModelsFromBenchmark()
  // K2 Horizon 3.7B tient sur la carte : il est gardé, pas le gabarit des petits.
  assert.equal(chosen.models.flash, K2_SMALL)
  assert.equal(chosen.models.medium, K2_SMALL)
})

test('la machine de Léo (8 Go de VRAM, 63 Go de RAM) : modèles attendus', async () => {
  assert.deepEqual(await picks(8192, 63), {
    // Étape 340 : granite4.2:8b → qwen3.5:9b en Faible ; étape 348 : retour à granite4.2:8b (sa vitesse publiée est
    // passée de 47,1 à 97,3 tokens/s le 23/10/2026).
    // Étape 471 : avec la mémoire réelle à 16 384, granite4.2:8b et K2 Horizon 7B (8,3 Go chargés) ne tiennent plus.
    // Étape 533 : K2 Horizon 3.7B n'a pas de note UGI ; qwen3.5:4b, le mieux noté qui tient sur la carte.
    // Étape 555 (notes d'Artificial Analysis ; qwen3.5:4b n'est pas noté) : notés et tenant dans les 7 Go, K2 Horizon 0.9B
    // (3) et 3.7B (8). Faible (qwen3.5:4b → K2 Horizon 0.9B) : aucune vitesse mesurée, le mieux noté des « petits ».
    // Moyen (qwen3.5:4b → K2 Horizon 3.7B) : la meilleure note qui tient sur la carte.
    flash: TINY_K2,
    medium: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
    // Élevé (qwen3.8:27b → Nanbeige4.3-33B) : 7 + 47 Go de RAM permis, Nanbeige4.3-33B (20, 25,3 Go) passe devant
    // qwen3.8:27b (18) ; Inkling 2 Mini (20) exige Ollama 0.40.18.
    large: 'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M',
    // Vision : qwen3.8:27b (18), le mieux noté des modèles qui lisent une image et tiennent (gemma4:31b ne déborde pas).
    vision: 'qwen3.8:27b',
    // Code (qwen3.8:27b → Nanbeige4.3-33B) : la même note qu'Élevé (Intelligence Index, étape 555), le même choix.
    code: 'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M'
  })
})

test('étape 332 : sans carte graphique mais avec beaucoup de RAM, Élevé et Code gardent un vrai modèle (pas le gabarit des petits)', async () => {
  // Étape 555 : notes d'exemple sur les modèles encore au catalogue, même mécanique qu'à l'étape 533 — LFM3 dans le
  // gabarit des petits (deux fois 1,7 Go), north-mini-code-1.0 (19,7 Go chargé) qui tient dans les 24 Go de RAM utiles
  // (40 − 16), nemotron-3.5-lightning:30b (24,7 Go) mieux noté mais trop gros.
  const notes = scoresModule({ [TINY_K2]: 6, 'lfm3:1.7b': 10, 'north-mini-code-1.0': 27, 'nemotron-3.5-lightning:30b': 30 })
  const r = await setup({ scores: REAL_SCORES, notes, vramMib: 0, ramGb: 40, ollamaVersion: '0.40.18' }).pickBestModelsFromBenchmark()
  assert.equal(r.models.flash, 'lfm3:1.7b')
  assert.equal(r.models.large, 'north-mini-code-1.0')
  assert.equal(r.codeModel, 'north-mini-code-1.0')
})

// Étape 346 : « Retester la configuration » choisissait d'autres modèles quand la version d'Ollama n'était pas encore
// connue (démarrage en cours) — K2 Horizon 0.9B, écarté faute de version, changeait le gabarit des « petits ».
// Étape 555 : tous les petits modèles notés exigent une version (K2 0.40.4, LFM3 0.40.13). Une version inconnue
// n'écarte plus rien du CHOIX (Jaris installe la dernière ; tout téléchargement relit la version avant, étape 346) :
// même choix qu'avec une version récente — sinon gemma4:e4b (7,4 Go) pour tous les rôles d'un petit PC.
test('petite machine : même choix que la version d’Ollama soit connue ou pas encore', async () => {
  const pick = async (vramMib, ramGb, ollamaVersion) => {
    const { pickBestModelsFromBenchmark } = setup({ scores: REAL_SCORES, vramMib, ramGb, ollamaVersion })
    const r = await pickBestModelsFromBenchmark()
    return [r.models.flash, r.models.medium, r.models.large, r.visionModel, r.codeModel].join(' | ')
  }
  for (const [vramMib, ramGb] of [[0, 8], [0, 16], [1024, 16], [2048, 16], [3072, 16], [4096, 16]]) {
    assert.equal(await pick(vramMib, ramGb, null), await pick(vramMib, ramGb, '0.40.18'), `${vramMib / 1024} Go de carte, ${ramGb} Go de RAM`)
    assert.doesNotMatch(await pick(vramMib, ramGb, null), /gemma4:e4b \| gemma4:e4b/, `${vramMib / 1024} Go de carte : un petit modèle, pas gemma4:e4b partout`)
  }
  // Une version CONNUE trop ancienne écarte toujours ce qu'elle ne sait pas charger (étape 312) : LFM3 exige 0.40.13.
  assert.doesNotMatch(await pick(0, 8, '0.40.5'), /lfm3:1\.7b/)
  assert.match(await pick(0, 8, null), /lfm3:1\.7b/)
})
