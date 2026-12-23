import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import vm from 'node:vm'

/**
 * État GitHub du mode Code côté main (étape 277), avec un faux GitHub et un faux modèle. Verrouillé ici :
 *  - tout reste masqué tant qu'aucune application GitHub n'est configurée ;
 *  - un changement qui revient à l'état de GitHub disparaît de la liste (Léo ne relit pas un faux changement) ;
 *  - des changements en attente ne sont jamais jetés en silence (réouverture, changement de branche) ;
 *  - « Enregistrer » envoie EXACTEMENT les changements affichés, puis repart de la nouvelle version ;
 *  - une connexion retirée sur github.com déconnecte proprement, jeton effacé.
 */

const electron = { app: { getPath: () => '/donnees' }, safeStorage: { isEncryptionAvailable: () => false } }
const realGithub = loadTsModule('electron/services/github.ts', {
  electron,
  'fs/promises': { readFile: async () => Buffer.from(''), writeFile: async () => {}, rm: async () => {} },
  './atomicFile': { writeFileAtomic: async () => {}, removeFileQueued: async () => {} },
  path: { join },
  './dataLocation': { getDataRoot: () => '/donnees' }
})
const lineDiff = loadTsModule('shared/lineDiff.ts')
/** Le VRAI contrôle de syntaxe (compile sans exécuter) : un « finish » ne passe pas sur un JavaScript qui ne compile pas. */
const scriptSyntax = loadTsModule('electron/services/scriptSyntax.ts', { vm })
const repoAgent = loadTsModule('electron/services/repoAgent.ts', { '../../shared/lineDiff': lineDiff, './scriptSyntax': scriptSyntax, './editMatch': loadTsModule('electron/services/editMatch.ts'), './projectTests': loadTsModule('electron/services/projectTests.ts'), '../../shared/codeSkills': loadTsModule('shared/codeSkills.ts') })

class GenerationStoppedError extends Error {}

function setup({ clientId = 'cid', token = null, files = { 'README.md': '# Projet\nBonjour\n', 'src/a.js': 'let a = 1\n' }, replies = [], agent = repoAgent } = {}) {
  const state = { token, unreadable: false, memoryOnly: false, record: null, openCount: 0, commits: [], failAuth: false, files: { ...files }, cleared: 0 }
  // Étape 311 : jetons qui expirent. `dead` : jetons que GitHub refuse désormais (expirés) ; chaque jeton de
  // renouvellement ne sert qu'une fois, comme chez GitHub.
  Object.assign(state, { refreshToken: null, expiresAt: null, dead: new Set(), refreshCalls: 0, usedRefresh: new Set(), refreshRefused: false, refreshOffline: false, nextLogin: null })
  const refused = (value) => state.failAuth || state.dead.has(value)
  class FakeClient {
    constructor(value) {
      this.token = value
    }
    async viewer() {
      if (refused(this.token)) throw new realGithub.GithubError(401, 'retiré', 'auth')
      return state.login ?? 'leo'
    }
    async listRepos() {
      if (refused(this.token)) throw new realGithub.GithubError(401, 'Reconnecte-toi', 'auth')
      return [{ fullName: 'leo/projet', private: true, description: null, defaultBranch: 'main', pushedAt: null }]
    }
    async listBranches() {
      return ['main', 'dev']
    }
    async openRepo(fullName, branch) {
      state.openCount += 1
      return {
        owner: 'leo',
        repo: 'projet',
        fullName: 'leo/projet',
        branch: branch ?? 'main',
        defaultBranch: 'main',
        private: true,
        htmlUrl: 'https://github.com/leo/projet',
        commitSha: `commit${state.commits.length}`,
        treeSha: `tree${state.commits.length}`,
        // Comme le vrai GitHub : l'empreinte (sha) change avec le contenu du fichier.
        files: Object.keys(state.files).map((path) => ({ path, sha: `${path}:${state.files[path]}`, size: 10, mode: '100644' })),
        truncated: false
      }
    }
    // Étape 562 : l'archive de la version ouverte, pour la copie où l'agent lance ses commandes.
    async downloadArchive(snapshot) {
      state.archives = [...(state.archives ?? []), snapshot.commitSha]
      return Buffer.from('ARCHIVE')
    }
    async readText(_snapshot, file) {
      // Étape 308 : un refus isolé (le jeton marche encore) ou un jeton vraiment retiré.
      if (refused(this.token)) throw new realGithub.GithubError(401, 'Reconnecte-toi', 'auth')
      if (state.failReads > 0) {
        state.failReads -= 1
        throw new realGithub.GithubError(401, 'Reconnecte-toi', 'auth')
      }
      return state.files[file.path]
    }
    async readBytes(_snapshot, file) {
      state.byteReads = (state.byteReads ?? 0) + 1
      return Buffer.from(state.files[file.path])
    }
    async commit(snapshot, changes, message) {
      const after = { ...state.files }
      for (const change of changes) {
        if (change.content === null) delete after[change.path]
        else after[change.path] = change.content
      }
      // Comme le vrai GitHub (étape 306, essai réel sur une branche jetable) : une branche sans aucun fichier est
      // refusée par « 404 Not Found » à la création de l'arbre, et rien ne change sur GitHub.
      if (Object.keys(after).length === 0) throw new realGithub.GithubError(404, 'Introuvable sur GitHub')
      state.commits.push({ base: snapshot.commitSha, changes, message })
      state.files = after
      return { sha: `sha${state.commits.length}`, url: `https://github.com/leo/projet/commit/sha${state.commits.length}` }
    }
  }
  const config = { config: { github: { clientId }, ollama: { visionModel: 'vision-model' } } }
  // Étape 562 : la copie de travail et les commandes, simulées (testées pour de vrai dans test-code-workspace.mjs).
  const workspace = { marker: null, files: new Map(), commands: [] }
  state.workspace = workspace
  const session = loadTsModule('electron/services/githubSession.ts', {
    'fs/promises': { rm: async () => { workspace.files.clear() } },
    './codeWorkspace': {
      MAX_ARCHIVE_BYTES: 1000,
      commandShell: () => ({ label: 'sh' }),
      workspaceDir: (fullName) => `/ws/${fullName}`,
      readWorkspaceMarker: async () => workspace.marker,
      writeWorkspaceMarker: async (_dir, commit, branch) => {
        workspace.marker = { commit, branch }
      },
      extractRepoArchive: async () => {
        workspace.files = new Map(Object.entries(state.files))
        workspace.extracted = (workspace.extracted ?? 0) + 1
      },
      syncWorkspaceFiles: async (_dir, wanted) => {
        for (const [path, content] of wanted) content === undefined ? workspace.files.delete(path) : workspace.files.set(path, content)
      },
      runCommand: async (command, dir) => {
        workspace.commands.push([command, dir, Object.fromEntries(workspace.files)])
        return { output: `sortie de ${command}`, exitCode: 0, timedOut: false }
      }
    },
    '../config': config,
    '../../shared/effort': { chosenThink: () => undefined },
    './codeGenerator': {
      GenerationStoppedError,
      isAbortError: (err) => err?.name === 'AbortError',
      // Étape 609 : les fenêtres du mode Code (codeWindows), ici sans limite de mémoire ni réglage.
      codeWindows: async (_model, agentDefault) => state.windows ?? { modelMax: null, app: 65536, agent: agentDefault },
      resolveCodeModel: async () => {
        state.order = [...(state.order ?? []), 'code']
        return 'code-model'
      },
      // Étape 298 : l'image d'un dépôt passe par la même lecture que celle d'une nouvelle application.
      describeImageForCode: async (base64, visionModel) => {
        state.order = [...(state.order ?? []), 'vision']
        state.described = [base64, visionModel]
        return 'DESCRIPTION DE LA CAPTURE'
      },
      withImageDescription: (base, description) => (description ? `${base}\n\n${description}` : base),
      createModelStepRunner: (runnerOptions) => async (_label, messages, _chars, tools) => {
        const { signal } = runnerOptions
        // Étape 561 : les réglages de l'appel, pour vérifier la fenêtre de contexte FIXE de l'agent.
        state.runnerOptions = runnerOptions
        state.prompts = [...(state.prompts ?? []), messages]
        // Étape 281 : jamais d'outils déclarés à Ollama (ils rendaient l'écriture muette pendant des minutes).
        if (tools !== undefined) throw new Error('des outils ont été déclarés à Ollama')
        if (signal?.aborted) throw Object.assign(new Error('stop'), { name: 'AbortError' })
        const next = replies.shift()
        if (!next) throw new Error('plus de réponse simulée')
        return typeof next === 'function' ? next() : next
      }
    },
    './github': {
      ...realGithub,
      GithubClient: FakeClient,
      readGithubToken: async () => ({
        token: state.token,
        unreadable: !state.token && state.unreadable,
        ...(state.token && state.refreshToken ? { refreshToken: state.refreshToken, expiresAt: state.expiresAt } : {})
      }),
      saveGithubToken: async (value) => {
        // Relecture croisée : une écriture refusée par Windows (antivirus qui tient le fichier).
        if (state.saveFails > 0) {
          state.saveFails -= 1
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        }
        const set = typeof value === 'string' ? { token: value, refreshToken: null, expiresAt: null } : value
        Object.assign(state, { token: set.token, refreshToken: set.refreshToken, expiresAt: set.expiresAt })
        return !state.memoryOnly
      },
      clearGithubToken: async () => {
        Object.assign(state, { token: null, refreshToken: null, expiresAt: null })
        state.cleared += 1
      },
      refreshGithubToken: async (_clientId, refreshToken) => {
        state.refreshCalls += 1
        const n = state.refreshCalls
        // Comme un vrai aller-retour réseau : deux demandes refusées en même temps se croisent pendant ce temps-là.
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (state.refreshOffline) throw new realGithub.GithubError(0, 'Pas de connexion à Internet')
        if (state.refreshRefused || state.usedRefresh.has(refreshToken)) throw new realGithub.GithubError(401, 'refusé', 'auth')
        state.usedRefresh.add(refreshToken)
        return { token: `gho_${n}`, refreshToken: `ghr_${n}`, expiresAt: Date.now() + 8 * 3_600_000 }
      },
      readConnectionRecord: async () => (state.record ? { ...state.record } : null),
      writeConnectionRecord: async (record) => {
        state.record = { ...record }
      },
      clearConnectionRecord: async () => {
        state.record = null
      },
      requestDeviceCode: async () => ({ deviceCode: 'd', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: Infinity, intervalMs: 1 }),
      pollDeviceToken: async () => 'gho_nouveau',
      pollDeviceTokenSet: async (_clientId, _device, { signal } = {}) => {
        // holdLogin : le code n'est pas encore validé sur github.com — comme le vrai, « Annuler » arrête l'attente.
        if (state.holdLogin) {
          await new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(Object.assign(new Error('Connexion annulée.'), { name: 'AbortError' })), { once: true })
          )
        }
        return state.nextLogin ?? { token: 'gho_nouveau', refreshToken: null, expiresAt: null }
      }
    },
    './ollama': { getModelThinking: async () => null },
    './profileStore': { getProfile: async () => ({}) },
    // Étape 590 : pas de fiches de consignes dans ces tests (testées à part, test-code-skills.mjs).
    '../../shared/codeSkills': { mergeSkills: () => [] },
    './repoAgent': agent,
    './scriptSyntax': scriptSyntax
  })
  return { session, state }
}

const call = (name, args) => ({ function: { name, arguments: args } })
const reply = (...calls) => ({ role: 'assistant', content: '', tool_calls: calls })

test('sans application GitHub configurée, tout est masqué', async () => {
  const { session } = setup({ clientId: '' })
  assert.deepEqual(await session.getGithubStatus(), { available: false, connected: false, login: null })
  await assert.rejects(session.startGithubLogin(), /pas encore configurée/)
})

test('connexion par code : le code est rendu à l’écran, puis le compte connecté est reconnu', async () => {
  const { session, state } = setup()
  assert.deepEqual(await session.getGithubStatus(), { available: true, connected: false, login: null, lost: null })
  const code = await session.startGithubLogin()
  assert.deepEqual(code, { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' })
  assert.equal(Object.keys(code).includes('deviceCode'), false, 'le code interne ne doit jamais partir vers l’écran')
  assert.deepEqual(await session.finishGithubLogin(), { available: true, connected: true, login: 'leo' })
  assert.equal(state.token, 'gho_nouveau')
})

// L'écran reconnaît une annulation à cette réponse, jamais en comparant un message traduit (GithubPicker.tsx).
test('« Annuler » pendant l’attente du code : la fin de connexion répond { cancelled: true }, sans erreur ni jeton', async () => {
  const { session, state } = setup()
  state.holdLogin = true
  await session.startGithubLogin()
  const finished = session.finishGithubLogin()
  session.cancelGithubLogin()
  assert.deepEqual(await finished, { cancelled: true })
  assert.equal(state.token, null)
  // Une nouvelle connexion repart normalement.
  state.holdLogin = false
  await session.startGithubLogin()
  assert.deepEqual(await session.finishGithubLogin(), { available: true, connected: true, login: 'leo' })
})

test('l’agent prépare des changements ; un fichier remis à l’identique disparaît de la liste', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [
      reply(call('read_file', { path: 'README.md' }), call('read_file', { path: 'src/a.js' })),
      reply(call('edit_file', { path: 'README.md', old_text: 'Bonjour', new_text: 'Salut' })),
      reply(call('edit_file', { path: 'src/a.js', old_text: '1', new_text: '2' })),
      // Le modèle se ravise : src/a.js revient exactement à la version de GitHub.
      reply(call('edit_file', { path: 'src/a.js', old_text: '2', new_text: '1' })),
      reply(call('write_file', { path: 'docs/guide.md', content: '# Guide\n' })),
      reply(call('finish', { summary: 'README corrigé et guide ajouté.' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  const result = await session.runGithubAgent('leo/projet', 'Corrige', { onStatus: () => {} })
  assert.equal(result.summary, 'README corrigé et guide ajouté.')
  // Étape 303 : travail allé à son terme → l'écran peut l'enregistrer tout seul sur GitHub.
  assert.equal(result.finished, true)
  assert.deepEqual(
    result.view.changes.map((change) => [change.path, change.kind]),
    [
      ['docs/guide.md', 'added'],
      ['README.md', 'modified']
    ]
  )
  const readme = result.view.changes.find((change) => change.path === 'README.md')
  assert.equal(readme.before, '# Projet\nBonjour\n')
  assert.equal(readme.after, '# Projet\nSalut\n')
  assert.equal(result.view.fileCount, 3)
  assert.equal(state.commits.length, 0, 'rien ne doit partir sur GitHub sans le clic « Enregistrer »')
})

test('étape 561 : fenêtre de contexte FIXE pendant tout le travail, historique et web transmis à l’agent', async () => {
  const { session, state } = setup({ token: 't', replies: [reply(call('finish', { summary: 'ok' }))] })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'corrige-le', {
    onStatus: () => {},
    history: [{ request: 'ajoute un score', reply: 'Fait.' }],
    webFetch: async () => 'page'
  })
  // Sans plancher, la fenêtre grandissait avec l'historique et Ollama rechargeait le modèle à chaque palier.
  assert.equal(state.runnerOptions.minNumCtx, 32768)
  assert.equal(session.AGENT_NUM_CTX, 32768)
  const [system, request] = state.prompts[0]
  assert.match(request.content, /1\. Demande : ajoute un score\n {3}Ta réponse : Fait\./)
  assert.match(system.content, /- web_fetch\(url\)/)
  assert.doesNotMatch(system.content, /- web_search\(/, 'recherche web proposée sans moteur')
})

test('étape 562 : une commande ne part qu’avec l’accord de Léo ; elle tourne sur la copie à jour (changements compris)', async () => {
  const asked = []
  const answers = ['deny', 'once', 'always']
  const { session, state } = setup({
    token: 't',
    replies: [
      reply(call('run_command', { command: 'npm test' })),
      reply(call('read_file', { path: 'src/a.js' })),
      reply(call('edit_file', { path: 'src/a.js', old_text: 'let a = 1', new_text: 'let a = 2' })),
      reply(call('run_command', { command: 'npm test' })),
      reply(call('run_command', { command: 'npm run build' })),
      reply(call('run_command', { command: 'npm run lint' })),
      reply(call('finish', { summary: 'ok' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'teste', {
    onStatus: () => {},
    confirmCommand: async (command) => {
      asked.push(command)
      return answers.shift()
    }
  })
  // Refusée, puis « une fois », puis « toujours » : la 4e commande part sans redemander.
  assert.deepEqual(asked, ['npm test', 'npm test', 'npm run build'])
  const ran = state.workspace.commands
  assert.deepEqual(ran.map(([command]) => command), ['npm test', 'npm run build', 'npm run lint'])
  // La copie = l'archive de la version ouverte + le changement préparé (pas encore sur GitHub).
  assert.equal(ran[0][2]['src/a.js'], 'let a = 2\n')
  assert.equal(state.workspace.extracted, 1, 'l’archive est retéléchargée à chaque commande')
  const prompt = state.prompts.at(-1)
  assert.match(prompt.find((m) => m.content.startsWith('Résultat de run_command') && /refusé/.test(m.content)).content, /L'utilisateur a refusé cette commande/)
  assert.ok(prompt.some((m) => /^Résultat de run_command :\nCode de retour : 0\nsortie de npm run lint/.test(m.content)))
})

test('étape 562 : sans accord possible (pas de confirmCommand), aucune commande n’est proposée au modèle', async () => {
  const { session, state } = setup({ token: 't', replies: [reply(call('run_command', { command: 'rm -rf /' })), reply(call('finish', { summary: 'ok' }))] })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'x', { onStatus: () => {} })
  assert.doesNotMatch(state.prompts[0][0].content, /run_command/)
  assert.ok(state.prompts.at(-1).some((m) => /^Résultat de run_command :\nErreur : Outil inconnu : run_command/.test(m.content)))
  assert.equal(state.workspace.commands.length, 0)
})

test('des changements en attente ne sont jamais jetés : réouverture identique, changement de branche refusé', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [reply(call('write_file', { path: 'nouveau.txt', content: 'x' })), reply(call('finish', { summary: 'ok' }))]
  })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'Ajoute', { onStatus: () => {} })
  const opens = state.openCount
  const again = await session.openGithubRepo('LEO/projet')
  assert.equal(again.changes.length, 1)
  assert.equal(state.openCount, opens, 'le dépôt ne doit pas être relu (les changements seraient perdus)')
  await assert.rejects(session.openGithubRepo('leo/projet', 'dev'), /avant de changer de branche/)
})

test('« Enregistrer » envoie exactement les changements affichés, puis repart de la nouvelle version', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [
      reply(call('read_file', { path: 'src/a.js' })),
      reply(call('delete_file', { path: 'src/a.js' }), call('write_file', { path: 'b.js', content: 'b' })),
      reply(call('finish', { summary: 'ok' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  const { view } = await session.runGithubAgent('leo/projet', 'Remplace a par b', { onStatus: () => {} })
  const result = await session.commitGithubChanges('leo/projet', '  Remplace a par b  ')
  assert.equal(state.commits.length, 1)
  assert.equal(state.commits[0].base, 'commit0')
  assert.equal(state.commits[0].message, 'Remplace a par b')
  assert.deepEqual(
    state.commits[0].changes.map((change) => change.path).sort(),
    view.changes.map((change) => change.path).sort()
  )
  assert.equal(result.url, 'https://github.com/leo/projet/commit/sha1')
  assert.equal(result.view.changes.length, 0)
  // Nouvelle base : le commit suivant partira bien de la version qui vient d'être enregistrée.
  assert.ok(state.openCount >= 2)
  await assert.rejects(session.commitGithubChanges('leo/projet', 'rien'), /aucun changement/)
})

// Étape 306, Léo : « je lui demande de tout supprimer… ça met Introuvable sur GitHub, et sur GitHub rien n'a changé ».
test('« tout supprimer » : un README.md reste, Jaris le dit, et l’enregistrement passe au lieu d’un 404', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [
      reply(call('delete_file', { path: 'README.md' }), call('delete_file', { path: 'src/a.js' })),
      reply(call('finish', { summary: 'Tout est supprimé.' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  const { summary, view } = await session.runGithubAgent('leo/projet', 'Supprime tout', { onStatus: () => {} })
  assert.deepEqual(
    view.changes.map((change) => `${change.kind} ${change.path}`).sort(),
    ['deleted src/a.js', 'modified README.md'],
    'le README gardé doit apparaître dans les changements, pas être ajouté en cachette à l’envoi'
  )
  assert.match(summary, /Tout est supprimé\.\n\nGitHub n'accepte pas une branche sans aucun fichier/)
  await session.commitGithubChanges('leo/projet', 'Supprime tout')
  assert.deepEqual(state.files, { 'README.md': '# projet\n' })
})

test('« tout supprimer » puis annuler le README : l’enregistrement le remet quand même, jamais un 404', async () => {
  const { session, state } = setup({
    token: 't',
    files: { 'index.html': '<h1>Site</h1>' },
    replies: [reply(call('delete_file', { path: 'index.html' })), reply(call('finish', { summary: 'ok' }))]
  })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'Supprime tout', { onStatus: () => {} })
  session.discardGithubChanges('leo/projet', 'README.md')
  await session.commitGithubChanges('leo/projet', 'Supprime tout')
  assert.deepEqual(state.files, { 'README.md': '# projet\n' })
})

test('annuler un fichier, puis tout annuler', async () => {
  const { session } = setup({
    token: 't',
    replies: [reply(call('write_file', { path: 'a.txt', content: 'a' }), call('write_file', { path: 'b.txt', content: 'b' })), reply(call('finish', { summary: 'ok' }))]
  })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'x', { onStatus: () => {} })
  assert.deepEqual(
    session.discardGithubChanges('leo/projet', 'a.txt').changes.map((change) => change.path),
    ['b.txt']
  )
  assert.equal(session.discardGithubChanges('leo/projet').changes.length, 0)
})

test('« Arrêter » devient un arrêt voulu, et ce qui était préparé avant reste annulable', async () => {
  const controller = new AbortController()
  const { session } = setup({
    token: 't',
    replies: [
      () => {
        controller.abort()
        return reply(call('write_file', { path: 'a.txt', content: 'a' }))
      }
    ]
  })
  await session.openGithubRepo('leo/projet')
  await assert.rejects(session.runGithubAgent('leo/projet', 'x', { onStatus: () => {}, signal: controller.signal }), GenerationStoppedError)
  assert.equal((await session.openGithubRepo('leo/projet')).changes.length, 1)
})

test('une connexion retirée sur github.com déconnecte proprement et efface le jeton', async () => {
  const { session, state } = setup({ token: 't' })
  assert.equal((await session.getGithubStatus()).connected, true)
  state.failAuth = true
  await assert.rejects(session.listGithubRepos(), /Reconnecte-toi/)
  assert.equal(state.token, null)
  assert.equal(state.cleared, 1)
  assert.equal((await session.getGithubStatus()).connected, false)
})

// Étape 308, Léo : « ça met encore Ta connexion à GitHub n'est plus valable… pendant qu'il code ».
test('un refus isolé pendant le travail ne déconnecte plus : GitHub confirme le jeton, la lecture est refaite', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [reply(call('read_file', { path: 'README.md' })), reply(call('finish', { summary: 'lu' }))]
  })
  await session.openGithubRepo('leo/projet')
  state.failReads = 1
  await session.runGithubAgent('leo/projet', 'Lis le README', { onStatus: () => {} })
  const results = state.prompts.at(-1).filter((m) => m.role === 'user' && m.content.startsWith('Résultat de read_file'))
  assert.match(results.at(-1).content, /# Projet/, 'la lecture refaite rend bien le fichier')
  assert.equal(state.cleared, 0, 'le jeton n’est jamais effacé pour un refus isolé')
  assert.equal(state.token, 't')
  assert.equal((await session.getGithubStatus()).connected, true)
})

test('jeton vraiment retiré en plein travail : le travail préparé est gardé et part après reconnexion au même compte', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [
      reply(call('write_file', { path: 'jeu.js', content: 'let score = 0\n' })),
      reply(call('read_file', { path: 'README.md' })),
      reply(call('finish', { summary: 'fait' }))
    ]
  })
  // Comme après une vraie connexion : la trace existe, et /user y ajoute le nom du compte.
  state.record = { connectedAt: 1, login: null, memoryOnly: false, rejectedAt: null }
  await session.getGithubStatus()
  await session.openGithubRepo('leo/projet')
  // GitHub refuse désormais le jeton partout, /user compris : il est vraiment mort.
  state.failAuth = true
  await session.runGithubAgent('leo/projet', 'Ajoute le jeu', { onStatus: () => {} })
  assert.equal(state.token, null, 'un jeton refusé par /user aussi est bien effacé')
  assert.equal((await session.getGithubStatus()).lost?.reason, 'rejected')
  // Reconnexion au même compte : le fichier préparé n'a pas été jeté.
  state.failAuth = false
  await session.startGithubLogin()
  await session.finishGithubLogin()
  await session.commitGithubChanges('leo/projet', 'Ajoute le jeu')
  assert.deepEqual(state.commits[0].changes.map((change) => change.path), ['jeu.js'])
})

test('reconnexion avec un AUTRE compte : les changements préparés pour l’ancien ne sont jamais repris', async () => {
  const { session, state } = setup({
    token: 't',
    replies: [reply(call('write_file', { path: 'jeu.js', content: 'x\n' })), reply(call('read_file', { path: 'README.md' })), reply(call('finish', { summary: 'fait' }))]
  })
  state.record = { connectedAt: 1, login: null, memoryOnly: false, rejectedAt: null }
  await session.getGithubStatus()
  await session.openGithubRepo('leo/projet')
  state.failAuth = true
  await session.runGithubAgent('leo/projet', 'Ajoute le jeu', { onStatus: () => {} })
  state.failAuth = false
  state.login = 'quelquun-dautre'
  await session.startGithubLogin()
  await session.finishGithubLogin()
  await assert.rejects(session.commitGithubChanges('leo/projet', 'x'), /plus ouvert/)
})

// Étape 297 (Léo : « ça déconnecte GitHub tous les jours ») : la déconnexion suivante dit ce qui s'est passé.
test('déconnexion : la vraie raison est notée et rendue à l’écran', async () => {
  // GitHub refuse le jeton en cours d'usage.
  let { session, state } = setup()
  await session.startGithubLogin()
  await session.finishGithubLogin()
  assert.equal(state.record.login, 'leo', 'le compte est noté une fois connu')
  assert.equal(state.record.memoryOnly, false)
  state.failAuth = true
  await assert.rejects(session.listGithubRepos())
  let status = await session.getGithubStatus()
  assert.equal(status.connected, false)
  assert.equal(status.lost.reason, 'rejected')
  assert.equal(status.lost.login, 'leo')

  // Le fichier du jeton a disparu entre deux lancements.
  ;({ session, state } = setup())
  state.record = { connectedAt: 5, login: 'leo', memoryOnly: false, rejectedAt: null }
  assert.equal((await session.getGithubStatus()).lost.reason, 'missing')

  // Il est là, mais Windows n'a pas su le relire.
  ;({ session, state } = setup())
  state.record = { connectedAt: 5, login: 'leo', memoryOnly: false, rejectedAt: null }
  state.unreadable = true
  assert.equal((await session.getGithubStatus()).lost.reason, 'unreadable')

  // Il n'avait jamais pu être chiffré : noté à la connexion, puis perdu à la fermeture (relance simulée).
  ;({ session, state } = setup())
  state.memoryOnly = true
  await session.startGithubLogin()
  await session.finishGithubLogin()
  assert.equal(state.record.memoryOnly, true)
  const relaunched = setup()
  relaunched.state.record = state.record
  assert.equal((await relaunched.session.getGithubStatus()).lost.reason, 'memoryOnly')
})

// Étape 311 (Léo : « je l'ai connecté hier soir… avec Claude ça ne me demande jamais une seule fois depuis 1 an ») :
// un jeton de 8 h expiré n'est PAS un jeton retiré — il se renouvelle en silence, comme chez Claude.
function expiring(setupOptions = {}) {
  const made = setup({ token: 'gho_vieux', ...setupOptions })
  Object.assign(made.state, { refreshToken: 'ghr_0', expiresAt: Date.now() - 1_000 })
  made.state.dead.add('gho_vieux')
  made.state.record = { connectedAt: 1, login: 'leo', memoryOnly: false, rejectedAt: null }
  return made
}

test('jeton expiré au lancement : renouvelé avant usage, jamais effacé', async () => {
  const { session, state } = expiring()
  assert.deepEqual(await session.getGithubStatus(), { available: true, connected: true, login: 'leo' })
  assert.equal(state.refreshCalls, 1)
  assert.equal(state.token, 'gho_1', 'le nouveau jeton n’est pas enregistré')
  assert.equal(state.refreshToken, 'ghr_1', 'le nouveau jeton de renouvellement n’est pas enregistré')
  assert.equal(state.cleared, 0, 'un jeton seulement expiré a été effacé')
  assert.equal((await session.listGithubRepos()).length, 1)
  assert.equal(state.refreshCalls, 1, 'un jeton neuf ne doit pas être renouvelé à chaque demande')
})

test('jeton refusé en plein travail : un seul renouvellement pour deux demandes, puis elles sont refaites', async () => {
  const { session, state } = setup({ token: 'gho_a' })
  Object.assign(state, { refreshToken: 'ghr_a', expiresAt: Date.now() + 3_600_000 })
  assert.equal((await session.getGithubStatus()).login, 'leo')
  // GitHub le refuse plus tôt que l'échéance notée (horloge décalée, par exemple).
  state.dead.add('gho_a')
  const [first, second] = await Promise.all([session.listGithubRepos(), session.listGithubRepos()])
  assert.equal(first.length + second.length, 2)
  // Deux renouvellements avec le même jeton : le second serait refusé par GitHub et effacerait la connexion.
  assert.equal(state.refreshCalls, 1)
  assert.equal(state.token, 'gho_1')
  assert.equal(state.cleared, 0)
})

// Relecture croisée : le jeton était écrit AVANT d'être gardé en mémoire. Une écriture refusée un instant (antivirus)
// perdait le nouveau jeton alors que GitHub venait de consommer l'ancien jeton de renouvellement : déconnecté pour de bon.
const waitUntil = async (condition) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
}

test('jeton renouvelé mais pas écrit (fichier verrouillé) : il sert quand même, rien n’est perdu, il est écrit ensuite', async () => {
  const { session, state } = expiring()
  state.saveFails = 1
  assert.deepEqual(await session.getGithubStatus(), { available: true, connected: true, login: 'leo' }, 'la demande a échoué ou Léo est déconnecté')
  assert.equal(state.refreshCalls, 1)
  assert.equal(state.cleared, 0, 'la connexion a été effacée')
  assert.equal(state.saveFails, 0, 'l’écriture n’a pas été tentée')
  // Les demandes suivantes partent avec le nouveau jeton (l'ancien est refusé), et l'écriture est refaite à côté.
  assert.equal((await session.listGithubRepos()).length, 1)
  await waitUntil(() => state.token === 'gho_1')
  assert.deepEqual([state.token, state.refreshToken], ['gho_1', 'ghr_1'])
  assert.equal(state.refreshCalls, 1, 'aucun renouvellement de plus')
})

test('jeton renouvelé pas encore écrit, puis déconnexion : il ne revient jamais sur le disque', async () => {
  const { session, state } = expiring()
  state.saveFails = 100
  assert.equal((await session.getGithubStatus()).connected, true)
  await session.logoutGithub()
  // Le fichier redevient accessible : un essai d'écriture encore prévu remettrait le jeton d'avant la déconnexion.
  state.saveFails = 0
  await session.getGithubStatus()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(state.token, null)
})

// Relecture adverse : « Se déconnecter » (ou une nouvelle connexion) pendant un renouvellement déjà parti — à son retour,
// il remettait le jeton en mémoire ET sur le disque : Léo reconnecté malgré lui, ou l'ancien compte à la place du nouveau.
test('déconnexion pendant un renouvellement en cours : le jeton ne revient jamais', async () => {
  const { session, state } = expiring()
  const status = session.getGithubStatus()
  await new Promise((resolve) => setTimeout(resolve, 1)) // le renouvellement est parti (5 ms de « réseau »)
  await session.logoutGithub()
  assert.equal(state.token, null)
  await status.catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(state.token, null, 'le jeton renouvelé est revenu sur le disque après « Se déconnecter »')
  assert.equal((await session.getGithubStatus()).connected, false, 'Léo reconnecté malgré lui')
})

test('nouvelle connexion pendant un renouvellement en cours : le nouveau compte reste', async () => {
  const { session, state } = expiring()
  state.nextLogin = { token: 'gho_autre', refreshToken: null, expiresAt: null }
  const status = session.getGithubStatus()
  await new Promise((resolve) => setTimeout(resolve, 1))
  await session.startGithubLogin()
  assert.equal((await session.finishGithubLogin()).connected, true)
  await status.catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(state.token, 'gho_autre', 'l’ancien jeton renouvelé a remplacé la nouvelle connexion')
  assert.equal(state.cleared, 0)
  assert.deepEqual(await session.getGithubStatus(), { available: true, connected: true, login: 'leo' })
})

test('renouvellement refusé : la connexion est vraiment perdue, et l’écran le dit', async () => {
  const { session, state } = expiring()
  state.refreshRefused = true
  const status = await session.getGithubStatus()
  assert.equal(status.connected, false)
  assert.equal(status.lost.reason, 'rejected')
  assert.equal(state.token, null)
  assert.equal(state.refreshCalls, 1, 'un jeton de renouvellement refusé ne doit pas être redemandé')
})

test('réseau coupé pendant le renouvellement : rien n’est effacé, et ça repart au prochain essai', async () => {
  const { session, state } = expiring()
  state.refreshOffline = true
  assert.deepEqual(await session.getGithubStatus(), { available: true, connected: true, login: null })
  assert.equal(state.token, 'gho_vieux')
  assert.equal(state.cleared, 0)
  state.refreshOffline = false
  assert.equal((await session.getGithubStatus()).login, 'leo')
  assert.notEqual(state.token, 'gho_vieux')
})

test('connexion à une application à jetons qui expirent : le renouvellement est gardé', async () => {
  const { session, state } = setup()
  state.nextLogin = { token: 'gho_x', refreshToken: 'ghr_x', expiresAt: Date.now() + 8 * 3_600_000 }
  await session.startGithubLogin()
  assert.equal((await session.finishGithubLogin()).login, 'leo')
  assert.equal(state.token, 'gho_x')
  assert.equal(state.refreshToken, 'ghr_x')
})

// Relecture croisée : pendant un « Déplacer » (copie de dizaines de minutes), un jeton qui expirait était renouvelé et
// écrit dans l'ANCIEN dossier, déjà copié. Chez GitHub un jeton de renouvellement ne sert qu'une fois : le nouveau
// dossier gardait un jeton expiré avec un jeton de renouvellement consommé — déconnecté après la relance.
test('pendant un déplacement des données : aucun renouvellement, rien d’effacé, et un message clair', async () => {
  const { session, state } = expiring()
  session.setGithubDataMoving(true)
  await assert.rejects(session.listGithubRepos(), /déplace tes données/)
  assert.equal(state.refreshCalls, 0, 'jeton de renouvellement consommé pendant le déplacement')
  assert.deepEqual([state.token, state.refreshToken, state.cleared], ['gho_vieux', 'ghr_0', 0])
  assert.equal(state.record.rejectedAt, null, 'refus noté dans l’ancien dossier pendant le déplacement')
  // L'état de connexion se lit toujours, sans rien écrire ni effacer.
  assert.equal((await session.getGithubStatus()).connected, true)
  assert.equal(state.refreshCalls, 0)
  // Connexion et déconnexion écriraient dans l'ancien dossier : refusées, clairement.
  await assert.rejects(session.startGithubLogin(), /déplace tes données/)
  await assert.rejects(session.logoutGithub(), /déplace tes données/)
  assert.equal(state.token, 'gho_vieux')

  // Déplacement annulé : tout reprend comme avant.
  session.setGithubDataMoving(false)
  assert.equal((await session.listGithubRepos()).length, 1)
  assert.equal(state.refreshCalls, 1)
  assert.equal(state.token, 'gho_1')
})

test('code validé sur github.com pendant qu’un déplacement commence : le jeton n’est pas écrit dans l’ancien dossier', async () => {
  const { session, state } = setup()
  await session.startGithubLogin()
  session.setGithubDataMoving(true)
  await assert.rejects(session.finishGithubLogin(), /déplace tes données/)
  assert.deepEqual([state.token, state.record], [null, null])
})

test('pendant un déplacement : un jeton encore valable, même proche de l’échéance, sert tel quel', async () => {
  const { session, state } = setup({ token: 'gho_a' })
  // Expire dans 2 minutes : d'habitude renouvelé AVANT de s'en servir (marge de 5 minutes).
  Object.assign(state, { refreshToken: 'ghr_a', expiresAt: Date.now() + 2 * 60_000 })
  session.setGithubDataMoving(true)
  assert.equal((await session.listGithubRepos()).length, 1)
  assert.equal(state.refreshCalls, 0)
  assert.equal(state.token, 'gho_a')
})

test('se déconnecter soi-même efface la trace ; jamais connecté : rien à expliquer', async () => {
  const { session, state } = setup()
  assert.equal((await session.getGithubStatus()).lost, null)
  await session.startGithubLogin()
  await session.finishGithubLogin()
  await session.logoutGithub()
  assert.equal(state.record, null)
  assert.equal((await session.getGithubStatus()).lost, null)
})

// Étape 298 (Léo : « en plein chat, on n'a pas le bouton image ») : une capture jointe sur un dépôt ouvert.
test('dépôt ouvert : l’image est lue AVANT le modèle de code, et sa description part avec la demande', async () => {
  const { session, state } = setup({ token: 't', replies: [reply(call('finish', { summary: 'Fait.' }))] })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'Reproduis ce site', { onStatus: () => {}, imageBase64: 'QUJD' })
  assert.deepEqual(state.described, ['QUJD', 'vision-model'])
  assert.deepEqual(state.order, ['vision', 'code'], 'jamais deux modèles chargés à la fois')
  const sent = JSON.stringify(state.prompts[0])
  assert.match(sent, /Reproduis ce site/)
  assert.match(sent, /DESCRIPTION DE LA CAPTURE/)
  assert.doesNotMatch(sent, /QUJD/, 'le modèle de code ne reçoit jamais l’image elle-même')
})

test('dépôt ouvert sans image : rien n’est lu par le modèle de vision', async () => {
  const { session, state } = setup({ token: 't', replies: [reply(call('finish', { summary: 'Fait.' }))] })
  await session.openGithubRepo('leo/projet')
  await session.runGithubAgent('leo/projet', 'Corrige', { onStatus: () => {} })
  assert.equal(state.described, undefined)
})

test('le budget d’historique suit la mémoire du modèle, sans jamais tomber trop bas', () => {
  const { session } = setup()
  assert.equal(session.historyBudgetChars(null), 90_000)
  assert.equal(session.historyBudgetChars(32768), 40_960)
  assert.equal(session.historyBudgetChars(8192), 20_000)
})

/** Étape 287 (Léo : « pouvoir jouer directement et tester un vrai aperçu ») */
test('la page d’accueil du site : index.html à la racine, sinon un dossier de publication, sinon la moins profonde', () => {
  const { session } = setup()
  assert.equal(session.findPreviewEntry(['README.md', 'src/a.js']), null)
  assert.equal(session.findPreviewEntry(['jeu.html', 'index.html', 'docs/index.html']), 'index.html')
  assert.equal(session.findPreviewEntry(['src/index.html', 'docs/index.html', 'README.md']), 'docs/index.html')
  assert.equal(session.findPreviewEntry(['a/b/index.html', 'site/index.html']), 'site/index.html')
  // Même profondeur : le dossier de publication passe avant l'ordre alphabétique.
  assert.equal(session.findPreviewEntry(['assets/index.html', 'site/index.html']), 'site/index.html')
  assert.equal(session.findPreviewEntry(['jeux/snake/index.html', 'jeux/index.html']), 'jeux/index.html')
  assert.equal(session.findPreviewEntry(['b/page.html', 'jeu.html']), 'jeu.html')
  assert.equal(session.findPreviewEntry(['INDEX.HTML']), 'INDEX.HTML')
})

test('l’aperçu sert la version PRÉPARÉE par Jaris, sinon celle de GitHub (lue une seule fois)', async () => {
  const { session, state } = setup({
    token: 't',
    files: { 'README.md': '# Projet\n', 'style.css': 'body { color: red }\n', 'vieux.js': 'x\n' },
    replies: [
      reply(call('write_file', { path: 'index.html', content: '<h1>Snake</h1>' })),
      reply(call('delete_file', { path: 'vieux.js' })),
      reply(call('finish', { summary: 'Site créé.' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  // Pas encore de page : rien à afficher.
  assert.equal(session.githubPreviewEntry('leo/projet'), null)
  await session.runGithubAgent('leo/projet', 'Crée le site', { onStatus: () => {} })
  // La page créée par Jaris, pas encore enregistrée, est déjà jouable.
  assert.equal(session.githubPreviewEntry('leo/projet'), 'index.html')
  assert.equal(await session.readGithubPreviewFile('leo/projet', 'index.html'), '<h1>Snake</h1>')
  assert.equal(await session.readGithubPreviewFile('leo/projet', 'vieux.js'), undefined, 'un fichier supprimé est encore servi')
  assert.equal(await session.readGithubPreviewFile('leo/projet', 'absent.png'), undefined)
  // Les fichiers inchangés viennent de GitHub, en octets (images, polices), et une seule fois.
  assert.equal(String(await session.readGithubPreviewFile('leo/projet', 'style.css')), 'body { color: red }\n')
  await session.readGithubPreviewFile('leo/projet', 'style.css')
  assert.equal(state.byteReads, 1)
  // Un dépôt qui n'est plus ouvert ne sert rien.
  assert.equal(await session.readGithubPreviewFile('leo/autre', 'index.html'), undefined)
})

// Étape 327 (Léo : « avoir apercu et code dans code ») : la vue « Code » lit les mêmes fichiers que l'aperçu — ceux qui
// seraient enregistrés, changements préparés compris.
test('vue « Code » : la liste et le texte des fichiers suivent les changements préparés par Jaris', async () => {
  const { session } = setup({
    token: 't',
    files: { 'README.md': '# Projet\n', 'src/app.js': 'x\n', 'vieux.js': 'y\n' },
    replies: [
      reply(call('write_file', { path: 'index.html', content: '<h1>Snake</h1>' })),
      reply(call('delete_file', { path: 'vieux.js' })),
      reply(call('finish', { summary: 'Site créé.' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  assert.deepEqual(session.listGithubFiles('leo/projet'), ['README.md', 'src/app.js', 'vieux.js'])
  assert.deepEqual(await session.readGithubFile('leo/projet', 'src/app.js'), { text: 'x\n' })
  await session.runGithubAgent('leo/projet', 'Crée le site', { onStatus: () => {} })
  // Le fichier créé y est, le fichier supprimé n'y est plus, et on lit la version préparée.
  assert.deepEqual(session.listGithubFiles('leo/projet'), ['index.html', 'README.md', 'src/app.js'].sort())
  assert.deepEqual(await session.readGithubFile('leo/projet', 'index.html'), { text: '<h1>Snake</h1>' })
  assert.deepEqual(await session.readGithubFile('leo/projet', 'vieux.js'), { text: null, missing: true })
  // Un dépôt qui n'est pas ouvert est refusé avec un message, jamais lu au hasard.
  assert.throws(() => session.listGithubFiles('leo/autre'))
  await assert.rejects(session.readGithubFile('leo/autre', 'README.md'))
})

// Étape 304 (Léo : « l'aperçu montre toujours l'ancien site, et pas le nouveau — je viens de confirmer avec Vercel ») :
// l'aperçu avait déjà lu index.html AVANT le travail ; après l'enregistrement, ce cache le resservait sous le même nom.
test('après un enregistrement sur GitHub, l’aperçu montre la NOUVELLE version, jamais celle lue avant', async () => {
  const { session } = setup({
    token: 't',
    files: { 'index.html': '<h1>Ancien</h1>' },
    replies: [
      reply(call('read_file', { path: 'index.html' })),
      reply(call('edit_file', { path: 'index.html', old_text: 'Ancien', new_text: 'Nouveau' })),
      reply(call('finish', { summary: 'Titre changé.' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  // L'aperçu du site tel qu'il est sur GitHub, avant toute demande.
  assert.equal(String(await session.readGithubPreviewFile('leo/projet', 'index.html')), '<h1>Ancien</h1>')
  await session.runGithubAgent('leo/projet', 'Change le titre', { onStatus: () => {} })
  assert.equal(String(await session.readGithubPreviewFile('leo/projet', 'index.html')), '<h1>Nouveau</h1>')
  await session.commitGithubChanges('leo/projet', 'Change le titre')
  assert.equal(String(await session.readGithubPreviewFile('leo/projet', 'index.html')), '<h1>Nouveau</h1>', 'l’ancien site est revenu dans l’aperçu')
})

// Étape 303 : seul un travail TERMINÉ est enregistré tout seul — limite d'étapes ou échec répété le laissent en attente.
test('« terminé » vient du vrai résultat de l’agent : une limite atteinte ne compte jamais comme terminé', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../electron/services/githubSession.ts', import.meta.url), 'utf8')
  // Le résultat de l'agent, que le dernier contrôle des scripts préparés peut seulement rendre « non terminé ».
  assert.match(source, /let limitReached = outcome\.limitReached\r?$/m)
  assert.match(source, /return \{ summary, view: viewOf\(session\), finished: !limitReached \}/)
  assert.doesNotMatch(source, /limitReached = false/)
})

/**
 * Bug vu en vrai dans le mode Code : `function toggleAlarm(false) {`, aucun bouton qui marche, présenté comme terminé.
 * Un travail terminé partant tout seul sur GitHub, un JavaScript cassé PAR L'AGENT le laisse en attente ; une erreur
 * déjà présente sur GitHub (la session donne sa version d'origine à l'agent) ne l'empêche jamais de terminer.
 */
test('JavaScript cassé par l’agent : jamais « terminé » ; erreur déjà sur GitHub : terminé quand même', async () => {
  const files = { 'jeu.js': "const titre = 'Bonjour'\nfunction cassee( {\n", 'reveil.js': 'function toggleAlarm(on) {}\n' }
  const already = setup({
    token: 't',
    files,
    replies: [
      reply(call('read_file', { path: 'jeu.js' })),
      reply(call('edit_file', { path: 'jeu.js', old_text: 'Bonjour', new_text: 'Salut' })),
      reply(call('finish', { summary: 'Titre changé.' }))
    ]
  })
  await already.session.openGithubRepo('leo/projet')
  const kept = await already.session.runGithubAgent('leo/projet', 'Change le titre', { onStatus: () => {} })
  assert.equal(kept.finished, true, 'une erreur qui était déjà sur GitHub a bloqué la fin du travail')

  const introduced = setup({
    token: 't',
    files,
    replies: [
      reply(call('read_file', { path: 'reveil.js' })),
      reply(call('edit_file', { path: 'reveil.js', old_text: '(on)', new_text: '(false)' }), call('finish', { summary: 'Fait.' })),
      reply(call('finish', { summary: 'Fait.' })),
      reply(call('finish', { summary: 'Fait.' }))
    ]
  })
  await introduced.session.openGithubRepo('leo/projet')
  const stopped = await introduced.session.runGithubAgent('leo/projet', "Ajoute l'alarme", { onStatus: () => {} })
  assert.equal(stopped.finished, false, 'un JavaScript cassé par l’agent serait parti tout seul sur GitHub')
  assert.match(stopped.summary, /reveil\.js/)
  assert.deepEqual(stopped.view.changes.map((change) => change.path), ['reveil.js'], 'le travail préparé reste à vérifier')
  assert.equal(introduced.state.commits.length, 0)
})

/**
 * Relecture adverse : le contrôle ne couvrait que les fichiers de la demande EN COURS. Une demande 1 casse reveil.js
 * (arrêtée, non enregistrée) ; une demande 2 ne touche que style.css puis « finish » : « terminé » envoyait TOUT ce
 * qui est préparé sur GitHub, reveil.js cassé compris.
 */
test('deux demandes de suite : un fichier cassé par la première n’est jamais envoyé par la seconde', async () => {
  const broken = (summary) => reply(call('edit_file', { path: 'reveil.js', old_text: '(on)', new_text: '(false)' }), call('finish', { summary }))
  const { session, state } = setup({
    token: 't',
    files: { 'reveil.js': 'function toggleAlarm(on) {}\n', 'style.css': 'h1 { color: black }\n' },
    replies: [
      // Demande 1 : casse reveil.js et n'arrive jamais à le corriger (deux refus, puis arrêt).
      reply(call('read_file', { path: 'reveil.js' })),
      broken('Alarme ajoutée.'),
      reply(call('finish', { summary: 'Alarme ajoutée.' })),
      reply(call('finish', { summary: 'Alarme ajoutée.' })),
      // Demande 2 : ne touche que style.css, puis « finish » à chaque fois.
      reply(call('read_file', { path: 'style.css' })),
      reply(call('edit_file', { path: 'style.css', old_text: 'black', new_text: 'red' }), call('finish', { summary: 'Couleur changée.' })),
      reply(call('finish', { summary: 'Couleur changée.' })),
      reply(call('finish', { summary: 'Couleur changée.' }))
    ]
  })
  await session.openGithubRepo('leo/projet')
  const first = await session.runGithubAgent('leo/projet', "Ajoute l'alarme", { onStatus: () => {} })
  assert.equal(first.finished, false)
  const second = await session.runGithubAgent('leo/projet', 'Mets le titre en rouge', { onStatus: () => {} })
  assert.equal(second.finished, false, 'le « terminé » de la demande 2 aurait envoyé reveil.js cassé sur GitHub')
  assert.match(second.summary, /reveil\.js/)
  assert.doesNotMatch(second.summary, /Couleur changée/)
  assert.deepEqual(second.view.changes.map((change) => change.path), ['reveil.js', 'style.css'], 'le travail préparé reste à vérifier')
  assert.equal(state.commits.length, 0)
})

test('dernier filet de la session : même un agent qui ne vérifie rien ne peut pas annoncer « terminé » sur un script cassé', async () => {
  // Un agent simulé qui prépare un fichier cassé et répond « terminé » sans contrôle : la session doit le rattraper.
  const careless = {
    runRepoAgent: async (_request, deps) => {
      deps.writeFile('reveil.js', 'function toggleAlarm(false) {}\n')
      return { summary: 'Tout marche !', limitReached: false }
    }
  }
  const { session, state } = setup({ token: 't', files: { 'reveil.js': 'function toggleAlarm(on) {}\n' }, agent: careless })
  await session.openGithubRepo('leo/projet')
  // L'agent simulé n'a jamais lu reveil.js : la session lit elle-même la version de GitHub pour comparer.
  const result = await session.runGithubAgent('leo/projet', "Ajoute l'alarme", { onStatus: () => {} })
  assert.equal(result.finished, false, 'un script cassé est parti tout seul sur GitHub')
  assert.doesNotMatch(result.summary, /Tout marche/)
  assert.match(result.summary, /n'a pas réussi à corriger une erreur dans reveil\.js/)
  assert.match(result.summary, /ligne 1, « Unexpected token 'false' »/)
  assert.equal(state.commits.length, 0)
})
