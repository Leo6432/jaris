import { useEffect, useRef, useState } from 'react'
import { traceBox } from '../../shared/circle'
import JarisOrb from './JarisOrb'
import { t } from '@/lib/i18n'

/**
 * Étape 542 (Léo : « dès qu'on appuie ça se fige, l'écran, et on peut entourer, et la souris va lancer un trait
 * derrière elle pour bien voir ce que tu as montré à Jaris » ; prototype validé) : l'écran figé de « Montrer à Jaris ».
 * Une fenêtre plein écran à part (circleCapture.ts) : la capture figée, un voile, le bord lumineux, la consigne, et le
 * trait turquoise de l'orbe qui suit la souris. Échap ou clic droit annule. La découpe se fait dans le main.
 */

const TEAL = '#33e6c8'
/** Le temps de voir la zone choisie se détacher avant que l'écran redevienne normal. */
const CLOSE_DELAY_MS = 280

type Point = [number, number]

function drawTrace(ctx: CanvasRenderingContext2D, points: Point[], closed: boolean, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height)
  if (points.length === 0) return
  const path = (): void => {
    ctx.beginPath()
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    if (closed) ctx.closePath()
  }
  if (closed) {
    // Hors de la zone : plus sombre ; dedans, l'écran tel quel.
    ctx.save()
    ctx.fillStyle = 'rgba(0, 0, 0, 0.4)'
    ctx.fillRect(0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-out'
    path()
    ctx.fill()
    ctx.restore()
  }
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  // Trois passes : un halo large, le trait turquoise, un cœur presque blanc — le « trait lumineux de l'orbe ».
  ctx.save()
  ctx.strokeStyle = 'rgba(51, 230, 200, 0.35)'
  ctx.lineWidth = 14
  ctx.shadowColor = TEAL
  ctx.shadowBlur = 24
  path()
  ctx.stroke()
  ctx.restore()
  ctx.save()
  ctx.strokeStyle = TEAL
  ctx.lineWidth = 4.5
  ctx.shadowColor = TEAL
  ctx.shadowBlur = 14
  path()
  ctx.stroke()
  ctx.restore()
  ctx.save()
  ctx.strokeStyle = 'rgba(235, 255, 252, 0.95)'
  ctx.lineWidth = 1.6
  path()
  ctx.stroke()
  ctx.restore()
  if (!closed) {
    const [x, y] = points[points.length - 1]
    ctx.save()
    ctx.fillStyle = '#eafffb'
    ctx.shadowColor = TEAL
    ctx.shadowBlur = 22
    ctx.beginPath()
    ctx.arc(x, y, 5, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
}

export default function CircleCapture(): JSX.Element {
  const [frame, setFrame] = useState<string | null>(null)
  const [closed, setClosed] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const points = useRef<Point[]>([])
  const drawing = useRef(false)
  const queued = useRef(false)
  const finished = useRef(false)

  useEffect(() => {
    let alive = true
    void window.jaris
      .getCircleFrame()
      .then((image) => {
        if (!alive) return
        if (image) setFrame(image)
        else window.jaris.circleCancel()
      })
      .catch(() => window.jaris.circleCancel())
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') window.jaris.circleCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      alive = false
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const context = (): CanvasRenderingContext2D | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const ratio = window.devicePixelRatio || 1
    const width = window.innerWidth
    const height = window.innerHeight
    if (canvas.width !== Math.round(width * ratio)) {
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
    }
    const ctx = canvas.getContext('2d')
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0)
    return ctx
  }

  const redraw = (isClosed: boolean): void => {
    const ctx = context()
    if (ctx) drawTrace(ctx, points.current, isClosed, window.innerWidth, window.innerHeight)
  }

  const onMouseDown = (event: React.MouseEvent): void => {
    if (event.button !== 0 || finished.current) return
    drawing.current = true
    setClosed(false)
    points.current = [[event.clientX, event.clientY]]
    redraw(false)
  }

  const onMouseMove = (event: React.MouseEvent): void => {
    if (!drawing.current) return
    points.current.push([event.clientX, event.clientY])
    // Un dessin par image affichée, pas par mouvement de souris : le trait reste fluide sur un grand écran.
    if (queued.current) return
    queued.current = true
    requestAnimationFrame(() => {
      queued.current = false
      redraw(false)
    })
  }

  const onMouseUp = (event: React.MouseEvent): void => {
    if (event.button !== 0 || !drawing.current) return
    drawing.current = false
    // Un clic ou un trait minuscule n'est pas une zone : le trait s'efface, on recommence.
    if (!traceBox(points.current)) {
      points.current = []
      redraw(false)
      return
    }
    finished.current = true
    setClosed(true)
    redraw(true)
    const trace = points.current.map(([x, y]) => [Math.round(x), Math.round(y)] as Point)
    setTimeout(() => window.jaris.circleDone(trace, { width: window.innerWidth, height: window.innerHeight }), CLOSE_DELAY_MS)
  }

  return (
    <div
      className={`circle-capture${frame ? ' circle-capture--ready' : ''}`}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onContextMenu={(event) => {
        event.preventDefault()
        window.jaris.circleCancel()
      }}
    >
      {frame && <img className="circle-capture__frame" src={frame} alt="" draggable={false} />}
      <div className={`circle-capture__veil${closed ? ' circle-capture__veil--clear' : ''}`} />
      <canvas ref={canvasRef} className="circle-capture__trace" />
      <div className="circle-capture__edge" />
      <div className="circle-capture__hint" role="status">
        {/* Étape 543 (Léo : « à gauche il y a un petit rond opaque, fais le logo de Jaris ») : l'orbe de Jaris. */}
        <span className="circle-capture__logo" aria-hidden="true">
          <JarisOrb emotion="idle" size={22} />
        </span>
        {t('show.hint')}
        <span className="circle-capture__cancel">{t('show.cancelHint')}</span>
      </div>
    </div>
  )
}
