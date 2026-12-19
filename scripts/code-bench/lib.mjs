import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Écrit des fichiers (chemins « a/b.js » de la tâche) dans un dossier. */
export function writeFiles(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, ...path.split('/'))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

/** Le dépôt de départ d'une tâche, dans un dossier vide. */
export function materialize(task, dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeFiles(dir, task.files)
}

/**
 * La note : les tests CACHÉS remplacent le dossier test/ du dépôt (ceux que le modèle a pu écrire ou affaiblir ne
 * comptent pas), puis `node --test`. Réussi = code de retour 0.
 */
export function grade(task, dir, timeoutMs = 60_000) {
  rmSync(join(dir, 'test'), { recursive: true, force: true })
  writeFiles(dir, task.hidden)
  return new Promise((resolve) => {
    // Lancé depuis un test (`node --test`), NODE_TEST_CONTEXT ferait répondre « réussi » à l'enfant quoi qu'il arrive.
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--test'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ solved: code === 0, output })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ solved: false, output: String(err) })
    })
  })
}
