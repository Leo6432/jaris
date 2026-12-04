#!/usr/bin/env node
/**
 * Benchmark comparatif des modèles candidats pour Jaris, sur le matériel réel de l'utilisateur — plutôt
 * que de continuer à deviner à partir de benchmarks publiés (souvent absents, ou pas mesurés dans les
 * mêmes conditions). Utilise EXACTEMENT les mêmes schémas d'outils que Jaris (electron/services/tools.ts),
 * sans jamais les exécuter pour de vrai : on vérifie juste que le bon outil est appelé avec des arguments
 * plausibles, jamais qu'une appli s'ouvre réellement ou qu'un mail parte.
 *
 * Usage :
 *   node scripts/benchmark-models.mjs
 *   OLLAMA_HOST=http://127.0.0.1:11434 node scripts/benchmark-models.mjs
 *
 * Installe automatiquement (`ollama pull`) tout modèle de MODELS pas encore présent avant de le tester —
 * potentiellement plusieurs dizaines de Go au premier lancement si rien n'est encore installé. Lancé
 * depuis l'onglet Modèles de Jaris (bouton "Lancer le benchmark"), une confirmation est affichée avant de
 * démarrer, justement à cause de ce téléchargement potentiellement volumineux.
 */

import { AsyncLocalStorage } from 'async_hooks'
import { exec } from 'child_process'
import { request as httpRequest } from 'http'
import { request as httpsRequest } from 'https'
import { createHash } from 'crypto'
import { appendFileSync, existsSync, readFileSync, statfsSync, writeFileSync } from 'fs'
import { arch, cpus, homedir, release, totalmem } from 'os'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { promisify } from 'util'
import {
  CONVERSATION_NUM_CTX,
  CONVERSATION_REPEATS,
  CONVERSATION_TEST_VERSION,
  CONVERSATION_TOTAL,
  TEST_CASES,
  TOOLS,
  buildCaseMessages,
  isCorrectAnswer,
  stripLeakedThinking
} from './benchmark-cases.mjs'
import {
  PILOT_OPEN_APP_RULE,
  PILOT_SYSTEM_PROMPT,
  VISION_PILOT_CASES,
  VISION_REPEATS,
  VISION_TEST_CASES,
  VISION_TEST_VERSION,
  VISION_TOTAL,
  buildPilotPrompt,
  isCorrectVisionAnswer,
  judgePilotStep,
  loadPilotTargets,
  loadVisionImage
} from './benchmark-vision.mjs'
import { CODE_CASES_TO_REDO, CODE_CTX_RETRY, CODE_TEST_CASES, CODE_TEST_VERSION, CODE_TOTAL, PREVIEW_CSP_FOR_TEST, checkGeneratedApp, codeCutToRedo, extractHtml } from './benchmark-code.mjs'
import { findBrowser, openBrowser } from './benchmark-browser.mjs'
import {
  REPEATED_SCENARIOS,
  SCENARIOS,
  SCENARIO_NOW,
  SCENARIO_RUNS,
  SCENARIO_TEST_VERSION,
  SCENARIO_TOTAL,
  demandSuccessRate,
  lookStoppedTask,
  roundsStoppedTask,
  runScenario,
  scenarioSeed
} from './benchmark-scenarios.mjs'

const execAsync = promisify(exec)
const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * Étape 453 (Léo : « si le serveur est assez puissant, carrément lancer 5 tests en même temps ») : sur la machine louée,
 * plusieurs modèles se testent en même temps. Leurs lignes ne doivent pas se mélanger : chaque test écrit
 * « [1/3] "question" … » puis, une fois la réponse reçue, « OK — 2 s » sur la même ligne. Chaque modèle a donc son
 * contexte (`modelLines`) : le début de ligne y attend sa fin et part d'un seul bloc, préfixé du nom du modèle quand
 * plusieurs tournent. Les lignes de suivi (« ##… », lues par Jaris) partent toujours seules, en début de ligne — même
 * un modèle à la fois : avant, un signe de vie (##WORKING##) écrit pendant une réponse lente se collait derrière le
 * début de ligne et Jaris ne le reconnaissait pas.
 */
const modelLines = new AsyncLocalStorage()
const rawLog = console.log.bind(console)
console.log = (...args) => {
  const text = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ')
  const ctx = modelLines.getStore()
  if (!ctx || text.startsWith('##')) return rawLog(text)
  const line = ctx.pending !== null ? `${ctx.pending}${text}` : text
  ctx.pending = null
  rawLog(ctx.prefix ? line.split('\n').map((part) => (part ? `${ctx.prefix}${part}` : part)).join('\n') : line)
}
/** Début d'une ligne dont la fin (le verdict) viendra au prochain console.log du même modèle. */
function beginLine(text) {
  const ctx = modelLines.getStore()
  if (ctx) ctx.pending = text
  else process.stdout.write(text)
}
/** Exécute les tests d'un modèle dans son propre contexte de lignes. */
function withModelLines(model, prefixed, run) {
  return modelLines.run({ prefix: prefixed ? `[${model}] ` : '', pending: null }, run)
}
/**
 * Où écrire les résultats : à côté du script, sauf si JARIS_RESULTS_PATH en donne un autre (utilisé par les
 * tests). Depuis l'étape 166, le script n'est plus lancé par Jaris : c'est un outil de développement, dont on
 * recopie les résultats à la main dans verified-tool-scores.md.
 */
const RESULTS_PATH = process.env.JARIS_RESULTS_PATH?.trim() || join(__dirname, 'benchmark-results.md')

/**
 * Tout retester (étape 162, Léo : « on refait l'analyse de tout ») : ignore verified-tool-scores.md, dont les
 * scores viennent de l'ANCIEN test (6 questions, consignes simplifiées) — sans ça, les modèles déjà notés ne
 * seraient jamais repassés au nouveau test et les scores ne seraient pas comparables entre eux.
 */
const RETEST_ALL = process.env.JARIS_RETEST_ALL === '1'

/**
 * Étape 233 (relecture du protocole par ChatGPT) : tout ce qui NE PEUT PAS se reconstruire après coup, dans un
 * fichier à côté des résultats, une ligne JSON par événement, ajoutée au fil de l'eau (une coupure ne perd rien
 * de ce qui est déjà écrit) : requêtes exactes (historique envoyé, réglages, réflexion demandée), réponses brutes
 * d'Ollama (réflexion, appels, compteurs de tokens, durées de chargement et de génération), état du PC simulé,
 * graines, configuration complète de chaque modèle (/api/show) et sa répartition carte graphique / processeur
 * (/api/ps), empreinte du code du test. Changer le barème ou comprendre une lenteur se fait ensuite sans
 * relancer des jours de test ; changer le prompt ou la boucle, non — d'où ce soin avant le lancement.
 */
const TRACES_PATH = `${RESULTS_PATH.replace(/\.md$/i, '')}.traces.jsonl`

function trace(event) {
  const line = `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`
  for (let attempt = 1; ; attempt++) {
    try {
      appendFileSync(TRACES_PATH, line, 'utf-8')
      return
    } catch (err) {
      // Un antivirus peut verrouiller le fichier un instant : on réessaie, puis on s'arrête plutôt que de
      // continuer des heures sans garder les données (la reprise repartira du dernier modèle terminé).
      if (attempt >= 5) throw new Error(`Impossible d'écrire les traces du test dans ${TRACES_PATH} (${err.message}).`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
    }
  }
}

const writtenTexts = new Set()
/** Un long texte répété (consignes, modèle de prompt d'Ollama) : écrit UNE fois, puis désigné par son empreinte. */
function textRef(text) {
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 16)
  if (!writtenTexts.has(hash)) {
    writtenTexts.add(hash)
    trace({ type: 'texte', hash, text })
  }
  return hash
}

/** Le message système d'une requête remplacé par l'empreinte de son texte (écrit une fois dans les traces). */
const compactMessages = (messages) => messages?.map((m) => (m.role === 'system' ? { role: 'system', ref: textRef(m.content) } : m))

/** Ce qu'Ollama renvoie à côté du message : done_reason, tokens, durées (chargement, lecture, génération). */
/**
 * Répétition générale du 04/10/2026 (qwen3-vl:2b) : malgré `think: false`, le modèle a réfléchi jusqu'à remplir sa
 * fenêtre de contexte (8 192 tokens, 30 min sur processeur), puis n'a rien répondu. Le verdict « réponse vide » était
 * juste, mais ne disait pas POURQUOI — les questions et les demandes, elles, le disaient déjà. Vision et code aussi.
 */
function cutNote(data) {
  if (data?.done_reason !== 'length') return ''
  return ` — réponse coupée : fenêtre de contexte pleine (${(data.prompt_eval_count ?? 0) + (data.eval_count ?? 0)} tokens, réflexion comprise)`
}

function ollamaMeta(data) {
  const { message: _message, ...meta } = data ?? {}
  return meta
}
// JARIS_VERIFIED_SCORES_PATH : seulement pour les tests (un faux fichier de scores vérifiés, étape 230).
const VERIFIED_TOOL_SCORES_PATH = process.env.JARIS_VERIFIED_SCORES_PATH?.trim() || join(__dirname, 'verified-tool-scores.md')

const OLLAMA_HOST = process.env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434'

/**
 * Modèles déjà vérifiés une fois par Léo (voir verified-tool-scores.md, commité dans le dépôt — valable
 * pour tout le monde, cette fiabilité ne dépend pas du matériel, contrairement à la vitesse). Exclus du
 * téléchargement/test de CE script (voir SCOPED_MODELS/SCOPED_VISION_CANDIDATES/SCOPED_CODE_CANDIDATES plus
 * bas) : aucune raison de retélécharger et retester un modèle dont le résultat ne peut pas changer d'une
 * machine à l'autre. Sa vitesse n'est plus estimée par formule depuis la v0.15.42 : l'app la mesure sur le PC de
 * chacun (localSpeedOf, hardwareScan.ts ; étape 498 : plus de vitesse publiée). Trois listes
 * séparées par palier (sections "## Conversation/Vision/Code" du fichier), PAS une seule liste par nom de
 * modèle : `qwen3.5:4b` (et `gemma4:e4b`) sont candidats à la fois en Conversation et en Vision — un score
 * conversation ne doit jamais faire sauter, à tort, son propre test vision (bug déjà rencontré une fois
 * avec benchmark-results.md avant qu'on ne le corrige ici, voir parseVerifiedToolScores dans hardwareScan.ts
 * qui applique la même correction côté app).
 */
function readVerifiedModels() {
  const result = { conversation: new Set(), vision: new Set(), code: new Set(), scenarios: new Set() }
  let raw
  try {
    raw = readFileSync(VERIFIED_TOOL_SCORES_PATH, 'utf-8')
  } catch {
    return result
  }
  let currentTier = null
  // Étape 322 : section « À remesurer » — modèles mesurés ailleurs que sur le PC de Léo, retestés en entier (même
  // lecture que parseModelsToRemeasure, hardwareScan.ts, qui les fait proposer par le bouton de Jaris).
  let remeasureSection = false
  const remeasure = new Set()
  for (const line of raw.split('\n')) {
    if (line.startsWith('## ')) {
      const heading = line.slice(3).trim().toLowerCase()
      currentTier = tierOfHeading(heading)
      remeasureSection = heading.startsWith('à remesurer')
      continue
    }
    if (remeasureSection && line.startsWith('|') && !line.includes('---') && !line.includes('Modèle')) {
      const model = line.split('|')[1]?.trim()
      if (model) remeasure.add(model)
      continue
    }
    if (!currentTier || !line.startsWith('|') || line.includes('---') || line.includes('Modèle')) continue
    const cells = line
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean)
    if (cells.length !== 2) continue
    // Étape 232 : un score de demandes complètes, ou de code, d'une autre version du test est refait.
    if (currentTier === 'scenarios' && !cells[1].endsWith(`/${SCENARIO_TOTAL}`)) continue
    if (currentTier === 'code' && !cells[1].endsWith(`/${CODE_TOTAL}`)) continue
    // Étape 230 : un score de conversation d'un AUTRE test (ex. « 16/17 » de la version 4) ne dispense pas du test
    // actuel — le modèle est retesté, pour que tous les scores de conversation soient comparables entre eux.
    if (currentTier === 'conversation' && !cells[1].endsWith(`/${CONVERSATION_TOTAL}`)) continue
    // Même chose pour la vision : l'ancien test (3 questions, une seule fois) est refait.
    if (currentTier === 'vision' && !cells[1].endsWith(`/${VISION_TOTAL}`)) continue
    result[currentTier].add(cells[0])
  }
  for (const model of remeasure) for (const tier of Object.values(result)) tier.delete(model)
  return result
}
// VERIFIED_MODELS : défini plus bas, après VISION_TOTAL dont il dépend (étape 230).

/** Section d'un fichier de scores ou de résultats : « ## Conversation », « ## Vision », « ## Code », « ## Demandes complètes ». */
function tierOfHeading(heading) {
  if (heading.startsWith('conversation')) return 'conversation'
  if (heading.startsWith('vision')) return 'vision'
  if (heading.startsWith('code')) return 'code'
  if (heading.startsWith('demandes')) return 'scenarios'
  return null
}

/**
 * Périmètre du run (AnalysisScope côté TS, shared/ipc.ts) : 'all' teste tout comme avant (comportement par
 * défaut si la variable n'est pas transmise, ex: lancé à la main depuis un terminal), un palier précis ne
 * teste QUE ses propres candidats — bien plus rapide pour re-tester un seul palier après un changement qui
 * ne le concerne que lui (ex: débloquer "Puissant" via VRAM+RAM). Transmis par benchmarkRunner.ts
 * (spawnBenchmarkScript) en variable d'environnement, jamais en argument CLI (plus simple à faire passer par
 * `child_process.spawn` sans avoir à gérer l'échappement des espaces d'un nom de modèle).
 */
const SCOPE = (process.env.JARIS_ANALYSIS_SCOPE?.trim() || 'all')

/**
 * Reprise après interruption (PC éteint, process tué en plein run...) : quand cette variable vaut '1', tout
 * modèle du périmètre déjà présent dans scripts/benchmark-results.md (donc déjà testé, que ce soit par ce
 * run interrompu grâce à la sauvegarde incrémentale — voir persistResults plus bas — ou par un run antérieur)
 * est sauté (ni retéléchargé ni retesté), sa ligne existante est juste conservée telle quelle. PAS le
 * comportement par défaut : sans cette variable, un run reteste tout son périmètre même si des résultats
 * existent déjà — c'est le fonctionnement voulu pour re-tester volontairement un palier après un changement
 * (voir le commentaire de SCOPE ci-dessus), la reprise doit donc rester un choix explicite.
 */
const RESUME = process.env.JARIS_RESUME === '1'

/**
 * Étape 230 : supprimer chaque modèle téléchargé par CE run dès la fin de son dernier test, même quand le disque
 * a la place de tout garder. Les ~30 modèles de conversation pèsent ~290 Go : sans ça, un re-test complet lancé
 * depuis Jaris les laisserait tous sur le disque. Un modèle déjà installé avant le run n'est jamais supprimé.
 */
const DELETE_AFTER_TEST = process.env.JARIS_DELETE_AFTER_TEST === '1'

/**
 * Étape 168 : bouton « Tester les modèles sans score » (Options → Modèles → Tous les modèles). Jaris transmet
 * la liste exacte des modèles à tester, séparés par des virgules ; tous les autres sont ignorés, dans les trois
 * épreuves. Absente (lancé à la main), rien ne change.
 */
const ONLY_MODELS = new Set(
  (process.env.JARIS_ONLY_MODELS ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)
)
const inOnlyModels = (model) => ONLY_MODELS.size === 0 || ONLY_MODELS.has(model)

/**
 * Étape 312 : version d'Ollama nécessaire pour CHARGER ces modèles (architecture `k2-horizon`, inconnue avant
 * 0.40.4). Recopie de MIN_OLLAMA_VERSION (hardwareScan.ts ; test-benchmark-candidates-sync.mjs vérifie que les
 * deux restent identiques). Un tel modèle est sauté AVANT tout téléchargement quand la version installée est plus
 * ancienne, ou inconnue : 1 à 21 Go téléchargés pour un modèle qui ne démarre pas ne mesureraient rien.
 */
const MIN_OLLAMA_VERSION = {
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': '0.40.4',
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': '0.40.4',
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': '0.40.4',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': '0.40.4',
  // Étape 347 : voir MIN_OLLAMA_VERSION dans hardwareScan.ts.
  'hf.co/XHToken/Spark-X2.6-4B-GGUF:Q4_K_M': '0.40.5',
  'nemotron-3.5-bolt:e4b': '0.40.10',
  // Étape 501 : voir MIN_OLLAMA_VERSION dans hardwareScan.ts.
  'lfm3:1.7b': '0.40.13',
  // Étape 521 : voir MIN_OLLAMA_VERSION dans hardwareScan.ts.
  'inkling-2-mini:26b-a5b-iq4_NL': '0.40.18'
}

/** Même lecture que Jaris : « 0.40.4-rc1 » compte comme 0.40.4 (la pré-version charge déjà K2 Horizon). */
function isOlderVersion(version, minimum) {
  const parts = (v) => v.split('.').map((p) => parseInt(p, 10) || 0)
  const a = parts(version)
  const b = parts(minimum)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff < 0
  }
  return false
}

/**
 * Petite marge sous la VRAM totale détectée, pour le contexte (num_ctx, 4096 par défaut) et l'overhead
 * OS/pilote pendant le test — même valeur que GPU_RESERVED_GB côté app (electron/services/hardwareScan.ts)
 * depuis l'étape 158 (la transcription tourne en RAM, elle ne prend plus de place sur la carte).
 */
const VRAM_SAFETY_MARGIN_GB = 1

/**
 * Marge sous la RAM totale de la machine, réservée à l'OS et aux autres logiciels ouverts — jamais
 * disponible en entier pour un seul modèle, contrairement à ce qu'un simple `os.totalmem()` suggérerait.
 * 8 -> 16 (étape 119) : voir RESOURCE_SAFETY_MARGIN_GB (electron/services/systemResources.ts), même valeur
 * dupliquée ici volontairement, même raisonnement (un ami de Léo à faible VRAM dédiée s'est retrouvé avec
 * un modèle Puissant tournant presque entièrement sur sa RAM, saturant sa machine entière).
 */
const RAM_SAFETY_MARGIN_GB = Number(process.env.JARIS_RAM_SAFETY_MARGIN_GB) > 0 ? Number(process.env.JARIS_RAM_SAFETY_MARGIN_GB) : 16
// Étape 168 : le bouton « Tester les modèles sans score » passe 12 — un test ponctuel, lancé exprès, pendant
// lequel on ferme le reste (dit dans la confirmation). Avec 16, nemotron-3.5-lightning (25 Go) était sauté
// d'office sur la machine de Léo (8 Go de VRAM + 32 Go de RAM - 16 = 24 Go). L'usage quotidien de Jaris
// garde 16 (RESOURCE_SAFETY_MARGIN_GB), inchangé.

/**
 * Modèles dont le filtre de taille ci-dessous vérifie VRAM + RAM combinées, pas la VRAM seule : contrairement
 * aux autres candidats (pensés pour tenir entièrement en VRAM, condition d'un usage voix/chat temps réel),
 * ceux-ci sont conçus pour déborder sur la RAM système (voir CODE_CANDIDATES dans hardwareScan.ts et
 * codeGenerator.ts). Les juger sur la VRAM seule les bloquerait à tort sur une machine avec beaucoup de RAM
 * mais peu de VRAM (le cas de Léo : 8 Go de VRAM, 64 Go de RAM) — mais ils doivent quand même être bloqués
 * sur une machine qui n'a NI la VRAM NI la RAM pour les faire tourner (ex: 12 Go de RAM et pas de GPU
 * dédié) : sans ce filtre, ce script tenterait de télécharger des dizaines de Go pour un modèle qui ne
 * tournerait de toute façon jamais correctement.
 *
 * Les 8 derniers (qwen3.5:35b/27b, qwen3.8:27b, qwen3.6:27b, gemma4:26b, gpt-oss:20b,
 * mistral-small3.2:24b, glm-4.7-flash:q4_K_M) sont les candidats du palier Puissant (LARGE_CANDIDATES dans
 * hardwareScan.ts) au-delà de la VRAM disponible sur une machine comme celle de Léo — ajoutés à la demande
 * explicite de Léo après avoir vu "Puissant" retomber sur un petit modèle faute de place : sur cette machine,
 * réserver 4,5 Go de VRAM en permanence pour le STT (avant l'étape 158, où il est passé en RAM) ne laissait
 * jamais assez de place pour un vrai grand modèle. Certains sont MoE (gemma4:26b, gpt-oss:20b probablement
 * glm-4.7-flash) et restent rapides même en débordant sur la RAM ; les autres sont denses (qwen3.5:35b/27b,
 * qwen3.8:27b, qwen3.6:27b, mistral-small3.2:24b) et seront NETTEMENT plus lents une fois
 * débordés — accepté en connaissance de cause, mieux vaut un vrai grand modèle plus lent qu'un petit modèle
 * rapide pour les questions qui demandent explicitement une réflexion poussée.
 */
const RAM_OFFLOAD_MODELS = new Set([
  'qwen3.6:35b-a3b',
  'qwen3-coder:30b',
  'north-mini-code-1.0',
  'qwen2.5-coder:32b',
  'devstral-small-2:24b',
  // devstral-2:123b (étape 225) et qwen3-coder-next (étape 227) retirés : moins bons qu'un modèle de 8 Go.
  'qwen3.5:35b',
  'ornith-1.5:35b',
  'qwen3.6:35b',
  'qwen3.5:27b',
  'qwen3.8:27b',
  'muse-glimmer:30b',
  'inkling-2-mini:26b-a5b-iq4_NL',
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M',
  'qwen3.6:27b',
  'granite4.2:30b',
  'gemma4:26b',
  'gpt-oss:20b',
  'mistral-small3.2:24b',
  'glm-4.7-flash:q4_K_M',
  'nemotron-3.5-lightning:30b',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M'
])

const MODELS = [
  'qwen3.5:2b', // par défaut en Q8_0 (2,7 Go) : plus précis mais plus lourd que la variante ci-dessous
  // Contrairement à qwen3.5:4b/9b (déjà en Q4_K_M par défaut, donc un tag "-q4_K_M" y serait redondant),
  // qwen3.5:2b par défaut est en Q8_0 : ce tag explicite est un fichier réellement différent (1,95 Go,
  // plus compressé, potentiellement plus rapide), donc ça vaut le coup de le comparer séparément.
  'qwen3.5:2b-q4_K_M',
  'qwen3.5:4b',
  'qwen3.5:9b',
  'ornith-1.5:9b',
  // Étape 316 : de nouveau candidat de Jaris (Rapide, Médium, Code), voir FLASH_CANDIDATES dans hardwareScan.ts.
  'phi4-mini',
  'gemma4:e4b',
  // gemma4:12b et granite4.1:8b : voir MEDIUM_CANDIDATES dans hardwareScan.ts pour le détail de la
  // vérification (tags réels confirmés, "ibm/granite4.1:8b" proposé initialement était un namespace
  // inexistant) et des deux rejets associés (llama3.2:1b, deepseek-r1).
  'gemma4:12b',
  'granite4.1:8b',
  // granite4.2:8b/3b : voir MEDIUM_CANDIDATES dans hardwareScan.ts pour le détail — ajoutés à côté de
  // granite4.1 (pas à sa place), celui-ci ayant un vrai score mesuré à préserver.
  'granite4.2:8b',
  'granite4.2:3b',
  // granite4.1:3b (remplace granite4:3b, retiré de MEDIUM_CANDIDATES dans hardwareScan.ts) : post-training
  // amélioré par IBM, même empreinte VRAM (~2,1 Go). Source : ollama.com/library/granite4.1, blog IBM Research.
  'granite4.1:3b',
  'nemotron-3-nano:4b',
  'ministral-3:3b',
  // Pas de tag officiel dans la bibliothèque Ollama pour ce 1.2B (seule la variante 8B-MoE y est) : import
  // direct depuis le dépôt Hugging Face officiel de LiquidAI, `ollama pull` fonctionne pareil avec ce préfixe.
  'hf.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF',
  'qwen3:1.7b',
  'granite4:1b',
  // Repli ultime de tous les paliers dans hardwareScan.ts (FLASH/MEDIUM/LARGE_CANDIDATES) : manquait ici
  // par oubli, alors qu'il tient sur n'importe quelle config et est un vrai candidat pour du matériel
  // très contraint (pas de GPU, ou VRAM minuscule).
  'qwen3.5:0.8b',
  // Fait exclusivement pour le tool calling (pas pour la conversation générale) : ses réponses aux 2
  // questions de raisonnement du test n'ont pas vraiment de sens, mais intéressant sur les 6 tests d'outils.
  'functiongemma:270m',
  // Pas de tag officiel dans la bibliothèque Ollama : import direct depuis le dépôt Hugging Face officiel
  // d'OpenBMB (créateur du modèle) plutôt qu'une requantification tierce. Un seul checkpoint sert à la
  // fois de réponse rapide ("No-Think") et de réflexion approfondie ("Think") selon le chat template —
  // pensé explicitement pour assistants locaux / agents de code / appel d'outils, comme Jaris.
  'hf.co/openbmb/MiniCPM5-1B-GGUF',
  // Pas de tag officiel non plus : import depuis la requantification GGUF de bartowski (quantifieur
  // reconnu et fiable dans la communauté Ollama/llama.cpp), à partir du dépôt officiel ai9stars/G9v3-3B.
  // Promu dans FLASH_CANDIDATES/MEDIUM_CANDIDATES (hardwareScan.ts) à l'étape 132 : 6/6 déjà vérifié
  // ci-dessus n'avait jamais été suivi de sa promotion — reste dans cette liste comme tout autre candidat
  // déjà vérifié, sauté au prochain run (voir VERIFIED_MODELS plus bas).
  'hf.co/bartowski/ai9stars_G9v3-3B-GGUF',
  // Étape 219 (Léo) : Ling 3.0 Tiny, GGUF OFFICIEL d'inclusionAI (créateur du modèle). Architecture
  // bailingmoe3, chargée par Ollama depuis la 0.33.3 (llama.cpp #26608, fusionnée le 17/08/2026). Voir
  // MEDIUM_CANDIDATES dans hardwareScan.ts.
  'hf.co/inclusionAI/Ling-3.0-tiny-GGUF:Q4_K_M',
  // Étape 226 (Léo) : MiniCPM5-2B, GGUF OFFICIEL d'OpenBMB, architecture llama. Voir FLASH_CANDIDATES dans
  // hardwareScan.ts.
  'hf.co/openbmb/MiniCPM5-2B-GGUF:Q4_K_M',
  // Étape 229 (Léo) : Nanbeige4.1-3B (requantification mradermacher, pas de GGUF du créateur) et LFM2.5-2.6B
  // (GGUF officiel de Liquid AI). Voir FLASH_CANDIDATES dans hardwareScan.ts.
  'hf.co/mradermacher/Nanbeige4.1-3B-GGUF:Q4_K_M',
  'hf.co/LiquidAI/LFM2.5-2.6B-GGUF:Q4_K_M',
  // Étape 497 (Léo) : LFM3 1.7B, tag officiel d'Ollama. Voir FLASH_CANDIDATES dans hardwareScan.ts.
  'lfm3:1.7b',
  // Étape 312 (Léo) : K2 Horizon 0.9B, 3.7B, 7B et 32B, GGUF officiels d'IFM. Exigent Ollama 0.40.4 (voir
  // MIN_OLLAMA_VERSION ci-dessous) ; voir FLASH_CANDIDATES dans hardwareScan.ts.
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M',
  // Étape 347 (Léo) : Spark-X2.6-4B (GGUF officiel de XHToken, Ollama 0.40.5) et Nemotron 3.5 Bolt E4B (tag officiel
  // d'Ollama, 0.40.10). Voir FLASH_CANDIDATES et MEDIUM_CANDIDATES dans hardwareScan.ts.
  'hf.co/XHToken/Spark-X2.6-4B-GGUF:Q4_K_M',
  'nemotron-3.5-bolt:e4b',
  // Ignorés jusqu'ici car trop gros pour la machine de dev (RTX 3070, 8 Go) : maintenant que le script
  // détecte la VRAM disponible et saute automatiquement ce qui ne rentre pas (voir detectVramGb ci-dessous),
  // les garder dans la liste permet aux utilisateurs avec plus de VRAM de vraiment les tester chez eux —
  // mêmes tailles que LARGE_CANDIDATES dans electron/services/hardwareScan.ts.
  'qwen3.5:35b',
  'ornith-1.5:35b',
  // Variante dense de qwen3.6 (distincte de qwen3.6:35b-a3b, MoE, plus bas dans les candidats Code) — voir
  // LARGE_CANDIDATES dans hardwareScan.ts pour le détail de la vérification.
  'qwen3.6:35b',
  'qwen3.5:27b',
  // Successeur potentiel de qwen3.5:27b (LARGE_CANDIDATES dans hardwareScan.ts) : même taille de VRAM
  // (18 Go), vision+tools+thinking natifs. Gain rapporté en code/agentic par des sources tierces
  // uniquement — ce run donnera une vraie mesure locale plutôt que de deviner. Source taille :
  // ollama.com/library/qwen3.8 (tag 27b, 18 Go).
  'qwen3.8:27b',
  'muse-glimmer:30b',
  // Étape 521 : Inkling 2 Mini et Nanbeige4.3-33B — voir LARGE_CANDIDATES dans hardwareScan.ts.
  'inkling-2-mini:26b-a5b-iq4_NL',
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M',
  // Candidats supplémentaires dans la même tranche (14-19 Go), pour les machines avec plus de VRAM que la
  // config de développement — voir le commentaire complet dans hardwareScan.ts (LARGE_CANDIDATES).
  'qwen3.6:27b',
  'granite4.2:30b',
  'gemma4:26b',
  'gpt-oss:20b',
  'mistral-small3.2:24b',
  'glm-4.7-flash:q4_K_M',
  // Étape 167 : voir LARGE_CANDIDATES dans hardwareScan.ts.
  'nemotron-3.5-lightning:30b',
  // ministral-3:8b/14b (MEDIUM_CANDIDATES dans hardwareScan.ts) : ministral-3:3b est déjà ici et déjà
  // vérifié (6/6, verified-tool-scores.md) — ces deux tailles restent à tester pour de vrai, un score pour
  // une taille ne valant pas pour une autre.
  'ministral-3:8b',
  'ministral-3:14b',
  // Étape 376, Léo : « tout le monde appelle outil normal ». Les modèles de vision et de code passent aussi le test
  // d'appel d'outils : ils entrent en duel Conversation comme les autres, et chaque rôle cherche dans tous les
  // modèles (étape 160). Avant (étape 230), ils en étaient exclus parce que leur score ne servait à aucun rôle.
  'gemma4:31b',
  'qwen3-vl:8b',
  'qwen3-vl:4b',
  'qwen3-vl:2b',
  // Étape 462 : GLM-4.6V-Flash retiré (voir VISION_CANDIDATES dans hardwareScan.ts).
  'qwen3.6:35b-a3b',
  'qwen3-coder:30b',
  'north-mini-code-1.0',
  'qwen2.5-coder:32b',
  'devstral-small-2:24b',
  'qwen2.5-coder:14b',
  'qwen2.5-coder:7b'
]

// Candidats du palier Vision (VISION_CANDIDATES dans hardwareScan.ts, dupliqué ici pour la même raison que
// detectVramGb ci-dessous : ce script tourne en `node` simple, pas d'import direct possible depuis le TS
// bundlé). Testés séparément de MODELS ci-dessus : la question n'est pas "suit-il les instructions de
// Jaris" (tool-calling) mais "comprend-il vraiment ce qu'il voit" (voir VISION_TEST_CASES plus bas).
// Même ordre (du plus gros au plus petit) que hardwareScan.ts, pour la même raison (voir son commentaire) —
// gemma4:e4b (le plus gros) doit rester en tête, pas en queue.
const VISION_CANDIDATES = [
  // gemma4:31b (VISION_CANDIDATES dans hardwareScan.ts) : 20 Go, dense, vision native — voir son commentaire
  // complet là-bas pour pourquoi il n'est QUE en Vision (bugs de tool-calling ouverts sur toute la famille
  // Gemma 4, sans impact sur ce rôle).
  { model: 'gemma4:31b', vramGb: 20.4 },
  // Étape 230 : candidats Vision de Jaris (VISION_CANDIDATES, hardwareScan.ts) jamais recopiés ici, donc jamais
  // testés en vision : le contrôle de synchronisation ne vérifiait que la présence du nom dans le script.
  { model: 'gemma4:26b', vramGb: 18.7 },
  { model: 'qwen3.8:27b', vramGb: 17.7 },
  { model: 'muse-glimmer:30b', vramGb: 18.2 },
  { model: 'inkling-2-mini:26b-a5b-iq4_NL', vramGb: 18.3 },
  { model: 'ornith-1.5:35b', vramGb: 22.6 },
  { model: 'ornith-1.5:9b', vramGb: 6.6 },
  // qwen3.5/gemma4:e4b sont nativement multimodaux (déjà dans MEDIUM_CANDIDATES) : testés ici pour savoir
  // si réutiliser le modèle de conversation déjà chargé tient tête à un modèle vision dédié — voir le
  // commentaire complet dans hardwareScan.ts.
  { model: 'gemma4:e4b', vramGb: 6.6 },
  { model: 'qwen3-vl:8b', vramGb: 6.1 },
  { model: 'gemma4:12b', vramGb: 8.0 },
  // Étape 347 : Nemotron 3.5 Bolt E4B, vision native (voir VISION_CANDIDATES dans hardwareScan.ts).
  { model: 'nemotron-3.5-bolt:e4b', vramGb: 7.9 },
  // ministral-3:8b (voir MEDIUM_CANDIDATES/VISION_CANDIDATES dans hardwareScan.ts) : nativement multimodal.
  { model: 'ministral-3:8b', vramGb: 6.0 },
  { model: 'qwen3-vl:4b', vramGb: 3.3 },
  { model: 'qwen3.5:4b', vramGb: 3.3 },
  { model: 'qwen3-vl:2b', vramGb: 1.9 }
]

// Candidats du palier Code (CODE_CANDIDATES dans hardwareScan.ts, dupliqué ici pour la même raison que
// VISION_CANDIDATES/detectVramGb ci-dessus). Testés séparément de MODELS : pas sur l'appel d'outils
// (codeGenerator.ts n'en utilise jamais, voir CODE_TEST_CASES plus bas) mais sur la génération de code.
const CODE_CANDIDATES = [
  { model: 'qwen3.6:35b-a3b', vramGb: 22.6 },
  // Étape 312 : les quatre K2 Horizon (voir CODE_CANDIDATES dans hardwareScan.ts).
  { model: 'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M', vramGb: 21.1 },
  { model: 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M', vramGb: 5.6 },
  { model: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', vramGb: 3.2 },
  // Étape 316 : Phi-4-mini (voir CODE_CANDIDATES dans hardwareScan.ts).
  { model: 'phi4-mini', vramGb: 2.5 },
  // Étape 347 : Nemotron 3.5 Bolt E4B et Spark-X2.6-4B (voir CODE_CANDIDATES dans hardwareScan.ts).
  { model: 'nemotron-3.5-bolt:e4b', vramGb: 7.9 },
  { model: 'hf.co/XHToken/Spark-X2.6-4B-GGUF:Q4_K_M', vramGb: 3.5 },
  { model: 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M', vramGb: 0.7 },
  // Ligne dédiée code d'Alibaba, DISTINCTE de qwen3.6:35b-a3b malgré une taille/architecture proche (30 Md
  // total / 3,3 Md actifs, MoE, 19 Go) — vérifié directement sur Ollama, les deux tags existent séparément.
  { model: 'qwen3-coder:30b', vramGb: 18.6 },
  { model: 'north-mini-code-1.0', vramGb: 18.6 },
  { model: 'qwen2.5-coder:32b', vramGb: 19.9 },
  // Mistral, agent de code autonome. DENSE (comme qwen2.5-coder:32b) : voir la même remarque dans
  // hardwareScan.ts. Vérifié sur ollama.com/library/devstral-small-2 (15 Go).
  { model: 'devstral-small-2:24b', vramGb: 15.2 },
  // Étape 167 : oublié ici alors que Jaris le connaît (CODE_CANDIDATES de hardwareScan.ts) — jamais testé
  // lors de l'analyse de Léo du 25/09/2026. Test permanent désormais : test-benchmark-candidates-sync.mjs.
  { model: 'qwen2.5-coder:14b', vramGb: 9 },
  { model: 'qwen2.5-coder:7b', vramGb: 4.7 }
]

/**
 * Taille réelle de téléchargement (Go) de chaque entrée de MODELS, UNIQUEMENT pour pondérer la barre de
 * progression et l'estimation de temps restant ci-dessous — jamais pour la vérification de sécurité
 * VRAM/RAM (celle-ci reste basée sur `progress.total` révélé par le manifeste Ollama en direct, voir
 * pullModel). Les tailles des paliers Rapide/Médium/Puissant viennent de FLASH/MEDIUM/LARGE_CANDIDATES
 * (electron/services/hardwareScan.ts) ou des commentaires de MODELS ci-dessus ; celles sans comparateur
 * dans hardwareScan.ts (phi4-mini, nemotron-3-nano, ministral-3, granite4:1b, functiongemma, les 3 imports
 * Hugging Face) ont été vérifiées directement sur ollama.com/library/<modèle>/tags ou l'onglet "Files" du
 * dépôt Hugging Face (taille du fichier Q4_K_M, la quantification par défaut) avant d'écrire ce tableau.
 */
const MODEL_SIZE_HINTS = {
  'qwen3.5:2b': 2.7,
  'qwen3.5:2b-q4_K_M': 1.95,
  'qwen3.5:4b': 3.3,
  'qwen3.5:9b': 6.6,
  'ornith-1.5:9b': 6.6,
  'phi4-mini': 2.5,
  'gemma4:e4b': 6.6,
  'gemma4:12b': 8.0,
  'granite4.2:8b': 5.3,
  'granite4.1:8b': 5.3,
  'granite4.2:3b': 2.2,
  'granite4.1:3b': 2.1,
  'nemotron-3-nano:4b': 2.8,
  'ministral-3:3b': 3.0,
  'ministral-3:8b': 6.0,
  'ministral-3:14b': 9.1,
  'hf.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF': 0.73,
  'qwen3:1.7b': 1.4,
  'granite4:1b': 3.3,
  'qwen3.5:0.8b': 1.3,
  'functiongemma:270m': 0.3,
  'hf.co/openbmb/MiniCPM5-1B-GGUF': 0.69,
  'hf.co/bartowski/ai9stars_G9v3-3B-GGUF': 1.9,
  'hf.co/inclusionAI/Ling-3.0-tiny-GGUF:Q4_K_M': 4.8,
  'hf.co/openbmb/MiniCPM5-2B-GGUF:Q4_K_M': 1.6,
  'hf.co/mradermacher/Nanbeige4.1-3B-GGUF:Q4_K_M': 2.4,
  'hf.co/LiquidAI/LFM2.5-2.6B-GGUF:Q4_K_M': 1.7,
  'lfm3:1.7b': 1.1,
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 0.7,
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 3.2,
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 5.6,
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': 21.1,
  'hf.co/XHToken/Spark-X2.6-4B-GGUF:Q4_K_M': 3.5,
  'nemotron-3.5-bolt:e4b': 7.9,
  'qwen3.5:35b': 22.1,
  'ornith-1.5:35b': 22.6,
  'qwen3.6:35b': 22.6,
  'qwen3.5:27b': 17.5,
  'qwen3.8:27b': 17.7,
  'muse-glimmer:30b': 18.2,
  'inkling-2-mini:26b-a5b-iq4_NL': 18.3,
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 20.8,
  'qwen3.6:27b': 17.8,
  'granite4.2:30b': 17.7,
  'gemma4:26b': 18.7,
  'gpt-oss:20b': 13.8,
  'mistral-small3.2:24b': 15.2,
  'glm-4.7-flash:q4_K_M': 19.0,
  'nemotron-3.5-lightning:30b': 25.4
}

// Combine MODEL_SIZE_HINTS avec les tailles déjà présentes sur VISION_CANDIDATES/CODE_CANDIDATES (pas la
// peine de les dupliquer) pour un seul point d'accès à la taille de n'importe quel modèle candidat.
const MODEL_WEIGHT_GB = new Map([
  ...Object.entries(MODEL_SIZE_HINTS),
  ...VISION_CANDIDATES.map((c) => [c.model, c.vramGb]),
  ...CODE_CANDIDATES.map((c) => [c.model, c.vramGb])
])

/** Repli raisonnable si un modèle est ajouté un jour sans entrée dans MODEL_WEIGHT_GB. */
function modelWeightGb(model) {
  return MODEL_WEIGHT_GB.get(model) ?? 4
}

/**
 * Appartenance de chaque modèle de MODELS aux paliers Rapide/Médium/Puissant — dupliqué depuis
 * FLASH/MEDIUM/LARGE_CANDIDATES (electron/services/hardwareScan.ts) pour la même raison que MODEL_SIZE_HINTS
 * (ce script tourne en `node` simple, pas d'import TS possible). UNIQUEMENT utilisé ci-dessous pour décider
 * quels modèles peuvent être supprimés en cours de route sur une machine à l'espace disque limité (voir
 * tightDiskMode dans main()) — jamais pour la sélection finale du meilleur modèle de chaque palier, qui reste
 * entièrement décidée par pickBestFrom (hardwareScan.ts) à partir du fichier de résultats.
 */
const FLASH_TIER_MODELS = new Set(['ministral-3:3b', 'qwen3:1.7b', 'qwen3.5:0.8b'])
const MEDIUM_TIER_MODELS = new Set([
  'gemma4:e4b',
  'ministral-3:14b',
  'gemma4:12b',
  'ministral-3:8b',
  'qwen3.5:9b',
  'ornith-1.5:9b',
  'granite4.2:8b',
  'granite4.1:8b',
  'hf.co/inclusionAI/Ling-3.0-tiny-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M',
  'nemotron-3.5-bolt:e4b',
  'hf.co/XHToken/Spark-X2.6-4B-GGUF:Q4_K_M',
  'phi4-mini',
  'qwen3.5:4b',
  'qwen3.5:2b',
  'granite4.2:3b',
  'granite4.1:3b',
  'qwen3.5:0.8b',
  // Étape 376 : modèles de vision et de code de moins de 10 Go, testés aussi en conversation.
  'qwen3-vl:8b',
  'qwen3-vl:4b',
  'qwen3-vl:2b',
  'qwen2.5-coder:14b',
  'qwen2.5-coder:7b'
])
const LARGE_TIER_MODELS = new Set([
  'qwen3.5:35b',
  'ornith-1.5:35b',
  'qwen3.6:35b',
  'qwen3.5:27b',
  'qwen3.8:27b',
  'muse-glimmer:30b',
  'inkling-2-mini:26b-a5b-iq4_NL',
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M',
  'qwen3.6:27b',
  'granite4.2:30b',
  'gemma4:26b',
  'gpt-oss:20b',
  'mistral-small3.2:24b',
  'glm-4.7-flash:q4_K_M',
  'nemotron-3.5-lightning:30b',
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M',
  // hardwareScan.ts reprend aussi ces 4 dans LARGE_CANDIDATES comme repli si rien de plus gros ne rentre,
  // ce qui les rend multi-paliers (voir isSafeToPruneEarly ci-dessous) : présents ici pour que
  // FLASH/MEDIUM/LARGE_TIER_MODELS reflètent fidèlement hardwareScan.ts, même si en pratique ça les exclut
  // du nettoyage anticipé.
  'qwen3.5:9b',
  'ornith-1.5:9b',
  'qwen3.5:4b',
  'qwen3.5:2b',
  'qwen3.5:0.8b',
  // Étape 376 : modèles de vision et de code plus lourds, testés aussi en conversation.
  'gemma4:31b',
  'qwen3.6:35b-a3b',
  'qwen3-coder:30b',
  'north-mini-code-1.0',
  'qwen2.5-coder:32b',
  'devstral-small-2:24b'
])

/**
 * Sous-ensembles de MODELS/VISION_CANDIDATES/CODE_CANDIDATES réellement testés CE run, d'après SCOPE — pour
 * un palier de conversation (flash/medium/large), on filtre MODELS par appartenance (voir
 * FLASH/MEDIUM/LARGE_TIER_MODELS) puisque c'est une liste plate qui couvre les trois à la fois ; pour
 * vision/code, on garde ou on vide la liste entière (déjà séparée). `scope === 'all'` (comportement par
 * défaut) garde tout, exactement comme avant l'ajout de SCOPE. Exclut aussi tout modèle déjà dans
 * VERIFIED_MODELS (voir sa définition) : jamais téléchargé ni testé par ce script, sa fiabilité vient de
 * verified-tool-scores.md, sa vitesse d'une formule côté app — pas de ce script. La bonne liste par palier
 * (`.conversation`/`.vision`/`.code`) évite qu'un modèle candidat aux deux (ex: qwen3.5:4b, Conversation ET
 * Vision) ne saute son test vision juste parce qu'il a un score conversation, et inversement.
 */

async function deleteModelViaApi(model) {
  const res = await fetch(`${OLLAMA_HOST}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: model })
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
}

// TOOLS, les vraies consignes de Jaris et TEST_CASES : voir scripts/benchmark-cases.mjs (étape 162).

// Test de vision : voir scripts/benchmark-vision.mjs (étape 232, vraies captures d'écran).

// Étape 230 : après VISION_TOTAL, que readVerifiedModels utilise (avant, il était lu trop tôt).
const VERIFIED_MODELS = RETEST_ALL ? { conversation: new Set(), vision: new Set(), code: new Set(), scenarios: new Set() } : readVerifiedModels()

const CONVERSATION_SCOPE = (
  SCOPE === 'all' || SCOPE === 'conversation'
    ? MODELS
    : SCOPE === 'flash'
      ? MODELS.filter((m) => FLASH_TIER_MODELS.has(m))
      : SCOPE === 'medium'
        ? MODELS.filter((m) => MEDIUM_TIER_MODELS.has(m))
        : SCOPE === 'large'
          ? MODELS.filter((m) => LARGE_TIER_MODELS.has(m))
          : []
)
const SCOPED_MODELS = CONVERSATION_SCOPE.filter((m) => !VERIFIED_MODELS.conversation.has(m) && inOnlyModels(m))
/**
 * Étape 232 : les mêmes modèles de conversation, pour les demandes complètes (benchmark-scenarios.mjs). Un modèle
 * déjà noté aux 78 questions n'est PAS réinterrogé dessus : seules ses demandes complètes sont jouées.
 */
const SCOPED_SCENARIO_MODELS =
  process.env.JARIS_SKIP_SCENARIOS === '1' // tests du premier appel seulement (scripts/test-benchmark-cases.mjs)
    ? []
    : CONVERSATION_SCOPE.filter((m) => !VERIFIED_MODELS.scenarios.has(m) && inOnlyModels(m))
/** Une demande complète fait en moyenne ~3 appels au modèle : elle pèse 3 questions dans la barre de progression. */
const SCENARIO_WEIGHT = 3
const SCOPED_VISION_CANDIDATES = (SCOPE === 'all' || SCOPE === 'vision' ? VISION_CANDIDATES : []).filter(
  (c) => !VERIFIED_MODELS.vision.has(c.model) && inOnlyModels(c.model)
)
/**
 * Étape 463 : le test de code pour TOUS les modèles (comme CODE_ROLE_MODELS dans hardwareScan.ts) — la liste Code
 * d'abord, puis les modèles de vision et de conversation, chacun une seule fois.
 */
const CODE_TEST_CANDIDATES = (() => {
  const byModel = new Map()
  for (const c of [...CODE_CANDIDATES, ...VISION_CANDIDATES, ...MODELS.map((model) => ({ model, vramGb: modelWeightGb(model) }))]) {
    if (!byModel.has(c.model)) byModel.set(c.model, c)
  }
  return [...byModel.values()]
})()
const SCOPED_CODE_CANDIDATES = (SCOPE === 'all' || SCOPE === 'code' ? CODE_TEST_CANDIDATES : []).filter(
  (c) => !VERIFIED_MODELS.code.has(c.model) && inOnlyModels(c.model)
)

/** Copie EXACTE de VISION_SYSTEM_PROMPT (electron/services/vision.ts), vérifiée par test-benchmark-cases.mjs. */
const VISION_SYSTEM_PROMPT =
  "Tu es Jaris, un assistant vocal qui décrit ce qui est affiché à l'écran de l'utilisateur. Réponds en " +
  'français, de façon concise et naturelle comme à l\'oral, sans émojis, astérisques, listes à puces ni ' +
  'mise en forme : ta réponse est lue directement à voix haute.'

/**
 * Copié tel quel depuis electron/services/codeGenerator.ts (APP_RULES/GENERATE_SYSTEM_PROMPT/extractHtml/
 * validateGeneratedHtml) — même raison que VISION_CANDIDATES/detectVramGb ci-dessus, pas d'import TS
 * possible depuis ce script autonome. Si ces règles changent côté app, penser à reporter le changement ici.
 * Volontairement UNE seule passe de génération, sans la relecture/réparation de generateApp : le but est de
 * mesurer la capacité BRUTE du modèle, pas la qualité une fois lissée par tout le pipeline autour.
 */
const CODE_APP_RULES = [
  "Produis UN SEUL fichier HTML complet et autonome, commençant par <!DOCTYPE html> et finissant par </html>.",
  "Le fichier tourne dans un NAVIGATEUR WEB (HTML/CSS/JavaScript uniquement), jamais dans un autre langage : " +
    "même pour un jeu ou un programme dont l'implémentation la plus connue dans les tutoriels est ailleurs " +
    "(ex: un Snake, un Tetris ou un Pong en Python/tkinter/pygame), écris-le TOUJOURS en HTML/CSS/JavaScript " +
    "(un <canvas> pour un jeu en 2D), jamais dans ce langage d'origine, même s'il te semble plus naturel " +
    "pour ce cas précis.",
  "Fais EXACTEMENT ce qui est demandé, rien de plus : n'invente aucune fonctionnalité, aucun titre, aucun " +
    "texte d'ambiance ni aucun élément d'interface qui n'a pas été demandé. Une demande simple (un bouton) " +
    "doit donner une page simple. Soigner le design ne veut pas dire ajouter du contenu en plus. Quand " +
    "l'utilisateur précise un libellé, une couleur ou un comportement, reprends-le au mot près.",
  "N'utilise JAMAIS de classe CSS venant d'une bibliothèque externe (Bootstrap, Tailwind, Font Awesome, " +
    "Material Icons, Bootstrap Icons...) : ces bibliothèques ne sont pas chargées dans le fichier, donc ces " +
    "classes n'ont aucun effet. En particulier, aucune police d'icônes : une icône s'écrit en SVG inline, " +
    "directement dans le HTML. Écris toi-même chaque règle CSS que tu utilises, dans la balise <style>.",
  "AUCUNE ressource externe : pas de <script src>, pas de <link href> vers un CDN, pas de police Google " +
    "Fonts, pas d'image distante, pas de fetch vers une API. Tout (CSS, JavaScript, icônes) doit être écrit " +
    "en dur dans le fichier. Pour les icônes et les illustrations, utilise du SVG inline. Pour les données " +
    "d'exemple, écris-les en dur dans le JavaScript.",
  "JavaScript classique uniquement (pas de React, Vue, ni aucun framework, pas de syntaxe de modules " +
    "import/export) : le fichier doit fonctionner en l'ouvrant directement dans un navigateur.",
  "TOUT le JavaScript doit être à l'intérieur d'une balise <script> placée juste avant </body>, et tout le " +
    "CSS à l'intérieur d'une balise <style> dans le <head>. Aucune ligne de code ne doit se retrouver " +
    "directement dans le <body> : elle s'afficherait alors comme du texte à l'écran au lieu de s'exécuter.",
  "Écris le code sur plusieurs lignes correctement indentées, jamais tout sur une seule ligne. Dans le " +
    "JavaScript, utilise uniquement des commentaires /* ... */ et jamais // : si le code se retrouve " +
    "malgré tout sur une seule ligne, un // commenterait tout le reste de la ligne et casserait la page.",
  "Soigne le design : palette cohérente, vraie hiérarchie typographique, espacements réguliers, coins " +
    "arrondis, états au survol, et une mise en page responsive (grid ou flex) qui tient aussi sur mobile.",
  "Structure le code en sections claires et commentées, avec des noms de fonctions et de classes CSS " +
    "explicites, plutôt qu'un seul bloc monolithique.",
  "Gère les cas limites visibles par l'utilisateur : liste vide, champ non rempli, saisie invalide, action " +
    "impossible. L'interface ne doit jamais rester silencieuse ou cassée après une action.",
  "Si l'application a besoin de garder des données entre deux ouvertures, utilise localStorage, en " +
    "protégeant chaque lecture/écriture par un try/catch.",
  "N'utilise JAMAIS `overflow: hidden` combiné à une hauteur fixe (`height: 100vh`, `height: 100%`) sur " +
    "<html> ou <body> : l'aperçu dans lequel cette page s'affiche est PLUS PETIT qu'une fenêtre de " +
    "navigateur classique, donc tout contenu qui dépasse cette hauteur (souvent un bouton en bas de page) " +
    "devient invisible ET impossible à cliquer, sans aucun moyen de faire défiler pour l'atteindre. Laisse " +
    "toujours la page défiler normalement (`overflow-y: auto`, ou pas de règle d'overflow du tout) si son " +
    "contenu peut dépasser la hauteur disponible."
]

const CODE_GENERATE_SYSTEM_PROMPT =
  "Tu es un développeur front-end expert. Tu génères des applications web complètes et fonctionnelles à " +
  "partir d'une description en langage naturel.\n\n" +
  `Règles impératives :\n${CODE_APP_RULES.map((r) => `- ${r}`).join('\n')}\n\n` +
  "Réponds UNIQUEMENT avec le code du fichier, dans un bloc ```html. Aucune explication avant ou après."

function validateGeneratedHtml(html) {
  const issues = []

  if (!/<html[\s>]/i.test(html)) issues.push('la balise <html> est absente')
  if (!/<body[\s>]/i.test(html)) issues.push('la balise <body> est absente')

  const opened = (html.match(/<script[\s>]/gi) ?? []).length
  const closed = (html.match(/<\/script>/gi) ?? []).length
  if (opened !== closed) {
    issues.push(`les balises <script> ne sont pas appariées (${opened} ouvrante(s), ${closed} fermante(s))`)
  }

  const GHOST_PREFIXES = /^(?:material-icons|material-symbols|glyphicon|fa-(?:solid|regular|brands|light|thin|duotone))/i
  const GHOST_EXACT = new Set(['fa', 'fas', 'far', 'fab', 'bi', 'mdi'])
  const ghostClasses = [
    ...new Set(
      (html.match(/class\s*=\s*["']([^"']*)/gi) ?? [])
        .flatMap((attr) => attr.replace(/^class\s*=\s*["']/i, '').split(/\s+/))
        .filter((token) => token && (GHOST_PREFIXES.test(token) || GHOST_EXACT.has(token.toLowerCase())))
    )
  ]
  if (ghostClasses.length) {
    issues.push(`le fichier utilise des classes d'une bibliothèque externe non chargée : ${ghostClasses.slice(0, 4).join(', ')}`)
  }

  const external = [...new Set(html.match(/(?:src|href)\s*=\s*["']https?:\/\/[^"']+/gi) ?? [])]
  if (external.length) {
    issues.push(`le fichier charge des ressources externes, interdites ici : ${external.slice(0, 3).join(', ')}`)
  }

  const visibleText = html
    // Étape 554 (CodeQL) : comme codeGenerator.ts, `</script >`, `</style foo>` et `--!>` ferment aussi.
    .replace(/<script[\s\S]*?<\/script[^>]*>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style[^>]*>/gi, ' ')
    .replace(/<!--[\s\S]*?--!?>/g, ' ')
    .replace(/<[^>]+>/g, ' ')

  const jsSignals = [
    /document\.(addEventListener|querySelector|getElementById)/,
    /\bfunction\s+\w+\s*\(/,
    /=>\s*\{/,
    /\b(?:const|let|var)\s+\w+\s*=/,
    /\.addEventListener\s*\(/
  ]
  if (jsSignals.filter((pattern) => pattern.test(visibleText)).length >= 2) {
    issues.push("du code JavaScript se trouve directement dans le <body> au lieu d'une balise <script>")
  }

  return issues
}

// Test du palier Code : voir scripts/benchmark-code.mjs (étape 232 — l'application est ouverte et utilisée pour de
// vrai). validateGeneratedHtml ci-dessus reste noté dans le détail, à titre d'information.

async function listInstalledModels() {
  const res = await fetch(`${OLLAMA_HOST}/api/tags`)
  if (!res.ok) throw new Error(`Ollama a répondu ${res.status} (est-il lancé sur ${OLLAMA_HOST} ?)`)
  const data = await res.json()
  return (data.models ?? []).map((m) => m.name)
}

/**
 * VRAM totale de la carte NVIDIA détectée (Go), même requête que detectGpu() dans
 * electron/services/hardwareScan.ts — dupliquée ici volontairement : ce script tourne en `node` simple, pas
 * via le bundler Electron/TS, donc pas d'import direct possible entre les deux. `null` sans GPU NVIDIA
 * détecté (ou en cas d'erreur, ou carte AMD/Intel — non détectées par cette commande) : main() retombe
 * alors sur un budget basé sur la RAM seule, jamais sur "aucune limite".
 */
/**
 * Étape 437 : test lancé sur la machine louée de la page Machine (son adresse dans JARIS_MACHINE). Ni sa carte, ni sa
 * mémoire, ni son disque ne se lisent d'ici : Jaris donne ceux que Léo a indiqués, et la place libre se recalcule depuis
 * son Ollama (taille du disque moins ses modèles).
 */
const MACHINE = process.env.JARIS_MACHINE?.trim() || null
const machineNumber = (name) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : null
}

async function detectVramGb() {
  if (MACHINE) return machineNumber('JARIS_MACHINE_VRAM_GB')
  try {
    const { stdout } = await execAsync('nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits', { windowsHide: true })
    const mib = parseInt(stdout.trim().split('\n')[0], 10)
    return Number.isFinite(mib) ? mib / 1024 : null
  } catch {
    return null
  }
}

/** Nom de la carte graphique NVIDIA (pour les traces), `null` sans carte NVIDIA. */
async function detectGpuName() {
  if (MACHINE) return `machine louée (${MACHINE})`
  try {
    const { stdout } = await execAsync('nvidia-smi --query-gpu=name --format=csv,noheader', { windowsHide: true })
    return stdout.trim().split('\n')[0] || null
  } catch {
    return null
  }
}

/** RAM totale de la machine (Go) : contrairement à la VRAM, Node sait la lire directement, sans commande externe. */
function detectRamGb() {
  if (MACHINE) return machineNumber('JARIS_MACHINE_RAM_GB') ?? totalmem() / 1024 ** 3
  return totalmem() / 1024 ** 3
}

/**
 * Marge sous l'espace disque libre détecté, réservée aux fichiers temporaires créés pendant un téléchargement
 * et à l'espace de manœuvre normal du système — même esprit que RAM_SAFETY_MARGIN_GB, mais pour le disque.
 * Dupliquée depuis electron/services/systemResources.ts pour la même raison que detectVramGb ci-dessus.
 */
// JARIS_DISK_SAFETY_MARGIN_GB : seulement pour les tests (étape 230), qui ne doivent pas dépendre du disque de la machine.
const DISK_SAFETY_MARGIN_GB = Number(process.env.JARIS_DISK_SAFETY_MARGIN_GB ?? 5)
/** Étape 453 : un téléchargement qui attend de la place sur le disque de la machine louée regarde toutes les 5 s. */
const DISK_WAIT_POLL_MS = Number(process.env.JARIS_DISK_WAIT_POLL_MS) || 5000

/**
 * Espace disque libre (Go) sur le disque où Ollama stocke ses modèles — jusqu'ici jamais vérifié : ce script
 * (comme l'app) ne regardait que si un modèle tenait en VRAM+RAM pour TOURNER, jamais s'il y avait la place
 * de le TÉLÉCHARGER d'abord. Relue à CHAQUE appel (jamais mise en cache) : contrairement à la VRAM/RAM,
 * l'espace disque diminue au fil des téléchargements successifs du run — un modèle testé en fin de liste
 * doit voir l'espace RÉELLEMENT restant à ce moment-là, pas une valeur figée au tout début. `null` si
 * `fs.statfsSync` échoue (plateforme non supportée, permissions) : l'appelant ignore alors ce filtre plutôt
 * que de bloquer tout téléchargement sur une valeur inconnue.
 */
let machineFreeDiskGb = null

/** Étape 437 : relit la place libre de la machine louée (taille donnée par Léo, moins ses modèles et la part du système). */
async function refreshMachineFreeDisk() {
  if (!MACHINE) return
  const diskGb = machineNumber('JARIS_MACHINE_DISK_GB')
  if (diskGb === null) return
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return
    const data = await res.json()
    const usedGb = (data.models ?? []).reduce((sum, m) => sum + (typeof m.size === 'number' ? m.size : 0), 0) / 1024 ** 3
    machineFreeDiskGb = Math.max(0, diskGb - (machineNumber('JARIS_MACHINE_DISK_RESERVED_GB') ?? 10) - usedGb)
  } catch {
    // Pas de réponse : la dernière valeur connue reste.
  }
}

function detectFreeDiskGb() {
  if (MACHINE) return machineFreeDiskGb
  const candidates = [process.env.OLLAMA_MODELS?.trim(), join(homedir(), '.ollama', 'models'), homedir()].filter(Boolean)
  for (const dir of candidates) {
    try {
      const stats = statfsSync(dir)
      return (stats.bavail * stats.bsize) / 1024 ** 3
    } catch {
      continue
    }
  }
  return null
}

/**
 * Nombre de téléchargements menés EN PARALLÈLE avec les tests des modèles déjà installés (voir main()) : au
 * lieu de "tout télécharger PUIS tout tester" (réseau inactif pendant les tests, GPU inactif pendant les
 * téléchargements), un modèle peut maintenant se télécharger en tâche de fond pendant qu'un AUTRE, déjà prêt,
 * passe ses tests — les deux étapes utilisent des ressources différentes (bande passante vs GPU/CPU) et ne se
 * gênent quasiment pas.
 *
 * Adapté à la RAM détectée plutôt qu'une valeur fixe — à la demande explicite de Léo ("il doit voir avec le
 * PC, et avec des PC assez forts on peut aller jusqu'à 4") après avoir remarqué que le vrai goulot d'un run
 * "Puissant" est le téléchargement des gros candidats (14-24 Go chacun, débloqués par le budget VRAM+RAM),
 * pas les tests. Une machine avec beaucoup de RAM encaisse généralement mieux plusieurs téléchargements
 * simultanés (buffers réseau, écriture disque en tâche de fond) — mais reste borné à 4 : au-delà, plusieurs
 * téléchargements se partagent la même bande passante sans vraiment aller plus vite, pour un risque accru de
 * contention disque. Toujours écrasé à 1 si l'espace disque est serré (voir tightDiskMode dans main()) —
 * cette sécurité prime toujours sur la vitesse, quelle que soit la RAM disponible.
 */
function pullConcurrencyFor(ramGb) {
  if (MACHINE) return 6
  if (ramGb >= 32) return 4
  if (ramGb >= 16) return 3
  return 2
}

/**
 * Étape 453 (Léo : « si le serveur est assez puissant, carrément lancer 5 tests en même temps, et des téléchargements en
 * arrière-plan le plus possible ») : combien de modèles se testent en même temps sur la machine louée. Jamais sur ce PC
 * (une seule carte, et Léo s'en sert). Un modèle ne démarre que si TOUS ceux qui tournent tiennent ensemble sur les
 * cartes de la machine, avec leur mémoire de travail : même règle que deux modèles d'un duel Code lancés ensemble
 * (canRunDuelTogether, shared/duel.ts) — taille × 1,3 + 2 Go chacun, 1 Go de marge. Ollama place chaque modèle sur la
 * carte la plus libre ; les vitesses mesurées restent indicatives (Jaris choisit ses modèles sur d'autres vitesses).
 * Premier arrivé, premier servi : un gros modèle qui attend sa place n'est jamais doublé sans fin par des petits.
 */
const TEST_PARALLEL_MAX = 5
const TEST_SLOT_RESERVE_GB = 1
const testFootprintGb = (model) => modelWeightGb(model) * 1.3 + 2

function testSlotsFor(vramGb) {
  return MACHINE && Number.isFinite(vramGb) && vramGb > 0 ? TEST_PARALLEL_MAX : 1
}

function createTestSlots(budgetGb, maxTogether, onChange) {
  const running = new Map()
  const waiting = []
  const used = () => [...running.values()].reduce((sum, gb) => sum + gb, 0)
  // Seul, un modèle démarre toujours (il a déjà passé le contrôle de taille avant son téléchargement).
  const fits = (gb) => running.size === 0 || (running.size < maxTogether && used() + gb <= budgetGb)
  const admit = () => {
    while (waiting.length && fits(waiting[0].gb)) {
      const { model, gb, resolve } = waiting.shift()
      running.set(model, gb)
      onChange([...running.keys()])
      resolve()
    }
  }
  return {
    running: () => running.size,
    acquire(model) {
      return new Promise((resolve) => {
        waiting.push({ model, gb: testFootprintGb(model), resolve })
        admit()
      }).then(() => () => {
        running.delete(model)
        onChange([...running.keys()])
        admit()
      })
    }
  }
}

class ModelTooLargeError extends Error {
  constructor(model, requiredGb, budgetGb) {
    super(`nécessite ~${requiredGb.toFixed(1)} Go, au-delà des ${budgetGb.toFixed(1)} Go disponibles sur cette carte`)
    this.name = 'ModelTooLargeError'
    this.model = model
  }
}

/** Distinct de ModelTooLargeError (VRAM+RAM, "peut-il tourner ?") : contrainte de place pour le télécharger. */
class DiskFullError extends Error {
  constructor(model, requiredGb, freeDiskGb) {
    super(`nécessite ~${requiredGb.toFixed(1)} Go, au-delà des ${freeDiskGb.toFixed(1)} Go d'espace disque libre`)
    this.name = 'DiskFullError'
    this.model = model
  }
}

/**
 * Télécharge `model` via Ollama, avec une progression affichée par tranche de 10% (pas à chaque %, sinon
 * ~100 lignes par modèle) : lisible aussi bien dans un vrai terminal que dans le journal en direct de
 * l'onglet Modèles de Jaris (qui découpe la sortie ligne par ligne, un `\r` ne s'y afficherait pas pareil).
 *
 * `budgetGb` est toujours un nombre concret (jamais de valeur "illimité", voir main()) : dès que le
 * manifeste Ollama révèle la taille réelle du modèle (`progress.total`, en octets, disponible avant la fin
 * du téléchargement), on annule le téléchargement tout de suite si ça dépasse le budget — pas la peine de
 * télécharger plusieurs Go pour un modèle qui ne rentrera de toute façon jamais sur cette machine.
 *
 * `diskCtx` (`{ reservedGb }`, partagé par TOUS les téléchargements en cours, voir pullConcurrencyFor) permet
 * de vérifier l'espace disque LIBRE en tenant compte des téléchargements concurrents déjà engagés mais pas
 * encore terminés : sans ça, deux téléchargements lancés en même temps liraient chacun le même espace libre
 * et pourraient tous les deux se croire seuls légitimes à l'utiliser en entier.
 *
 * `onBucket(bucketPercent)` est appelé à chaque palier de 10% en plus des logs ci-dessous : c'est main()
 * qui s'en sert pour convertir "ce modèle est à 40%" en "X Go sur Y Go au total ont été téléchargés",
 * la vraie unité de la barre de progression pondérée (voir MODEL_WEIGHT_GB).
 */
async function pullModel(model, budgetGb, diskCtx, onBucket) {
  console.log(`Téléchargement de ${model}…`)
  await refreshMachineFreeDisk()
  const controller = new AbortController()
  const res = await fetch(`${OLLAMA_HOST}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: model, stream: true }),
    signal: controller.signal
  })
  if (!res.ok || !res.body) throw new Error(`${res.status} ${await res.text()}`)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let lastBucket = -1
  let sizeChecked = false
  let reservedGb = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newlineIndex
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (!line) continue

        let progress
        try {
          progress = JSON.parse(line)
        } catch {
          continue
        }
        if (progress.error) throw new Error(progress.error)

        if (!sizeChecked && progress.total) {
          sizeChecked = true
          const requiredGb = progress.total / 1024 ** 3
          if (requiredGb > budgetGb) {
            controller.abort()
            throw new ModelTooLargeError(model, requiredGb, budgetGb)
          }
          // Vérifié À CE MOMENT PRÉCIS (pas au tout début de main()) : l'espace disque diminue au fil des
          // téléchargements précédents de ce même run, un modèle testé en fin de liste doit voir l'espace
          // RÉELLEMENT restant, pas une estimation figée avant le premier téléchargement.
          const freeDiskGb = detectFreeDiskGb()
          if (freeDiskGb !== null) {
            const availableGb = Math.max(0, freeDiskGb - DISK_SAFETY_MARGIN_GB - diskCtx.reservedGb)
            if (requiredGb > availableGb) {
              controller.abort()
              throw new DiskFullError(model, requiredGb, availableGb)
            }
            reservedGb = requiredGb
            diskCtx.reservedGb += reservedGb
          }
        }

        if (progress.total && progress.completed !== undefined) {
          const bucket = Math.floor((progress.completed / progress.total) * 10) * 10
          if (bucket !== lastBucket) {
            lastBucket = bucket
            console.log(`  ${model} : ${bucket}%`)
            // Progression FINE du modèle en cours de téléchargement (pas juste "N modèles sur M") : sans ça,
            // un seul gros modèle (qwen3.6:35b-a3b, north-mini-code-1.0...) fait stagner la barre de
            // progression pendant plusieurs minutes d'affilée, sans aucun retour visuel entre-temps. Le nom
            // du modèle est inclus (pas juste le %) : pullConcurrencyFor autorise plusieurs téléchargements en
            // même temps, il faut distinguer lequel progresse.
            console.log(`##PULL_MODEL_PROGRESS## ${model} ${bucket}`)
            onBucket?.(bucket)
          }
        }
      }
    }
  } finally {
    // Libère la réservation quoi qu'il arrive (succès, erreur, taille dépassée) : une fois ce téléchargement
    // terminé (ou abandonné), l'espace qu'il a réellement pris sera de toute façon reflété par le prochain
    // detectFreeDiskGb() — inutile de continuer à le compter en plus.
    diskCtx.reservedGb -= reservedGb
  }
  // Étape 313 (Léo, 14/10/2026 : K2 Horizon 0.9B, 7B et 32B téléchargés pour de vrai — 3, 13 et 21 minutes —, puis
  // « model not found » sur chacune de leurs 131 questions, notés 0/78) : « success » prouve qu'Ollama a ÉCRIT le
  // modèle, pas qu'il sait le RELIRE (dossier lu à travers une jonction, étape 289). Vérifié ici : un modèle
  // introuvable juste après son téléchargement est sauté avec la vraie raison, jamais noté sur des erreurs.
  const show = await postJson('/api/show', { model })
  if (show.status === 404) throw new Error(unreadableAfterPull(show.text))
}

/** Raison donnée quand Ollama ne retrouve pas un modèle qu'il vient de télécharger (étape 313). */
function unreadableAfterPull(answer) {
  const detail = String(answer ?? '').trim().slice(0, 200)
  return (
    `Ollama dit l'avoir téléchargé mais ne le retrouve pas${detail ? ` (${detail})` : ''} : il lit sans doute ses ` +
    'modèles à travers une jonction. Ferme puis relance Jaris (il redonne le bon dossier à Ollama), puis relance le test.'
  )
}

/**
 * Certains modèles (constaté : granite4, ministral-3, functiongemma) n'ont pas de mode réflexion et
 * rejettent le paramètre `think` avec une erreur, contrairement aux familles Qwen/Gemma4/Nemotron qui le
 * supportent toutes. Plutôt que de maintenir une liste de compatibilité à la main (fragile, à mettre à
 * jour à chaque nouveau modèle testé), on retente une fois sans `think` si le premier essai échoue.
 */
/**
 * Ollama injoignable (arrêté, en train de redémarrer — par exemple pendant une mise à jour automatique) et pas
 * revenu à temps. Étape 164 : la deuxième analyse de Léo notait alors 0/17 à chaque modèle (« fetch failed » sur
 * toutes les questions), et la reprise prenait ces faux 0/17 pour des scores. Désormais l'analyse ATTEND qu'Ollama
 * revienne, et s'arrête proprement s'il ne revient pas : le modèle en cours n'est jamais enregistré.
 */
class OllamaDownError extends Error {}

const OLLAMA_WAIT_MS = Number(process.env.JARIS_OLLAMA_WAIT_MS) || 3 * 60 * 1000
const OLLAMA_POLL_MS = Number(process.env.JARIS_OLLAMA_POLL_MS) || 5000

/**
 * Relecture ChatGPT (v0.28.1) : sans aucun délai, UNE génération bloquée (modèle qui boucle, moteur figé) arrêtait
 * toute la campagne, sans surveillance, pendant des jours. Délai généreux : 20 minutes par appel, quatre fois le
 * plus long jamais mesuré chez Léo (qwen2.5-coder:32b, 4 min 30 pour une application entière) — une réponse plus
 * lente serait de toute façon inutilisable dans Jaris. Un dépassement est un ÉCHEC DU MODÈLE noté à part (« délai
 * dépassé », `timeout: true` dans les traces), jamais confondu avec une panne d'Ollama (vérifiée juste après).
 */
const CALL_TIMEOUT_MS = (Number(process.env.JARIS_CALL_TIMEOUT_MIN) || 20) * 60 * 1000
const CALL_TIMEOUT_LABEL = CALL_TIMEOUT_MS >= 60_000 ? `${Math.round(CALL_TIMEOUT_MS / 60_000)} min` : `${Math.round(CALL_TIMEOUT_MS / 1000)} s`
/** Étape 315 : réponse d'Ollama quand le modèle n'est pas (ou plus) là — jamais une erreur du modèle lui-même. */
const MODEL_NOT_FOUND = /model '[^']+' not found/

/** Délai des demandes REJOUÉES après un dépassement (voir replayTimedOut) : bien plus large, jamais infini. */
const REPLAY_CALL_TIMEOUT_MS = (Number(process.env.JARIS_REPLAY_TIMEOUT_MIN) || 120) * 60 * 1000
/** Délai en vigueur : CALL_TIMEOUT_MS pendant la campagne, REPLAY_CALL_TIMEOUT_MS pendant les demandes rejouées. */
let callTimeoutMs = CALL_TIMEOUT_MS
const timeoutLabel = () => (callTimeoutMs >= 60_000 ? `${Math.round(callTimeoutMs / 60_000)} min` : `${Math.round(callTimeoutMs / 1000)} s`)
class CallTimeoutError extends Error {}

/**
 * Trois délais dépassés de suite : le modèle ne répond plus. Ses tests restants dans cette partie sont comptés faux
 * sans être joués — sinon un modèle figé coûterait 20 minutes par test, soit des heures, au lieu d'une.
 */
const MAX_TIMEOUT_STREAK = 3
function timeoutGuard() {
  let streak = 0
  return {
    /** À appeler avant chaque test : lève l'erreur « non joué » si le modèle est considéré figé. */
    check() {
      if (streak >= MAX_TIMEOUT_STREAK) {
        throw Object.assign(new CallTimeoutError(`non joué : le modèle ne répondait plus (${MAX_TIMEOUT_STREAK} délais dépassés de suite)`), { skipped: true })
      }
    },
    passed() {
      streak = 0
    },
    failed(err) {
      if (!(err instanceof CallTimeoutError)) streak = 0
      else if (!err.skipped) streak++
    }
  }
}

/**
 * POST JSON vers Ollama SANS délai maximal. Le `fetch` de Node abandonne une requête après 5 minutes sans en-têtes
 * de réponse (« fetch failed ») ; or, sans streaming, Ollama n'en envoie qu'une fois la réponse entière prête — un
 * gros modèle qui tourne dans la RAM peut réfléchir plus longtemps que ça (qwen2.5-coder:32b : 4 min 30 en
 * moyenne chez Léo). `http.request` n'a aucun délai par défaut. Une erreur de CONNEXION est marquée
 * `ollamaUnreachable`, pour la distinguer d'une vraie réponse d'erreur d'Ollama.
 */
function postJson(path, body, timeoutMs = 0) {
  const url = new URL(path, OLLAMA_HOST)
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    let timer = null
    // Le délai coupe la requête : Ollama arrête alors la génération de son côté. `timedOut` la distingue d'une
    // connexion perdue (postChat vérifie ensuite si Ollama, lui, répond encore).
    const fail = (err) => {
      clearTimeout(timer)
      reject(err.timedOut ? err : Object.assign(err, { ollamaUnreachable: true }))
    }
    const req = send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => {
        clearTimeout(timer)
        resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, text })
      })
      res.on('error', fail)
    })
    req.on('error', fail)
    if (timeoutMs > 0) timer = setTimeout(() => req.destroy(Object.assign(new Error('délai dépassé'), { timedOut: true })), timeoutMs)
    req.end(JSON.stringify(body))
  })
}

/** Ollama répond-il encore (indépendamment du modèle en cours) ? */
async function ollamaAlive() {
  try {
    return (await fetch(`${OLLAMA_HOST}/api/version`, { signal: AbortSignal.timeout(15_000) })).ok
  } catch {
    return false
  }
}

/** Vrai si Ollama répond de nouveau dans les OLLAMA_WAIT_MS. */
async function waitForOllama() {
  const deadline = Date.now() + OLLAMA_WAIT_MS
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${OLLAMA_HOST}/api/tags`)
      if (res.ok) return true
    } catch {
      // Toujours injoignable.
    }
    await new Promise((resolve) => setTimeout(resolve, OLLAMA_POLL_MS))
  }
  return false
}

/**
 * Étape 314, Léo : « j'ai quitté ça bloquait depuis longtemps ». Rien n'était bloqué : la 32B écrivait une
 * application à 2,5 mots par seconde sur sa carte de 8 Go, soit 8 à 15 minutes pendant lesquelles l'écran du test
 * n'affichait rien de nouveau. Pendant toute réponse, une ligne `##WORKING## <modèle> <secondes>` part toutes les
 * HEARTBEAT_MS : Jaris affiche « répond toujours (X min) ». Une dernière ligne à 0 seconde quand une longue réponse
 * se termine, sinon l'écran garderait « 12 min » pendant les questions courtes qui suivent.
 */
const HEARTBEAT_MS = Number(process.env.JARIS_HEARTBEAT_MS) || 15_000

async function postJsonWithHeartbeat(path, body, timeoutMs) {
  const started = Date.now()
  let beats = 0
  const heartbeat = setInterval(() => {
    beats++
    // Jamais 0 pendant la réponse : 0 veut dire « réponse finie » (dernière ligne ci-dessous).
    console.log(`##WORKING## ${body.model} ${Math.max(1, Math.round((Date.now() - started) / 1000))}`)
  }, HEARTBEAT_MS)
  try {
    return await postJson(path, body, timeoutMs)
  } finally {
    clearInterval(heartbeat)
    if (beats > 0) console.log(`##WORKING## ${body.model} 0`)
  }
}

/** Une question à Ollama : attend son retour s'il est injoignable, et abandonne l'analyse s'il ne revient pas. */
/**
 * Étape 458 (journal d'Ollama sur la machine OVH de Léo : « llama-server GPU discovery watchdog timed out ») : à chaque
 * chargement, Ollama vérifie les cartes graphiques ; plusieurs chargements EN MÊME TEMPS dépassent son délai, et le
 * modèle part sur le processeur (ou ne démarre pas). Quand plusieurs modèles se testent en même temps (étape 453), un
 * modèle qui doit encore être chargé (nouveau, ou nouvelle fenêtre de contexte, qui le recharge) attend son tour :
 * le chargement d'avant doit être VU fini dans `/api/ps` (ou sa demande finie). Un modèle déjà chargé ne fait jamais la
 * queue.
 */
let serializeLoads = false
const LOAD_POLL_MS = Number(process.env.JARIS_LOAD_POLL_MS) || 1000
const loadedKeys = new Set()
let loadChain = Promise.resolve()

async function modelLoaded(model) {
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/ps`, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) return false
    const data = await res.json()
    const tag = (name) => (name.includes(':') ? name : `${name}:latest`)
    return (data.models ?? []).some((m) => tag(m.model ?? m.name ?? '') === tag(model))
  } catch {
    return false
  }
}

async function withLoadTurn(body, run) {
  const key = `${body.model}|${body.options?.num_ctx ?? ''}`
  if (!serializeLoads || loadedKeys.has(key)) return run()
  let release
  const previous = loadChain
  loadChain = new Promise((resolve) => (release = resolve))
  await previous
  let settled = false
  // Le tour se libère dès que le modèle est chargé, sans attendre la fin de sa (longue) réponse.
  const watch = (async () => {
    while (!settled) {
      await new Promise((resolve) => setTimeout(resolve, LOAD_POLL_MS))
      if (!settled && (await modelLoaded(body.model))) break
    }
    release()
  })()
  try {
    const out = await run()
    loadedKeys.add(key)
    return out
  } finally {
    settled = true
    release()
    void watch
  }
}

async function postChat(body) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await withLoadTurn(body, () => postJsonWithHeartbeat('/api/chat', body, callTimeoutMs))
      if (!res.ok) throw new Error(`${res.status} ${res.text}`)
      return JSON.parse(res.text)
    } catch (err) {
      if (err.timedOut) {
        if (await ollamaAlive()) {
          // Ollama va bien : c'est le modèle. Il est déchargé pour que le test suivant reparte d'un moteur neuf.
          await postJson('/api/generate', { model: body.model, keep_alive: 0 }, 60_000).catch(() => {})
          throw new CallTimeoutError(`délai dépassé : aucune réponse du modèle en ${timeoutLabel()}`)
        }
        err.ollamaUnreachable = true
      }
      if (!err.ollamaUnreachable) throw err
      console.log(`\n  Ollama ne répond plus (${err.message}) : attente de son retour…`)
      if (attempt >= 3 || !(await waitForOllama())) {
        throw new OllamaDownError(
          "Ollama ne répond plus : l'analyse s'arrête. Vérifie qu'Ollama tourne, puis relance l'analyse — elle " +
            "reprendra là où elle s'était arrêtée."
        )
      }
    }
  }
}

/**
 * Étape 531 (Léo : « regarde si les analyses font exactement comme Jaris ») : chaque appel du test passe par la MÊME
 * logique que chatWithOllama (electron/services/ollama.ts), au lieu de réglages à part :
 * - fenêtre automatique (requestChat) : la demande estimée + 8 192 pour la réflexion et la réponse, au palier du
 *   dessus, gardée 5 min par modèle (stickyWindow), jamais plus que le modèle n'accepte ; fixée par l'appelant (code,
 *   vision), elle est prise telle quelle ;
 * - `num_predict` = la fenêtre (étape 411) : une réponse ne la dépasse jamais, comme dans Jaris ;
 * - réponse VIDE (réflexion fuitée retirée) : fenêtre pleine → ContextFullError, nouvel essai au palier suivant si la
 *   fenêtre est automatique ; sinon EmptyReplyError ;
 * - toute erreur sauf fenêtre pleine, délai ou Ollama arrêté : un second essai SANS le champ `think`.
 * Copies des constantes vérifiées par scripts/test-benchmark-cases.mjs.
 */
const AUTO_CONTEXT_STEPS = [16384, 32768, 65536, 131072, 262144]
const AUTO_REPLY_RESERVE = 8192
const AUTO_CHARS_PER_TOKEN = 2.5
const AUTO_STICKY_MS = 5 * 60_000
const recentWindows = new Map()

export function estimateRequestTokens(payload) {
  const text = JSON.stringify(payload ?? '', (key, value) => (key === 'images' ? undefined : value)) ?? ''
  return Math.ceil(text.length / AUTO_CHARS_PER_TOKEN)
}
export function autoContextStep(needTokens) {
  return AUTO_CONTEXT_STEPS.find((step) => step >= needTokens) ?? AUTO_CONTEXT_STEPS[AUTO_CONTEXT_STEPS.length - 1]
}
function stickyWindow(model) {
  const recent = recentWindows.get(model)
  return recent && Date.now() - recent.at < AUTO_STICKY_MS ? recent.numCtx : 0
}
async function fitToModelContext(model, numCtx) {
  const native = await modelNativeContext(model)
  return native !== null && native < numCtx ? native : numCtx
}
/** Comme autoContextFor (ollama.ts) : sans `payload`, la fenêtre avec laquelle le modèle tourne déjà (vision). */
async function autoContextFor(model, payload) {
  const need = payload === undefined ? 0 : estimateRequestTokens(payload) + AUTO_REPLY_RESERVE
  return fitToModelContext(model, Math.max(autoContextStep(need), stickyWindow(model)))
}

class ContextFullError extends Error {
  constructor(data, numCtx) {
    super(`réponse coupée : fenêtre de contexte pleine (${numCtx} tokens, réflexion comprise)`)
    this.name = 'ContextFullError'
    this.data = data
  }
}
class EmptyReplyError extends Error {
  constructor(data) {
    super("réponse vide d'Ollama")
    this.name = 'EmptyReplyError'
    this.data = data
  }
}

async function requestChatWith(body, numCtx) {
  recentWindows.set(body.model, { numCtx, at: Date.now() })
  const { options: _options, ...rest } = body
  const options = { ...(body.options ?? {}) }
  delete options.num_ctx
  const data = await postChat({ ...rest, options: { ...options, num_ctx: numCtx, num_predict: options.num_predict ?? numCtx } })
  data.jaris_num_ctx = numCtx
  const content = stripLeakedThinking(String(data.message?.content ?? ''))
  if (!content && !data.message?.tool_calls?.length) {
    if (data.done_reason === 'length') throw new ContextFullError(data, numCtx)
    throw new EmptyReplyError(data)
  }
  return data
}

/** Étape 532 : copie de CONTINUE_MAX / CONTINUE_MAX_CTX (ollama.ts), vérifiée par test. */
const CONTINUE_MAX = 2
const CONTINUE_MAX_CTX = 65536

async function requestChat(body) {
  const auto = body.options?.num_ctx === undefined
  let numCtx = auto ? await autoContextFor(body.model, { messages: body.messages, tools: body.tools }) : await fitToModelContext(body.model, body.options.num_ctx)
  const larger = (current) => fitToModelContext(body.model, Math.min(auto ? autoContextStep(current + 1) : current * 2, Math.max(current, CONTINUE_MAX_CTX)))
  let data
  try {
    data = await requestChatWith(body, numCtx)
  } catch (err) {
    if (!auto || err?.name !== 'ContextFullError') throw err
    const bigger = await fitToModelContext(body.model, autoContextStep(numCtx + 1))
    if (bigger <= numCtx) throw err
    numCtx = bigger
    data = await requestChatWith(body, numCtx)
  }
  // Étape 532 : comme Jaris (requestChat, ollama.ts) — une réponse COMMENCÉE puis coupée par la fenêtre est continuée
  // (sa partie écrite renvoyée comme début de la réponse du modèle), avec une fenêtre plus grande.
  for (let attempt = 0; attempt < CONTINUE_MAX && data.done_reason === 'length' && !data.message?.tool_calls?.length; attempt++) {
    const bigger = await larger(numCtx)
    if (bigger <= numCtx) break
    numCtx = bigger
    const written = stripLeakedThinking(String(data.message?.content ?? ''))
    let rest
    try {
      rest = await requestChatWith({ ...body, messages: [...body.messages, { role: 'assistant', content: written }] }, numCtx)
    } catch (err) {
      if (err?.name === 'EmptyReplyError' || err?.name === 'ContextFullError') break
      throw err
    }
    rest.message = { ...rest.message, content: written + String(rest.message?.content ?? '') }
    rest.jaris_continued = (data.jaris_continued ?? 0) + 1
    data = rest
  }
  return data
}

/** chatWithOllama : le niveau de réflexion demandé, puis un second essai sans `think` (toute erreur sauf exceptions). */
async function chatLikeJaris(body) {
  try {
    const data = await requestChat(body)
    data.jaris_think = body.think ?? false
    return data
  } catch (firstErr) {
    if (firstErr instanceof OllamaDownError || firstErr instanceof CallTimeoutError || firstErr?.name === 'ContextFullError') throw firstErr
    const { think: _think, ...withoutThink } = body
    try {
      const data = await requestChat(withoutThink)
      data.jaris_think = false
      data.jaris_first_error = String(firstErr.message).slice(0, 300)
      return data
    } catch (secondErr) {
      throw THINK_REFUSED.test(firstErr.message) ? secondErr : firstErr
    }
  }
}

/** Les réponses vides ou coupées gardent leur réponse d'Ollama : l'appelant décide (comme les appelants de Jaris). */
async function chatLikeJarisData(body) {
  try {
    return await chatLikeJaris(body)
  } catch (err) {
    if ((err?.name === 'EmptyReplyError' || err?.name === 'ContextFullError') && err.data) {
      err.data.jaris_error = err.name
      return err.data
    }
    throw err
  }
}

async function chat(model, testCase) {
  const start = performance.now()
  // Étape 230 : consignes (avec notes en mémoire si la question en donne), question, puis ce que Jaris a déjà fait dans
  // ce tour (ex. search_web et son résultat). Étape 531 : fenêtre, limite, essais — comme chatWithOllama.
  const data = await chatLikeJarisData({ model, messages: buildCaseMessages(testCase), tools: TOOLS, stream: false, think: 'medium' })
  const wallMs = performance.now() - start
  const evalCount = data.eval_count ?? 0
  const evalDurationS = (data.eval_duration ?? 0) / 1e9
  const tokPerSec = evalDurationS > 0 ? evalCount / evalDurationS : null
  const toolCalls = data.message?.tool_calls ?? []
  // Étape 163, corrigée à l'étape 531 : la fenêtre pleine pendant la réflexion, SANS rien écrire (même après le palier
  // suivant), est un échec. Une réponse commencée puis coupée, elle, est montrée par Jaris : elle est jugée.
  if (data.jaris_error === 'ContextFullError') {
    throw new Error(`réponse coupée : fenêtre de contexte pleine (${data.jaris_num_ctx ?? '?'} tokens, réflexion comprise)`)
  }
  return {
    wallMs,
    tokPerSec,
    toolName: toolCalls[0]?.function?.name ?? null,
    toolArgs: toolCalls[0]?.function?.arguments ?? null,
    content: stripLeakedThinking(data.message?.content ?? '').trim(),
    data,
    think: data.jaris_think ?? false
  }
}

/**
 * Étape 232 : un appel de la boucle des demandes complètes. Mêmes réglages que les 78 questions (réflexion
 * « medium », retentée sans réflexion si le modèle la refuse, contexte de Jaris), plus une graine par passage :
 * un passage se rejoue à l'identique, et deux passages ne tirent pas la même réponse au hasard.
 * `thinkModes` note ce qui a vraiment servi, pour le fichier de résultats.
 */
const THINK_REFUSED = /does not support thinking|thinking is not supported/i

async function chatScenario(model, messages, seed, thinkModes, { tools = true } = {}) {
  // Étape 402 : la dernière réponse, après 20 allers-retours, part sans outil. Étape 531 : fenêtre automatique (elle
  // grandit avec la conversation, comme dans Jaris), limite, réponse vide et second essai — comme chatWithOllama.
  const body = { model, messages, tools: tools ? TOOLS : undefined, stream: false, options: { seed } }
  // Un modèle qui a déjà refusé la réflexion n'est plus interrogé avec : une requête de moins par appel.
  if (!thinkModes.has(THINK_OFF)) body.think = 'medium'
  const data = await chatLikeJarisData(body)
  const refused = data.jaris_first_error && THINK_REFUSED.test(data.jaris_first_error)
  thinkModes.add(data.jaris_think ? 'medium' : refused || !body.think ? THINK_OFF : 'sans réflexion après une erreur')
  return data
}
const THINK_OFF = 'désactivée (refusée par le modèle)'

/** Version d'Ollama, écrite avec les résultats : un score appartient à une configuration, pas seulement à un nom. */
let ollamaVersion = 'inconnue'
async function readOllamaVersion() {
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/version`)
    if (res.ok) return (await res.json()).version ?? 'inconnue'
  } catch {
    // Sans réponse ici, la suite le dira assez tôt.
  }
  return 'inconnue'
}

/**
 * Étape 233 : ce que le modèle annonce de lui-même (/api/show) — réflexion possible et ses niveaux, réglages par
 * défaut (température, top_p, top_k, séquences d'arrêt…), modèle de prompt, taille de contexte native — et son
 * empreinte exacte. Un score appartient à CETTE configuration, pas seulement à un nom.
 */
const snapshots = new Map()
async function modelSnapshot(model) {
  if (snapshots.has(model)) return snapshots.get(model)
  const snapshot = { digest: null, sizeBytes: null, capabilities: null, thinking: null, details: null, parameters: null, template: null, architecture: null, nativeContext: null }
  try {
    const entry = (((await (await fetch(`${OLLAMA_HOST}/api/tags`)).json()).models ?? [])).find((m) => m.name === model || m.name === `${model}:latest`)
    snapshot.digest = entry?.digest ?? null
    snapshot.sizeBytes = entry?.size ?? null
  } catch {
    // Pas bloquant : seule cette information manquera.
  }
  try {
    const res = await postJson('/api/show', { model })
    if (res.ok) {
      const show = JSON.parse(res.text)
      snapshot.capabilities = show.capabilities ?? null
      snapshot.thinking = show.thinking ?? null
      snapshot.details = show.details ?? null
      snapshot.parameters = show.parameters ?? null
      snapshot.template = show.template ? textRef(show.template) : null
      snapshot.architecture = show.model_info?.['general.architecture'] ?? null
      snapshot.nativeContext = snapshot.architecture ? (show.model_info?.[`${snapshot.architecture}.context_length`] ?? null) : null
    }
  } catch {
    // Idem.
  }
  snapshots.set(model, snapshot)
  return snapshot
}

/** Où tourne le modèle une fois chargé (/api/ps) : la part en mémoire de la carte graphique, le reste sur le processeur. */
async function placement(model) {
  try {
    const entry = (((await (await fetch(`${OLLAMA_HOST}/api/ps`)).json()).models ?? [])).find((m) => [m.name, m.model].includes(model) || m.name === `${model}:latest`)
    if (entry) return { sizeBytes: entry.size ?? null, vramBytes: entry.size_vram ?? null, contextLength: entry.context_length ?? null }
  } catch {
    // Pas bloquant.
  }
  return null
}

/** La réflexion telle que le modèle l'annonce : niveaux nommés, avec/sans, ou aucune. */
function describeThinking(snapshot) {
  const values = snapshot.thinking?.values
  if (Array.isArray(values) && values.some((v) => typeof v === 'string')) return `niveaux ${values.filter((v) => typeof v === 'string').join('/')}`
  if (snapshot.capabilities?.includes('thinking')) return 'avec ou sans'
  return snapshot.capabilities ? 'aucune' : 'inconnue'
}

function describePlacement(where) {
  if (!where?.sizeBytes) return 'répartition carte graphique/processeur inconnue'
  const share = Math.round((100 * (where.vramBytes ?? 0)) / where.sizeBytes)
  if (share >= 100) return 'entièrement sur la carte graphique'
  if (share <= 0) return 'entièrement sur le processeur'
  return `${share} % sur la carte graphique, le reste sur le processeur`
}

/**
 * À la fin de chaque épreuve d'un modèle (encore chargé) : sa configuration complète dans les traces, et une ligne
 * lisible pour le fichier de résultats.
 */
async function recordModelConfig(model, phase, extra = {}) {
  const snapshot = await modelSnapshot(model)
  const where = await placement(model)
  trace({ type: 'modèle', model, phase, ...snapshot, placement: where, ...extra })
  return (
    `${snapshot.digest ? `digest ${snapshot.digest.slice(0, 12)}` : 'digest inconnu'}, ${snapshot.details?.quantization_level ?? 'compression inconnue'}, ` +
    `réflexion annoncée par le modèle : ${describeThinking(snapshot)}, ${describePlacement(where)}`
  )
}

/** Empreinte des fichiers du test : identifie exactement le code qui a produit un score. */
function harnessFingerprint() {
  const files = ['benchmark-models.mjs', 'benchmark-cases.mjs', 'benchmark-scenarios.mjs', 'benchmark-vision.mjs', 'benchmark-code.mjs', 'benchmark-browser.mjs']
  return Object.fromEntries(
    files.map((file) => {
      try {
        return [file, createHash('sha256').update(readFileSync(join(__dirname, file))).digest('hex').slice(0, 16)]
      } catch {
        return [file, null]
      }
    })
  )
}

/** Une demande jouée, sur une ligne : chaque tour, ses appels d'outils et la réponse finale. */
function describeRun(run) {
  return run.turns
    .map((turn, index) => {
      const calls = run.calls
        .filter((c) => c.turn === index)
        .map((c) => `${c.name} ${JSON.stringify(c.args)} → « ${oneLine(c.result, 120)} »`)
      const said = turn.error ? `erreur : ${turn.error}` : `« ${oneLine(turn.reply, 300) || 'réponse vide'} »${turn.shortCircuit ? ' (résultat direct de l’outil)' : ''}`
      return `[${index + 1}] « ${turn.user} » ${calls.length ? `⇒ ${calls.join(' ; ')} ` : ''}⇒ ${said}`
    })
    .join(' | ')
}

/** Le navigateur ne démarre plus : le test de code s'arrête (jamais un faux 0 pour tous les modèles de code). */
class BrowserDownError extends Error {}

/** Générer une application entière pèse autant qu'une dizaine de questions dans la barre de progression. */
const CODE_WEIGHT = 10

const BROWSER_PATH = findBrowser()

/**
 * Étape 232 : ouvre l'application dans un navigateur neuf (une application cassée ne peut pas gêner la suivante)
 * et joue sa vérification. `null` = elle marche.
 */
async function checkInBrowser(testCase, html, journal = null) {
  let session
  try {
    session = await openBrowser(BROWSER_PATH)
  } catch (err) {
    throw new BrowserDownError(`Le navigateur ne démarre plus (${err.message}) : le test s'arrête. Relance-le, il reprendra où il en était.`, { cause: err })
  }
  try {
    return await checkGeneratedApp(session.page, testCase, html, journal)
  } finally {
    await session.close()
  }
}

/** Une application juste, connue : sert à vérifier que le navigateur marche AVANT de télécharger quoi que ce soit. */
const PREFLIGHT_APP =
  '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="n">0</div><button id="p">+1</button>' +
  '<button id="z">Remettre à zéro</button><script>let n=0;const s=()=>document.getElementById("n").textContent=n;' +
  'p.onclick=()=>{n++;s()};z.onclick=()=>{n=0;s()}</script></body></html>'

/** Quantile d'une liste de durées (0.5 = médiane, 0.95 = 95e centile), `null` si vide. */
function quantile(values, q) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
}

/**
 * Même appel que lookAtScreen (electron/services/vision.ts) : pas d'outils, `think: false` toujours (les
 * modèles vision ne le supportent pas forcément, et la production ne l'utilise jamais ici) — pour que ce
 * test mesure le comportement réel de Jaris, pas un usage générique de l'API vision.
 */
async function chatVision(model, prompt, imageBase64) {
  const start = performance.now()
  // Étape 230 : mêmes consignes et même fenêtre que look_at_screen (describeImage, vision.ts) — le test les
  // omettait. VISION_SYSTEM_PROMPT est une copie vérifiée par scripts/test-benchmark-cases.mjs.
  const messages = [
    { role: 'system', content: VISION_SYSTEM_PROMPT },
    { role: 'user', content: prompt, images: [imageBase64] }
  ]
  // Étape 531 : comme describeImage — la fenêtre avec laquelle le modèle tourne déjà (sharedNumCtx), `think: false`,
  // la limite, le second essai sans `think` d'une réponse vide, et la réflexion fuitée RETIRÉE avant d'être jugée.
  const data = await chatLikeJarisData({ model, messages, stream: false, think: false, options: { num_ctx: await autoContextFor(model) } })
  const wallMs = performance.now() - start
  const evalCount = data.eval_count ?? 0
  const evalDurationS = (data.eval_duration ?? 0) / 1e9
  return {
    wallMs,
    tokPerSec: evalDurationS > 0 ? evalCount / evalDurationS : null,
    content: stripLeakedThinking(data.message?.content ?? '').trim(),
    data,
    messages
  }
}

/**
 * Étape 233 : une étape de computer_use_task telle que nextStep (computerUse.ts) l'envoie au modèle de vision —
 * mêmes consignes, même message, `think: false`, même fenêtre de contexte. La toute première étape d'une tâche.
 */
async function chatPilot(model, testCase, imageBase64) {
  const start = performance.now()
  const messages = [
    // Étape 531 : avec la règle « open_app » que Jaris ajoute toujours (computerUse.ts).
    { role: 'system', content: [PILOT_SYSTEM_PROMPT, PILOT_OPEN_APP_RULE].join('\n\n') },
    { role: 'user', content: buildPilotPrompt(testCase.goal, [], testCase.elements ?? []), images: [imageBase64] }
  ]
  // Étape 531 : la fenêtre de sharedNumCtx (computerUse.ts) ; ni limite ni réflexion fuitée retirée — Jaris ne le fait
  // pas non plus sur ce chemin (streamOllamaChat).
  const data = await postChat({ model, messages, stream: false, think: false, options: { num_ctx: await autoContextFor(model) } })
  return { wallMs: performance.now() - start, content: data.message?.content?.trim() ?? '', data, messages }
}

/**
 * Même appel que generateApp (electron/services/codeGenerator.ts) pour SA première passe (génération) :
 * pas d'outils (`tools` jamais passé, voir la note dans MODELS ci-dessus — c'est tout le point de ce test
 * séparé), `think: 'high'`, num_ctx élargi à 16384 (un fichier HTML complet dépasse largement 4096 tokens).
 * Même repli "sans think" que chat()/chatOnce() ci-dessus si le premier essai échoue.
 */
/**
 * Fenêtre du mode Code (codeGenerator.ts, copies vérifiées par scripts/test-benchmark-code.mjs) : computeCodeNumCtx —
 * la demande + la page attendue (12 000 caractères pour une application nouvelle, +30 %) + 8 192 pour la réflexion,
 * arrondie à 4 096, entre 16 384 et 65 536 (et jamais plus que le modèle n'accepte).
 */
const CODE_NUM_CTX = 16384
const CODE_NUM_CTX_MAX = 65536
const CODE_CHARS_PER_TOKEN = 2.5
const CODE_THINKING_RESERVE_TOKENS = 8192
const CODE_NUM_CTX_GRANULARITY = 4096
const NEW_APP_EXPECTED_CHARS = 12000
export function computeCodeNumCtx(messages, expectedOutputChars, modelMax = null) {
  const promptChars = messages.reduce((total, message) => total + message.content.length, 0)
  const needed =
    Math.ceil(promptChars / CODE_CHARS_PER_TOKEN) +
    Math.ceil((expectedOutputChars * 1.3) / CODE_CHARS_PER_TOKEN) +
    CODE_THINKING_RESERVE_TOKENS
  const rounded = Math.ceil(needed / CODE_NUM_CTX_GRANULARITY) * CODE_NUM_CTX_GRANULARITY
  const ceiling = modelMax && modelMax > 0 ? Math.min(CODE_NUM_CTX_MAX, modelMax) : CODE_NUM_CTX_MAX
  return Math.max(CODE_NUM_CTX, Math.min(rounded, ceiling))
}
const nativeContextCache = new Map()
/** Fenêtre maximale du modèle (comme modelMaxContext de Jaris) ; null si Ollama ne la donne pas. */
async function modelNativeContext(model) {
  if (nativeContextCache.has(model)) return nativeContextCache.get(model)
  let value = null
  try {
    const res = await postJson('/api/show', { model })
    if (res.ok) {
      const info = JSON.parse(res.text).model_info ?? {}
      const arch = info['general.architecture']
      value = arch ? (info[`${arch}.context_length`] ?? null) : null
    }
  } catch {
    value = null
  }
  nativeContextCache.set(model, value)
  return value
}

/**
 * Une étape de génération, comme runModelStep (codeGenerator.ts) : sa fenêtre calculée, réflexion « high », la limite,
 * le second essai sans `think` d'une réponse vide (chatWithOllama) ; la réflexion qui remplit TOUTE la fenêtre sans
 * rien écrire : UN nouvel essai, fenêtre doublée (étapes 528-530). Une page commencée puis coupée est gardée.
 */
async function codeStep(model, messages, think, firstCuts) {
  const native = await modelNativeContext(model)
  const numCtx = computeCodeNumCtx(messages, NEW_APP_EXPECTED_CHARS, native)
  const body = { model, messages, stream: false, ...(think ? { think } : {}), options: { num_ctx: numCtx } }
  const data = await chatLikeJarisData(body)
  if (data.jaris_error !== 'ContextFullError') return data
  const larger = Math.min(numCtx * 2, native ?? CODE_NUM_CTX_MAX, CODE_NUM_CTX_MAX)
  if (larger <= numCtx) return data
  firstCuts.push({ numCtx, eval_count: data.eval_count ?? null, prompt_eval_count: data.prompt_eval_count ?? null })
  return chatLikeJarisData({ ...body, options: { num_ctx: larger } })
}

async function chatCode(model, prompt) {
  const start = performance.now()
  const firstCuts = []
  const messages = [
    { role: 'system', content: CODE_GENERATE_SYSTEM_PROMPT },
    { role: 'user', content: `Application à créer : ${prompt}` }
  ]
  let data = await codeStep(model, messages, 'high', firstCuts)
  let content = stripLeakedThinking(data.message?.content ?? '').trim()
  let wrongLanguageRetry = false
  // Étape 531 : comme generateApp (codeGenerator.ts) — une réponse qui n'est PAS un fichier HTML (Python, texte…) a
  // UNE relance avec la consigne corrective de Jaris, au mot près. Ce n'est pas la relecture/réparation (laissées de
  // côté exprès) : c'est la première écriture elle-même.
  // Une réponse vide ou une fenêtre trop petite, elles, arrêtent Jaris (EmptyReplyError, contextTooSmallError).
  if (!data.jaris_error && !extractHtml(content)) {
    const wrongLanguage = content.match(/```(\w+)/)?.[1]?.toLowerCase()
    wrongLanguageRetry = true
    const retryMessages = [
      ...messages,
      { role: 'assistant', content },
      {
        role: 'user',
        content:
          "Ta réponse n'est PAS un fichier HTML" +
          (wrongLanguage && wrongLanguage !== 'html' ? ` (tu as répondu en ${wrongLanguage})` : '') +
          ". Cette application doit tourner dans un NAVIGATEUR WEB : réponds UNIQUEMENT avec un fichier " +
          "HTML complet (HTML + CSS + JavaScript, tout dans le même fichier), dans un bloc ```html, en " +
          "respectant exactement les mêmes règles que précédemment — jamais dans un autre langage, même " +
          "si ce langage te semblait plus naturel pour cette demande précise."
      }
    ]
    data = await codeStep(model, retryMessages, 'high', firstCuts)
    content = stripLeakedThinking(data.message?.content ?? '').trim()
  }
  const wallMs = performance.now() - start
  const evalCount = data.eval_count ?? 0
  const evalDurationS = (data.eval_duration ?? 0) / 1e9
  return {
    wallMs,
    tokPerSec: evalDurationS > 0 ? evalCount / evalDurationS : null,
    content,
    data,
    think: data.jaris_think ?? false,
    // Écrit avec chaque ligne de code (voir CODE_CTX_RETRY, benchmark-code.mjs).
    ctx: {
      ctxRetry: CODE_CTX_RETRY,
      numCtx: data.jaris_num_ctx ?? null,
      ...(firstCuts.length ? { firstCut: firstCuts[0], firstCuts } : {}),
      ...(wrongLanguageRetry ? { wrongLanguageRetry: true } : {})
    }
  }
}

/** Titre de la section de détail par modèle du fichier de résultats (étape 230), relu à la reprise. */
const CONVERSATION_DETAIL_HEADING = '## Détail de la conversation, modèle par modèle'
/**
 * Étape 232 : tout ce qui s'est passé dans chaque demande complète (appels, arguments, résultats, réponses
 * entières), une ligne JSON par modèle. Sert à rejuger le fichier si un jugement est corrigé plus tard
 * (rejudge, benchmark-scenarios.mjs), sans relancer le test.
 */
const SCENARIO_RAW_HEADING = '## Données brutes des demandes complètes'
/** Étape 232 : le HTML entier de chaque application générée, pour la revérifier sans la régénérer. */
const CODE_RAW_HEADING = '## Données brutes du code'

/** Un texte de réponse sur une seule ligne, coupé à `max` caractères : lisible dans le fichier de résultats. */
function oneLine(text, max = 240) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * Bloc « ### modèle » du fichier de résultats (étape 230) : les questions ratées, avec le nombre de passages
 * ratés et ce que le modèle a fait à la place, puis ses réponses aux questions sans outil.
 */
function formatConversationDetail(model, perModel, detail, repeats = CONVERSATION_REPEATS, intro = [], outro = []) {
  const lines = [`### ${model} — ${perModel.correct}/${perModel.total}`, '', ...intro]
  const missed = detail.filter((d) => d.missed > 0)
  if (!missed.length) lines.push('Aucune question ratée.')
  for (const d of missed) {
    lines.push(
      `- RATÉ ${d.missed}/${d.runs ?? repeats} « ${d.prompt} »${d.expectedTool === undefined ? '' : ` (attendu : ${d.expectedTool ?? 'aucun outil'})`} — obtenu : ${d.got.join(' ; ')}`
    )
  }
  const answered = detail.filter((d) => d.answers.length)
  if (answered.length) {
    lines.push('')
    lines.push('Toutes les réponses (à vérifier toi-même) :')
    for (const d of answered) {
      lines.push(`- « ${d.prompt} »`)
      for (const answer of d.answers) lines.push(`  > ${oneLine(answer, 1500)}`)
    }
  }
  if (outro.length) lines.push('', ...outro)
  lines.push('')
  return lines.join('\n')
}

function fmt(n, digits = 1) {
  return n === null || n === undefined || Number.isNaN(n) ? '—' : n.toFixed(digits)
}

async function main() {
  console.log(`Ollama : ${OLLAMA_HOST}\n`)

  // budgetGb n'est JAMAIS null/illimité, quelle que soit la machine : detectVramGb() ne détecte que les
  // cartes NVIDIA (nvidia-smi) — une machine sans NVIDIA (carte AMD/Intel, GPU intégré, portable sans GPU
  // dédié) est donc TOUJOURS vramGb === null ici. Sans repli, ça désactivait purement et simplement le
  // filtre de taille pour tout le monde dans ce cas — un modèle de 24+ Go aurait été téléchargé en entier
  // sans aucune vérification. Le repli sur la RAM seule couvre ce cas : au pire (vraiment aucun GPU), le
  // modèle tournera de toute façon sur CPU/RAM, donc c'est la bonne limite à vérifier.
  const vramGb = await detectVramGb()
  const ramGb = detectRamGb()
  // Marge différente selon le cas : VRAM_SAFETY_MARGIN_GB (1 Go) suffit pour du contexte/overhead pilote
  // sur une vraie carte GPU, mais le repli "pas de GPU, tout sur RAM/CPU" doit réserver bien plus pour l'OS
  // et les autres logiciels — RAM_SAFETY_MARGIN_GB (16 Go depuis l'étape 119), la même marge que pour
  // RAM_OFFLOAD_MODELS.
  const vramBudgetGb =
    vramGb !== null ? Math.max(0, vramGb - VRAM_SAFETY_MARGIN_GB) : Math.max(0, ramGb - RAM_SAFETY_MARGIN_GB)
  console.log(
    vramGb !== null
      ? `VRAM détectée : ${vramGb.toFixed(1)} Go (budget de test : ${vramBudgetGb.toFixed(1)} Go, marge de ${VRAM_SAFETY_MARGIN_GB} Go pour le contexte/l'OS) — les modèles trop gros pour cette carte seront sautés automatiquement.\n`
      : `Pas de carte NVIDIA détectée : repli sur la RAM seule comme budget (${ramGb.toFixed(1)} Go détectés, ` +
        `budget de test : ${vramBudgetGb.toFixed(1)} Go) — les modèles trop gros seront sautés automatiquement.\n`
  )

  // Budget pour RAM_OFFLOAD_MODELS : VRAM + RAM combinées (pas juste l'une ou l'autre), puisque ces modèles
  // sont conçus pour tourner à cheval sur les deux — mais toujours borné, pour ne pas télécharger des
  // dizaines de Go sur une machine qui n'a de toute façon ni la VRAM ni la RAM pour les faire tourner.
  const ramOffloadBudgetGb = Math.max(0, (vramGb ?? 0) + ramGb - RAM_SAFETY_MARGIN_GB)
  console.log(
    `RAM détectée : ${ramGb.toFixed(1)} Go — budget combiné VRAM+RAM pour les modèles conçus pour déborder ` +
      `sur la RAM (RAM_OFFLOAD_MODELS) : ${ramOffloadBudgetGb.toFixed(1)} Go.\n`
  )

  ollamaVersion = await readOllamaVersion()
  // Étape 233 : la configuration de toute la campagne, en tête des traces.
  trace({
    type: 'campagne',
    ollama: ollamaVersion,
    jaris: process.env.JARIS_APP_VERSION ?? null,
    versions: { conversation: CONVERSATION_TEST_VERSION, demandes: SCENARIO_TEST_VERSION, vision: VISION_TEST_VERSION, code: CODE_TEST_VERSION },
    harness: harnessFingerprint(),
    machine: {
      platform: process.platform,
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model ?? null,
      cpuCount: cpus().length,
      ramGb: Number(ramGb.toFixed(1)),
      vramGb: vramGb === null ? null : Number(vramGb.toFixed(1)),
      gpu: await detectGpuName(),
      // Étape 437 : l'adresse de la machine louée qui a fait ce test (`null` : ce PC). Les durées estimées n'utilisent que
      // les temps mesurés sur la machine qui fera le prochain test (caseTimesFromTraces, hardwareScan.ts).
      rented: MACHINE
    },
    numCtx: CONVERSATION_NUM_CTX,
    simulatedNow: SCENARIO_NOW.toString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    options: { scope: SCOPE, resume: RESUME, deleteAfterTest: DELETE_AFTER_TEST, onlyModels: [...ONLY_MODELS] },
    callTimeoutMs: CALL_TIMEOUT_MS,
    // Les outils EXACTS envoyés aux modèles (questions et demandes), une fois pour toute la campagne : sans eux, une
    // requête enregistrée ne se relisait qu'en retrouvant le code de cette version.
    tools: TOOLS
  })
  let installed
  try {
    installed = await listInstalledModels()
  } catch (err) {
    console.error(`Impossible de joindre Ollama : ${err.message}`)
    process.exit(1)
  }

  // Vérifié une première fois ici pour le pré-filtre/l'estimation ci-dessous, puis RE-vérifié en direct par
  // pullModel() avant chaque téléchargement individuel (voir son commentaire) : contrairement à la VRAM/RAM,
  // l'espace disque diminue au fil du run, un modèle en fin de liste doit voir l'espace VRAIMENT restant.
  await refreshMachineFreeDisk()
  const freeDiskGbAtStart = detectFreeDiskGb()
  console.log(
    freeDiskGbAtStart !== null
      ? `Espace disque libre (dossier des modèles Ollama) : ${freeDiskGbAtStart.toFixed(1)} Go (marge de ${DISK_SAFETY_MARGIN_GB} Go) — revérifié avant CHAQUE téléchargement, pas seulement au démarrage.\n`
      : "Espace disque libre : impossible à détecter sur cette plateforme, ce filtre de sécurité est désactivé (seuls VRAM/RAM sont vérifiés).\n"
  )

  console.log(
    SCOPE === 'all'
      ? 'Périmètre : tous les paliers.\n'
      : `Périmètre : palier "${SCOPE}" seulement (##MODEL_SKIPPED## ci-dessus mis à part, les autres paliers ne sont ni téléchargés ni testés ce run-ci — leurs résultats précédents sont conservés tels quels).\n`
  )

  const verifiedTotal = VERIFIED_MODELS.conversation.size + VERIFIED_MODELS.vision.size + VERIFIED_MODELS.code.size
  if (verifiedTotal) {
    console.log(
      `${verifiedTotal} modèle(s) déjà vérifié(s) (verified-tool-scores.md — ${VERIFIED_MODELS.conversation.size} conversation, ` +
        `${VERIFIED_MODELS.vision.size} vision, ${VERIFIED_MODELS.code.size} code) : ni téléchargés ni testés ce run-ci, leur fiabilité vient du fichier vérifié.\n`
    )
  }

  // Résultats déjà écrits (run précédent, ou sauvegarde incrémentale de CE run avant une interruption — voir
  // persistResults plus bas) : lus ICI, avant de savoir quoi installer/tester, pour pouvoir sauter les
  // modèles déjà faits quand JARIS_RESUME=1 (voir son commentaire plus haut). Même format de parsing que
  // parseLocalBenchmark (hardwareScan.ts) : trois sections "## Conversation/Vision/Code", PAS une seule map
  // par nom de modèle — même correctif que readVerifiedModels un peu plus haut dans ce fichier, ici étendu
  // au fichier JUMEAU (benchmark-results.md) qui l'avait manqué. Repéré directement sur une capture d'écran
  // de Léo : ministral-3:8b (candidat Médium ET Vision) montrait le même "2/3" dans les deux paliers, son
  // vrai score de conversation (sur 6) écrasé par son score vision testé dans le même run. Sans cette
  // séparation, `alreadyDone` sautait aussi À TORT le test de conversation d'un modèle dont seul le test
  // vision avait déjà tourné (et vice versa) : les deux bugs partagent la même cause, corrigés ensemble.
  const existingRows = { conversation: new Map(), vision: new Map(), code: new Map(), scenarios: new Map() }
  const previousDetails = new Map()
  const previousRaw = new Map()
  const previousCodeRaw = new Map()
  try {
    const previous = readFileSync(RESULTS_PATH, 'utf-8')
    let currentTier = null
    for (const line of previous.split('\n')) {
      if (line.startsWith('## ')) {
        const heading = line.slice(3).trim().toLowerCase()
        currentTier = tierOfHeading(heading)
        continue
      }
      if (!currentTier || !line.startsWith('|') || line.includes('---') || line.includes('Modèle')) continue
      const cells = line
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean)
      // Tolère le format v0.15.29 à cinq colonnes ; la dernière mesure a été retirée de l'interface et du
      // choix des modèles, mais les quatre mesures historiques restent valides et sont conservées.
      if (cells.length !== 4 && cells.length !== 5) continue
      const [model, latency, speed, reliability] = cells
      existingRows[currentTier].set(model, { latency, speed, reliability })
    }
    // Étape 163 : des résultats de conversation d'une AUTRE version du test (ou sans version, la toute première
    // analyse) ne valent rien pour celle-ci — oubliés, jamais recopiés dans le nouveau fichier.
    const version = previous.match(/Version du test de conversation : (\d+)/)?.[1]
    if (Number(version) !== CONVERSATION_TEST_VERSION) existingRows.conversation.clear()
    // Étape 232 : même règle pour les demandes complètes.
    const scenarioVersion = previous.match(/Version du test des demandes complètes : (\d+)/)?.[1]
    if (Number(scenarioVersion) !== SCENARIO_TEST_VERSION) existingRows.scenarios.clear()
    if (Number(previous.match(/Version du test de vision : (\d+)/)?.[1]) !== VISION_TEST_VERSION) existingRows.vision.clear()
    if (Number(previous.match(/Version du test de code : (\d+)/)?.[1]) !== CODE_TEST_VERSION) existingRows.code.clear()
    // Étape 230 : le détail par modèle d'un run précédent du MÊME test, gardé pour les modèles qui ne sont pas
    // retestés ce run-ci (reprise après coupure) — sinon le fichier final perdrait le détail des premiers. Les
    // lignes d'un autre test viennent d'être oubliées ci-dessus : leur détail ne sera donc pas gardé non plus.
    {
      const start = previous.indexOf(CONVERSATION_DETAIL_HEADING)
      if (start >= 0) {
        const after = previous.slice(start + CONVERSATION_DETAIL_HEADING.length)
        const end = after.search(/\n## /)
        const section = end >= 0 ? after.slice(0, end) : after
        for (const block of section.split(/\n(?=### )/)) {
          const name = block.match(/^### (.+?) — /)?.[1]
          const visionName = name?.match(/^(.+) \(vision\)$/)?.[1]
          const scenarioName = name?.match(/^(.+) \(demandes\)$/)?.[1]
          const codeName = name?.match(/^(.+) \(code\)$/)?.[1]
          const kept = visionName
            ? existingRows.vision.has(visionName)
            : scenarioName
              ? existingRows.scenarios.has(scenarioName)
              : codeName
                ? existingRows.code.has(codeName)
                : name && existingRows.conversation.has(name)
          if (kept) previousDetails.set(name, `${block.trim()}\n`)
        }
      }
      for (const [heading, tier, target] of [
        [SCENARIO_RAW_HEADING, 'scenarios', previousRaw],
        [CODE_RAW_HEADING, 'code', previousCodeRaw]
      ]) {
        const start = previous.indexOf(heading)
        if (start < 0) continue
        const after = previous.slice(start + heading.length)
        const end = after.search(/\n## /)
        for (const line of (end >= 0 ? after.slice(0, end) : after).split('\n')) {
          const match = line.match(/^- `(.+?)` (\[.*\])$/)
          if (match && existingRows[tier].has(match[1])) target.set(match[1], match[2])
        }
      }
    }
  } catch {
    // Pas de fichier précédent (tout premier run) : rien à conserver, existingRows reste vide.
  }
  // Un ancien fichier (avant ce correctif, sans section "## ") ne matche jamais `currentTier` : ses lignes
  // sont ignorées plutôt que mal réparties — repli sûr, mieux vaut re-tester une fois que réutiliser des
  // scores qu'on ne peut plus garantir corrects.
  // Étape 162 : une ligne de conversation ne compte comme « déjà faite » que si elle vient du test ACTUEL (même
  // nombre de questions) — une ligne de l'ancien test (x/6) est refaite, jamais reprise telle quelle.
  // Étape 164 : vision et code aussi — une mesure INCOMPLÈTE n'est jamais reprise (qwen2.5-coder:32b à « 2/2 » :
  // une des trois générations avait planté, très probablement sur l'ancien délai de 5 minutes de fetch).
  const questionsPerTier = { conversation: CONVERSATION_TOTAL, vision: VISION_TOTAL, code: CODE_TOTAL, scenarios: SCENARIO_TOTAL }
  const madeWithCurrentTest = (tier, row) => row.reliability?.endsWith(`/${questionsPerTier[tier]}`)
  // Étape 164 : une ligne sans AUCUNE réponse (latence « — », toutes les questions en erreur) n'est pas un score :
  // elle est refaite. C'est ce qui bloquait ministral-3:3b, granite4.1:8b et gemma4:26b à 0/17 chez Léo, notés
  // pendant qu'Ollama était injoignable.
  const answeredSomething = (row) => !row.latency?.startsWith('—')
  const alreadyDone = (model, tier) =>
    RESUME && existingRows[tier].has(model) && madeWithCurrentTest(tier, existingRows[tier].get(model)) && answeredSomething(existingRows[tier].get(model))

  // SCOPED_MODELS/SCOPED_VISION_CANDIDATES/SCOPED_CODE_CANDIDATES (pas MODELS/VISION_CANDIDATES/
  // CODE_CANDIDATES directement) : un run ciblé sur un seul palier (SCOPE) ne doit installer/tester QUE ses
  // propres candidats, jamais les autres — la barre de progression (OptionsMenu.tsx) n'a pas besoin de les
  // distinguer, seulement combien reste à installer au total pour CE run.
  // Étape 232 : le test de code a besoin d'un navigateur (Edge, installé avec Windows). Vérifié MAINTENANT, sur une
  // application connue, avant le moindre téléchargement : un souci de navigateur se voit en quelques secondes,
  // jamais après des heures de test.
  // Étape 523 (Léo, 0.78.0 : Inkling 2 Mini bloqué par « le navigateur s'est fermé dès son lancement ») : un
  // navigateur qui ne démarre pas n'arrête plus TOUT — les autres épreuves continuent, le code reste à faire (jamais
  // un faux 0), et la vraie raison est annoncée à l'écran (##CODE_SKIPPED##). Seul le code à faire : arrêt, comme avant.
  const codeWork = SCOPED_CODE_CANDIDATES.map((c) => c.model).filter((m) => !alreadyDone(m, 'code'))
  const otherWork = [
    ...SCOPED_MODELS.filter((m) => !alreadyDone(m, 'conversation')),
    ...SCOPED_SCENARIO_MODELS.filter((m) => !alreadyDone(m, 'scenarios')),
    ...SCOPED_VISION_CANDIDATES.map((c) => c.model).filter((m) => !alreadyDone(m, 'vision'))
  ]
  let codeUnavailable = null
  if (codeWork.length) {
    codeUnavailable = !BROWSER_PATH
      ? 'Microsoft Edge (ou Google Chrome) est introuvable'
      : await checkInBrowser(CODE_TEST_CASES[0], PREFLIGHT_APP).then(
          (r) => (r ? `une application de contrôle n'a pas passé la vérification (${r})` : null),
          // La raison du navigateur elle-même (pas « le test s'arrête », faux ici : les autres épreuves continuent).
          (err) => (err instanceof BrowserDownError && err.cause instanceof Error ? err.cause.message : err.message)
        )
    if (codeUnavailable && !otherWork.length) {
      console.log(`\nTest de code impossible sur ce PC : ${codeUnavailable}. Rien n'a été téléchargé.`)
      process.exit(1)
    }
    if (codeUnavailable) {
      console.log(`##CODE_SKIPPED## ${codeUnavailable}`)
      console.log(`\nTest de code impossible sur ce PC : ${codeUnavailable}. Les autres épreuves continuent ; le code reste à faire.\n`)
    } else {
      console.log(`Navigateur pour le test de code : ${BROWSER_PATH} — vérifié sur une application de contrôle.\n`)
    }
  }
  const allInstallable = [...otherWork, ...(codeUnavailable ? [] : codeWork)]
  if (RESUME) {
    const resumedCount =
      SCOPED_MODELS.filter((m) => alreadyDone(m, 'conversation')).length +
      SCOPED_SCENARIO_MODELS.filter((m) => alreadyDone(m, 'scenarios')).length +
      SCOPED_VISION_CANDIDATES.filter((c) => alreadyDone(c.model, 'vision')).length +
      SCOPED_CODE_CANDIDATES.filter((c) => alreadyDone(c.model, 'code')).length
    if (resumedCount) {
      console.log(
        `Reprise (JARIS_RESUME=1) : ${resumedCount} modèle(s) du périmètre déjà présent(s) dans ${RESULTS_PATH}, ni retéléchargé(s) ni retesté(s).\n`
      )
    }
  }
  // Un modèle à la fois en conversation et en demandes complètes ne doit être téléchargé qu'une fois.
  const missingAll = [...new Set(allInstallable)].filter((m) => !installed.includes(m))

  // Repli budgétaire pour chaque modèle manquant : VRAM+RAM combinées (RAM_OFFLOAD_MODELS) ou VRAM/RAM seule
  // sinon, ET l'espace disque libre — deux contraintes INDÉPENDANTES (un modèle peut tenir en RAM une fois
  // chargé tout en étant impossible à télécharger faute de place sur le disque, et inversement) : le plus
  // petit des deux budgets gagne.
  const budgetFor = (model) => {
    // Étape 162 : TOUS les modèles peuvent déborder sur la RAM pendant le test. Réussir ou non une question
    // ne dépend pas du matériel — seule la durée change. Avant, un modèle un peu plus gros que la carte et
    // absent de RAM_OFFLOAD_MODELS n'était jamais testé (gemma4:12b, 7,6 Go, sur une carte de 8 Go).
    const memBudget = Math.max(vramBudgetGb, ramOffloadBudgetGb)
    const diskBudget = freeDiskGbAtStart !== null ? Math.max(0, freeDiskGbAtStart - DISK_SAFETY_MARGIN_GB) : Infinity
    return Math.min(memBudget, diskBudget)
  }

  // Écarte ICI, avant même de commencer, tout modèle dont on sait déjà (via MODEL_WEIGHT_GB, vérifié plus
  // haut) qu'il ne rentre pas dans le budget de CETTE machine — plutôt que de le laisser dans `missing` et
  // le voir échouer une fois le téléchargement lancé (ModelTooLargeError/DiskFullError, voir pullModel).
  // Deux raisons : 1) évite un aller-retour réseau inutile pour un modèle qu'on sait déjà trop gros ; 2) et
  // surtout, le total pondéré ci-dessous ne doit compter QUE ce que cette machine peut réellement
  // télécharger — sinon une machine "faible" qui ne peut tester que 3-4 modèles se retrouvait avec un total
  // gonflé par le poids de modèles jamais réellement téléchargés, ce qui faussait l'estimation de temps
  // restant. La vérification RÉELLE (manifeste Ollama + espace disque relu en direct, dans pullModel) reste
  // le seul filet de sécurité : ce pré-filtre n'est qu'une estimation pour ne pas tenter l'impossible,
  // jamais un remplacement du vrai contrôle.
  // Étape 312 : modèles que cette version d'Ollama ne sait pas charger — sautés, jamais téléchargés pour rien.
  // `ollamaVersion` : lue plus haut pour l'en-tête des résultats (« inconnue » si Ollama n'a pas répondu).
  const knownOllamaVersion = ollamaVersion && ollamaVersion !== 'inconnue' ? ollamaVersion : null
  const tooNewForOllama = new Set(
    Object.entries(MIN_OLLAMA_VERSION)
      .filter(([, minimum]) => !knownOllamaVersion || isOlderVersion(knownOllamaVersion, minimum))
      .map(([model]) => model)
  )
  const missing = missingAll.filter((m) => modelWeightGb(m) <= budgetFor(m) && !tooNewForOllama.has(m))
  const tooLargeUpfront = missingAll.filter((m) => modelWeightGb(m) > budgetFor(m) && !tooNewForOllama.has(m))
  // Étape 169 : la VRAIE raison d'un modèle sauté, transmise avec ##MODEL_SKIPPED## et écrite dans le fichier de
  // résultats — Léo voyait seulement « sauté (trop gros ou téléchargement impossible) » pour G9v3-3B, un modèle de
  // 1,9 Go qui ne pouvait évidemment pas être trop gros, sans aucun moyen de savoir ce qui avait échoué.
  const skipReasons = new Map()
  // Léo, 05/10/2026 : « aucun modèle ne doit passer à cause d'un petit bug ». Un modèle sauté est noté AUSSI dans le
  // fichier brut, avec sa raison : GLM-4.6V-Flash a été sauté en vision pendant la campagne sans y laisser la moindre
  // ligne. Sans score, il est de toute façon retenté au lancement suivant.
  const reportSkip = (model, phase) => {
    const reason = skipReasons.get(model) ?? 'raison inconnue'
    console.log(`##MODEL_SKIPPED## ${model} ${reason}`)
    trace({ type: 'modèle-sauté', model, phase, reason })
  }
  if (tooLargeUpfront.length) {
    console.log(`${tooLargeUpfront.length} modèle(s) ignoré(s) d'emblée (trop gros pour cette machine) :`)
    for (const m of tooLargeUpfront) {
      const reason = `trop gros pour ce PC (~${modelWeightGb(m).toFixed(1)} Go, ${budgetFor(m).toFixed(1)} Go disponibles)`
      console.log(`  ${m} ignoré : ${reason}`)
      skipReasons.set(m, reason)
      // Lu par le suivi en direct (UnscoredModelsTest.tsx) : ce modèle ne sera jamais testé ce run-ci.
      reportSkip(m, 'avant le test')
    }
    console.log('')
  }

  for (const m of new Set(allInstallable)) {
    if (!tooNewForOllama.has(m)) continue
    const installedVersion = knownOllamaVersion ?? 'version inconnue'
    skipReasons.set(m, `il faut Ollama ${MIN_OLLAMA_VERSION[m]} ou plus récent pour le charger (installé : ${installedVersion})`)
    reportSkip(m, 'avant le test')
  }
  // Un modèle déjà téléchargé mais que cette version d'Ollama ne charge pas n'est pas testé non plus.
  const runnable = (m) => !tooNewForOllama.has(m) && (installed.includes(m) || missing.includes(m))
  const toRun = SCOPED_MODELS.filter((m) => !alreadyDone(m, 'conversation') && runnable(m))
  const scenarioToRun = SCOPED_SCENARIO_MODELS.filter((m) => !alreadyDone(m, 'scenarios') && runnable(m))
  // Les deux épreuves de conversation se jouent à la suite pour un même modèle, chargé une seule fois.
  const conversationPhase = CONVERSATION_SCOPE.filter((m) => toRun.includes(m) || scenarioToRun.includes(m))
  const visionToRun = SCOPED_VISION_CANDIDATES.map((c) => c.model).filter((m) => !alreadyDone(m, 'vision') && runnable(m))
  const codeToRun = codeUnavailable ? [] : SCOPED_CODE_CANDIDATES.map((c) => c.model).filter((m) => !alreadyDone(m, 'code') && runnable(m))
  // Étape 453 : plusieurs modèles en même temps sur une machine louée assez grande (voir testSlotsFor).
  const TEST_SLOTS = testSlotsFor(vramGb)
  serializeLoads = TEST_SLOTS > 1
  // Lu par le suivi en direct (UnscoredModelsTest.tsx) : les modèles en cours de test en ce moment.
  const testSlots = createTestSlots((vramGb ?? 0) - TEST_SLOT_RESERVE_GB, TEST_SLOTS, (models) => console.log(`##TESTING_NOW## ${models.join(' ')}`.trimEnd()))
  // Un modèle à la fois par épreuve, dans l'ordre des épreuves : les téléchargements suivent le même ordre.
  const jobOrder = [...new Set([...conversationPhase, ...visionToRun, ...codeToRun])]
  if (TEST_SLOTS > 1) {
    missing.sort((a, b) => (jobOrder.indexOf(a) + 1 || Infinity) - (jobOrder.indexOf(b) + 1 || Infinity))
    console.log(`Machine louée : jusqu'à ${TEST_SLOTS} modèles testés en même temps (${Math.round(vramGb)} Go de cartes graphiques).\n`)
  }
  /**
   * Léo, 05/10/2026 : « à la fin, refaire les tests qui n'ont pas marché… on teste tout ». Seulement les cas arrêtés
   * par le délai maximal (ou non joués après 3 délais de suite) — demandes complètes, vision ET code : une panne de
   * TEMPS, pas une mauvaise réponse. Bon reste bon, faux reste faux : rejouer un raté jusqu'à ce qu'il passe
   * fausserait le score. Rejoués à l'identique (même demande, même graine, même variante, même image), avec un délai
   * porté à REPLAY_CALL_TIMEOUT_MS ; leur nouvelle ligne (`replay: true`) dans les traces remplace l'ancienne pour le
   * score. Jaris lance toujours le test en reprise (JARIS_RESUME) : le rejeu se fait donc tout seul à la fin du test,
   * et à chaque nouveau clic tant qu'il reste un cas en délai.
   */
  /**
   * Étape 315 : les cas encore à refaire (voir replayTimedOut), lus dans les traces. Sert aussi à NE PAS supprimer un
   * modèle qui en a encore : le 15/10/2026, K2 Horizon 7B a été supprimé juste après son épreuve de code, puis ses 3
   * cas à refaire ont reçu « model not found » — et ont été notés comme rejoués.
   */
  function pendingCases() {
    // La DERNIÈRE ligne de chaque cas, et seulement du test actuel : un cas déjà rejoué (ou refait) n'est plus en délai.
    const latest = new Map()
    let versions = null
    const tracesText = existsSync(TRACES_PATH) ? readFileSync(TRACES_PATH, 'utf8') : ''
    for (const line of tracesText.split('\n')) {
      if (!line.trim()) continue
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (row.type === 'campagne') versions = row.versions
      else if (row.type === 'demande' && versions?.demandes === SCENARIO_TEST_VERSION) latest.set(`demande|${row.model}|${row.id}|${row.pass}`, row)
      else if (row.type === 'vision' && versions?.vision === VISION_TEST_VERSION) latest.set(`vision|${row.model}|${row.kind}|${row.file}|${row.id}|${row.pass}`, row)
      else if (row.type === 'code' && versions?.code === CODE_TEST_VERSION) latest.set(`code|${row.model}|${row.id}`, row)
    }
    // Étape 244 : un cas à refaire l'est même quand le score du modèle est déjà recopié dans verified-tool-scores.md
    // (sinon les 67 demandes de l'étape 242 n'étaient jamais rejouées : leurs modèles avaient déjà un score sur 48).
    // Étape 317 : pour la vision et le code aussi — SCOPED_VISION/CODE_CANDIDATES écartent les modèles déjà notés, et
    // les 2 applis à refaire de K2 Horizon 7B (score de code provisoire recopié) n'étaient jamais rejouées.
    const inScope = (row) =>
      row.type === 'demande'
        ? CONVERSATION_SCOPE.includes(row.model) && inOnlyModels(row.model)
        : row.type === 'vision'
          ? (SCOPE === 'all' || SCOPE === 'vision') && VISION_CANDIDATES.some((c) => c.model === row.model) && inOnlyModels(row.model)
          : (SCOPE === 'all' || SCOPE === 'code') && CODE_TEST_CANDIDATES.some((c) => c.model === row.model) && inOnlyModels(row.model)
    // Étape 468 : CODE_TEST_CANDIDATES (tous les modèles, étape 466), pas l'ancienne liste CODE_CANDIDATES — sinon les
    // cas à refaire des modèles ajoutés au test de code n'étaient jamais rejoués : « Test terminé » tout de suite.
    // Léo, 05/10/2026 : on refait aussi un cas qui a PLANTÉ (« erreur : … » : appel d'outil illisible pour Ollama, moteur
    // tombé…), pas seulement un délai dépassé. Une seule fois : s'il replante au rejeu, à l'identique, c'est bien le
    // modèle, et son erreur reste comptée fausse. Un délai dépassé, lui, est retenté à chaque lancement.
    // Étape 315 : sauf « model not found » — le modèle n'a jamais répondu (supprimé, ou illisible par Ollama), ce
    // n'est pas SON erreur : le cas reste à faire, même après un rejeu.
    const crashed = (r) => /^erreur/.test(r.reason ?? '') && (!r.replay || MODEL_NOT_FOUND.test(r.reason))
    // Étape 242 : une demande où « regarder l'écran » en pleine tâche avait arrêté Jaris (avant le correctif) est
    // refaite aussi : avec Jaris corrigé, le modèle aurait continué. Une fois refaite, elle n'a plus cette forme.
    // Étape 402 : aussi les demandes coupées par l'ancienne limite de 10 allers-retours.
    const lookStopped = (r) => r.type === 'demande' && (lookStoppedTask(r) || roundsStoppedTask(r))
    // Étape 528 : les applications coupées (fenêtre pleine) avant le nouvel essai de Jaris — y compris celles qui ne
    // sont pas dans ces traces (anciennes campagnes, hors des données de la version Store) : refaites une fois.
    for (const [model, id] of CODE_CASES_TO_REDO) {
      if (!latest.has(`code|${model}|${id}`)) latest.set(`code|${model}|${id}`, { type: 'code', model, id, ok: false, reason: 'à refaire : réponse coupée avant le nouvel essai de Jaris' })
    }
    return [...latest.values()].filter((r) => (r.timeout || crashed(r) || lookStopped(r) || codeCutToRedo(r)) && inScope(r))
  }

  /** Modèles gardés après leur dernière épreuve parce qu'ils ont encore des cas à refaire : supprimés après le rejeu. */
  const releaseAfterReplay = new Set()

  async function replayTimedOut() {
    if (!RESUME) return 0
    const todo = pendingCases()
    if (!todo.length) return 0
    // La liste lue au démarrage ne sait pas qu'un modèle a été supprimé depuis : on redemande à Ollama.
    const installedNow = await listInstalledModels().catch(() => installed)
    const looks = todo.filter((r) => r.type === 'demande' && lookStoppedTask(r)).length
    if (looks) console.log(`\n${looks} demande(s) arrêtée(s) par « regarder l'écran » en pleine tâche (avant le correctif de Jaris) : refaites.`)
    console.log(`\n${todo.length} test(s) arrêté(s) par le délai maximal, par une erreur, ou à refaire : rejoués à l'identique, délai porté à ${Math.round(REPLAY_CALL_TIMEOUT_MS / 60_000)} min.`)
    console.log('Leur nouveau résultat est écrit dans le fichier brut (traces) ; le tableau de résultats, lui, n\'est pas recalculé.')
    callTimeoutMs = REPLAY_CALL_TIMEOUT_MS
    try {
      for (const model of [...new Set(todo.map((r) => r.model))]) {
        const records = todo.filter((r) => r.model === model)
        // Une application déjà écrite dont seule la VÉRIFICATION a planté se revérifie sans le modèle : le
        // retélécharger (20 Go pour qwen2.5-coder:32b) ne servait à rien (constaté au rejeu du 05/10/2026).
        const needsModel = records.some((r) => !(r.type === 'code' && r.html && !r.timeout))
        const downloadedHere = needsModel && !installedNow.includes(model)
        if (downloadedHere) {
          try {
            await pullModel(model, budgetFor(model), { reservedGb: 0 }, () => {})
          } catch (err) {
            console.log(`  ${model} : téléchargement impossible (${err.message}), ses tests ne sont pas rejoués.`)
            continue
          }
        }
        console.log(`\n=== ${model} (tests rejoués) ===`)
        // Suivi en direct de Jaris (UnscoredModelsTest.tsx) : sans ces lignes, l'écran restait figé pendant tout le
        // rejeu alors que le test avançait (Léo, 05/10/2026 : « ça met fini » pour un seul modèle sur huit).
        console.log(`##MODEL_TESTING## ${model}`)
        const thinkModes = new Set()
        // Garde-fou : un modèle qui ne répond toujours pas en 2 h, 3 fois de suite, est vraiment bloqué — sans ça, ses
        // dizaines de cas « non joués » coûteraient 2 h chacun. Ses cas restants gardent leur ligne « délai dépassé ».
        let streak = 0
        let replayed = 0
        for (const record of records) {
          if (streak >= MAX_TIMEOUT_STREAK) {
            console.log(`  ${record.type} « ${record.id ?? record.file} » non rejoué : ${MAX_TIMEOUT_STREAK} délais de suite au rejeu.`)
            continue
          }
          const timedOut = await replayOne(record, thinkModes)
          streak = timedOut ? streak + 1 : 0
          replayed++
        }
        console.log(`##REPLAY_DONE## ${model} ${replayed}`)
        if ((downloadedHere && DELETE_AFTER_TEST) || releaseAfterReplay.has(model)) await deleteModelViaApi(model).catch(() => {})
      }
    } finally {
      callTimeoutMs = CALL_TIMEOUT_MS
    }
    return todo.length
  }

  /** Rejoue UN cas arrêté par le délai et écrit sa nouvelle ligne. Renvoie true si le délai est encore dépassé. */
  let replayPilotTargets = null
  async function replayOne(record, thinkModes) {
    const model = record.model
    const sha = (base64) => createHash('sha256').update(base64).digest('hex').slice(0, 16)
    if (record.type === 'demande') {
      const scenario = SCENARIOS.find((sc) => sc.id === record.id)
      if (!scenario) return false
      const where = { model, id: record.id, pass: record.pass, variant: record.variant, seed: record.seed, replay: true }
      const onEvent = ({ kind, messages, ...event }) => trace({ type: `demande-${kind}`, ...where, ...event, ...(messages ? { messages: compactMessages(messages) } : {}) })
      beginLine(`  [${record.pass}/2] demande « ${record.id} » (rejouée) ... `)
      try {
        const run = await runScenario(scenario, (messages, opts) => chatScenario(model, messages, record.seed, thinkModes, opts), { variant: record.variant, onEvent })
        trace({
          type: 'demande',
          ...where,
          family: scenario.family,
          ok: run.ok,
          reason: run.reason,
          ms: Math.round(run.wallMs),
          turns: run.turns.map((turn) => ({ ...turn, messages: compactMessages(turn.messages) })),
          modelCalls: run.modelCalls,
          calls: run.calls,
          finalState: run.finalState
        })
        console.log(`${run.ok ? 'OK' : `RATÉ (${run.reason})`} — ${fmt(run.wallMs / 1000)} s`)
        return false
      } catch (err) {
        if (err instanceof OllamaDownError) throw err
        const partial = err.partial
        trace({
          type: 'demande',
          ...where,
          family: scenario.family,
          ok: false,
          reason: `erreur : ${err.message}`,
          timeout: err instanceof CallTimeoutError,
          ...(partial
            ? { ms: Math.round(partial.wallMs), turns: partial.turns.map((turn) => ({ ...turn, messages: compactMessages(turn.messages) })), modelCalls: partial.modelCalls, calls: partial.calls, finalState: partial.finalState }
            : {})
        })
        console.log(`ERREUR (${err.message})`)
        return err instanceof CallTimeoutError
      }
    }
    if (record.type === 'vision') {
      const c = (record.kind === 'lecture' ? VISION_TEST_CASES : VISION_PILOT_CASES).find((x) => x.file === record.file && (x.id ?? null) === (record.id ?? null))
      if (!c) return false
      const where = { type: 'vision', model, kind: record.kind, file: c.file, id: c.id ?? null, pass: record.pass, replay: true }
      const label = record.kind === 'lecture' ? c.prompt : `visée : ${c.goal}`
      beginLine(`  [${record.pass}] vision « ${label.slice(0, 40)} » (rejouée) ... `)
      try {
        const image = loadVisionImage(c)
        const r = record.kind === 'lecture' ? await chatVision(model, c.prompt, image) : await chatPilot(model, c, image)
        replayPilotTargets ??= loadPilotTargets()
        const verdict = record.kind === 'lecture' ? (isCorrectVisionAnswer(c, r.content) ? null : 'réponse fausse') : judgePilotStep(c, r.content, replayPilotTargets)
        const reason = verdict === null ? null : verdict + cutNote(r.data)
        trace({
          ...where,
          ok: reason === null,
          reason,
          ms: Math.round(r.wallMs),
          prompt: record.kind === 'lecture' ? c.prompt : c.goal,
          image: sha(image),
          messages: r.messages.map((m) => (m.images ? { ...m, images: [sha(m.images[0])] } : m.role === 'system' ? { role: 'system', ref: textRef(m.content) } : m)),
          response: r.data.message ?? null,
          meta: ollamaMeta(r.data)
        })
        console.log(`${reason === null ? 'OK' : 'RATÉ'} (réponse: "${r.content.slice(0, 60)}")`)
        return false
      } catch (err) {
        if (err instanceof OllamaDownError) throw err
        trace({ ...where, ok: false, reason: `erreur : ${err.message}`, timeout: err instanceof CallTimeoutError })
        console.log(`ERREUR (${err.message})`)
        return err instanceof CallTimeoutError
      }
    }
    const testCase = CODE_TEST_CASES.find((c) => c.id === record.id)
    if (!testCase) return false
    // Le modèle avait bien écrit son application, c'est la VÉRIFICATION qui a planté (bug du test, ex. « reading
    // 'map' » sur une ligne de liste sans balise, campagne de Léo du 05/10/2026) : on revérifie CE code-là. Le
    // regénérer donnerait une autre application — ce ne serait plus le même test.
    // Étape 528 : sauf une application COUPÉE (fenêtre pleine) : elle se régénère, avec le nouvel essai de Jaris.
    if (record.html && !record.timeout && !codeCutToRedo(record)) {
      beginLine(`  code « ${testCase.id} » (revérifié, même code) ... `)
      const steps = []
      const { type: _type, ok: _ok, reason: _reason, steps: _steps, ...kept } = record
      try {
        const verdict = await checkInBrowser(testCase, record.html, steps)
        const reason = verdict === null ? null : verdict
        trace({ ...kept, type: 'code', ok: reason === null, reason, issues: validateGeneratedHtml(record.html), steps, previewCsp: PREVIEW_CSP_FOR_TEST, replay: true, recheck: true })
        console.log(reason === null ? 'OK' : `RATÉ (${reason})`)
      } catch (err) {
        if (err instanceof BrowserDownError) throw err
        trace({ ...kept, type: 'code', ok: false, reason: `erreur : ${err.message}`, steps, replay: true, recheck: true })
        console.log(`ERREUR (${err.message})`)
      }
      return false
    }
    beginLine(`  code « ${testCase.id} » (rejoué) ... `)
    const steps = []
    let r = null
    let html = null
    try {
      r = await chatCode(model, testCase.prompt)
      html = extractHtml(r.content)
      const base = {
        model,
        id: testCase.id,
        ms: Math.round(r.wallMs),
        think: r.think,
        prompt: testCase.prompt,
        systemRef: textRef(CODE_GENERATE_SYSTEM_PROMPT),
        response: r.data.message ?? null,
        meta: ollamaMeta(r.data),
        html,
        replay: true,
        ...r.ctx
      }
      // Écrite AVANT le navigateur, comme pendant la campagne : une génération ne se refait jamais à l'identique.
      trace({ type: 'code-generation', ...base })
      const issues = html ? validateGeneratedHtml(html) : []
      const verdict = html ? await checkInBrowser(testCase, html, steps) : 'pas de code HTML exploitable dans la réponse'
      const reason = verdict === null ? null : verdict + cutNote(r.data)
      trace({ type: 'code', ...base, ok: reason === null, reason, issues, steps, previewCsp: PREVIEW_CSP_FOR_TEST })
      console.log(`${reason === null ? 'OK' : `RATÉ (${reason})`} — ${fmt(r.wallMs / 1000)} s`)
      return false
    } catch (err) {
      if (err instanceof OllamaDownError || err instanceof BrowserDownError) throw err
      trace({
        type: 'code',
        model,
        id: testCase.id,
        ok: false,
        reason: `erreur : ${err.message}`,
        timeout: err instanceof CallTimeoutError,
        steps,
        replay: true,
        ctxRetry: CODE_CTX_RETRY,
        ...(r ? { ms: Math.round(r.wallMs), think: r.think, prompt: testCase.prompt, response: r.data.message ?? null, meta: ollamaMeta(r.data), html, ...r.ctx } : {})
      })
      console.log(`ERREUR (${err.message})`)
      return err instanceof CallTimeoutError
    }
  }

  if (!conversationPhase.length && !visionToRun.length && !codeToRun.length) {
    const replayed = await replayTimedOut()
    console.log(replayed ? 'Tests rejoués : rien d\'autre à tester.' : 'Aucun des modèles à tester n\'a pu être installé.')
    return
  }

  // Poids total de TOUT le travail de cette analyse (Go à télécharger + poids de test, même unité que
  // MODEL_WEIGHT_GB), un seul total désormais — pas "phase 1 puis phase 2" : téléchargement et test tournent
  // maintenant EN MÊME TEMPS (voir pullConcurrencyFor), il n'y a plus de frontière nette entre les deux à
  // afficher séparément. Toujours pondéré par la vraie taille de chaque modèle (pas un simple compte) : un
  // modèle de 24 Go pèse 24x plus dans ce total qu'un modèle de 1 Go, aussi bien à télécharger qu'à tester
  // (plus lent à chaque réponse) — voir le commentaire de MODEL_WEIGHT_GB.
  const testWeightOf = (model) => modelWeightGb(model)
  const totalPullWeight = missing.reduce((sum, m) => sum + modelWeightGb(m), 0)
  const totalTestWeight =
    toRun.reduce((sum, m) => sum + testWeightOf(m) * CONVERSATION_TOTAL, 0) +
    scenarioToRun.reduce((sum, m) => sum + testWeightOf(m) * SCENARIO_TOTAL * SCENARIO_WEIGHT, 0) +
    visionToRun.reduce((sum, m) => sum + testWeightOf(m) * VISION_TOTAL, 0) +
    codeToRun.reduce((sum, m) => sum + testWeightOf(m) * CODE_TEST_CASES.length * CODE_WEIGHT, 0)
  const totalWeight = totalPullWeight + totalTestWeight || 1
  let weightDone = 0
  const emitProgress = () => console.log(`##PROGRESS## ${weightDone.toFixed(2)} ${totalWeight.toFixed(2)}`)
  emitProgress()

  // Espace disque SERRÉ pour ce run : pas assez de marge pour garder TOUT ce qui va être téléchargé installé
  // en même temps jusqu'à la toute fin (le fonctionnement habituel, le plus simple — voir cleanupUnselectedModels
  // dans benchmarkRunner.ts, qui fait le ménage une fois le gagnant de chaque palier connu). Dans ce cas,
  // deux ajustements : téléchargements strictement l'un après l'autre (pas 2 à la fois, pour ne jamais avoir
  // 2 gros modèles "en trop" sur le disque en même temps) et suppression d'un modèle dès la fin de son dernier
  // test (voir releaseAfterLastTest plus bas) — plutôt que d'attendre la fin du run pendant laquelle TOUS les
  // modèles testés jusqu'ici restent installés simultanément. `null` (espace
  // disque non détectable) retombe sur le comportement généreux habituel : impossible de juger la marge sans
  // pouvoir la mesurer.
  const tightDiskMode = freeDiskGbAtStart !== null && freeDiskGbAtStart - DISK_SAFETY_MARGIN_GB < totalPullWeight
  // Étape 453 : sur la machine louée, les téléchargements continuent même si le disque est juste — ils attendent leur
  // tour (waitForDiskRoom) au lieu de passer un par un.
  const effectiveConcurrency = tightDiskMode && TEST_SLOTS <= 1 ? 1 : pullConcurrencyFor(ramGb)
  if (tightDiskMode && TEST_SLOTS > 1) {
    console.log(
      `Espace disque limité (${(freeDiskGbAtStart - DISK_SAFETY_MARGIN_GB).toFixed(1)} Go de marge pour ${totalPullWeight.toFixed(1)} Go à télécharger) : chaque modèle est supprimé après son test, et les téléchargements suivants attendent la place libérée.\n`
    )
  } else if (tightDiskMode) {
    console.log(
      `Espace disque limité (${(freeDiskGbAtStart - DISK_SAFETY_MARGIN_GB).toFixed(1)} Go de marge pour ${totalPullWeight.toFixed(1)} Go à télécharger) : téléchargement d'un seul modèle à la fois, et suppression immédiate des candidats déjà dépassés par un meilleur (au lieu d'attendre la fin du run).\n`
    )
  }

  // Ne JAMAIS supprimer, même en mode disque serré, un modèle que l'utilisateur avait DÉJÀ installé avant ce
  // run (`installed` n'est plus modifié après cette capture initiale, voir plus haut) — seuls les modèles que
  // CE run a lui-même téléchargés sont candidats à une suppression anticipée.
  // Étape 230 : registre des modèles que le test a téléchargés LUI-MÊME, gardé à côté du fichier de résultats.
  // Sans lui, un test coupé (Jaris fermé, PC éteint) juste après un téléchargement laissait ce modèle sur le
  // disque, et la reprise le prenait ensuite pour un modèle installé par Léo : jamais supprimé (jusqu'à 25 Go).
  // Étape 437 : la machine louée a SON registre (nom fixe, qui suit « Déplacer »), avec son adresse dedans — sinon un test
  // sur la machine effaçait des modèles de CE PC (ou l'inverse) en les prenant pour « téléchargés par le test ». Le
  // registre d'une autre machine (rendue depuis) ne vaut rien pour celle-ci : ignoré.
  const ledgerPath = `${RESULTS_PATH}.telecharges.json`
  const machineLedgerPath = `${RESULTS_PATH}.telecharges-machine.json`
  const readLedger = () => {
    try {
      if (!MACHINE) return new Set(JSON.parse(readFileSync(ledgerPath, 'utf-8')))
      const saved = JSON.parse(readFileSync(machineLedgerPath, 'utf-8'))
      return new Set(saved?.machine === MACHINE && Array.isArray(saved.models) ? saved.models : [])
    } catch {
      return new Set()
    }
  }
  const downloadedByTest = DELETE_AFTER_TEST ? readLedger() : new Set()
  const saveLedger = () => {
    if (!DELETE_AFTER_TEST) return
    if (MACHINE) writeFileSync(machineLedgerPath, JSON.stringify({ machine: MACHINE, models: [...downloadedByTest] }), 'utf-8')
    else writeFileSync(ledgerPath, JSON.stringify([...downloadedByTest]), 'utf-8')
  }
  const initiallyInstalledSet = new Set(installed.filter((m) => !downloadedByTest.has(m)))
  // Un modèle téléchargé par un run précédent, dont tous les tests sont déjà faits (repris) : supprimé tout de suite.
  for (const model of [...downloadedByTest]) {
    const stillToTest = conversationPhase.includes(model) || visionToRun.includes(model) || codeToRun.includes(model)
    if (stillToTest) continue
    if (installed.includes(model)) {
      try {
        await deleteModelViaApi(model)
        console.log(`  ${model} : supprimé (téléchargé par un test précédent, déjà testé)`)
      } catch (err) {
        console.log(`  ${model} : échec de la suppression (${err.message}), ignoré`)
        continue
      }
    }
    downloadedByTest.delete(model)
  }
  saveLedger()

  // Espace disque serré (étape 162) : un modèle téléchargé par CE run est supprimé dès la fin de son DERNIER
  // test (conversation, puis vision, puis code). L'ancien tri par « champion de palier » n'a plus de sens depuis
  // que chaque rôle choisit dans tous les modèles (étape 160) ; Jaris retélécharge ensuite, à la fin de
  // l'analyse, les modèles qu'il a choisis (« Retester la configuration »).
  const lastPhaseOf = (model) => (codeToRun.includes(model) ? 'code' : visionToRun.includes(model) ? 'vision' : 'conversation')
  async function releaseAfterLastTest(model, phase) {
    if (!(tightDiskMode || DELETE_AFTER_TEST) || initiallyInstalledSet.has(model) || lastPhaseOf(model) !== phase) return
    if (RESUME && pendingCases().some((r) => r.model === model)) {
      releaseAfterReplay.add(model)
      console.log(`  ${model} : gardé jusqu'au rejeu de ses tests à refaire, supprimé ensuite`)
      return
    }
    try {
      await deleteModelViaApi(model)
      downloadedByTest.delete(model)
      saveLedger()
      console.log(`  ${model} : supprimé après son test${tightDiskMode ? ' (espace disque limité)' : ''}`)
    } catch (err) {
      console.log(`  ${model} : échec de la suppression après test (${err.message}), ignoré`)
    }
  }

  // File de téléchargement en tâche de fond, effectiveConcurrency modèles à la fois : dès que main() atteint
  // ce point, les téléchargements manquants démarrent pendant que les boucles de test plus bas commencent déjà
  // sur les modèles DÉJÀ installés — au lieu d'attendre que tout soit téléchargé avant de tester quoi que ce
  // soit (l'ancien fonctionnement, qui laissait le réseau inactif pendant les tests et le GPU inactif pendant
  // les téléchargements).
  const diskCtx = { reservedGb: 0 }
  const pullOutcomes = new Map() // model -> Promise<boolean> (true = installé avec succès, prêt à tester)
  let pullCursor = 0
  let pullsDone = 0

  /**
   * Étape 453 : plusieurs modèles testés en même temps, et les téléchargements le plus loin possible devant. Un
   * téléchargement qui ne tient pas encore sur le disque attend qu'un modèle testé soit supprimé, au lieu d'échouer
   * (le modèle aurait été sauté). Chacun son tour, dans l'ordre des tests : un petit modèle ne passe jamais devant un
   * gros qui attend (sinon le gros attendrait la place prise par des modèles qu'aucun test ne peut encore libérer).
   * Rien ne pourra libérer de place (aucun test en cours, aucun autre téléchargement) : il part quand même, et le
   * contrôle de pullModel dit pourquoi il ne tient pas (DiskFullError).
   */
  const diskQueue = []
  let pullsInFlight = 0
  // Étape 531 : téléchargés, pas encore en test — leur test (puis leur suppression) libérera de la place. Sans eux, le
  // court instant entre la fin d'un téléchargement et le début de son test passait pour « rien ne peut libérer de
  // place » : le téléchargement suivant partait sur un disque trop juste (test de l'étape 453, vu sur la CI Windows).
  const awaitingTest = new Set()
  // Étape 531 : la place des téléchargements partis mais dont Ollama n'a pas encore donné la taille (pullModel ne réserve
  // qu'à ce moment-là) — comptée dès le départ, sinon un second téléchargement se glissait dans cet intervalle.
  let startedPullsGb = 0
  async function waitForDiskRoom(model) {
    const ticket = {}
    diskQueue.push(ticket)
    try {
      for (;;) {
        if (diskQueue[0] === ticket) {
          await refreshMachineFreeDisk()
          const free = detectFreeDiskGb()
          if (free === null || free - Math.max(diskCtx.reservedGb, startedPullsGb) - DISK_SAFETY_MARGIN_GB >= modelWeightGb(model)) return
          if (testSlots.running() === 0 && pullsInFlight === 0 && awaitingTest.size === 0) return
        }
        await new Promise((resolve) => setTimeout(resolve, DISK_WAIT_POLL_MS))
      }
    } finally {
      diskQueue.splice(diskQueue.indexOf(ticket), 1)
    }
  }

  async function runOnePull(model) {
    if (TEST_SLOTS > 1) await waitForDiskRoom(model)
    pullsInFlight++
    const weight = modelWeightGb(model)
    startedPullsGb += weight
    console.log(`##PULL_MODEL_PROGRESS## ${model} 0`)
    // Noté AVANT le téléchargement : coupé en plein milieu, le modèle reste à la charge du test.
    downloadedByTest.add(model)
    saveLedger()
    let ok = true
    try {
      await pullModel(model, budgetFor(model), diskCtx, (bucket) => {
        // Crédit PARTIEL en cours de téléchargement (pas juste à la fin) : sans ça, un seul gros modèle en
        // téléchargement ferait stagner la barre globale plusieurs minutes malgré une vraie progression.
        console.log(`##PROGRESS## ${(weightDone + (weight * bucket) / 100).toFixed(2)} ${totalWeight.toFixed(2)}`)
      })
    } catch (err) {
      ok = false
      skipReasons.set(model, `téléchargement impossible : ${err.message}`)
      if (err instanceof ModelTooLargeError || err instanceof DiskFullError) {
        console.log(`  ${model} ignoré : ${err.message}`)
      } else {
        console.log(`  Échec de l'installation de ${model} : ${err.message} (ignoré pour ce run)`)
      }
    }
    if (ok) awaitingTest.add(model)
    startedPullsGb -= weight
    pullsInFlight--
    weightDone += weight
    pullsDone++
    // "N/M modèles téléchargés" reste utile en lecture humaine à côté de la barre pondérée (OptionsMenu.tsx).
    console.log(`##PULL_PROGRESS## ${pullsDone} ${missing.length}`)
    emitProgress()
    return ok
  }

  async function pullWorker() {
    while (pullCursor < missing.length) {
      const model = missing[pullCursor++]
      // Peut déjà avoir été pris en charge par le filet de secours d'ensureReady ci-dessous (si une boucle
      // de test a rattrapé la file, ex: plusieurs modèles déjà installés testés très vite d'affilée) : ne
      // JAMAIS relancer un second téléchargement pour le même modèle.
      if (pullOutcomes.has(model)) continue
      const promise = runOnePull(model)
      pullOutcomes.set(model, promise)
      await promise
    }
  }

  const pullWorkers = missing.length ? Array.from({ length: Math.min(effectiveConcurrency, missing.length) }, () => pullWorker()) : []
  if (missing.length) {
    console.log(
      `${missing.length} modèle(s) manquant(s) à installer (jusqu'à ${effectiveConcurrency} en parallèle, en tâche de fond pendant les tests) :\n`
    )
  }

  /** Attend qu'un modèle soit prêt à être testé (déjà installé, ou en cours/à faire dans la file de pull). */
  async function ensureReady(model) {
    if (installed.includes(model)) return true
    if (!pullOutcomes.has(model)) {
      // Filet de secours : ne devrait arriver que si une boucle de test rattrape la file de téléchargement
      // (plusieurs modèles déjà installés testés très vite, pendant que les 2 workers sont encore sur les
      // tout premiers éléments de `missing`) — télécharge directement plutôt que d'attendre une file qui n'a
      // pas encore atteint ce modèle.
      pullOutcomes.set(model, runOnePull(model))
    }
    return pullOutcomes.get(model)
  }

  const results = []
  const errors = []
  // Détail par modèle (étape 230) : d'abord celui des modèles repris d'un run précédent, remplacé au fur et à
  // mesure par celui des modèles testés ce run-ci.
  const conversationDetails = new Map(previousDetails)
  const scenarioRaw = new Map(previousRaw)
  const codeRaw = new Map(previousCodeRaw)
  let testsDone = 0
  const testsTotal =
    toRun.length * CONVERSATION_TOTAL +
    scenarioToRun.length * SCENARIO_TOTAL +
    visionToRun.length * VISION_TOTAL +
    codeToRun.length * CODE_TOTAL
  // Remonté avant les boucles de test (pas défini seulement à l'écriture des résultats comme avant) :
  // utilisée pendant le run, pas seulement à la toute fin.
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null)

  /**
   * Écrit RESULTS_PATH avec l'état ACTUEL de `results` — appelée après CHAQUE modèle terminé (##MODEL_DONE##
   * plus bas), pas seulement une fois tout le run fini comme avant : un run qui s'interrompt en cours (PC
   * éteint, process tué) ne perd plus que le modèle en cours de test, jamais les modèles déjà terminés. Ce
   * fichier réécrit à chaque fois est justement ce que JARIS_RESUME=1 relit ensuite pour sauter ce qui est
   * déjà fait (voir son commentaire plus haut) — la reprise dépend directement de cette sauvegarde
   * incrémentale, sans elle il n'y aurait rien de plus récent que le tout dernier run complet à reprendre.
   */
  function persistResults() {
    // Trois sections séparées ("## Conversation/Vision/Code"), PAS un seul tableau par nom de modèle — même
    // correctif que readVerifiedModels un peu plus haut dans ce fichier (voir son commentaire), appliqué ici
    // au fichier JUMEAU qui l'avait manqué : un modèle candidat à plusieurs paliers (ex: ministral-3:8b,
    // Conversation ET Vision) écrivait sinon DEUX lignes sous le même nom dans un tableau plat, la seconde
    // écrasant silencieusement la première au moment de la relecture (parseLocalBenchmark, hardwareScan.ts) —
    // repéré directement sur une capture d'écran de Léo montrant le même score "2/3" dans les deux paliers.
    const byRole = { conversation: [], vision: [], code: [], scenarios: [] }
    for (const r of results) byRole[r.role].push(r)

    const lines = []
    lines.push(`# Résultats du benchmark Jaris — ${new Date().toLocaleString('fr-FR')}`)
    lines.push('')
    lines.push(`Version du test de conversation : ${CONVERSATION_TEST_VERSION}`)
    lines.push(`Version du test des demandes complètes : ${SCENARIO_TEST_VERSION}`)
    lines.push(`Version du test de vision : ${VISION_TEST_VERSION}`)
    lines.push(`Version du test de code : ${CODE_TEST_VERSION}`)
    lines.push(`Ollama : ${ollamaVersion}`)
    lines.push('')
    lines.push(
      "Quatre épreuves distinctes, une section chacune : premier appel d'outil (Conversation), compréhension " +
        "d'image (Vision), génération de HTML valide (Code) et demandes jouées de bout en bout (Demandes " +
        'complètes) — jamais la même mesure sous le même nom de modèle.'
    )
    for (const [role, heading] of [
      ['conversation', 'Conversation'],
      ['vision', 'Vision'],
      ['code', 'Code'],
      ['scenarios', 'Demandes complètes']
    ]) {
      lines.push('')
      lines.push(`## ${heading}`)
      lines.push('')
      if (role === 'scenarios') {
        // Étape 232 : durée d'une demande ENTIÈRE (tous ses appels), médiane et 95e centile — la moyenne
        // cacherait les demandes très lentes, celles qui donnent l'impression que Jaris est bloqué.
        lines.push(
          `${SCENARIOS.length} demandes de bout en bout dans la boucle de Jaris (relances comprises), dont ${REPEATED_SCENARIOS.length} rejouées une 2e fois ` +
            `(autre graine, résultats différents) : ${SCENARIO_TOTAL} passages, outils simulés (benchmark-scenarios.mjs). Réussite moyenne par demande dans le détail.`
        )
        lines.push('')
        lines.push('| Modèle | Durée médiane | Durée 95 % | Réussite |')
      } else {
        lines.push('| Modèle | Latence moyenne | Vitesse moyenne | Fiabilité |')
      }
      lines.push('|---|---|---|---|')
      const testedThisRun = new Set(byRole[role].map((r) => r.model))
      for (const r of byRole[role]) {
        const acc = r.total ? `${r.correct}/${r.total}` : '—'
        if (role === 'scenarios') {
          const seconds = (q) => {
            const ms = quantile(r.latencies, q)
            return ms === null ? '—' : `${fmt(ms / 1000)} s`
          }
          lines.push(`| ${r.model} | ${seconds(0.5)} | ${seconds(0.95)} | ${acc} |`)
        } else {
          lines.push(`| ${r.model} | ${fmt(avg(r.latencies), 0)} ms | ${fmt(avg(r.speeds))} tok/s | ${acc} |`)
        }
      }
      for (const [model, row] of existingRows[role]) {
        if (testedThisRun.has(model)) continue
        lines.push(`| ${model} | ${row.latency} | ${row.speed} | ${row.reliability} |`)
      }
    }

    // Étape 230 : une section par modèle — questions ratées (combien de passages sur CONVERSATION_REPEATS, et ce
    // qu'il a fait à la place), puis ses réponses aux questions sans outil, à juger soi-même. Les modèles repris
    // d'un run interrompu (JARIS_RESUME) gardent la section écrite par le run précédent.
    lines.push('')
    lines.push(CONVERSATION_DETAIL_HEADING)
    lines.push('')
    for (const block of conversationDetails.values()) lines.push(block)

    for (const [heading, raws] of [
      [SCENARIO_RAW_HEADING, scenarioRaw],
      [CODE_RAW_HEADING, codeRaw]
    ]) {
      if (!raws.size) continue
      lines.push(heading)
      lines.push('')
      for (const [model, json] of raws) lines.push(`- \`${model}\` ${json}`)
      lines.push('')
    }

    if (errors.length) {
      lines.push('## Erreurs')
      lines.push('')
      for (const { model, prompt, message } of errors) {
        lines.push(`- **${model}** sur « ${prompt.slice(0, 40)}${prompt.length > 40 ? '…' : ''} » : ${message}`)
      }
      lines.push('')
    }

    if (skipReasons.size) {
      lines.push('## Modèles non testés')
      lines.push('')
      for (const [model, reason] of skipReasons) lines.push(`- **${model}** : ${reason}`)
      lines.push('')
    }

    // Écrit aussi le rapport dans un fichier : plus simple à envoyer/coller ailleurs qu'à faire défiler et
    // copier depuis le terminal, surtout avec autant de modèles testés d'affilée.
    writeFileSync(RESULTS_PATH, lines.join('\n'), 'utf-8')
    return lines.join('\n')
  }

  /** Les 26 questions × 3 (benchmark-cases.mjs) : le premier appel d'outil, question par question. */
  async function runConversationCases(model) {
    const perModel = { model, role: 'conversation', latencies: [], speeds: [], correct: 0, total: 0 }
    const guard = timeoutGuard()

    // Étape 230 : détail par question (combien de passages ratés, et ce que le modèle a fait à la place) —
    // le fichier ne gardait que le total, impossible de savoir CE QUE granite4.2:3b avait raté.
    const detail = TEST_CASES.map((testCase) => ({ prompt: testCase.prompt, expectedTool: testCase.expectedTool, missed: 0, got: [], answers: [] }))
    for (let pass = 1; pass <= CONVERSATION_REPEATS; pass++) for (const [caseIndex, testCase] of TEST_CASES.entries()) {
      const { prompt, expectedTool } = testCase
      const caseDetail = detail[caseIndex]
      beginLine(`  [${pass}/${CONVERSATION_REPEATS}] "${prompt.slice(0, 40)}${prompt.length > 40 ? '…' : ''}" ... `)
      // Étape 162 : chaque question compte, y compris celles où il ne faut AUCUN outil, et un appel n'est
      // réussi que si son contenu l'est aussi (bon délai de rappel, bon nom d'application...).
      perModel.total++
      try {
        guard.check()
        const r = await chat(model, testCase)
        guard.passed()
        perModel.latencies.push(r.wallMs)
        if (r.tokPerSec !== null) perModel.speeds.push(r.tokPerSec)
        const ok = isCorrectAnswer(testCase, r)
        trace({
          type: 'question',
          model,
          pass,
          index: caseIndex,
          ok,
          ms: Math.round(r.wallMs),
          think: r.think,
          messages: compactMessages(buildCaseMessages(testCase)),
          response: r.data.message ?? null,
          meta: ollamaMeta(r.data)
        })
        if (ok) perModel.correct++
        const got = r.toolName ? `${r.toolName} ${JSON.stringify(r.toolArgs ?? {})}` : 'aucun outil'
        console.log(`${ok ? 'OK' : 'RATÉ'} (attendu: ${expectedTool ?? 'aucun outil'}, obtenu: ${got}) — ${fmt(r.wallMs, 0)}ms`)
        const said = r.toolName ? got : `aucun outil : « ${oneLine(r.content) || 'réponse vide'} »`
        if (!ok) {
          caseDetail.missed++
          caseDetail.got.push(said)
        }
        // Étape 230 (Léo : « je veux que ça note toutes les réponses, fausses et vraies ») : chaque réponse, avec son
        // jugement, pour pouvoir corriger un score à la main dans les deux sens.
        caseDetail.answers.push(`${ok ? 'compté juste' : 'compté faux'} : ${said}`)
      } catch (err) {
        // Ollama injoignable : l'analyse s'arrête AVANT d'enregistrer ce modèle (jamais un faux score).
        if (err instanceof OllamaDownError) throw err
        guard.failed(err)
        console.log(`ERREUR (${err.message})`)
        errors.push({ model, prompt, message: err.message })
        caseDetail.missed++
        caseDetail.got.push(`erreur : ${err.message}`)
        // Une erreur figure aussi dans la liste complète : sinon la liste compte moins de réponses que le total.
        caseDetail.answers.push(`compté faux : erreur : ${err.message}`)
        trace({ type: 'question', model, pass, index: caseIndex, ok: false, reason: `erreur : ${err.message}`, timeout: err instanceof CallTimeoutError, skipped: Boolean(err.skipped) })
      }
      testsDone++
      console.log(`##TEST_PROGRESS## ${testsDone} ${testsTotal}`)
      weightDone += testWeightOf(model)
      emitProgress()
    }

    results.push(perModel)
    const config = await recordModelConfig(model, 'questions')
    conversationDetails.set(model, formatConversationDetail(model, perModel, detail, CONVERSATION_REPEATS, [], [`Configuration : ${config}.`]))
    // Lu par le tableau de suivi en direct (OptionsMenu.tsx) : ce modèle a fini tous ses tests, avec ce score.
    console.log(`##MODEL_DONE## ${model} ${perModel.correct} ${perModel.total}`)
    persistResults()
  }

  /**
   * Étape 232, puis 233 : les demandes complètes (benchmark-scenarios.mjs), jouées de bout en bout dans une copie
   * vérifiée de la boucle de converse() — 40 demandes différentes, puis 8 rejouées avec une autre graine et des
   * résultats différents. Chaque passage a sa graine ; la trace lisible va dans le fichier de résultats, la trace
   * COMPLÈTE (requêtes exactes, réflexion, tokens, durées) dans le fichier de traces.
   */
  async function runScenarioPhase(model) {
    const perModel = { model, role: 'scenarios', latencies: [], speeds: [], correct: 0, total: 0 }
    const guard = timeoutGuard()
    const thinkModes = new Set()
    const detail = SCENARIOS.map((sc) => ({ prompt: `${sc.id} — ${sc.turns.join(' → ')}`, expectedTool: undefined, missed: 0, runs: 0, got: [], answers: [] }))
    const raw = []
    const outcomes = []
    const stats = { promptTokens: [], firstToolMs: [], nudges: 0, truncated: 0, emptyAfterThinking: 0, timeouts: 0 }
    for (const { scenario, index, pass, variant } of SCENARIO_RUNS) {
      const seed = scenarioSeed(pass, index)
      beginLine(`  [${pass}/2] demande « ${scenario.id} » ... `)
      perModel.total++
      detail[index].runs++
      // Relecture ChatGPT (v0.28.1) : chaque requête est écrite AVANT l'envoi, chaque réponse et chaque résultat
      // d'outil dès qu'ils arrivent. La ligne « demande » complète suit à la fin ; si la demande s'interrompt
      // (erreur, Jaris fermé, PC éteint), ces lignes gardent tout ce qui s'était passé avant.
      const where = { model, id: scenario.id, pass, variant, seed }
      const onEvent = ({ kind, messages, ...event }) =>
        trace({ type: `demande-${kind}`, ...where, ...event, ...(messages ? { messages: compactMessages(messages) } : {}) })
      try {
        guard.check()
        const run = await runScenario(scenario, (messages, opts) => chatScenario(model, messages, seed, thinkModes, opts), { variant, onEvent })
        guard.passed()
        // Dans le fichier de résultats : de quoi rejuger (appels, réponses), sans les requêtes entières (traces).
        const turns = run.turns.map(({ messages: _messages, ...turn }) => turn)
        raw.push({ id: scenario.id, pass, variant, seed, ok: run.ok, reason: run.reason, ms: Math.round(run.wallMs), turns, calls: run.calls })
        trace({
          type: 'demande',
          model,
          id: scenario.id,
          family: scenario.family,
          pass,
          variant,
          seed,
          ok: run.ok,
          reason: run.reason,
          ms: Math.round(run.wallMs),
          turns: run.turns.map((turn) => ({ ...turn, messages: compactMessages(turn.messages) })),
          modelCalls: run.modelCalls,
          calls: run.calls,
          finalState: run.finalState
        })
        for (const call of run.modelCalls) {
          if (call.meta.prompt_eval_count) stats.promptTokens.push(call.meta.prompt_eval_count)
          if (call.meta.done_reason === 'length') stats.truncated++
          if (!call.response?.content && !call.response?.tool_calls?.length && call.response?.thinking) stats.emptyAfterThinking++
        }
        for (const turn of run.turns) {
          stats.nudges += turn.nudges.length
          if (turn.msFirstTool !== null) stats.firstToolMs.push(turn.msFirstTool)
        }
        outcomes.push({ id: scenario.id, ok: run.ok })
        perModel.latencies.push(run.wallMs)
        if (run.ok) perModel.correct++
        else {
          detail[index].missed++
          detail[index].got.push(run.reason)
        }
        const nudgeNote = run.turns.some((t) => t.nudges.length) ? ` — relancé par Jaris : ${run.turns.flatMap((t) => t.nudges).join(', ')}` : ''
        detail[index].answers.push(`${run.ok ? 'compté juste' : `compté faux (${run.reason})`} — graine ${seed}${variant ? ', variante 2' : ''}${nudgeNote} — ${describeRun(run)}`)
        console.log(`${run.ok ? 'OK' : `RATÉ (${run.reason})`} — ${fmt(run.wallMs / 1000)} s`)
        // Une demande ratée montre aussi ce qui s'est passé, sans attendre le fichier de fin de modèle.
        if (!run.ok) console.log(`      ${describeRun(run)}`)
      } catch (err) {
        if (err instanceof OllamaDownError) throw err
        guard.failed(err)
        const timeout = err instanceof CallTimeoutError
        if (timeout && !err.skipped) stats.timeouts++
        console.log(`ERREUR (${err.message})`)
        errors.push({ model, prompt: scenario.turns[0], message: err.message })
        detail[index].missed++
        detail[index].got.push(`erreur : ${err.message}`)
        detail[index].answers.push(`compté faux : erreur : ${err.message}`)
        // Ce qui avait déjà été joué avant l'erreur (runScenario le joint à l'erreur) : avant, tout était perdu.
        const partial = err.partial
        const ms = partial ? Math.round(partial.wallMs) : null
        const turns = partial ? partial.turns.map(({ messages: _messages, ...turn }) => turn) : []
        const skipped = Boolean(err.skipped)
        raw.push({ id: scenario.id, pass, variant, seed, ok: false, reason: `erreur : ${err.message}`, timeout, skipped, ms, turns, calls: partial?.calls ?? [] })
        trace({
          type: 'demande',
          ...where,
          family: scenario.family,
          ok: false,
          reason: `erreur : ${err.message}`,
          timeout,
          skipped,
          ...(partial
            ? {
                ms,
                turns: partial.turns.map((turn) => ({ ...turn, messages: compactMessages(turn.messages) })),
                modelCalls: partial.modelCalls,
                calls: partial.calls,
                finalState: partial.finalState
              }
            : {})
        })
        outcomes.push({ id: scenario.id, ok: false })
      }
      testsDone++
      console.log(`##TEST_PROGRESS## ${testsDone} ${testsTotal}`)
      weightDone += testWeightOf(model) * SCENARIO_WEIGHT
      emitProgress()
    }
    results.push(perModel)
    const config = await recordModelConfig(model, 'demandes', { thinkSent: [...thinkModes] })
    const median = (values) => quantile(values, 0.5)
    const intro = [
      `Configuration : ${config}, réflexion envoyée ${[...thinkModes].join(' / ') || '—'}, contexte ${CONVERSATION_NUM_CTX}, ` +
        `graines passage × 1000 + numéro de la demande, Ollama ${ollamaVersion}.`,
      '',
      // Relecture ChatGPT : la moyenne de chaque demande d'abord, puis celle des demandes — une demande jouée deux
      // fois ne compte pas double.
      `Réussite moyenne par demande : ${Math.round(100 * demandSuccessRate(outcomes))} % (${SCENARIOS.length} demandes, dont ${REPEATED_SCENARIOS.length} jouées deux fois).`,
      `Relances de Jaris : ${stats.nudges} ; réponses coupées (fenêtre pleine) : ${stats.truncated} ; réponses vides après réflexion : ${stats.emptyAfterThinking} ; ` +
        `tokens envoyés : médiane ${median(stats.promptTokens) ?? '—'}, maximum ${stats.promptTokens.length ? Math.max(...stats.promptTokens) : '—'} sur ${CONVERSATION_NUM_CTX} ; ` +
        `premier outil : médiane ${median(stats.firstToolMs) === null ? '—' : `${fmt(median(stats.firstToolMs) / 1000)} s`} ; ` +
        `délais dépassés (${CALL_TIMEOUT_LABEL} par appel) : ${stats.timeouts}.`,
      '',
      // Une ligne compacte, demande par demande : pour comparer deux modèles sur les MÊMES demandes.
      `Par demande : ${SCENARIOS.map((sc, i) => `${sc.id} ${detail[i].runs - detail[i].missed}/${detail[i].runs}`).join(', ')}.`,
      ''
    ]
    scenarioRaw.set(model, JSON.stringify(raw))
    conversationDetails.set(`${model} (demandes)`, formatConversationDetail(`${model} (demandes)`, perModel, detail, 1, intro))
    console.log(`##MODEL_DONE## ${model} ${perModel.correct} ${perModel.total}`)
    persistResults()
  }

  /** Les deux épreuves de conversation d'un modèle, à la suite (chargé une seule fois). */
  async function runConversationModel(model) {
    console.log(`\n=== ${model} ===`)
    console.log(`##MODEL_TESTING## ${model}`)
    if (toRun.includes(model)) await runConversationCases(model)
    if (scenarioToRun.includes(model)) await runScenarioPhase(model)
  }

  // Modèles Vision : les images sont lues une seule fois ici, elles ne dépendent que du test.
  const visionImages = VISION_TEST_CASES.map((c) => loadVisionImage(c))
  const pilotImages = VISION_PILOT_CASES.map((c) => loadVisionImage(c))
  const pilotTargets = loadPilotTargets()
  const sha = (base64) => createHash('sha256').update(base64).digest('hex').slice(0, 16)

  async function runVisionModel(model) {
    console.log(`\n=== ${model} (vision) ===`)
    console.log(`##MODEL_TESTING## ${model}`)
    const perModel = { model, role: 'vision', latencies: [], speeds: [], correct: 0, total: 0 }
    const guard = timeoutGuard()

    // Étape 230 : chaque question posée VISION_REPEATS fois, avec le détail des ratés comme en conversation.
    // Étape 233 : puis les cas de visée (une étape de pilotage de l'écran).
    const visionDetail = [
      ...VISION_TEST_CASES.map((c) => ({ prompt: c.prompt, expectedTool: undefined, missed: 0, got: [], answers: [] })),
      ...VISION_PILOT_CASES.map((c) => ({ prompt: `visée ${c.id} — ${c.goal}`, expectedTool: undefined, missed: 0, got: [], answers: [] }))
    ]
    const cases = [...VISION_TEST_CASES.map((c, i) => ({ kind: 'lecture', c, i })), ...VISION_PILOT_CASES.map((c, i) => ({ kind: 'visée', c, i }))]
    let pilotOk = 0
    for (let pass = 1; pass <= VISION_REPEATS; pass++) for (const [d, { kind, c, i }] of cases.entries()) {
      const label = kind === 'lecture' ? c.prompt : `visée : ${c.goal}`
      beginLine(`  [${pass}/${VISION_REPEATS}] "${label.slice(0, 40)}${label.length > 40 ? '…' : ''}" ... `)
      perModel.total++
      try {
        guard.check()
        const image = kind === 'lecture' ? visionImages[i] : pilotImages[i]
        const r = kind === 'lecture' ? await chatVision(model, c.prompt, image) : await chatPilot(model, c, image)
        guard.passed()
        perModel.latencies.push(r.wallMs)
        if (r.tokPerSec != null) perModel.speeds.push(r.tokPerSec)
        const verdict = kind === 'lecture' ? (isCorrectVisionAnswer(c, r.content) ? null : 'réponse fausse') : judgePilotStep(c, r.content, pilotTargets)
        const reason = verdict === null ? null : verdict + cutNote(r.data)
        const ok = reason === null
        trace({
          type: 'vision',
          model,
          kind,
          file: c.file,
          id: c.id ?? null,
          pass,
          ok,
          reason,
          ms: Math.round(r.wallMs),
          prompt: kind === 'lecture' ? c.prompt : c.goal,
          image: sha(image),
          // Le message exact, en lecture comme en visée (l'image par son empreinte : c'est un fichier fixe du test).
          messages: r.messages.map((m) => (m.images ? { ...m, images: [sha(m.images[0])] } : m.role === 'system' ? { role: 'system', ref: textRef(m.content) } : m)),
          response: r.data.message ?? null,
          meta: ollamaMeta(r.data)
        })
        // Étape 230 (Léo : « on sait ce qu'il a répondu, on peut corriger les scores ») : TOUTES les réponses de
        // vision sont recopiées, justes comprises — la vérification peut se tromper dans les deux sens.
        visionDetail[d].answers.push(`${ok ? 'compté juste' : `compté faux${kind === 'visée' ? ` (${reason})` : cutNote(r.data)}`} : ${r.content || 'réponse vide'}`)
        if (ok) {
          perModel.correct++
          if (kind === 'visée') pilotOk++
        } else {
          visionDetail[d].missed++
          visionDetail[d].got.push(kind === 'visée' ? reason : `« ${oneLine(r.content) || 'réponse vide'} »${cutNote(r.data)}`)
        }
        console.log(`${ok ? 'OK' : 'RATÉ'} (réponse: "${r.content.slice(0, 60)}") — ${fmt(r.wallMs, 0)}ms`)
      } catch (err) {
        // Ollama injoignable : l'analyse s'arrête AVANT d'enregistrer ce modèle (jamais un faux score).
        if (err instanceof OllamaDownError) throw err
        guard.failed(err)
        console.log(`ERREUR (${err.message})`)
        errors.push({ model, prompt: label, message: err.message })
        visionDetail[d].missed++
        visionDetail[d].got.push(`erreur : ${err.message}`)
        visionDetail[d].answers.push(`compté faux : erreur : ${err.message}`)
        trace({ type: 'vision', model, kind, file: c.file, id: c.id ?? null, pass, ok: false, reason: `erreur : ${err.message}`, timeout: err instanceof CallTimeoutError, skipped: Boolean(err.skipped) })
      }
      testsDone++
      console.log(`##TEST_PROGRESS## ${testsDone} ${testsTotal}`)
      weightDone += testWeightOf(model)
      emitProgress()
    }

    results.push(perModel)
    const config = await recordModelConfig(model, 'vision')
    const intro = [
      `Configuration : ${config}, réflexion désactivée (comme look_at_screen et computer_use_task), contexte ${CONVERSATION_NUM_CTX}.`,
      `Lecture : ${perModel.correct - pilotOk}/${VISION_TEST_CASES.length * VISION_REPEATS} ; visée (pilotage de l'écran) : ${pilotOk}/${VISION_PILOT_CASES.length * VISION_REPEATS}.`,
      ''
    ]
    conversationDetails.set(`${model} (vision)`, formatConversationDetail(`${model} (vision)`, perModel, visionDetail, VISION_REPEATS, [], intro.filter(Boolean)))
    console.log(`##MODEL_DONE## ${model} ${perModel.correct} ${perModel.total}`)
    persistResults()
  }

  // Modèles Code : une seule passe de génération par cas (pas de critique/réparation) — « juste » = l'application
  // générée, ouverte dans le navigateur avec les règles de l'aperçu de Jaris, fait vraiment ce qui est demandé.
  async function runCodeModel(model) {
    console.log(`\n=== ${model} (code) ===`)
    console.log(`##MODEL_TESTING## ${model}`)
    const perModel = { model, role: 'code', latencies: [], speeds: [], correct: 0, total: 0 }
    const guard = timeoutGuard()
    const codeDetail = CODE_TEST_CASES.map((c) => ({ prompt: `${c.id} — ${c.prompt}`, expectedTool: undefined, missed: 0, got: [], answers: [] }))
    const raw = []

    for (const [index, testCase] of CODE_TEST_CASES.entries()) {
      const { prompt } = testCase
      beginLine(`  « ${testCase.id} » ... `)
      perModel.total++
      // Hors du try : si l'ouverture dans le navigateur plante APRÈS la génération, le code généré est gardé quand
      // même (relecture ChatGPT : ne rien perdre de ce qui ne se régénère pas à l'identique).
      let r = null
      let html = null
      // Chaque geste du navigateur automatique (clic, saisie, lecture de l'écran), écrit avec le verdict.
      const steps = []
      try {
        guard.check()
        r = await chatCode(model, prompt)
        guard.passed()
        perModel.latencies.push(r.wallMs)
        if (r.tokPerSec !== null) perModel.speeds.push(r.tokPerSec)

        html = extractHtml(r.content)
        // Relecture ChatGPT (v0.28.2) : la génération est écrite AVANT d'ouvrir le navigateur. Une panne du navigateur
        // (qui arrête le test) ou un PC éteint pendant la vérification ne fait plus perdre une génération de
        // plusieurs minutes, qui ne se refait jamais à l'identique. La ligne « code » complète suit le verdict.
        trace({
          type: 'code-generation',
          model,
          id: testCase.id,
          ms: Math.round(r.wallMs),
          think: r.think,
          prompt,
          systemRef: textRef(CODE_GENERATE_SYSTEM_PROMPT),
          response: r.data.message ?? null,
          meta: ollamaMeta(r.data),
          html,
          ...r.ctx
        })
        const issues = html ? validateGeneratedHtml(html) : []
        const verdict = html ? await checkInBrowser(testCase, html, steps) : 'pas de code HTML exploitable dans la réponse'
        const reason = verdict === null ? null : verdict + cutNote(r.data)
        const ok = reason === null
        if (ok) perModel.correct++
        else {
          codeDetail[index].missed++
          codeDetail[index].got.push(reason)
        }
        codeDetail[index].answers.push(
          `${ok ? 'compté juste' : `compté faux (${reason})`}${issues.length ? ` — relecture du fichier : ${issues.join(' ; ')}` : ''}` +
            (steps.length ? ` — gestes : ${steps.join(' → ')}` : '')
        )
        // Le HTML entier : pour revérifier l'application plus tard (vérification corrigée) sans la régénérer.
        raw.push({ id: testCase.id, ok, reason, html: html ?? r.content })
        trace({
          type: 'code',
          model,
          id: testCase.id,
          ok,
          reason,
          issues,
          ms: Math.round(r.wallMs),
          think: r.think,
          prompt,
          systemRef: textRef(CODE_GENERATE_SYSTEM_PROMPT),
          response: r.data.message ?? null,
          meta: ollamaMeta(r.data),
          html,
          steps,
          previewCsp: PREVIEW_CSP_FOR_TEST,
          ...r.ctx
        })
        console.log(`${ok ? 'OK' : `RATÉ (${reason})`} — ${fmt(r.wallMs / 1000)} s, ${fmt(r.tokPerSec)} tok/s`)
      } catch (err) {
        // Ollama injoignable : l'analyse s'arrête AVANT d'enregistrer ce modèle (jamais un faux score).
        if (err instanceof OllamaDownError || err instanceof BrowserDownError) throw err
        guard.failed(err)
        console.log(`ERREUR (${err.message})`)
        errors.push({ model, prompt, message: err.message })
        codeDetail[index].missed++
        codeDetail[index].got.push(`erreur : ${err.message}`)
        codeDetail[index].answers.push(`compté faux : erreur : ${err.message}`)
        raw.push({ id: testCase.id, ok: false, reason: `erreur : ${err.message}`, html: html ?? r?.content ?? null })
        trace({
          type: 'code',
          model,
          id: testCase.id,
          ok: false,
          reason: `erreur : ${err.message}`,
          timeout: err instanceof CallTimeoutError,
          skipped: Boolean(err.skipped),
          steps,
          ctxRetry: CODE_CTX_RETRY,
          ...(r ? { ms: Math.round(r.wallMs), think: r.think, prompt, response: r.data.message ?? null, meta: ollamaMeta(r.data), html, ...r.ctx } : {})
        })
      }
      testsDone++
      console.log(`##TEST_PROGRESS## ${testsDone} ${testsTotal}`)
      weightDone += testWeightOf(model) * CODE_WEIGHT
      emitProgress()
    }

    results.push(perModel)
    const config = await recordModelConfig(model, 'code')
    conversationDetails.set(`${model} (code)`, formatConversationDetail(`${model} (code)`, perModel, codeDetail, 1, [], [`Configuration : ${config}, réflexion « high » (comme le mode Code), contexte 16384.`]))
    codeRaw.set(model, JSON.stringify(raw))
    console.log(`##MODEL_DONE## ${model} ${perModel.correct} ${perModel.total}`)
    persistResults()
  }

  if (TEST_SLOTS <= 1) {
    // Un modèle à la fois (ce PC, ou une machine louée trop petite pour deux) : l'ordre de toujours, épreuve par épreuve.
    for (const model of conversationPhase) {
      if (!(await ensureReady(model))) {
        reportSkip(model, 'conversation')
        continue
      }
      await withModelLines(model, false, () => runConversationModel(model))
      await releaseAfterLastTest(model, 'conversation')
    }
    for (const model of visionToRun) {
      if (!(await ensureReady(model))) {
        reportSkip(model, 'vision')
        continue
      }
      await withModelLines(model, false, () => runVisionModel(model))
      await releaseAfterLastTest(model, 'vision')
    }
    for (const model of codeToRun) {
      if (!(await ensureReady(model))) {
        reportSkip(model, 'code')
        continue
      }
      await withModelLines(model, false, () => runCodeModel(model))
      await releaseAfterLastTest(model, 'code')
    }
  } else {
    // Étape 453 : plusieurs modèles en même temps sur la machine louée. Chaque modèle passe TOUTES ses épreuves à la
    // suite (conversation, vision, code), puis il est supprimé : jamais effacé pendant qu'une autre de ses épreuves
    // tourne. Il ne démarre que si sa place tient sur les cartes à côté de ceux qui tournent déjà (testSlots).
    let next = 0
    const worker = async () => {
      while (next < jobOrder.length) {
        const model = jobOrder[next++]
        const phases = [
          ['conversation', conversationPhase, runConversationModel],
          ['vision', visionToRun, runVisionModel],
          ['code', codeToRun, runCodeModel]
        ].filter(([, list]) => list.includes(model))
        if (!(await ensureReady(model))) {
          awaitingTest.delete(model)
          for (const [phase] of phases) reportSkip(model, phase)
          continue
        }
        const release = await testSlots.acquire(model)
        awaitingTest.delete(model)
        try {
          for (const [phase, , run] of phases) {
            await withModelLines(model, true, () => run(model))
            await releaseAfterLastTest(model, phase)
          }
        } finally {
          release()
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(TEST_SLOTS, jobOrder.length) }, () => worker()))
  }

  // Sécurité : s'assurer qu'aucun téléchargement en tâche de fond ne reste en vol avant d'écrire les
  // résultats — ne devrait normalement plus rien avoir à faire ici, chaque modèle de `missing` étant déjà
  // passé par ensureReady dans l'une des trois boucles ci-dessus (même ordre que `missing`, voir plus haut).
  await Promise.all(pullWorkers)

  // `existingRows` (lu au tout début de main(), voir plus haut) reste la bonne base ici : les modèles testés
  // par un palier différent de SCOPE, ou déjà repris via JARIS_RESUME, y sont toujours — persistResults() les
  // garde tels quels (voir testedThisRun dans sa propre définition). Dernier appel du run, mais chaque modèle
  // a déjà été persisté individuellement au fil des boucles ci-dessus (voir persistResults()).
  await replayTimedOut()
  const report = persistResults()
  console.log(`\n\n${report}`)
  console.log(`\n(Résultats aussi sauvegardés dans ${RESULTS_PATH})`)
}

main().catch((err) => {
  console.log(`\n${err instanceof OllamaDownError || err instanceof BrowserDownError ? err.message : `Erreur : ${err.message}`}`)
  process.exit(1)
})
