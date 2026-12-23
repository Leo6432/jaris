import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import * as nodePath from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { modelChoiceModule } from './load-model-choice.mjs'
import { loadTsModule } from './load-ts-module.mjs'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Étape 560 (Léo, deux captures : « une conversation, a en fait 2 ») : modifier une application créait un NOUVEAU
 * dossier (`<horodatage>-<demande>`), donc une deuxième entrée dans « Récents » — la première avec le début de la
 * conversation, la seconde avec tout. Une modification reste maintenant dans le dossier de son application : la
 * nouvelle version remplace index.html, l'ancienne est gardée dans `versions/`, et l'application remonte en tête.
 *
 * Vrais fichiers dans un dossier temporaire (vrai `fs`, vraies écritures d'un seul tenant d'atomicFile.ts) : c'est
 * ce qui est écrit sur le disque qui fait les entrées de « Récents ».
 */
const source = ts.transpileModule(readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

const html = (label) =>
  '```html\n<!DOCTYPE html>\n<html>\n<head><style>body { margin: 0; }</style></head>\n' +
  `<body><button id="go">${label}</button><script>\n` +
  "document.getElementById('go').addEventListener('click', function () {});\n" +
  '</script></body>\n</html>\n```'

function setup(root, responses) {
  const modules = {
    electron: { app: { getPath: () => root } },
    './dataLocation': { getDataRoot: () => root },
    'fs/promises': fsPromises,
    path: nodePath,
    './atomicFile': loadTsModule('electron/services/atomicFile.ts', { fs, 'fs/promises': fsPromises, path: nodePath }),
    './ollama': {
      contextLimitOf: async () => null,
      fitToModelContext: async (_model, numCtx) => numCtx,
      isModelLoaded: async () => true,
      chatWithOllama: async (_messages, _tools, _model, _think, _signal, _numCtx, onToken) => {
        const next = responses.shift()
        // Plus de réponse : la passe de critique échoue, et le premier jet est gardé (comportement normal).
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
    './appearanceFix': loadTsModule('electron/services/appearanceFix.ts'),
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
  return exports
}

function withRoot(run) {
  const root = mkdtempSync(nodePath.join(tmpdir(), 'jaris-same-app-'))
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

const appsDir = (root) => nodePath.join(root, 'generated-apps')

test('modifier une application reste dans SON dossier : index.html remplacé, ancienne version gardée', () =>
  withRoot(async (root) => {
    const first = setup(root, [html('Version 1')])
    const created = await first.generateApp('reproduit slither io', () => {})
    assert.equal(readdirSync(appsDir(root)).length, 1)
    const folder = nodePath.basename(created.path)
    assert.match(folder, /^\d+-reproduit-slither-io$/)

    const second = setup(root, [html('Version 2')])
    const modified = await second.generateApp('il y a un bug', () => {}, created.html, undefined, { appDir: created.path })

    // Toujours UN seul dossier (avant : un deuxième, « …-il-y-a-un-bug », et deux entrées dans « Récents »).
    assert.deepEqual(readdirSync(appsDir(root)), [folder])
    assert.equal(modified.path, created.path)
    const current = readFileSync(nodePath.join(created.path, 'index.html'), 'utf8')
    assert.match(current, /Version 2/)
    // L'ancienne version n'est jamais perdue.
    const versions = readdirSync(nodePath.join(created.path, 'versions'))
    assert.equal(versions.length, 1)
    assert.match(versions[0], /^\d+\.html$/)
    assert.match(readFileSync(nodePath.join(created.path, 'versions', versions[0]), 'utf8'), /Version 1/)
    // Aucun fichier temporaire laissé par l'écriture d'un seul tenant.
    assert.deepEqual(readdirSync(created.path).sort(), ['index.html', 'versions'])
  }))

test('l’application modifiée garde son nom (première demande) et remonte en tête de « Récents »', () =>
  withRoot(async (root) => {
    const older = nodePath.join(appsDir(root), '1000-reproduit-slither-io')
    const newer = nodePath.join(appsDir(root), '2000-calculatrice')
    for (const dir of [older, newer]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(nodePath.join(dir, 'index.html'), '<!DOCTYPE html><html><body>v1</body></html>')
    }
    const app = setup(root, [html('Version 2')])
    // Comparé en texte : les tableaux du module chargé par vm viennent d'un autre « royaume » (deepEqual échouerait).
    let list = await app.listGeneratedApps()
    assert.equal(list.map((entry) => entry.label).join(' | '), 'calculatrice | reproduit slither io')

    await app.generateApp('il y a un bug', () => {}, '<!DOCTYPE html><html><body>v1</body></html>', undefined, { appDir: older })
    list = await app.listGeneratedApps()
    assert.equal(list.length, 2, 'toujours deux applications, pas trois')
    assert.equal(list.map((entry) => entry.label).join(' | '), 'reproduit slither io | calculatrice')
    assert.ok(list[0].timestamp > 2000, `date du dernier changement : ${list[0].timestamp}`)
    assert.equal(list[1].timestamp, 2000)
  }))

test('une nouvelle application a toujours son propre dossier', () =>
  withRoot(async (root) => {
    // Une réponse par génération : sans seconde réponse, la passe de critique échoue et garde le premier jet.
    const a = await setup(root, [html('A')]).generateApp('un jeu snake', () => {})
    const b = await setup(root, [html('B')]).generateApp('une todo list', () => {})
    assert.notEqual(a.path, b.path)
    assert.equal(readdirSync(appsDir(root)).length, 2)
  }))

test('index.html effacé à la main : la modification le recrée, sans planter', () =>
  withRoot(async (root) => {
    const dir = nodePath.join(appsDir(root), '1000-snake')
    mkdirSync(dir, { recursive: true })
    const app = setup(root, [html('Recréé')])
    await app.generateApp('change la couleur', () => {}, '<!DOCTYPE html><html></html>', undefined, { appDir: dir })
    assert.match(readFileSync(nodePath.join(dir, 'index.html'), 'utf8'), /Recréé/)
    assert.deepEqual(readdirSync(nodePath.join(dir, 'versions')), [])
  }))
