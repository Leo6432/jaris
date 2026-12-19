import { t } from '@/lib/i18n'

/** Vrai pour un modèle pris dans la bibliothèque d'Ollama, faux pour un fichier chargé depuis Hugging Face (hf.co/…). */
export function isOllamaLibraryModel(model: string): boolean {
  return !model.startsWith('hf.co/')
}

/**
 * Étape 590 (Léo : « ajoute un petit badge au modèle quand c'est Ollama, et quand c'est Hugging Face rien ») : la
 * provenance d'un modèle, lue dans son identifiant. Un seul composant pour tous les écrans qui listent des modèles.
 */
export function ModelSourceBadge({ model }: { model: string }): JSX.Element | null {
  if (!isOllamaLibraryModel(model)) return null
  return (
    <span className="model-source-badge" title={t('models.source.ollama.title')}>
      {t('models.source.ollama')}
    </span>
  )
}
