import assert from 'node:assert/strict'
import { REAL_UGI_FILE, ugiTable } from './verified-scores-for-tests.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 533 (Léo : « on utilise UGI plus les duels, et quand on va avoir assez de duels on va faire full duels ») : la
 * note de départ de chaque modèle est sa note UGI (scripts/ugi-scores.md) ; les duels la corrigent. Un modèle que UGI ne
 * note pas n'est choisi que sur preuve des duels (au moins 5 duels, plus de 95 % de chances d'être meilleur que le choix).
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const duel = loadTsModule('shared/duel.ts')

function setup({ ugi = REAL_UGI_FILE, vramMib = 8 * 1024, ramGb = 32, votes = null } = {}) {
  const exec = (_cmd, opts, cb) => (typeof opts === 'function' ? opts : cb)(null, `Fake GPU, ${vramMib}\n`, '')
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('ugi-scores.md') && ugi !== null) return ugi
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
  exports.setOllamaVersionSource(() => '0.40.18')
  if (votes) {
    exports.setDuelStrengthSource((pool) => duel.rankDuels(votes.filter((v) => duel.inDuelPool(v.category, pool))))
    exports.setDuelProbability((pool, c, i) => duel.switchProbability(votes.filter((v) => duel.inDuelPool(v.category, pool)), c, i))
  }
  return exports
}

let nextId = 0
const wins = (n, winner, loser, category) =>
  Array.from({ length: n }, () => ({ id: `v${nextId++}`, category, at: nextId, sessionId: 's', modelA: winner, modelB: loser, outcome: 'a', prompt: '' }))

test('étape 533 : les notes UGI du dépôt — 30 modèles de Jaris, chacun avec la ligne UGI d’où vient sa note', () => {
  const m = setup()
  const scores = m.parseUgiScores()
  assert.equal(scores.size, 30)
  const jaris = new Set(m.getAllCandidateModelIds())
  for (const [model, value] of scores) {
    assert.ok(jaris.has(model), `${model} n’est pas un modèle de Jaris`)
    assert.ok(value > 0 && value < 100, `${model} : ${value}`)
  }
  assert.equal(scores.get('gemma4:31b'), 38.91)
  assert.equal(scores.get('qwen3-vl:8b'), 20.65, 'la version Thinking, celle du tag Ollama')
  assert.equal(scores.has('granite4.2:8b'), false, 'UGI ne note pas Granite 4.2')
  // Chaque ligne dit quelle ligne d'UGI a été recopiée (vérifiable dans le fichier d'UGI).
  for (const line of REAL_UGI_FILE.split(/\r?\n/).filter((l) => /^\| [^|-]+ \| [\d.]+ \|/.test(l))) assert.match(line, /\| [\d.]+ \| \S.*\S \|$/, line)
})

test('étape 533 : la source est citée (licence Apache 2.0) avec la même date que le fichier ; le fichier est livré', () => {
  const sourceTs = readFileSync(new URL('../shared/ugiSource.ts', import.meta.url), 'utf8')
  const date = sourceTs.match(/UGI_SNAPSHOT_DATE = '(\d{4})-(\d{2})-(\d{2})'/)
  assert.ok(date)
  assert.ok(REAL_UGI_FILE.includes(`version du ${date[3]}/${date[2]}/${date[1]}`), 'même date que scripts/ugi-scores.md')
  const url = sourceTs.match(/UGI_LEADERBOARD_URL = '([^']+)'/)[1]
  assert.ok(REAL_UGI_FILE.includes(url))
  assert.match(REAL_UGI_FILE, /Licence\*\* : Apache-2\.0/)
  assert.match(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'), /^\s+- ugi-scores\.md\r?$/m)
  // Affichée sous « Mes modèles » et sous le Classement (licence : citer la source).
  for (const file of ['MyModelPicks.tsx', 'AllModelsOverview.tsx']) {
    assert.match(readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8'), /<UgiSource \/>/, file)
  }
})

test('étape 533 : un modèle sans note UGI n’est jamais choisi sans preuve des duels', async () => {
  // Seul qwen3.5:4b est noté ; sur 24 Go, des modèles bien plus gros (Granite 4.2 30B…) tiennent mais n'ont pas de note.
  const picks = await setup({ ugi: ugiTable({ 'qwen3.5:4b': 20 }), vramMib: 24 * 1024, ramGb: 64 }).pickBestModelsFromBenchmark()
  assert.deepEqual([picks.models.flash, picks.models.medium, picks.models.large, picks.codeModel, picks.visionModel], Array(5).fill('qwen3.5:4b'))
})

test('étape 533 : prouvé meilleur que le choix par ses duels (5 duels, plus de 95 %), un modèle sans note UGI est pris', async () => {
  const ugi = ugiTable({ 'qwen3.5:4b': 20 })
  const pick = async (votes) => (await setup({ ugi, vramMib: 24 * 1024, ramGb: 64, votes }).pickBestModelsFromBenchmark()).models.medium
  assert.equal(await pick(wins(4, 'granite4.2:8b', 'qwen3.5:4b', 'agent')), 'qwen3.5:4b', '4 duels : pas assez')
  assert.equal(await pick([...wins(6, 'granite4.2:8b', 'qwen3.5:4b', 'agent'), ...wins(5, 'qwen3.5:4b', 'granite4.2:8b', 'agent')]), 'qwen3.5:4b', 'pas nettement meilleur')
  assert.equal(await pick(wins(8, 'granite4.2:8b', 'qwen3.5:4b', 'agent')), 'granite4.2:8b', 'prouvé : il passe devant')
  // Des duels d'une autre catégorie ne prouvent rien pour Moyen (Code ≠ Discussion + Agentique).
  assert.equal(await pick(wins(8, 'granite4.2:8b', 'qwen3.5:4b', 'code')), 'qwen3.5:4b')
})

test('étape 533 : note = force aux duels × note UGI, et sans fichier de notes, aucune note inventée', async () => {
  const m = setup({ ugi: ugiTable({ 'qwen3.5:27b': 30, 'qwen3.8:27b': 25 }), vramMib: 24 * 1024, ramGb: 64 })
  assert.equal((await m.pickBestModelsFromBenchmark()).models.large, 'qwen3.5:27b', 'sans vote : la meilleure note UGI')
  const voted = setup({ ugi: ugiTable({ 'qwen3.5:27b': 30, 'qwen3.8:27b': 25 }), vramMib: 24 * 1024, ramGb: 64, votes: wins(8, 'qwen3.8:27b', 'qwen3.5:27b', 'conversation') })
  const picks = await voted.getMyModelPicks(null)
  assert.equal(picks.large.model, 'qwen3.8:27b', 'ses duels le font passer devant')
  assert.ok(Math.abs(picks.large.note.total - picks.large.note.base.value * 25) < 1e-9)
  const empty = setup({ ugi: null })
  assert.equal(empty.parseUgiScores().size, 0)
  const overview = await empty.getModelOverview()
  assert.ok(overview.entries.every((e) => e.ugi === null), 'fichier illisible : « — » partout, jamais un chiffre')
})
