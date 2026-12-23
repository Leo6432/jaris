/**
 * Étape 608 (Léo : « on met jamais la fenêtre de contexte dans le Classement ? ») : la plus grande fenêtre de contexte de
 * chaque modèle, en tokens — ce qu'il peut lire et écrire en une fois, au plus.
 *
 * Source : `<architecture>.context_length` dans l'en-tête du fichier GGUF que Jaris télécharge vraiment (registres
 * d'Ollama et de Hugging Face, lus le 23/12/2026), jamais la fiche d'un site. C'est aussi ce nombre qu'Ollama donne
 * (`/api/show`) et que Jaris ne dépasse jamais (fitToModelContext, ollama.ts). Un nouveau modèle du catalogue doit avoir
 * sa ligne ici (imposé par scripts/test-context-limits.mjs).
 */
export const MODEL_CONTEXT_TOKENS: Record<string, number> = {
  'mistral-5-nano:95b-a7b-q4_K_M': 1048576,
  'qwen4:35b-a3b': 1048576,
  'nemotron-3.5-lightning:30b': 1048576,
  'inkling-2-mini:26b-a5b-iq4_NL': 1048576,
  'muse-glimmer-1.5:30b-q4_K': 1048576,
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': 524288,
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': 524288,
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 524288,
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 524288,
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 524288,
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': 524288,
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': 524288,
  'north-mini-code-1.0': 500000,
  'gemma4:26b': 262144,
  'gemma4:31b': 262144,
  'qwen3.8:27b': 262144,
  'nemotron-3-nano:4b': 262144,
  'lfm3:1.7b': 262144,
  'gemma4:e4b': 131072,
  'muse-glimmer:30b': 131072,
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 131072,
  'lfm3-vl:2b': 128000
}

/**
 * « 1M », « 256k », « 500k » : l'écriture habituelle des fenêtres de contexte. Une puissance de deux compte par 1 024
 * (262 144 = 256k), un nombre rond par 1 000 (128 000 = 128k, 500 000 = 500k).
 */
export function formatContext(tokens: number): string {
  const unit = Number.isInteger(Math.log2(tokens)) ? 1024 : 1000
  const thousands = Math.round(tokens / unit)
  return thousands >= unit ? `${Math.round(thousands / unit)}M` : `${thousands}k`
}
