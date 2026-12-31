import { copyFile, link, mkdir, open, readdir, rm } from 'fs/promises'
import { join } from 'path'

/** Un morceau de modèle COMPLET d'Ollama : son nom est l'empreinte de son contenu, il n'est jamais modifié sur place. */
const BLOB = /^sha256[-:][0-9a-f]{64}$/
/** Les fiches des modèles ; `manifests-v2` depuis Ollama 0.40 (ollamaModelsVariable.ts). */
const MANIFEST_DIRS = ['manifests', 'manifests-v2']

async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    const path = join(prefix, entry.name)
    if (entry.isDirectory()) files.push(...(await filesUnder(dir, path)))
    else files.push(path)
  }
  return files
}

/**
 * Étape 621 : les modèles de `from` deviennent aussi ceux de `to`, sans recopier un octet — un second nom (« lien dur »)
 * pour chaque morceau. Deux Ollama se partagent ainsi leurs modèles sans dépendre l'un de l'autre : effacer un dossier ne
 * retire que ses noms, la place n'est rendue qu'avec le dernier. Les fiches, réécrites sur place par Ollama, sont copiées.
 *
 * Impossible entre deux disques, et illisible vers le dossier chiffré par Windows d'une application rangée hors du disque
 * de Windows (« n'est pas chiffré comme attendu ») : chaque morceau partagé est donc relu. Au premier refus, tout ce qui a
 * été créé ici est retiré et la réponse est `false` ; `from` n'est jamais modifié.
 */
export async function shareModels(from: string, to: string): Promise<boolean> {
  const created: string[] = []
  const once = async (path: string, make: () => Promise<void>): Promise<void> => {
    try {
      await make()
      created.push(path)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  try {
    await mkdir(join(to, 'blobs'), { recursive: true })
    for (const name of (await readdir(join(from, 'blobs'))).filter((entry) => BLOB.test(entry))) {
      const target = join(to, 'blobs', name)
      await once(target, () => link(join(from, 'blobs', name), target))
      const handle = await open(target, 'r')
      try {
        await handle.read(Buffer.alloc(1), 0, 1, 0)
      } finally {
        await handle.close()
      }
    }
    // Les fiches en dernier : jamais un modèle annoncé dont un morceau manquerait.
    for (const dir of MANIFEST_DIRS) {
      for (const file of await filesUnder(join(from, dir))) {
        const target = join(to, dir, file)
        await mkdir(join(target, '..'), { recursive: true })
        await once(target, async () => {
          await copyFile(join(from, dir, file), target, 1 /* COPYFILE_EXCL */)
        })
      }
    }
    return true
  } catch (err) {
    console.error('[ollama] Modèles non partagés entre les deux dossiers :', err)
    for (const path of created) await rm(path, { force: true }).catch(() => {})
    return false
  }
}
