import type { ReactNode } from 'react'
import { t } from '@/lib/i18n'

export interface HomeIdea {
  text: string
  icon?: ReactNode
}

/**
 * Étape 606 : quelques idées sous le champ d'un écran vide. Un clic remplit le champ sans rien envoyer : l'idée se
 * change avant de partir (« 20 minutes » au lieu de 45), et une vidéo de plusieurs minutes ne se lance jamais par
 * erreur. Le même composant pour le Chat, le Code et la Vidéo.
 */
export default function HomeIdeas({ ideas, onPick }: { ideas: HomeIdea[]; onPick: (text: string) => void }): JSX.Element {
  return (
    <div className="home-ideas" role="group" aria-label={t('home.ideas')}>
      {ideas.map((idea) => (
        <button
          key={idea.text}
          type="button"
          className="home-ideas__idea"
          onClick={(event) => {
            onPick(idea.text)
            // Le champ prend la main : on envoie l'idée, ou on la complète. Celui de CE panneau (les autres modes
            // restent montés, cachés).
            const field = event.currentTarget.closest('.chat-panel, .code-chat, .code-panel')?.querySelector<HTMLTextAreaElement>('.composer textarea')
            requestAnimationFrame(() => {
              field?.focus()
              field?.setSelectionRange(field.value.length, field.value.length)
            })
          }}
        >
          {idea.icon}
          <span>{idea.text}</span>
        </button>
      ))}
    </div>
  )
}
