import { IMAGE_TYPES_BY_EXTENSION, type PickedImageFile } from '../../shared/ipc'
import { t } from '../../shared/i18n'

/**
 * Pièce jointe image du Chat et du mode Code (étape 91).
 *
 * Le fichier choisi par Léo n'est JAMAIS envoyé tel quel : une photo de téléphone ou une capture 4K pèse
 * plusieurs mégaoctets, qui devraient traverser l'IPC puis être encodés en base64 (+33%) avant d'arriver au
 * modèle de vision — pour un gain nul. `vision.ts` réduit déjà ses captures d'écran à 1280px de large pour
 * exactement cette raison ("une résolution plus modeste suffit largement à lire du texte ou décrire une
 * fenêtre") : la même limite est reprise ici pour que les deux chemins vers le modèle de vision (capture
 * d'écran et image jointe) lui envoient des images de taille comparable.
 */
export const MAX_IMAGE_WIDTH = 1280

/**
 * Formats acceptés au collage et au glisser-déposer. Dérivés de la table PARTAGÉE avec le main process
 * (shared/ipc.ts) plutôt que réécrits ici : le sélecteur natif filtre par extension, ce chemin-ci teste un
 * type MIME — deux vocabulaires pour une seule et même liste de formats, qui doivent rester d'accord.
 */
export const ACCEPTED_IMAGE_TYPES = [...new Set(Object.values(IMAGE_TYPES_BY_EXTENSION))]

export interface ImageAttachment {
  /** Pour l'aperçu dans l'interface (`<img src>`), jamais envoyé au modèle tel quel. */
  dataUrl: string
  /** Uniquement les octets encodés, sans le préfixe `data:image/...;base64,` : ce qu'attend Ollama. */
  base64: string
  /** Nom du fichier d'origine, affiché sous l'aperçu (vide pour une image collée). */
  name: string
}

/**
 * Taille de rendu d'une image pour qu'elle tienne dans `max` de large SANS jamais l'agrandir : une petite
 * image (icône, capture d'une fenêtre étroite) doit rester à sa taille d'origine plutôt qu'être étirée, ce
 * qui n'ajouterait aucun détail pour le modèle tout en gonflant le poids envoyé.
 *
 * Fonction pure, séparée du reste (qui a besoin d'un vrai `canvas`, donc d'un navigateur) précisément pour
 * être testable directement — scripts/test-image-attachment.mjs.
 */
export function computeScaledSize(
  width: number,
  height: number,
  max: number = MAX_IMAGE_WIDTH
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(t('attachment.badSize'))
  }
  if (width <= max) return { width: Math.round(width), height: Math.round(height) }
  return { width: max, height: Math.max(1, Math.round((height / width) * max)) }
}

/** Vrai si ce fichier/ce presse-papier contient une image que le modèle de vision saura lire. */
export function isSupportedImageType(type: string): boolean {
  return ACCEPTED_IMAGE_TYPES.includes(type.toLowerCase())
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(t('attachment.notImage')))
    image.src = dataUrl
  })
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(t('attachment.unreadable')))
    reader.readAsDataURL(file)
  })
}

/**
 * Lit un fichier image, le réduit si besoin (voir MAX_IMAGE_WIDTH) et renvoie de quoi l'afficher ET
 * l'envoyer. Ré-encodé en JPEG : le modèle de vision se moque de la transparence, et un JPEG de qualité 0,85
 * pèse plusieurs fois moins qu'un PNG à contenu égal — ce qui compte vraiment ici, puisque l'image traverse
 * l'IPC puis la requête HTTP vers Ollama.
 */
export async function fileToImageAttachment(file: File | Blob, name = ''): Promise<ImageAttachment> {
  if (!isSupportedImageType(file.type)) {
    throw new Error(t('attachment.unsupported', { type: file.type || t('attachment.unknownType') }))
  }
  return renderToAttachment(await readAsDataUrl(file), name)
}

/**
 * Même chose pour un fichier choisi via le sélecteur NATIF (main process, voir `pickImageFile`) : les
 * octets arrivent déjà lus, il ne reste que la réduction — délibérément la MÊME (renderToAttachment) que le
 * collage et le glisser-déposer, pour qu'il n'existe qu'une seule implémentation du redimensionnement.
 */
export async function pickedFileToImageAttachment(picked: PickedImageFile): Promise<ImageAttachment> {
  if (!isSupportedImageType(picked.type)) {
    throw new Error(t('attachment.unsupported', { type: picked.type || t('attachment.unknownType') }))
  }
  return renderToAttachment(`data:${picked.type};base64,${picked.base64}`, picked.name)
}

async function renderToAttachment(originalDataUrl: string, name: string): Promise<ImageAttachment> {
  const image = await loadImage(originalDataUrl)
  const size = computeScaledSize(image.naturalWidth, image.naturalHeight)

  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('attachment.noCanvas'))
  context.drawImage(image, 0, 0, size.width, size.height)

  const dataUrl = canvas.toDataURL('image/jpeg', 0.85)
  return { dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1), name }
}

/** Première image trouvée dans un collage (Ctrl+V) ou un glisser-déposer, s'il y en a une. */
/** Étape 550 : le premier fichier déposé ou collé, quel qu'il soit (un PDF, un Word…). */
export function firstFileInDataTransfer(items: DataTransferItemList | null): File | null {
  if (!items) return null
  for (const item of Array.from(items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) return file
  }
  return null
}

export function findImageInDataTransfer(items: DataTransferItemList | null): File | null {
  if (!items) return null
  for (const item of Array.from(items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file && isSupportedImageType(file.type)) return file
  }
  return null
}
