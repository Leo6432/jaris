import assert from 'node:assert/strict'
import { REAL_UGI_FILE, SCORES_WITHOUT_REMEASURE } from './verified-scores-for-tests.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Étape 329, Léo : « il y a pas écrit le score Terminal-Bench, et ça utilise combien de pourcentage, Artificial
 * Analysis combien, appel d'outils… ». getMyModelPicks joint à chaque rôle le calcul de sa note (noteBreakdown,
 * hardwareScan.ts) : la mesure de départ et la part que garde chaque mesure. Ce fichier vérifie, sur les VRAIS
 * scores du dépôt, que ce calcul affiché est bien celui qui choisit les modèles — jamais un second calcul refait à
 * côté, qui pourrait un jour montrer autre chose que ce que Jaris a réellement fait.
 * Étape 533 : la note = force aux duels × note UGI (scripts/ugi-scores.md) ; nos scores ne comptent plus.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
// Étape 531 : sans les 54 modèles « à remesurer » (voir verified-scores-for-tests.mjs).
const REAL_SCORES = SCORES_WITHOUT_REMEASURE

function setup({ vramMib, ramGb = 32 } = {}) {
  // Marque [util.promisify.custom] indispensable (voir test-hardwarescan-tiebreak.mjs).
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, `Fake GPU, ${vramMib}\n`, '')
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('verified-tool-scores.md')) return REAL_SCORES
        if (String(path).includes('ugi-scores.md')) return REAL_UGI_FILE
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      }
    },
    '../paths': { resourcesRoot: () => '/fake/resources' },
    './dataLocation': { getDataRoot: () => '/fake/data' },
    './systemResources': { RESOURCE_SAFETY_MARGIN_GB: 16, detectRamGb: () => ramGb },
    './ollama': { getModelInfo: async () => null, getInstalledModelSizeBytes: async () => null, listInstalledModels: async () => [] }
  }
  const exports = {}
  vm.runInNewContext(source, { exports, module: { exports }, require: withI18n((name) => modules[name] ?? nodeRequire(name)) })
  return exports
}

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message} : ${actual} au lieu de ${expected}`)
const ROLES = ['flash', 'medium', 'large', 'vision', 'code']
/** Le produit des parts affichées, tel que l'écran l'écrit (« Note = UGI × duels »). */
const product = (note) => note.base.value * note.ugi
const realUgi = (model) => Number(REAL_UGI_FILE.match(new RegExp(`^\\| ${model.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')} \\| ([\\d.]+) \\|`, 'm'))?.[1])

test('machine de Léo (8 Go, 32 Go) : chaque mesure du calcul vient de la bonne source, et le produit fait la note', async () => {
  // Sans vote de duel, tous les rôles partent de 0 point (force 1) : seule la note UGI les sépare (étape 533).
  const picks = await setup({ vramMib: 8 * 1024 }).getMyModelPicks(null)
  const large = picks.large
  assert.equal(large.model, 'muse-glimmer:30b', 'la meilleure note UGI qui tient en débordant sur la RAM')
  assert.deepEqual(JSON.parse(JSON.stringify(large.note.base)), { kind: 'duel', value: 1, duels: 0, points: 0 })
  close(large.note.ugi, realUgi('muse-glimmer:30b'), 'la note UGI du vrai fichier')
  for (const key of ['toolsShare', 'chain', 'demandsShare', 'demandsEstimated', 'omniscienceShare']) assert.equal(key in large.note, false, key)
  for (const role of ['code', 'vision']) assert.deepEqual([picks[role].note.base.kind, picks[role].note.base.value], ['duel', 1], role)
  for (const role of ROLES) close(picks[role].note.total, product(picks[role].note), `${role} : le produit des parts affichées`)
})

test('le calcul affiché classe les modèles comme le choix réel : aucun modèle qui tient sur la carte ne bat Élevé', async () => {
  // Élevé : la meilleure note parmi TOUS les modèles qui tiennent (bestNote), rien d'autre ne départage. Tout modèle
  // qui tient entièrement sur la carte tient aussi pour Élevé : aucun ne doit avoir une meilleure note AFFICHÉE.
  for (const [vram, ram] of [[8, 32], [12, 32], [24, 64]]) {
    const m = setup({ vramMib: vram * 1024, ramGb: ram })
    m.setOllamaVersionSource(() => '0.40.5')
    const winner = (await m.getMyModelPicks(null)).large
    const onCard = (await m.getModelOverview()).entries.filter((entry) => entry.vramGb <= vram - 1 && entry.ugi !== null)
    assert.ok(onCard.length >= 5, `${vram} Go : trop peu de modèles comparés (${onCard.length}) pour que le test serve`)
    for (const entry of onCard) {
      const other = m.noteBreakdown(entry.model, 'conversation', 'actions')
      assert.ok(winner.note.total >= other.total - 1e-9, `${vram} Go : ${entry.model} (${other.total}) bat ${winner.model} (${winner.note.total})`)
    }
  }
})

test('cas sans note : un modèle que UGI ne note pas n’a pas de note — jamais un zéro', () => {
  const { noteBreakdown } = setup({ vramMib: 8 * 1024 })
  const unnoted = noteBreakdown('granite4.2:8b', 'conversation')
  assert.equal(unnoted.ugi, null)
  assert.equal(unnoted.total, null, 'pas de note (choisi seulement sur preuve des duels), pas 0')
  assert.deepEqual([unnoted.base.kind, unnoted.base.value], ['duel', 1], '0 point de duel, force 1')
  close(noteBreakdown('qwen3.5:9b', 'vision').total, realUgi('qwen3.5:9b'), 'force 1 × note UGI')
})

test('une seule formule : la note du choix (noteOf) et celle du calcul affiché passent par modelNote', () => {
  const file = readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8')
  assert.match(file, /const noteOf = \(c: Scored\): number => modelNote\(c\.strength, c\.ugi\) \?\? 0/)
  assert.match(file, /return \{ base, ugi, total: modelNote\(strength, ugi\) \}/)
  assert.equal((file.match(/strength \* ugi/g) ?? []).length, 1, 'la formule n’est écrite qu’une fois')
})

test('étape 498 : « Tous les modèles » ne montre plus ni Omniscience ni Terminal-Bench (Artificial Analysis retiré)', async () => {
  const overview = await setup({ vramMib: 8 * 1024 }).getModelOverview()
  for (const entry of overview.entries) {
    assert.equal('omniscience' in entry, false, entry.model)
    assert.equal('terminalBench' in entry, false, entry.model)
  }
})

test('étape 331 : chaque modèle de Jaris a sa version compressée, et « Tous les modèles » l\'affiche', async () => {
  const m = setup({ vramMib: 8 * 1024 })
  const overview = await m.getModelOverview()
  const byModel = new Map(overview.entries.map((entry) => [entry.model, entry]))
  // Un modèle ajouté plus tard sans sa version ferait échouer ce test, au lieu d'afficher un badge vide.
  for (const model of m.getAllCandidateModelIds()) {
    assert.match(m.MODEL_QUANTIZATION[model] ?? '', /^(Q4_K_M|Q8_0|MXFP4|IQ4_NL)$/, `${model} : version manquante`)
    assert.equal(byModel.get(model)?.quantization, m.MODEL_QUANTIZATION[model], `${model} : version absente de l'écran`)
  }
  // Relevé du registre le 19/10/2026 : les seules exceptions au Q4_K_M.
  assert.equal(m.MODEL_QUANTIZATION['qwen3.5:0.8b'], 'Q8_0')
  assert.equal(m.MODEL_QUANTIZATION['qwen3.5:2b'], 'Q8_0')
  assert.equal(m.MODEL_QUANTIZATION['gpt-oss:20b'], 'MXFP4')
  assert.equal(m.MODEL_QUANTIZATION['hf.co/bartowski/ai9stars_G9v3-3B-GGUF'], 'Q4_K_M')
  // Étape 521 : le seul tag PC d'Inkling 2 Mini (configuration du registre : file_type IQ4_NL).
  assert.equal(m.MODEL_QUANTIZATION['inkling-2-mini:26b-a5b-iq4_NL'], 'IQ4_NL')
})
