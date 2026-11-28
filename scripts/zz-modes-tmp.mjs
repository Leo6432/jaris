import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'
import { loadTsModule } from './load-ts-module.mjs'
const nodeRequire = createRequire(import.meta.url)
const duel = loadTsModule('shared/duel.ts')
const speeds = loadTsModule('shared/publishedSpeeds.ts')
const local = loadTsModule('shared/localSpeed.ts')
const raw = JSON.parse(readFileSync('scripts/shared-duel-votes.json', 'utf8'))
const votes = Array.isArray(raw) ? raw : raw.votes
const source = ts.transpileModule(readFileSync('electron/services/hardwareScan.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const UGI = readFileSync('scripts/ugi-scores.md', 'utf8')
const measured = { 'qwen3:1.7b': 155.2, 'qwen3.5:4b': 65.1, 'qwen3.5:9b': 33, 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 29 }
function setup(ramGb) {
  const exec = (_c, o, cb) => (typeof o === 'function' ? o : cb)(null, '', '')
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, 8176\n`, stderr: '' })
  const modules = {
    child_process: { exec },
    fs: { readFileSync: (p) => { if (String(p).includes('ugi-scores.md')) return UGI; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) } },
    '../paths': { resourcesRoot: () => '/fake' }, './dataLocation': { getDataRoot: () => '/fake' },
    './systemResources': { RESOURCE_SAFETY_MARGIN_GB: 4, detectRamGb: () => ramGb },
    './ollama': { getModelInfo: async () => null, getInstalledModelSizeBytes: async () => null, listInstalledModels: async () => [] }
  }
  const e = {}
  vm.runInNewContext(source, { exports: e, module: { exports: e }, require: withI18n((n) => modules[n] ?? nodeRequire(n)) })
  e.setOllamaVersionSource(() => '0.40.18')
  e.setDuelStrengthSource((pool) => duel.rankDuels(votes.filter((v) => duel.inDuelPool(v.category, pool))))
  e.setDuelProbability((pool, c, i) => duel.switchProbability(votes.filter((v) => duel.inDuelPool(v.category, pool)), c, i))
  e.setLocalSpeedResolver((m) => local.resolveSpeed(m, process.env.NOSPEED ? {} : measured, { speeds: speeds.PUBLISHED_SPEEDS, vramGb: speeds.PUBLISHED_SPEED_REFERENCE.vramGb }))
  return e
}
for (const mode of ['fast', 'balanced', 'models']) {
  const r = await setup(15.9).getMyModelPicks({ name: 'L', memoryMode: mode, models: { flash: 'qwen3:1.7b', medium: 'qwen3.5:4b', large: 'qwen3.5:4b' }, codeModel: 'qwen3.5:4b', visionModel: 'qwen3.5:4b' })
  console.log(mode, JSON.stringify(Object.fromEntries(Object.entries(r.upgrades ?? {}).map(([k, v]) => [k, v.model]))))
}
