import type { AppVersionStatus, OllamaVersionStatus } from '../../shared/ipc'

/**
 * Étape 593 (Léo : « on n'est pas prévenu quand il y a une mise à jour sur le Microsoft Store, et quand il faut mettre
 * à jour Ollama ») — trois causes, lues dans le code :
 *  1. Jaris ne cherchait une mise à jour qu'UNE fois, au lancement. Or il reste ouvert des jours (lancé avec Windows,
 *     replié en widget) : une version sortie après le lancement n'était jamais annoncée.
 *  2. Les deux bandeaux ne sont que dans la grande fenêtre (jamais dans le widget) : fenêtre fermée, rien à voir.
 *  3. L'écran lisait l'état d'Ollama une seule fois, parfois avant la fin de la vérification : bandeau jamais affiché.
 *
 * Ici : la vérification est refaite toutes les quelques heures, et une notification Windows prévient UNE fois par
 * version trouvée — sauf si la grande fenêtre est devant (le bandeau y suffit). Module pur : main.ts fournit les
 * vérifications, la notification et le minuteur.
 *
 * Ollama (Léo : « quand tu mets à jour Jaris, ça met à jour Ollama, pour n'avoir qu'un truc à mettre à jour ») : quand
 * Jaris a son propre Ollama, il ne prévient plus — il télécharge la nouvelle version en arrière-plan
 * (`prepareOllama`), prise au prochain lancement de Jaris. Il ne prévient que si ça échoue, ou si Jaris utilise encore
 * l'Ollama de Windows (qu'il ne met pas à jour tout seul).
 */
export const UPDATE_RECHECK_MS = 4 * 60 * 60_000

export type UpdateKind = 'app' | 'ollama'

export interface UpdateWatchDeps {
  /** Vérifie pour de vrai (jamais le cache) ; `error` : la vraie raison d'un échec. */
  checkApp: () => Promise<{ status: AppVersionStatus | null; error: string | null }>
  /** Relance la comparaison d'Ollama ; son résultat arrive par `ollamaStatus`. */
  checkOllama: () => Promise<void>
  /** Télécharge la nouvelle version de l'Ollama de Jaris en arrière-plan ; `error` : la vraie raison d'un échec. */
  prepareOllama: () => Promise<{ ready: string } | { error: string } | null>
  /** Prévient l'utilisateur (notification Windows). */
  notify: (kind: UpdateKind, current: string, latest: string) => void
  /** La grande fenêtre est affichée devant : son bandeau prévient déjà. */
  bannerVisible: () => boolean
  /** Diffuse le nouvel état de Jaris à l'écran (bandeau, Options). */
  onAppStatus: (status: AppVersionStatus) => void
  /** Une vérification automatique qui échoue ne dérange personne, mais sa raison est gardée (journal). */
  onError?: (kind: UpdateKind, error: string) => void
  setInterval?: (run: () => void, ms: number) => unknown
}

export interface UpdateWatch {
  /** Lance la surveillance périodique (la première vérification est celle du démarrage, faite ailleurs). */
  start: () => void
  /** Un état de Jaris vient d'être lu (démarrage, bouton d'Options, minuteur). */
  appStatus: (status: AppVersionStatus | null) => void
  /** Un état d'Ollama vient d'être lu. */
  ollamaStatus: (status: OllamaVersionStatus | null) => void
  /** Une passe complète, tout de suite (minuteur ; tests). */
  recheck: () => Promise<void>
}

export function createUpdateWatch(deps: UpdateWatchDeps): UpdateWatch {
  // Une notification par version annoncée et par lancement : jamais la même deux fois, mais une plus récente repasse.
  const announced: Record<UpdateKind, string | null> = { app: null, ollama: null }
  let running = false
  // Étape 594 : un essai de téléchargement par PASSE de vérification (au lancement, puis toutes les quelques heures) —
  // un raté (Internet coupé) est donc retenté à la passe suivante, sans jamais boucler : l'état rediffusé après un
  // échec ne relance rien.
  let prepareAllowed = true

  function announce(kind: UpdateKind, current: string | null | undefined, latest: string | null | undefined, outdated: boolean): void {
    if (!outdated || !latest) return
    if (announced[kind] === latest) return
    // Fenêtre devant : le bandeau prévient. On ne retient PAS la version : fenêtre refermée sans mise à jour, la
    // prochaine passe préviendra par notification.
    if (deps.bannerVisible()) return
    announced[kind] = latest
    deps.notify(kind, current ?? '', latest)
  }

  const watch: UpdateWatch = {
    start() {
      ;(deps.setInterval ?? setInterval)(() => void watch.recheck(), UPDATE_RECHECK_MS)
    },
    appStatus(status) {
      if (!status) return
      announce('app', status.current, status.latest, status.outdated)
    },
    ollamaStatus(status) {
      if (!status || !status.outdated || !status.latest) return
      // L'Ollama de Windows n'est jamais mis à jour tout seul : on prévient, comme avant.
      if (!status.embedded) {
        announce('ollama', status.current, status.latest, status.outdated)
        return
      }
      // L'Ollama de Jaris se met à jour tout seul : rien à annoncer tant que ça marche. `autoFailed` (plusieurs échecs
      // de suite, ou une version qui ne démarre pas) : on prévient — et on continue d'essayer aux passes suivantes.
      if (status.autoFailed) announce('ollama', status.current, status.latest, status.outdated)
      if (status.ready || !prepareAllowed) return
      prepareAllowed = false
      void deps
        .prepareOllama()
        .then((result) => {
          if (result && 'error' in result) deps.onError?.('ollama', result.error)
        })
        .catch((err) => deps.onError?.('ollama', err instanceof Error ? err.message : String(err)))
    },
    async recheck() {
      if (running) return
      running = true
      try {
        try {
          const { status, error } = await deps.checkApp()
          if (status) {
            deps.onAppStatus(status)
            watch.appStatus(status)
          } else if (error) deps.onError?.('app', error)
        } catch (err) {
          deps.onError?.('app', err instanceof Error ? err.message : String(err))
        }
        try {
          prepareAllowed = true
          await deps.checkOllama()
        } catch (err) {
          deps.onError?.('ollama', err instanceof Error ? err.message : String(err))
        }
      } finally {
        running = false
      }
    }
  }
  return watch
}
