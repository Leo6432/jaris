#!/usr/bin/env node
/**
 * Étape 606 : banc de mesure du Chat et du Vocal, pour comparer deux versions des consignes et des outils AVEC LE MÊME
 * MODÈLE (comme scripts/code-bench pour le mode Code). Les demandes complètes de benchmark-scenarios.mjs sont jouées par
 * un vrai Ollama, avec des outils simulés, dans la copie vérifiée de la boucle de Jaris.
 *
 *   node scripts/chat-bench/run.mjs --host http://127.0.0.1:11777 --model lfm3:1.7b --out avant.jsonl
 *
 * `--scripts <dossier>` : la version à mesurer (par défaut celle du dépôt) — copier `scripts/*.mjs` avant un changement
 * donne la version « avant ». `--only id1,id2` : quelques demandes. `--think` : laisser le modèle réfléchir (très long sans
 * carte graphique). Un fichier déjà commencé est continué : une demande déjà jouée n'est pas rejouée.
 * Ne pas lancer pendant `npm test` (mémoire et processeur partagés : la mesure et les tests en souffrent).
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]?.startsWith('--') ? 'true' : all[i + 1] ?? 'true']] : pairs), [])
)
if (!args.model) {
  console.error('Il manque --model')
  process.exit(1)
}
const host = (args.host ?? 'http://127.0.0.1:11777').replace(/\/$/, '')
const scripts = resolve(args.scripts ?? fileURLToPath(new URL('..', import.meta.url)))
const { TOOLS } = await import(pathToFileURL(resolve(scripts, 'benchmark-cases.mjs')).href)
const { SCENARIO_RUNS, runScenario, scenarioSeed } = await import(pathToFileURL(resolve(scripts, 'benchmark-scenarios.mjs')).href)
const only = args.only ? new Set(args.only.split(',')) : null
const out = args.out ? resolve(args.out) : null
const passes = Number(args.passes ?? 2)
const TIMEOUT_MS = Number(args.timeout ?? 300) * 1000

const done = new Map()
if (out && existsSync(out)) {
  for (const line of readFileSync(out, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line)
    done.set(`${row.id}/${row.pass}`, row)
  }
}

async function chat(messages, seed, tools) {
  const res = await fetch(`${host}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      model: args.model,
      messages,
      tools: tools ? TOOLS : undefined,
      stream: false,
      think: args.think === 'true',
      options: { seed, num_ctx: Number(args.ctx ?? 16384), num_predict: args.think ? 4096 : 700 }
    })
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`Ollama ${res.status} : ${data.error}`)
  return data
}

const rows = []
for (const { scenario, index, pass, variant } of SCENARIO_RUNS) {
  if (pass > passes || (only && !only.has(scenario.id))) continue
  const known = done.get(`${scenario.id}/${pass}`)
  if (known) {
    rows.push(known)
    continue
  }
  const seed = scenarioSeed(pass, index)
  let row
  try {
    const run = await runScenario(scenario, (messages, opts) => chat(messages, seed, opts?.tools !== false), { variant })
    row = {
      ok: run.ok,
      reason: run.reason,
      s: Math.round(run.wallMs / 1000),
      readS: +(run.modelCalls.reduce((sum, c) => sum + (c.meta.prompt_eval_duration ?? 0), 0) / 1e9).toFixed(1),
      modelCalls: run.modelCalls.length,
      nudges: run.turns.flatMap((turn) => turn.nudges),
      calls: run.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`),
      replies: run.turns.map((turn) => turn.reply)
    }
  } catch (err) {
    row = { ok: false, reason: `erreur : ${err instanceof Error ? err.message : String(err)}`, error: true }
  }
  row = { id: scenario.id, pass, ...row }
  rows.push(row)
  if (out) appendFileSync(out, `${JSON.stringify(row)}\n`)
  console.log(`${row.ok ? '✓' : '✗'} ${scenario.id} (${pass}) ${row.s ?? '?'} s${row.ok ? '' : ` — ${String(row.reason).slice(0, 160)}`}`)
}
const passed = rows.filter((row) => row.ok).length
const total = (key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)
console.log(`\n${args.model} : ${passed}/${rows.length} — ${total('s')} s au total, dont ${total('readS').toFixed(0)} s à lire les demandes ; ${total('modelCalls')} appels au modèle`)
