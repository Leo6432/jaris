import { MODEL_CONTEXT_TOKENS } from './modelContexts'

/**
 * Étape 609 (Léo : « Jaris sait ou pas le poids avec chacun des contextes ? ») : la mémoire que demande chaque modèle à
 * chaque taille de contexte. Avant, Jaris ne connaissait que le poids à 16 384 (MODEL_MEMORY_16K_GB, hardwareScan.ts).
 */

/** Les tailles proposées : chacune double la précédente. La dernière d'un modèle est toujours SON maximum. */
export const CONTEXT_STEPS = [16384, 32768, 65536, 131072, 262144, 524288, 1048576]

/**
 * Le plan de mémoire d'Ollama 0.40.25 (poids, contexte et calcul, en Go) pour chaque taille de `contextStepsOf`, relevé
 * par scripts/measure-model-memory.py --contexts : l'en-tête du vrai fichier suffit, le modèle n'est jamais chargé. Un
 * nouveau modèle a sa ligne ici (imposé par test-context-memory.mjs).
 */
export const CONTEXT_PLAN_GB: Record<string, number[]> = {
  'mistral-5-nano:95b-a7b-q4_K_M': [51.9, 52.1, 52.6, 53.7, 55.8, 60.1, 68.7],
  'qwen4:35b-a3b': [37.4, 37.8, 38.7, 40.5, 44.1, 51.2, 65.5],
  'nemotron-3.5-lightning:30b': [24.7, 24.8, 25.1, 25.6, 26.7, 28.8, 33.1],
  'inkling-2-mini:26b-a5b-iq4_NL': [19.8, 20.5, 21.8, 24.3, 29.4, 39.6, 60.0],
  'muse-glimmer-1.5:30b-q4_K': [20.7, 20.9, 21.4, 22.4, 24.4, 28.5, 36.5],
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': [25.9, 29.1, 35.6, 48.6, 74.7, 126.8],
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': [26.3, 30.6, 39.2, 56.6, 91.2, 160.4],
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': [8.4, 10.8, 15.7, 25.5, 45.1, 84.3],
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': [5.8, 8.3, 13.2, 23.0, 42.6, 81.8],
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': [25.3, 28.8, 35.9, 50.0, 78.1, 134.5],
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': [6.0, 9.0, 15.0, 26.9, 50.8, 98.6],
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': [9.9, 10.4, 11.4, 13.4, 17.5, 25.5],
  'north-mini-code-1.0': [20.1, 20.6, 21.5, 23.4, 27.2, 34.0],
  'gemma4:26b': [21.1, 21.5, 22.4, 24.1, 27.6],
  'gemma4:31b': [25.7, 27.2, 30.2, 36.2, 48.3],
  'qwen3.8:27b': [19.6, 20.7, 22.9, 27.4, 36.2],
  'nemotron-3-nano:4b': [3.5, 3.8, 4.4, 5.6, 8.1],
  'lfm3:1.7b': [1.7, 1.9, 2.4, 3.4, 5.2],
  'gemma4:e4b': [8.0, 8.3, 9.1, 10.6],
  'muse-glimmer:30b': [19.5, 19.8, 20.3, 21.3],
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': [1.7, 2.7, 4.7, 8.6],
  'lfm3-vl:2b': [2.5, 2.7, 3.2, 4.1]
}

/**
 * Étape 610 : un point de reprise du contexte (Go), gardé en RAM en plus du plan. Les modèles à fenêtre glissante ou à
 * mémoire récurrente en ont ; les autres, aucun. Relevé par le même script (`--contexts`) ; sous 0,1 Go : pas de ligne.
 */
export const CHECKPOINT_GB: Record<string, number> = {
  'gemma4:31b': 1.68,
  'gemma4:26b': 0.42,
  'north-mini-code-1.0': 0.38,
  'inkling-2-mini:26b-a5b-iq4_NL': 0.34,
  'qwen3.8:27b': 0.16,
  'muse-glimmer-1.5:30b-q4_K': 0.12,
  'muse-glimmer:30b': 0.12
}

/** Les tailles possibles pour ce modèle, son maximum compris ; vide si Jaris ne le connaît pas. */
export function contextStepsOf(model: string): number[] {
  const max = MODEL_CONTEXT_TOKENS[model]
  return max ? [...CONTEXT_STEPS.filter((step) => step < max), max] : []
}

/**
 * Ce que ce contexte ajoute au poids à 16 384 (en Go). C'est l'AUGMENTATION qui sert, pas le plan entier : le poids à
 * 16 384 affiché partout est une vraie mesure sur le PC de Léo, un peu différente du plan.
 */
export function contextGrowthGb(model: string, tokens: number): number | null {
  const index = contextStepsOf(model).indexOf(tokens)
  const plan = CONTEXT_PLAN_GB[model]
  return index < 0 || plan?.[index] === undefined ? null : plan[index] - plan[0]
}
