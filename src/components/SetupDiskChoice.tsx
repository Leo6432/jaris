import { useEffect, useState } from 'react'
import { t } from '@/lib/i18n'
import { formatBytes } from '../../shared/formatBytes'
import { migrateLegacyCodeConversations } from '../lib/codeConversations'
import StoreDiskSteps from './StoreDiskSteps'

/** Le disque d'un dossier, tel que dans l'Explorateur (« C: ») ; le dossier lui-même hors Windows. */
export function diskOf(dir: string): string {
  return /^(?:\\\\\?\\)?([A-Za-z]:)/.exec(dir)?.[1]?.toUpperCase() ?? dir
}

const ICON_DISK = 'M4 6h16v12H4zM4 14h16M16.5 16.5h.01M7 10h6'

/**
 * Étape 567 (Léo : « on peut pas ajouter ça dès le début ? », après un utilisateur dont le disque C: était plein ; puis
 * « c'est moche, la page fait une page nom et après disque ») : un écran à lui, juste après le prénom et AVANT toute
 * installation — le disque où Jaris va tout ranger (moteur, Python, modèles), sa place libre, et « Changer de disque… ».
 * C'est le même « Déplacer » qu'Options → Général (tout ou rien, place vérifiée, puis Jaris redémarre) : à ce moment-là il
 * n'y a presque rien à copier. Dossier illisible : l'écran se passe tout seul (le choix reste dans Options).
 * Version Store (étape 621) : c'est Windows qui change Jaris de disque, le bouton montre comment.
 */
export default function SetupDiskChoice({ onContinue }: { onContinue: () => void }): JSX.Element | null {
  const [disk, setDisk] = useState<{ dir: string; freeBytes: number | null } | null>(null)
  const [moving, setMoving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [steps, setSteps] = useState(false)

  useEffect(() => {
    let alive = true
    Promise.resolve()
      .then(() => window.jaris.getModelsLocationStatus())
      .then((status) => {
        if (!alive) return
        if (status?.dir) setDisk({ dir: status.dir, freeBytes: status.freeBytes ?? null })
        else onContinue()
      })
      .catch(() => alive && onContinue())
    return () => {
      alive = false
    }
  }, [onContinue])

  useEffect(() => {
    if (!moving) return
    return window.jaris.onModelsLocationProgress?.((line) => setMessage(line))
  }, [moving])

  if (!disk) return null
  const change = (): void => {
    setMessage(null)
    setMoving(true)
    migrateLegacyCodeConversations()
      .then((saved) => {
        if (!saved) {
          setMessage(t('options.folder.codeNotSaved'))
          return
        }
        return window.jaris.chooseModelsLocation().then(({ message: result }) => setMessage(result || null))
      })
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)))
      .finally(() => setMoving(false))
  }
  return (
    <div className="app">
      <div className="app__onboarding setup-disk">
        <h1>{t('setup.disk.title')}</h1>
        <p>{t('setup.disk.intro')}</p>
        <div className="setup-disk__card">
          <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICON_DISK} />
          </svg>
          <div className="setup-disk__info">
            <strong>{t('setup.disk.drive', { drive: diskOf(disk.dir) })}</strong>
            {disk.freeBytes !== null && <span>{t('setup.disk.free', { free: formatBytes(disk.freeBytes) })}</span>}
          </div>
          <button
            type="button"
            className="setup-disk__change"
            onClick={window.jaris.storeBuild ? () => setSteps((open) => !open) : change}
            aria-expanded={window.jaris.storeBuild ? steps : undefined}
            disabled={moving}
          >
            {moving && !window.jaris.storeBuild ? t('options.folder.moving') : t('setup.disk.change')}
          </button>
        </div>
        {steps && <StoreDiskSteps onOpen={change} busy={moving} />}
        {message && (
          <p className="setup-disk__message" role="status">
            {message}
          </p>
        )}
        <button type="button" className="setup-disk__continue" onClick={onContinue} disabled={moving}>
          {t('common.continue')}
        </button>
      </div>
    </div>
  )
}
