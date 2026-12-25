/**
 * Étape 555 (Léo : « on enlève les scores duel et les duels et le score UGI et on utilise Artificial Analysis, et ceux
 * qui n'ont pas de score on les supprime » ; prévenu que les conditions d'Artificial Analysis réservent la
 * redistribution à une licence, il a décidé : « on utilise quand même, ce ne sont que des chiffres ») : la note de chaque
 * modèle de Jaris, recopiée À LA MAIN depuis le graphique d'Artificial Analysis envoyé par Léo (jamais lue par un
 * robot sur leur site : leurs conditions l'interdisent). Source citée partout où une note s'affiche.
 *
 * - Une seule note : l'Artificial Analysis Intelligence Index v5.0.2 (graphique « Intelligence Index: Score »,
 *   04/12/2026), pour TOUS les rôles, Code compris (Léo : « on va utiliser Artificial Analysis Intelligence Index v5.0.2,
 *   il met que c'est un benchmark aussi de code »).
 * - Le graphique de Léo est la liste complète (Léo : « je t'ai donné tous les modèles ») : un modèle de Jaris qui n'y
 *   est pas a été retiré du catalogue (hardwareScan.ts).
 * - Variante prise pour un modèle qui en a plusieurs (« low / medium / high / non-reasoning ») : celle réglée comme Jaris
 *   la fait tourner (réflexion moyenne), sinon la seule publiée.
 * Un modèle absent de cette table n'est jamais choisi (hardwareScan.ts).
 */
export const SCORES_SOURCE = {
  /** Nom affiché à l'écran (nom propre, jamais traduit). */
  name: 'Artificial Analysis Intelligence Index v5.0.2',
  url: 'https://artificialanalysis.ai',
  /** Date du relevé des notes (« Notes : …, relevées le … » sous les tableaux). */
  readOn: '2026-12-21'
} as const

/**
 * Étape 556 (Léo : « mets dernière actualisation du tableau le … et on change chaque fois qu'on ajoute ou change des
 * scores », puis « ou un score vitesse ajouté », et « tu la mets si on touche au tableau ») : la date affichée en haut du
 * Classement. Elle ne change QUE quand le tableau change : une note (MODEL_SCORES) ou une vitesse publiée
 * (PUBLISHED_SPEEDS, shared/publishedSpeeds.ts) ajoutée, retirée ou modifiée — jamais à une simple mise à jour de Jaris.
 * Imposé par scripts/test-model-scores-date.mjs : les empreintes ci-dessous doivent correspondre aux deux tables ; quand
 * le test échoue, mettre `on` à la date du jour (et SCORES_SOURCE.readOn si ce sont les notes), puis les empreintes
 * qu'il donne.
 */
export const TABLE_UPDATED = { on: '2026-12-23', scores: 'f2f9510c4075', speeds: 'aa5758b1a4d7' } as const

export interface ModelScore {
  /** Nom du modèle chez Artificial Analysis (pour relire la note). */
  sourceName: string
  intelligence: number
}

export const MODEL_SCORES: Readonly<Record<string, ModelScore>> = {
  'qwen3.8:27b': { sourceName: 'Qwen3.8 27B (medium)', intelligence: 18 },
  'inkling-2-mini:26b-a5b-iq4_NL': { sourceName: 'Inkling 2 Mini', intelligence: 20 },
  'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': { sourceName: 'Nanbeige4.3-33B', intelligence: 20 },
  // Étape 573 : note donnée par Léo le 09/12 (« 15 »).
  'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M': { sourceName: 'Nanbeige4.3-3B', intelligence: 15 },
  'hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M': { sourceName: 'K2 Horizon 32B', intelligence: 14 },
  'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M': { sourceName: 'K2 Horizon 7B', intelligence: 11 },
  'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M': { sourceName: 'K2 Horizon 3.7B', intelligence: 8 },
  'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M': { sourceName: 'K2 Horizon 0.9B', intelligence: 3 },
  'muse-glimmer:30b': { sourceName: 'Muse Glimmer (high)', intelligence: 6 },
  // Étapes 590 et 598 : capture de Léo du 19/12 (page « Muse Glimmer 1.5 », seule variante publiée : xhigh).
  'muse-glimmer-1.5:30b-q4_K': { sourceName: 'Muse Glimmer 1.5 (xhigh)', intelligence: 31 },
  // Étape 607 : 35,6 dans l'annonce de Mistral (Intelligence Index v5.0.2, tableau repris sur la fiche d'Ollama), arrondi
  // comme les autres notes. Pas une capture de Léo : à confirmer sur sa prochaine. Étape 618 (Léo) : « Preview », Mistral ne
  // l'a sorti qu'en version d'essai le 17/12 (fiche d'Ollama) — à retirer du nom le jour de la version finale.
  'mistral-5-nano:95b-a7b-q4_K_M': { sourceName: 'Mistral 5 Nano Preview', intelligence: 36 },
  'lfm3:1.7b': { sourceName: 'LFM3-1.7B', intelligence: 6 },
  'nemotron-3.5-lightning:30b': { sourceName: 'Nemotron 3.5 Lightning', intelligence: 6 },
  'gemma4:e4b': { sourceName: 'Gemma 4 E4B', intelligence: 5 },
  'gemma4:31b': { sourceName: 'Gemma 4 31B', intelligence: 4 },
  'gemma4:26b': { sourceName: 'Gemma 4 26B A4B', intelligence: 4 },
  // Cohere North Mini Code : seule version publiée, 1.0 (le tag de la bibliothèque Ollama).
  'north-mini-code-1.0': { sourceName: 'North Mini Code', intelligence: 3 },
  // Étape 555 (Léo : « oui, ajoute-le ») : le seul petit modèle noté qui lit les images (Vision des petits PC).
  'lfm3-vl:2b': { sourceName: 'LFM3-VL-2B', intelligence: 2 },
  // Étape 555 (Léo : « ajoute tous les modèles de l'image à moins de 40B ») : les autres modèles du graphique font 116 Md
  // de paramètres ou plus.
  'qwen4:35b-a3b': { sourceName: 'Qwen4 35B A3B (xhigh)', intelligence: 25 },
  'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': { sourceName: 'K2 Horizon MoVA 36B A4B', intelligence: 14 },
  'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': { sourceName: 'MiniCPM5-15B-A2.5B', intelligence: 11 },
  'nemotron-3-nano:4b': { sourceName: 'Nemotron 3 Nano 4B', intelligence: 2 }
}
