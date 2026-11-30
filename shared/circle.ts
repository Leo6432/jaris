/**
 * Étape 542 (« Montrer à Jaris ») : de la trace entourée à la souris à la zone découpée dans la capture figée. Pur et
 * partagé : l'écran dessine la trace (CircleCapture.tsx), le main découpe la capture en pixels réels (circleCapture.ts).
 */

/** Marge autour de la trace, en pixels d'écran (CSS) : le trait est dessiné sur le bord de ce qu'on montre. */
export const CIRCLE_PADDING = 8
/** En dessous (largeur ou hauteur, pixels CSS), c'est un clic ou un trait raté, pas une zone : on recommence. */
export const CIRCLE_MIN_SIZE = 24
/** Largeur maximale envoyée au modèle de vision — même limite que les captures d'écran (vision.ts). */
export const CIRCLE_MAX_WIDTH = 1280

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** La boîte (pixels CSS) qui contient toute la trace, ou `null` si elle est trop petite pour être une zone. */
export function traceBox(points: ReadonlyArray<readonly [number, number]>): Rect | null {
  const valid = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
  if (valid.length < 3) return null
  const xs = valid.map(([x]) => x)
  const ys = valid.map(([, y]) => y)
  const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
  return box.width < CIRCLE_MIN_SIZE || box.height < CIRCLE_MIN_SIZE ? null : box
}

/**
 * La zone à découper dans la capture (pixels de l'image), marge comprise et gardée dans l'image. La fenêtre de
 * l'écran figé couvre tout l'écran : capture et fenêtre ont les mêmes proportions, d'où un facteur par axe.
 */
export function cropRect(
  points: ReadonlyArray<readonly [number, number]>,
  viewport: { width: number; height: number },
  image: { width: number; height: number }
): Rect | null {
  const box = traceBox(points)
  if (!box || viewport.width <= 0 || viewport.height <= 0) return null
  const sx = image.width / viewport.width
  const sy = image.height / viewport.height
  const left = Math.max(0, Math.floor((box.x - CIRCLE_PADDING) * sx))
  const top = Math.max(0, Math.floor((box.y - CIRCLE_PADDING) * sy))
  const right = Math.min(image.width, Math.ceil((box.x + box.width + CIRCLE_PADDING) * sx))
  const bottom = Math.min(image.height, Math.ceil((box.y + box.height + CIRCLE_PADDING) * sy))
  if (right - left < 1 || bottom - top < 1) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}
