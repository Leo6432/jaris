/**
 * Étape 601 (Léo : « fais-moi un bouton pour tout retester les poids, pour être sûr pour tous les modèles » ; « poids il
 * fait poids et vitesse fait vitesse » ; « quand ça va être mesuré », le bouton s'en va) : le poids RÉEL de chaque
 * modèle (mémoire prise une fois chargé, contexte du test), mesuré par Léo avec le bouton « Mesurer le poids » et
 * recopié du fichier qu'il envoie — seule source de ces chiffres, comme les vitesses (shared/publishedSpeeds.ts).
 *
 * Vide tant qu'il n'a pas envoyé son fichier : le bouton est alors proposé pour tous les modèles. Un modèle qui a son
 * poids ici n'est plus proposé ; un nouveau modèle sans poids fait revenir le bouton, pour lui seul.
 */
export const PUBLISHED_MEMORY: Record<string, number> = {}
