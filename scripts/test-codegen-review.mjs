import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { posix as posixPath } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { modelChoiceModule } from './load-model-choice.mjs'
import { loadTsModule } from './load-ts-module.mjs'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Étape 561 :
 * 1. Défaut trouvé en lisant le code (audit du harness) : la relecture d'une MODIFICATION recevait la modification
 *    (« il y a un bug ») comme « demande initiale », avec la consigne de SUPPRIMER tout ce qui n'avait pas été
 *    demandé — elle pouvait effacer des fonctionnalités. Elle a maintenant ses propres consignes et les demandes
 *    d'avant ; et une relecture qui ferait disparaître ce que l'application avait déjà est refusée.
 * 2. L'application est lancée en cachette (appRuntimeCheck.ts) ; ses erreurs réelles partent à la réparation.
 */
const source = ts.transpileModule(readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

const page = (body, script = "document.getElementById('go').addEventListener('click', function () {});") =>
  `<!DOCTYPE html>\n<html>\n<head><style>body { margin: 0; }</style></head>\n<body>${body}<script>\n${script}\n</script></body>\n</html>`
const fenced = (html) => `\`\`\`html\n${html}\n\`\`\``

function setup(responses) {
  const calls = []
  const status = []
  const modules = {
    electron: { app: { getPath: () => '/tmp' } },
    './dataLocation': { getDataRoot: () => '/tmp' },
    'fs/promises': { mkdir: async () => {}, writeFile: async () => {}, copyFile: async () => {}, readdir: async () => [], readFile: async () => '' },
    './atomicFile': { writeFileAtomic: async () => {} },
    path: posixPath,
    './ollama': {
      isModelLoaded: async () => true,
      chatWithOllama: async (messages, _tools, _model, _think, _signal, _numCtx, onToken) => {
        calls.push(messages)
        const next = responses.shift()
        if (next === undefined) throw new Error('plus de réponse simulée')
        onToken?.(next)
        return { role: 'assistant', content: next }
      },
      listInstalledModels: async () => ['test-model'],
      pullModelIfMissing: async () => {},
      ModelTooLargeError: class extends Error {},
      DiskFullError: class extends Error {}
    },
    '../../shared/lineDiff': loadTsModule('shared/lineDiff.ts'),
    './scriptSyntax': loadTsModule('electron/services/scriptSyntax.ts', { vm }),
    './hardwareScan': { pickBestCodeModel: async () => 'test-model' },
    './modelChoice': modelChoiceModule,
    './profileStore': { getProfile: async () => ({ codeModel: 'test-model' }) },
    '../config': { config: { ollama: { visionModel: 'vision' } } },
    './vision': { IMAGE_FOR_CODE_SYSTEM_PROMPT: '', describeImage: async () => '' }
  }
  const exports = {}
  vm.runInNewContext(source, {
    exports,
    require: withI18n((name) => modules[name]),
    module: { exports },
    console: { ...console, warn: () => {}, error: () => {} },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout
  })
  return {
    generate: (description, currentHtml, options = {}) => exports.generateApp(description, (line) => status.push(line), currentHtml, undefined, { persist: false, ...options }),
    exports,
    calls,
    status
  }
}

const BEFORE = page('<button id="go">Jouer</button><p id="score">0</p><button id="pause">Pause</button>', [
  'function gagner() { document.getElementById("score").textContent = "1" }',
  'function pause() {}',
  "document.getElementById('go').addEventListener('click', gagner)",
  "document.getElementById('pause').addEventListener('click', pause)"
].join('\n'))
// La modification demandée : le bouton « Jouer » devient « Lancer » — tout le reste est gardé.
const MODIFIED = BEFORE.replace('>Jouer<', '>Lancer<')

test('relecture d’une modification : ses propres consignes, avec les demandes d’avant — jamais « demande initiale : il y a un bug »', async () => {
  const app = setup([fenced(MODIFIED), fenced(MODIFIED)])
  await app.generate('renomme le bouton en Lancer', BEFORE, {
    history: [{ request: 'un jeu avec un score et un bouton pause', reply: '' }]
  })
  const [system, user] = app.calls[1]
  assert.match(system.content, /application web EXISTANTE qui vient d'être MODIFIÉE/)
  assert.match(system.content, /ne supprime RIEN que la dernière demande ne vise pas/)
  assert.doesNotMatch(system.content, /doit être SUPPRIMÉ/)
  assert.match(user.content, /Ce qui avait été demandé pour cette application \(déjà fait\) :\n1\. un jeu avec un score et un bouton pause/)
  assert.match(user.content, /Dernière demande \(la modification\) : renomme le bouton en Lancer/)
  assert.doesNotMatch(user.content, /Demande initiale de l'utilisateur/)
  // La génération elle-même voit aussi ce qui avait été demandé avant.
  assert.match(app.calls[0][1].content, /Demandes précédentes pour cette application \(déjà faites\) :\n1\. un jeu avec un score/)
})

test('une relecture qui ferait disparaître ce que l’application avait (bouton pause, fonction) est refusée', async () => {
  const stripped = MODIFIED.replace('<button id="pause">Pause</button>', '').replace('function pause() {}', '').replace("document.getElementById('pause').addEventListener('click', pause)", '')
  const app = setup([fenced(MODIFIED), fenced(stripped)])
  const result = await app.generate('renomme le bouton en Lancer', BEFORE)
  assert.equal(result.html, MODIFIED, 'la relecture a effacé une fonctionnalité existante')
  assert.ok(app.status.some((line) => /La relecture retirait des éléments de l'application \(#pause, pause\(\)\)/.test(line)), app.status.join('\n'))
})

test('ce que la MODIFICATION a retiré à la demande n’est pas reproché à la relecture', () => {
  const app = setup([])
  const withoutPause = BEFORE.replace('<button id="pause">Pause</button>', '')
  assert.deepEqual([...app.exports.featuresLostInReview(BEFORE, withoutPause, withoutPause)], [])
  assert.deepEqual([...app.exports.featuresLostInReview(BEFORE, MODIFIED, MODIFIED.replace('id="score"', ''))], ['#score'])
  assert.ok(app.exports.appFeatures('<div id="a"></div><script>const f = () => 1; let g = async (x) => x</script>').has('g()'))
})

test('nouvelle application : la relecture garde ses consignes d’origine (retirer ce qui n’a pas été demandé)', async () => {
  const app = setup([fenced(BEFORE), fenced(BEFORE)])
  await app.generate('un jeu', undefined)
  assert.match(app.calls[1][0].content, /doit être SUPPRIMÉ/)
  assert.match(app.calls[1][1].content, /^Demande initiale de l'utilisateur : un jeu/)
})

test('erreur à l’exécution (relevée en lançant l’application) : envoyée à la réparation, corrigée, plus signalée', async () => {
  const broken = page('<button id="go">Jouer</button>', "document.getElementById('go').addEventListener('click', () => lancer())")
  const fixed = page('<button id="go">Jouer</button>', "function lancer() {}\ndocument.getElementById('go').addEventListener('click', () => lancer())")
  const checked = []
  const app = setup([fenced(broken), fenced(broken), fenced(fixed)])
  const result = await app.generate('un jeu', undefined, {
    runtimeCheck: async (html) => {
      checked.push(html)
      return html.includes('function lancer') ? [] : ['Uncaught ReferenceError: lancer is not defined (ligne 3)']
    }
  })
  const repair = app.calls[2][1].content
  assert.match(repair, /erreur à l'exécution \(relevée en lançant la page.*\) : « Uncaught ReferenceError: lancer is not defined \(ligne 3\) »/)
  assert.equal(result.html, fixed)
  assert.equal(result.issues.length, 0)
  assert.equal(checked.length, 2, 'la version réparée doit être relancée pour vérifier')
})

test('erreur à l’exécution que la réparation ne corrige pas : dite à Léo, en mots simples', async () => {
  const broken = page('<button id="go">Jouer</button>', "document.getElementById('go').addEventListener('click', () => lancer())")
  const app = setup([fenced(broken), fenced(broken), fenced(broken)])
  const result = await app.generate('un jeu', undefined, { runtimeCheck: async () => ['Uncaught ReferenceError: lancer is not defined'] })
  assert.equal(result.issues.length, 1)
  assert.match(result.issues[0], /en la lançant, l'application a signalé une erreur.*« Uncaught ReferenceError: lancer is not defined »/)
})

test('une vérification qui plante ne fait jamais échouer la génération ; un script qui ne compile pas n’est pas lancé', async () => {
  const app = setup([fenced(BEFORE), fenced(BEFORE)])
  const result = await app.generate('un jeu', undefined, {
    runtimeCheck: async () => {
      throw new Error('fenêtre impossible')
    }
  })
  assert.equal(result.issues.length, 0)
  const syntax = page('<button id="go">Jouer</button>', 'function (')
  let launched = 0
  const second = setup([fenced(syntax), fenced(syntax), fenced(syntax)])
  await second.generate('un jeu', undefined, {
    runtimeCheck: async () => {
      launched += 1
      return []
    }
  })
  assert.equal(launched, 0)
})
