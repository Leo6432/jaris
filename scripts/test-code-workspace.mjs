import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import * as fs from 'node:fs'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import * as os from 'node:os'
import * as nodePath from 'node:path'
import test from 'node:test'
import * as zlib from 'node:zlib'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 562 : la copie de travail d'un dépôt (archive GitHub + changements préparés) et les commandes que l'agent y
 * lance, avec l'accord de Léo (codeWorkspace.ts). Vraie archive tar construite ici, vrais fichiers, vrais processus.
 */
const workspace = loadTsModule('electron/services/codeWorkspace.ts', {
  child_process: childProcess,
  'fs/promises': fsPromises,
  os,
  path: nodePath,
  zlib,
  fs
})

/** Une archive tar comme celle de GitHub : un dossier de tête, des en-têtes pax pour les chemins longs. */
function tarEntry(name, body = '', type = '0') {
  const data = Buffer.from(body)
  const header = Buffer.alloc(512)
  header.write(name.slice(0, 100), 0)
  header.write('0000644\0', 100)
  header.write('0000000\0', 108)
  header.write('0000000\0', 116)
  header.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
  header.write('00000000000\0', 136)
  header.write('        ', 148)
  header.write(type, 156)
  header.write('ustar\0', 257)
  header.write('00', 263)
  let sum = 0
  for (const byte of header) sum += byte
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return Buffer.concat([header, data, Buffer.alloc(Math.ceil(data.length / 512) * 512 - data.length)])
}
function paxPath(path) {
  const record = (text) => {
    let length = text.length + 3
    while (`${length} ${text}\n`.length !== length) length += 1
    return `${length} ${text}\n`
  }
  return tarEntry('PaxHeader', record(`path=${path}`), 'x')
}
const longName = `leo-projet-abc/${'dossier/'.repeat(14)}fichier.txt`
const archive = Buffer.concat([
  tarEntry('pax_global_header', '52 comment=abc\n', 'g'),
  tarEntry('leo-projet-abc/', '', '5'),
  tarEntry('leo-projet-abc/index.html', '<h1>Salut</h1>\n'),
  tarEntry('leo-projet-abc/src/', '', '5'),
  tarEntry('leo-projet-abc/src/jeu.js', 'let score = 0\n'),
  paxPath(longName),
  tarEntry('ignored-short-name', 'long'),
  tarEntry('leo-projet-abc/lien', '', '2'),
  tarEntry('leo-projet-abc/../evil.txt', 'nope'),
  Buffer.alloc(1024)
])

/**
 * Windows garde le dossier d'un programme arrêté « occupé » un instant de plus (EBUSY à la CI, rmSync ne réessaie pas ce
 * cas) : réessayé, et jamais une erreur de ménage à la place du vrai résultat du test.
 */
async function cleanUp(dir) {
  for (let i = 0; i < 25; i++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
}

test('parseTar : fichiers, dossiers, chemin long (pax), lien gardé comme « autre »', () => {
  const entries = workspace.parseTar(archive)
  const files = entries.filter((entry) => entry.type === 'file').map((entry) => entry.path)
  assert.ok(files.includes('leo-projet-abc/index.html'))
  assert.ok(files.includes('leo-projet-abc/src/jeu.js'))
  assert.ok(files.includes(longName), 'le chemin long (en-tête pax) est perdu')
  assert.equal(entries.find((entry) => entry.path === longName).data.toString(), 'long')
  assert.equal(entries.find((entry) => entry.path === 'leo-projet-abc/lien').type, 'other')
})

test('workspacePath : sans le dossier de tête ; jamais hors de la copie, jamais dans .git', () => {
  assert.equal(workspace.workspacePath('leo-projet-abc/src/jeu.js'), 'src/jeu.js')
  assert.equal(workspace.workspacePath('leo-projet-abc/../evil.txt'), null)
  assert.equal(workspace.workspacePath('leo-projet-abc/.git/config'), null)
  assert.equal(workspace.workspacePath('leo-projet-abc/C:/Windows/x'), null)
  assert.equal(workspace.workspacePath('leo-projet-abc/'), null)
})

test('extractRepoArchive puis syncWorkspaceFiles : la copie = archive + changements préparés ; les liens ne sont pas recréés', async () => {
  const dir = mkdtempSync(nodePath.join(os.tmpdir(), 'jaris-ws-'))
  try {
    const count = await workspace.extractRepoArchive(zlib.gzipSync(archive), dir)
    assert.equal(count, 3)
    assert.equal(readFileSync(nodePath.join(dir, 'index.html'), 'utf8'), '<h1>Salut</h1>\n')
    assert.ok(!existsSync(nodePath.join(dir, 'lien')))
    assert.ok(!existsSync(nodePath.join(nodePath.dirname(dir), 'evil.txt')))
    await workspace.syncWorkspaceFiles(dir, new Map([['src/jeu.js', 'let score = 10\n'], ['index.html', undefined], ['docs/nouveau.md', '# Nouveau\n']]))
    assert.equal(readFileSync(nodePath.join(dir, 'src', 'jeu.js'), 'utf8'), 'let score = 10\n')
    assert.ok(!existsSync(nodePath.join(dir, 'index.html')))
    assert.equal(readFileSync(nodePath.join(dir, 'docs', 'nouveau.md'), 'utf8'), '# Nouveau\n')
    await workspace.writeWorkspaceMarker(dir, 'abc', 'main')
    assert.deepEqual(await workspace.readWorkspaceMarker(dir), { commit: 'abc', branch: 'main' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sortie bornée (début et fin), sans codes de couleur ; environnement sans secrets', () => {
  const long = `${'a'.repeat(9000)}MILIEU${'z'.repeat(9000)}`
  const bounded = workspace.boundOutput(`\u001b[31m${long}\u001b[0m\r\n`)
  assert.ok(bounded.startsWith('a'.repeat(100)))
  assert.ok(bounded.trimEnd().endsWith('z'.repeat(100)))
  assert.match(bounded, /\[… \d+ caractères coupés au milieu …\]/)
  assert.doesNotMatch(bounded, /\u001b|MILIEU/)
  const env = workspace.commandEnv({ PATH: '/bin', GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'y', MY_SECRET: 'z', HOME: '/h' })
  assert.equal(env.PATH, '/bin')
  assert.equal(env.HOME, '/h')
  assert.equal(env.GITHUB_TOKEN, undefined)
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.MY_SECRET, undefined)
  assert.equal(env.CI, '1')
})

test('commandShell : PowerShell (sortie UTF-8) sous Windows, sh ailleurs ; la commande reste UN argument', () => {
  const win = workspace.commandShell('npm test', 'win32')
  assert.equal(win.file, 'powershell.exe')
  // Étape 562 (CI Windows) : le vrai code de retour du programme, pas le 1 que PowerShell rend par défaut.
  assert.equal(win.args.at(-1), '[Console]::OutputEncoding = [Text.Encoding]::UTF8\nnpm test\n$jarisOk = $?\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nif (-not $jarisOk) { exit 1 }')
  assert.equal(win.label, 'PowerShell')
  const unix = workspace.commandShell('npm test', 'linux')
  assert.deepEqual([unix.file, ...unix.args], ['/bin/sh', '-c', 'npm test'])
})

test('runCommand : sortie et code de retour ; arrêtée faute de signe de vie ; « Arrêter » l’interrompt', async () => {
  const cwd = mkdtempSync(nodePath.join(os.tmpdir(), 'jaris-run-'))
  try {
    const ok = await workspace.runCommand('node -e "console.log(\'bonjour\'); console.error(\'attention\')"', cwd)
    assert.equal(ok.exitCode, 0)
    assert.match(ok.output, /bonjour/)
    assert.match(ok.output, /attention/)
    assert.equal(ok.timedOut, false)
    const failed = await workspace.runCommand('node -e "process.exit(3)"', cwd)
    assert.equal(failed.exitCode, 3)
    // Un serveur qui ne rend jamais la main : arrêté quand il n'écrit plus rien (ici 3 s). Étape 574 : 400 ms ne
    // suffisaient pas toujours à la CI Windows pour lancer PowerShell puis node avant le premier mot (sortie vide).
    const started = Date.now()
    const idle = await workspace.runCommand('node -e "console.log(\'prêt\'); setInterval(() => {}, 1000)"', cwd, { idleMs: 3_000 })
    assert.equal(idle.timedOut, true)
    assert.match(idle.output, /prêt/)
    assert.ok(Date.now() - started < 10_000)
    const controller = new AbortController()
    const running = workspace.runCommand('node -e "setInterval(() => console.log(1), 100)"', cwd, { signal: controller.signal })
    setTimeout(() => controller.abort(), 300)
    await assert.rejects(running, (err) => err.name === 'AbortError')
  } finally {
    await cleanUp(cwd)
  }
})

// Étape 610 : la CI Windows est restée bloquée 20 minutes sur « Arrêter ». Un programme lancé pile à ce moment échappait à
// l'arrêt, gardait la sortie ouverte et continuait d'écrire : la commande n'était jamais rendue (mode Code figé).
test('étape 610 : un programme qui échappe à l’arrêt et écrit sans fin ne bloque jamais Jaris', async () => {
  const cwd = mkdtempSync(nodePath.join(os.tmpdir(), 'jaris-escape-'))
  // Détaché, son parent terminé : hors de l'arbre que l'arrêt parcourt, comme dans la vraie course.
  fs.writeFileSync(nodePath.join(cwd, 'writer.js'), "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => process.exit(), 20000); setInterval(() => console.log(1), 50)")
  fs.writeFileSync(nodePath.join(cwd, 'start.js'), "require('child_process').spawn(process.execPath, ['writer.js'], { detached: true, stdio: 'inherit' }).unref()")
  try {
    const controller = new AbortController()
    const running = workspace.runCommand('node start.js', cwd, { signal: controller.signal })
    for (let i = 0; i < 100 && !existsSync(nodePath.join(cwd, 'pid')); i++) await new Promise((resolve) => setTimeout(resolve, 100))
    const stopped = Date.now()
    controller.abort()
    await assert.rejects(running, (err) => err.name === 'AbortError')
    assert.ok(Date.now() - stopped < 8_000, `rendue après ${Date.now() - stopped} ms`)
  } finally {
    try {
      process.kill(Number(readFileSync(nodePath.join(cwd, 'pid'), 'utf8')))
    } catch {
      // Déjà terminé : sa sortie a été fermée.
    }
    await cleanUp(cwd)
  }
})
