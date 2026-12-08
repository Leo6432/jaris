import { I18N_MODULES } from './i18n-test-module.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { createRequire } from 'node:module'
import { loadTsModule } from './load-ts-module.mjs'

const nodeRequire = createRequire(import.meta.url)

test('un échec d’Ollama conserve sa vraie raison dans le message final du premier lancement', async () => {
  const source = readFileSync(new URL('../electron/services/firstRunSetup.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const exports = {}
  const reason = 'L’installeur Ollama s’est arrêté avec le code 5. Journal : D:\\Jaris\\downloads\\JarisOllamaSetup.log'
  vm.runInThisContext(`(function(exports, module, require) { ${compiled} })`)(exports, { exports }, (id) => {
    if (id in I18N_MODULES) return I18N_MODULES[id]
    if (id === './dependencyServices') return {
      isOllamaInstalled: async () => false,
      installOllamaSilently: async (onProgress) => { onProgress(reason); return false }
    }
    if (id === './pythonRuntime') return { isPythonRuntimeReady: async () => true }
    if (id === './modelsLocation') return { dropDeadJunctions: async () => [] }
    if (id === './smartAppControl') return { explainIfAppControlBlocks: async (message) => message }
    throw new Error(`Module inattendu : ${id}`)
  })

  const progress = []
  await exports.runFirstRunSetup((event) => progress.push(event))
  const failure = progress.find((event) => event.step === 'ollama' && event.failed)
  assert.ok(failure)
  assert.match(failure.message, /code 5/)
  assert.match(failure.message, /JarisOllamaSetup\.log/)
  assert.doesNotMatch(failure.message, /installer depuis ollama\.com/)
})

// Étape 496 (Léo, version Store : l'ancien Jaris avait laissé des jonctions vers D:\Jaris, effacé) : les jonctions
// mortes sont retirées AVANT d'installer Ollama et Python, sinon les deux échouaient (« disque D: débranché »).
test('étape 496 : sous Windows, les jonctions mortes sont retirées avant toute installation', async () => {
  const source = readFileSync(new URL('../electron/services/firstRunSetup.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  const order = []
  vm.runInThisContext(`(function(exports, module, require, process) { ${compiled} })`)(exports, { exports }, (id) => {
    if (id in I18N_MODULES) return I18N_MODULES[id]
    if (id === './dependencyServices') return {
      isOllamaInstalled: async () => { order.push('lecture'); return false },
      installOllamaSilently: async () => { order.push('ollama'); return true }
    }
    if (id === './pythonRuntime') return { isPythonRuntimeReady: async () => true }
    if (id === './modelsLocation') return { dropDeadJunctions: async () => { order.push('nettoyage'); return [] } }
    if (id === './smartAppControl') return { explainIfAppControlBlocks: async (message) => message }
    throw new Error(`Module inattendu : ${id}`)
  }, { platform: 'win32' })
  await exports.runFirstRunSetup(() => {})
  assert.equal(order[0], 'nettoyage')
  assert.ok(order.includes('ollama'))
})

// Étape 568 (rapport Sentry, version Store, Windows 11) : Python refusé par le Contrôle intelligent des applications. Le
// VRAI module smartAppControl.ts, avec l'état lu dans un faux registre.
test('étape 568 : Python bloqué par le Contrôle intelligent des applications → la vraie erreur ET la cause, avec le chemin pour le désactiver', async () => {
  const sac = loadTsModule('electron/services/smartAppControl.ts', { child_process: {}, path: nodeRequire('path') })
  const source = readFileSync(new URL('../electron/services/firstRunSetup.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const blocked = "installation des dépendances Python échouée (code 1) : ImportError: DLL load failed while importing select: Une stratégie de contrôle d'application a bloqué ce fichier."
  for (const state of ['on', 'off']) {
    const exports = {}
    vm.runInThisContext(`(function(exports, module, require, process) { ${compiled} })`)(exports, { exports }, (id) => {
      if (id in I18N_MODULES) return I18N_MODULES[id]
      if (id === './dependencyServices') return { isOllamaInstalled: async () => true, installOllamaSilently: async () => true }
      if (id === './pythonRuntime') return { isPythonRuntimeReady: async () => false, installPythonRuntime: async () => { throw new Error(blocked) } }
      if (id === './modelsLocation') return { dropDeadJunctions: async () => [] }
      if (id === './smartAppControl') return { explainIfAppControlBlocks: (message) => sac.explainIfAppControlBlocks(message, async () => state) }
      throw new Error(`Module inattendu : ${id}`)
    }, { platform: 'linux' })
    const progress = []
    await exports.runFirstRunSetup((event) => progress.push(event))
    const failure = progress.find((event) => event.step === 'python' && event.failed)
    assert.ok(failure, state)
    assert.match(failure.message, /stratégie de contrôle d'application a bloqué ce fichier/, 'la vraie erreur reste')
    if (state === 'on') {
      assert.match(failure.message, /Contrôle intelligent des applications[\s\S]*Sécurité Windows → Contrôle des applications et du navigateur[\s\S]*Désactivé[\s\S]*ne permet pas de le réactiver/)
    } else {
      assert.doesNotMatch(failure.message, /Contrôle intelligent/, 'désactivé : rien d’inventé')
    }
  }
})

test('étape 568 : état du Contrôle intelligent des applications lu dans le registre (lecture seule), illisible = rien', async () => {
  const sac = loadTsModule('electron/services/smartAppControl.ts', { child_process: {}, path: nodeRequire('path') })
  const out = (value) => `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy\r\n    VerifiedAndReputablePolicyState    REG_DWORD    ${value}\r\n\r\n`
  assert.equal(sac.parseSmartAppControl(out('0x1')), 'on')
  assert.equal(sac.parseSmartAppControl(out('0x0')), 'off')
  assert.equal(sac.parseSmartAppControl(out('0x2')), 'evaluation')
  assert.equal(sac.parseSmartAppControl(out('0x7')), null)
  assert.equal(sac.parseSmartAppControl('ERREUR : le système n’a pas trouvé la clé'), null)
  const calls = []
  const run = async (file, args) => {
    calls.push([file, ...args])
    return out('0x1')
  }
  assert.equal(await sac.readSmartAppControl('win32', run), 'on')
  assert.deepEqual(calls[0].slice(1), ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState'])
  assert.match(calls[0][0], /reg\.exe$/)
  assert.equal(await sac.readSmartAppControl('linux', run), null, 'hors Windows : jamais lu')
  assert.equal(await sac.readSmartAppControl('win32', async () => { throw new Error('refusé') }), null)
})
