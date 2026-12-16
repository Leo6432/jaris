import { useEffect, useState } from 'react'
import type { PilotCursorState } from '../../shared/ipc'

/**
 * Étape 588 — la souris de Jaris pendant qu'il pilote l'écran (pilotCursor.ts). Léo : « je veux une souris » (pas une
 * orbe en plus du widget) et « la popup en haut, sur le widget ». Deux fenêtres à part, transparentes :
 * - `PilotArrow` : une flèche de souris aux couleurs de Jaris (cyan, comme le scan), contour blanc et ombre pour
 *   rester visible sur n'importe quelle page ; son bout est au coin haut-gauche de la fenêtre (4 px du bord) ;
 * - `PilotConfirm` : la question « Oui / Non » avant une action qui ne s'annule pas, posée sous le widget.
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

export function PilotConfirm({ initial }: { initial?: PilotCursorState }): JSX.Element {
  const [state, setState] = useState<PilotCursorState>(initial ?? { confirm: null })

  useEffect(() => {
    document.documentElement.classList.add('body--scan')
    document.body.classList.add('body--scan')
    return window.jaris?.onPilotCursor?.(setState)
  }, [])

  if (!state.confirm) return <div />
  return (
    <div className="pilot-confirm" role="alertdialog" aria-label={state.confirm.question}>
      <span className="pilot-confirm__dot" aria-hidden="true" />
      <p className="pilot-confirm__question">{state.confirm.question}</p>
      <div className="pilot-confirm__actions">
        <button type="button" className="pilot-confirm__no" onClick={() => window.jaris.answerPilotCursor(false)}>
          {state.confirm.no}
        </button>
        <button type="button" className="pilot-confirm__yes" onClick={() => window.jaris.answerPilotCursor(true)}>
          {state.confirm.yes}
        </button>
      </div>
    </div>
  )
}

/** La bonne partie selon l'adresse de la fenêtre (`?part=arrow|confirm`, donnée par pilotCursor.ts). */
export default function PilotCursor(): JSX.Element {
  const part = new URLSearchParams(window.location.search).get('part')
  return part === 'confirm' ? <PilotConfirm /> : <PilotArrow />
}
