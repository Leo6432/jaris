/**
 * Étape 563 : un dossier du PC ouvert dans le mode Code a un « nom de dépôt » à part — `local:<chemin>` — pour passer
 * par les mêmes écrans et les mêmes canaux qu'un dépôt GitHub ; le main l'aiguille vers le disque (folderSession.ts).
 * Pas de module `path` : l'écran s'en sert aussi, et un chemin Windows doit se lire pareil partout.
 */
export const LOCAL_FOLDER_PREFIX = 'local:'

export const isLocalFolderName = (fullName: string): boolean => fullName.startsWith(LOCAL_FOLDER_PREFIX)

export const localFolderName = (path: string): string => `${LOCAL_FOLDER_PREFIX}${path}`

export const localFolderPath = (fullName: string): string => fullName.slice(LOCAL_FOLDER_PREFIX.length)

/** Ce qui s'affiche : le nom du dossier (« mon-site »), ou le nom du dépôt GitHub tel quel. */
export function repoDisplayName(fullName: string): string {
  if (!isLocalFolderName(fullName)) return fullName
  const parts = localFolderPath(fullName).split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : localFolderPath(fullName)
}
