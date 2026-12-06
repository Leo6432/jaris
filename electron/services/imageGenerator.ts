import { execFile, spawn } from 'child_process'
import { createHash } from 'crypto'
import { createReadStream, existsSync } from 'fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import { join } from 'path'
import { getDataRoot } from './dataLocation'
import { downloadToFile } from './download'
import { jarisLocalDir } from './jarisLocalDir'
import { checkRoomToUnpack, describeUnpackFailure, type UnpackMessages } from './unpackSpace'
import { unloadOllamaModels } from './ollama'
import { runWithLocalOllama } from '../config'
import { detectGpu } from './hardwareScan'
import { detectRamGb } from './systemResources'
import { availableImageQualities, IMAGE_MODEL, IMAGE_QUALITIES, imageQualityLabel, type ImageQuality } from '../../shared/imageModel'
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
 * - Étape 494 : **Z-Image-Turbo** (Apache 2.0) remplace klein, en six niveaux de compression selon la carte
 *   graphique (shared/imageModel.ts). Le dessin à partir d'une image (étape 478, propre à klein) est retiré.
 *
 * Tout est figé : version exacte du programme, révision exacte de chaque fichier de modèle sur Hugging Face,
 * et leur empreinte SHA-256 (lue sur Hugging Face et recalculée ici sur le fichier réellement téléchargé).
 * Un fichier corrompu ou remplacé en ligne est refusé plutôt que lancé.
 *
 * Installation (5 à 9 Go selon le niveau) : par installImageModel, avec les autres modèles (runQuickSetup), jamais au dessin.
 */

const SD_TAG = 'master-920-2f88688'
const SD_BASE_URL = `https://github.com/leejet/stable-diffusion.cpp/releases/download/${SD_TAG}`

export const SD_ENGINE = {
  tag: SD_TAG,
  url: `${SD_BASE_URL}/sd-master-2f88688-bin-win-vulkan-x64.zip`,
  bytes: 31_998_883,
  sha256: '63e84439c20dde75487a933066318ae01353e9e80ee70e031acad48e857e1cb9'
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
 * Étape 494 : le dessinateur Z-Image-Turbo, un fichier par niveau (shared/imageModel.ts). Publiés par l'auteur de
 * stable-diffusion.cpp, à la révision figée ; tailles et empreintes lues sur l'API Hugging Face, et celle de Q4_0
 * recalculée ici sur le fichier réellement téléchargé. Q4 est Q4_K (meilleur que Q4_0 pour 0,2 Go de plus).
 */
export const IMAGE_QUALITY_FILES: Record<ImageQuality, ImageModelFile> = {
  q2: {
    role: 'diffusion',
    fileName: 'z_image_turbo-Q2_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q2_K.gguf',
    bytes: 2_592_442_304,
    sha256: 'a9cf1b0368e24c2f9d542d2951c01f6f7fc85ed8c9ed39b5b37b15375508d58a'
  },
  q3: {
    role: 'diffusion',
    fileName: 'z_image_turbo-Q3_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q3_K.gguf',
    bytes: 3_143_559_104,
    sha256: '4b44bdaa7814f20d7cf144e3939bd93aa32f50660204dd0c2aea5c5376232980'
  },
  q4: {
    role: 'diffusion',
    fileName: 'z_image_turbo-Q4_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q4_K.gguf',
    bytes: 3_864_250_304,
    sha256: '14b375ab4f226bc5378f68f37e899ef3c2242b8541e61e2bc1aff40976086fbd'
  },
  q5: {
    role: 'diffusion',
    fileName: 'z_image_turbo-Q5_0.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q5_0.gguf',
    bytes: 4_542_547_904,
    sha256: '12b4a5c064cf8a0fa45d665c5b399d43effbcbeb37748d028d0d0d0fc34c2255'
  },
  q6: {
    role: 'diffusion',
    fileName: 'z_image_turbo-Q6_K.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q6_K.gguf',
    bytes: 5_263_239_104,
    sha256: '319f627beac8059b7546f36a7b4d5097b7f4ee6a1fc37585d0f75ca1d12d01af'
  },
  q8: {
    role: 'diffusion',
    fileName: 'z_image_turbo-Q8_0.gguf',
    label: 'file.image.diffusion',
    url: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q8_0.gguf',
    bytes: 6_577_440_704,
    sha256: 'df1c5baa86d1398c979495a6072dbcee79444fdb884a2445582ba0769c44e9a1'
  },
}

/**
 * Communs à tous les niveaux. Le décodeur est celui du dépôt officiel de Z-Image-Turbo (Apache 2.0, empreinte
 * recalculée ici). Le lecteur de description est le Qwen3 4B déjà utilisé par FLUX.2 klein : vérifié ici, c'est
 * EXACTEMENT celui de Z-Image (un même poids comparé octet par octet entre le dossier text_encoder de
 * Tongyi-MAI/Z-Image-Turbo et Qwen/Qwen3-4B ; celui de Qwen3-4B-Instruct-2507, cité par sd.cpp, est différent) —
 * déjà sur le disque des PC qui avaient klein.
 */
export const IMAGE_SHARED_FILES: ImageModelFile[] = [
  {
    role: 'vae',
    fileName: 'z-image-vae.safetensors',
    label: 'file.image.vae',
    url: 'https://huggingface.co/Tongyi-MAI/Z-Image-Turbo/resolve/f332072aa78be7aecdf3ee76d5c247082da564a6/vae/diffusion_pytorch_model.safetensors',
    bytes: 167_666_902,
    sha256: 'f5b59a26851551b67ae1fe58d32e76486e1e812def4696a4bea97f16604d40a3'
  },
  {
    role: 'llm',
    fileName: 'Qwen3-4B-Q4_K_M.gguf',
    label: 'file.image.llm',
    url: 'https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/22c9fc8a8c7700b76a1789366280a6a5a1ad1120/Qwen3-4B-Q4_K_M.gguf',
    bytes: 2_497_281_312,
    sha256: 'f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a'
  }
]

/** Les trois fichiers d'un niveau : son dessinateur, puis le décodeur et le lecteur communs. */
export function imageFilesFor(quality: ImageQuality): ImageModelFile[] {
  return [IMAGE_QUALITY_FILES[quality], ...IMAGE_SHARED_FILES]
}

/**
 * Étape 494 : les fichiers de FLUX.2 klein (étape 173), remplacé par Z-Image-Turbo. Effacés une fois un niveau de
 * Z-Image installé (5 Go qui ne serviraient plus) — jamais avant : sans dessinateur de rechange, Léo garderait au
 * moins l'ancien sur le disque. Le lecteur Qwen3 4B, commun aux deux, reste.
 */
export const LEGACY_IMAGE_FILES = ['flux-2-klein-4b-Q4_0.gguf', 'flux2-vae.safetensors']

/** 1024 px : la taille des exemples de Z-Image-Turbo. */
export const IMAGE_SIZE = 1024
/** 8 étapes : le réglage de Z-Image-Turbo distillé (exemple de docs/z_image.md de sd.cpp, version épinglée). */
export const IMAGE_STEPS = 8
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
  /** Décodage de l'image sur le processeur (étape 345 : seulement si la carte graphique y a échoué). */
  decodeOnCpu?: boolean
}

/** Ligne de commande de sd-cli pour Z-Image-Turbo, telle que documentée par sd.cpp (docs/z_image.md). */
export function buildSdArgs({ models, prompt, output, seed, decodeOnCpu = false }: SdArgsInput): string[] {
  return [
    '--diffusion-model', models.diffusion,
    '--vae', models.vae,
    '--llm', models.llm,
    '-p', prompt,
    '--cfg-scale', '1.0',
    '--steps', String(IMAGE_STEPS),
    '-W', String(IMAGE_SIZE),
    '-H', String(IMAGE_SIZE),
    '-s', String(seed),
    // Poids en RAM, montés sur la carte graphique au moment où ils servent : c'est ce qui fait tenir le
    // dessin sur une carte 8 Go. Décodage par tuiles pour la même raison (1024 px d'un coup déborderait).
    '--offload-to-cpu',
    '--diffusion-fa',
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
export function describeEngineFailure(code: number | null, lastLines: string[], kind: 'image' | 'video' = 'image'): string {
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
  return detail ? t('engine.stoppedWithDetail', { stopped, detail }) : `${stopped}.`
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

function runExecFile(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true }, (err) => (err ? reject(err) : resolve()))
  })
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
  // tar.exe est livré avec Windows 10 et 11 (bsdtar, qui lit les .zip) : aucun PowerShell, aucun texte à
  // interpréter, juste deux chemins passés en arguments.
  const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  // Étape 564 : même garde que pour Ollama (ollamaEngine.ts) — place mesurée avant, échec dit en une phrase.
  const room = await checkRoomToUnpack(zip, staging, IMAGE_ENGINE_UNPACK)
  try {
    await runExecFile(tar, ['-xf', zip, '-C', staging])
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
  // Étape 494 : un niveau de Z-Image est en place, klein ne servira plus jamais (règle : retirer une fonction, c'est
  // aussi effacer ce qu'elle a installé). Le lecteur Qwen3 4B, commun aux deux, n'est pas dans cette liste.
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

export function runEngine(exe: string, args: string[], onLog: Log, signal?: AbortSignal, wording: EngineWording = IMAGE_WORDING): Promise<void> {
  return new Promise((resolve, reject) => {
    if (enginesBlocked) return reject(new Error(t('engine.dataMoving')))
    if (signal?.aborted) return reject(new Error(t(wording.cancelled)))
    const proc = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const exited = new Promise<void>((done) => {
      proc.once('exit', () => done())
      proc.once('close', () => done())
      proc.once('error', () => done())
    })
    runningEngines.add(exited)
    void exited.then(() => runningEngines.delete(exited))
    const lastLines: string[] = []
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
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)
    proc.on('error', (err) => finish(new Error(t('engine.launchFailed', { error: err.message }))))
    proc.on('close', (code) => {
      if (code === 0) finish()
      else finish(new Error(describeEngineFailure(code, lastLines, wording.kind)))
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
export async function generateImage(
  prompt: string,
  onLog: Log = () => {},
  signal?: AbortSignal,
  translate?: PromptTranslate,
  quality?: ImageQuality
): Promise<GeneratedImage> {
  if (process.platform !== 'win32') throw new Error(t('image.install.windowsOnly'))
  const text = cleanPrompt(prompt)
  if (!text) throw new Error(t('image.noPrompt'))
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

    // Le modèle de conversation est encore chargé sur la carte graphique (il vient de décider de dessiner) :
    // sans ce déchargement, les deux ne tiennent pas ensemble sur une carte 8 Go.
    // Étape 437 : la carte de CE PC, même quand une machine louée fait tourner les modèles.
    const unloaded = await runWithLocalOllama(() => unloadOllamaModels())
    if (unloaded.length) onLog(t('image.gpuFreed', { models: unloaded.join(', ') }))

    const dir = generatedImagesDir()
    await mkdir(dir, { recursive: true })
    const fileName = imageFileName(text, new Date())
    const output = join(dir, fileName)
    onLog(t('image.preparing'))
    const seed = Math.floor(Math.random() * 2 ** 31)
    const draw = async (decodeOnCpu: boolean): Promise<void> => {
      await runEngine(exe, buildSdArgs({ models, prompt: drawn, output, seed, decodeOnCpu }), onLog, signal)
      if ((await sizeOf(output)) === null) throw new Error(t('image.noOutput'))
    }
    if (await decodeOnCpuRemembered()) {
      await draw(true)
      return { path: output, fileName }
    }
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
    return { path: output, fileName }
  } finally {
    releaseEngine()
  }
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
