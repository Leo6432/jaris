/**
 * Étape 590 — le vrai agent du mode Code (repoAgent + createModelStepRunner), piloté hors de l'application sur un
 * dossier, avec les mêmes réglages que folderSession.ts : c'est ce que le banc de mesure fait travailler. Empaqueté
 * par run.mjs (esbuild, « electron » remplacé par un faux module). Les commandes sont toutes autorisées (personne
 * n'est là pour cliquer « Autoriser »).
 */
import { readFileSync } from 'node:fs'
import { runRepoAgent } from '../../electron/services/repoAgent'
import { createModelStepRunner } from '../../electron/services/codeGenerator'
import { historyBudgetChars } from '../../electron/services/githubSession'
import { folderDeps, listFolderFiles, openFolder } from '../../electron/services/localFolder'
import { commandShell, runCommand } from '../../electron/services/codeWorkspace'
import { mergeSkills } from '../../shared/codeSkills'

const [dir, promptFile, model, think] = process.argv.slice(2)
const NUM_CTX = 32768
const started = Date.now()
const log = (line: string): void => console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${line}`)

async function main(): Promise<void> {
  const session = await openFolder(dir)
  const deps = folderDeps(session, 'tâche')
  let calls = 0
  let commands = 0
  const run = createModelStepRunner({
    model,
    think: think === 'off' ? false : (think as never),
    modelMaxContext: NUM_CTX,
    minNumCtx: NUM_CTX,
    steps: { index: 0, count: 0 },
    onStatus: (message) => log(`statut : ${message}`),
    onProgress: () => {}
  })
  const outcome = await runRepoAgent(readFileSync(promptFile, 'utf8'), {
    ...deps,
    location: 'folder',
    pendingSummary: () => [...session.originals.keys()].map((path) => `- modifié : ${path}`),
    chat: async (messages, onDelta) => {
      calls += 1
      const reply = await run('banc', messages, 8000, undefined, onDelta)
      // Ce que le modèle a écrit, tel quel : c'est ce qui permet de comprendre un échec (action illisible, annonce
      // sans action…) au lieu de le deviner.
      log(`modèle (tour ${calls}) :\n${(reply.content ?? '').slice(0, 2500)}\n---`)
      return reply
    },
    onStatus: (message) => log(`statut : ${message}`),
    onActivity: (activity) => log(`action : ${activity.kind} ${activity.path}${activity.exitCode !== undefined ? ` -> ${activity.exitCode}` : ''}`),
    maxHistoryChars: historyBudgetChars(NUM_CTX),
    // Les fiches fournies avec Jaris (pas celles d'un utilisateur) ; JARIS_BENCH_SKILLS=0 pour mesurer sans.
    skills: process.env.JARIS_BENCH_SKILLS === '0' ? [] : mergeSkills([]),
    commandShell: commandShell('').label,
    runCommand: async (command) => {
      commands += 1
      await deps.flush()
      const result = await runCommand(command, session.root, { idleMs: 120_000 })
      session.paths = await listFolderFiles(session.root)
      return result
    }
  })
  await deps.flush()
  log(`fin : ${outcome.limitReached ? 'INTERROMPU' : 'terminé'} — ${outcome.summary.slice(0, 300).replace(/\n/g, ' ')}`)
  console.log(`RESULT ${JSON.stringify({ calls, commands, seconds: Math.round((Date.now() - started) / 1000), limitReached: outcome.limitReached })}`)
}

main().catch((err) => {
  console.error('ERREUR', err?.stack ?? err)
  process.exit(1)
})
