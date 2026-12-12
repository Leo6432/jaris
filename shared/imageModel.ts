import { formatDecimal, t } from './i18n'
/**
 * Le modèle d'image de Jaris. Module pur (aucun import d'Electron) pour être partagé par le main (Options → Modèles,
 * refus avant tout téléchargement), l'écran, et testé sans Electron.
 *
 * Étape 577 (Léo, après un comparatif réel sur 2 images avec du texte : « on remplace, enlève complètement z image
 * turbo ») : **FLUX 3 Image Klein** (Black Forest Labs, 5,6 milliards de paramètres, 16 étapes, licence FLUX
 * Kommunity — voir IMAGE_LICENSE) remplace Z-Image-Turbo. Il dessine ET modifie une image donnée. Chaque niveau est
 * une compression du dessinateur publiée par l'auteur de stable-diffusion.cpp (leejet/flux-3-image-klein-GGUF) ; le
 * lecteur de description (Qwen3-VL 4B) et le décodeur (celui de FLUX.2) sont les mêmes pour tous.
 *
 * Seuils de carte graphique : le dessinateur est sur la carte pendant le dessin (étape 579 : plus de `--offload-to-cpu`) ; le
 * lecteur travaille sur le processeur (`te=cpu`). Carte = fichier + calcul MESURÉ ici (sd.cpp épinglé, 1024 px, voir
 * IMAGE_COMPUTE_GB) + ~0,3 Go pour Vulkan + ~0,5 Go que Windows occupe déjà. RAM : tous les poids y restent ; 16 Go
 * pour tous les niveaux (mesure : voir docs/historique.md, étape 577).
 */
export const IMAGE_MODEL = 'FLUX 3 Image Klein'

/**
 * Étape 577 : la licence FLUX Kommunity v1.0 (Black Forest Labs) DEMANDE, pour qui distribue le modèle, d'afficher
 * exactement cette mention (section 3.b). Jaris ne redistribue pas les poids (ils viennent de Hugging Face), mais la
 * montre quand même près du dessin et dans Options → Modèles : c'est ce que la licence attend de nous au plus strict.
 */
export const IMAGE_LICENSE = {
  name: 'FLUX Kommunity License',
  url: 'https://huggingface.co/black-forest-labs/flux-3-image-klein-base/blob/main/LICENSE.md',
  notice:
    'This FLUX Model is licensed by Black Forest Labs Inc. under the FLUX Kommunity License. Copyright Black Forest Labs Inc. IN NO EVENT SHALL BLACK FOREST LABS INC. BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH USE OF THIS MODEL.'
}

/**
 * Étape 577 : les formats proposés (bouton « Format », comme Gemini). Environ 1 million de points chacun (la taille
 * des exemples de FLUX 3) ; côtés multiples de 16, exigé par le dessinateur.
 */
export type ImageFormat = 'square' | 'portrait' | 'landscape' | 'tall' | 'wide'

export interface ImageFormatSpec {
  id: ImageFormat
  /** Le rapport affiché (le même dans toutes les langues). */
  ratio: string
  width: number
  height: number
}

export const IMAGE_FORMATS: ImageFormatSpec[] = [
  { id: 'square', ratio: '1:1', width: 1024, height: 1024 },
  { id: 'portrait', ratio: '3:4', width: 896, height: 1184 },
  { id: 'landscape', ratio: '4:3', width: 1184, height: 896 },
  { id: 'tall', ratio: '9:16', width: 768, height: 1360 },
  { id: 'wide', ratio: '16:9', width: 1360, height: 768 }
]

export function isImageFormat(value: unknown): value is ImageFormat {
  return IMAGE_FORMATS.some((f) => f.id === value)
}

export function imageFormatSpec(format: ImageFormat): ImageFormatSpec {
  return IMAGE_FORMATS.find((f) => f.id === format) ?? IMAGE_FORMATS[0]
}

/**
 * Le format le plus proche d'une image donnée (modifier une image garde ses proportions). Comparé en logarithme :
 * 2:1 est aussi loin de 1:1 que 1:2.
 */
export function closestImageFormat(width: number, height: number): ImageFormat {
  if (!(width > 0) || !(height > 0)) return 'square'
  const target = Math.log(width / height)
  let best = IMAGE_FORMATS[0]
  for (const f of IMAGE_FORMATS) {
    if (Math.abs(Math.log(f.width / f.height) - target) < Math.abs(Math.log(best.width / best.height) - target)) best = f
  }
  return best.id
}

export type ImageQuality = 'q2' | 'q3' | 'q4' | 'q5' | 'q6' | 'q8'

export interface ImageQualityLevel {
  id: ImageQuality
  /** Nom affiché (le même dans toutes les langues : c'est le nom de la compression, comme Léo l'a demandé). */
  label: string
  /** Mémoire vidéo minimale lue par Windows (tolérance incluse : une carte « 6 Go » en annonce 5,8). */
  minVramGb: number
  minRamGb: number
  /** Les mêmes seuils arrondis à une taille de carte/de RAM du commerce, pour les messages. */
  vramLabel: number
  ramLabel: number
  /** Ce qu'il faut télécharger pour ce niveau sur un PC vierge (moteur compris), arrondi au Go — vérifié par test sur
   *  les tailles exactes des fichiers (imageGenerator.ts). */
  downloadGb: number
}

export const IMAGE_QUALITIES: ImageQualityLevel[] = [
  { id: 'q2', label: 'Q2', minVramGb: 3.5, minRamGb: 15, vramLabel: 4, ramLabel: 16, downloadGb: 5 },
  { id: 'q3', label: 'Q3', minVramGb: 4.5, minRamGb: 15, vramLabel: 5, ramLabel: 16, downloadGb: 6 },
  { id: 'q4', label: 'Q4', minVramGb: 5.5, minRamGb: 15, vramLabel: 6, ramLabel: 16, downloadGb: 6 },
  { id: 'q5', label: 'Q5', minVramGb: 7.5, minRamGb: 15, vramLabel: 8, ramLabel: 16, downloadGb: 7 },
  { id: 'q6', label: 'Q6', minVramGb: 7.5, minRamGb: 15, vramLabel: 8, ramLabel: 16, downloadGb: 8 },
  { id: 'q8', label: 'Q8', minVramGb: 9.5, minRamGb: 15, vramLabel: 10, ramLabel: 16, downloadGb: 9 }
]

export function isImageQuality(value: unknown): value is ImageQuality {
  return IMAGE_QUALITIES.some((q) => q.id === value)
}

export function imageDownloadGb(quality: ImageQuality): number {
  return IMAGE_QUALITIES.find((q) => q.id === quality)?.downloadGb ?? 5
}

export function imageQualityLabel(quality: ImageQuality): string {
  return IMAGE_QUALITIES.find((q) => q.id === quality)?.label ?? quality
}

export interface ImageQualityPick {
  /** Les niveaux que CETTE machine peut faire tourner, du plus léger au plus fidèle (vide : aucun). */
  qualities: ImageQuality[]
  /** Pourquoi aucun niveau n'est possible, en clair. */
  reason: string | null
}

export function availableImageQualities(vramGb: number | null, ramGb: number): ImageQualityPick {
  const lightest = IMAGE_QUALITIES[0]
  if (vramGb === null) return { qualities: [], reason: t('hw.noGpu', { need: lightest.vramLabel }) }
  if (vramGb < lightest.minVramGb) {
    return { qualities: [], reason: t('hw.gpuTooSmall', { have: formatDecimal(vramGb), need: lightest.vramLabel }) }
  }
  if (ramGb < lightest.minRamGb) return { qualities: [], reason: t('hw.notEnoughRam', { have: Math.round(ramGb), need: lightest.ramLabel }) }
  return { qualities: IMAGE_QUALITIES.filter((q) => vramGb >= q.minVramGb && ramGb >= q.minRamGb).map((q) => q.id), reason: null }
}

export interface ImageModelPick {
  /** `null` = aucun modèle : la machine n'a pas assez de puissance pour dessiner. Sinon le modèle et son niveau. */
  model: string | null
  /** Meilleur niveau possible ici. */
  quality: ImageQuality | null
  /** Pourquoi aucun modèle, en une phrase lisible par Léo ; `null` quand le modèle tient. */
  reason: string | null
  /** Ce niveau est déjà sur le disque (ajouté par main.ts ; absent = pas encore vérifié). */
  installed?: boolean
}

export function pickImageModel(vramGb: number | null, ramGb: number): ImageModelPick {
  const pick = availableImageQualities(vramGb, ramGb)
  const best = pick.qualities[pick.qualities.length - 1]
  if (!best) return { model: null, quality: null, reason: pick.reason }
  return { model: `${IMAGE_MODEL} ${imageQualityLabel(best)}`, quality: best, reason: null }
}
