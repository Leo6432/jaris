import { useCallback, useEffect, useMemo, useState } from 'react'
import { thinkLabel, type ThinkValue } from '../../shared/effort'
import type { ModelChoiceInfo, ModelChoiceMode } from '../../shared/ipc'
import jarisLogo from '@/assets/jaris-logo-64.png'
import { modelTitle } from '../../shared/modelNames'
import { modelMaker, type ModelMaker } from '@/lib/modelMakers'
import { usePickerPanel } from '@/lib/usePickerPanel'
import { t } from '@/lib/i18n'

/**
 * Modèle et réflexion (« think »), présentés comme le panneau de ChatGPT — étapes 191 à 193.
 *
 * Étape 193 (Léo, capture de ChatGPT à l'appui) : le panneau affiche DÈS l'ouverture le modèle (clic → liste),
 * et en dessous seulement ce que CE modèle sait faire (shared/effort.ts, d'après `/api/show`) :
 *   - des niveaux (qwen3.8 : off · low · medium · xhigh) → l'icône de raisonnement et la barre, un cran par
 *     niveau réel du modèle ;
 *   - avec ou sans (qwen3.5, gemma4) → l'icône de raisonnement et un interrupteur ;
 *   - rien (qwen3-coder) → ni icône, ni barre : juste « ne réfléchit pas ».
 * En Chat/Vocal Auto, le modèle change selon la question : rien d'exact à proposer, il faut choisir un modèle.
 * L'éclair de l'étape 191 est retiré : il ne voulait rien dire.
 *
 * Étape 617 (Léo, capture d'une autre application) : le logo du créateur et le vrai nom du modèle, sur le bouton comme
 * dans la liste, qui propose maintenant tous les modèles installés (filtre par créateur, recherche). La réflexion ne
 * change pas : la barre pour un modèle à niveaux, le cerveau pour un modèle « avec ou sans ».
 */
interface Props {
  mode: ModelChoiceMode
  disabled?: boolean
}

const AUTO = ''

function ChevronIcon({ direction = 'down' }: { direction?: 'down' | 'right' | 'left' }): JSX.Element {
  const d = direction === 'down' ? 'M6 9l6 6 6-6' : direction === 'right' ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

function ResetIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12a8 8 0 1 0 2.3-5.6" />
      <path d="M4 4v4h4" />
    </svg>
  )
}

/** Icône « raisonnement » (un cerveau) : affichée seulement pour un modèle qui sait réfléchir. */
function ReasoningIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
      <path d="M12 5v13" />
    </svg>
  )
}

function CheckIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7" />
    </svg>
  )
}

/** Le logo du créateur du modèle ; l'orbe de Jaris en Auto ; un cube pour un modèle au créateur inconnu. */
function ModelLogo({ model, maker = model ? modelMaker(model) : null, size }: { model: string | null; maker?: ModelMaker | null; size: number }): JSX.Element {
  if (model && !maker) {
    return (
      <svg className="model-logo model-logo--unknown" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
        <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
      </svg>
    )
  }
  const shape = maker?.tile ? ' model-logo--tile' : maker?.id === 'qwen' ? ' model-logo--lift' : ''
  return <img className={`model-logo${shape}`} src={maker?.logo ?? jarisLogo} width={size} height={size} alt="" draggable={false} />
}

export default function ModelEffortPicker({ mode, disabled = false }: Props): JSX.Element {
  const [info, setInfo] = useState<ModelChoiceInfo | null>(null)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'think' | 'model'>('think')
  const [error, setError] = useState<string | null>(null)
  const [makerId, setMakerId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  // Centré sur le bouton sans sortir de la fenêtre, fermé au clic dehors/Échap (étapes 200-201, src/lib).
  const { rootRef, panelRef, panelStyle } = usePickerPanel(open, setOpen, [view, info, makerId, query])
  /** Étape 201 (Léo) : en Code, pas de choix de modèle — toujours le modèle Code, comme Image avec le sien. */
  const locked = mode === 'code'

  const load = useCallback(async () => {
    try {
      setInfo(await window.jaris.getModelChoice(mode))
    } catch {
      // L'affichage précédent reste : Auto est de toute façon le comportement par défaut côté main.
    }
  }, [mode])

  useEffect(() => {
    void load()
  }, [load])
  // Étape 216 : choisi depuis le téléphone, le même réglage s'affiche ici sans rouvrir le mode.
  useEffect(() => window.jaris.onModelChoiceChanged?.(() => void load()), [load])

  // Étape 202 (Léo : « quand on ouvre Jaris on ne peut pas changer de modèle, c'est grisé, je dois aller sur
  // Chat et revenir ») : au lancement, Ollama ne répond pas encore quand ce bouton demande la liste des modèles.
  // Il était grisé jusqu'à ce qu'un changement d'onglet le recrée. Il redemande maintenant toutes les 3 s tant
  // qu'Ollama n'a pas répondu, puis s'arrête.
  const ollamaMissing = info === null || info.installed === null
  useEffect(() => {
    if (!ollamaMissing) return
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [ollamaMissing, load])

  const selected = info?.selected ?? AUTO
  const role = info?.roles?.find((r) => r.value === selected)
  /** Le modèle affiché sur le bouton ; null en Auto (il change selon la question). */
  const currentModel = locked ? (info?.autoModel ?? null) : selected === AUTO ? null : (role?.model ?? selected.replace(/:latest$/, ''))
  const modelLabel = currentModel ? modelTitle(currentModel) : locked ? t('app.mode.code') : t('picker.auto')
  const thinking = info?.thinking ?? null
  const kind = thinking?.kind ?? null
  const canThink = kind === 'levels' || kind === 'toggle'
  const thinkSelected = thinking?.selected ?? null
  const options = thinking?.options ?? []

  /** Vrai si l'action est passée ; sinon son message s'affiche dans le panneau. */
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setError(null)
    let done = true
    try {
      await action()
    } catch (err) {
      done = false
      setError(err instanceof Error ? err.message : String(err))
    }
    void load()
    return done
  }

  const chooseModel = async (value: string): Promise<void> => {
    // Nouveau modèle : sa réflexion repart en Auto (le main fait pareil), en attendant ses vrais choix.
    setInfo((prev) => (prev ? { ...prev, selected: value === AUTO ? null : value, thinking: null } : prev))
    if (value !== AUTO) setView('think')
    const done = await run(() => window.jaris.setModelChoice(mode, value === AUTO ? null : value))
    // Auto : aucune réflexion à régler ensuite, le panneau a fini.
    if (done && value === AUTO) setOpen(false)
  }

  const chooseThink = (value: ThinkValue | null): Promise<boolean> => {
    setInfo((prev) => (prev?.thinking ? { ...prev, thinking: { ...prev.thinking, selected: value } } : prev))
    return run(() => window.jaris.setThinkChoice(mode, value))
  }

  const index = thinkSelected === null ? -1 : options.findIndex((option) => option.value === thinkSelected)
  const onSliderKey = (event: React.KeyboardEvent): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const from = index === -1 ? Math.floor(options.length / 2) : index
    const next = Math.max(0, Math.min(options.length - 1, from + (event.key === 'ArrowRight' ? 1 : -1)))
    void chooseThink(options[next].value)
  }

  // Étape 198 (Léo : « ça fait Auto / Vision », « auto auto, sans rien ») : le titre est le niveau de réflexion
  // quand on en a choisi un, sinon le modèle lui-même ; la ligne du dessous ne répète jamais le titre.
  const levelChosen = canThink && thinkSelected !== null
  const title = levelChosen ? thinkLabel(thinkSelected) : modelLabel

  // Une ligne par modèle : le même peut tenir plusieurs rôles (« Moyen · Élevé »), et les autres modèles installés suivent.
  const rows = useMemo(() => {
    const byModel = new Map<string, { model: string; values: string[]; roles: string[]; installed: boolean }>()
    for (const r of info?.roles ?? []) {
      const row = byModel.get(r.model) ?? { model: r.model, values: [], roles: [], installed: r.installed }
      row.values.push(r.value)
      row.roles.push(r.label)
      byModel.set(r.model, row)
    }
    for (const { model } of info?.models ?? []) if (!byModel.has(model)) byModel.set(model, { model, values: [model], roles: [], installed: true })
    return [...byModel.values()]
  }, [info])
  const roleLabel = rows.find((row) => row.model === currentModel)?.roles.join(' · ')
  const makers = useMemo(() => {
    const found = new Map<string, ModelMaker>()
    for (const row of rows) {
      const maker = modelMaker(row.model)
      if (maker) found.set(maker.id, maker)
    }
    return [...found.values()]
  }, [rows])
  const wanted = query.trim().toLowerCase()
  const shown = rows.filter((row) => {
    const maker = modelMaker(row.model)
    if (makerId && maker?.id !== makerId) return false
    return !wanted || [modelTitle(row.model), ...row.roles, maker?.maker, maker?.family].some((text) => text?.toLowerCase().includes(wanted))
  })
  const shownMaker = makers.find((maker) => maker.id === makerId) ?? null

  return (
    <div className="effort-picker" ref={rootRef}>
      <button
        type="button"
        className={`effort-picker__trigger effort-picker__trigger--model${open ? ' effort-picker__trigger--open' : ''}`}
        onClick={() => {
          if (!open) {
            // Rien à régler (Auto, ou un modèle qui ne réfléchit pas) : la liste des modèles tout de suite.
            setView(locked || canThink ? 'think' : 'model')
            setMakerId(null)
            setQuery('')
            void load()
          }
          setOpen(!open)
        }}
        disabled={disabled || info?.installed === null}
        title={info?.installed === null ? t('picker.ollamaDown') : t('picker.label')}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <ModelLogo model={currentModel} size={18} />
        <span className="effort-picker__model">{modelLabel}</span>
        {thinkSelected !== null && <span className="effort-picker__effort">{thinkLabel(thinkSelected)}</span>}
        <ChevronIcon />
      </button>

      {open && (
        <div
          ref={panelRef}
          className={`effort-picker__panel${view === 'model' ? ' model-menu' : ''}`}
          role="dialog"
          aria-label={t(view === 'model' ? 'picker.selectModel' : 'picker.label')}
          style={panelStyle}
        >
          {view === 'think' ? (
            <>
              <div className="effort-picker__head">
                {kind === 'toggle' ? (
                  // Modèle « avec ou sans » : on clique directement sur le cerveau (étape 194, Léo).
                  <button
                    type="button"
                    className={`effort-picker__head-icon effort-picker__brain${thinkSelected === true ? ' effort-picker__brain--on' : ''}`}
                    onClick={() => void chooseThink(thinkSelected !== true)}
                    aria-pressed={thinkSelected === true}
                    aria-label={t('picker.think.label')}
                    title={thinkSelected === true ? t('picker.think.on') : t('picker.think.off')}
                  >
                    <ReasoningIcon />
                  </button>
                ) : (
                  // Étape 195 (Léo) : le cerveau ne sert qu'à dire « réfléchit ou pas » ; un modèle à niveaux a
                  // déjà sa barre, un modèle sans réflexion n'a rien : place vide, le titre reste centré.
                  <span className="effort-picker__head-icon" aria-hidden="true" />
                )}
                <div className="effort-picker__head-text">
                  <span className="effort-picker__current">{title}</span>
                  {locked ? (
                    // Le modèle Code ne se change pas : affiché, jamais cliquable (ni flèche, ni liste).
                    levelChosen && <span className="effort-picker__model-link effort-picker__model-link--fixed">{modelLabel}</span>
                  ) : (
                    <button type="button" className="effort-picker__model-link" onClick={() => setView('model')} title={thinking?.model}>
                      <ModelLogo model={currentModel} size={14} />
                      <span className="effort-picker__model-role">{levelChosen ? modelLabel : t('picker.chooseModel')}</span>
                      {levelChosen && roleLabel && <span className="effort-picker__model-name">· {roleLabel}</span>}
                      <ChevronIcon direction="right" />
                    </button>
                  )}
                </div>
                {canThink ? (
                  <button
                    type="button"
                    className="effort-picker__reset"
                    onClick={() => void chooseThink(null)}
                    disabled={thinkSelected === null}
                    title={t('picker.think.auto.title')}
                    aria-label={t('picker.think.auto')}
                  >
                    <ResetIcon />
                  </button>
                ) : (
                  <span />
                )}
              </div>

              {kind === 'levels' && (
                <div
                  className={`effort-picker__slider${index >= 0 ? ' effort-picker__slider--filled' : ''}`}
                  // La barre se remplit jusqu'au cran choisi (étape 194, Léo : « ça doit remplir avant »).
                  style={{ '--fill': options.length > 1 && index >= 0 ? index / (options.length - 1) : 0 } as React.CSSProperties}
                  role="slider"
                  tabIndex={0}
                  aria-label={t('picker.think.level')}
                  aria-valuemin={0}
                  aria-valuemax={options.length - 1}
                  aria-valuenow={index === -1 ? undefined : index}
                  aria-valuetext={title}
                  onKeyDown={onSliderKey}
                >
                  {options.map((option, i) => (
                    <button
                      key={String(option.value)}
                      type="button"
                      tabIndex={-1}
                      className={`effort-picker__step${i === index ? ' effort-picker__step--active' : i < index ? ' effort-picker__step--filled' : ''}`}
                      onClick={() => void chooseThink(option.value)}
                      title={option.label}
                      aria-label={option.label}
                    />
                  ))}
                </div>
              )}
              {kind === 'levels' && (
                <div className="effort-picker__scale" aria-hidden="true">
                  <span>{options[0]?.label}</span>
                  <span>{options[options.length - 1]?.label}</span>
                </div>
              )}



              {/* Étape 196 (Léo) : pas de phrase pour un modèle qui ne réfléchit pas, le titre « Sans réflexion » suffit. */}
            </>
          ) : (
            <>
              <div className="model-menu__rail">
                {[null, ...makers].map((maker) => (
                  <button
                    key={maker?.id ?? 'all'}
                    type="button"
                    className="model-menu__maker"
                    aria-pressed={(maker?.id ?? null) === makerId}
                    onClick={() => setMakerId(maker?.id ?? null)}
                    title={maker?.maker ?? t('picker.allModels')}
                    aria-label={maker?.maker ?? t('picker.allModels')}
                  >
                    <ModelLogo model={null} maker={maker} size={20} />
                  </button>
                ))}
              </div>
              <div className="model-menu__main">
                <label className="model-menu__search">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-4-4" />
                  </svg>
                  <input className="model-menu__input" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('models.search')} />
                </label>
                <div className="model-menu__head">
                  <strong>{shownMaker?.family ?? t('picker.allModels')}</strong>
                  {shownMaker && shownMaker.maker !== shownMaker.family && <span>{shownMaker.maker}</span>}
                </div>
                <ul className="model-menu__list">
                  {!makerId && !wanted && (
                    <li>
                      <button type="button" className="model-menu__row" aria-pressed={selected === AUTO} onClick={() => void chooseModel(AUTO)}>
                        <ModelLogo model={null} size={18} />
                        <span className="model-menu__name">{t('picker.auto')}</span>
                        <span className="model-menu__role">{t('picker.auto.hint')}</span>
                        <span className="model-menu__check">{selected === AUTO && <CheckIcon />}</span>
                      </button>
                    </li>
                  )}
                  {shown.map((row) => {
                    const chosen = currentModel === row.model
                    return (
                      <li key={row.model}>
                        <button
                          type="button"
                          className="model-menu__row"
                          aria-pressed={chosen}
                          // Déjà choisi : on revient à son réglage, sans effacer la réflexion choisie pour lui.
                          onClick={() => (chosen ? setView('think') : void chooseModel(row.values[0]))}
                          disabled={!row.installed}
                          title={row.installed ? row.model : t('picker.notInstalled.title', { model: row.model })}
                        >
                          <ModelLogo model={row.model} size={18} />
                          <span className="model-menu__name">{modelTitle(row.model)}</span>
                          <span className="model-menu__role">{row.installed ? row.roles.join(' · ') : t('picker.notInstalled')}</span>
                          <span className="model-menu__check">{chosen && <CheckIcon />}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
                {error && <p className="effort-picker__error">{error}</p>}
                {shown.length === 0 && <p className="model-menu__none">{t('models.search.none', { query: query.trim() })}</p>}
              </div>
            </>
          )}
          {error && view === 'think' && <p className="effort-picker__error">{error}</p>}
        </div>
      )}
    </div>
  )
}
