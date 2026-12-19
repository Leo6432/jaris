#!/usr/bin/env node
/**
 * Étape 590 — banc de mesure du mode Code : le vrai agent de Jaris fait chaque tâche de tasks.mjs sur un vrai Ollama,
 * puis les tests cachés la notent. Sert à comparer deux versions du harness (avant / après un changement) avec le
 * même modèle : ne JAMAIS annoncer un gain qui n'a pas été mesuré ici.
 *
 *   node scripts/code-bench/run.mjs --host 127.0.0.1:11436 --model qwen3.5:4b --label avant
 *   Options : --tasks a,b,c (défaut : toutes) ; --think off|low|medium|high (défaut : off) ; --timeout <s par tâche,
 *   défaut 1500> ; --out <dossier des résultats, défaut : dossier temporaire> ; --rounds <n, défaut 1>.
 *
 * Un Ollama de mesure ne doit pas rester sur le port 11434 pendant `npm test` (CLAUDE.md) : prendre un autre port.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { TASKS } from './tasks.mjs'
import { grade, materialize } from './lib.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? fallback : args[index + 1]
}
const host = option('host', '127.0.0.1:11436')
const model = option('model', 'qwen3.5:4b')
const label = option('label', 'essai')
const think = option('think', 'off')
const timeoutS = Number(option('timeout', '1500'))
const rounds = Number(option('rounds', '1'))
const names = option('tasks', '') ? option('tasks', '').split(',') : Object.keys(TASKS)
const out = option('out', join(tmpdir(), `jaris-code-bench-${label}-${Date.now()}`))
for (const name of names) if (!TASKS[name]) throw new Error(`Tâche inconnue : ${name}`)

mkdirSync(out, { recursive: true })
const bundle = join(out, 'agent.cjs')
await build({
  entryPoints: [join(here, 'agent.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: bundle,
  alias: { electron: join(here, 'electron-stub.cjs') },
  logLevel: 'error'
})

function runAgent(dir, promptFile, logFile) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bundle, dir, promptFile, model, think], {
      env: { ...process.env, JARIS_OLLAMA_HOST: host },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    const keep = (chunk) => {
      output += chunk
      appendFileSync(logFile, chunk)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutS * 1000)
    child.on('close', (code) => {
      clearTimeout(timer)
      const line = /^RESULT (.+)$/m.exec(output)
      resolve({ exit: code, ...(line ? JSON.parse(line[1]) : { timedOut: code === null }) })
    })
  })
}

const results = []
const resultsFile = join(out, 'results.jsonl')
console.log(`Banc « ${label} » : ${names.length} tâche(s) × ${rounds} manche(s), modèle ${model} (réflexion : ${think}), Ollama ${host}\nRésultats : ${out}`)
for (let round = 1; round <= rounds; round += 1) {
  for (const name of names) {
    const task = TASKS[name]
    const dir = join(out, `r${round}-${name}`)
    materialize(task, dir)
    const promptFile = join(out, `r${round}-${name}.prompt.txt`)
    writeFileSync(promptFile, task.prompt)
    const started = Date.now()
    const run = await runAgent(dir, promptFile, join(out, `r${round}-${name}.log`))
    const seconds = Math.round((Date.now() - started) / 1000)
    const { solved } = await grade(task, dir)
    const result = { label, round, task: name, solved, seconds, ...run }
    results.push(result)
    appendFileSync(resultsFile, JSON.stringify(result) + '\n')
    console.log(`${solved ? '✓' : '✗'} ${name.padEnd(12)} ${String(seconds).padStart(5)} s  ${run.calls ?? '?'} tours, ${run.commands ?? '?'} commande(s)${run.limitReached ? ' (interrompu)' : ''}${run.timedOut ? ' (temps dépassé)' : ''}`)
  }
}
const solved = results.filter((r) => r.solved).length
const total = results.reduce((sum, r) => sum + r.seconds, 0)
console.log(`\n${label} : ${solved}/${results.length} réussies, ${total} s au total (${Math.round(total / results.length)} s par tâche)`)
