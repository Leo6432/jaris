/**
 * Étape 517 (Léo : « je vais te donner les résultats et personne ne va faire de test : quand il installe, il voit tous
 * les scores, de duel, de vitesse, de tout ; l'utilisateur ne fait rien ») : les vitesses mesurées par Léo avec le test
 * de vitesse (mêmes questions pour tous, shared/localSpeed.ts), publiées dans Jaris pour TOUT LE MONDE. Recopiées du
 * fichier qu'il m'a envoyé (jaris-vitesses-2026-11-23.json, arrondies au dixième) — seule source de ces chiffres.
 * Étape 539 : complétées par jaris-vitesses-2026-11-29.json (les 54 modèles de Jaris ; les 41 premiers inchangés).
 * Étape 555 : réduites aux 14 modèles notés par Artificial Analysis (les autres ont quitté le catalogue).
 *
 * Ce sont des tokens écrits par seconde sur SA machine (`PUBLISHED_SPEED_REFERENCE`) : un modèle plus gros que sa carte
 * graphique y débordait sur la RAM, donc sa vitesse ne dit rien d'un PC à grosse carte. hardwareScan.ts ne s'en sert
 * pour choisir que si le modèle tenait dans cette carte ; l'écran les montre toutes, avec la machine de mesure.
 * Une vitesse mesurée sur CE PC (test de vitesse) passe toujours avant.
 */
export const PUBLISHED_SPEED_REFERENCE = {
  gpu: 'NVIDIA GeForce RTX 3070',
  vramGb: 8,
  ramGb: 63,
  // 41 premiers modèles : Ollama 0.40.16, Jaris 0.76.1, le 23/11 ; les 13 suivants : Ollama 0.40.18, Jaris 0.84.2 ;
  // étape 556 : LFM3-VL 2B et Nemotron 3 Nano 4B, Ollama 0.40.18, Jaris 0.94.1, le 04/12 (jaris-vitesses-2026-12-04.json) ;
  // étape 558 : MiniCPM5-15B, K2 Horizon MoVA et Qwen4 35B, Ollama 0.40.21, Jaris 0.94.1, les 04-05/12
  // (jaris-vitesses-2026-12-05.json) ; étape 574 : Nanbeige4.3-3B, Ollama 0.40.21, Jaris 0.100.2, le 09/12
  // (jaris-vitesses-2026-12-09.json) ; étape 600 : Muse Glimmer 1.5, Ollama 0.40.25, Jaris 0.107.1, le 20/12
  // (jaris-vitesses-2026-12-20.json) ; étape 613 : Mistral 5 Nano, Ollama 0.40.25, Jaris 0.112.1, le 23/12
  // (jaris-vitesses-2026-12-23.json).
  ollama: '0.40.25',
  jaris: '0.112.1',
  testVersion: 1,
  measuredAt: '2026-12-23'
} as const

export const PUBLISHED_SPEEDS: Record<string, number> = {
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': 227.8,
  'lfm3:1.7b': 150.0,
  // Étape 556 : mesurés par Léo le 04/12 (jaris-vitesses-2026-12-04.json).
  'lfm3-vl:2b': 192.4,
  'nemotron-3-nano:4b': 98.1,
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': 69.4,
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': 29.0,
  'qwen3.8:27b': 4.7,
  'muse-glimmer:30b': 4.0,
  'gemma4:e4b': 89.5,
  // Étape 539 : les 13 derniers modèles de Jaris, mesurés du 24 au 29/11 (jaris-vitesses-2026-11-29.json).
  'north-mini-code-1.0': 32.2,
  'inkling-2-mini:26b-a5b-iq4_NL': 9.6,
  'gemma4:26b': 37.1,
  'gemma4:31b': 5.0,
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 3.3,
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': 3.2,
  'nemotron-3.5-lightning:30b': 33.4,
  // Étape 558 : mesurés par Léo après la mise à jour d'Ollama en 0.40.21 (jaris-vitesses-2026-12-05.json).
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': 68.2,
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': 18.7,
  'qwen4:35b-a3b': 26.1,
  // Étape 574 : mesuré par Léo (jaris-vitesses-2026-12-09.json, 57,22 tokens/s).
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': 57.2,
  // Étape 600 : mesuré par Léo (jaris-vitesses-2026-12-20.json, 4,59 tokens/s) — plus gros que sa carte de 8 Go, il y
  // déborde sur la RAM, comme les autres modèles de 27 à 33 Md (3 à 5 tokens/s).
  'muse-glimmer-1.5:30b-q4_K': 4.6,
  // Étape 613 : mesuré par Léo (jaris-vitesses-2026-12-23.json, 28,31 tokens/s) — 50 Go, presque tout dans la RAM, mais
  // seulement 6,7 Md de paramètres actifs par mot : six fois plus vite que Muse Glimmer 1.5 (20 Go) sur le même PC.
  'mistral-5-nano:95b-a7b-q4_K_M': 28.3
}

/**
 * Étape 555 : modèles ajoutés au catalogue APRÈS la dernière mesure de Léo — sans vitesse publiée (« — » à l'écran)
 * jusqu'à son prochain fichier du test de vitesse. Sur un PC qui les a mesurés lui-même, leur vitesse s'affiche. Un
 * modèle de Jaris est soit ici, soit dans PUBLISHED_SPEEDS (vérifié par test), jamais oublié sans le dire.
 */
// Étape 598 : Muse Glimmer 1.5 y était, le temps que Léo le mesure. Étape 600 : mesuré. Étape 607 : Mistral 5 Nano,
// mesuré à l'étape 613.
export const SPEEDS_TO_MEASURE: readonly string[] = []
