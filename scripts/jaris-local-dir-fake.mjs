import * as os from 'node:os'
import * as path from 'node:path'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 500 : le VRAI jarisLocalDir.ts (dossier des moteurs de Jaris), branché sur le faux `process` d'un test : sans lui,
 * il lirait l'environnement du processus de test au lieu du sien. Étape 621 : dans la version Store, il suit la racine de
 * Jaris — celle du storageRoot.ts donné par le test, sinon le dossier du paquet.
 */
export function jarisLocalDirFor(fakeProcess = process, storageRoot = null) {
  const env = () => fakeProcess.env ?? {}
  const packageRoot = () => path.join(env().LOCALAPPDATA ?? os.homedir(), 'Packages', 'Moulard.Jaris_5g9va5hqem6jc', 'LocalCache', 'Jaris')
  const real = loadTsModule('electron/services/jarisLocalDir.ts', {
    os,
    path,
    './storageRoot': storageRoot ?? { getStorageRoot: () => null, storePackageRoot: packageRoot }
  })
  const isStore = () => fakeProcess.windowsStore === true
  return {
    jarisLocalDir: (store = isStore(), from = env(), home = os.homedir()) => real.jarisLocalDir(store, from, home),
    ollamaModelsLink: (store = isStore()) => real.ollamaModelsLink(store),
    voiceModelsEnv: (from = env(), store = isStore()) => real.voiceModelsEnv(from, store)
  }
}
