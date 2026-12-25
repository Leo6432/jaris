import type { ModelChoiceInfo, ModelChoiceMode, Profile } from '../../shared/ipc'
import { t, type MessageKey } from '../../shared/i18n'
import { modelTitle } from '../../shared/modelNames'

/**
 * Étape 141, Léo : « ajoute dans chat code vocal, la possibilité de choisir le model ou faire auto, comme se
 * qui se passe maintenant ». Chaque mode (Chat, Code, Vocal) a son propre choix : Auto (le comportement
 * d'avant, strictement inchangé), un rôle lié au modèle actuellement retenu pour cette machine, ou un modèle installé.
 *
 * Tout est volontairement PUR ici (aucun accès à Ollama ni au disque) : main.ts, assistant.ts et
 * codeGenerator.ts passent la liste des modèles installés qu'ils ont déjà, et les tests n'ont rien à simuler.
 */

export const MODEL_CHOICE_MODES: readonly ModelChoiceMode[] = ['chat', 'code', 'voice']

// Étape 198 (Léo : « pourquoi on peut choisir Vision, c'est pas un modèle pour la conversation ») : le rôle
// Vision ne sert qu'à regarder l'écran ou une image, il n'est plus proposé pour discuter. Un ancien choix
// « role:vision » enregistré retombe sur Auto (modelForRole ne le connaît plus).
//
// Étape 201 (Léo : « dans chat et vocal on doit pas avoir code », « dans code on peut choisir le modèle, mais
// ça doit pas être possible, c'est toujours code, comme image avec le modèle image ») : chaque mode ne propose
// que ses propres rôles. Chat et Vocal : Rapide, Médium, Puissant. Code : AUCUN choix, toujours le modèle Code
// du profil (comme le mode Image avec son modèle de dessin). Un ancien choix enregistré hors de cette liste
// (« role:code » en Chat, n'importe quoi en Code) retombe sur Auto.
const CONVERSATION_ROLES = [
  { key: 'flash', label: 'role.flash' },
  { key: 'medium', label: 'role.medium' },
  { key: 'large', label: 'role.large' }
] as const

// Étape 293 : le libellé est une clé de traduction, traduite à chaque lecture (la langue peut changer en cours de route).
const ROLES_BY_MODE: Record<ModelChoiceMode, ReadonlyArray<{ key: string; label: MessageKey }>> = {
  chat: CONVERSATION_ROLES,
  voice: CONVERSATION_ROLES,
  code: []
}

function modelForRole(profile: Profile | null, value: string, mode: ModelChoiceMode): string | null {
  if (!ROLES_BY_MODE[mode].some(({ key }) => value === `role:${key}`)) return null
  // Étape 355 : en Vocal, les rôles désignent les modèles de la voix quand les duels « Vocal » en ont choisi d'autres.
  // Étape 504 : la voix utilise les modèles du Chat (plus de modèles propres aux duels « Vocal »).
  const models = profile?.models
  switch (value) {
    case 'role:flash': return models?.flash ?? null
    case 'role:medium': return models?.medium ?? null
    case 'role:large': return models?.large ?? null
    default: return null
  }
}

/** Le modèle derrière le choix enregistré (« role:large » n'est pas un nom de modèle), sans vérifier qu'il est installé. */
export function choiceTarget(profile: Profile | null, mode: ModelChoiceMode): string | null {
  const chosen = profile?.modelChoices?.[mode]
  if (!chosen) return null
  return chosen.startsWith('role:') ? modelForRole(profile, chosen, mode) : chosen
}

/** Ollama range un modèle sans tag sous `:latest` : les deux écritures désignent le même modèle. */
function withTag(name: string): string {
  const lastSegment = name.slice(name.lastIndexOf('/') + 1)
  return lastSegment.includes(':') ? name : `${name}:latest`
}

function isInstalled(model: string, installed: string[]): boolean {
  const wanted = withTag(model)
  return installed.some((m) => withTag(m) === wanted)
}

/**
 * Étape 617 : un modèle installé que Jaris ne propose pas pour discuter. Les modèles d'embedding, le viseur du pilotage
 * d'écran, ceux qui ne servent qu'à regarder une image (étape 198) et le modèle de code seulement (étape 201) — la même
 * frontière que CONVERSATION_MODELS (hardwareScan.ts), vérifiée par test-hardwarescan-my-picks.mjs.
 */
const NOT_FOR_CONVERSATION = /embed|mai-ui|^lfm3-vl|^gemma4:31b$|^north-mini-code/i

/** Les modèles installés qui savent discuter, sans le « :latest » d'Ollama : le nom que Jaris garde partout ailleurs. */
export function conversationModels(installed: string[]): string[] {
  const names = installed.map((m) => m.replace(/:latest$/, '')).filter((m) => !NOT_FOR_CONVERSATION.test(m.slice(m.lastIndexOf('/') + 1)))
  return [...new Set(names)].sort((a, b) => modelTitle(a).localeCompare(modelTitle(b)))
}

/**
 * Modèles utilisables derrière les rôles : tout ce qui est installé, SAUF les modèles d'embedding (ils ne
 * savent pas discuter, les proposer ferait échouer chaque réponse avec une erreur d'Ollama).
 */
export function selectableModels(installed: string[]): string[] {
  return installed.filter((m) => !/embed/i.test(m)).sort((a, b) => a.localeCompare(b))
}

/**
 * Le modèle correspondant au rôle (ou au modèle, étape 617) choisi pour ce mode, ou `null` pour Auto. Un choix dont le modèle n'est plus installé
 * (supprimé depuis, dossier des modèles déplacé...) retombe sur Auto plutôt que de faire échouer chaque
 * réponse avec « modèle introuvable » — Léo n'aurait aucun moyen de comprendre pourquoi Jaris ne répond plus.
 */
export function resolveChosenModel(profile: Profile | null, mode: ModelChoiceMode, installed: string[]): string | null {
  if (mode === 'code') return null
  const model = choiceTarget(profile, mode)
  return model && isInstalled(model, selectableModels(installed)) ? model : null
}

export function buildModelChoiceInfo(profile: Profile | null, mode: ModelChoiceMode, installed: string[] | null): ModelChoiceInfo {
  return {
    // Ollama injoignable : on montre quand même le choix enregistré plutôt que de le faire croire perdu.
    selected: installed === null ? (profile?.modelChoices?.[mode] ?? null) :
      (resolveChosenModel(profile, mode, installed) ? (profile?.modelChoices?.[mode] ?? null) : null),
    installed: installed === null ? null : selectableModels(installed),
    autoModel: mode === 'code' ? (profile?.codeModel ?? null) : null,
    roles: ROLES_BY_MODE[mode].flatMap(({ key, label }) => {
      const value = `role:${key}`
      const model = modelForRole(profile, value, mode)
      return model ? [{ value, label: t(label), model, installed: installed === null || isInstalled(model, selectableModels(installed)) }] : []
    }),
    // Étape 617 : n'importe quel modèle installé, pas seulement ceux des trois rôles. En Code, toujours aucun choix.
    models: mode === 'code' ? [] : conversationModels(installed ?? []).map((model) => ({ model, title: modelTitle(model) }))
  }
}

/**
 * Enregistre le choix d'un mode : un rôle (il suit alors le meilleur modèle après un nouveau test), ou depuis l'étape 617
 * un modèle précis. Dans les deux cas le modèle est revérifié contre la liste réelle d'Ollama — la valeur vient de
 * l'écran ou du téléphone. Enregistré sans « :latest » : c'est sous ce nom que les nettoyages reconnaissent un modèle gardé.
 */
export function applyModelChoice(
  profile: Profile,
  mode: ModelChoiceMode,
  model: string | null,
  installed: string[]
): Profile {
  if (!MODEL_CHOICE_MODES.includes(mode)) throw new Error(`Mode inconnu : ${String(mode)}`)
  const choices = { ...(profile.modelChoices ?? {}) }
  if (model === null) {
    delete choices[mode]
  } else {
    if (mode === 'code') throw new Error(t('choice.codeFixed'))
    if (model.startsWith('role:')) {
      const target = modelForRole(profile, model, mode)
      if (!target || !isInstalled(target, selectableModels(installed))) throw new Error(t('choice.notInstalled', { model }))
      choices[mode] = model
    } else {
      const name = model.replace(/:latest$/, '')
      if (!conversationModels(installed).includes(name)) throw new Error(t('picker.notInstalled.title', { model: modelTitle(name) }))
      choices[mode] = name
    }
  }
  return { ...profile, modelChoices: choices }
}
