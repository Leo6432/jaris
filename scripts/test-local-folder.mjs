import assert from 'node:assert/strict'
import * as fsPromises from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as nodePath from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 563 (Léo : « les mêmes options qu'OpenCode et pi ») : le mode Code travaille sur un DOSSIER du PC. Vrais
 * fichiers dans un dossier temporaire : lecture, écriture tout de suite sur le disque, « Annuler », jamais hors du
 * dossier ; seuls les dossiers choisis par Léo s'ouvrent, jamais un disque entier ni tout le dossier personnel.
 */
const editMatch = loadTsModule('electron/services/editMatch.ts')
const repoAgent = loadTsModule('electron/services/repoAgent.ts', {
  '../../shared/lineDiff': loadTsModule('shared/lineDiff.ts'),
  './scriptSyntax': loadTsModule('electron/services/scriptSyntax.ts', { vm }),
  './editMatch': editMatch,
  './projectTests': loadTsModule('electron/services/projectTests.ts'),
  '../../shared/codeSkills': loadTsModule('shared/codeSkills.ts')
})
const folder = loadTsModule('electron/services/localFolder.ts', { 'fs/promises': fsPromises, path: nodePath, './repoAgent': repoAgent })
const names = loadTsModule('shared/localFolderName.ts')

function project() {
  const root = mkdtempSync(nodePath.join(os.tmpdir(), 'jaris-folder-'))
  const write = (path, content) => {
    mkdirSync(nodePath.dirname(nodePath.join(root, path)), { recursive: true })
    writeFileSync(nodePath.join(root, path), content)
  }
  write('index.html', '<h1>Salut</h1>\n')
  write('src/jeu.js', 'let score = 0\n')
  write('node_modules/lib/index.js', 'x')
  write('.git/config', 'x')
  write('image.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]))
  return root
}

test('liste du dossier : sans .git ni node_modules ; chemins revérifiés (jamais hors du dossier)', async () => {
  const root = project()
  try {
    assert.equal((await folder.listFolderFiles(root)).join(' '), 'image.png index.html src/jeu.js')
    assert.throws(() => folder.folderTarget(root, '../dehors.txt'), /Chemin invalide/)
    assert.throws(() => folder.folderTarget(root, '.git/config'), /\.git ne se modifie pas/)
    assert.throws(() => folder.folderTarget(root, 'node_modules/lib/index.js'), /pas modifiable/)
    assert.equal(folder.folderTarget(root, './src\\jeu.js').path, 'src/jeu.js')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('l’agent écrit TOUT DE SUITE dans les fichiers ; « Annuler » remet chaque fichier comme avant', async () => {
  const root = project()
  try {
    const session = await folder.openFolder(root)
    const deps = folder.folderDeps(session, 'mon-site')
    assert.equal(await deps.readFile('src/jeu.js'), 'let score = 0\n')
    assert.equal(await deps.readFile('image.png'), null, 'un fichier binaire est lu comme du texte')
    assert.equal(await deps.readFile('absent.js'), undefined)
    deps.writeFile('src/jeu.js', 'let score = 10\n')
    deps.writeFile('src/nouveau.js', 'export {}\n')
    deps.writeFile('index.html', null)
    // Relu aussitôt (avant même la fin de l'écriture sur le disque).
    assert.equal(await deps.readFile('src/jeu.js'), 'let score = 10\n')
    await deps.flush()
    assert.equal(readFileSync(nodePath.join(root, 'src', 'jeu.js'), 'utf8'), 'let score = 10\n')
    assert.ok(existsSync(nodePath.join(root, 'src', 'nouveau.js')))
    assert.ok(!existsSync(nodePath.join(root, 'index.html')))
    assert.equal(deps.listPaths().join(' '), 'image.png src/jeu.js src/nouveau.js')
    // La version d'origine reste connue (une erreur de syntaxe qui y était déjà n'est pas reprochée).
    assert.equal(await deps.readOriginalFile('src/jeu.js'), 'let score = 0\n')
    await folder.undoFolderChange(session, 'src/nouveau.js')
    assert.ok(!existsSync(nodePath.join(root, 'src', 'nouveau.js')))
    await folder.undoFolderChanges(session)
    assert.equal(readFileSync(nodePath.join(root, 'src', 'jeu.js'), 'utf8'), 'let score = 0\n')
    assert.equal(readFileSync(nodePath.join(root, 'index.html'), 'utf8'), '<h1>Salut</h1>\n')
    assert.equal(session.originals.size, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('nom d’un dossier : local:<chemin>, affiché par son nom seul', () => {
  const name = names.localFolderName('C:\\Users\\leo\\Projets\\mon-site')
  assert.equal(name, 'local:C:\\Users\\leo\\Projets\\mon-site')
  assert.equal(names.isLocalFolderName(name), true)
  assert.equal(names.isLocalFolderName('leo/projet'), false)
  assert.equal(names.localFolderPath(name), 'C:\\Users\\leo\\Projets\\mon-site')
  assert.equal(names.repoDisplayName(name), 'mon-site')
  assert.equal(names.repoDisplayName('/home/leo/site/'), '/home/leo/site/')
  assert.equal(names.repoDisplayName('local:/home/leo/site/'), 'site')
  assert.equal(names.repoDisplayName('leo/projet'), 'leo/projet')
})

/** folderSession.ts avec de faux modules autour (modèle, profil) et le vrai disque. */
function loadSession(dataRoot, replies) {
  const writes = []
  const atomic = {
    readFileWithRetries: async (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null),
    writeFileAtomic: async (file, content) => {
      writes.push(file)
      writeFileSync(file, content)
    }
  }
  const codeGenerator = {
    GenerationStoppedError: class extends Error {},
    isAbortError: () => false,
    codeWindows: async (_model, agentDefault) => ({ modelMax: null, app: 65536, agent: agentDefault }),
    resolveCodeModel: async () => 'code-model',
    describeImageForCode: async () => '',
    withImageDescription: (base) => base,
    createModelStepRunner: () => async (_label, messages) => {
      prompts.push(messages.map((message) => ({ ...message })))
      const next = replies.shift()
      if (!next) throw new Error('plus de réponse simulée')
      return next
    }
  }
  const prompts = []
  const session = loadTsModule('electron/services/folderSession.ts', {
    os,
    path: nodePath,
    '../config': { config: { ollama: { visionModel: 'vision' } } },
    './dataLocation': { getDataRoot: () => dataRoot },
    './atomicFile': atomic,
    './codeGenerator': codeGenerator,
    './profileStore': { getProfile: async () => null },
    '../../shared/codeSkills': { mergeSkills: () => [] },
    './repoAgent': repoAgent,
    './githubSession': {
      AGENT_NUM_CTX: 32768,
      agentThink: async () => 'medium',
      historyBudgetChars: () => 40_000,
      findPreviewEntry: (paths) => paths.find((path) => /index\.html$/.test(path)) ?? null
    },
    './localFolder': folder,
    './codeWorkspace': { commandShell: () => ({ label: 'sh' }), runCommand: async () => ({ output: '', exitCode: 0, timedOut: false }) },
    '../../shared/localFolderName': names
  })
  return { session, prompts, writes }
}

const call = (name, args) => ({ function: { name, arguments: args } })
const reply = (...calls) => ({ role: 'assistant', content: '', tool_calls: calls })

test('seul un dossier CHOISI par Léo s’ouvre ; jamais un disque entier ni tout le dossier personnel', async () => {
  const root = project()
  const data = mkdtempSync(nodePath.join(os.tmpdir(), 'jaris-data-'))
  try {
    const { session } = loadSession(data, [])
    const name = names.localFolderName(root)
    // Un chemin envoyé par l'écran sans passer par la fenêtre de choix : refusé.
    await assert.rejects(session.openLocalFolder(name), /Jaris n'ouvre que les dossiers que tu as choisis/)
    await session.rememberChosenFolder(root)
    const view = await session.openLocalFolder(name)
    assert.equal(view.local, true)
    assert.equal(view.fileCount, 3)
    // Gardé sur le disque : retrouvé au prochain lancement de Jaris.
    assert.deepEqual(JSON.parse(readFileSync(nodePath.join(data, 'code-folders.json'), 'utf8')).folders.length, 1)
    assert.match(session.tooWideFolder(nodePath.parse(root).root), /pas un disque entier/)
    assert.match(session.tooWideFolder('/home/leo', '/home/leo'), /tout ton dossier personnel/)
    assert.equal(session.tooWideFolder(root, '/home/leo'), null)
    await assert.rejects(session.rememberChosenFolder(nodePath.parse(root).root), /pas un disque entier/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})

test('l’agent sur un dossier : consignes du dossier, changement écrit sur le disque, visible dans les changements', async () => {
  const root = project()
  const data = mkdtempSync(nodePath.join(os.tmpdir(), 'jaris-data-'))
  try {
    const { session, prompts } = loadSession(data, [
      reply(call('read_file', { path: 'src/jeu.js' })),
      reply(call('edit_file', { path: 'src/jeu.js', old_text: 'let score = 0', new_text: 'let score = 5' })),
      reply(call('finish', { summary: 'Score de départ à 5.' }))
    ])
    await session.rememberChosenFolder(root)
    const name = names.localFolderName(root)
    const result = await session.runLocalFolderAgent(name, 'score de départ à 5', { onStatus: () => {} })
    assert.equal(result.finished, true)
    assert.equal(readFileSync(nodePath.join(root, 'src', 'jeu.js'), 'utf8'), 'let score = 5\n')
    assert.equal(JSON.stringify(result.view.changes.map((change) => [change.path, change.kind, change.before, change.after])), JSON.stringify([['src/jeu.js', 'modified', 'let score = 0\n', 'let score = 5\n']]))
    const system = prompts[0][0].content
    assert.match(system, new RegExp(`le dossier « ${nodePath.basename(root)} », sur le PC de l'utilisateur`))
    assert.match(system, /écrits TOUT DE SUITE dans les fichiers de l'utilisateur/)
    assert.doesNotMatch(system, /GitHub/)
    const undone = await session.undoLocalFolderChanges(name)
    assert.equal(undone.changes.length, 0)
    assert.equal(readFileSync(nodePath.join(root, 'src', 'jeu.js'), 'utf8'), 'let score = 0\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
