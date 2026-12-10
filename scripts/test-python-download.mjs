import { withI18n } from './i18n-test-module.mjs'
import { loadTsModule } from './load-ts-module.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

/**
 * Étape 234 (bêta de Jaris) : l'installation de Python passe par le téléchargeur commun (délai d'inactivité,
 * contrôle de taille). Étape 569 : depuis le paquet officiel de python.org (NuGet, signé), empreinte figée.
 */
const source = readFileSync(new URL('../electron/services/pythonRuntime.ts', import.meta.url), 'utf8')

function load() {
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const stub = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : stub), apply: () => stub, construct: () => stub })
  const exports = {}
  // Étape 501 : le détail d'un échec vient du module partagé (le même que pour le test des modèles).
  const failureDetail = loadTsModule('shared/failureDetail.ts')
  vm.runInThisContext(`(function (exports, require, module) {\n${out}\n})`)(exports, withI18n((id) => (id === '../../shared/failureDetail' ? failureDetail : stub)), { exports })
  return exports
}

// Étape 569 (piste B après le rapport Sentry de l'étape 568 : le Contrôle intelligent des applications de Windows 11
// bloquait select.pyd de python-build-standalone, non signé) : le Python OFFICIEL de python.org, publié sur NuGet, signé.
test('étape 569 : Python officiel (NuGet, signé), version et empreinte figées, plus de liste GitHub ni de limite horaire', () => {
  const unix = source.replace(/\r\n/g, '\n')
  const { PYTHON_PACKAGE } = load()
  assert.equal(PYTHON_PACKAGE.version, '3.12.10')
  assert.equal(PYTHON_PACKAGE.url, 'https://api.nuget.org/v3-flatcontainer/python/3.12.10/python.3.12.10.nupkg')
  assert.match(PYTHON_PACKAGE.sha256, /^[0-9a-f]{64}$/)
  assert.ok(!/api\.github\.com|python-build-standalone\/releases/.test(unix.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'plus aucune requête vers GitHub pour Python')
  const install = unix.slice(unix.indexOf('export async function installPythonRuntime'))
  // Téléchargeur commun (délai d'inactivité, taille vérifiée), empreinte vérifiée AVANT de décompresser, zip décompressé par unzipTo.
  assert.match(install, /await downloadToFile\(PYTHON_PACKAGE\.url, archivePath, \{\s*onProgress:/)
  const check = install.indexOf('PYTHON_PACKAGE.sha256')
  // Étape 575 : la porte commune (tar.exe s'il existe, sinon la décompression de Node).
  const extract = install.indexOf('await unzipTo(archivePath, dir)')
  assert.ok(check > 0 && extract > check, 'empreinte vérifiée avant la décompression')
  assert.match(install.slice(check, extract), /rm\(archivePath[\s\S]*py\.badChecksum/, 'fichier faux : effacé, rien installé')
  assert.ok(!/async function download\(/.test(source), 'l’ancienne copie sans délai a disparu')
})

// Étape 497 (Léo, version Store : « installation des dépendances Python échouée (code 1) », rien d'autre) : la vraie
// raison de pip doit arriver jusqu'au message affiché.
test('échec de pip : ses lignes « ERROR » sont gardées dans le message, jamais un simple « code 1 »', () => {
  const { pipFailureDetail } = load()
  const output = [
    'Collecting numpy==2.4.6',
    '  Downloading numpy-2.4.6-cp312-cp312-win_amd64.whl (12.6 MB)',
    'Installing collected packages: numpy, scipy',
    "ERROR: Could not install packages due to an OSError: [WinError 5] Accès refusé: 'C:\\\\Users\\\\x\\\\Jaris\\\\python-runtime\\\\Scripts\\\\f2py.exe'",
    ''
  ]
  assert.match(pipFailureDetail(output), /^ERROR: Could not install packages due to an OSError: \[WinError 5\]/)
  // Sans ligne d'erreur reconnue : les dernières lignes, plutôt que rien.
  assert.equal(pipFailureDetail(['Collecting x', 'Processing y']), 'Collecting x / Processing y')
  assert.equal(pipFailureDetail([]), '')
  const unix = source.replace(/\r\n/g, '\n') // CI Windows en CRLF
  const install = unix.slice(unix.indexOf('async function installDependencies'))
  assert.match(install.slice(0, install.indexOf('\n}\n')), /pipFailureDetail\(output\)/, 'le détail part dans le message d’échec')
})

// Étape 501 (Léo : « Le test s'est arrêté avant la fin (code 1) », rien d'autre) : le test des modèles dit aussi
// POURQUOI il s'est arrêté, avec les dernières lignes d'erreur du script — jamais ses repères internes (##…##).
test('test des modèles arrêté : la vraie raison arrive dans le message, sans les repères internes', () => {
  const { failureDetail } = loadTsModule('shared/failureDetail.ts')
  const lines = ['##TEST_PROGRESS## 3 131', 'Téléchargement de lfm3:1.7b…', 'Error: pull model manifest: 412: this model requires Ollama 0.40.13 or newer', '##EXIT##']
  assert.equal(failureDetail(lines), 'Error: pull model manifest: 412: this model requires Ollama 0.40.13 or newer')
  const runner = readFileSync(new URL('../electron/services/benchmarkRunner.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(runner, /failureDetail\(lastLines\)/, 'le runner garde les dernières lignes du script')
  assert.match(runner, /t\('bench\.testStoppedWhy', \{ code: code \?\? '\?', reason: detail \}\)/, 'et les met dans le message')
})
