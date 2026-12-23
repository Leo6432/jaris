import { useEffect, useMemo, useState } from 'react'
import type { ModelCategory, ModelOverviewEntry, ModelOverviewResult } from '../../shared/ipc'
import { formatModelName } from '../lib/formatModelName'
import { ScoresSource, tableUpdatedDate } from './ScoresSource'
import SpeedTest from './SpeedTest'
import WeighTest from './WeighTest'
import { filterModels } from '../lib/filterModels'
import { formatDecimal, t } from '@/lib/i18n'
import { ModelSourceBadge } from './ModelSourceBadge'
import type { MessageKey } from '../../shared/i18n'
import { FUTURE_MODELS } from '../../shared/futureModels'
import { formatContext } from '../../shared/modelContexts'
import { publishedSpeedGpu, shownSpeed, speedSourceLabel } from '../lib/shownSpeed'
import { ipcErrorMessage } from '@/lib/ipcError'


/**
 * Étape 210 : mêmes mots que le choix du modèle dans le Chat et le Vocal (Faible · Moyen · Élevé). La catégorie
 * interne (hardwareScan.ts) garde ses valeurs : seul l'affichage change.
 */
const CATEGORY_LABELS: Record<ModelCategory, MessageKey> = { Rapide: 'role.flash', Moyen: 'role.medium', Puissant: 'role.large' }

/**
 * Léo : "dans model ajoute un bouton en dessous de tout les palier, tout les model et met tout les model
 * qu'on a utiliser met le score apelle outil la vram necessaire pour le model, et un score d'intelligence externe"
 * — la liste COMPLÈTE de tous les modèles candidats de Jaris (tous paliers confondus), pas seulement celui
 * réellement choisi pour la machine de l'utilisateur (déjà visible dans les paliers juste au-dessus).
 *
 * Données : `getModelOverview` (hardwareScan.ts).
 *
 * Léo, juste après avoir vu la première version : "quand on clique sur tout les models on doit ouvrire un
 * page entierement pour ça" — une simple liste dépliée EN PLACE, dans la petite carte "Ce que ta machine
 * fait tourner", tassait ~39 modèles sur 5 paliers dans le peu d'espace resté sous les paliers déjà affichés
 * juste au-dessus. Remplacé par une VRAIE page à part, sur le même principe que la page Options elle-même
 * (`createPortal`, `position: fixed; inset: 0`), empilée PAR-DESSUS elle avec un z-index plus élevé — voir
 * `.options-page--models` dans index.css — plutôt qu'un second onglet DANS Options : le bouton "Fermer"
 * revient sur la page Options exactement où elle était, sans perdre l'onglet Modèles en cours. Pas de
 * colonne de navigation à gauche comme la page Options : un seul contenu, rien à onglet ici.
 *
 * Plus d'analyse complète (retirée à l'étape 166, comme convenu avec Léo) : son analyse du 25/09/2026 est
 * recopiée dans scripts/verified-tool-scores.md, seule source des scores affichés ici. Seuls les modèles SANS
 * score peuvent encore être testés (UnscoredModelsTest, étape 168).
 *
 * Colonnes Intelligence/Vitesse (Artificial Analysis) : une VERSION ÉDITABLE directement dans le tableau a
 * existé brièvement (étape 122, système de correction manuelle par Léo, persistée dans un fichier propre à
 * sa machine) puis a été RETIRÉE le même jour, à sa demande explicite ("j'ai commencer a remplir, tu peut
 * les noter et enleve la possibilité de noter") : une fois la recherche terminée pour tous les modèles
 * (ARTIFICIAL_ANALYSIS_INTELLIGENCE_INDEX/ARTIFICIAL_ANALYSIS_SPEED, hardwareScan.ts, vérifiées un par un
 * sur artificialanalysis.ai plutôt que devinées), il a préféré un tableau à nouveau simple à lire plutôt que
 * de garder la possibilité de le modifier lui-même. Les deux colonnes redeviennent donc un simple texte en
 * lecture seule, comme le reste du tableau.
 *
 * Étape 128, Léo : "ajoute pouvoir filtrer les models par la ram, par de la moin de vram a la plus, le plus
 * rapide, le plus inteligent, le plus appelle outils" — en réalité un TRI (pas un filtre qui masquerait des
 * lignes), sur 4 colonnes déjà affichées : VRAM, appel d'outils, Intelligence, Vitesse. Un seul tableau depuis
 * l'étape 160 (tous les modèles au même endroit), donc un seul état de tri. Cliquer une deuxième fois sur la
 * même colonne inverse le sens ; changer de colonne repart d'un sens de lecture "utile" par défaut — VRAM
 * repart croissante (Léo : "de la moin de vram a la plus"), les 3 autres repartent décroissantes ("le
 * plus" rapide/intelligent/appelle outils, la meilleure valeur en tête). Une valeur absente (`null`, "Non
 * publié"/"—") retombe TOUJOURS en fin de liste, quel que soit le sens du tri — sinon un tri décroissant sur
 * "Intelligence" ferait remonter en tête tous les modèles jamais évalués par Artificial Analysis, l'inverse
 * de ce qu'on cherche à voir.
 */
/**
 * Étape 329, Léo (« il y a pas écrit le score Terminal-Bench ») : les deux mesures d'Artificial Analysis qui
 * comptent dans le choix depuis l'étape 328 ont leur colonne — Omniscience (« n'invente pas », Faible/Moyen/Élevé)
 * et Terminal-Bench 2.1 (Code) —, triables comme les autres, du meilleur au moins bon au premier clic.
 */
/**
 * Étape 555 (Léo : « on utilise Artificial Analysis ») : une seule colonne de note, l'Intelligence Index v5.0.2
 * d'Artificial Analysis, qui choisit tous les rôles (Code compris) — plus d'UGI ni de duels. Source citée sous le tableau.
 */
type SortKey = 'vramGb' | 'intelligence' | 'localSpeed' | 'contextTokens'
/** Étape 608 : le graphique garde ses trois lectures (validées par Léo) ; « Contexte » n'est qu'une colonne du tableau. */
type ChartKey = Exclude<SortKey, 'contextTokens'>
type SortState = { key: SortKey; dir: 'asc' | 'desc' } | null

/** Sens de lecture "utile" au premier clic sur chaque colonne : VRAM du plus léger au plus lourd, les 3
 * autres du meilleur au moins bon (Léo : "le plus rapide, le plus inteligent, le plus appelle outils"). */
const DEFAULT_SORT_DIR: Record<SortKey, 'asc' | 'desc'> = {
  vramGb: 'asc',
  intelligence: 'desc',
  localSpeed: 'desc',
  contextTokens: 'desc'
}

const SORT_LABELS: Record<SortKey, MessageKey> = {
  // Étape 601 : « Mémoire », comme l'onglet du graphique (la colonne dit ce que le modèle prend, carte ET RAM).
  vramGb: 'models.chart.memory',
  intelligence: 'models.sort.intelligence',
  localSpeed: 'models.sort.speed',
  contextTokens: 'models.sort.context'
}

/**
 * Étape 367 : vitesse du test sur CE PC, sinon (étape 517) celle publiée par Jaris ; « — » sans l'une ni l'autre.
 * Étape 555 (Léo : « dans vitesse ajoute GeForce RTX 3070, pour savoir sur quoi on a mesuré ») : la machine de mesure
 * écrite SOUS le chiffre, plus seulement en infobulle.
 */
/**
 * Étape 555 (Léo : « mets GeForce RTX en dessous de Vitesse, pas en dessous de tout ») : la carte de mesure des vitesses
 * publiées est écrite UNE fois, sous le titre de la colonne. Étape 557 (Léo : « enlève ce PC ») : rien sous les chiffres ;
 * l'infobulle de chaque case dit d'où vient la vitesse (publiée, ou mesurée sur ce PC).
 */
function SpeedCell({ entry }: { entry: ModelOverviewEntry }) {
  const speed = shownSpeed(entry)
  if (speed.value === null) return <td className="options-menu__col-num">—</td>
  return (
    <td className="options-menu__col-num" title={speedSourceLabel(speed.kind)}>
      {/* Étape 556 (Léo : « on doit mettre 3,3 tokens par seconde ») : l'unité avec le chiffre, comme sur « Mes modèles ». */}
      {`${formatDecimal(speed.value)} tok/s`}
    </td>
  )
}

/**
 * Étape 556 (Léo : « mets lit image avec croix ou une coche dans le tableau ») : une coche si le modèle lit les images
 * (seuls ceux-là peuvent tenir le rôle Vision), une croix sinon — dite en toutes lettres aux lecteurs d'écran.
 */
function ImagesCell({ readsImages }: { readsImages: boolean | undefined }): JSX.Element {
  const label = t(readsImages ? 'models.images.yes' : 'models.images.no')
  return (
    <td className="options-menu__col-num">
      <span className={`options-menu__images options-menu__images--${readsImages ? 'yes' : 'no'}`} role="img" aria-label={label} title={label}>
        {readsImages ? '✓' : '✗'}
      </span>
    </td>
  )
}

/** Étape 555 : une note d'Artificial Analysis, « — » quand le modèle n'en a pas. */
function ScoreCell({ value, max = 0 }: { value: number | null; max?: number }): JSX.Element {
  if (value === null) return <td className="options-menu__col-num">—</td>
  return (
    <td className="options-menu__col-num">
      {/* Étape 601 : une petite barre à gauche du chiffre, à l'échelle de la meilleure note (comme le graphique). */}
      {max > 0 && <span className="options-menu__score-bar" style={{ width: `${Math.round((value / max) * 64)}px` }} aria-hidden="true" />}
      {formatDecimal(value)}
    </td>
  )
}

function sortValue(entry: ModelOverviewEntry, key: SortKey): number | null {
  // `?? null` : une mesure absente (y compris d'une réponse plus ancienne sans ce champ) reste toujours en fin de liste.
  if (key === 'localSpeed') return shownSpeed(entry).value
  return entry[key] ?? null
}

function sortEntries(entries: ModelOverviewEntry[], sort: SortState): ModelOverviewEntry[] {
  if (!sort) return entries
  const sign = sort.dir === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    const va = sortValue(a, sort.key)
    const vb = sortValue(b, sort.key)
    // Une valeur absente reste toujours en fin de liste, dans les deux sens de tri.
    if (va === null && vb === null) return 0
    if (va === null) return 1
    if (vb === null) return -1
    return (va - vb) * sign
  })
}

function SortButton({ sortKey, sort, onSort }: { sortKey: SortKey; sort: SortState; onSort: (key: SortKey) => void }): JSX.Element {
  const active = sort?.key === sortKey
  return (
    <button type="button" className="options-menu__sort-button" onClick={() => onSort(sortKey)} aria-pressed={active}>
      {t(SORT_LABELS[sortKey])}
      {/* Indicateur TOUJOURS présent (↕ au repos), jamais seulement une fois la colonne active : sans lui,
          un titre cliquable est indiscernable d'un titre normal — c'est très exactement ce que Léo n'a pas
          vu ("je voit pas de truc pour filtrés"). */}
      <span className="options-menu__sort-arrow">{active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕'}</span>
    </button>
  )
}

/**
 * Étape 601 (maquette validée par Léo : « c'est parfait, il doit rester comme ça ») : le graphique du Classement, à la
 * manière d'Artificial Analysis — une barre par modèle, du plus grand au plus petit, la valeur au-dessus, le nom en
 * biais dessous. Trois lectures : Intelligence (par défaut), Vitesse, Mémoire. La couleur dit ce que le modèle donne sur
 * CE PC : utilisé par Jaris (accent), il tourne (gris), trop gros (gris sombre). Un modèle sans valeur n'a pas de barre.
 * Fenêtre étroite : le graphique défile de côté plutôt que d'écraser les noms.
 */
const CHART_METRICS: ChartKey[] = ['intelligence', 'localSpeed', 'vramGb']
const CHART_LABELS: Record<ChartKey, MessageKey> = { intelligence: 'models.sort.intelligence', localSpeed: 'models.chip.speed', vramGb: 'models.chart.memory' }

function chartState(entry: ModelOverviewEntry): 'used' | 'fits' | 'big' {
  if (entry.usedIn?.length) return 'used'
  return entry.fit === 'none' ? 'big' : 'fits'
}

function ModelsChart({ entries }: { entries: ModelOverviewEntry[] }): JSX.Element | null {
  const [metric, setMetric] = useState<ChartKey>('intelligence')
  const bars = useMemo(
    () =>
      entries
        .map((entry) => ({ entry, value: sortValue(entry, metric) }))
        .filter((bar): bar is { entry: ModelOverviewEntry; value: number } => bar.value !== null)
        .sort((a, b) => b.value - a.value),
    [entries, metric]
  )
  if (entries.length === 0) return null
  const max = Math.max(...bars.map((bar) => bar.value), 0)
  const shown = (value: number): string => (metric === 'vramGb' ? t('unit.gb', { value: formatDecimal(value) }) : metric === 'localSpeed' ? `${formatDecimal(value)} tok/s` : formatDecimal(value))
  return (
    <div className="models-chart">
      <div className="models-chart__head">
        <div className="models-chart__tabs" role="tablist" aria-label={t('models.sortBy')}>
          {CHART_METRICS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={metric === key} className={`models-chart__tab${metric === key ? ' models-chart__tab--on' : ''}`} onClick={() => setMetric(key)}>
              {t(CHART_LABELS[key])}
            </button>
          ))}
        </div>
        <div className="models-chart__legend">
          <span><i className="models-chart__dot models-chart__dot--used" />{t('models.chart.used')}</span>
          <span><i className="models-chart__dot models-chart__dot--fits" />{t('models.chart.fits')}</span>
          <span><i className="models-chart__dot models-chart__dot--big" />{t('models.chart.tooBig')}</span>
        </div>
      </div>
      <div className="models-chart__scroll">
        <div className="models-chart__plot" role="img" aria-label={t('models.chart.label', { metric: t(CHART_LABELS[metric]) })} style={{ minWidth: `${bars.length * 34}px` }}>
          <div className="models-chart__bars">
            {bars.map(({ entry, value }) => (
              <div key={entry.model} className={`models-chart__col models-chart__col--${chartState(entry)}`} title={`${formatModelName(entry.model, { quant: false })} — ${shown(value)}`}>
                <span className="models-chart__value">{formatDecimal(value)}</span>
                <span className="models-chart__bar" style={{ height: `${max > 0 ? Math.max(1.5, (value / max) * 100) : 0}%` }} />
              </div>
            ))}
          </div>
          <div className="models-chart__names" aria-hidden="true">
            {bars.map(({ entry }) => (
              <div key={entry.model} className={`models-chart__name models-chart__name--${chartState(entry)}`}>
                <span>{formatModelName(entry.model, { quant: false })}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <ScoresSource />
    </div>
  )
}

/**
 * Léo : « Tous les modèles » quitte les Options et devient l'écran « Classement », ouvert depuis le menu « … » de la
 * barre d'icônes (avec le Duel). Même tableau, posé dans la zone principale comme les autres écrans. Relu à chaque
 * ouverture (`active`) : un vote de duel ou un test fini depuis la dernière fois change les chiffres.
 */
export default function ModelsRanking({ active = true }: { active?: boolean }): JSX.Element {
  const [overview, setOverview] = useState<ModelOverviewResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [sort, setSort] = useState<SortState>(null)
  const [query, setQuery] = useState('')
  // La liste illisible (Ollama, fichier de scores…) se dit avec son vrai message, au lieu d'une page vide.
  const [error, setError] = useState<string | null>(null)
  // Étape 514 : relu après un test de vitesse (colonne « Vitesse sur ton PC »).
  const [refresh, setRefresh] = useState(0)
  // Étape 522 (capture de Léo : Ollama mis à jour en 0.40.18, Inkling 2 Mini absent des deux listes) : « Modèles à
  // tester » et « Vitesse à mesurer » n'étaient lues qu'une fois, à l'ouverture de l'écran (souvent avant qu'Ollama ait
  // répondu, donc version inconnue). Relues à chaque lecture du tableau : visite de la page, test de vitesse, et
  // changement de version d'Ollama.
  const [listsKey, setListsKey] = useState(0)
  useEffect(() => window.jaris.onOllamaVersionStatus(() => setRefresh((n) => n + 1)), [])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    setLoading(true)
    setError(null)
    window.jaris
      .getModelOverview()
      .then((result) => {
        if (cancelled) return
        setOverview(result)
        setListsKey((n) => n + 1)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(ipcErrorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [active, refresh])

  // Étape 601 : plus de barre « Trier par » (maquette) — le tri se fait sur les titres de colonnes. Premier clic : le
  // sens utile ; deuxième : l'autre sens ; troisième : retour à l'ordre d'origine (l'ancien bouton « Par défaut »).
  const toggleSort = (key: SortKey): void => {
    setSort((current) => {
      if (current?.key !== key) return { key, dir: DEFAULT_SORT_DIR[key] }
      if (current.dir === DEFAULT_SORT_DIR[key]) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
      return null
    })
  }

  const sortedEntries = useMemo(
    () => (overview ? sortEntries(filterModels(overview.entries, query), sort) : null),
    [overview, sort, query]
  )
  const maxIntelligence = useMemo(() => Math.max(0, ...(overview?.entries ?? []).map((entry) => entry.intelligence ?? 0)), [overview])
  // Étape 341 : les futurs modèles restent en bas, quel que soit le tri, mais suivent la recherche.
  const futureEntries = useMemo(() => filterModels(FUTURE_MODELS, query), [query])

  return (
          <div className="options-page options-page--embedded options-page--models">
            <div className="options-page__body options-page__body--models">
              {/* Une <section> nommée, pas un second <main> : la zone principale de Jaris en est déjà un. */}
              <section className="options-page__workspace" aria-label={t('models.all.label')}>
                <div className="options-page__content">
                  <div className="options-page__tab-header">
                    <h3>{t('models.candidates')}</h3>
                  </div>
                  {loading && <p className="capacity-scan__status">{t('common.loading')}</p>}
                  {error && (
                    <p className="options-menu__error" role="alert">
                      {error}
                    </p>
                  )}

                  {/* Étape 556 (Léo : « mets dernière actualisation du tableau le … ») : la date des notes, en haut. */}
                  {overview && <p className="options-menu__table-updated">{t('models.updatedOn', { date: tableUpdatedDate() })}</p>}
                  {/* Étape 533 : plus de « Modèles à tester » — nos tests ne choisissent plus les modèles (étape 555 : notes
                      d'Artificial Analysis). */}
                  {/* Étape 601 : le graphique d'abord (toujours tous les modèles : la recherche ne filtre que le tableau). */}
                  {overview && <ModelsChart entries={overview.entries} />}
                  {/* Le test de vitesse n'apparaît que pour un modèle sans vitesse (étape 542) : aujourd'hui, aucun. */}
                  {overview && <SpeedTest reloadKey={listsKey} onTested={() => setRefresh((n) => n + 1)} />}
                  {overview && (
                    <div className="options-menu__sort-bar models-tools">
                      {/* Étape 226 : la recherche ; étape 601 : à sa droite, « Mesurer le poids de tous les modèles ». */}
                      <input
                        type="search"
                        className="options-menu__model-search"
                        placeholder={t('models.search')}
                        aria-label={t('models.search')}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      <WeighTest reloadKey={listsKey} onTested={() => setRefresh((n) => n + 1)} />
                    </div>
                  )}
                  {sortedEntries && sortedEntries.length === 0 && futureEntries.length === 0 && (
                    <p className="options-menu__model-search-empty">{t('models.search.none', { query: query.trim() })}</p>
                  )}
                  {/* Étape 160 : UN seul tableau. Chaque rôle de Jaris cherche dans tous les modèles ; la colonne
                      Catégorie n'est qu'un repère pour lire la liste, jamais un critère de choix. */}
                  {sortedEntries && sortedEntries.length + futureEntries.length > 0 && (
                    <div className="options-menu__model-overview-scroll">
                      <div className="options-menu__model-group">
                        <table className="options-menu__model-overview">
                          <thead>
                            <tr>
                              {/* Étape 446 : catégorie et rôles tenus passent sous le nom (deux colonnes de place pour Vision et
                                  Code, sans défiler de côté sur un portable). */}
                              <th>{t('models.col.model')}</th>
                              {/* Étape 555 : la note d'Artificial Analysis qui choisit les modèles. Étape 601 : en premier. */}
                              <th className="options-menu__col-num" title={t('models.col.intelligence.title')}>
                                <SortButton sortKey="intelligence" sort={sort} onSort={toggleSort} />
                              </th>
                              <th className="options-menu__col-num">
                                <SortButton sortKey="vramGb" sort={sort} onSort={toggleSort} />
                              </th>
                              {/* Étape 608 (Léo) : la plus grande fenêtre de contexte du modèle, lue dans son fichier. */}
                              <th className="options-menu__col-num" title={t('models.col.context.title')}>
                                <SortButton sortKey="contextTokens" sort={sort} onSort={toggleSort} />
                              </th>
                              <th className="options-menu__col-num" title={t('models.col.images.title', { role: t('role.vision') })}>
                                {t('models.col.images')}
                              </th>
                              <th className="options-menu__col-num" title={t('models.col.speed.title')}>
                                <SortButton sortKey="localSpeed" sort={sort} onSort={toggleSort} />
                                <span className="options-menu__speed-source">{publishedSpeedGpu()}</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {sortedEntries.map((entry) => (
                              <tr key={entry.model} className={`options-menu__model-row--${chartState(entry)}`}>
                                <td className="options-menu__model-name" title={entry.model}>
                                  {formatModelName(entry.model, { quant: false })}
                                  {/* Étape 331 : la version compressée réellement téléchargée, pour tous les modèles. */}
                                  <span className="options-menu__tags">
                                    {entry.quantization && (
                                      <span className="options-menu__quant" title={t('models.quant.title')}>
                                        {entry.quantization}
                                      </span>
                                    )}
                                    {/* Étape 590 : « Ollama » pour un modèle de sa bibliothèque, rien pour Hugging Face. */}
                                    <ModelSourceBadge model={entry.model} />
                                  </span>
                                  {/* Étape 556 : « lit les images » a sa colonne (coche ou croix), plus répété ici. */}
                                  <span className="options-menu__model-meta">
                                    {entry.category ? t(CATEGORY_LABELS[entry.category]) : '—'}
                                    {entry.usedIn?.length
                                      ? ` · ${t('common.labelValue', { label: t('models.col.used'), value: entry.usedIn.join(', ') })}`
                                      : ''}
                                  </span>
                                </td>
                                <ScoreCell value={entry.intelligence ?? null} max={maxIntelligence} />
                                <td className="options-menu__col-num">{t('unit.gb', { value: formatDecimal(entry.vramGb) })}</td>
                                <td className="options-menu__col-num">{entry.contextTokens ? formatContext(entry.contextTokens) : '—'}</td>
                                <ImagesCell readsImages={entry.readsImages} />
                                <SpeedCell entry={entry} />
                              </tr>
                            ))}
                            {futureEntries.map((entry) => (
                              <tr key={entry.model} className="options-menu__model-row--future" title={t('models.future.title')}>
                                <td className="options-menu__model-name" title={entry.model}>
                                  {formatModelName(entry.model, { quant: false })}
                                  {entry.quantization && (
                                    <span className="options-menu__quant" title={t('models.quant.title')}>
                                      {entry.quantization}
                                    </span>
                                  )}
                                  <span className="options-menu__model-meta">
                                    <span className="options-menu__future-badge">{t('models.future')}</span>
                                  </span>
                                </td>
                                {/* Note, mémoire, contexte, images et vitesse : une case chacune (étape 601 : la note d'abord). */}
                                <td className="options-menu__col-num">—</td>
                                <td className="options-menu__col-num">
                                  {entry.vramGb === null ? '—' : t('unit.gb', { value: formatDecimal(entry.vramGb) })}
                                </td>
                                <td className="options-menu__col-num">—</td>
                                <td className="options-menu__col-num">—</td>
                                <td className="options-menu__col-num">—</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
  )
}
