import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import { jarisLocalDirFor } from './jaris-local-dir-fake.mjs'
import { unpackSpaceFor } from './unpack-space-fake.mjs'
import { zipArchiveFor } from './zip-archive-fake.mjs'

/**
 * Étape 564 (Léo, capture d'un utilisateur du Microsoft Store) : l'installation d'Ollama s'arrêtait sur un disque plein au
 * bout d'environ 2 Go décompressés, et Jaris affichait le mur de sortie de tar.exe (« Can't create … », « Write failed »,
 * une ligne par fichier). Ici : la place nécessaire est lue dans le .zip et comparée à la place libre AVANT de
 * décompresser ; un échec est dit en une phrase (disque plein mesuré, ou antivirus), jamais par le mur.
 */
const nodeRequire = createRequire(import.meta.url)
const GiB = 1024 ** 3
const MiB = 1024 ** 2

/** Un vrai .zip (fichiers « stockés », sans compression), au format zip64 si demandé, avec un commentaire au besoin. */
function buildZip(files, { zip64 = false, comment = Buffer.alloc(0) } = {}) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, size] of files) {
    const nameBytes = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(size, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const data = Buffer.alloc(size, 0x61)
    locals.push(local, nameBytes, data)
    const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0)
    if (zip64) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(16, 2)
      extra.writeBigUInt64LE(BigInt(size), 4)
      extra.writeBigUInt64LE(BigInt(size), 12)
    }
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt32LE(zip64 ? 0xffffffff : size, 20)
    central.writeUInt32LE(zip64 ? 0xffffffff : size, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes, extra)
    offset += 30 + nameBytes.length + size
  }
  const centralDir = Buffer.concat(centrals)
  const tail = []
  if (zip64) {
    const record = Buffer.alloc(56)
    record.writeUInt32LE(0x06064b50, 0)
    record.writeBigUInt64LE(44n, 4)
    record.writeBigUInt64LE(BigInt(files.length), 24)
    record.writeBigUInt64LE(BigInt(files.length), 32)
    record.writeBigUInt64LE(BigInt(centralDir.length), 40)
    record.writeBigUInt64LE(BigInt(offset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(offset + centralDir.length), 8)
    locator.writeUInt32LE(1, 16)
    tail.push(record, locator)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(zip64 ? 0xffff : files.length, 8)
  end.writeUInt16LE(zip64 ? 0xffff : files.length, 10)
  end.writeUInt32LE(zip64 ? 0xffffffff : centralDir.length, 12)
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16)
  end.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...locals, centralDir, ...tail, end, comment])
}

function withZip(bytes, run) {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-unpack-'))
  const zip = join(dir, 'paquet.zip')
  writeFileSync(zip, bytes)
  return Promise.resolve(run(zip, dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

const space = unpackSpaceFor()
const MESSAGES = { diskFull: 'ollamaEngine.diskFull', writeRefused: 'ollamaEngine.writeRefused', failed: 'ollamaEngine.unzipFailed' }
const STAGING = 'C:\\Users\\Vuk\\Jaris\\ollama-engine\\versions\\0.40.21.partial'
const ENGINE = 'C:\\Users\\Vuk\\Jaris\\ollama-engine'

// La sortie de tar.exe de la capture (une ligne par fichier, le chemin complet entre apostrophes).
const TAR_WALL = [
  `Command failed: C:\\Windows\\System32\\tar.exe -xf ${ENGINE}\\download\\ollama-0.40.21.zip -C ${STAGING}`,
  `tar.exe: lib/ollama/cuda_v13/nvJitLink_130_0.dll: Can't create '\\\\?\\${STAGING}\\lib\\ollama\\cuda_v13\\nvJitLink_130_0.dll'`,
  'tar.exe: lib/ollama/ggml-base.dll: Write failed',
  `tar.exe: lib/ollama/GO_LICENSE: Can't create '\\\\?\\${STAGING}\\lib\\ollama\\GO_LICENSE'`,
  'tar.exe: Error exit delayed from previous errors.'
].join('\n')

test('taille décompressée lue dans le .zip : normal, zip64, faux « fin d’archive » dans le commentaire ; null si ce n’est pas un zip', async () => {
  await withZip(buildZip([['lib/ollama/a.dll', 1000], ['ollama.exe', 234]]), async (zip) => {
    assert.equal(await space.zipUnpackedBytes(zip), 1234)
  })
  await withZip(buildZip([['gros.bin', 4096], ['petit', 7]], { zip64: true }), async (zip) => {
    assert.equal(await space.zipUnpackedBytes(zip), 4103)
  })
  const fakeEnd = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(40), Buffer.from(' commentaire')])
  await withZip(buildZip([['a', 500]], { comment: fakeEnd }), async (zip) => {
    assert.equal(await space.zipUnpackedBytes(zip), 500)
  })
  await withZip(Buffer.from('paquet officiel 0.40.5'), async (zip) => {
    assert.equal(await space.zipUnpackedBytes(zip), null)
  })
  const whole = buildZip([['a', 500]])
  await withZip(whole.subarray(0, whole.length - 10), async (zip) => {
    assert.equal(await space.zipUnpackedBytes(zip), null, 'un paquet tronqué n’est pas lu comme vide')
  })
})

test('pas assez de place AVANT de décompresser : refusé avec le disque, la place nécessaire et la place libre', async () => {
  const room = (free, unpacked) => space.checkRoomToUnpack('paquet.zip', STAGING, MESSAGES, { free: async () => free, unpacked: async () => unpacked })
  await assert.rejects(room(1.5 * GiB, 2.4 * GiB), (err) => {
    assert.equal(
      err.message,
      'Pas assez de place sur le disque C: pour installer Ollama : il faut 2,6 Go de libre, il reste 1,5 Go. Fais de la place (jeux ou programmes inutilisés, corbeille), puis réessaie.'
    )
    return true
  })
  assert.deepEqual(await room(10 * GiB, 2.4 * GiB), { need: 2.4 * GiB + 200 * MiB, free: 10 * GiB })
  // Une mesure impossible ne bloque jamais l'installation.
  assert.deepEqual(await room(null, 2.4 * GiB), { need: 2.4 * GiB + 200 * MiB, free: null })
  assert.deepEqual(await room(1 * GiB, null), { need: null, free: 1 * GiB })
})

test('échec de tar.exe sur un disque plein (place mesurée après) → « pas assez de place », jamais le mur', async () => {
  const room = { need: 2.4 * GiB + 200 * MiB, free: 3.9 * GiB }
  const err = await space.describeUnpackFailure(new Error(TAR_WALL), STAGING, room, MESSAGES, { free: async () => 3 * MiB, folder: ENGINE })
  assert.equal(err.message, 'Pas assez de place sur le disque C: pour installer Ollama : il faut 2,6 Go de libre, il reste 3,9 Go. Fais de la place (jeux ou programmes inutilisés, corbeille), puis réessaie.')
})

test('échec de tar.exe avec de la place libre → Windows a refusé d’écrire (antivirus), une seule ligne de détail', async () => {
  const room = { need: 2.4 * GiB, free: 40 * GiB }
  const err = await space.describeUnpackFailure(new Error(TAR_WALL), STAGING, room, MESSAGES, { free: async () => 38 * GiB, folder: ENGINE })
  assert.equal(
    err.message,
    "Windows a refusé d'écrire les fichiers d'Ollama dans C:\\Users\\Vuk\\Jaris\\ollama-engine, très souvent à cause de l'antivirus. Autorise Jaris dans ton antivirus, puis réessaie. Détail : lib/ollama/cuda_v13/nvJitLink_130_0.dll: Can't create"
  )
})

test('autre échec (paquet abîmé) → la première ligne seulement ; « no space left » dit disque plein même sans mesure', async () => {
  const damaged = await space.describeUnpackFailure(new Error('Command failed: tar.exe -xf x\ntar.exe: Truncated input file (needed 512 bytes, only 0 available)\ntar.exe: Error exit delayed from previous errors.'), STAGING, { need: GiB, free: 9 * GiB }, MESSAGES, { free: async () => 9 * GiB })
  assert.equal(damaged.message, 'Impossible de décompresser Ollama : Truncated input file (needed 512 bytes, only 0 available)')
  const full = await space.describeUnpackFailure(new Error('tar: ollama.exe: Write failed: No space left on device'), 'D:\\Jaris', { need: GiB, free: 512 * MiB }, MESSAGES, { free: async () => null })
  assert.match(full.message, /^Pas assez de place sur le disque D: pour installer Ollama : il faut 1,0 Go de libre, il reste 512 Mo\./)
  // Aucune place mesurée : jamais un chiffre inventé, la vraie ligne de tar.exe.
  const unknown = await space.describeUnpackFailure(new Error('tar: ollama.exe: Write failed: No space left on device'), 'D:\\Jaris', { need: GiB, free: null }, MESSAGES, { free: async () => null })
  assert.equal(unknown.message, "Windows a refusé d'écrire les fichiers d'Ollama dans D:\\Jaris, très souvent à cause de l'antivirus. Autorise Jaris dans ton antivirus, puis réessaie. Détail : ollama.exe: Write failed: No space left on device")
})

test('le disque d’un chemin Windows, tel que dans l’Explorateur', () => {
  assert.equal(space.driveOf('\\\\?\\c:\\Users\\Vuk'), 'C:')
  assert.equal(space.driveOf('D:\\Jaris'), 'D:')
  assert.equal(space.driveOf('/home/leo'), '/home/leo')
})

test('installation d’Ollama : place insuffisante → rien n’est décompressé, le paquet vérifié est gardé pour le prochain essai', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jaris-engine-space-'))
  try {
    const engine = loadTsModule('electron/services/ollamaEngine.ts', {
      './systemResources': { detectRamGb: () => 16, promptCacheGb: (ram) => ram / 16, CONTEXT_CHECKPOINTS: 4 },
      './jarisLocalDir': jarisLocalDirFor(),
      './modelSharing': { shareModels: async () => false },
      crypto: nodeRequire('crypto'),
      child_process: nodeRequire('child_process'),
      fs: nodeRequire('fs'),
      'fs/promises': nodeRequire('fs/promises'),
      os: nodeRequire('os'),
      path: nodeRequire('path'),
      './download': { downloadToFile: async () => undefined },
      './ollamaModelsVariable': { countOllamaModels: async () => 0 },
      './unpackSpace': space,
      './zipArchive': zipArchiveFor()
    })
    let extracted = 0
    const release = { version: '0.40.21', url: 'https://example.test/ollama.zip', sha256: 'a'.repeat(64) }
    await assert.rejects(
      engine.installEngineVersion(release, () => {}, {
        root,
        deps: {
          download: async (_url, destination) => writeFileSync(destination, 'paquet'),
          hash: async () => 'a'.repeat(64),
          extract: async () => {
            extracted++
          },
          freeBytes: async () => 1.5 * GiB,
          unpackedBytes: async () => 2.4 * GiB
        }
      }),
      /Pas assez de place sur le disque .* pour installer Ollama : il faut 2,6 Go de libre, il reste 1,5 Go/
    )
    assert.equal(extracted, 0, 'tar.exe ne doit pas remplir le disque pour rien')
    assert.ok(existsSync(join(root, 'download', 'ollama-0.40.21.zip')), 'le paquet de 1,7 Go reste : pas de nouveau téléchargement')
    assert.ok(!existsSync(join(root, 'versions', '0.40.21.partial')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
