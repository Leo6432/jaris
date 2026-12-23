import { exec } from 'child_process'
import { statfsSync } from 'fs'
import { freemem, homedir, totalmem } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const execAsync = promisify(exec)

/**
 * Marge sous VRAM+RAM combinées, réservée à l'OS et aux autres logiciels ouverts — jamais disponible en
 * entier pour un seul modèle, contrairement à ce qu'un simple total brut suggérerait. Même valeur que
 * RAM_SAFETY_MARGIN_GB dans scripts/benchmark-models.mjs (dupliqué là-bas volontairement : ce script tourne
 * en `node` simple, pas via le bundler Electron/TS, donc pas d'import direct possible entre les deux).
 *
 * 8 -> 16 (étape 119) : un ami de Léo (Tom, 32 Go de RAM, carte graphique dédiée à faible VRAM) a vu
 * `ollama serve` tourner à pleine charge PROCESSEUR pendant plusieurs minutes après une seule question,
 * saturant sa RAM au point que tout l'ordinateur semblait figé ("Jaris était ouvert mais ne travaillait
 * même pas"). Cause : `ramOffloadBudgetGb` (computeModelPicks, hardwareScan.ts) autorisait un modèle du
 * palier Puissant jusqu'à VRAM + (RAM totale - 8 Go) — sur sa machine, ~24 Go de marge de débordement RAM
 * pour un modèle dont la quasi-totalité doit alors tourner sur la RAM normale plutôt que la carte graphique
 * (bien plus lent que le "30 s de plus" attendu pour un débordement partiel), ne laissant plus que 8 Go
 * pour Windows et le reste pendant que ce modèle reste chargé (Ollama le garde "au chaud" plusieurs minutes
 * après chaque question, pas juste le temps de la réponse). 8 Go de marge suffit sur une machine avec une
 * bonne carte graphique (peu de débordement RAM nécessaire), mais pas quand la quasi-TOTALITÉ d'un gros
 * modèle doit vivre en RAM. Doublé à 16 Go : réduit d'autant le plus gros modèle autorisé à déborder sur la
 * RAM, sur TOUTES les machines (y compris potentiellement le palier Puissant de Léo lui-même, prévenu
 * explicitement avant ce changement) — un compromis plus prudent plutôt qu'une vérification de RAM
 * réellement libre au moment du calcul (option écartée : le scan de capacité tourne une seule fois, souvent
 * juste après l'installation quand la machine est justement TRÈS libre, donc une mesure "en direct" à ce
 * moment-là n'aurait rien changé pour Tom — voir CLAUDE.md, étape 119, pour le raisonnement complet).
 */
export const RESOURCE_SAFETY_MARGIN_GB = 16

/**
 * VRAM totale de la carte NVIDIA détectée (Go), ou `null` sans carte NVIDIA détectée (pas de GPU dédié,
 * carte AMD/Intel — non vues par cette commande, ou erreur).
 */
export async function detectVramGb(): Promise<number | null> {
  try {
    // Étape 346 : un pilote NVIDIA bloqué faisait attendre nvidia-smi sans fin — et Jaris avec.
    const { stdout } = await execAsync('nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits', {
      windowsHide: true,
      timeout: NVIDIA_SMI_TIMEOUT_MS
    })
    const mib = parseInt(stdout.trim().split('\n')[0], 10)
    return Number.isFinite(mib) ? mib / 1024 : null
  } catch {
    return null
  }
}

/** RAM totale de la machine (Go) : contrairement à la VRAM, Node sait la lire directement, sans commande externe. */
export function detectRamGb(): number {
  return totalmem() / 1024 ** 3
}

/**
 * Étape 610 (Léo : « faut pas qu'un PC se retrouve avec des paramètres qu'il ne peut pas assumer ») : EN PLUS du modèle,
 * Ollama garde en RAM une copie des conversations précédentes (jusqu'à 8 Go par défaut) et des points de reprise du
 * contexte (jusqu'à 32, 1,6 Go chacun sur gemma4:31b). Vu avec le vrai Ollama 0.40.25 : ni son plan de mémoire ni sa
 * « taille » ne les comptent. Jaris les limite selon la RAM (ollamaEngine.ts) et les compte (contextLimits.ts).
 */
export function promptCacheGb(ramGb: number): number {
  return Math.min(4, Math.max(0.5, Math.round(ramGb / 8) / 2))
}
/** Seuls les derniers servent : une conversation ne fait que s'allonger. */
export const CONTEXT_CHECKPOINTS = 4

/** Étape 600 : RAM libre maintenant (Go) — relevée avant et après le chargement d'un modèle (speedTest.ts). */
export function detectFreeRamGb(): number {
  return freemem() / 1024 ** 3
}

/**
 * Marge sous l'espace disque libre détecté, réservée aux fichiers temporaires créés pendant un téléchargement
 * et à l'espace de manœuvre normal du système — jamais toute l'entière disponible pour un seul modèle,
 * pareil esprit que RESOURCE_SAFETY_MARGIN_GB ci-dessus mais pour le disque plutôt que VRAM/RAM.
 */
export const DISK_SAFETY_MARGIN_GB = 5

/**
 * Espace disque libre (Go) sur le disque où Ollama stocke ses modèles — jamais vérifié jusqu'ici : Jaris ne
 * regardait que si un modèle tenait en VRAM+RAM pour TOURNER, jamais s'il y avait la place de le TÉLÉCHARGER
 * d'abord. Un modèle de 20 Go peut très bien tenir en RAM sur une machine à 64 Go de RAM mais échouer à se
 * télécharger si le disque système n'a plus que 5 Go de libres — deux contraintes indépendantes.
 *
 * Cible le dossier réel où Ollama stocke les modèles (`OLLAMA_MODELS` si personnalisé, sinon l'emplacement
 * par défaut `~/.ollama/models`), avec repli sur le dossier utilisateur si aucun des deux n'existe encore
 * (première installation, avant le tout premier `ollama pull`) — presque toujours le même disque que
 * `~/.ollama/models` une fois créé. `null` si `fs.statfsSync` échoue (plateforme non supportée, permissions) :
 * l'appelant doit alors ignorer ce filtre plutôt que de bloquer tout téléchargement sur une valeur inconnue.
 */
export async function detectFreeDiskGb(): Promise<number | null> {
  // Étape 346 : le dossier que l'Ollama de Jaris utilise VRAIMENT (il reçoit son propre chemin, pas la variable de
  // Windows) — sinon la place libre pouvait être mesurée sur un autre disque que celui qui reçoit le modèle.
  const engineDir = await modelsDirSource().catch(() => null)
  const candidates = [engineDir, process.env.OLLAMA_MODELS?.trim(), join(homedir(), '.ollama', 'models'), homedir()].filter(
    (dir): dir is string => Boolean(dir)
  )
  for (const dir of candidates) {
    try {
      const stats = statfsSync(dir)
      // `bavail` (blocs disponibles pour un utilisateur non privilégié), pas `bfree` (blocs libres bruts,
      // incluant la réserve du système de fichiers habituellement inaccessible même en admin/root) : la
      // bonne mesure de "ce que ce téléchargement peut vraiment utiliser".
      return (stats.bavail * stats.bsize) / 1024 ** 3
    } catch {
      continue
    }
  }
  return null
}

/** Étape 346 : branché par main.ts sur le dossier des modèles de l'Ollama de Jaris (`null` = Ollama de Windows). */
let modelsDirSource: () => Promise<string | null> = async () => null

export function setModelsDirSource(source: () => Promise<string | null>): void {
  modelsDirSource = source
}

/**
 * Budget "peut tourner du tout" avant de télécharger un modèle : VRAM + RAM combinées (Ollama répartit
 * automatiquement les deux quand un modèle ne tient pas entièrement en VRAM), moins le minimum pour Windows. Sert de
 * filet de sécurité universel dans pullModelIfMissing (ollama.ts), pour TOUT modèle téléchargé par Jaris —
 * distinct du budget VRAM seule utilisé par pickForBudget (hardwareScan.ts) pour choisir le modèle le plus
 * RAPIDE : un modèle peut très bien être un mauvais choix de vitesse (trop gros pour la VRAM seule) sans
 * pour autant être un mauvais choix de faisabilité (il tourne quand même, juste plus lentement, si VRAM+RAM
 * combinées suffisent). Ce budget-ci ne filtre que les modèles qui ne tourneraient de toute façon jamais,
 * quelle que soit la vitesse acceptée.
 */
export async function getDownloadBudgetGb(): Promise<number> {
  return downloadBudgetGb(await vramSource(), detectRamGb())
}

/**
 * Étape 346 : sur une carte AMD ou Intel, nvidia-smi n'existe pas — le filet voyait « 0 Go de carte » et refusait de
 * télécharger les modèles que Jaris venait de choisir avec la VRAM lue dans le registre (detectGpu, hardwareScan.ts).
 * Les deux lisent maintenant la MÊME mesure : main.ts branche ici detectGpu (un import direct ferait une boucle,
 * hardwareScan.ts important déjà ce fichier). Sans branchement (tests, script), nvidia-smi seul, comme avant.
 */
let vramSource: () => Promise<number | null> = detectVramGb

export function setVramSource(source: () => Promise<number | null>): void {
  vramSource = source
}

/** Étape 346 : au-delà, nvidia-smi est considéré bloqué (pilote planté) — la carte est alors « inconnue ». */
export const NVIDIA_SMI_TIMEOUT_MS = 3_000

/**
 * Ce que Windows garde pour lui au strict minimum quand un modèle occupe le reste : la limite de FAISABILITÉ
 * (le modèle peut-il tourner du tout ?). Étape 234 (bêta de Jaris) : ce filet utilisait jusqu'ici
 * RESOURCE_SAFETY_MARGIN_GB (16 Go), une marge de CONFORT pensée pour choisir un gros modèle du palier
 * Puissant — sur un PC sans carte NVIDIA avec 16 Go de mémoire (la plupart des portables), elle donnait un
 * budget de 0 Go : AUCUN modèle ne pouvait s'installer, pas même celui que Jaris venait de choisir pour cette
 * machine (« qwen3.5:0.8b nécessite environ 1 Go, au-delà des 0.0 Go disponibles »). Le choix (prudent) reste
 * dans hardwareScan.ts ; ce filet-ci n'écarte que ce qui ne tournerait jamais.
 */
export const FEASIBILITY_MARGIN_GB = 4

/** Budget de faisabilité pour une machine donnée (pur, testé avec le choix des modèles). */
export function downloadBudgetGb(vramGb: number | null, ramGb: number): number {
  return Math.max(0, (vramGb ?? 0) + ramGb - FEASIBILITY_MARGIN_GB)
}
