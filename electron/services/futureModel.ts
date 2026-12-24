import { FUTURE_MAX_BYTES, FUTURE_MODEL_URL, readFutureModel, type FutureView } from '../../shared/futureModel'

/**
 * Étape 614 : où en est le futur modèle de Jaris — la lecture du petit fichier public que son entraînement renvoie tout
 * seul (shared/futureModel.ts). Lu seulement quand la page « Futur Jaris » le demande (à son ouverture, puis toutes les
 * 10 minutes tant qu'elle reste ouverte) : aucune lecture au démarrage, aucune en arrière-plan.
 *
 * Une lecture qui échoue (pas d'Internet, fichier illisible) garde le dernier état connu et le dit (`failed`).
 */

/** Une réponse qui ne vient pas reste au plus tant de temps en attente. */
export const FUTURE_TIMEOUT_MS = 15_000
/** Deux demandes rapprochées (page rouverte, deux fenêtres) ne font qu'une lecture. */
export const FUTURE_FRESH_MS = 60_000

type Fetcher = (url: string, init: { signal: AbortSignal; redirect: 'follow'; headers: Record<string, string> }) => Promise<{
  ok: boolean
  status: number
  text: () => Promise<string>
}>

let fetcher: Fetcher = (url, init) => fetch(url, init)
let view: FutureView = { model: null, failed: false }
let readAt = 0
let pending: Promise<FutureView> | null = null

/** Pour les tests uniquement. */
export function setFutureFetchForTests(next: Fetcher | null): void {
  fetcher = next ?? ((url, init) => fetch(url, init))
  view = { model: null, failed: false }
  readAt = 0
  pending = null
}

async function read(): Promise<FutureView> {
  try {
    const response = await fetcher(FUTURE_MODEL_URL, { signal: AbortSignal.timeout(FUTURE_TIMEOUT_MS), redirect: 'follow', headers: { Accept: 'application/json' } })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const text = await response.text()
    if (text.length > FUTURE_MAX_BYTES) throw new Error('fichier trop gros')
    const model = readFutureModel(JSON.parse(text))
    if (!model) throw new Error('fichier inattendu')
    view = { model, failed: false }
  } catch {
    // Le dernier état lu reste affiché : une coupure d'Internet n'efface pas ce qu'on savait.
    view = { model: view.model, failed: true }
  }
  readAt = Date.now()
  return view
}

/** Où en est le futur modèle. Relit le fichier public s'il n'a pas été lu depuis une minute. */
export function futureModelView(): Promise<FutureView> {
  if (pending) return pending
  if (readAt && Date.now() - readAt < FUTURE_FRESH_MS) return Promise.resolve(view)
  pending = read().finally(() => {
    pending = null
  })
  return pending
}
