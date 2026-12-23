import { exec } from 'child_process'
import { readFileSync } from 'fs'
import { resourcesRoot } from '../paths'
import { join } from 'path'
import { promisify } from 'util'
import { RESOURCE_SAFETY_MARGIN_GB, detectRamGb } from './systemResources'
import { listInstalledModels } from './ollama'
import type {
  CapacityScanResult,
  CatalogModel,
  ModelCatalog,
  ModelCategory,
  ModelOverviewEntry,
  ModelOverviewResult,
  ModelRole,
  MemoryMode,
  MyModelPicks,
  Profile,
  ModelToTest,
  ModelToTestReason
} from '../../shared/ipc'
import { t } from '../../shared/i18n'
import { MODEL_SCORES, type ModelScore } from '../../shared/modelScores'
import { MODEL_CONTEXT_TOKENS } from '../../shared/modelContexts'
import type { ResolvedSpeed } from '../../shared/localSpeed'

const execAsync = promisify(exec)

/**
 * VRAM gardée hors de portée des modèles d'Ollama : Windows (affichage), le pilote et la fenêtre de Jaris. À
 * soustraire du total avant de choisir des modèles, sinon on risque de dépasser la VRAM réellement disponible.
 *
 * Étape 158 : 4,5 -> 1 Go. Les 4,5 Go d'avant réservaient surtout la transcription (Cohere Transcribe, 3,9 Go
 * mesurés sur la RTX 3070 de Léo), chargée en permanence sur la carte. Elle tourne désormais en RAM (Parakeet v3,
 * voir voice_server.py) : la carte revient au modèle de conversation — sur 6 Go, Rapide/Médium passent de
 * qwen3.5:0.8b à des modèles fiables à 6/6 ; sur 8 Go, Médium passe de qwen3.5:4b à qwen3.5:9b. 1 Go, comme
 * la marge du script d'analyse (VRAM_SAFETY_MARGIN_GB, benchmark-models.mjs).
 *
 * Volontairement basé sur la VRAM *totale* de la carte (fixe), pas sur la VRAM libre à l'instant du
 * scan : cette dernière varie selon ce qui tourne au même moment (jeu, navigateur...), ce qui donnerait
 * un résultat différent à chaque scan pour la même machine. Le bouton "relancer l'analyse" du menu
 * Options sert à re-choisir les modèles si la config matérielle change (nouvelle carte...), pas à
 * s'adapter à l'usage instantané du GPU.
 */
const GPU_RESERVED_GB = 1

interface ModelCandidate {
  model: string
  vramGb: number
}

// Étape 555 (Léo : « ceux qui n'ont pas de score on les supprime ») : le catalogue ne garde QUE les modèles notés par
// l'Artificial Analysis Intelligence Index v5.0.2 (shared/modelScores.ts). Les 40 autres (Qwen3.5/3.6, Qwen3-VL,
// Qwen2.5-Coder, Qwen3-Coder, Ministral 3, Mistral Small 3.2, Devstral Small 2, Granite 4.1/4.2, gpt-oss 20B,
// GLM-4.7-Flash, Ornith 1.5, Phi-4-mini, Gemma 4 12B, Nemotron 3.5 Bolt, Spark-X2.6, Ling-3.0-tiny, MiniCPM5-2B,
// LFM2.5, Nanbeige4.1-3B, G9v3-3B) sont retirés ; leur historique de recherche reste dans docs/historique.md et git.
// Listes rangées du plus gros au plus petit (pickForBudget prend le premier qui tient). Les catégories ne servent plus
// qu'à l'affichage (étape 160 : chaque rôle cherche dans ALL_MODELS). Poids lus dans les registres (Ollama, Hugging Face).
//
// K2 Horizon (IFM/MBZUAI, Apache 2.0, étape 312) : GGUF officiels Q4_K_M, 0,67 / 3,16 / 5,59 / 21,08 Go ; architecture
// `k2-horizon`, chargée à partir d'Ollama 0.40.4 (MIN_OLLAMA_VERSION). Outils et réflexion annoncés.
// LFM3 1.7B (Liquid AI, LFM Open License v1.0, étape 497) : tag officiel `lfm3:1.7b`, 1,10 Go, « requires 0.40.13 ».
// Étape 555 (Léo : « ajoute tous les modèles de l'image à moins de 40B ») : quatre modèles du graphique, lus dans les
// registres (les autres font 116 Md de paramètres ou plus) :
// - nemotron-3-nano:4b (NVIDIA Open Model License) : dense 3,97 Md, Q4_K_M 2,84 Go, outils + réflexion, « requires
//   0.17.1 » ; manifeste d94b6dfae26d… ATTENTION : `nemotron-3-nano:latest` est le 30B-A3B (24 Go), jamais lui.
// - MiniCPM5-15B-A2.5B (OpenBMB, Apache 2.0) : MoE 15 Md / 2,5 Md actifs, texte seul, GGUF du créateur, Q4_K_M 9,12 Go
//   (sha256:658e7b698a9a…). Architecture `minicpm5_moe` : chargée par le llama.cpp d'Ollama 0.40.21, PAS par 0.40.19.
// - K2 Horizon MoVA 36B A4B (IFM, Apache 2.0) : MoE 37,4 Md / 4 Md actifs, texte seul, GGUF du créateur, Q4_K_M 22,37 Go
//   (sha256:513dd78590ac…), chargé dès 0.40.19 (plus ancien non vérifié).
// - qwen4:35b-a3b (Alibaba, Apache 2.0) : MoE 35 Md / 3 Md actifs + 20 Md d'« embeddings n-gram » stockés (56,8 Md en
//   tout), Q4_K_M 36,08 Go + lecteur d'images 0,90 Go, outils + réflexion + images, « requires 0.40.21 ».
// Modèles hf.co : le modèle de dialogue généré par Hugging Face n'annonce peut-être ni outils ni réflexion à Ollama
// (lu, pas essayé) — à vérifier en usage réel, comme les autres imports hf.co.
// Étape 573 (note d'Artificial Analysis 15, donnée par Léo) : Nanbeige4.3-3B (Nanbeige, Apache 2.0, dense, texte,
// outils + réflexion), GGUF officiel du créateur, Q4_K_M 2,79 Go (sha256:13e6af49c477…), architecture `nanbeige` :
// chargé et répond avec Ollama 0.40.19 et 0.40.21 (plus ancien non vérifié, étape 572).
const FLASH_CANDIDATES: ModelCandidate[] = [
  { model: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', vramGb: 3.2 },
  { model: 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', vramGb: 2.8 },
  { model: 'nemotron-3-nano:4b', vramGb: 2.8 },
  { model: 'lfm3:1.7b', vramGb: 1.1 },
  { model: 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', vramGb: 0.7 }
]
// gemma4:e4b (Google, Apache 2.0) : tag officiel, 6,6 Go, lit les images (aussi en Vision). La famille Gemma 4 refuse
// le paramètre `think` sur certains tags : filet « sans think » dans chatWithOllama (ollama.ts).
const MEDIUM_CANDIDATES: ModelCandidate[] = [
  { model: 'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M', vramGb: 9.1 },
  { model: 'gemma4:e4b', vramGb: 6.6 },
  { model: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M', vramGb: 5.6 },
  { model: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', vramGb: 3.2 },
  { model: 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', vramGb: 2.8 },
  { model: 'nemotron-3-nano:4b', vramGb: 2.8 },
  { model: 'lfm3:1.7b', vramGb: 1.1 },
  { model: 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', vramGb: 0.7 }
]
// - nemotron-3.5-lightning:30b (NVIDIA, étape 167) : MoE 30 Md / 3 Md actifs, tag 30b = q4_K_M, 25 Go ; très rapide.
// - K2 Horizon 32B : dense, 21 Go (voir plus haut).
// - Nanbeige4.3-33B (Apache 2.0, dense, texte seulement, étape 521) : GGUF de bartowski, architecture llama, 20,79 Go.
// - gemma4:26b (Google, MoE 26 Md / 4 Md actifs) : 18,7 Go, lit les images.
// - inkling-2-mini:26b-a5b-iq4_NL (Thinking Machines, Apache 2.0, MoE, étape 521) : tag officiel GGUF, 18,27 Go
//   (modèle + lecteur d'images), « requires 0.40.18 ». Les autres tags sont au format MLX (Mac seulement).
// - muse-glimmer:30b (Meta, Apache 2.0, étape 333) : dense 30 Md + lecteur d'images, Q4_K_M, 18,2 Go.
// - muse-glimmer-1.5:30b-q4_K (Meta, Apache 2.0, note 31 donnée par Léo — capture d'Artificial Analysis du 19/12).
//   Étape 590 : fichier GGUF de Meta sur Hugging Face, refusé par Ollama 0.40.21 et 0.40.24 (« unknown projector
//   type ») → rangé en « futur ». Étape 598 : Ollama 0.40.25 l'ajoute à SA bibliothèque. Registre relu le 20/12 : tag
//   GGUF `30b-q4_K` (= `latest` et `30b`), 19 234 564 456 octets = modèle 15,69 Go (le MÊME fichier que sur Hugging
//   Face, sha256:ded20b3bb3e9…) + lecteur d'images 1,66 Go + modèle brouillon « draft » 1,88 Go (décodage spéculatif
//   « dflash »). Les tags `nvfp4` et `mlx-bf16` sont au format MLX (Mac). `/api/show` : Q4_K_S, completion + vision +
//   tools + thinking. Chargé avec 0.40.25 : l'erreur du lecteur d'images a disparu, mais la machine de mesure (15 Go de
//   RAM) est tuée faute de mémoire avant la première réponse — jamais vu répondre ICI. Étape 598 (0.107.0) : d'abord
//   en « choix manuel seulement ». Étape 599 (Léo : « il est sorti sur Ollama, il ne peut pas ne pas fonctionner » ;
//   « oui » à « le passer en automatique tout de suite ? ») : candidat normal, choisi tout seul dès Ollama 0.40.25.
//   Décision de Léo, prise en connaissance du risque (outils dans Jaris et mémoire réelle non vus) : à revoir à son
//   premier retour d'usage.
// - qwen3.8:27b (Alibaba) : 17,7 Go, outils + réflexion + images.
// - mistral-5-nano:95b-a7b-q4_K_M (Mistral, licence « Mistral 5 Ecosystem Open-Weight » : MIT modifiée, accord à part pour
//   les entreprises de plus d'un milliard de dollars de revenus et les services hébergés ; MoE 95 Md / 6,7 Md actifs).
//   Étape 607 (Léo : « on s'en fout pour mon PC, mais pour les utilisateurs ») : sort des « futurs ». Registre relu le
//   21/12 : 53 016 193 764 octets, un seul fichier GGUF, texte seulement (Mistral annonce les images, ce tag n'a pas de
//   lecteur d'images), « requires 0.40.25 ». Vérifié avec Ollama 0.40.25 sur l'EN-TÊTE du vrai fichier : architecture
//   reconnue, capacités completion + tools + thinking, 51,9 Go avec un contexte de 16 384. Réponses : jamais vues ici
//   (15 Go de RAM), d'où `MANUAL_ONLY_MODELS`. Les tags `nvfp4` et `mlx-bf16` sont au format MLX (Mac).
//   Étape 613 : Léo l'a fait répondre au test de vitesse (28,3 tokens/s, 50,3 Go) ; ses OUTILS dans Jaris restent à voir.
const LARGE_CANDIDATES: ModelCandidate[] = [
  { model: 'mistral-5-nano:95b-a7b-q4_K_M', vramGb: 53.0 },
  { model: 'qwen4:35b-a3b', vramGb: 37.0 },
  { model: 'nemotron-3.5-lightning:30b', vramGb: 25.4 },
  { model: 'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M', vramGb: 22.4 },
  { model: 'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M', vramGb: 21.1 },
  { model: 'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M', vramGb: 20.8 },
  { model: 'gemma4:26b', vramGb: 18.7 },
  { model: 'inkling-2-mini:26b-a5b-iq4_NL', vramGb: 18.3 },
  { model: 'muse-glimmer:30b', vramGb: 18.2 },
  { model: 'qwen3.8:27b', vramGb: 17.7 },
  { model: 'muse-glimmer-1.5:30b-q4_K', vramGb: 19.2 }
]

/**
 * Grands modèles qui peuvent déborder sur la RAM plutôt que d'être écartés faute de VRAM (Léo préfère un vrai grand
 * modèle plus lent à un petit rapide pour les rôles qui réfléchissent le plus). Utilisé par computeModelPicks (budget
 * VRAM+RAM) et pickSafeModel (pas de repli en direct sur un modèle plus petit : Ollama gère le débordement). Recopié
 * dans scripts/benchmark-models.mjs (RAM_OFFLOAD_MODELS), vérifié par test.
 */
const LARGE_RAM_OFFLOAD_MODELS = new Set([
  'mistral-5-nano:95b-a7b-q4_K_M',
  'qwen4:35b-a3b',
  'nemotron-3.5-lightning:30b',
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M',
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M',
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M',
  'gemma4:26b',
  'inkling-2-mini:26b-a5b-iq4_NL',
  'muse-glimmer:30b',
  'qwen3.8:27b',
  'muse-glimmer-1.5:30b-q4_K',
  'north-mini-code-1.0'
])

// Vision : modèles qui lisent une image (vérifié sur leur fiche : badge « Text, Image » ou lecteur d'images dans le
// registre). gemma4:31b (Google, dense 31 Md, 20 Go) n'est candidat QU'ICI : les bugs d'appel d'outils ouverts sur la
// famille Gemma 4 dans Ollama (#18390, #17888, #15539) ne gênent pas la vision, qui n'appelle aucun outil.
// lfm3-vl:2b (Liquid AI, LFM Open License v1.0 comme LFM3, étape 555, Léo : « oui, ajoute-le ») : sans lui, aucun modèle
// noté ne lisait les images sur un petit PC (gemma4:e4b, 7,4 Go chargé, était le plus léger). Lu dans le registre
// d'Ollama : LFM3-VL-2B-Q4_K_M.gguf (1,10 Go, sha256:56dac2e192ff…) + lecteur d'images BF16 (0,38 Go), « requires
// 0.40.13 », capacités vision, outils, réflexion. Vision seulement : en conversation, LFM3 1.7B (note 6) passe devant.
const VISION_CANDIDATES: ModelCandidate[] = [
  { model: 'qwen4:35b-a3b', vramGb: 37.0 },
  { model: 'gemma4:31b', vramGb: 20.4 },
  { model: 'gemma4:26b', vramGb: 18.7 },
  { model: 'inkling-2-mini:26b-a5b-iq4_NL', vramGb: 18.3 },
  { model: 'muse-glimmer:30b', vramGb: 18.2 },
  { model: 'qwen3.8:27b', vramGb: 17.7 },
  { model: 'muse-glimmer-1.5:30b-q4_K', vramGb: 19.2 },
  { model: 'gemma4:e4b', vramGb: 6.6 },
  { model: 'lfm3-vl:2b', vramGb: 1.5 }
]

// Code : north-mini-code-1.0 (Cohere, MoE 128 experts / ~3 Md actifs, tag q4_K_M, 19 Go) et les K2 Horizon (passés
// au test de code, étape 312). Depuis l'étape 160, le rôle Code cherche dans TOUS les modèles : cette liste dit
// seulement quels modèles le tableau range sous « Code ».
const CODE_CANDIDATES: ModelCandidate[] = [
  { model: 'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M', vramGb: 22.4 },
  { model: 'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M', vramGb: 21.1 },
  { model: 'north-mini-code-1.0', vramGb: 18.6 },
  { model: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M', vramGb: 5.6 },
  { model: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', vramGb: 3.2 },
  { model: 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', vramGb: 0.7 }
]
/**
 * Étape 160, Léo : « que tous les modèles soient au même endroit, pas des modèles code, pas des modèles
 * rapide : Jaris choisit le plus rapide dans tous les modèles, le meilleur pour le code — ça peut être des
 * modèles puissants — il n'y a plus de catégorie, sauf pour que l'utilisateur voie quel modèle est rapide ».
 * Déclencheur : le modèle Code (qwen3.6:35b-a3b, Intelligence 18) était moins fort que le Puissant
 * (qwen3.8:27b, 34), simplement parce que le Code ne cherchait QUE dans CODE_CANDIDATES.
 *
 * Les listes ci-dessus restent le CATALOGUE (avec l'historique de recherche de chaque modèle), mais plus aucun
 * rôle ne se limite à « sa » liste : chaque rôle cherche dans ALL_MODELS, avec son propre critère (voir
 * computeModelPicks). Seules les CAPACITÉS réelles d'un modèle restreignent encore un rôle : lire une image
 * (Vision) — un fait sur le modèle, pas une catégorie.
 */
/**
 * Rôle Rapide (étape 161) : part de la vitesse de référence qu'un modèle doit garder pour rester candidat — au
 * plus deux fois plus lent. Au-dessus de ce seuil, c'est l'intelligence qui départage (voir
 * fastEnoughThenSmartest dans computeModelPicks). 75 % jusqu'au 04/10/2026, abaissé à 50 % par Léo en fixant
 * les trois réglages ensemble : Rapide 50 %, Médium 20 %, Puissant/Vision/Code sans minimum.
 */
const RAPIDE_MIN_SPEED_RATIO = 0.5

/**
 * Rôle Médium (Léo, 04/10/2026). Même principe que Rapide, bien moins strict : seuls les modèles vraiment lents
 * (moins d'un cinquième de la vitesse de référence — le plus rapide parmi les meilleurs aux outils, comme Rapide,
 * choix « A » de Léo) sont écartés. Médium fait TOUTES les actions de Jaris : l'intelligence passe avant. Essayé
 * à 50 % : sur une carte de 24 Go, Médium passait de qwen3.8:27b (intelligence 34, vitesse 46) à qwen3.5:27b (23,
 * 75) — un tiers d'intelligence perdue pour le rôle qui agit. Qu'un même modèle serve Médium et Puissant (ou
 * Rapide et Médium) n'est pas un défaut : c'est le meilleur pour les deux, et rien à recharger en changeant de
 * rôle. Différence avec Rapide, au choix de Léo : un modèle sans vitesse mesurée reste candidat.
 */
const MEDIUM_MIN_SPEED_RATIO = 0.2

const ALL_MODELS: ModelCandidate[] = (() => {
  const byModel = new Map<string, ModelCandidate>()
  for (const c of [...FLASH_CANDIDATES, ...MEDIUM_CANDIDATES, ...LARGE_CANDIDATES, ...VISION_CANDIDATES, ...CODE_CANDIDATES]) {
    if (!byModel.has(c.model)) byModel.set(c.model, c)
  }
  // Du plus gros au plus petit : l'ordre dont pickForBudget a besoin (premier qui tient = le plus gros).
  return [...byModel.values()].sort((a, b) => b.vramGb - a.vramGb)
})()

/**
 * Étape 312 : version d'Ollama nécessaire pour CHARGER un modèle dont l'architecture est trop récente pour les
 * versions précédentes (K2 Horizon : `k2-horizon`, inconnue avant 0.40.4). Un tel modèle n'est ni choisi, ni
 * proposé au test, tant que la version installée est plus ancienne — ou encore inconnue (Ollama pas encore
 * interrogé) : télécharger 1 à 21 Go pour un modèle qui ne démarre pas serait pire qu'attendre. « 0.40.4-rc1 »
 * compte comme 0.40.4 : la pré-version le charge déjà (vérifié). Recopiée dans benchmark-models.mjs.
 */
export const MIN_OLLAMA_VERSION: Record<string, string> = {
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': '0.40.4',
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': '0.40.4',
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': '0.40.4',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': '0.40.4',
  // Étape 501 (test de Léo arrêté « code 1 ») : LFM3 déclare lui-même « requires 0.40.13 » dans sa configuration
  // Ollama (lue dans le registre). Mesuré ici avec 0.40.16 : rien ne disait qu'un Ollama plus ancien ne le charge pas.
  'lfm3:1.7b': '0.40.13',
  // Étape 555 : LFM3-VL déclare aussi « requires 0.40.13 » (configuration du tag lfm3-vl:2b dans le registre).
  'lfm3-vl:2b': '0.40.13',
  // Étape 555 : MiniCPM5-15B (architecture `minicpm5_moe`) planté par le llama.cpp de 0.40.19, chargé par 0.40.21 ;
  // K2 Horizon MoVA chargé par 0.40.19 (plus ancien non vérifié) ; qwen4 déclare « requires 0.40.21 ».
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': '0.40.21',
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': '0.40.19',
  'qwen4:35b-a3b': '0.40.21',
  // Étape 598 : Muse Glimmer 1.5 — première version d'Ollama qui connaît son lecteur d'images (0.40.24 le refuse) ;
  // plan mémoire lu par le llama.cpp d'Ollama 0.40.21 à l'étape 590 ; plus ancien non
  // vérifié, donc pas proposé avant.
  'muse-glimmer-1.5:30b-q4_K': '0.40.25',
  // Étape 607 : Mistral 5 Nano déclare « requires 0.40.25 » (configuration du tag dans le registre).
  'mistral-5-nano:95b-a7b-q4_K_M': '0.40.25',
  // Étape 572 : Nanbeige4.3-3B (architecture `nanbeige`) chargé par 0.40.19 et 0.40.21, plus ancien non vérifié.
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': '0.40.19',
  // Étape 521 : Inkling 2 Mini déclare « requires 0.40.18 » (configuration du tag dans le registre) : son architecture
  // n'est dans llama.cpp d'Ollama que depuis cette version.
  'inkling-2-mini:26b-a5b-iq4_NL': '0.40.18'
}

/** Version d'Ollama installée, branchée par main.ts sur le dernier contrôle (dependencyServices.ts). */
let installedOllamaVersion: () => string | null = () => null
export function setOllamaVersionSource(source: () => string | null): void {
  installedOllamaVersion = source
}

/** Même lecture que dependencyServices.ts : « 0.40.4-rc1 » donne 0.40.4. */
function isOlderVersion(version: string, minimum: string): boolean {
  const parts = (v: string): number[] => v.split('.').map((p) => parseInt(p, 10) || 0)
  const a = parts(version)
  const b = parts(minimum)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff < 0
  }
  return false
}

/**
 * Étape 555 : pour le CHOIX des modèles, une version encore inconnue (Ollama pas encore interrogé, ou pas encore installé :
 * Jaris installera alors la dernière publiée) n'écarte rien. Depuis l'étape 555, TOUS les petits modèles notés exigent une
 * version (K2 Horizon 0.40.4, LFM3 0.40.13) : les écarter faisait prendre gemma4:e4b (7,4 Go) à tous les rôles d'un petit
 * PC, impossible à télécharger. Le risque de l'étape 312 (télécharger un modèle qu'Ollama ne charge pas) reste couvert :
 * tout téléchargement d'un choix passe par runQuickSetup, qui relit la version AVANT de choisir (étape 346) — avec une
 * version connue trop ancienne, ces modèles restent écartés. La liste des modèles à TESTER reste stricte.
 */
function modelsTooNewForChoice(): Set<string> {
  const version = installedOllamaVersion()
  return version ? modelsNeedingNewerOllama(version) : new Set()
}

/** Modèles que cette version d'Ollama ne sait pas charger (version inconnue : tous ceux qui en exigent une). */
export function modelsNeedingNewerOllama(version: string | null = installedOllamaVersion()): Set<string> {
  return new Set(
    Object.entries(MIN_OLLAMA_VERSION)
      .filter(([, minimum]) => !version || isOlderVersion(version, minimum))
      .map(([model]) => model)
  )
}

/**
 * Étape 607 (Léo : « À la main d'abord ») : modèles au catalogue mais JAMAIS choisis tout seuls — visibles dans le
 * Classement et proposés en « Personnalisé ». Personne ne les reçoit sans l'avoir demandé tant qu'ils n'ont pas été vus
 * répondre dans Jaris (Muse Glimmer 1.5, mis en automatique avant, avait des outils cassés : étape 605). À vider quand le
 * modèle est vérifié sur le PC de Léo.
 */
export const MANUAL_ONLY_MODELS: ReadonlySet<string> = new Set(['mistral-5-nano:95b-a7b-q4_K_M'])

/** Modèles qui lisent une image (vision native vérifiée sur ollama.com, voir VISION_CANDIDATES). */
const READS_IMAGES = new Set(VISION_CANDIDATES.map((c) => c.model))

/**
 * Modèles qui savent tenir une conversation avec appel d'outils — tous sauf les spécialistes du code, jamais
 * testés en conversation. Sert au repli en direct (pickSafeModel) : jamais basculer une conversation sur un
 * modèle qui n'a pas fait ses preuves pour ça.
 */
const CONVERSATION_MODELS = new Set([...FLASH_CANDIDATES, ...MEDIUM_CANDIDATES, ...LARGE_CANDIDATES].map((c) => c.model))

/**
 * Étiquette AFFICHÉE seulement (Léo : « garde quand même rapide, moyen, pour que les utilisateurs voient ») —
 * n'entre dans AUCUN choix. Seuils tirés des anciennes listes : Rapide allait jusqu'à 3 Go, Médium jusqu'à
 * ~10 Go, Puissant commençait à 14 Go.
 */
export function modelCategory(vramGb: number): ModelCategory {
  if (vramGb <= 3) return 'Rapide'
  if (vramGb <= 10) return 'Moyen'
  return 'Puissant'
}

/**
 * Tous les identifiants de modèles candidats (tous paliers + vision confondus, sans doublon), pour l'étape
 * 29 (veille) : comparé au dernier snapshot connu du profil pour détecter les modèles ajoutés à ce fichier
 * depuis (nouvelle version de Jaris) et prévenir l'utilisateur au lieu d'attendre qu'il relance l'analyse
 * de lui-même.
 */
/** Étape 514 : chaque modèle de Jaris et sa taille approximative (poids), pour le test de vitesse. */
export function getAllCandidateSizes(): { model: string; sizeGb: number }[] {
  return ALL_MODELS.map((c) => ({ model: c.model, sizeGb: c.vramGb }))
}

/**
 * Étape 572 : modèles proposés au SEUL test de vitesse, jamais choisis pour un rôle ni montrés au Classement — sans note
 * d'Artificial Analysis (étape 555 : pas de note, pas de catalogue). Une fois la note connue, le modèle passe dans la
 * liste de son rôle (Nanbeige4.3-3B y est passé à l'étape 573). Vide pour l'instant.
 */
const SPEED_TEST_ONLY_CANDIDATES: ModelCandidate[] = []

/** Tout ce que le test de vitesse peut mesurer : le catalogue, plus les modèles à mesurer avant d'y entrer. */
export function getSpeedTestCandidateSizes(): { model: string; sizeGb: number }[] {
  const known = new Set(ALL_MODELS.map((c) => c.model))
  const extra = SPEED_TEST_ONLY_CANDIDATES.filter((c) => !known.has(c.model))
  return [...ALL_MODELS, ...extra].map((c) => ({ model: c.model, sizeGb: c.vramGb }))
}

export function getAllCandidateModelIds(): string[] {
  return ALL_MODELS.map((c) => c.model)
}

function pickForBudget(candidates: ModelCandidate[], budgetGb: number): string {
  const fit = candidates.find((c) => memoryNeedGb(c) <= budgetGb)
  return (fit ?? candidates[candidates.length - 1]).model
}

export async function detectGpu(): Promise<{ name: string | null; vramGb: number | null }> {
  try {
    const { stdout } = await execAsync('nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits', {
      windowsHide: true,
      timeout: 3_000
    })
    const firstLine = stdout.trim().split('\n')[0] ?? ''
    const [name, mibRaw] = firstLine.split(',').map((s) => s.trim())
    const mib = parseInt(mibRaw, 10)
    return { name: name || null, vramGb: Number.isFinite(mib) ? Math.round((mib / 1024) * 10) / 10 : null }
  } catch {
    // Étape 208 : pas de nvidia-smi = pas forcément pas de carte (AMD, Intel) — voir detectGpuFromRegistry.
    return process.platform === 'win32' ? detectGpuFromRegistry() : { name: null, vramGb: null }
  }
}

/**
 * Étape 208 (Léo, PC d'un ami avec une AMD Radeon RX 7600 de 8 Go : « aucune carte graphique NVIDIA détectée,
 * mais j'en ai assez ? ») : nvidia-smi n'existe QUE sur les cartes NVIDIA, donc une AMD ou une Intel passait pour
 * « pas de carte du tout » — vidéo refusée, et modèles Ollama choisis comme pour une machine sans carte. Windows
 * note la mémoire de chaque carte graphique, toutes marques confondues, dans le registre de sa classe de
 * périphériques (valeur `HardwareInformation.qwMemorySize`, sur 64 bits). `Win32_VideoController.AdapterRAM`
 * n'est PAS utilisé : il est limité à 32 bits et plafonne à 4 Go, donc faux pour une carte de 8 Go.
 * Script sans aucune donnée venue de l'extérieur, passé encodé (`-EncodedCommand`) : rien à échapper.
 */
export const REGISTRY_GPU_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' |",
  "  Where-Object { $_.'HardwareInformation.qwMemorySize' } |",
  "  ForEach-Object {",
  "    $v = $_.'HardwareInformation.qwMemorySize'",
  '    if ($v -is [byte[]]) { $v = [BitConverter]::ToUInt64($v, 0) }',
  '    [pscustomobject]@{ name = [string]$_.DriverDesc; bytes = [double]$v }',
  '  } | ConvertTo-Json -Compress'
].join('\n')

/**
 * Lit la sortie du script ci-dessus : la carte qui a le PLUS de mémoire (une carte intégrée Intel à côté d'une
 * AMD dédiée n'a que quelques centaines de Mo). PowerShell 5.1 sort UN objet seul au lieu d'un tableau d'un
 * élément (`ConvertTo-Json` sans `-AsArray`, piège déjà rencontré à l'étape 32) : les deux formes sont acceptées.
 */
export function parseRegistryGpus(stdout: string): { name: string | null; vramGb: number | null } {
  let data: unknown
  try {
    data = JSON.parse(stdout.trim())
  } catch {
    return { name: null, vramGb: null }
  }
  const entries = (Array.isArray(data) ? data : [data]) as Array<{ name?: unknown; bytes?: unknown }>
  let best: { name: string | null; bytes: number } | null = null
  for (const entry of entries) {
    const bytes = typeof entry?.bytes === 'number' ? entry.bytes : NaN
    if (!Number.isFinite(bytes) || bytes <= 0) continue
    if (!best || bytes > best.bytes) best = { name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null, bytes }
  }
  // Moins de 1 Go : une carte intégrée seule, qui n'accélère rien de ce que fait Jaris — traitée comme « pas de carte ».
  if (!best || best.bytes < 1024 ** 3) return { name: null, vramGb: null }
  return { name: best.name, vramGb: Math.round((best.bytes / 1024 ** 3) * 10) / 10 }
}

async function detectGpuFromRegistry(): Promise<{ name: string | null; vramGb: number | null }> {
  try {
    const encoded = Buffer.from(REGISTRY_GPU_SCRIPT, 'utf16le').toString('base64')
    const { stdout } = await execAsync(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, { windowsHide: true, timeout: 10_000 })
    return parseRegistryGpus(stdout)
  } catch {
    return { name: null, vramGb: null }
  }
}

/**
 * Au-delà de cette température (°C), la RTX 3070 (et la plupart des cartes grand public) commence à
 * throttler : c'est le signal qu'on utilise pour économiser le GPU le temps qu'il refroidisse, pas une
 * limite de sécurité matérielle en soi.
 */
export const GPU_TEMP_LIMIT_C = 83

/** Petite marge en plus du modèle lui-même (contexte, activations...) avant de le considérer "à sa place". */
const LIVE_SAFETY_MARGIN_GB = 0.5

export interface LiveGpuStatus {
  freeVramGb: number | null
  tempC: number | null
}

/**
 * Contrairement à `pickBestModelsFromBenchmark` (VRAM totale, fixe, pour définir une fois pour toutes les 3
 * paliers), cette fonction lit l'état réel du GPU à l'instant présent (VRAM libre, température) : elle sert à
 * vérifier, juste avant chaque question, que le modèle normalement choisi tient encore la route compte
 * tenu de ce qui tourne en parallèle (jeu, navigateur...) sur la machine, sans jamais changer les paliers
 * eux-mêmes.
 */
/**
 * Étape 437 : l'état de la carte qui fait tourner LES MODÈLES. Sur une machine louée connectée, la carte de ce PC n'y
 * est pour rien : ni sa mémoire libre (un jeu lancé) ni sa chaleur ne doivent faire prendre un modèle plus petit.
 */
export async function getModelGpuStatus(): Promise<LiveGpuStatus> {
  if (modelsRemote()) return { freeVramGb: null, tempC: null }
  const live = await getLiveGpuStatus()
  // Étape 536 : en « Le plus de modèles », les modèles sont choisis pour déborder sur la RAM. La mémoire libre de la
  // carte ne dit plus rien : la compter remplaçait le modèle choisi par un plus petit à chaque question (comme les
  // gros modèles faits pour déborder, exemptés dans pickSafeModel). Ollama gère lui-même le débordement.
  const mode = await Promise.resolve(memoryModeSource()).catch((): MemoryMode => 'balanced')
  return mode === 'models' ? { ...live, freeVramGb: null } : live
}

/** Étape 536 : le réglage « Mémoire des modèles » du profil, branché par main.ts (lu à chaque appel). */
let memoryModeSource: () => MemoryMode | Promise<MemoryMode> = () => 'balanced'
export function setMemoryModeSource(source: () => MemoryMode | Promise<MemoryMode>): void {
  memoryModeSource = source
}

/** Étape 437 : la taille d'un modèle de Jaris (Go), pour les fils de calcul sur une machine louée ; inconnue : `undefined`. */
export function modelSizeGb(model: string): number | undefined {
  return ALL_MODELS.find((c) => c.model === model || `${c.model}:latest` === model)?.vramGb
}

/** Branché par main.ts sur `config.ollama.remote` (lu à l'appel, dans la portée du travail en cours). */
let modelsRemote: () => boolean = () => false
export function setModelsRemoteSource(source: () => boolean): void {
  modelsRemote = source
}

export async function getLiveGpuStatus(): Promise<LiveGpuStatus> {
  try {
    // Étape 346 : appelé avant CHAQUE réponse — un pilote NVIDIA bloqué ne doit jamais bloquer Jaris avec lui.
    const { stdout } = await execAsync('nvidia-smi --query-gpu=memory.free,temperature.gpu --format=csv,noheader,nounits', {
      windowsHide: true,
      timeout: 3_000
    })
    const firstLine = stdout.trim().split('\n')[0] ?? ''
    const [freeRaw, tempRaw] = firstLine.split(',').map((s) => s.trim())
    const freeMib = parseInt(freeRaw, 10)
    const temp = parseInt(tempRaw, 10)
    return {
      freeVramGb: Number.isFinite(freeMib) ? Math.round((freeMib / 1024) * 10) / 10 : null,
      tempC: Number.isFinite(temp) ? temp : null
    }
  } catch {
    return { freeVramGb: null, tempC: null }
  }
}

/**
 * Dans les candidats du palier donné, choisit le plus gros qui tient dans la VRAM *libre* à l'instant
 * présent — mais uniquement parmi les modèles réellement installés (`installedModels`, via `ollama list`) :
 * seul le modèle normalement configuré pour ce palier a été téléchargé pendant le scan de capacité, les
 * autres candidats du palier n'ont peut-être jamais été récupérés. Se replier dessus provoquerait un
 * "model not found" en pleine conversation. Si aucun candidat du palier n'est installé, on garde
 * `fallbackModel` (celui normalement configuré) tel quel plutôt que de risquer un modèle absent.
 *
 * Exception : si `fallbackModel` est un candidat "Puissant" pensé pour déborder sur la RAM
 * (LARGE_RAM_OFFLOAD_MODELS), ce repli VRAM-seule n'a pas de sens — il verrait TOUJOURS "pas assez de VRAM
 * libre" (c'est prévu, il tourne à cheval sur VRAM+RAM) et le remplacerait systématiquement par un petit
 * modèle à chaque question, annulant le choix fait par pickBestModelsFromBenchmark. Ollama gère lui-même le
 * débordement RAM à chaque chargement, pas besoin de ce filet de sécurité pour ces candidats-là.
 */
export function pickSafeModel(freeVramGb: number, installedModels: string[], fallbackModel: string): string {
  if (LARGE_RAM_OFFLOAD_MODELS.has(fallbackModel)) return fallbackModel
  return pickSafeAmong(ALL_MODELS.filter((c) => CONVERSATION_MODELS.has(c.model)), freeVramGb, installedModels, fallbackModel)
}

/**
 * Étape 160 : le modèle choisi est GARDÉ tant qu'il tient dans la VRAM libre — seul un modèle qui ne tient
 * plus est remplacé, par le plus gros modèle installé qui tient. Avant, chaque rôle avait sa propre petite
 * liste, donc « le plus gros qui tient » restait dans le même genre de modèle ; dans une liste unique, sans ce
 * garde, le modèle Rapide aurait été remplacé par un plus gros (plus lent) à chaque question.
 */
function pickSafeAmong(pool: ModelCandidate[], freeVramGb: number, installedModels: string[], fallbackModel: string): string {
  const budget = Math.max(0, freeVramGb - LIVE_SAFETY_MARGIN_GB)
  const current = pool.find((c) => c.model === fallbackModel)
  if (current && memoryNeedGb(current) <= budget) return fallbackModel
  const installedCandidates = pool.filter((c) => installedModels.includes(c.model))
  if (installedCandidates.length === 0) return fallbackModel
  return pickForBudget(installedCandidates, budget)
}

/**
 * Même logique que pickSafeModel ci-dessus, mais pour le modèle de vision (liste de candidats séparée, pas
 * un palier de ModelTiers) : le modèle choisi une fois pour toutes au scan de capacité peut ne plus tenir
 * dans la VRAM *libre* à l'instant présent (conversation déjà chargée, jeu ou navigateur en parallèle...),
 * ce qui forcerait sinon Ollama à décharger/recharger un gros modèle et ferait traîner look_at_screen.
 */
/** Étape 366 : les modèles de Jaris qui lisent les images — ceux parmi lesquels pickSafeVisionModel peut choisir. */
export function imageReadingModels(): string[] {
  return ALL_MODELS.filter((c) => READS_IMAGES.has(c.model)).map((c) => c.model)
}

export function pickSafeVisionModel(freeVramGb: number, installedModels: string[], fallbackModel: string): string {
  return pickSafeAmong(ALL_MODELS.filter((c) => READS_IMAGES.has(c.model)), freeVramGb, installedModels, fallbackModel)
}

/** Les trois paliers couverts par scripts/verified-tool-scores.md, voir parseVerifiedToolScores. */
/**
 * `scenarios` (étape 232) : « Demandes complètes », jouées de bout en bout par scripts/benchmark-scenarios.mjs. Lues
 * ici pour savoir quels modèles restent à tester ; le choix des modèles ne s'en sert pas encore.
 */
export type VerifiedTier = 'conversation' | 'vision' | 'code' | 'scenarios'

/**
 * Relit scripts/verified-tool-scores.md (commité dans le dépôt, voir son en-tête pour le pourquoi) : scores
 * de fiabilité vérifiés une fois par Léo sur sa machine, valables pour tout le monde — jamais de vitesse
 * dedans (la vitesse est mesurée sur le PC de chacun, voir localSpeedOf). Trois
 * tableaux séparés par palier (sections "## Conversation/Vision/Code"), PAS une seule map globale par nom de
 * modèle : `qwen3.5:4b` (et `gemma4:e4b`) sont candidats à la fois en Conversation et en Vision — un score
 * conversation ne doit jamais être confondu avec, ni écraser, un score vision pour le même nom de modèle
 * (bug déjà rencontré une fois dans benchmark-results.md avant qu'on ne le corrige ici).
 * Étape 533 : ces scores ne choisissent plus les modèles (notes UGI puis duels, parseUgiScores) ; ils restent lus pour
 * la liste des modèles à tester par le script (describeModelsToTest), gardée pour plus tard.
 */
export function parseVerifiedToolScores(): Record<VerifiedTier, Map<string, string>> {
  const results: Record<VerifiedTier, Map<string, string>> = {
    conversation: new Map(),
    vision: new Map(),
    code: new Map(),
    scenarios: new Map()
  }
  let raw: string
  try {
    raw = readFileSync(join(resourcesRoot(), 'scripts', 'verified-tool-scores.md'), 'utf-8')
  } catch {
    return results
  }

  let currentTier: VerifiedTier | null = null
  for (const line of raw.split('\n')) {
    if (line.startsWith('## ')) {
      const heading = line.slice(3).trim().toLowerCase()
      currentTier = heading.startsWith('conversation')
        ? 'conversation'
        : heading.startsWith('vision')
          ? 'vision'
          : heading.startsWith('code')
            ? 'code'
            : heading.startsWith('demandes')
              ? 'scenarios'
              : null
      continue
    }
    if (!currentTier || !line.startsWith('|') || line.includes('---') || line.includes('Modèle')) continue
    const cells = line
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean)
    if (cells.length !== 2) continue
    const [model, score] = cells
    results[currentTier].set(model, score)
  }
  return results
}


/**
 * Étape 322, Léo : « ça change pas mon pc et ton pc pour les scores tu es sûr ? », puis « oui » pour retester.
 * Modèles de la section « À remesurer » de verified-tool-scores.md : leurs scores ont été mesurés ailleurs que sur le
 * PC de Léo. Jaris les garde pour ses choix en attendant, mais le bouton de test les propose comme s'ils n'avaient
 * aucun score, et le script les reteste en entier (même section lue par readVerifiedModels, benchmark-models.mjs).
 */
export function parseModelsToRemeasure(): Set<string> {
  const models = new Set<string>()
  let raw: string
  try {
    raw = readFileSync(join(resourcesRoot(), 'scripts', 'verified-tool-scores.md'), 'utf-8')
  } catch {
    return models
  }
  let inSection = false
  for (const line of raw.split('\n')) {
    if (line.startsWith('## ')) {
      inSection = line.slice(3).trim().toLowerCase().startsWith('à remesurer')
      continue
    }
    if (!inSection || !line.startsWith('|') || line.includes('---') || line.includes('Modèle')) continue
    const model = line.split('|')[1]?.trim()
    if (model) models.add(model)
  }
  return models
}

/**
 * Nombre de réponses notées par le test de conversation ACTUEL : 26 questions posées 3 fois chacune (étape 230,
 * CONVERSATION_TOTAL dans scripts/benchmark-cases.mjs — copie vérifiée par scripts/test-benchmark-cases.mjs).
 * Un score de conversation sur un autre total (« 16/17 », version 4) vient d'un ancien test.
 */
export const CONVERSATION_TEST_TOTAL = 78

/**
 * Vision : 10 questions de lecture et 7 de visée (une étape de pilotage de l'écran), posées 2 fois (VISION_TOTAL,
 * scripts/benchmark-vision.mjs, étapes 232-233). Avant : sur 20, 18 puis 3.
 */
export const VISION_TEST_TOTAL = 34

/** Étapes 232-233 : demandes complètes, 40 demandes dont 8 rejouées (SCENARIO_TOTAL, scripts/benchmark-scenarios.mjs). */
export const SCENARIO_TEST_TOTAL = 48

/** Étape 232 : code, 5 applications générées puis ouvertes et utilisées (CODE_TOTAL, scripts/benchmark-code.mjs). Avant : sur 3. */
export const CODE_TEST_TOTAL = 5

/** Versions des tests en cours (copies de CONVERSATION/SCENARIO/VISION/CODE_TEST_VERSION des scripts, vérifiées par test). */
export const CONVERSATION_TEST_VERSION = 8
export const SCENARIO_TEST_VERSION = 5
export const VISION_TEST_VERSION = 6
export const CODE_TEST_VERSION = 5

/**
 * Étape 242 : la demande porte-t-elle sur l'écran lui-même (« qu'est-ce qu'il y a sur mon écran ? », « tu vois
 * quoi ? ») ? Seule une telle demande s'arrête sur la description de l'écran (court-circuit de look_at_screen,
 * assistant.ts) ; regarder l'écran EN PLEINE TÂCHE (« ouvre Discord et écris… ») rend la main au modèle pour
 * finir. Ici plutôt que dans assistant.ts pour servir aussi à campaignCompletion ci-dessous. Copie dans
 * scripts/benchmark-scenarios.mjs, vérifiée identique par test.
 */
export function isScreenQuestion(prompt: string): boolean {
  const text = prompt.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  return /\becrans?\b|\btu vois\b|\bvois[- ]tu\b|\bce que tu vois\b/.test(text)
}

/**
 * Étape 242 : une demande jouée AVANT le correctif, où « regarder l'écran » en pleine tâche avait arrêté Jaris
 * (un tour court-circuité par look_at_screen, alors que ce n'était ni le premier outil du tour ni une question sur
 * l'écran). Avec Jaris corrigé, le modèle aurait continué : la demande est à refaire. Une demande jouée après le
 * correctif ne peut plus avoir cette forme, donc elle n'est jamais refaite deux fois.
 */
export function lookStoppedTask(row: { calls?: unknown; turns?: unknown }): boolean {
  const calls = Array.isArray(row.calls) ? (row.calls as Array<{ turn?: number; name?: string }>) : []
  const turns = Array.isArray(row.turns) ? (row.turns as Array<{ user?: string; shortCircuit?: boolean }>) : []
  return turns.some((turn, index) => {
    const ofTurn = calls.filter((c) => c.turn === index)
    if (!turn?.shortCircuit || ofTurn.at(-1)?.name !== 'look_at_screen') return false
    return ofTurn.length > 1 || !isScreenQuestion(String(turn.user ?? ''))
  })
}

/**
 * Étape 402 : une demande jouée quand Jaris abandonnait après 10 allers-retours. Avec 20 actions puis une dernière
 * réponse sans outil, le modèle aurait continué : à refaire. Jouée après, elle n'a plus ce message (refaite une fois).
 * Copie dans scripts/benchmark-scenarios.mjs, vérifiée identique par test.
 */
export function roundsStoppedTask(row: { turns?: unknown }): boolean {
  const turns = Array.isArray(row.turns) ? (row.turns as Array<{ error?: unknown }>) : []
  return turns.some((turn) => /^plus de 10 allers-retours/.test(String(turn?.error ?? '')))
}

/**
 * Étapes 528 et 530 : applications dont la réflexion avait rempli toute la fenêtre SANS rien écrire, AVANT que le test
 * ne réessaie comme Jaris (fenêtre doublée) — à refaire une fois. Copie de CODE_CTX_RETRY, CODE_CASES_TO_REDO,
 * codeNeedsLargerCtx et codeCutToRedo (scripts/benchmark-code.mjs), vérifiée identique par test.
 */
export const CODE_CTX_RETRY = 3
export const CODE_CASES_TO_REDO: ReadonlyArray<readonly [string, string]> = [
  ['inkling-2-mini:26b-a5b-iq4_NL', 'addition'],
  ['inkling-2-mini:26b-a5b-iq4_NL', 'liste-taches']
]
const LEAKED_THINK_END_CODE = /<\/(?:ifm\|)?think>/gi
function withoutLeakedThinking(content: string): string {
  let end = -1
  for (const match of content.matchAll(LEAKED_THINK_END_CODE)) end = (match.index ?? 0) + match[0].length
  return end < 0 ? content : content.slice(end).trimStart()
}
export function codeNeedsLargerCtx(data: { done_reason?: unknown; message?: { content?: unknown; tool_calls?: unknown[] } } | null | undefined): boolean {
  if (data?.done_reason !== 'length') return false
  const content = withoutLeakedThinking(String(data?.message?.content ?? '')).trim()
  return !content && !((data?.message?.tool_calls?.length ?? 0) > 0)
}
export function codeCutToRedo(row: Record<string, unknown>): boolean {
  if (row?.type !== 'code' || row.ctxRetry === CODE_CTX_RETRY) return false
  if (CODE_CASES_TO_REDO.some(([model, id]) => model === row.model && id === row.id)) return true
  return row.ok !== true && (row.meta as { done_reason?: unknown } | undefined)?.done_reason === 'length'
}

/** Réponse d'Ollama quand le modèle n'est pas (ou plus) là : copie de MODEL_NOT_FOUND (benchmark-models.mjs). */
const MODEL_NOT_FOUND = /model '[^']+' not found/

/** Modèles qui ont TOUT fait, sans cas encore à refaire, dans le fichier brut d'une campagne (rôle par rôle). */
export interface CampaignCompletion {
  /**
   * Étape 322 : les 78 questions aussi. Sans elles, un modèle sans score de conversation restait proposé par le
   * bouton juste après avoir TOUT passé, jusqu'à ce que ses scores soient recopiés — le bouton qui reste alors que
   * Léo vient de faire le test. Les questions ne sont jamais rejouées par le script : jamais « à refaire ».
   */
  conversation?: Set<string>
  scenarios: Set<string>
  vision: Set<string>
  code: Set<string>
  /**
   * Étape 244 : modèles qui ont encore un cas à refaire dans la campagne (délai dépassé, plantage pas encore
   * rejoué, demande arrêtée par l'ancien regard sur l'écran) — à refaire MÊME si leur score est déjà recopié dans
   * verified-tool-scores.md. Sans ça, le bouton ne proposait pas les 67 demandes de l'étape 242 (Léo : « je vois
   * pas tester les modèles avec la dernière version ») : leurs modèles avaient déjà un score sur 48.
   */
  todo?: { scenarios: Set<string>; vision: Set<string>; code: Set<string> }
  /** Étape 433 : nombre de cas à refaire, par « rôle|modèle » (pour estimer la durée du rejeu). */
  todoCases?: Map<string, number>
}

/**
 * Léo, 05/10/2026 (« fais-moi le bouton test, pour que je teste les derniers modèles ») : après une campagne, le
 * bouton ne doit proposer QUE ce qui reste à faire — un modèle sauté, ou un cas arrêté par le délai ou planté —,
 * pas les 42 modèles dont les scores ne sont pas encore recopiés dans verified-tool-scores.md. Même règle que le
 * rejeu du script (replayTimedOut, benchmark-models.mjs) : la DERNIÈRE ligne de chaque cas compte ; un délai
 * dépassé reste à refaire, un plantage aussi tant qu'il n'a pas été rejoué une fois.
 */
export function campaignCompletion(tracesText: string): CampaignCompletion {
  type Role = 'conversation' | 'scenarios' | 'vision' | 'code'
  const latest = new Map<string, { role: Role; model: string; pending: boolean }>()
  let versions: Record<string, number> | null = null
  for (const line of tracesText.split('\n')) {
    if (!line.trim()) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (row.type === 'campagne') {
      versions = (row.versions as Record<string, number> | undefined) ?? null
      continue
    }
    const model = String(row.model)
    // Étape 315 : « model not found » reste à faire même après un rejeu — le modèle n'a jamais répondu (supprimé
    // avant son rejeu, ou illisible par Ollama). Sans ça, K2 Horizon 0.9B, jamais testé en code, n'était plus proposé.
    const reason = String(row.reason ?? '')
    const pending =
      Boolean(row.timeout) ||
      (/^erreur/.test(reason) && (!row.replay || MODEL_NOT_FOUND.test(reason))) ||
      (row.type === 'demande' && (lookStoppedTask(row) || roundsStoppedTask(row))) ||
      codeCutToRedo(row)
    if (row.type === 'question' && versions?.conversation === CONVERSATION_TEST_VERSION) {
      latest.set(`conversation|${model}|${row.index}|${row.pass}`, { role: 'conversation', model, pending: false })
    } else if (row.type === 'demande' && versions?.demandes === SCENARIO_TEST_VERSION) {
      latest.set(`scenarios|${model}|${row.id}|${row.pass}`, { role: 'scenarios', model, pending })
    } else if (row.type === 'vision' && versions?.vision === VISION_TEST_VERSION) {
      latest.set(`vision|${model}|${row.kind}|${row.file}|${row.id}|${row.pass}`, { role: 'vision', model, pending })
    } else if (row.type === 'code' && versions?.code === CODE_TEST_VERSION) {
      latest.set(`code|${model}|${row.id}`, { role: 'code', model, pending })
    }
  }
  // Étape 528 : les applications coupées des anciennes campagnes, absentes de ces traces, restent à refaire (une fois).
  for (const [model, id] of CODE_CASES_TO_REDO) {
    if (!latest.has(`code|${model}|${id}`)) latest.set(`code|${model}|${id}`, { role: 'code', model, pending: true })
  }
  const totals: Record<Role, number> = {
    conversation: CONVERSATION_TEST_TOTAL,
    scenarios: SCENARIO_TEST_TOTAL,
    vision: VISION_TEST_TOTAL,
    code: CODE_TEST_TOTAL
  }
  const counts = new Map<string, { cases: number; pending: boolean }>()
  for (const { role, model, pending } of latest.values()) {
    const key = `${role}|${model}`
    const entry = counts.get(key) ?? { cases: 0, pending: false }
    entry.cases++
    entry.pending ||= pending
    counts.set(key, entry)
  }
  const done = { conversation: new Set<string>(), scenarios: new Set<string>(), vision: new Set<string>(), code: new Set<string>() }
  const todo = { conversation: new Set<string>(), scenarios: new Set<string>(), vision: new Set<string>(), code: new Set<string>() }
  for (const [key, { cases, pending }] of counts) {
    const [role, ...rest] = key.split('|') as [Role, ...string[]]
    if (cases === totals[role] && !pending) done[role].add(rest.join('|'))
    if (pending) todo[role].add(rest.join('|'))
  }
  const todoCases = new Map<string, number>()
  for (const { role, model, pending } of latest.values()) {
    if (pending) todoCases.set(`${role}|${model}`, (todoCases.get(`${role}|${model}`) ?? 0) + 1)
  }
  return { ...done, todo, todoCases }
}

/**
 * Étape 533 (étape 555 : note d'Artificial Analysis au lieu d'UGI) : part de la meilleure note (parmi les modèles qui
 * tiennent) qu'un modèle doit avoir pour donner la vitesse de référence de Faible et Moyen (speedReference,
 * computeModelPicks) : un petit modèle très rapide mais faible ne doit pas relever la barre de vitesse pour tout le monde.
 */
export const SPEED_REFERENCE_NOTE_SHARE = 0.5

/**
 * Étape 539 (Léo, sur ses vitesses mesurées : « ça dépend, s'il prend un gros modèle rapide », puis « ça dépend si
 * l'utilisateur prend rapide, équilibré ou gros modèles », réponse : « Rapide et Équilibré : 10 t/s min ») : en « Le plus
 * rapide » et « Équilibré », Élevé, Vision et Code ne prennent jamais un modèle MESURÉ sous SLOW_MODEL_SPEED tokens/s
 * quand un autre qui tient ne l'est pas (vitesse inconnue = pas lent). En « Le plus de modèles » : la meilleure note,
 * même lente. Sans cette règle, sur 8 Go + 32 Go en Équilibré, Élevé prenait qwen3.5:27b (3,3 tokens/s) : ses duels
 * triplent sa note, aucun modèle rapide n'en approchait.
 */
export const SLOW_MODEL_SPEED = 10

/**
 * Étape 367 : la vitesse d'un modèle sur CE PC (mesurée à chaque réponse, speedStore.ts ; règles dans
 * shared/localSpeed.ts), branchée par main.ts — un import ici obligerait chaque test de ce module à la fournir.
 * Étape 498 (Léo : « supprime toutes les vitesses, tous les trucs d'Artificial Analysis, on va les mesurer sur le PC ») :
 * plus aucune vitesse publiée. Sans mesure sur ce PC, la vitesse est inconnue.
 */
export type LocalSpeedResolver = (model: string) => ResolvedSpeed
let localSpeedResolver: LocalSpeedResolver | null = null
export function setLocalSpeedResolver(resolver: LocalSpeedResolver | null): void {
  localSpeedResolver = resolver
}

export function localSpeedOf(model: string): ResolvedSpeed {
  return localSpeedResolver ? localSpeedResolver(model) : { speed: null, kind: null }
}

/**
 * La vitesse utilisée pour choisir les modèles, `undefined` si elle est inconnue (même convention qu'avant).
 * Étape 517 : une vitesse PUBLIÉE (mesurée par Léo sur sa carte, shared/publishedSpeeds.ts) ne compte que si le modèle
 * tenait entièrement dans cette carte : au-delà, il débordait sur la RAM là-bas (3 tokens/s pour un 27B sur 8 Go), ce
 * qui ne dit rien d'un PC à grosse carte — compter ce chiffre écarterait à tort les gros modèles de Moyen sur 24 Go.
 * L'écran, lui, les montre toutes, avec la machine de mesure.
 * Étape 539 : sauf sur un PC dont la carte n'est PAS plus grande que la carte de mesure (`vramGb`) : le modèle y déborde
 * aussi sur la RAM, la mesure vaut donc pour lui. Sans elle, en « Le plus de modèles » sur 8 Go + 32 Go de RAM, Moyen
 * prenait qwen3.5:27b (3,3 tokens/s), sa vitesse étant ignorée. Sans carte graphique : pas de comparaison possible.
 */
function speedFor(model: string, vramGb: number | null = null): number | undefined {
  const resolved = localSpeedOf(model)
  if (resolved.speed === null) return undefined
  if (resolved.kind === 'published') {
    const candidate = ALL_MODELS.find((c) => c.model === model)
    if (!candidate || resolved.referenceVramGb === undefined) return undefined
    const spilledThere = memoryNeedGb(candidate) > resolved.referenceVramGb
    const spillsHereToo = vramGb !== null && vramGb <= resolved.referenceVramGb
    if (spilledThere && !spillsHereToo) return undefined
    // Étape 520 (audit) : remise à l'échelle de CE PC dès qu'un modèle publié y a été testé (pcSpeedFactor) — sinon une
    // mesure d'ici, comparée aux vitesses d'une autre carte, pénalisait le modèle testé.
    return resolved.speed * (resolved.pcFactor ?? 1)
  }
  return resolved.speed
}

/** Étape 539 : un modèle mesuré trop lent (sous SLOW_MODEL_SPEED tokens/s) ; vitesse inconnue = pas lent. */
function isTooSlow(model: string, vramGb: number | null): boolean {
  const speed = speedFor(model, vramGb)
  return speed !== undefined && speed < SLOW_MODEL_SPEED
}

/**
 * Étape 331, Léo (« revoit tous les modèles et doit mettre s'il est Q4 ou pas ») : version compressée réellement
 * téléchargée par Jaris pour chaque modèle, lue le 19/10/2026 dans le registre lui-même (champ `file_type` de la
 * configuration d'Ollama ; pour un import hf.co/, le tag). Q4_K_M partout sauf Inkling 2 Mini (IQ4_NL, le seul tag
 * GGUF publié). Affichage seulement.
 */
export const MODEL_QUANTIZATION: Record<string, string> = {
  'mistral-5-nano:95b-a7b-q4_K_M': 'Q4_K_M',
  'nemotron-3.5-lightning:30b': 'Q4_K_M',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': 'Q4_K_M',
  'gemma4:31b': 'Q4_K_M',
  'gemma4:26b': 'Q4_K_M',
  'north-mini-code-1.0': 'Q4_K_M',
  'qwen3.8:27b': 'Q4_K_M',
  'muse-glimmer:30b': 'Q4_K_M',
  'muse-glimmer-1.5:30b-q4_K': 'Q4_K_S',
  'inkling-2-mini:26b-a5b-iq4_NL': 'IQ4_NL',
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 'Q4_K_M',
  'gemma4:e4b': 'Q4_K_M',
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 'Q4_K_M',
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 'Q4_K_M',
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': 'Q4_K_M',
  'lfm3:1.7b': 'Q4_K_M',
  'lfm3-vl:2b': 'Q4_K_M',
  'qwen4:35b-a3b': 'Q4_K_M',
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': 'Q4_K_M',
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': 'Q4_K_M',
  'nemotron-3-nano:4b': 'Q4_K_M',
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 'Q4_K_M'
}

/**
 * Étape 471, Léo (« refais totalement VRAM nécessaire et calcule la VRAM qu'il faut pour un contexte de 16 384 », puis
 * « aussi pour les choix ») : mémoire RÉELLE de chaque modèle chargé par Ollama 0.40.16 avec un contexte de 16 384 (le
 * plus petit palier automatique de Jaris, AUTO_CONTEXT_STEPS dans ollama.ts), en Go. Ce n'est pas la taille du fichier
 * (`vramGb` des listes de candidats, gardée pour les téléchargements et le disque) : il s'y ajoute la mémoire du
 * contexte, celle des calculs, le lecteur d'images et le modèle brouillon. Exemples : K2 Horizon 0.9B 0,7 Go de
 * fichier, 1,7 Go chargé ; gemma4:e4b 6,6 → 7,4 Go.
 *
 * Mesuré avec scripts/measure-model-memory.py : le plan de mémoire de llama.cpp (celui d'Ollama), calculé depuis
 * l'en-tête de chaque fichier, identique au MiB près à un vrai chargement (vérifié sur 4 modèles). Poids : la plus
 * petite valeur entre le fichier et le plan (le plan d'un processeur réorganise les poids ; un fichier peut contenir
 * des parties jamais chargées). Comparé aux mesures sur carte graphique de la machine louée (12 modèles d'un seul
 * fichier) : 0,1 Go d'écart en moyenne. La taille affichée par `ollama ps` ne convient pas : elle oublie le lecteur
 * d'images et le brouillon.
 * Tout nouveau modèle doit y être mesuré (vérifié par test).
 */
export const MODEL_MEMORY_16K_GB: Record<string, number> = {
  // Étape 602 : les poids MESURÉS par Léo le 20/12 avec le bouton « Mesurer le poids » (Jaris 0.108.0, Ollama 0.40.25,
  // GeForce RTX 3070, 63 Go de RAM) : mémoire libre (carte + PC) avant et après le chargement, contexte 16 384. Entre
  // parenthèses, l'ancienne estimation (measure-model-memory.py, étapes 556 à 599). Mêmes chiffres dans
  // shared/publishedMemory.ts (imposé par test-hardwarescan-memory.mjs).
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 2.2, // (1,7)
  'lfm3:1.7b': 2.2, // (1,7)
  'lfm3-vl:2b': 2.9, // (2,5)
  'nemotron-3-nano:4b': 3.9, // (3,5)
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 6.0, // (5,8)
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': 6.2, // (6,0)
  'gemma4:e4b': 8.2, // (7,8)
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 8.3, // (8,4)
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': 9.9, // (9,9)
  'muse-glimmer:30b': 18.5, // (19,5)
  'qwen3.8:27b': 18.8, // (19,6)
  'north-mini-code-1.0': 19.5, // (20,1)
  'muse-glimmer-1.5:30b-q4_K': 20.0, // (19,2)
  'inkling-2-mini:26b-a5b-iq4_NL': 20.4, // (19,8)
  'gemma4:26b': 20.7, // (20,5)
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 23.6, // (25,3)
  'gemma4:31b': 24.0, // (25,0)
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': 24.8, // (26,3)
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': 25.0, // (25,9)
  'nemotron-3.5-lightning:30b': 25.7, // (24,7)
  // Gardé à l'estimation, PAS à la mesure (23,3) : ce modèle ne lit qu'une partie de ses poids à chaque réponse, Windows
  // ne charge donc le reste qu'au fil de l'usage ; juste après le chargement il n'a pas tout pris (Ollama annonce 34,3).
  // À 23,3 Go, Jaris le proposerait à des PC de 32 Go où il ramerait.
  'qwen4:35b-a3b': 37.5,
  // Étape 613 : mesuré par Léo le 23/12 (Jaris 0.112.1, Ollama 0.40.25). Plus que son fichier (49,4 Gio) : tout était bien
  // chargé, contrairement à qwen4.
  'mistral-5-nano:95b-a7b-q4_K_M': 50.3 // (51,9)
}


/** Mémoire qu'un candidat prend une fois chargé (contexte 16 384) ; repli : la taille de son fichier. */
export function memoryNeedGb(candidate: { model: string; vramGb: number }): number {
  return MODEL_MEMORY_16K_GB[candidate.model] ?? candidate.vramGb
}

/** Ce que l'écran affiche d'un modèle en plus de ses notes : compression, vitesse (mesurée sur ce PC ou publiée). */
function shownMeasures(model: string): Pick<ModelOverviewEntry, 'localSpeed' | 'localSpeedKind' | 'quantization'> {
  const local = localSpeedOf(model)
  return { quantization: MODEL_QUANTIZATION[model] ?? null, localSpeed: local.speed, localSpeedKind: local.kind }
}

/**
 * Étape 555 : les notes d'un modèle (shared/modelScores.ts, Artificial Analysis), branchables pour les tests de mécanique
 * (des notes d'exemple). Un modèle sans note n'est jamais choisi.
 */
export type ModelScoresSource = () => Readonly<Record<string, ModelScore>>
let modelScoresSource: ModelScoresSource = () => MODEL_SCORES
export function setModelScoresSource(source: ModelScoresSource | null): void {
  modelScoresSource = source ?? (() => MODEL_SCORES)
}
function currentScores(): Readonly<Record<string, ModelScore>> {
  return modelScoresSource()
}

/**
 * La note d'un modèle, `undefined` s'il n'en a pas (jamais un zéro inventé). Une seule note pour tous les rôles, Code
 * compris (Léo : l'Intelligence Index v5.0.2 « est un benchmark aussi de code »).
 */
function noteFor(scores: Readonly<Record<string, ModelScore>>, model: string): number | undefined {
  return scores[model]?.intelligence
}

/**
 * Étape 376, Léo : « tout le monde appelle outil normal ». Chaque modèle de Jaris passe le test d'appel d'outils
 * (78 questions et demandes complètes), les modèles de vision et de code compris : ils peuvent entrer en duel
 * Conversation, et chaque rôle cherche déjà dans tous les modèles (étape 160).
 */
const CONVERSATION_ROLE_MODELS = new Set(ALL_MODELS.map((c) => c.model))
const VISION_ROLE_MODELS = new Set(VISION_CANDIDATES.map((c) => c.model))
/**
 * Étape 463 (Léo : « pourquoi tout le monde n'a pas de score code ? On peut faire réellement tous les tests code
 * comme les autres ») : le test de code est proposé à TOUS les modèles, plus seulement à la liste Code (14 sur 51).
 * Le choix du rôle Code cherchait déjà dans tous les modèles (étape 160), en prenant le score de conversation de ceux
 * qui n'avaient pas passé le code : un vrai score de code le remplace dès qu'il est recopié.
 */
const CODE_ROLE_MODELS = new Set(ALL_MODELS.map((c) => c.model))

/**
 * Modèles de Jaris à tester, du plus léger au plus lourd : la liste que teste le bouton « Tester les modèles »
 * (Tous les modèles, étape 168). Étape 230 : rôle par rôle — un modèle de conversation sans score du test ACTUEL
 * (y compris un ancien score sur 17), un modèle de vision sans score du test de vision ACTUEL (sur 18), un modèle
 * de code sans score de code. Avant, un seul score n'importe où suffisait : gemma4:26b et qwen3.8:27b, candidats Vision, n'avaient
 * jamais été testés en vision sans que rien ne le signale. En attendant, Jaris garde les anciens scores.
 */
export function getUnscoredModels(campaign: CampaignCompletion = { scenarios: new Set(), vision: new Set(), code: new Set() }): string[] {
  return describeModelsToTest(campaign).map((m) => m.model)
}

/** Une épreuve du test, telle qu'écrite dans le fichier brut (`question`, `demande`, `vision`, `code`). */
export type TestRole = 'conversation' | 'scenarios' | 'vision' | 'code'

/** Temps mesurés sur CE PC, par « rôle|modèle » : somme des durées et nombre de cas. */
export type CaseTimes = Map<string, { ms: number; count: number }>

const TRACE_ROLE: Record<string, TestRole> = { question: 'conversation', demande: 'scenarios', vision: 'vision', code: 'code' }

/**
 * Étape 433 (Léo : « ajoute le temps estimé dans les modèles à faire ») : chaque cas du fichier brut porte sa durée
 * (`ms`), mesurée sur le PC de Léo. Toutes les campagnes comptent (le temps ne dépend pas de la version du test) ;
 * un délai dépassé non, sa durée est celle du délai, pas du modèle.
 */
export function caseTimesFromTraces(tracesText: string, machine: string | null = null): CaseTimes {
  const times: CaseTimes = new Map()
  // Étape 437 : seulement les campagnes faites sur la machine qui fera le prochain test — une carte louée va bien plus
  // vite que celle de ce PC. `machine.rented` (benchmark-models.mjs) : l'adresse de la machine louée, absente = ce PC.
  let campaignMachine: string | null = null
  for (const line of tracesText.split('\n')) {
    if (!line.trim()) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (row.type === 'campagne') {
      const rented = (row.machine as { rented?: unknown } | undefined)?.rented
      campaignMachine = typeof rented === 'string' && rented ? rented : null
      continue
    }
    if (campaignMachine !== machine) continue
    const role = TRACE_ROLE[String(row.type)]
    if (!role || typeof row.ms !== 'number' || !(row.ms > 0) || row.timeout) continue
    const key = `${role}|${String(row.model)}`
    const entry = times.get(key) ?? { ms: 0, count: 0 }
    entry.ms += row.ms
    entry.count++
    times.set(key, entry)
  }
  return times
}

/**
 * Durée d'un cas pour un modèle : la sienne si elle a déjà été mesurée sur ce PC, sinon celle des deux modèles mesurés
 * de taille la plus proche, mise à l'échelle de sa taille (un modèle deux fois plus gros répond environ deux fois plus
 * lentement ; deux voisins de taille proche portent aussi le ralentissement d'un modèle qui déborde sur la RAM).
 * `null` : rien de mesuré pour cette épreuve sur ce PC.
 */
function caseMs(role: TestRole, model: string, vramGb: number, times: CaseTimes, sizes: ReadonlyMap<string, number>): number | null {
  const own = times.get(`${role}|${model}`)
  if (own && own.count > 0) return own.ms / own.count
  const measured: { size: number; perCase: number }[] = []
  for (const [key, { ms, count }] of times) {
    const [keyRole, ...rest] = key.split('|')
    const size = sizes.get(rest.join('|'))
    if (keyRole !== role || !size || count === 0) continue
    measured.push({ size, perCase: ms / count })
  }
  if (!measured.length || !(vramGb > 0)) return null
  measured.sort((a, b) => Math.abs(Math.log(a.size / vramGb)) - Math.abs(Math.log(b.size / vramGb)))
  const near = measured.slice(0, 2)
  return near.reduce((sum, m) => sum + (m.perCase / m.size) * vramGb, 0) / near.length
}

const ROLE_TOTAL: Record<TestRole, number> = {
  conversation: CONVERSATION_TEST_TOTAL,
  scenarios: SCENARIO_TEST_TOTAL,
  vision: VISION_TEST_TOTAL,
  code: CODE_TEST_TOTAL
}

/**
 * Étape 431 (Léo : « il n'y a pas 31 modèles qui manquent un ou deux scores ? ») : la même liste que getUnscoredModels,
 * avec pour chaque modèle l'épreuve qui lui manque et pourquoi — jamais mesurée, questions à refaire dans la campagne
 * en cours (délai dépassé, erreur), ou à remesurer. Avant, l'écran donnait juste 31 noms et « les tests ont changé ».
 */
export function describeModelsToTest(
  campaign: CampaignCompletion = { scenarios: new Set(), vision: new Set(), code: new Set() },
  times: CaseTimes = new Map()
): ModelToTest[] {
  const scores = parseVerifiedToolScores()
  // Étape 232 : un modèle de conversation a besoin des DEUX scores — les 78 questions et les demandes complètes.
  // Le script ne rejoue que l'épreuve qui manque. Une épreuve déjà TOUT faite dans la campagne en cours (fichier
  // brut, pas encore recopié dans verified-tool-scores.md) n'est plus à faire non plus.
  // Étape 244 : un cas encore à refaire dans la campagne compte, même quand le score est déjà recopié.
  // Étape 322 : un modèle « à remesurer » compte comme sans score ici (pas dans les choix de modèles).
  const remeasure = parseModelsToRemeasure()
  const scored = (tier: VerifiedTier, model: string, total: number): boolean =>
    !remeasure.has(model) && Boolean(scores[tier].get(model)?.endsWith(`/${total}`))
  const reasonFor = (missing: boolean, redo: boolean, model: string): ModelToTestReason | null =>
    missing ? (remeasure.has(model) ? 'remeasure' : 'missing') : redo ? 'redo' : null
  // Étape 433 : ce que le script rejouera vraiment, épreuve par épreuve — tout (jamais passée, à remesurer) ou seulement
  // les cas à refaire —, pour estimer la durée.
  const runs = new Map<string, { role: TestRole; cases: number }[]>()
  const plan = (model: string, role: TestRole, missing: boolean): void => {
    const cases = missing ? ROLE_TOTAL[role] : (campaign.todoCases?.get(`${role}|${model}`) ?? 0)
    if (cases > 0) runs.set(model, [...(runs.get(model) ?? []), { role, cases }])
  }
  const needsFor = (model: string): ModelToTest['needs'] => {
    const needs: ModelToTest['needs'] = []
    if (CONVERSATION_ROLE_MODELS.has(model)) {
      const missingQuestions = !scored('conversation', model, CONVERSATION_TEST_TOTAL) && !campaign.conversation?.has(model)
      const missingDemands = !scored('scenarios', model, SCENARIO_TEST_TOTAL) && !campaign.scenarios.has(model)
      const redo = Boolean(campaign.todo?.scenarios.has(model))
      const reason = reasonFor(missingQuestions || missingDemands, redo, model)
      if (reason) {
        needs.push({ test: 'tools', reason })
        if (missingQuestions) plan(model, 'conversation', true)
        if (missingDemands || redo) plan(model, 'scenarios', missingDemands)
      }
    }
    if (VISION_ROLE_MODELS.has(model)) {
      const missing = !scored('vision', model, VISION_TEST_TOTAL) && !campaign.vision.has(model)
      const reason = reasonFor(missing, Boolean(campaign.todo?.vision.has(model)), model)
      if (reason) {
        needs.push({ test: 'vision', reason })
        plan(model, 'vision', missing)
      }
    }
    if (CODE_ROLE_MODELS.has(model)) {
      const missing = !scored('code', model, CODE_TEST_TOTAL) && !campaign.code.has(model)
      const reason = reasonFor(missing, Boolean(campaign.todo?.code.has(model)), model)
      if (reason) {
        needs.push({ test: 'code', reason })
        plan(model, 'code', missing)
      }
    }
    return needs
  }
  const sizes = new Map(ALL_MODELS.map((c) => [c.model, c.vramGb]))
  const estimate = (model: string, vramGb: number): number | null => {
    let total = 0
    for (const { role, cases } of runs.get(model) ?? []) {
      const perCase = caseMs(role, model, vramGb, times, sizes)
      if (perCase === null) return null
      total += perCase * cases
    }
    return total > 0 ? Math.round(total) : null
  }
  // Étape 312 : jamais proposé au test tant qu'Ollama ne sait pas le charger (il serait téléchargé pour rien).
  const tooNewForOllama = modelsNeedingNewerOllama()
  return [...ALL_MODELS]
    .sort((a, b) => a.vramGb - b.vramGb)
    .filter((c) => !tooNewForOllama.has(c.model))
    .map((c) => {
      const needs = needsFor(c.model)
      return { model: c.model, needs, estimatedMs: needs.length ? estimate(c.model, c.vramGb) : null }
    })
    .filter((m) => m.needs.length > 0)
}

/**
 * Tous les modèles de Jaris dans UNE seule liste (étape 160, Léo : « enlève puissant, rapide dans tous les
 * modèles, mais garde quand même rapide, moyen pour que les utilisateurs [voient] »). Plus de tableau par
 * palier : chaque modèle apparaît une fois, avec son étiquette (Rapide/Moyen/Puissant, modelCategory), le fait
 * qu'il lise les images, et les rôles où Jaris l'utilise. Trié du plus léger au plus lourd (Léo, étape 132).
 */
export async function getModelOverview(profile?: Profile | null): Promise<ModelOverviewResult> {
  const scores = currentScores()
  const { usage: usageByModel, vramGb, picks } = await modelRoleUsage(profile)

  // Étape 601 : ce que chaque modèle donne sur ce PC, pour les couleurs du graphique (même calcul que getModelCatalog).
  const budgets = memoryBudgets(vramGb, detectRamGb())
  // Étape 471 : « VRAM nécessaire » = la mémoire réelle avec un contexte de 16 384 (MODEL_MEMORY_16K_GB).
  const entries: ModelOverviewEntry[] = [...ALL_MODELS]
    .sort((a, b) => memoryNeedGb(a) - memoryNeedGb(b))
    .map((c) => ({
      model: c.model,
      vramGb: memoryNeedGb(c),
      fit: fitFor(memoryNeedGb(c), budgets),
      category: modelCategory(c.vramGb),
      readsImages: READS_IMAGES.has(c.model),
      usedIn: usageByModel.get(c.model) ?? [],
      // Étape 555 : les notes d'Artificial Analysis (shared/modelScores.ts), seules à choisir les modèles.
      intelligence: noteFor(scores, c.model) ?? null,
      contextTokens: MODEL_CONTEXT_TOKENS[c.model] ?? null,
      ...shownMeasures(c.model)
    }))

  return { vramGb, entries, codeModel: picks.code.model }
}

/** Ce que les modèles ont le droit de prendre ici (Go) : sur la carte graphique, et avec la RAM en plus. */
export interface MemoryBudgets {
  gpuGb: number
  totalGb: number
}

export function memoryBudgets(vramGb: number | null, ramGb: number): MemoryBudgets {
  const gpuGb = vramGb !== null ? Math.max(0, vramGb - GPU_RESERVED_GB) : 0
  return { gpuGb, totalGb: gpuGb + ramForModelsGb(ramGb, 'models') }
}

/** `gpu` : tient sur la carte (rapide) ; `ram` : avec la RAM en plus (plus lent) ; `none` : trop gros pour ce PC. */
export function fitFor(needGb: number, budgets: MemoryBudgets): 'gpu' | 'ram' | 'none' {
  return needGb <= budgets.gpuGb ? 'gpu' : needGb <= budgets.totalGb ? 'ram' : 'none'
}

/** Étape 609 : tous les modèles du catalogue et leur poids à 16 384 (contextLimits.ts). */
export function listCatalogNeeds(): { model: string; needGb: number }[] {
  return ALL_MODELS.map((c) => ({ model: c.model, needGb: memoryNeedGb(c) }))
}

/** Le modèle de chaque rôle, et pour chaque modèle utilisé les noms (traduits) de ses rôles, dans leur ordre. */
export async function modelRoleUsage(
  profile?: Profile | null
): Promise<{ models: Record<ModelRole, string>; usage: Map<string, string[]>; vramGb: number | null; picks: Record<ModelRole, ModelOverviewEntry> }> {
  const scores = currentScores()
  const { vramGb } = await detectGpu()
  const picks = withCustomPicks(computeModelPicks(vramGb, detectRamGb(), scores, new Set(), {}, RECOMMENDED_MEMORY), profile, scores)
  const activeModels = {
    flash: profile?.models?.flash ?? picks.flash.model,
    medium: profile?.models?.medium ?? picks.medium.model,
    large: profile?.models?.large ?? picks.large.model,
    vision: profile?.visionModel ?? picks.vision.model,
    code: profile?.codeModel ?? picks.code.model
  }
  const usageByModel = new Map<string, string[]>()
  const addUsage = (model: string, label: string): void => {
    const labels = usageByModel.get(model) ?? []
    labels.push(label)
    usageByModel.set(model, labels)
  }
  addUsage(activeModels.flash, t('role.flash'))
  addUsage(activeModels.medium, t('role.medium'))
  addUsage(activeModels.large, t('role.large'))
  addUsage(activeModels.vision, t('role.vision'))
  addUsage(activeModels.code, t('app.mode.code'))
  return { models: activeModels, usage: usageByModel, vramGb, picks }
}

/**
 * Cœur PUR (aucun accès disque/réseau ici — notes UGI déjà lues par l'appelant) du choix du meilleur modèle de chaque
 * rôle pour un profil matériel donné (vramGb/ramGb) — partagé par pickBestModelsFromBenchmark (ce qui est téléchargé) et
 * getMyModelPicks (ce qui est affiché), pour que les deux ne puissent jamais diverger.
 *
 * Étape 555 (Léo : « on enlève les duels et UGI et on utilise Artificial Analysis ») : la note d'un modèle pour un rôle
 * est sa note d'Artificial Analysis (shared/modelScores.ts) — l'Intelligence Index pour Faible, Moyen, Élevé et
 * Vision, la note de code pour Code. Un modèle sans note n'est jamais choisi. Les vitesses (mesurées sur ce PC, ou
 * publiées) gardent leur rôle pour Faible et Moyen. La VRAM ne départage qu'à note égale (le plus gros gagne).
 *
 * Renvoie l'entrée COMPLÈTE (pas juste le nom du modèle) pour chaque rôle : getMyModelPicks l'affiche.
 */
/**
 * Étape 536 (Léo : « pourquoi Équilibré et Rapide c'est pareil ? ») : RAM laissée à Windows et à Jaris par « Le plus de
 * modèles ». La marge habituelle (RESOURCE_SAFETY_MARGIN_GB, 16 Go, étape 119 : le PC figé de Tom) ne laissait AUCUNE RAM
 * aux modèles sur un PC de 16 Go : les trois choix donnaient les mêmes modèles. « Le plus de modèles » est choisi par la
 * personne, en sachant que c'est plus lent : elle garde seulement de quoi faire tourner Windows et Jaris.
 */
export const MODELS_MODE_RAM_RESERVE_GB = 6

/** RAM (Go) que les modèles peuvent prendre en plus de la carte, selon le réglage de mémoire. */
function ramForModelsGb(ramGb: number, memoryMode: MemoryMode): number {
  return Math.max(0, ramGb - (memoryMode === 'models' ? MODELS_MODE_RAM_RESERVE_GB : RESOURCE_SAFETY_MARGIN_GB))
}

function computeModelPicks(
  vramGb: number | null,
  ramGb: number,
  scores: Readonly<Record<string, ModelScore>>,
  exclude: ReadonlySet<string> = new Set(),
  // Étape 360 : les modèles déjà en service, gardés tant qu'un autre n'a pas une meilleure note.
  current: Partial<Record<'flash' | 'medium' | 'large' | 'code' | 'vision', string>> = {},
  // Étape 534 : la mémoire que les modèles ont le droit d'utiliser (MemoryMode, réglage de Léo).
  memoryMode: MemoryMode = 'balanced'
): {
  flash: ModelOverviewEntry
  medium: ModelOverviewEntry
  large: ModelOverviewEntry
  vision: ModelOverviewEntry
  code: ModelOverviewEntry
} {
  // Étape 607 (mécanisme de l'étape 598) : un modèle « choix à la main seulement » n'est jamais pris tout seul — au seul
  // endroit par où passent tous les choix automatiques (premier choix, « Recommandé », modèle en service gardé).
  exclude = new Set([...exclude, ...MANUAL_ONLY_MODELS])
  const budgetGb = vramGb !== null ? Math.max(0, vramGb - GPU_RESERVED_GB) : 0
  const tooNewForOllama = modelsTooNewForChoice()
  // Budget élargi pour les candidats "Puissant" qui tolèrent de déborder sur la RAM (voir
  // LARGE_RAM_OFFLOAD_MODELS) : VRAM (déjà amputée de la réservation STT) + RAM (moins la marge pour
  // l'OS/les autres logiciels) — jamais pour les autres candidats, qui doivent tenir entièrement en VRAM
  // pour un usage voix/chat temps réel sans à-coups.
  const ramOffloadBudgetGb = budgetGb + ramForModelsGb(ramGb, memoryMode)
  // Étape 534 : « Le plus de modèles » ouvre la RAM à tous les modèles ; sinon, seuls ceux faits pour déborder.
  const budgetForCandidate = (model: string): number =>
    memoryMode === 'models' || LARGE_RAM_OFFLOAD_MODELS.has(model) ? ramOffloadBudgetGb : budgetGb
  // Étape 534 : « Le plus rapide » garde tous les rôles sur la carte — sauf sans carte graphique, où tout est déjà en
  // RAM ; « Le plus de modèles » laisse tous les rôles déborder ; « Équilibré » garde le choix de chaque rôle.
  const roleMayUseRam = (byDefault: boolean): boolean =>
    memoryMode === 'fast' && vramGb !== null ? false : memoryMode === 'models' ? true : byDefault

  const entryOf = (model: string, vramGbOfModel: number): ModelOverviewEntry => ({
    model,
    vramGb: vramGbOfModel,
    intelligence: noteFor(scores, model) ?? null,
    ...shownMeasures(model)
  })

  type Scored = { model: string; vramGb: number; note: number }

  /** À note égale : le plus gros (étape 125). La mémoire (colonne VRAM) est la seule chose qui reste pour départager. */
  const smartestFirst = (a: Scored, b: Scored): number => b.vramGb - a.vramGb

  /**
   * Le plus rapide d'abord : vitesse mesurée sur ce PC (étape 498 : plus de vitesse publiée), un modèle sans mesure
   * passant après ceux qui en ont une ; entre deux modèles sans mesure, le plus léger (moins de mémoire à lire par mot
   * écrit).
   */
  const fastestFirst = (a: Scored, b: Scored): number => {
    const aSpeed = speedFor(a.model, vramGb)
    const bSpeed = speedFor(b.model, vramGb)
    if (aSpeed !== undefined && bSpeed !== undefined && aSpeed !== bSpeed) return bSpeed - aSpeed
    if (aSpeed !== undefined && bSpeed === undefined) return -1
    if (aSpeed === undefined && bSpeed !== undefined) return 1
    return a.vramGb - b.vramGb
  }

  /** Note d'un modèle pour le rôle en cours (Artificial Analysis). */
  const noteOf = (c: Scored): number => c.note

  /**
   * Étape 533 (étape 555 : note d'Artificial Analysis) : les modèles qui donnent la vitesse de référence de Faible et
   * Moyen — ceux qui ont au moins SPEED_REFERENCE_NOTE_SHARE de la meilleure note parmi ceux qui tiennent. Sans quoi un
   * petit modèle très rapide mais faible relevait la barre pour tout le monde.
   */
  const speedReference = (scored: Scored[]): Scored[] => {
    const top = Math.max(...scored.map((c) => c.note))
    return scored.filter((c) => c.note >= top * SPEED_REFERENCE_NOTE_SHARE)
  }

  /**
   * Rôle Rapide (étape 161, Léo : « il ne faut pas le plus rapide sans regarder l'intelligence »). Parmi les modèles qui
   * restent au moins à RAPIDE_MIN_SPEED_RATIO de la vitesse de référence, la meilleure note (à note égale, le plus
   * rapide). Un modèle sans vitesse mesurée ne peut pas prouver qu'il est rapide : écarté tant qu'au moins un modèle en a
   * une ; si aucun modèle de référence n'en a, la meilleure note parmi ceux qui tiennent, comme pour Médium (étape 318).
   * Étape 498 : si AUCUN modèle n'a encore été mesuré sur ce PC (premier lancement), la légèreté est le seul repère de
   * vitesse — la meilleure note parmi les « petits » (bestOfLightest).
   */
  const fastEnoughThenSmartest = (scored: Scored[]): Scored[] => {
    if (scored.every((c) => speedFor(c.model, vramGb) === undefined)) return bestOfLightest(scored)
    const speeds = speedReference(scored)
      .map((c) => speedFor(c.model, vramGb))
      .filter((v): v is number => v !== undefined)
    if (!speeds.length) return bestNote(scored)
    const floor = Math.max(...speeds) * RAPIDE_MIN_SPEED_RATIO
    return scored.filter((c) => (speedFor(c.model, vramGb) ?? -1) >= floor).sort((a, b) => noteOf(b) - noteOf(a) || fastestFirst(a, b))
  }

  /**
   * Médium : la meilleure note parmi ceux qui gardent au moins MEDIUM_MIN_SPEED_RATIO de la vitesse de référence. Un
   * modèle sans vitesse mesurée n'est PAS écarté. Si le plancher écartait tout le monde, classement sans vitesse.
   */
  const notTooSlowThenSmartest = (scored: Scored[]): Scored[] => {
    const speeds = speedReference(scored)
      .map((c) => speedFor(c.model, vramGb))
      .filter((v): v is number => v !== undefined)
    if (!speeds.length) return bestNote(scored)
    const floor = Math.max(...speeds) * MEDIUM_MIN_SPEED_RATIO
    const kept = scored.filter((c) => {
      const speed = speedFor(c.model, vramGb)
      return speed === undefined || speed >= floor
    })
    return bestNote(kept.length ? kept : scored)
  }

  /** Élevé, Vision, Code : la meilleure note parmi TOUS les modèles notés qui tiennent ; à égalité, le plus gros. */
  const bestNote = (scored: Scored[]): Scored[] => [...scored].sort((a, b) => noteOf(b) - noteOf(a) || smartestFirst(a, b))

  /** Étape 539 : en « Le plus rapide » et « Équilibré », les rôles Élevé, Vision et Code écartent les modèles trop lents. */
  const avoidSlow = memoryMode !== 'models'

  /**
   * Étape 318 : quand AUCUN modèle noté ne tient (pas de carte graphique), la légèreté délimite les « petits » (jusqu'à
   * deux fois le poids du plus léger, le même gabarit) ; parmi eux, la meilleure note. Réservé à ce repli et au
   * premier lancement de Faible : quand des modèles tiennent, c'est la note seule qui décide.
   */
  const SMALL_CLASS_FACTOR = 2
  // Étape 346 : `anchor` = le plus léger des modèles notés AVANT d'écarter ceux qu'Ollama ne sait pas encore charger —
  // sans lui, une version d'Ollama pas encore connue changeait le gabarit des « petits », donc le modèle choisi.
  const bestOfLightest = (scored: Scored[], anchor?: number): Scored[] => {
    const own = Math.min(...scored.map((c) => c.vramGb))
    const inClass = (lightest: number): Scored[] => scored.filter((c) => c.vramGb <= lightest * SMALL_CLASS_FACTOR)
    const anchored = anchor !== undefined ? inClass(anchor) : []
    return bestNote(anchored.length ? anchored : inClass(own))
  }

  /**
   * Un rôle = une question posée à TOUS les modèles (étape 160) :
   * - `pool` : les modèles capables de ce rôle (tous, sauf Vision qui exige de lire une image) ;
   * - `allowRam` : le modèle peut-il déborder sur la RAM (LARGE_RAM_OFFLOAD_MODELS) ? Non pour Rapide et Médium ;
   * - `rank` : le classement du rôle sur tous les modèles notés qui tiennent ;
   * - `incumbent` : le modèle en service, gardé tant qu'un autre n'a pas une note strictement meilleure.
   */
  const pickRole = (
    pool: ModelCandidate[],
    allowRam: boolean,
    rank: (scored: Scored[]) => Scored[],
    incumbent: string | undefined,
    // Étape 539 : écarter les modèles mesurés trop lents, s'il reste au moins un autre modèle noté (SLOW_MODEL_SPEED).
    dropSlow = false
  ): ModelOverviewEntry => {
    // `exclude` (étape 136) : modèles dont le téléchargement vient d'échouer sur CETTE machine — retirés AVANT tout
    // calcul, repli ultime compris. Jamais la liste entière : si tout était exclu, on garde la liste d'origine.
    // Étape 312 : un modèle que la version d'Ollama installée ne sait pas charger n'est jamais choisi non plus.
    const filtered = pool.filter((c) => !exclude.has(c.model) && !tooNewForOllama.has(c.model))
    const candidates = filtered.length ? filtered : pool
    const mayUseRam = roleMayUseRam(allowRam)
    const budgetOf = (c: ModelCandidate): number => (mayUseRam ? budgetForCandidate(c.model) : budgetGb)
    const fits = candidates.filter((c) => c.vramGb <= budgetOf(c))
    const hasNote = (c: ModelCandidate): boolean => noteFor(scores, c.model) !== undefined
    const toScored = (c: ModelCandidate): Scored | null => {
      const note = noteFor(scores, c.model)
      return note === undefined ? null : { model: c.model, vramGb: c.vramGb, note }
    }
    const allScored = fits.map(toScored).filter((c): c is Scored => c !== null)
    const notSlow = dropSlow ? allScored.filter((c) => !isTooSlow(c.model, vramGb)) : allScored
    const scored = notSlow.length ? notSlow : allScored

    // Repli : aucun modèle noté ne tient (ex. pas de carte graphique du tout), ou la carte est trop petite pour le
    // gabarit des plus petits modèles notés (étape 332 : deux fois le plus léger) — le meilleur des plus légers parmi
    // les modèles notés, sinon le plus gros modèle qui tient (pickForBudget), jamais un chiffre inventé.
    const knownCandidates = candidates.filter(hasNote)
    // Étape 346 : le gabarit des « petits » se mesure AVANT d'écarter les modèles trop récents pour Ollama.
    const knownInPool = pool.filter((c) => !exclude.has(c.model) && hasNote(c))
    const lightestKnown = Math.min(...(knownInPool.length ? knownInPool : knownCandidates).map((c) => c.vramGb))
    const tinyClass = lightestKnown * SMALL_CLASS_FACTOR
    const onlyTinyFit = scored.length > 0 && budgetGb < tinyClass && scored.every((c) => c.vramGb <= tinyClass)
    if (!scored.length || onlyTinyFit) {
      if (knownCandidates.length) {
        const ranked = knownCandidates.map(toScored).filter((c): c is Scored => c !== null)
        const best = bestOfLightest(ranked, lightestKnown)[0]
        return entryOf(best.model, best.vramGb)
      }
      const model = pickForBudget(candidates, budgetGb)
      const candidate = candidates.find((c) => c.model === model)
      return entryOf(model, candidate?.vramGb ?? 0)
    }

    let winner = rank(scored)[0] ?? scored[0]
    // Étape 360 : un modèle en service qui tient toujours reste tant que le gagnant n'a pas une note STRICTEMENT
    // meilleure (deux modèles à égalité ne justifient pas un téléchargement de plus).
    const kept = incumbent && incumbent !== winner.model ? scored.find((c) => c.model === incumbent) : undefined
    if (kept && winner.note <= kept.note) winner = kept
    return entryOf(winner.model, winner.vramGb)
  }

  // Étape 471 : chaque candidat avec la mémoire qu'il prend VRAIMENT une fois chargé (MODEL_MEMORY_16K_GB).
  const SIZED = ALL_MODELS.map((c) => ({ ...c, vramGb: memoryNeedGb(c) }))
  return {
    // Rapide : la meilleure note parmi les quasi aussi rapides que la référence, sur la carte seule.
    flash: pickRole(SIZED, false, fastEnoughThenSmartest, current.flash),
    // Médium : la meilleure note qui tient entièrement sur la carte, parmi ceux qui ne sont pas trop lents.
    medium: pickRole(SIZED, false, notTooSlowThenSmartest, current.medium),
    // Puissant : la meilleure note de tous, même en débordant sur la RAM.
    large: pickRole(SIZED, true, bestNote, current.large, avoidSlow),
    // Vision : la meilleure note (Intelligence Index) parmi ceux qui lisent une image (choix de Léo, étape 555).
    vision: pickRole(SIZED.filter((c) => READS_IMAGES.has(c.model)), true, bestNote, current.vision, avoidSlow),
    // Code : la meilleure note, même lent (choix de Léo, étape 160) — la même note qu'Élevé (étape 555).
    code: pickRole(SIZED, true, bestNote, current.code, avoidSlow)
  }
}

/** Étape 587 : « Recommandé » = l'ancien réglage Équilibré (les trois choix de mémoire sont remplacés). */
const RECOMMENDED_MEMORY: MemoryMode = 'balanced'

const ROLES_LIST: readonly ModelRole[] = ['flash', 'medium', 'large', 'vision', 'code']

/**
 * Étape 587 : en « Personnalisé », le modèle choisi pour un rôle remplace celui de Jaris — même trop gros pour ce PC
 * (choix de Léo : la personne peut). Seul un modèle DU CATALOGUE est accepté, et Vision seulement s'il lit les images.
 */
export function customRoleModel(profile: Profile | null | undefined, role: ModelRole): string | null {
  if (profile?.modelChoice !== 'custom') return null
  const model = profile.customModels?.[role]
  if (!model || !ALL_MODELS.some((c) => c.model === model)) return null
  if (role === 'vision' && !READS_IMAGES.has(model)) return null
  return model
}

function withCustomPicks<T extends Record<ModelRole, ModelOverviewEntry>>(picks: T, profile: Profile | null | undefined, scores: Readonly<Record<string, ModelScore>>): T {
  const out = { ...picks }
  for (const role of ROLES_LIST) {
    const model = customRoleModel(profile, role)
    if (model) out[role] = picks[role].model === model ? picks[role] : entryForModel(model, scores)
  }
  return out
}

/**
 * Étape 587 : tout le catalogue de Jaris, du plus léger au plus lourd, avec ce que chaque modèle demande et s'il tourne
 * sur CE PC : sur la carte (le même budget que le choix des modèles), avec la RAM en plus (celui de l'ancien « Le plus de
 * modèles »), ou trop gros.
 */
export async function getModelCatalog(profile?: Profile | null): Promise<ModelCatalog> {
  const { vramGb } = await detectGpu()
  const ramGb = detectRamGb()
  const scores = currentScores()
  const budgets = memoryBudgets(vramGb, ramGb)
  const models = [...ALL_MODELS]
    .map((c) => ({ c, need: memoryNeedGb(c) }))
    .sort((a, b) => a.need - b.need)
    .map(({ c, need }): CatalogModel => ({
      model: c.model,
      needGb: need,
      fit: fitFor(need, budgets),
      readsImages: READS_IMAGES.has(c.model),
      intelligence: noteFor(scores, c.model) ?? null
    }))
  const ideal = computeModelPicks(vramGb, ramGb, scores, new Set(), {}, RECOMMENDED_MEMORY)
  const custom: Partial<Record<ModelRole, string>> = {}
  for (const role of ROLES_LIST) {
    const model = customRoleModel(profile ? { ...profile, modelChoice: 'custom' } : null, role)
    if (model) custom[role] = model
  }
  return {
    models,
    choice: profile?.modelChoice === 'custom' ? 'custom' : 'recommended',
    custom,
    recommended: { flash: ideal.flash.model, medium: ideal.medium.model, large: ideal.large.model, vision: ideal.vision.model, code: ideal.code.model }
  }
}

/** Étape 360 : les modèles en service d'un profil, par rôle. Étape 504 : la voix utilise ceux du Chat. */
function inServiceModels(profile: Profile | null | undefined): Partial<Record<'flash' | 'medium' | 'large' | 'code' | 'vision', string>> {
  if (!profile) return {}
  const models = profile.models
  return { ...(models ?? {}), ...(profile.codeModel ? { code: profile.codeModel } : {}), ...(profile.visionModel ? { vision: profile.visionModel } : {}) }
}

export async function pickBestModelsFromBenchmark(exclude: ReadonlySet<string> = new Set(), profile?: Profile | null): Promise<CapacityScanResult> {
  const { name, vramGb } = await detectGpu()
  const ramGb = detectRamGb()
  const scores = currentScores()
  const picks = withCustomPicks(computeModelPicks(vramGb, ramGb, scores, exclude, inServiceModels(profile), RECOMMENDED_MEMORY), profile, scores)
  const models = { flash: picks.flash.model, medium: picks.medium.model, large: picks.large.model }
  return {
    gpuName: name,
    vramGb,
    models,
    visionModel: picks.vision.model,
    codeModel: picks.code.model
  }
}

/**
 * Meilleur modèle de code pour la VRAM+RAM RÉELLE de cette machine (étape 46) — utilisé par
 * resolveCodeModel (codeGenerator.ts) quand aucun choix explicite n'est enregistré ('auto'/profil
 * antérieur à ce réglage), à la place de l'ancien repli fixe (qualité si déjà installée, sinon rapide) qui
 * ignorait complètement la taille de la machine. Même calcul que pickBestModelsFromBenchmark ci-dessus,
 * extrait à part : resolveCodeModel n'a besoin QUE du pick Code, pas des 4 autres paliers.
 */
export async function pickBestCodeModel(profile?: Profile | null): Promise<string> {
  const { vramGb } = await detectGpu()
  const scores = currentScores()
  const picks = withCustomPicks(computeModelPicks(vramGb, detectRamGb(), scores, new Set(), {}, RECOMMENDED_MEMORY), profile, scores)
  return picks.code.model
}

/**
 * Les modèles que Jaris choisit pour CETTE machine, rôle par rôle (Rapide/Médium/Puissant/Vision/Code), avec
 * leurs scores — pour l'écran d'accueil et Options → Modèles.
 *
 * Étape 137, Léo : "a la place de plalier 1 2 3 on vas faire un palier personnaliser a chacun, il ya plus de
 * palier jaris regarde la vram les apelle outils Intelligence (Artificial Analysis) et choisit le meilleur
 * model". Remplace previewHardwareTiers (une dizaine de "paliers" hypothétiques calculés à des VRAM
 * représentatives, avec la machine repérée parmi eux) : il n'y a plus de tableau de comparaison, seulement le
 * résultat pour la VRAM ET la RAM réellement détectées — exactement le même calcul que ce qui est téléchargé
 * (pickBestModelsFromBenchmark), donc ce qui s'affiche est toujours ce qui est installé. La RAM de référence
 * fixe de l'étape 135 (qui n'existait que pour rendre la liste de paliers identique d'un PC à l'autre)
 * disparaît avec elle : un choix personnalisé tient compte de la vraie RAM, qui permet à Puissant/Code de
 * déborder au-delà de la VRAM.
 */
export async function getMyModelPicks(profile?: Profile | null): Promise<MyModelPicks> {
  const { name, vramGb } = await detectGpu()
  const ramGb = detectRamGb()
  const scores = currentScores()
  // Étape 360 : le « meilleur choix » signalé est celui qui remplacerait vraiment le modèle en service (note
  // strictement meilleure), jamais un modèle seulement à égalité.
  const ideal = withCustomPicks(computeModelPicks(vramGb, ramGb, scores, new Set(), inServiceModels(profile), RECOMMENDED_MEMORY), profile, scores)
  // Étape 537 : les choix de mémoire qui donnent les mêmes modèles ici (même calcul, un par réglage).
  const sameMemoryModes = groupSameMemoryModes((mode) => {
    const picks = computeModelPicks(vramGb, ramGb, scores, new Set(), inServiceModels(profile), mode)
    return (['flash', 'medium', 'large', 'vision', 'code'] as const).map((role) => picks[role].model).join('\u0000')
  })

  // Étape 138, Léo : "dans le palier rapide j'ai G9v3-3B mais il utilise pas G9v3-3B ça a rien telecharger".
  // La carte affichait le modèle IDÉAL, alors que Jaris utilise celui enregistré dans le profil — les deux
  // divergent tant que « Retester la configuration » n'a pas été relancé, ou quand le meilleur modèle n'a
  // pas pu être téléchargé (import Hugging Face bloqué par Ollama 0.34.2 : runQuickSetup retombe alors sur
  // le suivant). La carte montre maintenant le modèle RÉELLEMENT utilisé, et signale à part le meilleur
  // quand ce n'est pas lui, avec la raison s'il est bloqué — jamais plus un modèle affiché mais pas utilisé.
  const inUse: Record<ModelRole, string> = {
    flash: profile?.models?.flash ?? ideal.flash.model,
    medium: profile?.models?.medium ?? ideal.medium.model,
    large: profile?.models?.large ?? ideal.large.model,
    vision: profile?.visionModel ?? ideal.vision.model,
    code: profile?.codeModel ?? ideal.code.model
  }
  const upgrades: MyModelPicks['upgrades'] = {}
  const entries = {} as Record<ModelRole, ModelOverviewEntry>
  for (const role of Object.keys(inUse) as ModelRole[]) {
    const model = inUse[role]
    entries[role] = model === ideal[role].model ? ideal[role] : entryForModel(model, scores)
    if (model !== ideal[role].model) {
      const better = ideal[role]
      const isFaster = (speedFor(better.model, vramGb) ?? 0) > (speedFor(model, vramGb) ?? Infinity)
      const faster = isTooSlow(model, vramGb) && isFaster && (better.intelligence ?? 0) <= (entries[role].intelligence ?? 0)
      upgrades[role] = { model: better.model, blockedReason: profile?.blockedModels?.[better.model] ?? null, faster: faster ? better : null }
    }
  }
  // Étape 231 : le modèle de pilotage d'écran est utilisé lui aussi — jamais proposé à la suppression. Étape 504 : plus
  // de modèles propres à la voix (elle utilise ceux du Chat).
  const alsoUsed = [...Object.values(profile?.modelChoices ?? {}), ...(profile?.pilotModel ? [profile.pilotModel] : [])]
  return { gpuName: name, vramGb, ramGb, ...entries, upgrades, installCheck: await checkInstalled(inUse, alsoUsed), sameMemoryModes }
}

/** Étape 537 : les réglages de mémoire regroupés quand ils donnent les mêmes modèles (groupes de 2 ou 3 seulement). */
export function groupSameMemoryModes(modelsFor: (mode: MemoryMode) => string): MemoryMode[][] {
  const groups = new Map<string, MemoryMode[]>()
  for (const mode of ['fast', 'balanced', 'models'] as const) {
    const key = modelsFor(mode)
    groups.set(key, [...(groups.get(key) ?? []), mode])
  }
  return [...groups.values()].filter((group) => group.length > 1)
}

/** Ollama liste un modèle sans tag sous `:latest` : les deux écritures désignent le même modèle. */
function sameModel(a: string, b: string): boolean {
  const withTag = (m: string): string => (m.slice(m.lastIndexOf('/') + 1).includes(':') ? m : `${m}:latest`)
  return withTag(a) === withTag(b)
}

/**
 * Étape 140 : ce qu'Ollama a RÉELLEMENT sur le disque, comparé aux modèles affichés. `null` si Ollama ne
 * répond pas — jamais "tout est installé" ni "rien n'est installé" deviné faute de réponse.
 */
async function checkInstalled(
  inUse: Record<ModelRole, string>,
  // Modèles choisis à la main dans Chat/Code/Vocal (étape 141) : utilisés, donc jamais proposés à la suppression.
  chosenByHand: string[] = []
): Promise<MyModelPicks['installCheck']> {
  let installed: string[]
  try {
    installed = await listInstalledModels()
  } catch {
    return null
  }
  const used = [...Object.values(inUse), ...chosenByHand]
  return {
    notInstalled: (Object.keys(inUse) as ModelRole[]).filter((role) => !installed.some((m) => sameModel(m, inUse[role]))),
    otherInstalled: installed.filter((m) => !used.some((u) => sameModel(m, u)))
  }
}

/** Vrai si `model` est installé mais utilisé par AUCUN rôle du profil — seul cas où sa suppression est permise. */
export async function isUnusedInstalledModel(model: string, profile?: Profile | null): Promise<boolean> {
  const picks = await getMyModelPicks(profile)
  return picks.installCheck?.otherInstalled.includes(model) ?? false
}

/** Entrée complète (notes, mesures) pour un modèle quelconque — le modèle du profil n'est pas forcément le gagnant
 * du calcul, mais sa ligne doit afficher SES chiffres, pas ceux de l'idéal. */
function entryForModel(model: string, scores: Readonly<Record<string, ModelScore>>): ModelOverviewEntry {
  return {
    model,
    vramGb: ALL_MODELS.find((c) => c.model === model)?.vramGb ?? 0,
    intelligence: noteFor(scores, model) ?? null,
    ...shownMeasures(model)
  }
}
