import * as fsPromises from 'node:fs/promises'
import { loadTsModule } from './load-ts-module.mjs'
import { zipArchiveFor } from './zip-archive-fake.mjs'

/**
 * Étape 564 : le VRAI unpackSpace.ts (place mesurée avant de décompresser un moteur, échec de tar.exe dit en une phrase)
 * pour les tests qui chargent ollamaEngine.ts ou imageGenerator.ts. La place libre du disque est simulée : `null` par
 * défaut (illisible, donc jamais bloquante), pour que ces tests ne dépendent pas du disque de la machine qui les lance.
 */
export function unpackSpaceFor(free = async () => null) {
  return loadTsModule('electron/services/unpackSpace.ts', {
    'fs/promises': fsPromises,
    './modelsLocation': { freeBytes: (path) => free(path) },
    './zipArchive': zipArchiveFor(),
    '../../shared/formatBytes': loadTsModule('shared/formatBytes.ts')
  })
}
