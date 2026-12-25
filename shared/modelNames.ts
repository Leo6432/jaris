import { MODEL_SCORES } from './modelScores'

/**
 * Le nom d'un modèle pour quelqu'un, pas pour Ollama : « Muse Glimmer 1.5 », pas « muse-glimmer-1.5:30b-q4_K ». Celui
 * d'Artificial Analysis quand le modèle est au catalogue (sans sa variante entre parenthèses), sinon l'identifiant
 * débarrassé de ce qui n'apprend rien (dépôt, « -GGUF », qualité, « :latest »).
 */
export function modelTitle(model: string): string {
  const known = MODEL_SCORES[model]?.sourceName.replace(/\s*\([^)]*\)$/, '')
  if (known) return known
  return model
    .slice(model.lastIndexOf('/') + 1)
    .replace(/:latest$/, '')
    .replace(/[:-](?:i?q\d\w*|(?:mx|nv)fp\d\w*|b?f16)$/i, '')
    .replace(/-GGUF$/i, '')
}
