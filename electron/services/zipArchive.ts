import { execFile } from 'child_process'
import { createReadStream, createWriteStream } from 'fs'
import { mkdir, open } from 'fs/promises'
import { dirname, join, resolve, sep } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { crc32, createInflateRaw } from 'zlib'

/**
 * Étape 575 (Sentry, Léo : un PC sous Windows 11 26200 sans `C:\Windows\System32\tar.exe` — « spawn …tar.exe ENOENT »
 * pour Ollama, « spawn tar ENOENT » pour Python) : Jaris décompressait ses trois paquets .zip (Ollama, Python, moteur
 * d'images) avec le tar.exe de Windows, présent d'habitude depuis Windows 10 1803 mais absent sur certains PC (Windows
 * allégés, composant retiré). Une seule porte maintenant, `unzipTo` : tar.exe quand il est là (rapide, éprouvé), sinon
 * la décompression de Node lui-même (`extractZip`, sans aucun programme de Windows).
 */

const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL_ENTRY = 0x02014b50
const LOCAL_ENTRY = 0x04034b50

export interface ZipEntry {
  name: string
  method: number
  flags: number
  crc: number
  compressedSize: number
  size: number
  localOffset: number
}

type Handle = Awaited<ReturnType<typeof open>>

/** Les valeurs zip64 (identifiant 1) d'une entrée, dans l'ordre où le format les range. */
function zip64Values(central: Buffer, from: number, to: number): bigint[] {
  for (let field = from; field + 4 <= to; ) {
    const id = central.readUInt16LE(field)
    const length = central.readUInt16LE(field + 2)
    if (id === 1) {
      const values: bigint[] = []
      for (let at = field + 4; at + 8 <= Math.min(field + 4 + length, to); at += 8) values.push(central.readBigUInt64LE(at))
      return values
    }
    field += 4 + length
  }
  return []
}

/**
 * Le répertoire central d'un .zip (zip64 compris), sans rien décompresser. `null` si le fichier n'est pas un zip lisible.
 * La seule lecture du format dans Jaris : la place à prévoir (unpackSpace.ts) et la décompression passent par elle.
 */
export async function readZipEntries(handle: Handle): Promise<ZipEntry[] | null> {
  const size = (await handle.stat()).size
  const tailLength = Math.min(size, 65_557)
  const tail = Buffer.alloc(tailLength)
  await handle.read(tail, 0, tailLength, size - tailLength)
  let eocd = -1
  // La fin d'archive (EOCD) est suivie de son commentaire et de rien d'autre : un « PK\x05\x06 » écrit DANS le
  // commentaire n'est pas pris pour elle.
  for (let i = tailLength - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD && i + 22 + tail.readUInt16LE(i + 20) === tailLength) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  let count = tail.readUInt16LE(eocd + 10)
  let centralSize = tail.readUInt32LE(eocd + 12)
  let centralOffset = tail.readUInt32LE(eocd + 16)
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    const locator = eocd - 20
    if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR) return null
    const record = Buffer.alloc(56)
    await handle.read(record, 0, 56, Number(tail.readBigUInt64LE(locator + 8)))
    if (record.readUInt32LE(0) !== ZIP64_EOCD) return null
    count = Number(record.readBigUInt64LE(32))
    centralSize = Number(record.readBigUInt64LE(40))
    centralOffset = Number(record.readBigUInt64LE(48))
  }
  if (centralOffset + centralSize > size || centralSize > 64 * 1024 ** 2) return null
  const central = Buffer.alloc(centralSize)
  await handle.read(central, 0, centralSize, centralOffset)
  const entries: ZipEntry[] = []
  let at = 0
  for (let index = 0; index < count; index++) {
    if (at + 46 > central.length || central.readUInt32LE(at) !== CENTRAL_ENTRY) return null
    const flags = central.readUInt16LE(at + 8)
    const nameLength = central.readUInt16LE(at + 28)
    const extraLength = central.readUInt16LE(at + 30)
    const commentLength = central.readUInt16LE(at + 32)
    let size32: number | bigint = central.readUInt32LE(at + 24)
    let compressed32: number | bigint = central.readUInt32LE(at + 20)
    let offset32: number | bigint = central.readUInt32LE(at + 42)
    const nameStart = at + 46
    // Zip64 : seules les valeurs « pleines » (0xffffffff) sont dans le champ, dans l'ordre taille, taille compressée,
    // position.
    const values = zip64Values(central, nameStart + nameLength, nameStart + nameLength + extraLength)
    let next = 0
    if (size32 === 0xffffffff) size32 = values[next++] ?? -1n
    if (compressed32 === 0xffffffff) compressed32 = values[next++] ?? -1n
    if (offset32 === 0xffffffff) offset32 = values[next++] ?? -1n
    if (size32 === -1n || compressed32 === -1n || offset32 === -1n) return null
    const nameBytes = central.subarray(nameStart, nameStart + nameLength)
    entries.push({
      // Bit 11 : nom en UTF-8 ; sinon l'ancien codage des zip (les paquets de Jaris n'ont que des noms ASCII).
      name: nameBytes.toString(flags & 0x800 ? 'utf8' : 'latin1'),
      method: central.readUInt16LE(at + 10),
      flags,
      crc: central.readUInt32LE(at + 16),
      compressedSize: Number(compressed32),
      size: Number(size32),
      localOffset: Number(offset32)
    })
    at = nameStart + nameLength + extraLength + commentLength
  }
  return entries
}

/** Compte les octets et calcule l'empreinte CRC-32 de ce qui passe. */
function checker(): Transform & { bytes: number; crc: number } {
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      stream.bytes += chunk.length
      stream.crc = crc32(chunk, stream.crc)
      done(null, chunk)
    }
  }) as Transform & { bytes: number; crc: number }
  stream.bytes = 0
  stream.crc = 0
  return stream
}

/**
 * Décompresse un .zip dans `destination` avec Node seul (méthodes « stocké » et « deflate », zip64). Chaque fichier
 * est relu par morceaux (un paquet d'Ollama fait plusieurs Go), sa taille et son empreinte CRC-32 vérifiées. Un nom qui
 * sortirait du dossier (« ../ », chemin absolu) arrête tout : rien n'est jamais écrit ailleurs.
 */
export async function extractZip(zip: string, destination: string): Promise<void> {
  const root = resolve(destination)
  const handle = await open(zip, 'r')
  let entries: ZipEntry[] | null
  try {
    entries = await readZipEntries(handle)
    if (!entries) throw new Error(`${zip}: not a readable zip archive`)
    for (const entry of entries) {
      const name = entry.name.replace(/\\/g, '/')
      const target = resolve(root, name)
      if (/^[a-zA-Z]:|^\//.test(name) || (target !== root && !target.startsWith(root + sep))) {
        throw new Error(`${entry.name}: path outside the destination folder`)
      }
      if (name.endsWith('/')) {
        await mkdir(target, { recursive: true })
        continue
      }
      if (entry.flags & 0x1) throw new Error(`${entry.name}: encrypted entry`)
      if (entry.method !== 0 && entry.method !== 8) throw new Error(`${entry.name}: unsupported compression method ${entry.method}`)
      const local = Buffer.alloc(30)
      await handle.read(local, 0, 30, entry.localOffset)
      if (local.readUInt32LE(0) !== LOCAL_ENTRY) throw new Error(`${entry.name}: damaged archive`)
      const dataStart = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
      await mkdir(dirname(target), { recursive: true })
      const check = checker()
      const source =
        entry.compressedSize > 0 ? createReadStream(zip, { start: dataStart, end: dataStart + entry.compressedSize - 1 }) : Readable.from([])
      if (entry.method === 8 && entry.compressedSize > 0) {
        await pipeline(source, createInflateRaw(), check, createWriteStream(target))
      } else {
        await pipeline(source, check, createWriteStream(target))
      }
      if (check.bytes !== entry.size || (check.crc >>> 0) !== entry.crc) throw new Error(`${entry.name}: damaged archive (size or checksum)`)
    }
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Le tar.exe de Windows (bsdtar, qui lit les .zip), ou `tar` ailleurs. */
export function systemTar(): string {
  return process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
}

function runTar(zip: string, destination: string): Promise<void> {
  return new Promise((done, fail) => {
    execFile(systemTar(), ['-xf', zip, '-C', destination], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err) => (err ? fail(err) : done()))
  })
}

/**
 * La seule porte pour décompresser un paquet .zip : tar.exe s'il démarre ; s'il est introuvable (« spawn … ENOENT »,
 * jamais une erreur de tar.exe lui-même, qui garde son vrai message), la décompression de Node.
 */
export async function unzipTo(zip: string, destination: string): Promise<void> {
  try {
    await runTar(zip, destination)
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === 'ENOENT' && /spawn/i.test(String((err as NodeJS.ErrnoException).syscall ?? (err as Error).message))
    if (!missing) throw err
    await extractZip(zip, destination)
  }
}
