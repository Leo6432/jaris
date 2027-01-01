/** Assez pour un prénom composé ; au-delà, l'accueil (« Que puis-je faire pour toi, … ? ») ne tiendrait plus. */
export const USER_NAME_MAX = 40

/**
 * Étape 623 : le prénom tel qu'il est gardé. Une seule ligne, sans caractère de contrôle : il part dans les consignes du
 * modèle (systemPrompt.ts). Vide = rien de valable, l'appelant garde l'ancien.
 */
export function cleanUserName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\s\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, USER_NAME_MAX)
    .trim()
}
