import { useEffect, useRef, useState } from 'react'
import { formatModelName } from '../lib/formatModelName'
import { ipcErrorMessage } from '../lib/ipcError'
import { formatDecimal, t } from '@/lib/i18n'
import type { SpeedTestEvent, SpeedTestModel } from '../../shared/ipc'

/**
 * Étape 601 (Léo : « fais-moi un bouton pour tout retester les poids, pour être sûr pour tous les modèles » ; « poids il
 * fait poids et vitesse fait vitesse ») : mesure la mémoire que chaque modèle prend VRAIMENT une fois chargé — sans
 * poser les questions du test de vitesse. Même moteur (speedTest.ts, mode `weigh`), même arrêt, même fichier à envoyer.
 *
 * Comme le test de vitesse, le bouton n'est là que tant qu'il sert : pour les modèles dont Jaris ne publie pas encore
 * le poids (shared/publishedMemory.ts). Poids publiés pour tous : il disparaît ; un nouveau modèle le fait revenir.
 */
type Row = { model: string; memoryGb?: number; vramGb?: number; reason?: string }
type Phase = 'idle' | 'confirming' | 'running' | 'done' | 'error' | 'stopped'

const gb = (value: number): string => t('unit.gb', { value: formatDecimal(value) })

export default function WeighTest({ onTested, reloadKey = 0 }: { onTested?: () => void; reloadKey?: number }): JSX.Element | null {
  const [models, setModels] = useState<SpeedTestModel[] | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [percent, setPercent] = useState(0)
  const [current, setCurrent] = useState(() => t('runtime.preparing'))
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState<string | null>(null)

  const reload = (): Promise<void> =>
    window.jaris
      .getSpeedTestModels()
      .then(setModels)
      .catch(() => setModels([]))

  useEffect(() => {
    if (phase !== 'running') void reload()
  }, [reloadKey])

  // L'écoute est posée dès l'ouverture (jamais après le lancement : les premiers évènements seraient perdus, étape 526) ;
  // seuls les évènements d'une mesure lancée d'ici comptent.
  const listening = useRef(false)
  useEffect(() => {
    return window.jaris.onSpeedTestEvent((event: SpeedTestEvent) => {
      if (!listening.current) return
      if (event.type === 'progress') {
        if (event.total > 0) setPercent(Math.min(100, Math.round((event.done / event.total) * 100)))
      } else if (event.type === 'downloading') {
        setCurrent(t('speed.downloading', { model: formatModelName(event.model, { quant: false }), percent: event.percent }))
      } else if (event.type === 'weighing') {
        setCurrent(t('weigh.weighing', { model: formatModelName(event.model, { quant: false }) }))
      } else if (event.type === 'weighed') {
        setRows((prev) => [...prev.filter((r) => r.model !== event.model), { model: event.model, memoryGb: event.memoryGb, vramGb: event.vramGb }])
      } else if (event.type === 'skipped') {
        setRows((prev) => [...prev.filter((r) => r.model !== event.model), { model: event.model, reason: event.reason }])
      }
    })
  }, [])

  if (!models || models.length === 0) return null
  // À mesurer : ni mesuré sur ce PC, ni publié par Jaris. Mesuré ici mais pas encore publié : le fichier reste à envoyer.
  const unpublished = models.filter((m) => !m.memoryPublished)
  const toWeigh = unpublished.filter((m) => m.memoryGb === null)
  const measuredHere = unpublished.filter((m) => m.memoryGb !== null).length
  if (phase === 'idle' && unpublished.length === 0) return null
  // Tout est déjà mesuré ici : le bouton remesure tout (« pour être sûr »).
  const chosen = toWeigh.length > 0 ? toWeigh : unpublished
  const downloadGb = chosen.filter((m) => !m.installed).reduce((sum, m) => sum + m.sizeGb, 0)

  const run = async (): Promise<void> => {
    listening.current = true
    setPhase('running')
    setPercent(0)
    setRows([])
    setError(null)
    setStopping(false)
    setExported(null)
    setCurrent(t('runtime.preparing'))
    try {
      const result = await window.jaris.runSpeedTest(chosen.map((m) => m.model), 'weigh')
      if (result.stopped) setPhase('stopped')
      else {
        setPercent(100)
        setPhase('done')
      }
    } catch (err) {
      setError(ipcErrorMessage(err))
      setPhase('error')
    } finally {
      listening.current = false
      setStopping(false)
      await reload()
      onTested?.()
    }
  }

  const exportResults = async (): Promise<void> => {
    setExporting(true)
    setExported(null)
    try {
      const result = await window.jaris.exportSpeedResults()
      if (result.empty) setExported(t('speed.exportEmpty'))
      else if (result.saved) setExported(t('speed.exported', { models: result.models ?? 0 }))
      else if (result.error) setExported(t('unscored.exportFailed', { error: result.error }))
    } catch (err) {
      setExported(t('unscored.exportFailed', { error: ipcErrorMessage(err) }))
    } finally {
      setExporting(false)
    }
  }

  const stop = async (): Promise<void> => {
    setStopping(true)
    await window.jaris.stopSpeedTest().catch(() => {})
  }

  return (
    <div className="weigh-test">
      <div className="weigh-test__buttons">
        {phase === 'idle' && (
          <button className="options-menu__action weigh-test__start" onClick={() => setPhase('confirming')} title={t('weigh.title', { count: chosen.length })}>
            {t('weigh.button')}
          </button>
        )}
        {measuredHere > 0 && phase !== 'running' && phase !== 'confirming' && (
          <button className="options-menu__action weigh-test__export" onClick={() => void exportResults()} disabled={exporting}>
            {exporting ? t('common.loading') : t('unscored.export')}
          </button>
        )}
      </div>
      {exported && (
        <p className="options-menu__unscored-text weigh-test__note" role="status">
          {exported}
        </p>
      )}

      {phase === 'confirming' && (
        <div className="options-menu__unscored-confirm weigh-test__panel">
          <p className="options-menu__unscored-title">{t('weigh.title', { count: chosen.length })}</p>
          <p>{t('weigh.explain')}</p>
          {downloadGb > 0 && <p>{t('weigh.confirmDownload', { size: gb(downloadGb) })}</p>}
          <p>{t('speed.confirmQuiet')}</p>
          <div className="options-menu__unscored-actions">
            <button className="options-menu__action" onClick={() => void run()}>
              {t('unscored.start')}
            </button>
            <button className="options-menu__action" onClick={() => setPhase('idle')}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {phase !== 'idle' && phase !== 'confirming' && (
        <div className="options-menu__progress weigh-test__panel">
          <div className="options-menu__progress-label">
            {phase === 'running' ? current : phase === 'done' ? t('weigh.done') : phase === 'stopped' ? t('weigh.stopped') : t('unscored.interrupted')}
          </div>
          <div className="options-menu__progress-bar">
            <div className="options-menu__progress-bar-fill" style={{ width: `${percent}%` }} />
          </div>
          {rows.length > 0 && (
            <ul className="options-menu__unscored-results">
              {rows.map((row) => (
                <li key={row.model}>
                  {t('common.labelValue', {
                    label: formatModelName(row.model, { quant: false }),
                    value:
                      row.memoryGb !== undefined
                        ? t('weigh.result', { memory: gb(row.memoryGb), vram: gb(row.vramGb ?? 0) })
                        : t('unscored.skipped', { reason: row.reason ?? t('unscored.unknownReason') })
                  })}
                </li>
              ))}
            </ul>
          )}
          {phase === 'error' && error && <p className="options-menu__error">{error}</p>}
          <div className="options-menu__unscored-actions">
            {phase === 'running' ? (
              <button className="options-menu__action options-menu__action--stop" onClick={() => void stop()} disabled={stopping}>
                {stopping ? t('unscored.stopping') : t('unscored.stop')}
              </button>
            ) : (
              <button className="options-menu__action" onClick={() => setPhase('idle')}>
                {t('common.close')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
