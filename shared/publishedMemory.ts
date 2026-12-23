/**
 * Étape 601 (Léo : « fais-moi un bouton pour tout retester les poids, pour être sûr pour tous les modèles » ; « poids il
 * fait poids et vitesse fait vitesse » ; « quand ça va être mesuré », le bouton s'en va) : le poids RÉEL de chaque
 * modèle (mémoire prise une fois chargé, contexte du test), mesuré par Léo avec le bouton « Mesurer le poids » et
 * recopié du fichier qu'il envoie — seule source de ces chiffres, comme les vitesses (shared/publishedSpeeds.ts).
 *
 * Un modèle qui a son poids ici n'est plus proposé ; un nouveau modèle sans poids fait revenir le bouton, pour lui seul.
 *
 * Étape 602 : fichier de Léo du 20/12 (jaris-vitesses-2026-12-20.json, 21 modèles). Seul qwen4:35b-a3b garde
 * l'estimation (37,5) au lieu de sa mesure (23,3) : voir MODEL_MEMORY_16K_GB (hardwareScan.ts), qui porte les mêmes
 * chiffres (imposé par test-hardwarescan-memory.mjs). Étape 613 : Mistral 5 Nano (jaris-vitesses-2026-12-23.json).
 */
export const PUBLISHED_MEMORY: Record<string, number> = {
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 2.2,
  'lfm3:1.7b': 2.2,
  'lfm3-vl:2b': 2.9,
  'nemotron-3-nano:4b': 3.9,
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 6.0,
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': 6.2,
  'gemma4:e4b': 8.2,
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 8.3,
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': 9.9,
  'muse-glimmer:30b': 18.5,
  'qwen3.8:27b': 18.8,
  'north-mini-code-1.0': 19.5,
  'muse-glimmer-1.5:30b-q4_K': 20.0,
  'inkling-2-mini:26b-a5b-iq4_NL': 20.4,
  'gemma4:26b': 20.7,
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 23.6,
  'gemma4:31b': 24.0,
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': 24.8,
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': 25.0,
  'nemotron-3.5-lightning:30b': 25.7,
  'qwen4:35b-a3b': 37.5,
  'mistral-5-nano:95b-a7b-q4_K_M': 50.3
}
