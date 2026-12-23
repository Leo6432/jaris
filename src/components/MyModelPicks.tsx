import { Fragment, useState } from 'react'
import type { ModelOverviewEntry, MyModelPicks as MyModelPicksData } from '../../shared/ipc'
import { formatModelName } from '../lib/formatModelName'
import { PILOT_MODEL_LABEL } from '../../shared/pilotModel'
import { formatDecimal, t } from '@/lib/i18n'
import { ModelSourceBadge } from './ModelSourceBadge'
import type { MessageKey } from '../../shared/i18n'
import { shownSpeed, speedSourceLabel } from '../lib/shownSpeed'
import { imageDownloadGb } from '../../shared/imageModel'
import { ScoresSource } from './ScoresSource'

interface MyModelPicksProps {
  picks: MyModelPicksData
  /** Avant la toute première installation (écran d'accueil), rien n'est encore "utilisé" : "choisis". */
  title?: string
  /** Suppression d'un modèle installé mais inutilisé (Options uniquement ; absent = pas de bouton). */
  onDeleteUnused?: (model: string) => Promise<void>
  /**
   * Écran d'installation (étape 234, bêta) : rien n'est encore téléchargé, c'est normal. Sans ce mode, chaque
   * ligne disait en rouge « Pas installé — clique « Retester la configuration » », un bouton qu'un nouvel
   * utilisateur ne voit pas, alors que l'installation se fait justement au clic sur « Continuer ».
   */
  beforeInstall?: boolean
}

/** Cellule sans valeur (« — » ou vide) : masquée quand la carte passe sur deux lignes par rôle (index.css). */
const EMPTY = ' capacity-scan__tier-empty'

const ROLES: { key: 'flash' | 'medium' | 'large' | 'vision' | 'code'; label: MessageKey }[] = [
  { key: 'flash', label: 'role.flash' },
  { key: 'medium', label: 'role.medium' },
  { key: 'large', label: 'role.large' },
  { key: 'vision', label: 'role.vision' },
  { key: 'code', label: 'app.mode.code' }
]

/** Étape 367 : vitesse mesurée sur CE PC à chaque réponse ; « — » tant qu'elle n'a pas été mesurée (étape 498). */
function formatSpeed(entry: ModelOverviewEntry): string {
  const speed = shownSpeed(entry)
  return speed.value === null ? '—' : `${formatDecimal(speed.value)} tok/s`
}

/**
 * Étape 555 (Léo : « on utilise Artificial Analysis ») : la note qui choisit le modèle — l'Intelligence Index v5.0.2,
 * la même pour tous les rôles, Code compris. « — » quand Artificial Analysis ne note pas le modèle.
 */
export function formatRoleNote(entry: ModelOverviewEntry): string {
  const value = entry.intelligence
  return value === null || value === undefined ? '—' : t('picks.note', { value: formatDecimal(value) })
}

/** "RTX 3070 · 8 Go de VRAM · 32 Go de RAM" — seulement ce qui a vraiment été détecté, jamais inventé. */
export function formatHardware(picks: MyModelPicksData): string {
  const parts = [picks.gpuName ?? t('picks.noGpu')]
  if (picks.vramGb !== null) parts.push(t('picks.vram', { gb: formatDecimal(picks.vramGb) }))
  // Arrondi : la RAM détectée arrive en Go fractionnaires (« 63.161624908447266 Go », capture de Léo).
  parts.push(t('picks.ram', { gb: Math.round(picks.ramGb) }))
  return parts.join(' · ')
}

/**
 * Étape 137, Léo : "a la place de plalier 1 2 3 on vas faire un palier personnaliser a chacun, il ya plus de
 * palier jaris regarde la vram les apelle outils Intelligence (Artificial Analysis) et choisit le meilleur
 * model pour rapide etc..." (Artificial Analysis retiré depuis, étape 498 : ce sont les duels qui décident). Remplace HardwareTierPreview (une dizaine de paliers de comparaison reliés par
 * des flèches, la machine repérée parmi eux) par UNE seule carte : le matériel détecté et, pour chaque rôle, le
 * modèle que Jaris a choisi pour lui — dans l'ordre fiabilité d'appel d'outils, puis Intelligence Artificial
 * Analysis, puis taille (pickBestFrom, hardwareScan.ts). Partagée entre l'écran d'accueil (CapacityScan.tsx)
 * et Options → Modèles, comme l'ancienne.
 */
export default function MyModelPicks({ picks, title = t('picks.title'), onDeleteUnused, beforeInstall = false }: MyModelPicksProps): JSX.Element {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const check = beforeInstall ? undefined : picks.installCheck
  // Étape 504 : plus de lignes propres à la voix — elle utilise les modèles du Chat (Vocal fusionné dans la Discussion).
  const rows: { id: string; key: (typeof ROLES)[number]['key']; label: string; entry: ModelOverviewEntry; voice: boolean }[] = ROLES.map(({ key, label }) => ({
    id: key,
    key,
    label: t(label),
    entry: picks[key],
    voice: false
  }))
  const remove = async (model: string): Promise<void> => {
    if (!onDeleteUnused) return
    setDeleting(model)
    setDeleteError(null)
    try {
      await onDeleteUnused(model)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(null)
      setConfirming(null)
    }
  }
  return (
    <div className="capacity-scan__tiers">
      <div className="capacity-scan__tier capacity-scan__tier--current">
        <div className="capacity-scan__tier-header">
          <span className="capacity-scan__tier-label">{title}</span>
          <span className="capacity-scan__tier-hardware">{formatHardware(picks)}</span>
        </div>
        <table className="capacity-scan__tier-table">
          <tbody>
            {rows.map(({ id, key, label, entry, voice }) => {
              const upgrade = voice ? undefined : picks.upgrades[key]
              const missing = voice ? false : check?.notInstalled.includes(key) ?? false
              const note = formatRoleNote(entry)
              return (
                <Fragment key={id}>
                  <tr>
                    <td className="capacity-scan__tier-slot">{label}</td>
                    <td className="capacity-scan__tier-model" title={entry.model}>
                      {formatModelName(entry.model)}
                      <ModelSourceBadge model={entry.model} />
                    </td>
                    {/* « — » si rien n'est publié : aligné en colonne dans le tableau large, masqué quand la carte passe sur
                        deux lignes par rôle (il n'y a plus de colonne pour lui donner un sens, voir index.css). */}
                    <td
                      className={`capacity-scan__tier-speed${shownSpeed(entry).value === null ? EMPTY : ''}`}
                      title={shownSpeed(entry).kind ? `${t('picks.speed.title')} — ${speedSourceLabel(shownSpeed(entry).kind)}` : t('picks.speed.title')}
                    >
                      {formatSpeed(entry)}
                    </td>
                    <td className={`capacity-scan__tier-intelligence${note === '—' ? EMPTY : ''}`} title={t('picks.note.title')}>
                      {note}
                    </td>
                  </tr>
                  {/* Étape 138 : la ligne ci-dessus est le modèle RÉELLEMENT utilisé. Quand le meilleur choix
                      est un autre, on le dit ici avec la raison — plus jamais un modèle affiché mais pas utilisé. */}
                  {/* Étape 140 : vérifié auprès d'Ollama — un modèle affiché mais absent du disque est signalé. */}
                  {missing && (
                    <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                      <td />
                      <td colSpan={3}>{t('picks.notInstalled')}</td>
                    </tr>
                  )}
                  {upgrade && (
                    <tr className="capacity-scan__tier-upgrade">
                      <td />
                      <td colSpan={3}>
                        {upgrade.blockedReason
                          ? t('picks.upgrade.blocked', { model: formatModelName(upgrade.model), reason: upgrade.blockedReason })
                          : upgrade.faster
                            ? t('picks.upgrade.faster', {
                                model: formatModelName(upgrade.model),
                                details: [formatSpeed(upgrade.faster), formatRoleNote(upgrade.faster)].filter((part) => part !== '—').join(' · ')
                              })
                            : t('picks.upgrade.available', { model: formatModelName(upgrade.model) })}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {/* Étape 174, Léo : « dans model ajoute image et met le seul image, et si pas assez de puissance met
                aucun model ». Pas de vitesse/intelligence/fiabilité : ces mesures ne concernent que les modèles
                de texte, un « — » vaut mieux qu'un chiffre qui ne veut rien dire ici. */}
            {picks.image && (
              <>
                <tr className="capacity-scan__tier-image">
                  <td className="capacity-scan__tier-slot">{t('app.mode.image')}</td>
                  <td className="capacity-scan__tier-model">{picks.image.model ?? t('picks.noModel')}</td>
                  <td className={`capacity-scan__tier-speed${EMPTY}`}>—</td>
                  <td className={`capacity-scan__tier-intelligence${EMPTY}`}>—</td>
                </tr>
                {!picks.image.model ? (
                  <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                    <td />
                    <td colSpan={3}>{t('picks.image.notCapable', { reason: picks.image.reason ?? '' })}</td>
                  </tr>
                ) : (
                  !beforeInstall && picks.image.installed === false && (
                    <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                      <td />
                      <td colSpan={3}>{t('picks.notInstalled.size', { gb: picks.image.quality ? imageDownloadGb(picks.image.quality) : 5 })}</td>
                    </tr>
                  )
                )}
              </>
            )}
            {/* 04/10/2026, Léo : « ajoute vidéo et le modèle vidéo ». Comme Image : pas de vitesse ni d'intelligence. */}
            {picks.video && (
              <>
                <tr className="capacity-scan__tier-image capacity-scan__tier-video">
                  <td className="capacity-scan__tier-slot">{t('app.mode.video')}</td>
                  <td className="capacity-scan__tier-model">
                    {picks.video.model ? picks.video.model : t('picks.noModel')}
                  </td>
                  <td className={`capacity-scan__tier-speed${EMPTY}`}>—</td>
                  <td className={`capacity-scan__tier-intelligence${EMPTY}`}>—</td>
                </tr>
                {!picks.video.model ? (
                  <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                    <td />
                    <td colSpan={3}>{t('picks.video.notCapable', { reason: picks.video.reason ?? '' })}</td>
                  </tr>
                ) : (
                  !beforeInstall && picks.video.installed === false && (
                    <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                      <td />
                      <td colSpan={3}>{t('picks.video.notInstalled')}</td>
                    </tr>
                  )
                )}
              </>
            )}
            {/* Étape 231, Léo : « comme image vidéo le mettre seul, si l'utilisateur n'a pas assez on met pas le
                rôle et il fait comme maintenant ». Un seul modèle ; sans lui, le modèle de vision pilote l'écran. */}
            {picks.pilot && (
              <>
                <tr className="capacity-scan__tier-image capacity-scan__tier-pilot">
                  <td className="capacity-scan__tier-slot">{t('role.pilot')}</td>
                  <td className="capacity-scan__tier-model">{picks.pilot.model ? PILOT_MODEL_LABEL : t('picks.noModel')}</td>
                  <td className={`capacity-scan__tier-speed${EMPTY}`}>—</td>
                  <td className={`capacity-scan__tier-intelligence${EMPTY}`}>—</td>
                </tr>
                {!picks.pilot.model ? (
                  <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                    <td />
                    <td colSpan={3}>{t('picks.pilot.notCapable', { reason: picks.pilot.reason ?? '' })}</td>
                  </tr>
                ) : (
                  !beforeInstall && picks.pilot.installed === false && (
                    <tr className="capacity-scan__tier-upgrade capacity-scan__tier-missing">
                      <td />
                      <td colSpan={3}>{t('picks.notInstalled.size', { gb: 6 })}</td>
                    </tr>
                  )
                )}
              </>
            )}
          </tbody>
        </table>
      </div>
      {/* Étape 140, Léo : "je veut etre sur que les model visbile sont réel et pas un autre model". */}
      {beforeInstall ? null : !check ? (
        <p className="capacity-scan__install-check">{t('picks.check.unavailable')}</p>
      ) : (
        <div className="capacity-scan__install-check">
          {check.notInstalled.length === 0 && <p>✓ {t('picks.check.ok')}</p>}
          {check.otherInstalled.length === 0 ? (
            <p>{t('picks.check.noOther')}</p>
          ) : (
            <>
              <p>{t('picks.check.others')}</p>
              <ul className="capacity-scan__other-models">
                {check.otherInstalled.map((model) => (
                  <li key={model}>
                    <span title={model}>{formatModelName(model)}</span>
                    {onDeleteUnused &&
                      (confirming === model ? (
                        <span className="capacity-scan__other-actions">
                          <button className="options-menu__action capacity-scan__delete-confirm" disabled={deleting === model} onClick={() => void remove(model)}>
                            {deleting === model ? t('common.deleting') : t('common.delete')}
                          </button>
                          <button className="options-menu__action" disabled={deleting === model} onClick={() => setConfirming(null)}>
                            {t('common.cancel')}
                          </button>
                        </span>
                      ) : (
                        <button className="options-menu__action" onClick={() => setConfirming(model)}>
                          {t('common.delete')}
                        </button>
                      ))}
                  </li>
                ))}
              </ul>
              {deleteError && <p className="capacity-scan__tier-missing">{deleteError}</p>}
            </>
          )}
        </div>
      )}
      <ScoresSource />
    </div>
  )
}
