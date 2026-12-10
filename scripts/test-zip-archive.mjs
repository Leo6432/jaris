import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import { zipArchiveFor } from './zip-archive-fake.mjs'

/**
 * Étape 575 (Sentry : « spawn C:\Windows\System32\tar.exe ENOENT » pour Ollama, « spawn tar ENOENT » pour Python, sur un
 * PC sans tar.exe) : la porte commune `unzipTo` prend tar.exe s'il démarre, sinon la décompression de Node
 * (`extractZip`). Les .zip sont écrits ici octet par octet (la CI Windows n'a pas de programme zip) : stocké, deflate,
 * dossiers, fichier vide, zip64 — plus les cas qui doivent tout arrêter (nom qui sort du dossier, fichier abîmé).
 */

/** Un .zip minimal mais conforme. `zip64` : tailles et position rangées dans le champ zip64, comme les gros paquets. */
function makeZip(files, { zip64 = false, corruptCrc = false } = {}) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data = Buffer.alloc(0), method = 8 } of files) {
    const isDir = name.endsWith('/')
    const raw = Buffer.from(data)
    const body = isDir ? Buffer.alloc(0) : method === 8 ? deflateRawSync(raw) : raw
    const crc = isDir ? 0 : (crc32(raw) ^ (corruptCrc ? 1 : 0)) >>> 0
    const nameBytes = Buffer.from(name, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(isDir ? 0 : method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    locals.push(local, nameBytes, body)
    const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0)
    if (zip64) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(raw.length), 4)
      extra.writeBigUInt64LE(BigInt(body.length), 12)
      extra.writeBigUInt64LE(BigInt(offset), 20)
    }
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(45, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt16LE(isDir ? 0 : method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(zip64 ? 0xffffffff : body.length, 20)
    central.writeUInt32LE(zip64 ? 0xffffffff : raw.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt32LE(zip64 ? 0xffffffff : offset, 42)
    centrals.push(central, nameBytes, extra)
    offset += local.length + nameBytes.length + body.length
  }
  const centralBytes = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBytes.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBytes, eocd])
}

const PAYLOAD = Buffer.from('ollama '.repeat(5000))
const FILES = [
  { name: 'lib/', data: '' },
  { name: 'lib/ollama/ggml-base.dll', data: PAYLOAD },
  { name: 'ollama.exe', data: 'MZ exe', method: 0 },
  { name: 'tools/python.exe', data: 'python' },
  { name: 'vide.txt', data: '' },
  { name: 'Électron/é.txt', data: 'accents' }
]

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-zip-'))
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function checkExtracted(out) {
  assert.equal(readFileSync(join(out, 'lib', 'ollama', 'ggml-base.dll')).equals(PAYLOAD), true, 'deflate')
  assert.equal(readFileSync(join(out, 'ollama.exe'), 'utf8'), 'MZ exe', 'stocké')
  assert.equal(readFileSync(join(out, 'tools', 'python.exe'), 'utf8'), 'python')
  assert.equal(readFileSync(join(out, 'vide.txt'), 'utf8'), '', 'fichier vide')
  assert.equal(readFileSync(join(out, 'Électron', 'é.txt'), 'utf8'), 'accents', 'nom en UTF-8')
}

for (const zip64 of [false, true]) {
  test(`extractZip : stocké, deflate, dossiers, fichier vide, accents${zip64 ? ' — format zip64' : ''}`, () =>
    withDir(async (dir) => {
      const { extractZip } = zipArchiveFor()
      const zip = join(dir, 'paquet.zip')
      writeFileSync(zip, makeZip(FILES, { zip64 }))
      const out = join(dir, 'out')
      await extractZip(zip, out)
      checkExtracted(out)
    }))
}

test('extractZip : la taille décompressée lue par unpackSpace vient de la même lecture du format', () =>
  withDir(async (dir) => {
    const { readZipEntries } = zipArchiveFor()
    const zip = join(dir, 'paquet.zip')
    writeFileSync(zip, makeZip(FILES, { zip64: true }))
    const { open } = await import('node:fs/promises')
    const handle = await open(zip, 'r')
    try {
      const entries = await readZipEntries(handle)
      assert.equal(entries.length, FILES.length)
      assert.equal(entries.reduce((sum, e) => sum + e.size, 0), PAYLOAD.length + 6 + 6 + 7)
    } finally {
      await handle.close()
    }
  }))

test('extractZip : un nom qui sort du dossier arrête tout, rien n’est écrit ailleurs', () =>
  withDir(async (dir) => {
    const { extractZip } = zipArchiveFor()
    for (const name of ['../dehors.txt', 'a/../../dehors.txt', '..\\dehors.txt', '/abs.txt', 'C:/abs.txt']) {
      const zip = join(dir, 'piege.zip')
      writeFileSync(zip, makeZip([{ name, data: 'pirate' }]))
      const out = join(dir, 'out')
      await assert.rejects(extractZip(zip, out), /outside the destination/, name)
      assert.equal(existsSync(join(dir, 'dehors.txt')), false, name)
    }
  }))

test('extractZip : un fichier abîmé (empreinte fausse) ou qui n’est pas un zip est refusé', () =>
  withDir(async (dir) => {
    const { extractZip } = zipArchiveFor()
    const zip = join(dir, 'abime.zip')
    writeFileSync(zip, makeZip(FILES, { corruptCrc: true }))
    await assert.rejects(extractZip(zip, join(dir, 'out')), /damaged archive/)
    writeFileSync(zip, 'pas un zip')
    await assert.rejects(extractZip(zip, join(dir, 'out2')), /not a readable zip/)
  }))

/** Un faux child_process : execFile échoue comme le vrai quand tar.exe manque, ou comme tar.exe qui échoue. */
function fakeChildProcess(outcome, calls) {
  return {
    execFile(file, args, _options, callback) {
      calls.push([file, ...args])
      if (outcome === 'missing') {
        const err = Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT', errno: -4058, syscall: `spawn ${file}`, path: file })
        setImmediate(() => callback(err))
      } else if (outcome === 'fails') {
        setImmediate(() => callback(Object.assign(new Error(`Command failed: ${file}\ntar.exe: lib/x.dll: Can't create 'x'`), { code: 1 })))
      } else {
        setImmediate(() => callback(null, '', ''))
      }
    }
  }
}

test('unzipTo : tar.exe absent (« spawn … ENOENT », le cas de Sentry) → décompression de Node, le paquet est installé', () =>
  withDir(async (dir) => {
    const calls = []
    const { unzipTo } = zipArchiveFor(fakeChildProcess('missing', calls))
    const zip = join(dir, 'ollama.zip')
    writeFileSync(zip, makeZip(FILES))
    const out = join(dir, 'out')
    await unzipTo(zip, out)
    assert.equal(calls.length, 1, 'tar.exe essayé une fois')
    assert.deepEqual(calls[0].slice(1), ['-xf', zip, '-C', out])
    checkExtracted(out)
  }))

test('unzipTo : tar.exe présent → c’est lui qui décompresse ; s’il échoue, sa vraie erreur remonte (pas de second essai)', () =>
  withDir(async (dir) => {
    const zip = join(dir, 'ollama.zip')
    writeFileSync(zip, makeZip(FILES))
    const okCalls = []
    await zipArchiveFor(fakeChildProcess('ok', okCalls)).unzipTo(zip, join(dir, 'a'))
    assert.equal(okCalls.length, 1)
    assert.equal(existsSync(join(dir, 'a', 'ollama.exe')), false, 'Node n’a rien décompressé : tar.exe l’a fait')
    const failCalls = []
    await assert.rejects(zipArchiveFor(fakeChildProcess('fails', failCalls)).unzipTo(zip, join(dir, 'b')), /Can't create/)
    assert.equal(existsSync(join(dir, 'b')) && readdirSync(join(dir, 'b')).length > 0, false, 'pas de décompression de secours après une vraie erreur de tar.exe')
  }))

test('les trois installations (Ollama, Python, moteur d’images) passent par la porte commune, plus aucun tar.exe en direct', () => {
  for (const file of ['ollamaEngine.ts', 'pythonRuntime.ts', 'imageGenerator.ts']) {
    const source = readFileSync(join('electron', 'services', file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.match(source, /unzipTo\b/, `${file} : unzipTo`)
    assert.doesNotMatch(source, /'tar(?:\.exe)?'/, `${file} : plus de tar en direct`)
  }
})
