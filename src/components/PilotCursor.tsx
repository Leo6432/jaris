import { useEffect, useState } from 'react'
import type { PilotCursorState } from '../../shared/ipc'
import JarisOrb from './JarisOrb'

/** Taille de l'orbe-souris : assez grande pour se voir, assez petite pour ne rien cacher de ce qu'elle vise. */
export const PILOT_ORB_SIZE = 44
/** L'orbe se tient à cette distance du point visé, en diagonale : le bouton visé reste lisible. */
const ORB_OFFSET = 30
/** Écart entre l'orbe et la bulle. */
const GAP = 8

/**
 * Étape 588 — l'orbe-souris de Jaris pendant qu'il pilote l'écran (pilotCursor.ts) : un petit point sur l'endroit
 * visé (le bout de la « souris »), la même orbe que l'accueil en petit juste à côté (cyan, la couleur du scan, sur un
 * disque sombre qui la garde visible sur une page blanche), et la bulle « Oui / Non » avant une action qui ne
 * s'annule pas. Fenêtre à part, transparente ; l'orbe et la bulle se mettent du côté où il reste de la place (le
 * coin du point visé, `ox`/`oy`, est choisi par le processus principal).
 */
export default function PilotCursor({ initial }: { initial?: PilotCursorState }): JSX.Element {
  const [state, setState] = useState<PilotCursorState>(initial ?? { ox: 16, oy: 16, confirm: null })

  useEffect(() => {
    document.documentElement.classList.add('body--scan')
    document.body.classList.add('body--scan')
    return window.jaris?.onPilotCursor?.(setState)
  }, [])

  // Point près du bord droit : orbe et bulle à gauche ; près du bas : au-dessus.
  const toLeft = state.ox > window.innerWidth / 2
  const above = state.oy > window.innerHeight / 2
  const cx = state.ox + (toLeft ? -ORB_OFFSET : ORB_OFFSET)
  const cy = state.oy + (above ? -ORB_OFFSET : ORB_OFFSET)
  const half = PILOT_ORB_SIZE / 2
  return (
    <div className="pilot-cursor">
      <span className="pilot-cursor__tip" style={{ left: state.ox, top: state.oy }} />
      <div className="pilot-cursor__orb" style={{ left: cx - half, top: cy - half }}>
        <JarisOrb emotion="listening" size={PILOT_ORB_SIZE - 8} />
      </div>
      {state.confirm && (
        <div
          className="pilot-cursor__bubble"
          role="alertdialog"
          aria-label={state.confirm.question}
          style={{
            ...(toLeft
              ? { right: window.innerWidth - (cx - half - GAP), maxWidth: cx - half - GAP }
              : { left: cx + half + GAP, maxWidth: window.innerWidth - (cx + half + GAP) }),
            ...(above ? { bottom: window.innerHeight - (cy + half) } : { top: cy - half })
          }}
        >
          <p className="pilot-cursor__question">{state.confirm.question}</p>
          <div className="pilot-cursor__actions">
            <button type="button" className="pilot-cursor__no" onClick={() => window.jaris.answerPilotCursor(false)}>
              {state.confirm.no}
            </button>
            <button type="button" className="pilot-cursor__yes" onClick={() => window.jaris.answerPilotCursor(true)}>
              {state.confirm.yes}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
