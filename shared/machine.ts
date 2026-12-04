
/**
 * Étape 437 (Léo : « un bouton Machine à gauche, il explique, tu lui dis combien de stockage, de VRAM, etc. ; et
 * maintenant tout Jaris tourne sur le VPS ») : la machine louée (Hostinger, RunPod…) dont l'Ollama fait tourner les
 * modèles de l'Analyse (le test des modèles) tant qu'elle est connectée (le Duel, qui s'en servait aussi, est retiré à l'étape 555) (étape 439 : plus Chat, Vocal ni Code, qui obligeaient à y
 * télécharger les modèles de Jaris). Jaris, ses outils, la voix, l'image et la vidéo restent sur ce PC.
 * Mémoire et disque sont donnés par Léo : Ollama ne dit ni la carte ni le disque de la machine qui le fait tourner.
 */
export interface RemoteMachineSettings {
  host: string
  vramGb: number
  ramGb: number
  diskGb: number
}

export const MACHINE_MAX_DISK_GB = 100_000
// Étape 555 : venus de shared/duel.ts (Duel retiré) — les bornes de mémoire de la machine louée.
export const MACHINE_MAX_VRAM_GB = 4096
export const MACHINE_MAX_RAM_GB = 8192

/**
 * L'adresse d'un Ollama d'une autre machine, ramenée à son origine (« https://abc-11434.proxy.runpod.net »), ou `null`
 * si ce n'est pas une adresse web utilisable. Sans « http(s):// », une adresse IP est lue en http (Ollama sans
 * chiffrement, sur un réseau) et un nom de domaine en https (un service en ligne comme RunPod). Contrairement à
 * l'Ollama de ce PC (normalizeOllamaHost, config.ts), aucun port n'est ajouté : une adresse https passe par le port 443 —
 * sauf (étape 525) une adresse IP collée seule, sans « http:// » ni port : celui d'Ollama (11434).
 */
export function normalizeRemoteOllamaHost(value: string): string | null {
  const text = value.trim()
  if (!text || text.length > 300) return null
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  const scheme = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/|$)/.test(text) || /^localhost(:\d+)?(\/|$)/i.test(text) ? 'http' : 'https'
  let url: URL
  try {
    url = new URL(hasScheme ? text : `${scheme}://${text}`)
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !url.hostname) return null
  if (url.hostname === '0.0.0.0') return null
  // Étape 525 (Léo, serveur OVH : « 135.125.95.208 » → « la machine ne répond pas ») : une adresse IP collée sans
  // « http:// » ni port est celle d'un Ollama, qui écoute sur 11434 — jamais sur le port 80 du web.
  if (!hasScheme && scheme === 'http' && !url.port) return `http://${url.host}:11434`
  return `${url.protocol}//${url.host}`
}

/** Réglages venus de l'écran ou du profil, revérifiés ; `null` s'ils ne sont pas utilisables (jamais crus tels quels). */
export function parseRemoteMachine(value: unknown): RemoteMachineSettings | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const host = typeof raw.host === 'string' ? normalizeRemoteOllamaHost(raw.host) : null
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN)
  const vramGb = num(raw.vramGb)
  const ramGb = num(raw.ramGb)
  const diskGb = num(raw.diskGb)
  if (!host) return null
  // 0 : une machine sans carte graphique (les modèles tournent alors sur son processeur), comme l'ancien réglage du Duel.
  if (!(vramGb >= 0 && vramGb <= MACHINE_MAX_VRAM_GB)) return null
  if (!(ramGb >= 1 && ramGb <= MACHINE_MAX_RAM_GB)) return null
  if (!(diskGb >= 10 && diskGb <= MACHINE_MAX_DISK_GB)) return null
  return { host, vramGb, ramGb, diskGb }
}

/**
 * Les réglages enregistrés : ceux de la page Machine, sinon (une fois) l'adresse de l'ancienne « autre machine » des
 * duels (étape 377, retirée du Duel à l'étape 437) — pour ne pas la retaper. Son disque n'y était pas : 100 Go par défaut.
 */
export function savedRemoteMachine(profile: { remoteMachine?: unknown; duelRemote?: unknown } | null | undefined): RemoteMachineSettings | null {
  const saved = parseRemoteMachine(profile?.remoteMachine)
  if (saved) return saved
  const old = profile?.duelRemote as { host?: unknown; vramGb?: unknown; ramGb?: unknown } | undefined
  return old ? parseRemoteMachine({ host: old.host, vramGb: old.vramGb, ramGb: old.ramGb, diskGb: 100 }) : null
}

/** Ce que la page Machine affiche (main → écran). */
export interface MachineView {
  /** Les derniers réglages enregistrés (pré-remplis), connectés ou non. */
  saved: RemoteMachineSettings | null
  /** Connectée : l'Analyse y fait tourner ses modèles (étape 439 : Chat, Vocal et Code restent sur ce PC). */
  connected: boolean
  /** Connexion en cours (vérification de l'adresse). */
  connecting: boolean
  /** Version d'Ollama de la machine, une fois connectée. */
  version: string | null
  /** Pourquoi la dernière action n'a pas marché (adresse injoignable, disque plein…), rédigé pour Léo. */
  error: string | null
  /** Place libre estimée sur son disque (Go), d'après sa taille et les modèles qu'elle a. */
  freeDiskGb: number | null
  /** Un test de modèles tourne : connecter ou déconnecter attend sa fin. */
  busy: 'test' | null
}
