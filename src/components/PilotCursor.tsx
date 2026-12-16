import { useEffect, useState } from 'react'
import type { PilotCursorState } from '../../shared/ipc'

/**
 * Étape 588 — la souris de Jaris pendant qu'il pilote l'écran (pilotCursor.ts). Léo : « je veux une souris » (pas une
 * orbe en plus du widget) et « la popup dans le truc noir » :
 * - `PilotArrow` : une flèche de souris aux couleurs de Jaris (cyan, comme le scan), contour blanc et ombre pour
 *   rester visible sur n'importe quelle page ; son bout est au coin haut-gauche de la fenêtre (4 px du bord) ;
 * - `PilotQuestion` : la question « Oui / Non » avant une action qui ne s'annule pas, DANS le widget (« mets la popup
 *   dans le truc noir ») ; `PilotConfirm`, la même seule en haut de l'écran quand le widget n'est pas affiché.
 */
export function PilotArrow(): JSX.Element {
  useEffect(() => {
    document.documentElement.classList.add('body--scan')
    document.body.classList.add('body--scan')
  }, [])
  return (
    <svg className="pilot-arrow" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
      <path
        d="M4 4 L4 30 L11 23.5 L15.5 34 L20.5 32 L16 21.5 L25.5 21.5 Z"
        fill="#37e2ff"
        stroke="#ffffff"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** La question elle-même : le texte, « Non » et « Oui » (Léo : ni cadre dans le cadre, ni point). */
function QuestionCard({ confirm, inline }: { confirm: NonNullable<PilotCursorState['confirm']>; inline?: boolean }): JSX.Element {
  return (
    <div className={`pilot-confirm${inline ? ' pilot-confirm--inline' : ''}`} role="alertdialog" aria-label={confirm.question}>
      <p className="pilot-confirm__question">{confirm.question}</p>
      <div className="pilot-confirm__actions">
        <button type="button" className="pilot-confirm__no" onClick={() => window.jaris.answerPilotCursor(false)}>
          {confirm.no}
        </button>
        <button type="button" className="pilot-confirm__yes" onClick={() => window.jaris.answerPilotCursor(true)}>
          {confirm.yes}
        </button>
      </div>
    </div>
  )
}

/** La question en cours, reçue du processus principal (`null` = aucune). */
export function usePilotQuestion(initial?: PilotCursorState): PilotCursorState['confirm'] {
  const [state, setState] = useState<PilotCursorState>(initial ?? { confirm: null })
  useEffect(() => window.jaris?.onPilotCursor?.(setState), [])
  return state.confirm
}

/**
 * Léo : « mets la popup dans le truc noir » puis « quand tu demandes un truc, il n'y a pas Arrêter et Ouvrir le Chat,
 * il n'y a que la demande » — la question s'affiche DANS le widget, à la place de ses boutons habituels (le widget
 * qui l'affiche les cache, voir ChatWidget.tsx). Rien quand il n'y a pas de question.
 */
export function PilotQuestion({ confirm }: { confirm: PilotCursorState['confirm'] }): JSX.Element | null {
  return confirm ? <QuestionCard confirm={confirm} inline /> : null
}

/** Secours, quand le widget n'est pas à l'écran (grande fenêtre ouverte) : la même question, seule, en haut de l'écran. */
export function PilotConfirm({ initial }: { initial?: PilotCursorState }): JSX.Element {
  const confirm = usePilotQuestion(initial)
  useEffect(() => {
    document.documentElement.classList.add('body--scan')
    document.body.classList.add('body--scan')
  }, [])
  return confirm ? <QuestionCard confirm={confirm} /> : <div />
}

/** La bonne partie selon l'adresse de la fenêtre (`?part=arrow|confirm`, donnée par pilotCursor.ts). */
export default function PilotCursor(): JSX.Element {
  const part = new URLSearchParams(window.location.search).get('part')
  return part === 'confirm' ? <PilotConfirm /> : <PilotArrow />
}
