import { open } from 'fs/promises'

/**
 * Étape 554 (CodeQL « Potential file system race condition ») : vérifier la taille d'un fichier par son CHEMIN puis le
 * lire par son chemin laissait un instant où le fichier pouvait être remplacé (plus gros, ou un raccourci vers
 * ailleurs). Ici, un seul descripteur sert à tout : ce qui est mesuré est exactement ce qui est lu, et la lecture
 * s'arrête au-delà de `maxBytes` même si le fichier grandit pendant qu'on le lit.
 */
export type BoundedRead = { bytes: Buffer } | { tooBig: true } | { notFile: true }

export async function readFileUpTo(path: string, maxBytes: number): Promise<BoundedRead> {
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) return { notFile: true }
    if (info.size > maxBytes) return { tooBig: true }
    const chunks: Buffer[] = []
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let total = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) return { tooBig: true }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
    return { bytes: Buffer.concat(chunks, total) }
  } finally {
    await handle.close()
  }
}
