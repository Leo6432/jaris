/**
 * Étape 614 (Léo : « tu enlèves en bas à gauche Machine… », puis, après un essai d'entraînement sur le PC de chacun : « tu
 * vas mettre dans le harness Futur Jaris, juste que le modèle arrive bientôt, il est à combien d'entraînement sur 100, et le
 * benchmark, et on l'actualise tout seul, pendant que je fais sur mon PC ou sur plusieurs GPU ») : la page « Futur Jaris ».
 *
 * Jaris aura son propre modèle (dépôt jaris-WorldModel). Pendant que Léo l'entraîne, le programme d'entraînement renvoie
 * tout seul un petit fichier PUBLIC de nombres (jaris/annonce.py) : l'avancement et les notes à l'examen à 4 niveaux. Jaris
 * le relit quand la page est ouverte. Rien n'est envoyé : c'est une simple lecture, comme une page web.
 *
 * Ce fichier vient d'Internet : chaque champ est revérifié ici, et un fichier qui n'a pas la bonne forme n'affiche rien.
 */

/** Le fichier public (un dépôt de données sur Hugging Face). Lu seulement par le processus principal (futureModel.ts). */
export const FUTURE_MODEL_URL = 'https://huggingface.co/datasets/Jaris53/jaris-suivi/resolve/main/suivi.json'
/** La page ouverte relit le fichier à cet intervalle ; l'entraînement ne le renvoie pas plus souvent que toutes les 10 minutes. */
export const FUTURE_REFRESH_MS = 10 * 60_000
/** Un fichier de quelques kilo-octets : au-delà, ce n'est pas le nôtre. */
export const FUTURE_MAX_BYTES = 200_000
/** Au plus tant de points sur la courbe. */
export const FUTURE_EXAMS_SHOWN = 240

/** Un examen à 4 niveaux : où en était l'entraînement (de 0 à 1), la note sur 100, puis Français, Compréhension, Savoir, Code. */
export interface FutureExam {
  progress: number
  score: number
  levels: [number, number, number, number]
}

export interface FutureModel {
  /** Part de l'entraînement déjà faite, de 0 à 1. */
  progress: number
  /** Nombre de paramètres du modèle, s'il est connu. */
  parameters: number | null
  /** Quand le fichier a été écrit (millisecondes), s'il le dit de façon crédible. */
  updatedAt: number | null
  exams: FutureExam[]
}

/** Ce que la page montre : le dernier fichier lu (même ancien), et si la dernière lecture a échoué. */
export interface FutureView {
  model: FutureModel | null
  failed: boolean
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function within(value: unknown, low: number, high: number): number | null {
  const n = finite(value)
  return n !== null && n >= low && n <= high ? n : null
}

function readExam(value: unknown): FutureExam | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const progress = within(raw.avancement, 0, 1)
  const score = within(raw.note, 0, 100)
  if (progress === null || score === null || !Array.isArray(raw.niveaux) || raw.niveaux.length !== 4) return null
  const levels = raw.niveaux.map((v) => within(v, 0, 100))
  if (levels.some((v) => v === null)) return null
  return { progress, score, levels: levels as FutureExam['levels'] }
}

/** Garde `limit` points bien répartis, toujours le premier et le dernier. */
export function spread<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items
  const step = (items.length - 1) / (limit - 1)
  return Array.from({ length: limit }, (_, i) => items[Math.round(i * step)])
}

/** Le fichier public, revérifié ; `null` s'il n'a pas la forme attendue (jamais d'état inventé). */
export function readFutureModel(value: unknown, now = Date.now()): FutureModel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const progress = within(raw.avancement, 0, 1)
  if (raw.modele !== 'Jaris' || progress === null || !Array.isArray(raw.examens)) return null
  const written = finite(raw.maj)
  const exams = raw.examens
    .map(readExam)
    .filter((e): e is FutureExam => e !== null)
    .sort((a, b) => a.progress - b.progress)
  const parameters = within(raw.parametres, 1, 1e12)
  return {
    progress,
    parameters: parameters === null ? null : Math.round(parameters),
    // Une date dans le futur (horloge fausse, fichier trafiqué) n'est pas affichée.
    updatedAt: written !== null && written > 1.6e9 && written * 1000 <= now + 86_400_000 ? written * 1000 : null,
    exams: spread(exams, FUTURE_EXAMS_SHOWN)
  }
}

/**
 * Le niveau monte-t-il ? La moyenne des 3 premiers examens contre celle des 3 derniers : une seule note bouge d'un ou
 * deux points au hasard des questions, une moyenne beaucoup moins. `null` avant 2 examens.
 */
export const FUTURE_TREND_POINTS = 2

export function levelTrend(exams: FutureExam[]): { first: number; now: number; direction: 'up' | 'flat' | 'down' } | null {
  if (exams.length < 2) return null
  const mean = (list: FutureExam[]): number => list.reduce((sum, e) => sum + e.score, 0) / list.length
  const size = Math.min(3, Math.floor(exams.length / 2))
  const first = mean(exams.slice(0, size))
  const now = mean(exams.slice(-size))
  const direction = now - first >= FUTURE_TREND_POINTS ? 'up' : first - now >= FUTURE_TREND_POINTS ? 'down' : 'flat'
  return { first, now, direction }
}
