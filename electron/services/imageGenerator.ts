import { execFile, spawn } from 'child_process'
import { createHash } from 'crypto'
import { createReadStream, existsSync } from 'fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { unzipTo } from './zipArchive'
import { getDataRoot } from './dataLocation'
import { downloadToFile } from './download'
import { jarisLocalDir } from './jarisLocalDir'
import { checkRoomToUnpack, describeUnpackFailure, type UnpackMessages } from './unpackSpace'
import { unloadOllamaModels } from './ollama'
import { runWithLocalOllama } from '../config'
import { detectGpu } from './hardwareScan'
import { detectRamGb } from './systemResources'
import { availableImageQualities, closestImageFormat, IMAGE_MODEL, IMAGE_QUALITIES, imageFormatSpec, imageQualityLabel, type ImageFormat, type ImageQuality } from '../../shared/imageModel'
import { imageRequestRefusal } from '../../shared/imageSafety'
import { formatBytes } from '../../shared/formatBytes'
import { engineStepLine, imageLabelFromFileName, imageTimestampFromFileName, isGeneratedImageFileName } from '../../shared/imageGallery'
import type { GeneratedImageSummary, ImageStudioStatus } from '../../shared/ipc'
import { t, type MessageKey } from '../../shared/i18n'

/**
 * Génération d'images en local (étape 173, Léo : « existe-t-il des modèles locaux image » puis « oui » à
 * stable-diffusion.cpp + FLUX.2 [klein] 4B).
 *
 * Choix vérifiés sur les sources primaires avant d'écrire ce fichier, jamais sur un article :
 * - **stable-diffusion.cpp** (licence MIT) : un seul programme en ligne de commande (`sd-cli.exe`), publié
 *   tout compilé pour Windows. La version Vulkan marche sur les cartes NVIDIA, AMD et Intel avec leur pilote
 *   normal — pas de CUDA à installer, 32 Mo à télécharger.
 * - **FLUX.2 [klein] 4B** (licence Apache 2.0, utilisable librement) : 4 étapes de dessin seulement, et avec
 *   `--offload-to-cpu` il tient sur une carte 8 Go. Wan2GP a été écarté pour sa licence (Léo : « il vont
 *   devoir avoir une licence »), Qwen-Image pour une licence réservée à la recherche.
 * - Étape 494 : Z-Image-Turbo (Apache 2.0) remplaçait klein, en six niveaux de compression selon la carte graphique.
 * - Étape 577 : **FLUX 3 Image Klein** (licence FLUX Kommunity) remplace Z-Image après un comparatif réel (texte juste
 *   dans les images, plus réaliste) ; mêmes six niveaux, et il sait de nouveau MODIFIER une image donnée (`-r`).
 *   Conditions de sa licence tenues ici : filtre des demandes interdites (shared/imageSafety.ts), marque « créée par
 *   une IA » dans chaque PNG (markAsAiGenerated), mention de Black Forest Labs à l'écran (IMAGE_LICENSE).
 *
 * Tout est figé : version exacte du programme, révision exacte de chaque fichier de modèle sur Hugging Face,
 * et leur empreinte SHA-256 (lue sur Hugging Face et recalculée ici sur le fichier réellement téléchargé).
 * Un fichier corrompu ou remplacé en ligne est refusé plutôt que lancé.
 *
 * Installation (5 à 9 Go selon le niveau) : par installImageModel, avec les autres modèles (runQuickSetup), jamais au dessin.
 */

// Étape 577 : version qui contient FLUX 3 Image Klein (ajouté le 16/10/2026, docs/models/flux3.md). C'est
// EXACTEMENT la version compilée ici pour le comparatif (mêmes options que Jaris, dessin et modification vérifiés).
// Le zip Windows a été téléchargé et son empreinte recalculée ici. La vidéo (FastWan) partage ce moteur : ses options
// (-M vid_gen, --backend te=cpu, --diffusion-fa…) sont toujours acceptées par cette version (--help relu).
const SD_TAG = 'master-1221-9e2415c'
const SD_BASE_URL = `https://github.com/leejet/stable-diffusion.cpp/releases/download/${SD_TAG}`

export const SD_ENGINE = {
  tag: SD_TAG,
  url: `${SD_BASE_URL}/sd-master-9e2415c-bin-win-vulkan-x64.zip`,
  bytes: 32_625_056,
  sha256: '3e4ae0485222a6e4a74cb2403a33340f69045a01f8e963db44ba76c6e9f55bbe'
}

export interface ImageModelFile {
  /** Rôle dans la ligne de commande de sd-cli. */
  role: 'diffusion' | 'vae' | 'llm'
  fileName: string
  /** Ce que c'est, dans les messages de téléchargement (clé du catalogue, traduite au moment du message). */
  label: MessageKey
  url: string
  bytes: number
  sha256: string
}

/**
 * Étape 577 : le dessinateur FLUX 3 Image Klein (Black Forest Labs, licence FLUX Kommunity), un fichier par niveau
 * (shared/imageModel.ts). Publiés par l'auteur de stable-diffusion.cpp (leejet/flux-3-image-klein-GGUF, sans
 * barrière de connexion), à la révision figée ; tailles et empreintes lues sur l'API Hugging Face, et celle de Q4_K
 * recalculée ici sur le fichier réellement téléchargé.
 */
export const IMAGE_QUALITY_FILES: Record<ImageQuality, ImageModelFile> = {
  q2: {
    role: 'diffusion',
    fileName: 'flux3-image-klein-Q2_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/57dfa91df2284f4985a4107c399d05d12e0f9b63/flux3-image-klein-Q2_K.gguf',
    bytes: 2_277_604_544,
    sha256: 'c017e7385478008f3b9ea7cbd8ba3449096830cad67a917e133af2d2821e6da3'
  },
  q3: {
    role: 'diffusion',
    fileName: 'flux3-image-klein-Q3_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/57dfa91df2284f4985a4107c399d05d12e0f9b63/flux3-image-klein-Q3_K.gguf',
    bytes: 2_813_385_920,
    sha256: 'bb80b0e181a06652bd3faba076e5a066e10768dd8401adab508a352a9cd9de30'
  },
  q4: {
    role: 'diffusion',
    fileName: 'flux3-image-klein-Q4_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/57dfa91df2284f4985a4107c399d05d12e0f9b63/flux3-image-klein-Q4_K.gguf',
    bytes: 3_514_023_104,
    sha256: '19ddbfbed61da4bb16ebf169aaf48e9e5db43aba557be1ee537e9f00f586092e'
  },
  q5: {
    role: 'diffusion',
    fileName: 'flux3-image-klein-Q5_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/57dfa91df2284f4985a4107c399d05d12e0f9b63/flux3-image-klein-Q5_K.gguf',
    bytes: 4_173_446_336,
    sha256: 'b335058ee1940937d7a95e1cf0f02fcad9c4ecb7a7cb8fce1a411eb55eeb2192'
  },
  q6: {
    role: 'diffusion',
    fileName: 'flux3-image-klein-Q6_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/57dfa91df2284f4985a4107c399d05d12e0f9b63/flux3-image-klein-Q6_K.gguf',
    bytes: 4_874_083_520,
    sha256: 'a1ba881f2940a58a3f6090d357516ee611bcc29215256bbf46731c0350b9e6d4'
  },
  q8: {
    role: 'diffusion',
    fileName: 'flux3-image-klein-Q8_0.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/57dfa91df2284f4985a4107c399d05d12e0f9b63/flux3-image-klein-Q8_0.gguf',
    bytes: 6_151_716_032,
    sha256: '8b71ffd749bcacbd50cc0acca4f2d31a044c94412743e1e780db99bf13f89752'
  },
}

/**
 * Communs à tous les niveaux (docs/models/flux3.md de sd.cpp) : le décodeur de FLUX.2 — celui du dépôt officiel de
 * FLUX.2 klein 4B (Apache 2.0, sans barrière), déjà sur le disque des PC qui avaient klein avant l'étape 494 — et le
 * lecteur de description Qwen3-VL 4B (Qwen, Apache 2.0), empreinte recalculée ici.
 */
export const IMAGE_SHARED_FILES: ImageModelFile[] = [
  {
    role: 'vae',
    fileName: 'flux2-vae.safetensors',
    label: 'file.image.vae',
    url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/e7b7dc27f91deacad38e78976d1f2b499d76a294/vae/diffusion_pytorch_model.safetensors',
    bytes: 168_120_878,
    sha256: 'ca70d2202afe6415bdbcb8793ba8cd99fd159cfe6192381504d6c4d3036e0f04'
  },
  {
    role: 'llm',
    fileName: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
    label: 'file.image.llm',
    url: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/1cd86afb9a95c410a6038ab3b40d8b578c892266/Qwen3VL-4B-Instruct-Q4_K_M.gguf',
    bytes: 2_497_281_664,
    sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a'
  }
]

/** Les trois fichiers d'un niveau : son dessinateur, puis le décodeur et le lecteur communs. */
export function imageFilesFor(quality: ImageQuality): ImageModelFile[] {
  return [IMAGE_QUALITY_FILES[quality], ...IMAGE_SHARED_FILES]
}

/**
 * Étape 577 : les fichiers de Z-Image-Turbo (étape 494), remplacé par FLUX 3 Image Klein — ses six niveaux, son
 * décodeur et son lecteur Qwen3 4B (FLUX 3 lit avec Qwen3-VL 4B). Effacés une fois un niveau de FLUX 3 installé, jamais
 * avant : sans dessinateur de rechange, Léo garderait au moins l'ancien. Le décodeur de FLUX.2 (flux2-vae) n'est plus
 * dans cette liste : FLUX 3 s'en sert.
 */
export const LEGACY_IMAGE_FILES = [
  ...(['Q2_K', 'Q3_K', 'Q4_K', 'Q5_0', 'Q6_K', 'Q8_0'] as const).map((level) => `z_image_turbo-${level}.gguf`),
  'z-image-vae.safetensors',
  'Qwen3-4B-Q4_K_M.gguf',
  'flux-2-klein-4b-Q4_0.gguf'
]

/** 16 étapes : le réglage de FLUX 3 Image Klein distillé (exemple de docs/models/flux3.md de sd.cpp, version épinglée). */
export const IMAGE_STEPS = 16
/** Plus rien sur la sortie de sd-cli pendant ce délai : il est considéré comme bloqué et arrêté. */
export const ENGINE_STALL_MS = 5 * 60_000
const MAX_PROMPT_CHARS = 1000

/**
 * `%LOCALAPPDATA%\Jaris\image-generation` : à côté de l'environnement Python, et déclaré comme brique dans
 * modelsLocation.ts pour suivre « Déplacer » (5 Go ne doivent pas rester sur C quand tout le reste est sur D).
 */
export function imageEngineRoot(): string {
  // Étape 500 : hors d'AppData dans la version Store (jarisLocalDir.ts).
  return join(jarisLocalDir(), 'image-generation')
}

/** Les images dessinées sont des données de Léo : elles suivent ses conversations (OWNED_ENTRIES). */
export function generatedImagesDir(): string {
  return join(getDataRoot(), 'generated-images')
}

/**
 * La description vient du modèle de conversation, donc d'une phrase dictée : elle n'est JAMAIS passée à un
 * shell (tableau d'arguments). Les chevrons sont retirés parce que sd.cpp interprète `<lora:nom:poids>` dans
 * le texte comme une instruction de chargement de fichier, pas comme du texte à dessiner.
 */
export function cleanPrompt(prompt: string): string {
  return prompt.replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT_CHARS)
}

export interface SdArgsInput {
  models: Record<ImageModelFile['role'], string>
  prompt: string
  output: string
  seed: number
  /** Étape 577 : le format choisi (bouton « Format »), ou celui de l'image de départ. */
  format?: ImageFormat
  /** Décodage de l'image sur le processeur (étape 345 : seulement si la carte graphique y a échoué). */
  decodeOnCpu?: boolean
  /** Étape 577 (comme l'étape 478) : chemin de l'image de départ — modifier une image. */
  reference?: string
}

/** Étape 478 : une image de départ de 15 Mo au plus (base64), une vraie image JPEG ou PNG. */
const REFERENCE_MAX_CHARS = 20_000_000

/**
 * L'image de départ venue de l'écran, revérifiée ici : du base64 seulement (jamais un chemin), une taille bornée, et les
 * premiers octets d'un JPEG ou d'un PNG (ce que sd-cli sait lire). Renvoie les octets, ou lève.
 */
export function referenceImageBytes(base64: unknown): { bytes: Buffer; extension: 'jpg' | 'png' } {
  if (typeof base64 !== 'string' || !base64 || base64.length > REFERENCE_MAX_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error(t('image.badReference'))
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, extension: 'jpg' }
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return { bytes, extension: 'png' }
  throw new Error(t('image.badReference'))
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Largeur et hauteur d'un PNG (bloc IHDR) ou d'un JPEG (premier bloc SOF) — pour garder les proportions de l'image
 * qu'on modifie. `null` si illisible (le format carré sert alors).
 */
export function imageDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE) && bytes.toString('latin1', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null
      const marker = bytes[i + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      const length = bytes.readUInt16BE(i + 2)
      // SOF0…SOF15, sauf DHT (C4), JPG (C8) et DAC (CC) qui partagent la plage.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) }
      }
      i += 2 + length
    }
  }
  return null
}

/** Ligne de commande de sd-cli pour FLUX 3 Image Klein, telle que documentée par sd.cpp (docs/models/flux3.md). */
/**
 * Étape 580 : le second essai désactive aussi, par les variables de ggml Vulkan (relues dans ggml-vulkan.cpp du moteur
 * épinglé), les chemins de calcul propres aux cartes récentes — unités matricielles (coopmat, coopmat2) et produit scalaire
 * entier — les plus fragiles sur les pilotes AMD. Essayé ici sur Vulkan : image produite.
 */
export const SAFE_VULKAN_ENV: Record<string, string> = {
  GGML_VK_DISABLE_COOPMAT: '1',
  GGML_VK_DISABLE_COOPMAT2: '1',
  GGML_VK_DISABLE_INTEGER_DOT_PRODUCT: '1'
}

export function buildSdArgs({ models, prompt, output, seed, format = 'square', decodeOnCpu = false, reference }: SdArgsInput): string[] {
  const size = imageFormatSpec(format)
  return [
    '--diffusion-model', models.diffusion,
    '--vae', models.vae,
    '--llm', models.llm,
    '-p', prompt,
    // Étape 577 : exactement l'exemple « edit » de FLUX 3 dans docs/models/flux3.md — `-r <image>`.
    ...(reference ? ['-r', reference] : []),
    '--cfg-scale', '1.0',
    '--steps', String(IMAGE_STEPS),
    // Euler : l'échantillonneur des deux exemples (dessin et modification) de docs/models/flux3.md.
    '--sampling-method', 'euler',
    '-W', String(size.width),
    '-H', String(size.height),
    '-s', String(seed),
    // Étape 579 (Léo, 0.101.1 : 0xC0000409 juste après « Il venait de charger : … flux3-image-klein-Q6_K.gguf », même
    // au second essai prudent) : PLUS de `--offload-to-cpu`. Relu dans le code de ce moteur (common.cpp
    // prepare_backend_assignments, weights/residency.cpp params_buffer_type_for) : il range alors TOUT le dessinateur
    // dans un tampon « Vulkan_Host » (mémoire épinglée, 4,9 Go en Q6) — le code lui-même l'évite sur AMD (« can exhaust
    // AMD's GTT ») et note que ces tampons appartiennent à la PREMIÈRE carte (piège sur un PC à deux cartes). L'ancien
    // moteur (master-920, qui dessinait chez Léo) ne le faisait pas. Sans l'option : dessinateur directement sur la
    // carte, lecteur en RAM, aucun tampon Vulkan_Host (vérifié ici sur Vulkan, `-v`) ; le placement automatique du
    // moteur (--auto-fit) gère une carte trop juste. Les seuils de carte comptaient déjà le dessinateur entier sur la
    // carte pendant le dessin. Décodage par tuiles (1024 px d'un coup déborderait).
    // Étape 580 (Léo, AMD Radeon RX 7600, lu dans le rapport Sentry de l'étape 578 : l'arrêt brutal tombe au premier
    // calcul, même sans Vulkan_Host) : le second essai coupe aussi la « flash attention » — et sd-cli y écrit tout ce
    // qu'il fait (`-v`), pour que le rapport montre où il s'arrête.
    ...(decodeOnCpu ? ['-v'] : ['--diffusion-fa']),
    '--vae-tiling',
    // Étape 343 (Léo, « fait un chat » : arrêt brutal 0xC0000409 juste après « loading tensors completed ») :
    // reproduit ici sur un Vulkan émulé, exactement le défaut de la vidéo (étape 212) — la table de vocabulaire
    // du lecteur de description (Qwen3 4B) est refusée par la carte (« pre-allocated tensor
    // (text_encoders.llm.model.embed_tokens.weight) … cannot run the operation »). Il ne lit la demande qu'une
    // fois par image : sur le processeur, plus aucune carte ne peut le refuser. Le dessin reste sur la carte.
    // Étape 344 (Léo, même arrêt brutal APRÈS le correctif 343, à « 3/4 ») : la dernière ligne était cette fois
    // le chargement du DÉCODEUR (seule pièce en bf16, d'où « convert: 0.06s » ; le dessin et le lecteur affichent
    // 0,00 s). Le plantage tombe donc au décodage de l'image, sur la carte. Décodeur sur le processeur aussi :
    // mesuré ici, 1024 px en 4 min 40 sur 4 cœurs lents — bien moins sur un PC de bureau, et ça marche partout.
    // Étape 345 (Léo : « mon PC assez puissant, il regarde et choisit le bon système ? ») : le décodeur reste sur
    // la carte quand elle y arrive (bien plus rapide) ; il ne passe sur le processeur qu'après un échec réel sur
    // CETTE machine (generateImage, decodeOnCpuRemembered).
    '--backend', decodeOnCpu ? 'te=cpu,vae=cpu' : 'te=cpu',
    // Étape 578 (Léo, FLUX 3 : arrêt brutal 0xC0000409 sur SA carte, pas sur un Vulkan logiciel) : le second essai est
    // aussi « prudent » — sans le placement automatique, le préchargement ni le découpage du calcul, ajoutés au moteur
    // après la version qui marchait chez Léo (master-920). Options relues dans `--help` et essayées ici sur Vulkan.
    ...(decodeOnCpu ? ['--auto-fit', 'off', '--disable-prefetch', '--disable-segmented-compute'] : []),
    '-o', output
  ]
}

/**
 * Avancement du dessin, lu sur la sortie de sd-cli (« | 2/4 - 3.10s/it »). Le chargement des poids affiche
 * aussi des compteurs (« 67/149 - 3.31GB/s ») : seul le suffixe s/it ou it/s désigne une étape de dessin.
 */
export function parseSdProgress(line: string): { step: number; total: number } | null {
  const match = /(\d+)\/(\d+)\s*-\s*[\d.]+\s*(?:s\/it|it\/s)/.exec(line)
  if (!match) return null
  return { step: Number(match[1]), total: Number(match[2]) }
}

/**
 * Échec de sd-cli, traduit en phrase lisible par Léo (affichée telle quelle, jamais reformulée).
 * Étape 211 (Léo, vidéo : « s'est arrêté sans finir l'image (code 3221226505) ») : le texte disait « image » pour
 * une vidéo, le code Windows était illisible (3221226505 = 0xC0000409, un arrêt brutal du programme), et seule la
 * dernière ligne était gardée — souvent celle du chargement, qui n'explique rien. Les lignes d'erreur du moteur
 * sont maintenant reprises, et un arrêt brutal est dit comme tel, sans prétendre en connaître la cause.
 */
export function describeEngineFailure(code: number | null, lastLines: string[], kind: 'image' | 'video' = 'image', loadingFile: string | null = null): string {
  const text = lastLines.join('\n')
  if (/out of (device )?memory|ErrorOutOfDeviceMemory|failed to allocate/i.test(text)) {
    return t(kind === 'video' ? 'engine.oom.video' : 'engine.oom.image')
  }
  if (/vulkan/i.test(text) && /(fail|error|not found|no device)/i.test(text)) {
    return t(kind === 'video' ? 'engine.vulkan.video' : 'engine.vulkan.image')
  }
  const codeText = code === null ? t('engine.code.unknown') : code > 0xffff ? `0x${(code >>> 0).toString(16).toUpperCase()}` : String(code)
  const meaningful = lastLines.map((l) => l.trim()).filter(Boolean)
  // Une assertion de ggml s'écrit « …/ggml-backend.cpp:930: pre-allocated tensor … » : sans mot « error », elle
  // passait pour une ligne ordinaire et n'était jamais reprise (étape 212).
  const errors = meaningful
    .filter((l) => /\b(error|erreur|assert|failed|abort)\b/i.test(l) || /\.(c|cc|cpp|h|hpp):\d+: /.test(l))
    .slice(-3)
  const detail = (errors.length ? errors : meaningful.slice(-1)).join(' / ')
  // 0xC0000409 : Windows a arrêté le programme d'un coup (assertion interne, pile corrompue…) — sans message.
  const brutal = (code ?? 0) >>> 0 === 0xc0000409 ? ` — ${t(errors.length ? 'engine.brutal' : 'engine.brutalSilent')}` : ''
  const stopped = t(kind === 'video' ? 'engine.stopped.video' : 'engine.stopped.image', { code: `${codeText}${brutal}` })
  const message = detail ? t('engine.stoppedWithDetail', { stopped, detail }) : `${stopped}.`
  // Étape 578 : le dernier modèle chargé par le moteur, nommé en clair (« le modèle de dessin (FLUX 3 Image Klein) »).
  if (!loadingFile) return message
  const known = [...Object.values(IMAGE_QUALITY_FILES), ...IMAGE_SHARED_FILES].find((f) => f.fileName === loadingFile)
  return `${message} ${t('engine.lastLoaded', { file: known ? `${t(known.label)} — ${loadingFile}` : loadingFile })}`
}

export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch {
    return null
  }
}

export type Log = (message: string) => void

/**
 * Télécharge `url` dans `destination` et vérifie son empreinte AVANT de le mettre à sa place définitive : un
 * fichier présent sous son nom final est donc toujours un fichier complet et vérifié.
 */
export async function downloadVerified(
  url: string,
  destination: string,
  expected: { bytes: number; sha256: string },
  labelKey: MessageKey,
  onLog: Log
): Promise<void> {
  const label = t(labelKey)
  const temporary = `${destination}.download`
  let lastLoggedPercent = -10
  await downloadToFile(url, temporary, {
    onProgress: ({ receivedBytes, percent }) => {
      if (percent === null || percent - lastLoggedPercent < 10) return
      lastLoggedPercent = percent
      onLog(t('download.fileProgress', { label, percent, received: formatBytes(receivedBytes), total: formatBytes(expected.bytes) }))
    }
  })
  onLog(t('download.verifying', { label }))
  const digest = await sha256OfFile(temporary)
  if (digest !== expected.sha256) {
    await rm(temporary, { force: true })
    throw new Error(t('download.corrupt', { label }))
  }
  await rename(temporary, destination)
}

export function engineExe(): string {
  return join(imageEngineRoot(), 'bin', 'sd-cli.exe')
}

function modelsDir(): string {
  return join(imageEngineRoot(), 'models')
}

function modelPaths(quality: ImageQuality): Record<ImageModelFile['role'], string> {
  return Object.fromEntries(imageFilesFor(quality).map((f) => [f.role, join(modelsDir(), f.fileName)])) as Record<ImageModelFile['role'], string>
}

/** Ce qu'il manque sur le disque pour ce niveau (un fichier à la bonne taille a déjà été vérifié par son empreinte). */
async function missingImageFiles(quality: ImageQuality): Promise<ImageModelFile[]> {
  const missing: ImageModelFile[] = []
  for (const file of imageFilesFor(quality)) {
    if ((await sizeOf(join(modelsDir(), file.fileName))) !== file.bytes) missing.push(file)
  }
  return missing
}

/**
 * Étape 345 : la carte graphique de cette machine a déjà échoué au décodage d'une image. Rangé avec le moteur
 * (dossier bin) : une nouvelle version du moteur remplace ce dossier, donc la carte est réessayée — le défaut
 * a peut-être été corrigé.
 */
function decodeOnCpuMarker(): string {
  return join(imageEngineRoot(), 'bin', '.decode-on-cpu')
}

export async function decodeOnCpuRemembered(): Promise<boolean> {
  return (await sizeOf(decodeOnCpuMarker())) !== null
}

async function rememberDecodeOnCpu(): Promise<void> {
  await writeFile(decodeOnCpuMarker(), SD_ENGINE.tag, 'utf-8').catch(() => {})
}

/** Le moteur installé est bien la version figée ci-dessus (une nouvelle version de Jaris peut en changer). */
export async function engineReady(): Promise<boolean> {
  const stamp = join(imageEngineRoot(), 'bin', '.version')
  return existsSync(engineExe()) && (await readFile(stamp, 'utf-8').catch(() => '')) === SD_ENGINE.tag
}

const IMAGE_ENGINE_UNPACK: UnpackMessages = { diskFull: 'engine.diskFull', writeRefused: 'engine.writeRefused', failed: 'engine.unzipFailed' }

/** Programme sd-cli prêt à l'emploi (téléchargé, vérifié, décompressé au besoin). */
export async function ensureEngine(onLog: Log): Promise<string> {
  const binDir = join(imageEngineRoot(), 'bin')
  const exe = engineExe()
  if (await engineReady()) return exe

  await mkdir(imageEngineRoot(), { recursive: true })
  const zip = join(imageEngineRoot(), 'sd-cli.zip')
  onLog(t('engine.installing'))
  await downloadVerified(SD_ENGINE.url, zip, SD_ENGINE, 'file.engine', onLog)
  const staging = `${binDir}.new`
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  // Étape 564 : même garde que pour Ollama (ollamaEngine.ts) — place mesurée avant, échec dit en une phrase.
  const room = await checkRoomToUnpack(zip, staging, IMAGE_ENGINE_UNPACK)
  try {
    // Étape 575 : tar.exe s'il existe, sinon la décompression de Node (zipArchive.ts).
    await unzipTo(zip, staging)
  } catch (err) {
    throw await describeUnpackFailure(err, staging, room, IMAGE_ENGINE_UNPACK, { folder: imageEngineRoot() })
  }
  if (!existsSync(join(staging, 'sd-cli.exe'))) {
    throw new Error(t('engine.noExe'))
  }
  await writeFile(join(staging, '.version'), SD_ENGINE.tag, 'utf-8')
  await rm(binDir, { recursive: true, force: true })
  await rename(staging, binDir)
  await rm(zip, { force: true })
  return exe
}

/** Les trois fichiers d'un niveau, téléchargés au besoin. */
async function ensureModels(quality: ImageQuality, onLog: Log): Promise<void> {
  await mkdir(modelsDir(), { recursive: true })
  const missing = await missingImageFiles(quality)
  if (missing.length) {
    const total = missing.reduce((sum, f) => sum + f.bytes, 0)
    onLog(t('image.download.size', { model: `${IMAGE_MODEL} ${imageQualityLabel(quality)}`, size: formatBytes(total) }))
  }
  for (const file of missing) {
    await downloadVerified(file.url, join(modelsDir(), file.fileName), file, file.label, onLog)
  }
  // Étape 577 : un niveau de FLUX 3 est en place, Z-Image (et klein) ne serviront plus jamais (règle : retirer une
  // fonction, c'est aussi effacer ce qu'elle a installé). Le décodeur de FLUX.2, que FLUX 3 réutilise, n'est pas dans
  // cette liste.
  for (const name of LEGACY_IMAGE_FILES) await rm(join(modelsDir(), name), { force: true }).catch(() => {})
}

/** Les niveaux que CETTE machine fait tourner (jamais cru sur parole quand il vient de l'écran). */
async function machineQualities(): Promise<{ qualities: ImageQuality[]; reason: string | null }> {
  const { vramGb } = await detectGpu()
  return availableImageQualities(vramGb, detectRamGb())
}

/** Le niveau le plus fidèle que cette machine fait tourner ; lève (avec la raison) si aucun. */
export async function machineBestImageQuality(): Promise<ImageQuality> {
  const { qualities, reason } = await machineQualities()
  const best = qualities[qualities.length - 1]
  if (!best) throw new Error(t('image.notCapable', { reason: reason ?? '' }))
  return best
}

/** Refuse un niveau trop lourd pour cette machine, avec ce qu'il demande. */
async function assertQualityFits(quality: ImageQuality): Promise<void> {
  const { qualities, reason } = await machineQualities()
  if (!qualities.length) throw new Error(t('image.notCapable', { reason: reason ?? '' }))
  if (!qualities.includes(quality)) {
    const level = IMAGE_QUALITIES.find((q) => q.id === quality)
    throw new Error(t('image.qualityTooHeavy', { quality: imageQualityLabel(quality), vram: level?.vramLabel ?? '', ram: level?.ramLabel ?? '' }))
  }
}

/**
 * Étape 175, Léo : « il doit pas s'installer au premier dessin mais dans la page modèles comme tous les
 * modèles si pas présent ». Appelé par runQuickSetup (écran d'accueil et « Retester la configuration ») avec le
 * meilleur niveau de la machine, et par le mode Image pour un autre niveau (étape 494) — jamais par un dessin.
 */
export async function installImageModel(quality: ImageQuality, onLog: Log = () => {}): Promise<void> {
  if (process.platform !== 'win32') throw new Error(t('image.install.windowsOnly'))
  await assertQualityFits(quality)
  await ensureEngine(onLog)
  await ensureModels(quality, onLog)
}

export async function isImageQualityInstalled(quality: ImageQuality): Promise<boolean> {
  return (await engineReady()) && (await missingImageFiles(quality)).length === 0
}

/**
 * Le niveau d'un dessin sans choix explicite (Chat, voix, téléphone, Duel) : le plus fidèle DÉJÀ installé parmi ceux
 * que la machine fait tourner. `null` : aucun.
 */
export async function bestInstalledImageQuality(): Promise<ImageQuality | null> {
  const { qualities } = await machineQualities()
  for (const quality of [...qualities].reverse()) {
    if (await isImageQualityInstalled(quality)) return quality
  }
  return null
}

function killTree(pid: number | undefined, kill: () => void): void {
  if (process.platform === 'win32' && pid) {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  } else {
    kill()
  }
}

/** Ce que le journal dit pendant le calcul : « Dessin » pour une image, « Vidéo » pour une vidéo (étape 203). */
/** Les mots de l'avancement du moteur — des clés du catalogue, traduites au moment du message (étape 293). */
export interface EngineWording {
  step: MessageKey
  finishing: MessageKey
  cancelled: MessageKey
  /** Pour le message d'échec (étape 211) : « image » ou « vidéo ». */
  kind?: 'image' | 'video'
}

const IMAGE_WORDING: EngineWording = { step: 'engine.step.image', finishing: 'engine.finishing.image', cancelled: 'engine.cancelled.image' }

/**
 * Les moteurs (sd.exe) lancés et pas encore sortis. « Arrêter » rend la main tout de suite, sans attendre leur sortie ;
 * « Déplacer » (main.ts), lui, doit l'attendre : un moteur encore en train de sortir garde ouverts les fichiers du
 * dossier image-generation, que la copie lit puis efface.
 */
const runningEngines = new Set<Promise<void>>()
/** Attente maximale de la sortie d'un moteur arrêté (taskkill /F le fait sortir en une fraction de seconde). */
export const ENGINE_EXIT_WAIT_MS = 15_000

/**
 * Se résout quand plus aucun moteur ne tourne : `true`. Au bout de `maxMs`, `false` — l'appelant le DIT (journal de
 * « Déplacer ») au lieu de continuer comme si de rien n'était.
 */
export function waitForEngineExit(maxMs = ENGINE_EXIT_WAIT_MS): Promise<boolean> {
  if (!runningEngines.size) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const giveUp = setTimeout(() => resolve(false), maxMs)
    void Promise.all([...runningEngines]).then(() => {
      clearTimeout(giveUp)
      resolve(true)
    })
  })
}

/**
 * Relecture adverse : pendant « Déplacer », plus AUCUNE création ne démarre — ni du mode Image ou Vidéo, ni de l'outil
 * de dessin d'une conversation (Chat, téléphone), ni d'une demande arrivée du téléphone juste avant sa coupure. Posé
 * AVANT d'arrêter ce qui tourne, et vérifié aux deux seules portes du moteur : sa réservation (claimEngine) et son
 * lancement (runEngine).
 */
let enginesBlocked = false
export function setEnginesBlocked(blocked: boolean): void {
  enginesBlocked = blocked
}

function assertEnginesAllowed(): void {
  if (enginesBlocked) throw new Error(t('engine.dataMoving'))
}

/**
 * Étape 578 : ce qui est envoyé quand un moteur s'arrête en échec (branché par main.ts sur Sentry, avec l'accord). Posé
 * dans runEngine, la seule porte de l'image et de la vidéo. Jamais appelé pour un arrêt demandé ni un moteur bloqué.
 */
export interface EngineFailureReport {
  kind: 'image' | 'video'
  message: string
  exitCode: string
  logTail: string[]
}
let engineFailureReporter: ((report: EngineFailureReport) => void) | null = null
export function setEngineFailureReporter(reporter: ((report: EngineFailureReport) => void) | null): void {
  engineFailureReporter = reporter
}

/**
 * Les 80 dernières lignes utiles de la sortie du moteur : sans les barres d'avancement (sauf les deux dernières, qui
 * disent où il en était), sans aucune ligne qui contiendrait la demande.
 */
export function engineLogTail(output: string, prompt: string): string[] {
  const lines = output.split(/\r\n|\r|\n/).map((l) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trimEnd()).filter((l) => l.trim())
  const isBar = (l: string): boolean => /\|\s*\d+\/\d+\s*-/.test(l)
  const lastBars = new Set(lines.filter(isBar).slice(-2))
  const needle = prompt.trim().toLowerCase().slice(0, 40)
  return lines
    .filter((l) => !isBar(l) || lastBars.has(l))
    .filter((l) => !(needle && l.toLowerCase().includes(needle)) && !/\bprompt\s*[:=]/i.test(l))
    // Étape 580 : avec `-v`, sd-cli écrit la demande découpée en morceaux (« split prompt … », « parse '<|im_start|>user… »,
    // mots isolés) — aucune ligne du lecteur de description ni du découpage ne part, quelle que soit la demande.
    .filter((l) => !/llm_conditioner|bpe_tokenizer|tokeniz|split prompt|\bparse '/i.test(l) && !(/prompt/i.test(l) && !/encode_prompt completed/.test(l)))
    .slice(-80)
}

export function runEngine(
  exe: string,
  args: string[],
  onLog: Log,
  signal?: AbortSignal,
  wording: EngineWording = IMAGE_WORDING,
  /** Étape 580 : variables d'environnement en plus pour ce lancement (réglages de ggml Vulkan). */
  extraEnv: Record<string, string> = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (enginesBlocked) return reject(new Error(t('engine.dataMoving')))
    if (signal?.aborted) return reject(new Error(t(wording.cancelled)))
    const proc = spawn(exe, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(Object.keys(extraEnv).length ? { env: { ...process.env, ...extraEnv } } : {})
    })
    const exited = new Promise<void>((done) => {
      proc.once('exit', () => done())
      proc.once('close', () => done())
      proc.once('error', () => done())
    })
    runningEngines.add(exited)
    void exited.then(() => runningEngines.delete(exited))
    const lastLines: string[] = []
    // Étape 578 (Léo, FLUX 3 : 0xC0000409 juste après « loading tensors completed ») : le moteur charge chaque modèle
    // juste avant de s'en servir, et ses barres de chargement chassent vite la ligne « loading … from <fichier> » des
    // 20 dernières lignes. Le dernier fichier chargé est donc retenu à part : c'est lui que le message d'échec nomme.
    let loadingFile: string | null = null
    // Toute la sortie du moteur, dans un fichier à côté de lui (écrasé à chaque lancement) : la seule trace complète
    // d'un arrêt brutal sans message.
    // Gardée en mémoire (au plus 4 Mo, les plus récents) puis écrite AVANT de rendre la main : un journal encore en
    // cours d'écriture au moment où on le lit ne servirait à rien.
    const runLog: Buffer[] = []
    let runLogBytes = 0
    let lastStep = 0
    let stepTotal = 0
    let settled = false
    let stall: ReturnType<typeof setTimeout>

    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(stall)
      signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve()
    }
    const armStall = (): void => {
      clearTimeout(stall)
      stall = setTimeout(() => {
        killTree(proc.pid, () => proc.kill())
        finish(new Error(t('engine.stalled', { minutes: ENGINE_STALL_MS / 60_000 })))
      }, ENGINE_STALL_MS)
    }
    const onAbort = (): void => {
      killTree(proc.pid, () => proc.kill())
      finish(new Error(t(wording.cancelled)))
    }
    signal?.addEventListener('abort', onAbort)
    armStall()

    const onData = (chunk: Buffer): void => {
      armStall()
      for (const line of chunk.toString('utf8').split(/[\r\n]+/)) {
        if (!line.trim()) continue
        lastLines.push(line)
        if (lastLines.length > 20) lastLines.shift()
        const loading = /loading \d+\/\d+ tensors from (.+?)(?:\s+---\s+\S+:\d+)?$/.exec(line)
        // Coupé aux deux séparateurs : le chemin vient de Windows (\\), path.basename de Linux ne verrait pas les siens.
        if (loading) loadingFile = loading[1].trim().split(/[\\/]/).pop() ?? null
        const progress = parseSdProgress(line)
        // Le décodage par tuiles affiche aussi « 12/49 - 5.5s/it » : seul le premier compteur (les étapes de
        // dessin) est l'avancement, sinon « Dessin : 12/49 » s'afficherait pendant le décodage (étape 344).
        if (progress && stepTotal === 0) stepTotal = progress.total
        if (progress && progress.total === stepTotal && progress.step !== lastStep) {
          lastStep = progress.step
          // « Dessin : 2/4 », « Drawing: 2/4 » : fabriquée par engineStepLine, la fonction qui la reconnaît aussi
          // (engineStepFromLine, téléphone) ; imageStepFromLog lit ses chiffres dans toutes les langues.
          onLog(engineStepLine(wording.step, progress.step, progress.total))
          if (progress.step === progress.total) onLog(t(wording.finishing))
        }
      }
    }
    const logChunk = (chunk: Buffer): void => {
      runLog.push(chunk)
      runLogBytes += chunk.length
      while (runLogBytes > 4_000_000 && runLog.length > 1) runLogBytes -= runLog.shift()?.length ?? 0
    }
    proc.stdout?.on('data', logChunk)
    proc.stderr?.on('data', logChunk)
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)
    proc.on('error', (err) => finish(new Error(t('engine.launchFailed', { error: err.message }))))
    proc.on('close', (code) => {
      const result = code === 0 ? undefined : new Error(describeEngineFailure(code, lastLines, wording.kind, loadingFile))
      if (result && !settled) {
        const promptIndex = args.indexOf('-p')
        try {
          engineFailureReporter?.({
            kind: wording.kind ?? 'image',
            message: result.message,
            exitCode: code === null ? 'none' : code > 0xffff ? `0x${(code >>> 0).toString(16).toUpperCase()}` : String(code),
            logTail: engineLogTail(Buffer.concat(runLog).toString('utf8'), promptIndex >= 0 ? String(args[promptIndex + 1] ?? '') : '')
          })
        } catch {
          /* un rapport qui ne part pas ne doit rien casser */
        }
      }
      void writeFile(join(imageEngineRoot(), 'last-engine-run.log'), Buffer.concat(runLog))
        .catch(() => {})
        .finally(() => finish(result))
    })
  })
}

/** Nom de fichier lisible : date + début de la description. */
export function imageFileName(prompt: string, now: Date): string {
  return mediaFileName(prompt, now, 'png', 'image')
}

/** Même règle pour les vidéos (étape 203) : `<date>-<description>.<extension>`. */
export function mediaFileName(prompt: string, now: Date, extension: string, fallback: string): string {
  const slug = prompt
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `${stamp}-${slug || fallback}.${extension}`
}

export interface GeneratedImage {
  path: string
  fileName: string
}

/**
 * Une seule chose à la fois sur la carte graphique : une image OU une vidéo (étape 203). Deux calculs en même
 * temps ne tiendraient pas sur une carte 8 Go, et le second ferait échouer le premier.
 */
let busyWith: 'image' | 'video' | null = null

export function claimEngine(kind: 'image' | 'video'): void {
  assertEnginesAllowed()
  if (busyWith === 'image') throw new Error(t('engine.busy.image'))
  if (busyWith === 'video') throw new Error(t('engine.busy.video'))
  busyWith = kind
}

export function releaseEngine(): void {
  busyWith = null
}

/**
 * Dessine l'image décrite par `prompt` et renvoie le fichier PNG créé. Lève une erreur au message déjà
 * lisible par Léo en cas d'échec (le court-circuit d'assistant.ts l'affiche tel quel).
 */
/**
 * Étape 292 : traduit une demande en anglais avant le dessin (promptTranslator.ts, branché par main.ts pour les
 * demandes tapées par Léo ; l'outil du Chat, lui, écrit déjà sa description en anglais).
 */
export type PromptTranslate = (prompt: string, signal?: AbortSignal) => Promise<{ text: string; translated: boolean }>

/**
 * Le texte réellement envoyé au modèle de dessin : la demande traduite si une traduction est demandée. Le nom du
 * fichier, lui, garde les mots de Léo (« Un chat » dans la liste, pas « A cat »).
 */
export async function drawingPrompt(text: string, onLog: Log, translate?: PromptTranslate, signal?: AbortSignal): Promise<string> {
  if (!translate) return text
  onLog(t('image.translating'))
  // « Arrêter » pendant la traduction l'arrête aussi (promptTranslator.ts), au lieu d'attendre qu'elle finisse.
  const result = await translate(text, signal)
  const english = cleanPrompt(result.text)
  if (!result.translated || !english) return text
  if (english.toLowerCase() !== text.toLowerCase()) onLog(t('image.translated', { text: english }))
  return english
}

/**
 * Étape 366 (Duel, capture de Léo sur un PC sans carte graphique) : ce PC peut-il dessiner TOUT DE SUITE ? La même règle
 * que generateImage ci-dessous (Windows, machine assez puissante, modèle installé), sans rien lancer. Le Duel ne propose
 * le dessin aux modèles que si oui : sinon l'échec, prévisible, bloquait le vote à chaque fois.
 */
export async function imageDrawingAvailable(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  return (await bestInstalledImageQuality()) !== null
}

/**
 * `quality` : le niveau choisi dans le mode Image (étape 494) ; absent (Chat, voix, téléphone, Duel) = le plus fidèle
 * déjà installé. Un niveau venu de l'écran est revérifié pour CETTE machine.
 */
export interface DrawOptions {
  /** Étape 577 : le format choisi (bouton « Format ») ; absent = carré. Ignoré avec une image de départ, dont les
   *  proportions sont gardées. */
  format?: ImageFormat
  /** Étape 577 : image de départ (base64 JPEG ou PNG), revérifiée par referenceImageBytes — modifier une image. */
  referenceBase64?: string
}

export async function generateImage(
  prompt: string,
  onLog: Log = () => {},
  signal?: AbortSignal,
  translate?: PromptTranslate,
  quality?: ImageQuality,
  options: DrawOptions = {}
): Promise<GeneratedImage> {
  if (process.platform !== 'win32') throw new Error(t('image.install.windowsOnly'))
  const text = cleanPrompt(prompt)
  if (!text) throw new Error(t('image.noPrompt'))
  const reference = options.referenceBase64 === undefined ? null : referenceImageBytes(options.referenceBase64)
  const referenceSize = reference ? imageDimensions(reference.bytes) : null
  const format: ImageFormat = referenceSize ? closestImageFormat(referenceSize.width, referenceSize.height) : (options.format ?? 'square')
  // Étape 577 (licence FLUX Kommunity, section 2.b) : la demande tapée est filtrée AVANT tout calcul — ici, la seule
  // porte par où passent le mode Image, le Chat, la voix et le téléphone.
  const early = imageRequestRefusal([text], reference !== null)
  if (early) throw new Error(t(early))
  // Étape 174 : même décision que la ligne « Image » d'Options → Modèles.
  const { qualities, reason } = await machineQualities()
  if (!qualities.length) throw new Error(t('image.notCapable', { reason: reason ?? '' }))
  if (quality) await assertQualityFits(quality)
  // Vérifié APRÈS l'attente ci-dessus, juste avant de le poser : deux demandes simultanées ne passent jamais toutes les deux.
  claimEngine('image')
  try {
    // Étape 175 : un dessin n'installe JAMAIS rien — c'est le rôle d'Options → Modèles et du bouton de niveau.
    const level = quality ?? (await bestInstalledImageQuality())
    if (!level) throw new Error(t('image.notInstalled'))
    if (!(await isImageQualityInstalled(level))) {
      throw new Error(t('image.qualityNotDownloaded', { quality: imageQualityLabel(level) }))
    }
    const exe = engineExe()
    const models = modelPaths(level)
    if (signal?.aborted) throw new Error(t('engine.cancelled.image'))
    // Avant de libérer la carte graphique : la traduction utilise un modèle d'Ollama.
    const drawn = await drawingPrompt(text, onLog, translate, signal)
    if (signal?.aborted) throw new Error(t('engine.cancelled.image'))
    // Étape 577 : la demande traduite est filtrée aussi (« a naked kid » peut venir d'une demande dans une autre langue).
    const refused = imageRequestRefusal([text, drawn], reference !== null)
    if (refused) throw new Error(t(refused))

    // Le modèle de conversation est encore chargé sur la carte graphique (il vient de décider de dessiner) :
    // sans ce déchargement, les deux ne tiennent pas ensemble sur une carte 8 Go.
    // Étape 437 : la carte de CE PC, même quand une machine louée fait tourner les modèles.
    const unloaded = await runWithLocalOllama(() => unloadOllamaModels())
    if (unloaded.length) onLog(t('image.gpuFreed', { models: unloaded.join(', ') }))

    const dir = generatedImagesDir()
    await mkdir(dir, { recursive: true })
    const fileName = imageFileName(text, new Date())
    const output = join(dir, fileName)
    onLog(t(reference ? 'image.preparingEdit' : 'image.preparing'))
    const seed = Math.floor(Math.random() * 2 ** 31)
    // Étape 478/577 : l'image de départ, posée dans un dossier temporaire du système (jamais dans les données de Léo,
    // donc rien à ajouter à OWNED_ENTRIES) et effacée après le dessin, réussi ou non.
    const referenceDir = reference ? await mkdtemp(join(tmpdir(), 'jaris-reference-')) : null
    try {
      const referencePath = reference && referenceDir ? join(referenceDir, `reference.${reference.extension}`) : undefined
      if (reference && referencePath) await writeFile(referencePath, reference.bytes)
      const draw = async (decodeOnCpu: boolean): Promise<void> => {
        await runEngine(
          exe,
          buildSdArgs({ models, prompt: drawn, output, seed, format, decodeOnCpu, reference: referencePath }),
          onLog,
          signal,
          IMAGE_WORDING,
          decodeOnCpu ? SAFE_VULKAN_ENV : {}
        )
        if ((await sizeOf(output)) === null) throw new Error(t('image.noOutput'))
      }
      if (await decodeOnCpuRemembered()) {
        await draw(true)
      } else {
        try {
          await draw(false)
        } catch (err) {
          // Étape 345 : sur certaines cartes, le moteur Vulkan s'arrête net pendant le décodage (0xC0000409, étape
          // 344). Une annulation demandée n'est jamais réessayée ; tout autre échec l'est UNE fois, décodeur sur le
          // processeur. Retenu seulement si ce second essai réussit : une autre panne n'est jamais mise sur la carte.
          if (signal?.aborted) throw err
          onLog(t('image.gpuDecodeRetry'))
          await rm(output, { force: true })
          await draw(true)
          await rememberDecodeOnCpu()
        }
      }
      // Étape 577 (licence FLUX Kommunity, section 2.b(ii)) : l'image dit, dans le fichier lui-même, qu'elle a été
      // créée par une IA. Un échec d'écriture ne fait jamais perdre l'image.
      await markAsAiGenerated(output).catch(() => {})
      return { path: output, fileName }
    } finally {
      if (referenceDir) await rm(referenceDir, { recursive: true, force: true })
    }
  } finally {
    releaseEngine()
  }
}

/** Le texte écrit dans chaque image dessinée (blocs tEXt du PNG, lus par les visionneuses et les sites). */
export const AI_IMAGE_MARKS: Record<string, string> = {
  Software: `Jaris (${IMAGE_MODEL})`,
  Comment: `AI-generated image, created with ${IMAGE_MODEL} by Black Forest Labs (FLUX Kommunity License).`,
  'AI-Generated': 'true'
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function textChunk(keyword: string, text: string): Buffer {
  const data = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')])
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write('tEXt', 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** Ajoute AI_IMAGE_MARKS juste après l'en-tête IHDR d'un PNG (écriture atomique : fichier temporaire puis renommage). */
export async function markAsAiGenerated(path: string): Promise<void> {
  const png = await readFile(path)
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return
  const afterIhdr = 8 + 12 + png.readUInt32BE(8)
  const marks = Object.entries(AI_IMAGE_MARKS).map(([k, v]) => textChunk(k, v))
  const temporary = `${path}.marking`
  await writeFile(temporary, Buffer.concat([png.subarray(0, afterIhdr), ...marks, png.subarray(afterIhdr)]))
  await rename(temporary, path)
}

/** Étape 174 : au moins un niveau que la machine fait tourner est prêt (moteur compris). */
export async function isImageModelInstalled(): Promise<boolean> {
  return (await bestInstalledImageQuality()) !== null
}

/** Lecture d'une image dessinée pour l'afficher dans le Chat (null si le fichier a été effacé depuis). */
export async function readGeneratedImageDataUrl(fileName: string): Promise<string | null> {
  // Seul un NOM de fichier est accepté (il vient de l'historique sur le disque) : jamais un chemin.
  if (!/^[\w.-]+\.png$/.test(fileName)) return null
  try {
    const data = await readFile(join(generatedImagesDir(), fileName))
    return `data:image/png;base64,${data.toString('base64')}`
  } catch {
    return null
  }
}

/**
 * Mode Image (étape 200) : les images déjà dessinées, les plus récentes d'abord — celles du mode Image comme
 * celles dessinées depuis le Chat ou à la voix (même dossier).
 */
export async function listGeneratedImages(): Promise<GeneratedImageSummary[]> {
  let names: string[]
  try {
    names = await readdir(generatedImagesDir())
  } catch {
    return []
  }
  const images = await Promise.all(
    names.filter(isGeneratedImageFileName).map(async (fileName) => ({
      fileName,
      label: imageLabelFromFileName(fileName),
      timestamp: imageTimestampFromFileName(fileName) ?? (await stat(join(generatedImagesDir(), fileName)).then((s) => s.mtimeMs, () => 0))
    }))
  )
  return images.sort((a, b) => b.timestamp - a.timestamp)
}

/** Chemin d'une image dessinée ; le nom vient de l'écran, il est donc revérifié ici (jamais un chemin). */
export function generatedImagePath(fileName: string): string {
  if (!isGeneratedImageFileName(fileName)) throw new Error(t('image.unknown'))
  return join(generatedImagesDir(), fileName)
}

export async function deleteGeneratedImage(fileName: string): Promise<void> {
  await rm(generatedImagePath(fileName), { force: true })
}

/**
 * État du mode Image : ce que l'écran doit afficher (dessiner, installer, ou pourquoi c'est impossible). Étape 494 :
 * chaque niveau que la machine fait tourner, avec ce qu'il reste à télécharger pour lui.
 */
export async function getImageStudioStatus(): Promise<ImageStudioStatus> {
  const supported = process.platform === 'win32'
  const { qualities: ids, reason } = await machineQualities()
  const engineMissing = !(await engineReady())
  const qualities = await Promise.all(
    ids.map(async (id) => {
      const missing = await missingImageFiles(id)
      const bytes = missing.reduce((sum, f) => sum + f.bytes, 0) + (engineMissing ? SD_ENGINE.bytes : 0)
      return { id, label: imageQualityLabel(id), installed: supported && !engineMissing && missing.length === 0, downloadLabel: formatBytes(bytes) }
    })
  )
  return {
    supported,
    capable: ids.length > 0,
    reason,
    installed: qualities.some((q) => q.installed),
    qualities
  }
}
