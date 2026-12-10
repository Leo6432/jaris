import { createRequire } from 'node:module'
import { loadTsModule } from './load-ts-module.mjs'

const nodeRequire = createRequire(import.meta.url)

/**
 * Étape 575 : le VRAI zipArchive.ts (tar.exe s'il démarre, sinon décompression de Node) pour les tests qui chargent
 * ollamaEngine.ts, imageGenerator.ts, pythonRuntime.ts ou unpackSpace.ts. `childProcess` : le faux tar.exe du test
 * (le vrai child_process par défaut).
 */
export function zipArchiveFor(childProcess = nodeRequire('child_process')) {
  const modules = Object.fromEntries(['fs', 'fs/promises', 'path', 'stream', 'stream/promises', 'zlib'].map((id) => [id, nodeRequire(id)]))
  return loadTsModule('electron/services/zipArchive.ts', { ...modules, child_process: childProcess })
}
