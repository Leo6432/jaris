import { open } from 'fs/promises'
import { freeBytes } from './modelsLocation'
import { formatBytes } from '../../shared/formatBytes'
import { t, type MessageKey } from '../../shared/i18n'

/**
 * Étape 564 (Léo, capture d'un utilisateur du Microsoft Store) : la décompression d'Ollama s'arrêtait au bout d'environ
 * 2 Go sur un disque plein, et Jaris affichait tel quel le mur de sortie de tar.exe (« Can't create '\\?\C:\…dll' »,
 * « Write failed », une ligne par fichier), puis, à l'écran suivant, « Ollama n'est pas lancé : redémarre ton PC ».
 *
 * Ici : la place nécessaire est MESURÉE avant de décompresser (somme exacte des tailles lues dans le répertoire central
 * du .zip, comparée à la place libre du disque), et un échec de tar.exe est traduit en UNE phrase : disque plein (place
 * libre mesurée après l'échec), Windows qui refuse d'écrire (antivirus), ou la première ligne de l'erreur.
 */

/** Marge gardée en plus de la taille décompressée (fichiers temporaires de Windows, journal du moteur). */
export const UNPACK_MARGIN_BYTES = 200 * 1024 ** 2
/** Sous ce seuil après un échec, le disque est considéré comme plein (un antivirus, lui, laisse la place libre). */
export const DISK_FULL_AFTER_FAILURE_BYTES = 512 * 1024 ** 2
const MAX_DETAIL_CHARS = 200

const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL_ENTRY = 0x02014b50

/**
 * Taille totale des fichiers d'un .zip une fois décompressés, lue dans son répertoire central (sans rien décompresser).
 * Gère le format zip64 (paquets de plus de 4 Go ou fichiers de plus de 4 Go). `null` si le fichier n'est pas un zip
 * lisible.
 */
export async function zipUnpackedBytes(zip: string): Promise<number | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(zip, 'r')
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
    let entries = tail.readUInt16LE(eocd + 10)
    let centralSize = tail.readUInt32LE(eocd + 12)
    let centralOffset = tail.readUInt32LE(eocd + 16)
    if (entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      const locator = eocd - 20
      if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR) return null
      const record = Buffer.alloc(56)
      await handle.read(record, 0, 56, Number(tail.readBigUInt64LE(locator + 8)))
      if (record.readUInt32LE(0) !== ZIP64_EOCD) return null
      entries = Number(record.readBigUInt64LE(32))
      centralSize = Number(record.readBigUInt64LE(40))
      centralOffset = Number(record.readBigUInt64LE(48))
    }
    if (centralOffset + centralSize > size || centralSize > 64 * 1024 ** 2) return null
    const central = Buffer.alloc(centralSize)
    await handle.read(central, 0, centralSize, centralOffset)
    let total = 0
    let at = 0
    for (let entry = 0; entry < entries; entry++) {
      if (at + 46 > central.length || central.readUInt32LE(at) !== CENTRAL_ENTRY) return null
      const nameLength = central.readUInt16LE(at + 28)
      const extraLength = central.readUInt16LE(at + 30)
      const commentLength = central.readUInt16LE(at + 32)
      let unpacked = central.readUInt32LE(at + 24)
      if (unpacked === 0xffffffff) {
        // Champ zip64 (identifiant 1) : la vraie taille décompressée est sa première valeur.
        const extraEnd = at + 46 + nameLength + extraLength
        let found: number | null = null
        for (let field = at + 46 + nameLength; field + 4 <= extraEnd; ) {
          const id = central.readUInt16LE(field)
          const length = central.readUInt16LE(field + 2)
          if (id === 1 && length >= 8 && field + 12 <= extraEnd) {
            found = Number(central.readBigUInt64LE(field + 4))
            break
          }
          field += 4 + length
        }
        if (found === null) return null
        unpacked = found
      }
      total += unpacked
      at += 46 + nameLength + extraLength + commentLength
    }
    return total
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Le disque d'un chemin, tel que Léo le voit dans l'Explorateur (« C: ») ; le chemin lui-même ailleurs. */
export function driveOf(path: string): string {
  return /^(?:\\\\\?\\)?([A-Za-z]:)/.exec(path)?.[1]?.toUpperCase() ?? path
}

/** Les messages d'un moteur (Ollama, moteur d'images) : seul le nom change d'une phrase à l'autre. */
export interface UnpackMessages {
  diskFull: MessageKey
  writeRefused: MessageKey
  failed: MessageKey
}

export interface UnpackRoom {
  /** Place nécessaire (taille décompressée + marge), `null` si le zip n'a pas pu être lu. */
  need: number | null
  /** Place libre AVANT de décompresser, `null` si illisible. */
  free: number | null
}

type FreeBytes = (path: string) => Promise<number | null>

function diskFullError(destination: string, need: number, free: number, messages: UnpackMessages): Error {
  return new Error(t(messages.diskFull, { drive: driveOf(destination), need: formatBytes(need), free: formatBytes(free) }))
}

/**
 * Avant de décompresser : mesure la place nécessaire et la place libre. Lève l'erreur « pas assez de place » (avec les
 * deux chiffres) plutôt que de laisser tar.exe remplir le disque puis échouer sur chaque fichier.
 */
export async function checkRoomToUnpack(
  zip: string,
  destination: string,
  messages: UnpackMessages,
  options: { free?: FreeBytes; unpacked?: (zip: string) => Promise<number | null> } = {}
): Promise<UnpackRoom> {
  const unpacked = await (options.unpacked ?? zipUnpackedBytes)(zip)
  const free = await (options.free ?? freeBytes)(destination)
  const need = unpacked === null ? null : unpacked + UNPACK_MARGIN_BYTES
  if (need !== null && free !== null && free < need) throw diskFullError(destination, need, free, messages)
  return { need, free }
}

/** Les lignes utiles de l'erreur de tar.exe (sans « Command failed: … », sans le préfixe « tar.exe: »). */
export function tarErrorLines(err: unknown): string[] {
  const message = err instanceof Error ? err.message : String(err)
  return message
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[^\s:]*tar(?:\.exe)?:\s*)/i, '').trim())
    .filter((line) => line && !/^Command failed:/i.test(line) && !/^Error exit delayed/i.test(line))
}

/**
 * Décompression échouée : la vraie cause, en une phrase. La place libre est relue (les fichiers déjà écrits sont encore
 * là) : presque rien = disque plein. Sinon, un refus d'écrire (« Can't create », « Write failed », accès refusé) est
 * presque toujours l'antivirus. Sinon, la première ligne de l'erreur, jamais tout le mur de tar.exe.
 */
export async function describeUnpackFailure(
  err: unknown,
  destination: string,
  room: UnpackRoom,
  messages: UnpackMessages,
  options: { free?: FreeBytes; folder?: string } = {}
): Promise<Error> {
  const lines = tarErrorLines(err)
  const all = lines.join('\n')
  const freeNow = await (options.free ?? freeBytes)(destination).catch(() => null)
  const saysFull = /no space left|not enough space|disk (?:is )?full|ENOSPC/i.test(all)
  const nearlyFull = freeNow !== null && freeNow < DISK_FULL_AFTER_FAILURE_BYTES
  const freeShown = room.free ?? freeNow
  if ((saysFull || nearlyFull) && room.need !== null && freeShown !== null) {
    return diskFullError(destination, room.need, freeShown, messages)
  }
  // Le chemin complet entre apostrophes (« Can't create '\\?\C:\…' ») ne dit rien de plus que le nom du fichier.
  const detail = (lines[0] ?? (err instanceof Error ? err.message : String(err))).replace(/\s+'[^'\s]*[\\/][^']*'/g, '').slice(0, MAX_DETAIL_CHARS)
  if (/can't create|write failed|permission denied|access is denied|operation not permitted|EPERM|EACCES/i.test(all)) {
    // Le dossier du moteur (celui à autoriser dans l'antivirus), pas le dossier temporaire déjà effacé.
    return new Error(t(messages.writeRefused, { folder: options.folder ?? destination, detail }))
  }
  return new Error(t(messages.failed, { error: detail }))
}
