import type { LanguageCode, LanguageSetting } from './i18n/languages'
import type { ModelThinkingChoice, StoredThinkChoice } from './effort'
/** Types partagés entre le process principal (electron/) et le renderer (src/). */
import type { ImageModelPick, ImageQuality } from './imageModel'
import type { VideoModelPick } from './videoModel'
import type { PilotModelPick } from './pilotModel'
import type { DuelAction, DuelAdviceEffort, DuelAdviceModel, DuelCategory, DuelOutcome, DuelRemoteSettings, DuelToolTrouble, DuelTurn, DuelVoteSide } from './duel'
import type { RemoteMachineSettings } from './machine'

export type JarisEmotion = 'idle' | 'listening' | 'thinking' | 'happy' | 'surprised'

/** Les trois modes de la fenêtre de réglages (App.tsx), aussi retenus côté main pour choisir la forme du
 * widget au repli (voir WidgetMode juste en dessous et `setActiveMode`). */
export type AppMode = 'voice' | 'chat' | 'code' | 'image' | 'video' | 'duel' | 'ranking'

/**
 * Ce que devient Jaris quand on quitte sa fenêtre, dérivé du dernier mode actif :
 * - 'voice' : le widget cercle qui écoute, tel qu'il a toujours été ;
 * - 'chat-idle' : le petit état inactif du Chat, visible comme l'orbe vocal au repos ;
 * - 'chat' : la barre de texte ouverte par +, pour écrire sans rouvrir l'application ;
 * - depuis le mode Code, aucun widget n'est affiché du tout ("ça doit rien faire aucun widget") : il n'y a
 *   donc pas de valeur 'code' ici, c'est l'absence de fenêtre qui l'exprime (voir showWidgetWindow, main.ts).
 */
export type WidgetMode = 'voice' | 'chat-idle' | 'chat'

/**
 * Habillage de la fenêtre principale : barre de titre dessinée par Jaris avec les vrais boutons de Windows
 * par-dessus. Plus de Mica ni de couleur d'accent de Windows depuis l'étape 266 (style ChatGPT, gris neutres).
 */
export interface WindowChrome {
  /** Vrai sous Windows : la barre de titre native est cachée, Jaris dessine la sienne (40px). */
  titleBar: boolean
}

/**
 * Identifiants des sons courts du design sonore de Jaris (étape 31) — synthétisés à la volée côté renderer
 * (voir src/lib/soundDesign.ts, Web Audio API), jamais de vrais fichiers audio embarqués : reste léger et ne
 * dépend d'aucun asset à maintenir. 'listening'/'thinking'/'success'/'error' suivent les mêmes transitions
 * que JarisEmotion (voix) ; 'click'/'scan' accompagnent un appel d'outil précis (click_mouse/look_at_screen/
 * computer_use_task), en Voix comme en Chat puisque les deux partagent converse() (tools.ts). 'send' est
 * Chat uniquement (ChatPanel.tsx) : joué directement au clic sur Envoyer/Entrée, sans passer par l'IPC
 * main -> renderer comme les autres (l'action vient de CETTE fenêtre, pas besoin d'un aller-retour).
 */
export type SoundCue = 'listening' | 'thinking' | 'success' | 'error' | 'click' | 'scan' | 'send'

export interface VoiceReplyPayload {
  transcript: string
  reply: string
  /** WAV brut (converti en Blob côté renderer pour la lecture). */
  audio: ArrayBuffer
}

/** Résultat du dernier VRAI essai de démarrage du pipeline vocal (voir startVoicePipeline, main.ts) —
 * `ready: true` par défaut tant qu'aucun échec n'a eu lieu, plus de pré-vérification de fichiers depuis
 * le retrait du mot d'activation (openWakeWord). */
export interface VoiceSetupStatusPayload {
  ready: boolean
  missing: string[]
}

/**
 * Étape 294 — démarrage de Jaris (Léo : « quand on ouvre Jaris, tout est pas ok, il y a les modèles qui se lancent…
 * je veux que ça se lance quand tout est ok »). Les étapes attendues avant d'afficher Jaris : le moteur (Ollama),
 * l'écoute (transcription), la voix (synthèse) et le modèle de conversation préchargé.
 */
export type StartupStepId = 'engine' | 'listening' | 'voice' | 'brain'
export type StartupStepState = 'pending' | 'running' | 'done' | 'failed'

export interface StartupState {
  /** Toutes les étapes terminées (réussies ou non), ou délai maximal dépassé : Jaris peut s'afficher. */
  ready: boolean
  /** Prêt parce que le délai maximal est passé, pas parce que tout a fini (le reste continue en arrière-plan). */
  timedOut: boolean
  steps: Array<{ id: StartupStepId; state: StartupStepState }>
}

/** Les 3 paliers de modèles Ollama choisis par le scan de capacité (étape 13), selon la VRAM détectée. */
export interface ModelTiers {
  flash: string
  medium: string
  large: string
}

/** Les trois modes où l'on peut choisir le modèle à la main (étape 141). */
export type ModelChoiceMode = 'chat' | 'code' | 'voice'

/** Ce qu'affiche le sélecteur de modèle d'un mode (getModelChoice, main.ts). */
export interface ModelChoiceInfo {
  /** Rôle choisi (ex. role:flash), ancien modèle explicite, ou `null` = Auto. */
  selected: string | null
  /** Modèles réellement installés dans Ollama et utilisables pour discuter/coder, `null` si Ollama ne répond pas. */
  installed: string[] | null
  /** Ce qu'Auto utilise : un seul modèle en mode Code, `null` en Chat/Vocal (le modèle change selon la question). */
  autoModel: string | null
  /** Les cinq rôles du profil de cette machine et leur modèle actuel. */
  roles: { value: string; label: string; model: string; installed: boolean }[]
  /**
   * Étape 192 : la réflexion du modèle qui sera VRAIMENT utilisé (choisi à la main, ou l'unique modèle d'Auto en
   * Code) et ses vrais choix. `null` en Chat/Vocal Auto : le modèle change selon la question, on ne peut rien
   * proposer d'exact — il faut d'abord choisir un modèle.
   */
  thinking?: ModelThinkingChoice | null
}

/** La langue de Jaris telle que le processus principal l'a décidée, avec le catalogue de cette langue. */
export interface LanguageState {
  /** Ce que l'utilisateur a choisi (`auto` = suivre Windows). */
  setting: LanguageSetting
  /** La langue réellement utilisée. */
  code: LanguageCode
  /** La langue que donnerait `auto` sur cette machine (affichée à côté de « Automatique »). */
  systemCode: LanguageCode
  /** Le catalogue de `code` (vide pour le français, embarqué partout). */
  messages: Record<string, string>
}

/**
 * Étape 534 (Léo : « choisir dans les paramètres la RAM à ajouter, ou juste 100 % VRAM pour être plus rapide, ou plus
 * lent mais plus de modèles ») : la mémoire que les modèles ont le droit d'utiliser, pour TOUS les rôles.
 * - `fast` : la carte graphique seule (réponses plus rapides, modèles plus petits) ;
 * - `balanced` : comme avant — Faible et Moyen sur la carte, Élevé, Vision et Code peuvent déborder sur la RAM ;
 * - `models` : la carte + la RAM libre pour tous les rôles et tous les modèles (plus gros modèles, plus lents).
 */
export type MemoryMode = 'fast' | 'balanced' | 'models'

export interface Profile {
  name: string
  /** Étape 534 : voir MemoryMode. Absent = `balanced` (le comportement d'avant ce réglage). */
  memoryMode?: MemoryMode
  /** Étape 538 : le son d'ouverture quand Jaris est prêt (absent = oui ; coupé dans Options → Général). */
  startupSound?: boolean
  /** Voix Supertonic HD choisie dans le menu Options (ex: "M3"), vide = valeur par défaut de .env. */
  ttsVoice?: string
  /** true une fois le scan de capacité (étape 13) effectué après le premier lancement. */
  capacityScanDone?: boolean
  /** Modèles rapide/médium/puissant choisis par le scan de capacité, vide = OLLAMA_MODEL de .env pour les trois. */
  models?: ModelTiers
  /**
   * Étape 355 : modèles de la VOIX choisis d'après les votes des duels « Vocal ». Étape 504 (Discussion remplace
   * Conversation et Vocal) : plus jamais lu ni écrit — la voix utilise `models`. Gardé pour que « Retester la
   * configuration » efface l'ancienne valeur et supprime les modèles qui n'étaient qu'à elle (benchmarkRunner.ts).
   */
  voiceModels?: ModelTiers
  /**
   * Étape 377 : l'ancienne « autre machine » des duels. Étape 437 : remplacée par la page Machine (`remoteMachine`) ; lue
   * une seule fois pour pré-remplir l'adresse (savedRemoteMachine, shared/machine.ts), plus jamais écrite.
   */
  duelRemote?: DuelRemoteSettings
  /**
   * Étape 437 : la machine louée de la page Machine (adresse d'Ollama, mémoire, disque). Seulement l'ADRESSE est gardée :
   * Jaris démarre toujours sur ce PC, Léo connecte la machine d'un clic (une machine supprimée depuis ne doit jamais
   * laisser Jaris muet au démarrage).
   */
  remoteMachine?: RemoteMachineSettings
  /** Modèle de vision choisi par le scan de capacité selon la VRAM, vide = OLLAMA_VISION_MODEL de .env. */
  visionModel?: string
  /**
   * Étape 231 : modèle de pilotage d'écran (MAI-UI depuis l'étape 251, shared/pilotModel.ts), installé par la configuration quand
   * la machine a la puissance. Absent = pas de rôle : le modèle de vision pilote l'écran, comme avant.
   */
  pilotModel?: string
  /**
   * Tous les modèles candidats (hardwareScan.ts) connus lors du dernier scan de capacité (étape 13/29) :
   * sert à repérer, au lancement suivant, les modèles ajoutés depuis (nouvelle version de Jaris) pour
   * prévenir l'utilisateur au lieu d'attendre qu'il pense à relancer l'analyse lui-même. `undefined` pour
   * un profil créé avant cette fonctionnalité, jamais traité comme "aucun modèle connu".
   */
  knownModelCandidates?: string[]
  /** Index PortAudio (sounddevice) du micro choisi dans Options → Voix, `undefined`/`null` = défaut système. */
  audioInputDeviceIndex?: number | null
  /**
   * Étape 346 : NOM du micro choisi. Son numéro change quand on branche un casque ou un autre micro : c'est le nom qui
   * le retrouve (voir mic_stream.py) ; le numéro ne sert plus que pour un profil enregistré avant cette version.
   */
  audioInputDeviceName?: string | null
  /** deviceId MediaDevices (WebRTC) du haut-parleur choisi dans Options → Voix, vide = sortie par défaut du système. */
  audioOutputDeviceId?: string
  /**
   * Meilleur modèle du mode Code pour cette machine (pickBestCodeModel, hardwareScan.ts), calculé et
   * enregistré par runQuickSetup (benchmarkRunner.ts) exactement comme `visionModel`
   * ci-dessus — pas de choix manuel dans Options, resolveCodeModel (codeGenerator.ts) lit cette valeur
   * directement. `undefined` seulement pour un profil créé avant l'étape 46.
   */
  codeModel?: string
  /**
   * Étape 138 : meilleurs modèles dont le téléchargement a échoué au dernier « Retester la configuration »
   * (import Hugging Face bloqué par une version d'Ollama, voir runQuickSetup), avec la raison — pour que
   * Options → Modèles explique pourquoi Jaris utilise un autre modèle au lieu de laisser croire que le
   * meilleur est installé. Retiré dès qu'un téléchargement du même modèle réussit.
   */
  blockedModels?: Record<string, string>
  /**
   * Étape 141, Léo : « ajoute dans chat code vocal, la possibilité de choisir le model ou faire auto ».
   * Rôle choisi à la main pour chaque mode (`role:flash` etc.) ; absent = Auto. Les anciens noms de modèles
   * explicites restent lisibles pour préserver les préférences enregistrées avant le sélecteur par rôle.
   */
  modelChoices?: Partial<Record<ModelChoiceMode, string>>
  /**
   * Étape 192 : réflexion choisie pour le modèle d'un mode (absent = Auto, la réflexion habituelle de Jaris).
   * Liée au modèle pour lequel elle a été choisie : jamais appliquée à un autre.
   */
  thinkChoices?: Partial<Record<ModelChoiceMode, StoredThinkChoice>>
  /** Design sonore (étape 31) : absent/true par défaut, false pour couper les bips d'interface (Options → Voix). */
  soundEffectsEnabled?: boolean
  /**
   * Étape 207 (Léo : « un correcteur un peu comme Apple ») : absent/true par défaut — la phrase dite est corrigée
   * (mots mal compris) avant que Jaris y réponde (transcriptCorrector.ts). false = la transcription brute. Étape 507 :
   * par la liste des mots que Jaris connaît, plus par un modèle.
   */
  voiceCorrectionEnabled?: boolean
  /** Étape 214 : accès depuis le téléphone (Tailscale) — absent/false = désactivé, choix explicite de Léo. */
  phoneAccessEnabled?: boolean
  /**
   * Options → Activation (étape 81) : les 3 façons de déclencher l'écoute sont toutes activables/
   * désactivables indépendamment, absent/true par défaut pour chacune. `activationWakeWordEnabled` est
   * le seul des trois qui redémarre le pipeline vocal quand il change (voir setWakewordEnabled,
   * main.ts) : c'est au démarrage du sidecar Python que le détecteur ONNX est chargé ou non, pas
   * quelque chose qui se bascule à chaud comme les deux autres.
   */
  activationKeyEnabled?: boolean
  activationWakeWordEnabled?: boolean
  activationOrbClickEnabled?: boolean
  /**
   * Étape 542 : raccourci « Parler à Jaris » choisi dans Options (format accelerator d'Electron, shared/shortcuts.ts).
   * Absent = la touche « + » du pavé numérique ; `null` = retiré. `activationKeyEnabled` n'a plus de ligne dans Options :
   * il ne sert qu'à relire un ancien profil (décochée = aucun raccourci tant que rien n'est choisi).
   */
  talkShortcut?: string | null
  /** Étape 542 : raccourci « Montrer à Jaris » (entourer une zone de l'écran). Absent ou `null` = aucun (choix de Léo). */
  showShortcut?: string | null
  /**
   * Étape 545 (Léo : « pouvoir choisir le thème dans les paramètres, par défaut celui du système, ne le demande PAS
   * au début ») : Options → Général. Absent = celui de Windows.
   */
  theme?: ThemeSetting
  /** Étape 546 : la dernière version ouverte dans la page « Nouveautés » (absent = jamais ouverte : pastille sur le bouton). */
  changelogSeen?: string
}

export type ThemeSetting = 'system' | 'light' | 'dark'

/**
 * Étape 542 : la zone de l'écran entourée par « Montrer à Jaris », envoyée au widget du mode en cours (Chat : pièce
 * jointe de la barre ; Vocal : vignette dans la capsule, lue avec la prochaine phrase).
 */
export interface ShownImage {
  /** Pour l'aperçu (`<img src>`). */
  dataUrl: string
  /** Les octets seuls, sans préfixe : ce qu'attend Ollama. */
  base64: string
  target: 'chat' | 'voice'
}

export interface RuntimeSetupStatus {
  pythonReady: boolean
  ollamaReady: boolean
  ready: boolean
}

/** Avancement de l'installation du premier lancement (voir runFirstRunSetup, firstRunSetup.ts). */
export interface RuntimeSetupProgress {
  step: 'ollama' | 'python'
  message: string
  /** Pourcentage quand il est connu (téléchargement) : absent pour une étape dont on ne peut pas mesurer l'avancement. */
  percent?: number
  /** true si CETTE étape a échoué : l'installation continue quand même avec les autres. */
  failed?: boolean
}

export interface MemoryGraphNode {
  id: string
  /** true pour le nœud central représentant l'utilisateur (pas une vraie note markdown). */
  isCenter?: boolean
}

export interface MemoryGraphLink {
  source: string
  target: string
}

/** Notes de la mémoire de Jaris et leurs liens [[...]], pour la vue graphe 3D (étape 10). */
export interface MemoryGraph {
  nodes: MemoryGraphNode[]
  links: MemoryGraphLink[]
}

/** Un échange voix (question/réponse) journalisé sur le disque, pour l'onglet "Historique" du menu Options. */
/** Une page trouvée par une recherche web (titre et adresse, rien de plus). */
export interface WebSource {
  title: string
  url: string
}

/**
 * Étape 273 (Léo : « quand il recherche sur le web, tu peux pas faire comme Claude, une petite flèche pour voir
 * ce qu'il recherche ? ») : ce que Jaris a fait sur le web pendant une réponse — chaque recherche avec ses
 * résultats, chaque page lue —, montré dans un bloc dépliable au-dessus de la réponse du Chat.
 * Étape 274 : `pending` — signalée dès son DÉBUT (la question cherchée s'affiche tout de suite), puis une seconde
 * fois, terminée, avec ses résultats. Seule la version terminée est gardée avec la réponse.
 */
export type WebActivity =
  | { kind: 'search'; query: string; results: WebSource[]; failed?: boolean; pending?: boolean }
  | { kind: 'read'; url: string; failed?: boolean; pending?: boolean }

export interface ConversationEntry {
  id: string
  timestamp: string
  transcript: string
  reply: string
  /**
   * Étape 173 : NOM du fichier PNG d'une image dessinée par Jaris (dossier generated-images), jamais l'image
   * elle-même — le Chat la relit sur le disque pour la réafficher après un redémarrage.
   */
  image?: string
  /** Étape 273 : recherches et pages lues pendant cette réponse, réaffichées après un redémarrage. */
  web?: WebActivity[]
}

/**
 * Emplacement réel actuel des trois briques lourdes de Jaris (modèles Ollama, environnement Python, cache
 * de reconnaissance/synthèse vocale), lu en direct sur le disque (voir modelsLocation.ts) — jamais une
 * simple valeur de profil qui pourrait dériver de la réalité si l'utilisateur ou un autre outil touche à
 * ces dossiers en dehors de Jaris.
 */
/**
 * Étape 143 : où vit RÉELLEMENT chaque partie de Jaris (lu sur le disque), et le dossier choisi (`root`,
 * `null` = emplacements par défaut de Windows).
 */
export interface ModelsLocationStatus {
  root: string | null
  items: { label: string; path: string }[]
}

/** Un micro détecté par PortAudio (sounddevice --list-devices), pour le sélecteur d'Options → Voix. */
export interface AudioInputDevice {
  index: number
  name: string
}

/** Un point de mesure du niveau sonore pendant un test micro (voir mic_test_level dans voice_server.py). */
export interface MicTestLevelPayload {
  level: number
}

/** Verdict final d'un test micro (voir mic_test_done dans voice_server.py). */
export interface MicTestDonePayload {
  detected: boolean
  /**
   * Étape 188 : que des zéros parfaits pendant tout le test — Windows donne un flux vide (micro coupé dans
   * Windows, ou accès au micro refusé aux applications de bureau), ce qu'un micro trop faible ne fait jamais.
   */
  silentStream: boolean
}

/**
 * main -> renderer (étape 325) : l'écoute peut-elle démarrer maintenant ? « Parler à Jaris », le clic sur l'orbe et la
 * touche « + » ne faisaient RIEN de visible quand le programme d'écoute chargeait encore, avait échoué, ou n'était pas
 * encore créé. `reason` dit pourquoi (`null` : c'est possible). `attempt` est vrai quand l'utilisateur vient d'essayer :
 * seul un essai fait APPARAÎTRE la raison près du bouton ; un simple changement d'état ne fait que la mettre à jour ou
 * l'effacer (écoute redevenue prête).
 */
export interface WakeAvailabilityPayload {
  reason: string | null
  attempt: boolean
}

/** Réponse au lancement d'un test micro ou du mot « Jaris » : `reason` dit pourquoi il n'a pas pu démarrer. */
export interface VoiceTestStartResult {
  started: boolean
  reason: string | null
}

/**
 * Une phrase entendue pendant le test du mot « Jaris » (étape 180, voir wake_test_heard dans voice_server.py) :
 * ce que la transcription a écrit, si le nom y a été reconnu, et si le son était trop court pour être transcrit.
 */
export interface WakeTestHeardPayload {
  text: string
  matched: boolean
  tooShort: boolean
  /** Niveau sonore le plus fort de la phrase, 0..1 (même échelle que le test micro). */
  peak: number
}

/**
 * Résultat de l'analyse complète des modèles (étape 13, obligatoire au premier lancement — voir
 * CapacityScan.tsx) : GPU détecté et meilleur modèle mesuré pour chaque palier + vision.
 */
export interface CapacityScanResult {
  gpuName: string | null
  vramGb: number | null
  models: ModelTiers
  visionModel: string
  /**
   * Meilleur modèle de code (CODE_CANDIDATES, hardwareScan.ts) qui tient réellement dans la VRAM+RAM de
   * cette machine — même logique que flash/medium/large/vision ci-dessus, exactement à la demande de Léo
   * ("pourquoi on choisit pas le meilleur modèle qu'on peut sur les paliers et télécharger comme vision") :
   * avant l'étape 46, le mode Code ignorait totalement la taille de la machine (2 choix fixes seulement).
   */
  codeModel: string
  /**
   * Modèles qu'il aurait fallu télécharger pour cette configuration mais qui ont été ignorés (trop gros pour
   * la VRAM+RAM combinées, ou pas assez d'espace disque) — voir runQuickSetup, benchmarkRunner.ts. Absent ou
   * vide si tout s'est téléchargé sans accroc : sans ce champ, la configuration se marquait "terminée" avec
   * succès même quand un palier entier manquait, sans jamais le dire clairement à l'utilisateur (étape 45).
   */
  skippedModels?: { model: string; reason: string }[]
  /** Étape 138 : meilleurs modèles non téléchargeables pour l'instant (voir Profile.blockedModels), remplacés par le suivant. */
  blockedModels?: { model: string; reason: string }[]
  /**
   * Étape 175 : le modèle d'image, installé par le même passage que les modèles Ollama. `error` = la machine
   * le fait tourner mais son installation a échoué (message déjà lisible par Léo).
   */
  image?: ImageModelPick & { error?: string }
  /** Étape 231 : le modèle de pilotage d'écran, même principe que `image` (absent du rôle si pas assez de puissance). */
  pilot?: PilotModelPick & { error?: string }
  /**
   * Le modèle vidéo et sa meilleure qualité possible ici (pickVideoModel, même décision que la carte des modèles).
   * Jamais téléchargé pendant la configuration (il s'installe depuis le mode Vidéo) : `installed` dit s'il est déjà là.
   */
  video?: VideoModelPick
}

/**
 * Avancement du téléchargement d'un modèle par Ollama (`completed`/`total` en octets, toutes couches du modèle
 * additionnées), pour la barre de progression de la configuration (CapacityScan.tsx). `null` = ce téléchargement
 * est fini (réussi ou non) : la barre disparaît.
 */
/**
 * Étape 514 : un modèle proposé au test de vitesse (speedTest.ts) — taille approximative (poids), déjà téléchargé ou
 * non, et sa vitesse actuelle sur ce PC (`null` si jamais testé).
 */
export interface SpeedTestModel {
  model: string
  sizeGb: number
  installed: boolean
  speed: number | null
  testedAt: string | null
  /** Étape 542 : une vitesse publiée existe (shared/publishedSpeeds.ts) — rien à mesurer ici pour ce modèle. */
  published: boolean
}

/** Étape 514 : l'avancement du test de vitesse, au fil de l'eau. */
export type SpeedTestEvent =
  | { type: 'progress'; done: number; total: number }
  | { type: 'downloading'; model: string; percent: number }
  | { type: 'measuring'; model: string; question: number; total: number }
  | { type: 'done'; model: string; speed: number }
  | { type: 'skipped'; model: string; reason: string }

export interface ModelPullProgress {
  model: string
  completed: number
  total: number
  /**
   * Pourcentage à afficher (createPullPercent, ollama.ts) : ne recule jamais quand Ollama découvre un fichier de plus
   * du modèle en route, et reste sous 100 tant que le téléchargement n'est pas fini.
   */
  percent: number
  /** Un fichier de plus du modèle est en cours : la barre attend que les octets reçus la rattrapent. */
  nextFile: boolean
}

/**
 * Les modèles choisis pour CETTE machine (getMyModelPicks, hardwareScan.ts), rôle par rôle, avec leurs scores
 * — affichés à l'écran d'accueil (CapacityScan.tsx) et dans Options → Modèles. Étape 137 : remplace les
 * "paliers" de comparaison (Palier 1/2/3...) à la demande de Léo — un choix personnalisé, calculé sur la VRAM
 * et la RAM réellement détectées, exactement comme ce qui est téléchargé.
 */
export type ModelRole = 'flash' | 'medium' | 'large' | 'vision' | 'code'

export interface MyModelPicks {
  gpuName: string | null
  vramGb: number | null
  ramGb: number
  /** Étape 138 : le modèle RÉELLEMENT utilisé par Jaris pour chaque rôle (celui du profil), pas l'idéal. */
  flash: ModelOverviewEntry
  medium: ModelOverviewEntry
  large: ModelOverviewEntry
  vision: ModelOverviewEntry
  code: ModelOverviewEntry
  /**
   * Rôles pour lesquels un meilleur modèle existe mais n'est pas celui utilisé : soit pas encore installé
   * (il suffit de « Retester la configuration »), soit bloqué au téléchargement (`blockedReason`).
   */
  upgrades: Partial<Record<ModelRole, { model: string; blockedReason: string | null }>>
  /**
   * Étape 140, Léo : "je veut etre sur que les model visbile sont réel". Vérifié auprès d'Ollama lui-même
   * (`/api/tags`), jamais supposé : les rôles dont le modèle affiché n'est PAS réellement installé, et les
   * modèles installés que Jaris n'utilise pour aucun rôle. `null` si Ollama n'a pas pu répondre (on ne
   * prétend alors rien, dans un sens comme dans l'autre).
   */
  installCheck: { notInstalled: ModelRole[]; otherInstalled: string[] } | null
  /**
   * Étape 537 (Léo : « tu peux mettre quand les deux ont les mêmes modèles, ou les 3 ») : les choix de « Mémoire des
   * modèles » qui donnent exactement les mêmes modèles sur ce PC, par groupe de 2 ou 3 (vide : tous différents).
   */
  sameMemoryModes?: MemoryMode[][]
  /**
   * Étape 174 : le modèle d'image (étape 494 : Z-Image-Turbo, à son meilleur niveau pour cette machine), ou aucun si
   * la machine n'a pas assez de puissance (pickImageModel, shared/imageModel.ts). Ajouté par le canal IPC (main.ts) à partir du matériel détecté
   * ci-dessus : absent seulement dans les appels internes qui n'en ont pas besoin.
   */
  image?: ImageModelPick
  /** Le modèle vidéo et sa meilleure qualité possible ici (pickVideoModel, shared/videoModel.ts). */
  video?: VideoModelPick
  /** Étape 231 : le modèle de pilotage d'écran (pickPilotModel, shared/pilotModel.ts). */
  pilot?: PilotModelPick
}

/**
 * Un modèle candidat pour UN palier donné (voir ModelOverviewGroup), pour le tableau comparatif de l'onglet
 * Modèles du menu Options. `toolCalling` vient soit d'un vrai run local de `npm run benchmark:models`
 * (scripts/benchmark-models.mjs) sur cette machine, soit — pour un modèle déjà vérifié par ailleurs
 * (scripts/verified-tool-scores.md) — du score de fiabilité partagé, valable pour tout le monde puisqu'il ne
 * dépend pas du matériel. `null` si rien de tout ça n'existe pour ce modèle (jamais de chiffre inventé).
 *
 * Vitesse : celle mesurée sur ce PC (`localSpeed`, étape 367 ; étape 498 : plus aucune vitesse publiée).
 */
export interface ModelOverviewEntry {
  model: string
  vramGb: number
  /** Paliers/rôles qui utilisent actuellement ce modèle dans le profil actif. Vide = modèle candidat non retenu. */
  usedIn?: string[]
  /** Repère affiché (Rapide/Moyen/Puissant), jamais un critère de choix — voir ModelCategory. */
  category?: ModelCategory
  /** Le modèle lit les images (seuls ceux-là peuvent tenir le rôle Vision). */
  readsImages?: boolean
  /**
   * Étape 533 (Léo : « on utilise UGI plus les duels ») : note de départ du modèle, sa note « NatInt » du classement UGI
   * (scripts/ugi-scores.md), multipliée par sa force aux duels pour le choisir. `null` : UGI ne le note pas — il entre en
   * duel, et Jaris le prend seulement quand ses duels prouvent qu'il est meilleur. Nos propres scores (appel d'outils,
   * demandes complètes, vision, code) ne s'affichent plus et ne choisissent plus rien.
   */
  ugi: number | null
  /**
   * Étape 367 : vitesse (tokens/s) de ce modèle sur CE PC — celle qui sert au choix de Faible et Moyen, mesurée par le
   * test de vitesse depuis l'étape 514 (`localSpeedKind` = `measured`). `null` si elle n'a pas encore été mesurée ici. Étape 498 :
   * plus aucune mesure publiée (Artificial Analysis : intelligence, vitesse, Omniscience, Terminal-Bench) dans Jaris.
   * Voir shared/localSpeed.ts.
   */
  localSpeed: number | null
  localSpeedKind: 'measured' | 'published' | null
  /** Étape 331 : version compressée téléchargée (« Q4_K_M », « Q8_0 », « MXFP4 »), voir MODEL_QUANTIZATION. */
  quantization?: string | null
  /**
   * Étape 370, Léo (« pourquoi il y a encore les anciens scores de Terminal-Bench et d'Artificial Analysis ») : les
   * points de duel de ce modèle par catégorie (ce qui décide maintenant), absents tant qu'il n'a jamais été voté.
   */
  duels?: Partial<Record<'conversation' | 'agent' | 'code' | 'vision', { points: number; duels: number }>>
  /**
   * Étape 329, Léo (« ça utilise combien de pourcentage ») : le calcul de la note de ce modèle pour le rôle où il
   * est affiché, facteur par facteur. Seulement dans « Modèles utilisés sur ta machine » (une note n'a de sens que
   * pour UN rôle) ; absent ailleurs.
   */
  note?: ModelNoteBreakdown | null
}

/**
 * Étape 329 : la note d'un modèle pour un rôle = `base` × chaque part (0 à 1), exactement le calcul qui choisit les
 * modèles (noteOf, hardwareScan.ts). Une part est ce qu'une mesure GARDE de la note : 1 = rien perdu.
 */
export interface ModelNoteBreakdown {
  /** La force donnée par les votes des duels du rôle (étape 355, avec leur nombre et leurs points) ; 1 sans vote. */
  base: { kind: 'duel'; value: number; duels?: number; points?: number } | null
  /** Étape 533 : la note UGI du modèle (point de départ) ; `null` si UGI ne le note pas. */
  ugi: number | null
  /** Force × note UGI ; `null` sans note UGI (le modèle n'est alors choisi que sur preuve des duels). */
  total: number | null
}

/**
 * Étiquette affichée à côté d'un modèle dans « Tous les modèles » (étape 160) : ce n'est PLUS une catégorie
 * de choix — chaque rôle cherche dans tous les modèles —, seulement un repère pour l'utilisateur.
 */
export type ModelCategory = 'Rapide' | 'Moyen' | 'Puissant'

/** Résultat de getModelOverview : TOUS les modèles dans une seule liste (étape 160), plus la VRAM totale
 * détectée sur la machine. */
export interface ModelOverviewResult {
  vramGb: number | null
  entries: ModelOverviewEntry[]
  /**
   * Modèle de code choisi automatiquement pour cette machine (étape 46, voir pickBestCodeModel dans
   * hardwareScan.ts) si aucun choix explicite n'est enregistré dans le profil — toujours défini, jamais null.
   */
  codeModel: string
  /**
   * Étape 486 (Léo : « mets en bas tous les duels de Code, tous les duels de Vision, et tous les duels en tout ») :
   * le nombre de duels votés par catégorie (chacun compté une fois, même si deux modèles y ont participé).
   */
  duelTotals?: Record<DuelCategory, number>
}

/**
 * Résultat de getOllamaVersionStatus (electron/services/dependencyServices.ts) : compare la version locale
 * d'Ollama à la dernière publiée sur GitHub, pour avertir l'utilisateur AVANT qu'un modèle échoue à se
 * télécharger faute d'une version trop ancienne (ex: qwen3.8:27b) — `null` tant que le check réseau n'a pas
 * abouti (ou a échoué, ex: pas de connexion) : jamais affiché comme "à jour" par défaut, juste absent.
 */
export interface OllamaVersionStatus {
  /** `null` : Ollama ne répond pas (étape 234 — avant, l'écran restait sur « Vérification… » pour toujours). */
  current: string | null
  /** `null` : dernière version impossible à vérifier (hors ligne, GitHub bloqué ou limite atteinte). */
  latest: string | null
  outdated: boolean
  /** Étape 336 : vrai quand Jaris utilise son propre Ollama, faux tant qu'il utilise celui installé sur Windows. */
  embedded: boolean
}

/**
 * Version de Jaris lui-même comparée à la dernière Release GitHub stable (étape 20, voir appUpdater.ts) —
 * même principe qu'OllamaVersionStatus ci-dessus, `null` tant que le check réseau n'a pas abouti.
 */
/** Lancement de Jaris au démarrage de Windows (Options → Général, étape 165). */
export interface LaunchAtStartupStatus {
  /** false hors d'une version installée sous Windows (développement) : l'interrupteur est alors grisé. */
  supported: boolean
  enabled: boolean
  /** Entrée présente mais désactivée dans les applications de démarrage de Windows : Jaris ne se lancera pas. */
  blockedByWindows: boolean
  /** Étape 491 : version Microsoft Store — le démarrage se règle dans Paramètres de Windows (état illisible ici). */
  store?: boolean
}

export interface AppVersionStatus {
  current: string
  latest: string
  outdated: boolean
}

/** Résultat d'une recherche manuelle de mise à jour (bouton "Rechercher une mise à jour", Options → Mise à jour). */
export interface UpdateCheckResult {
  status: AppVersionStatus | null
  error: string | null
}

/**
 * Avancement de la mise à jour de Jaris (étape 98), affiché pendant que le bouton "Mettre à jour" travaille.
 *
 * Léo : "quand on demande une mise à jour on ne sait pas quand c'est terminé". L'installeur pèse ~98 Mo
 * (mesuré) et se téléchargeait sans le moindre signe de vie : plusieurs minutes de bouton figé, impossible
 * de distinguer "ça avance" de "c'est planté".
 */
export interface UpdateProgress {
  /**
   * Ce qui se met à jour (étape 112). Le canal est le MÊME pour les deux boutons, donc chaque écran ne doit
   * afficher que les avancements qui le concernent : sans ce champ, mettre Ollama à jour ferait aussi bouger
   * la barre de l'onglet "Mise à jour" de Jaris, qui ne télécharge pourtant rien.
   */
  target: 'jaris' | 'ollama'
  /** 'download' pendant le téléchargement, 'install' une fois l'installeur lancé. */
  phase: 'download' | 'install'
  receivedBytes: number
  /** Taille annoncée par le serveur, `null` s'il ne l'annonce pas (aucune barre possible dans ce cas). */
  totalBytes: number | null
  /** 0-100, `null` quand la taille totale est inconnue. */
  percent: number | null
}

/** Un message du mode Chat (étape 30) — même Jaris et mêmes outils que la voix, mais en écrit. */
export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  /**
   * Aperçu (data URL) d'une image jointe par l'utilisateur, étape 91 — ou, depuis l'étape 173, d'une image
   * DESSINÉE par Jaris (message assistant, relue sur le disque à partir de ConversationEntry.image). Pour une
   * image jointe par l'utilisateur, UNIQUEMENT pour l'affichage dans le
   * fil pendant la session en cours. Jamais renvoyé par le main process ni écrit dans
   * conversation-history.json : y stocker du base64 ferait grossir ce fichier de plusieurs mégaoctets par
   * image, pour une vignette que personne ne relit. Rouvrir Jaris remontre donc la question et la réponse,
   * sans la vignette.
   */
  image?: string
  /** Étape 272 : réponse interrompue par le bouton « Arrêter » — le début déjà écrit est gardé tel quel. */
  stopped?: boolean
  /** Étape 273 : recherches web et pages lues pour cette réponse (bloc dépliable au-dessus d'elle). */
  web?: WebActivity[]
}

/**
 * Une conversation du Chat (étape 96). Jaris n'avait qu'un seul fil continu depuis l'étape 47 ; Léo a
 * demandé de pouvoir en tenir plusieurs. Le titre est dérivé du premier message (voir titleFromMessage,
 * conversationStore.ts) : rien à saisir à la main.
 *
 * Le canal VOCAL écrit toujours dans la conversation ACTIVE : changer de fil dans le Chat change donc aussi
 * celui que la voix continue, ce qui préserve la continuité voix <-> écrit acquise à l'étape 47.
 */
export interface ConversationSummary {
  id: string
  title: string
  /** ISO. */
  createdAt: string
  /** ISO, mis à jour à chaque échange — sert à trier la liste, la plus récente en premier. */
  updatedAt: string
  /** Nombre d'échanges enregistrés : 0 = conversation encore vide. */
  messageCount: number
}

/** Liste des conversations et laquelle est active — renvoyé par tous les canaux qui la modifient, pour que
 *  le renderer n'ait jamais à recharger la liste dans un second appel. */
export interface ConversationList {
  activeId: string
  conversations: ConversationSummary[]
}

/**
 * Formats d'image acceptés par la pièce jointe (Chat et mode Code), en UNE SEULE table partagée : le
 * renderer en tire les types MIME qu'il accepte au collage/glisser-déposer (`ACCEPTED_IMAGE_TYPES`,
 * src/lib/imageAttachment.ts) et le main process en tire à la fois les extensions du sélecteur natif et le
 * type MIME à renvoyer pour le fichier choisi (voir `pickImageFile`, main.ts).
 *
 * Deux listes séparées (une en MIME côté renderer, une en extensions côté main) finiraient forcément par
 * diverger — un format collable mais invisible dans le sélecteur de fichiers, ou l'inverse : c'est
 * exactement le genre de duplication qui a déjà mordu ce projet (voir CLAUDE.md, la copie locale de
 * CapacityScanResult dans hardwareScan.ts).
 */
export const IMAGE_TYPES_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp'
}

/** Résultat de « Enregistrer l'image » (étape 185) : `saved` false si Léo a annulé ou si l'écriture a échoué. */
/** Étape 362 : résultat de « Télécharger les votes » (rien sur une simple annulation). */
/** Étape 438 : « Préparer le fichier à m'envoyer » (Tous les modèles → Modèles à tester). */
export interface TestResultsExportResult {
  saved: boolean
  /** Rien de nouveau depuis le dernier fichier préparé. */
  empty?: boolean
  rows?: number
  models?: number
  sizeKb?: number
  error?: string
}

/** Étape 516 : fichier des vitesses enregistré (ou pourquoi pas). */
export interface SpeedExportResult {
  saved: boolean
  /** Aucune vitesse mesurée : rien à envoyer. */
  empty?: boolean
  models?: number
  error?: string
}

export interface DuelExportResult {
  saved: boolean
  /** Nombre de votes écrits dans le fichier. */
  count?: number
  error?: string
}

export interface SaveImageResult {
  saved: boolean
  /** Message lisible par Léo quand l'écriture a échoué (jamais sur une simple annulation). */
  error?: string
}

/**
 * Étape 548 : un document choisi pour le Chat. Son texte reste dans le main (relu au moment de l'envoi, par `id`) : l'écran
 * n'affiche que son nom, et ne renvoie jamais un texte qu'il faudrait croire.
 */
export interface PickedChatDocument {
  id: string
  name: string
  /** Seul le début a été lu (document très long). */
  truncated: boolean
}

/** Étape 550 : ce que « Image ou fichier » a choisi — une image (réduite par l'écran) ou un document (lu par le main). */
export type PickedChatFile = { kind: 'image'; image: PickedImageFile } | { kind: 'document'; document: PickedChatDocument }

/**
 * Fichier image choisi via le sélecteur NATIF ouvert par le main process (voir `pickImageFile`) : les
 * octets bruts, tels que lus sur le disque, à réduire ensuite côté renderer par le MÊME chemin que le
 * collage et le glisser-déposer (fileToImageAttachment/pickedFileToImageAttachment).
 */
export interface PickedImageFile {
  /** Nom du fichier, affiché sous l'aperçu. */
  name: string
  /** Type MIME déduit de l'extension, vide si elle n'est pas dans IMAGE_TYPES_BY_EXTENSION. */
  type: string
  /** Octets du fichier encodés en base64, sans préfixe `data:`. */
  base64: string
}

/**
 * Résultat d'une génération d'application en mode Code (étape 30) : le code complet d'une page autonome
 * (HTML + CSS + JS dans un seul fichier, aucune dépendance réseau) et l'endroit où il a été enregistré sur
 * le disque, pour pouvoir le rouvrir/modifier en dehors de Jaris.
 */
export interface GeneratedApp {
  html: string
  /** URL isolée ajoutée par le main lors de l'envoi au renderer. */
  previewUrl?: string
  /** Dossier du projet généré sur le disque (contient index.html). */
  path: string
  /**
   * Problèmes structurels encore détectés après la passe de réparation (voir validateGeneratedHtml) :
   * vide si le fichier est sain. Affichés tels quels à l'utilisateur plutôt que de faire passer une page
   * cassée pour un succès — sur un petit modèle local, ça arrive.
   */
  issues: string[]
  /**
   * Combien des derniers `issues` sont des erreurs de syntaxe JavaScript (codegen.issue.scriptBroken, qui dit
   * déjà quoi faire : « corrige l'erreur ») : le conseil « relance la génération » ne s'affiche que s'il reste
   * d'autres problèmes, sinon les deux conseils se contrediraient.
   */
  scriptErrors?: number
  /** Application rouverte depuis la liste, pas tout juste générée : ses problèmes ne sont pas « non corrigés ». */
  reopened?: boolean
}

/**
 * Mode Image (étape 200, Léo : « enlève Montage, on le remplace par Image comme ChatGPT »). Le moteur de dessin
 * local existe depuis l'étape 173 (imageGenerator.ts) ; cet écran lui donne sa propre page.
 */
export interface ImageStudioStatus {
  /** Windows uniquement : le moteur publié (sd-cli) est un programme Windows. */
  supported: boolean
  /** La machine a-t-elle assez de mémoire pour dessiner (même décision qu'Options → Modèles) ? */
  capable: boolean
  /** Pourquoi elle ne peut pas, en clair, quand `capable` est faux. */
  reason: string | null
  /** Au moins un niveau du modèle de dessin est prêt sur le disque (moteur compris). */
  installed: boolean
  /** Étape 494 : les niveaux que la machine fait tourner, du plus léger au plus fidèle. */
  qualities: ImageQualityStatus[]
}

/** Un niveau du modèle de dessin (Q2…Q8) dans le mode Image. */
export interface ImageQualityStatus {
  id: ImageQuality
  label: string
  /** Téléchargé et prêt. */
  installed: boolean
  /** Ce qu'il reste à télécharger pour lui (moteur compris s'il manque), ex. « 6,6 Go ». */
  downloadLabel: string
}

/** Une image dessinée, telle que la liste l'affiche (seul le NOM du fichier voyage, jamais un chemin). */
export interface GeneratedImageSummary {
  fileName: string
  label: string
  timestamp: number
}

/** Mode Vidéo (étape 203) : mêmes informations que le mode Image, pour le modèle Wan 2.2. */
/** Une qualité du modèle vidéo telle que l'écran la montre (étape 205). */
export interface VideoQualityStatus {
  id: 'light' | 'q6' | 'q8' | 'original'
  label: string
  /** Téléchargée et prête. */
  installed: boolean
  /** Ce qu'il reste à télécharger pour elle (moteur compris s'il manque), ex. « 12,8 Go ». */
  downloadLabel: string
}

export interface VideoStudioStatus {
  /** Windows uniquement : le moteur publié (sd-cli) est un programme Windows. */
  supported: boolean
  /** Au moins une qualité tient sur cette machine. */
  capable: boolean
  /** Pourquoi aucune ne tient, en clair, quand `capable` est faux. */
  reason: string | null
  /** Les qualités que CETTE machine peut faire tourner, de la plus légère à la plus fidèle. */
  qualities: VideoQualityStatus[]
}

/** Une vidéo créée par le mode Vidéo (fichier .webm ; seul son NOM voyage entre l'écran et le main). */
export interface GeneratedVideoSummary {
  fileName: string
  label: string
  timestamp: number
}

/**
 * Avancement EN DIRECT de l'étape en cours d'une génération (mode Code, étape 99).
 *
 * Léo : "quand on demande une mise à jour [d'une application, en mode Code] on ne sait pas quand c'est
 * terminé et des fois c'est bloqué et ça fait rien". Une génération enchaîne 2 à 4 appels au modèle local,
 * chacun pouvant durer plusieurs minutes sans rien afficher : rien ne distinguait un modèle qui travaille
 * d'un modèle bloqué. `charsWritten` est la preuve du mouvement — il monte tant que le modèle écrit.
 *
 * Contrairement à `codeGenStatus` (une ligne AJOUTÉE au journal à chaque étape franchie), ce message
 * REMPLACE le précédent : c'est l'état courant, pas un historique.
 */
/**
 * Une action de Jaris sur un fichier, en mode Code (étape 286, Léo : « enlève l'autre carré […] mets les trucs
 * qu'il est en train de faire, par exemple ajouter plus 500 lignes de code dans index »). Affichée comme une
 * ligne de la conversation (« Modifié index.html +500 −3 »), au lieu d'une ligne de texte brut dans un journal.
 */
export interface CodeActivity {
  kind: 'read' | 'edit' | 'create' | 'rewrite' | 'delete'
  path: string
  /** Lignes ajoutées et retirées (absentes pour une lecture ou une suppression). */
  added?: number
  removed?: number
}

/**
 * Ce que l'agent du mode Code dit à l'utilisateur pendant un tour (étape 286) : « Je lis index.html pour trouver le
 * score. » `id` = numéro du tour ; le même id met à jour la phrase en direct, un texte vide la retire.
 */
export interface CodeNarration {
  id: number
  text: string
}

/**
 * Le fichier que Jaris est EN TRAIN d'écrire (étape 288, Léo : « mets ce qu'il fait en direct, par exemple code
 * index.html plus 20 lignes ») : mis à jour à chaque ligne reçue du modèle, `null` quand il a fini. `review` : il
 * relit et réécrit le fichier (relecture d'une application générée).
 */
export interface CodeLiveWrite {
  kind: 'write' | 'edit' | 'review'
  path: string
  /** Lignes déjà écrites pour ce fichier. */
  lines: number
}

export interface CodeGenProgress {
  /** Ce que Jaris fait en ce moment ("Écriture de l'application", "Relecture du code"…). */
  label: string
  /** Étape courante sur le nombre total prévu — "étape 2 sur 3". */
  stepIndex: number
  stepCount: number
  /** Caractères déjà écrits par le modèle pour CETTE étape. */
  charsWritten: number
  /** true tant que le modèle réfléchit sans avoir encore écrit le moindre caractère de code. */
  thinking: boolean
  /**
   * Temps écoulé depuis le dernier signe de vie du modèle. Envoyé toutes les secondes pendant une étape
   * (battement de cœur) : c'est ce qui permet de dire "ça n'avance plus depuis 40 s" au lieu de laisser
   * l'utilisateur deviner — un chronomètre côté écran, lui, continuerait de tourner même si Ollama était
   * mort.
   */
  idleMs: number
  /**
   * Étape 325 : temps écoulé depuis le DÉBUT de l'appel au modèle (chargement, lecture, puis réflexion). `idleMs` repart
   * de zéro à chaque fragment de réflexion reçu : il ne peut pas dire depuis combien de temps le modèle réfléchit.
   */
  elapsedMs: number
  /**
   * Étape 291 (Léo : « pourquoi tu mets aucune nouvelle du modèle depuis 20 s, et après il écrit ») : où en est le
   * modèle. Avant son premier mot il se CHARGE en mémoire (`loading`), puis LIT tout ce qu'on lui envoie (`reading`) —
   * deux phases muettes, normales, qui peuvent durer longtemps. Ensuite il réfléchit (`thinking`) ou écrit (`writing`).
   */
  phase: 'loading' | 'reading' | 'thinking' | 'writing'
  /**
   * Étape 326 (Léo : 35 min de « Réfléchit… » sans rien voir bouger) : la fin de ce que le modèle pense, reçue au fil
   * de l'eau, pendant qu'il réfléchit seulement — l'écran la montre sous une petite flèche, comme Claude ou ChatGPT.
   */
  thinkingText?: string
  /**
   * Étape 365 (duels Code figés jusqu'à 40 min, Léo : « rien ne bougeait ») : le nombre TOTAL de caractères de réflexion
   * reçus pendant cette étape — `thinkingText` n'en garde que la fin. Un compteur qui monte prouve que le modèle
   * travaille, sans montrer ce qu'il pense (en duel, ce texte pourrait nommer le modèle).
   */
  thinkingChars?: number
}

/**
 * Une application déjà générée, listée dans "Récents" (mode Code) — repéré par Léo en usage réel : chaque
 * génération est enregistrée sur le disque, mais rien n'en gardait la liste avant, donc relancer Jaris
 * perdait l'accès à tout ce qui avait déjà été généré. `label` vient du nom de dossier (déjà lisible),
 * jamais recalculé depuis le HTML pour rester rapide même avec beaucoup d'applications.
 */
export interface GeneratedAppSummary {
  path: string
  label: string
  /** Date de génération (Date.now() au moment de l'enregistrement, voir codeGenerator.ts). */
  timestamp: number
}

/**
 * Mode Code → dépôts GitHub (étape 277, Léo : « pouvoir connecter Jaris à GitHub pour Code », « travailler sur mes
 * dépôts », connexion « la plus facile pour les utilisateurs »). Le jeton de connexion ne quitte JAMAIS le main :
 * l'écran ne voit que ces descriptions.
 */
export interface GithubStatus {
  /** Faux tant qu'aucune application GitHub n'est configurée pour Jaris (identifiant client vide) : tout est masqué. */
  available: boolean
  connected: boolean
  /** Nom du compte GitHub connecté, `null` s'il n'a pas pu être lu (réseau coupé). */
  login: string | null
  /** Étape 297 : déconnecté alors que Jaris avait été connecté — et pourquoi (voir GithubConnectionRecord). */
  lost?: GithubLostConnection | null
}

/**
 * Pourquoi Jaris n'est plus connecté : le fichier du jeton a disparu, Windows n'a pas pu le relire (chiffrement),
 * GitHub l'a refusé, ou il n'avait jamais pu être chiffré et n'était gardé qu'en mémoire jusqu'à la fermeture.
 */
export type GithubLostReason = 'missing' | 'unreadable' | 'rejected' | 'memoryOnly'

export interface GithubLostConnection {
  reason: GithubLostReason
  login: string | null
  connectedAt: number
}

/** Le code à taper sur github.com/login/device (connexion par code, sans mot de passe donné à Jaris). */
export interface GithubDeviceCode {
  userCode: string
  verificationUri: string
}

export interface GithubRepoSummary {
  /** « propriétaire/nom ». */
  fullName: string
  private: boolean
  description: string | null
  defaultBranch: string
  pushedAt: string | null
}

/** Un fichier changé par Jaris et PAS encore enregistré sur GitHub. `before`/`after` à `null` : créé/supprimé. */
export interface RepoChange {
  path: string
  kind: 'added' | 'modified' | 'deleted'
  before: string | null
  after: string | null
}

/**
 * Le site d'un dépôt, jouable dans l'aperçu (étape 287) : `entry` est sa page d'accueil (index.html le plus souvent),
 * `url` l'adresse isolée qui la sert avec les autres fichiers du dépôt. `null` partout : aucune page web à montrer.
 */
export interface RepoPreview {
  entry: string | null
  url: string | null
}

/**
 * Étape 327 : un fichier du dépôt pour la vue « Code » (Léo : « avoir aperçu et code dans code »). La version
 * PRÉPARÉE par Jaris d'abord, comme l'aperçu : on lit ce qui serait enregistré.
 */
export interface RepoFileContent {
  /** Le texte, ou `null` : fichier binaire (image, police…) ou trop lourd pour être affiché. */
  text: string | null
  /** Le fichier n'existe plus (supprimé entre la liste et la lecture). */
  missing?: boolean
}

/** Un dépôt ouvert dans le mode Code, avec ses changements en attente. */
export interface RepoView {
  fullName: string
  branch: string
  defaultBranch: string
  private: boolean
  htmlUrl: string
  fileCount: number
  /** Vrai si GitHub n'a pas donné la liste complète des fichiers (dépôt géant). */
  truncated: boolean
  changes: RepoChange[]
}

export interface RepoAgentResult {
  /** Ce que Jaris a fait, ou sa réponse si la demande était une question. */
  summary: string
  /** Le dépôt avec tous ses changements en attente, ceux d'avant cette demande compris. */
  view: RepoView
  /**
   * Étape 303 : le travail est allé à son terme (ni limite d'étapes, ni échec répété). Seul un travail terminé est
   * enregistré tout seul sur GitHub : un travail interrompu en route reste en attente, à vérifier.
   */
  finished: boolean
}

export interface RepoCommitResult {
  sha: string
  /** Page du commit sur github.com. */
  url: string
  view: RepoView
}

/** Canaux IPC main -> renderer pour piloter le visage et afficher la conversation. */
/**
 * Étape 355 — le Duel (Léo : « un bouton duel, une session télécharge 4-6 modèles qui tiennent, anonymes, on choisit
 * conversation, code ou vocal, et on vote, à la place d'Artificial Analysis »). L'écran ne reçoit JAMAIS le nom d'un
 * modèle pendant une session : seulement « A » et « B ». Les noms ne sortent qu'à la fin (DuelSummary).
 */
/** Pourquoi un modèle de Jaris ne peut pas entrer dans un duel sur ce PC (étape 363 : affiché en gris, jamais caché). */
export type DuelUnavailableReason =
  | { kind: 'tooBig'; needGb: number; budgetGb: number }
  | { kind: 'ollama'; version: string }
  | { kind: 'blocked' }

/** Un modèle de Jaris tel que le Duel le voit sur ce PC : disponible ou non, et pourquoi. */
export interface DuelModelOption {
  model: string
  vramGb: number
  /** `null` = le modèle peut entrer dans un duel. */
  reason: DuelUnavailableReason | null
  /** Déjà téléchargé (rempli par planDuel). */
  installed?: boolean
  /** Étape 384 : duels déjà votés dans cette catégorie (rempli par planDuel). */
  duels?: number
  /**
   * Étape 414 : vitesse de génération mesurée sur CE PC en tokens/s (étape 498 : plus rien de publié), `null` si
   * inconnue ou si les modèles tournent sur une autre machine (la vitesse de ce PC n'y dirait rien).
   */
  speed?: number | null
  speedKind?: 'measured' | 'published' | null
}

export interface DuelPlan {
  category: DuelCategory
  /** Modèles qui tiennent sur ce PC (étape 376 : sans condition de score d'appel d'outils). */
  available: number
  /** Chaque taille de session possible : combien de modèles à télécharger, leur poids, et si le disque a la place. */
  sizes: { count: number; toDownload: number; downloadGb: number; fitsDisk: boolean }[]
  freeDiskGb: number | null
  /** Ce que Jaris a détecté sur ce PC : carte graphique (`null` = aucune détectée) et RAM, en Go. */
  machine: { vramGb: number | null; ramGb: number }
  /** Étape 363 : tous les modèles de Jaris, pour les choisir à la main (ceux qui ne conviennent pas, grisés). */
  models: DuelModelOption[]
  /** Place utilisable pour des téléchargements (place libre moins la marge de sécurité), `null` si inconnue. */
  downloadBudgetGb: number | null
  /**
   * Étape 377 : les modèles tournent sur une autre machine (`machine` est alors la sienne). `version` = Ollama répond,
   * `error` = il ne répond pas (rien ne peut commencer).
   */
  remote: { host: string; version: string | null; error: string | null } | null
}

/**
 * Étape 365 (duels Code figés jusqu'à 40 min, Léo : « rien ne bougeait ») : où en est la génération d'un côté — des
 * NOMBRES seulement, jamais le texte de la réflexion (il pourrait nommer le modèle et casser l'anonymat du duel).
 */
export interface DuelCodeProgress {
  step: number
  steps: number
  charsWritten: number
  thinkingChars: number
  /** Temps depuis le dernier fragment reçu du modèle : dit « rien reçu depuis… » au lieu de laisser deviner. */
  idleMs: number
  elapsedMs: number
}

/** Ce que fait un modèle pendant son tour, en données (l'écran l'écrit dans sa langue). */
export type DuelActivity =
  | { kind: 'loading' | 'reading' | 'thinking' | 'writing'; code?: DuelCodeProgress }
  | { kind: 'action'; action: DuelAction }

export interface DuelSideView {
  status: 'idle' | 'running' | 'done' | 'error' | 'stopped'
  /** Étape 416 : Léo a demandé « Écrire le code maintenant » pendant ce tour (le bouton ne revient pas). */
  hurried?: boolean
  /** La réponse, partielle pendant qu'elle s'écrit. */
  text: string
  activity: DuelActivity | null
  startedAt: number | null
  durationMs: number | null
  /** Ce que le modèle a fait sur le PC (application ouverte, texte tapé…), à vérifier par Léo. */
  actions: DuelAction[]
  /** Mode Code : l'application écrite, dans l'aperçu isolé. */
  previewUrl: string | null
  /** Duel Vocal : la réponse lue existe (getDuelAudio). */
  audio: boolean
  audioError: string | null
  error: string | null
  /** Un outil de Jaris a échoué (recherche, vision…) : pas la faute du modèle, le duel ne peut pas être voté. */
  trouble: DuelToolTrouble | null
  /** Étape 401 : les réponses d'avant, quand Léo a répondu aux modèles ; la réponse en cours est `text`/`actions`. */
  earlier: DuelTurn[]
  /**
   * Étape 504 : duel Agentique — le jugement automatique du test des demandes complètes (tâche faite ou non), montré
   * seulement APRÈS le vote de Léo (`null` avant, ou hors Agentique).
   */
  check?: boolean | null
  /**
   * Étape 549 (capture de Léo : « Modèle B en attente depuis 30 min ») : dans une file, POURQUOI ce côté attend — la
   * mémoire de la carte ne tient pas son modèle avec ceux des duels en cours (`rounds`), ou son modèle se télécharge.
   */
  waitingFor?: { kind: 'memory'; rounds: number[] } | { kind: 'download' }
}

export interface DuelRoundView {
  /** Numéro du duel dans la session, à partir de 1. */
  number: number
  prompt: string | null
  /** Étape 401 : ce que Léo a répondu aux deux modèles depuis la demande, dans l'ordre. */
  followUps: string[]
  a: DuelSideView
  b: DuelSideView
  /** Étape 358 : après le vote, les noms sont révélés (comme sur Arena) ; `null` avant le vote. */
  revealed: { a: string; b: string; outcome: DuelOutcome; voteId?: string } | null
  /** Étape 379 : les deux modèles travaillent en même temps (duel Code, et assez de mémoire pour les deux). */
  together?: boolean
  /**
   * Léo (« si le B bugue on doit tout refaire ») : un côté peut recevoir un autre modèle de la session, même demande,
   * sans rien refaire de l'autre côté. Faux après le vote, après une réponse de Léo, en série ou avec Claude.
   */
  canSwap?: boolean
  /** Étape 484 : série Vision — le nom de l'image proposée à décrire (l'écran l'affiche depuis duelVisionSamples). */
  sample?: string
}

export interface DuelBatchItemView {
  number: number
  prompt: string
  a: DuelSideView['status']
  b: DuelSideView['status']
  revealed: { a: string; b: string; outcome: DuelOutcome; voteId?: string } | null
  /** Étape 484 : série Vision — le nom de l'image proposée. */
  sample?: string
}

/** Étape 476 : l'avis de Claude sur les deux descriptions d'un Duel Vision (un conseil, jamais un vote). */
export interface DuelAdvice {
  outcome: DuelOutcome
  reason: string
}

export interface DuelSessionView {
  id: string
  category: DuelCategory
  /** Étape 504 : Discussion « lue à voix haute » (l'ancien duel Vocal) : les réponses sont lues par la voix de Jaris. */
  spoken?: boolean
  /**
   * Étape 506 (Léo : « ajoute plein de propositions agentique ») : en Agentique, les tâches que Léo peut choisir (le
   * premier message de chacune) ; `played` : déjà jouée dans cette session.
   */
  agentTasks?: { id: string; text: string; played: boolean; level?: 'simple' | 'hard' }[]
  phase: 'preparing' | 'ready' | 'ended'
  /** Étape 377 : les modèles de la session tournent sur une autre machine (téléchargés là-bas, pas sur ce PC). */
  remote?: boolean
  modelCount: number
  /** Téléchargement des modèles de la session, sans leur nom. */
  /** `installed` (étape 365) : modèles choisis déjà sur le PC, que la session ne télécharge pas. */
  preparing: { done: number; total: number; percent: number | null; installed: number } | null
  /** Modèles retirés de la session faute d'avoir pu être téléchargés. */
  dropped: number
  /** Étape 380 : pourquoi le dernier téléchargement a échoué, sans nom de modèle (`null` = aucun échec). */
  dropReason?: string | null
  votes: number
  round: DuelRoundView | null
  /**
   * Étape 381 : la file de duels Code lancés d'un coup (`null` = un duel à la fois). `round` est le duel ouvert, ou
   * `null` quand Léo regarde la liste. Les noms n'y apparaissent qu'une fois le duel voté (`revealed`).
   */
  batch?: DuelBatchItemView[] | null
  /**
   * Étape 382 : une série de duels Code qui tourne seule (`null` = pas de série). `download` = le modèle suivant en
   * cours de téléchargement (sans son nom) ; `waiting` = pourquoi elle attend ; `active` = elle tourne encore.
   */
  series?: {
    perModel: number
    download: { percent: number | null } | null
    waiting: 'ollama' | 'disk' | null
    deleted: number
    active: boolean
    /** Étape 457 : sur la machine louée, des duels tournent mais rien n'avance depuis ce nombre de minutes (sinon null). */
    stalledMinutes?: number | null
    /** Étape 458 : un modèle tourne sur le processeur alors que les cartes de la machine louée sont presque libres. */
    cpuFallback?: boolean
  } | null
  /**
   * Étape 399 : Claude écrit les demandes et vote, sans Léo (`null` = pas de juge). `index` = duels déjà passés ;
   * `step` = ce qui se passe maintenant ; `last` = le dernier vote proposé (côté A/B, sans nom) ; `stopped` = arrêté.
   */
  judge?: {
    total: number
    index: number
    judged: number
    skipped: number
    step: 'question' | 'a' | 'b' | 'judge' | null
    last: { outcome: DuelOutcome; reason: string } | null
    finished: boolean
    stopped: boolean
    error: string | null
  } | null
  /**
   * Étape 488 : Claude vote tout seul sur les duels prêts de la file. `current` = le duel chez lui maintenant ; `left` =
   * duels prêts qu'il n'a pas encore vus (une fois fini : ceux qui restent à voter) ; `skipped` = laissés à Léo.
   */
  autoVote?: {
    model: DuelAdviceModel
    effort: DuelAdviceEffort
    current: number | null
    voted: number
    skipped: number
    left: number
    running: boolean
    stopping: boolean
    error: string | null
  } | null
  error: string | null
}

/** Étape 399 : ce que l'écran sait de la clé API Claude (jamais la clé elle-même). */
export interface ClaudeKeyStatus {
  saved: boolean
  last4: string | null
}

/** Étape 399 : un vote proposé par Claude, montré à Léo pour qu'il le valide ou le refuse (sans les noms). */
export interface DuelReviewView {
  id: string
  at: number
  prompt: string
  a: DuelVoteSide
  b: DuelVoteSide
  outcome: DuelOutcome
  reason: string
}

export interface DuelStandingView {
  model: string
  /** Points façon Arena (étape 358) : tous les modèles partent de 0. */
  score: number
  /** Marge de l'intervalle de confiance à 95 %, en points (score ± margin). */
  margin: number
  /** Multiplicateur de la note de Jaris (1 à 0 point). */
  strength: number
  /** Rangs possibles compte tenu de l'incertitude (« Rank Spread » d'Arena). */
  rankBest: number
  rankWorst: number
  wins: number
  losses: number
  ties: number
  duels: number
}

export interface DuelSummary {
  category: DuelCategory
  /** Les duels de la session, noms révélés. */
  rounds: { prompt: string; modelA: string; modelB: string; outcome: DuelOutcome }[]
  /** Le classement de la catégorie, TOUS les votes compris (pas seulement cette session). */
  ranking: DuelStandingView[]
  /** Ce que les votes changent au choix de Jaris : `applied` = déjà en service (le modèle est installé). */
  changes: { role: 'flash' | 'medium' | 'large' | 'code' | 'vision'; from: string | null; to: string; applied: boolean }[]
  /** Modèles téléchargés pour la session ; `inUse` = Jaris s'en sert, jamais proposé à la suppression. */
  downloaded: { model: string; sizeGb: number; inUse: boolean }[]
}

/**
 * Un modèle que le bouton « Tester ces modèles » propose, avec ce qui lui manque (étape 431) : `missing` = épreuve
 * jamais mesurée, `redo` = quelques questions à refaire dans la dernière série (délai dépassé, erreur), `remeasure` =
 * score à remesurer. `tools` = appels d'outils (les 78 questions et les demandes complètes).
 */
export type ModelToTestReason = 'missing' | 'redo' | 'remeasure'
export interface ModelToTest {
  model: string
  needs: { test: 'tools' | 'vision' | 'code'; reason: ModelToTestReason }[]
  /**
   * Étape 433 : durée estimée du test de ce modèle sur CE PC (sans le téléchargement), d'après les temps déjà mesurés
   * dans le fichier brut des tests ; `null` quand rien de comparable n'a encore été mesuré ici.
   */
  estimatedMs: number | null
}

export interface DuelRankingView {
  category: DuelCategory
  votes: number
  /** Votes de ce PC pas encore envoyés à Léo/livrés avec Jaris : ils ne comptent pas encore (étape 430). */
  pending: number
  ranking: DuelStandingView[]
}

/** Un duel voté, pour l'historique (noms révélés dès le vote, étape 358 ; `null` gardé pour la forme). */
export interface DuelHistoryEntry {
  id: string
  category: DuelCategory
  at: number
  prompt: string
  /** Étape 401 : ce que Léo a répondu aux deux modèles avant de voter. */
  followUps: string[]
  outcome: DuelOutcome
  modelA: string | null
  modelB: string | null
  /** Les deux réponses, ou `null` pour un duel voté avec une version qui ne les gardait pas. */
  sides: { a: DuelVoteSide; b: DuelVoteSide } | null
  /** Étape 488 : voté par Claude (identifiant du modèle), pas par Léo. Absent = Léo a voté. */
  judge?: string
}

export const IPC_CHANNELS = {
  emotion: 'jaris:emotion',
  transcript: 'jaris:transcript',
  /** main -> renderer, étape 252 : ce que Jaris fait pendant une demande vocale (« Je réfléchis… 12 s »), `null` à la fin. */
  voiceActivity: 'jaris:voice-activity',
  reply: 'jaris:reply',
  log: 'jaris:log',
  setupStatus: 'jaris:setup-status',
  startupState: 'jaris:startup-state',
  getStartupState: 'jaris:get-startup-state',
  /** renderer -> main : déclenche l'écoute manuellement (sans dire le mot d'activation). */
  triggerWake: 'jaris:trigger-wake',
  /** main -> renderer, étape 325 : pourquoi l'écoute ne peut pas démarrer maintenant (WakeAvailabilityPayload). */
  wakeAvailability: 'jaris:wake-availability',
  /** renderer <-> main : profil utilisateur (prénom), demandé une seule fois au premier lancement. */
  getProfile: 'jaris:get-profile',
  saveProfile: 'jaris:save-profile',
  patchProfile: 'jaris:patch-profile',
  /**
   * Langue de Jaris (Léo : « jaris doit détecter la langue de Windows et traduire jaris, et sinon tu peux changer dans
   * les paramètres »). `languageState` est SYNCHRONE (renderer -> main, au chargement de la page) : l'écran doit
   * s'afficher directement dans la bonne langue, jamais en français une fraction de seconde avant de basculer.
   */
  languageState: 'jaris:language-state',
  /** renderer -> main : choisit la langue (`auto` = celle de Windows). */
  setLanguage: 'jaris:set-language',
  /** main -> renderer : la langue a changé (toutes les fenêtres se traduisent aussitôt). */
  languageChanged: 'jaris:language-changed',
  /** renderer -> main : ouvre le dossier de mémoire markdown de Jaris dans l'explorateur de fichiers. */
  openMemoryFolder: 'jaris:open-memory-folder',
  /** renderer <-> main : récupère les notes de la mémoire et leurs liens, pour la vue graphe 3D. */
  getMemoryGraph: 'jaris:get-memory-graph',
  /** renderer <-> main : récupère le contenu markdown complet d'une note (clic sur un nœud du graphe). */
  getMemoryNoteContent: 'jaris:get-memory-note-content',
  /** renderer -> main : la lecture audio de la dernière réponse est terminée, on peut repasser en idle. */
  audioEnded: 'jaris:audio-ended',
  /** renderer <-> main : synthétise une phrase d'exemple avec une voix donnée, pour la comparer avant de la choisir. */
  previewVoice: 'jaris:preview-voice',
  // Étape 548 : « Lire à voix haute » sous une réponse du Chat (la voix de Jaris).
  readAloud: 'jaris:read-aloud',
  /** renderer (fenêtre réglages) -> main : l'onboarding vient de se terminer, bascule vers le widget flottant. */
  onboardingFinished: 'jaris:onboarding-finished',
  /** renderer (widget) -> main : ouvre la fenêtre de réglages (Options, cerveau de Jaris). */
  openSettings: 'jaris:open-settings',
  /** renderer <-> main : récupère l'historique complet des échanges voix (transcription, réponse, date). */
  getConversationHistory: 'jaris:get-conversation-history',
  /** renderer <-> main : efface définitivement l'historique des échanges (fichier + court terme en mémoire). */
  clearConversationHistory: 'jaris:clear-conversation-history',
  /** renderer -> main : révèle le fichier conversation-history.json dans l'explorateur de fichiers. */
  openConversationHistoryFile: 'jaris:open-conversation-history-file',
  /** renderer -> main : ouvre le journal des demandes (étape 245), ou le montre dans son dossier pour l'envoyer. */
  openRequestJournal: 'jaris:open-request-journal',
  /** renderer <-> main : liste tous les modèles candidats (tous paliers + vision) avec leurs métriques, pour l'onglet Modèles. */
  getModelOverview: 'jaris:get-model-overview',
  getOllamaVersionStatus: 'jaris:get-ollama-version-status',
  /** main -> renderer : nouveau statut de version d'Ollama (ex : fin de l'installeur officiel, étape 170). */
  ollamaVersionStatusChanged: 'jaris:ollama-version-status-changed',
  updateOllama: 'jaris:update-ollama',
  /** renderer <-> main : modèles de Jaris à tester et ce qui leur manque (describeModelsToTest, hardwareScan.ts). */
  getUnscoredModels: 'jaris:get-unscored-models',
  /** renderer -> main : teste ces modèles avec le script de test (étape 168), résout à la fin. */
  testUnscoredModels: 'jaris:test-unscored-models',
  /** renderer -> main : arrête le test en cours (étape 441) ; ce qui est fini reste, le prochain lancement reprend. */
  stopUnscoredTest: 'jaris:stop-unscored-test',
  /** renderer -> main : montre le fichier de résultats de ce test dans l'Explorateur. */
  showUnscoredResults: 'jaris:show-unscored-results',
  /** Étape 514 : test de vitesse — modèles proposés, lancement (résout à la fin), arrêt, avancement (main -> renderer). */
  getSpeedTestModels: 'jaris:get-speed-test-models',
  runSpeedTest: 'jaris:run-speed-test',
  stopSpeedTest: 'jaris:stop-speed-test',
  /** Étape 516 : le fichier des vitesses à m'envoyer (publiées ensuite dans Jaris pour tout le monde). */
  exportSpeedResults: 'jaris:export-speed-results',
  speedTestEvent: 'jaris:speed-test-event',
  /** main -> renderer : une ligne de progression (configuration ou test des modèles), au fil de l'eau. */
  modelBenchmarkLine: 'jaris:model-benchmark-line',
  /** main -> renderer : octets reçus d'un modèle en cours de téléchargement (ModelPullProgress), `null` à la fin. */
  modelPullProgress: 'jaris:model-pull-progress',
  /** renderer -> main : modèles choisis pour CETTE machine, sans rien télécharger (voir getMyModelPicks,
   * hardwareScan.ts) — écran d'accueil et Options → Modèles. */
  getMyModelPicks: 'jaris:get-my-model-picks',
  /** renderer -> main : supprime un modèle installé que Jaris n'utilise pour AUCUN rôle (revérifié côté main). */
  deleteUnusedModel: 'jaris:delete-unused-model',
  /** renderer -> main : choix du modèle d'un mode (Auto ou un modèle installé), étape 141. */
  getModelChoice: 'jaris:get-model-choice',
  setModelChoice: 'jaris:set-model-choice',
  setThinkChoice: 'jaris:set-think-choice',
  /** renderer -> main : détecte le matériel et télécharge directement les modèles déjà choisis pour lui
   * (voir runQuickSetup, benchmarkRunner.ts) — le nouveau chemin par défaut de l'écran d'accueil, sans passer
   * par le benchmark comparatif complet. Réutilise modelBenchmarkLine pour la progression des téléchargements. */
  runQuickSetup: 'jaris:run-quick-setup',
  /** renderer <-> main : envoie un message écrit à Jaris (mode Chat, étape 30) et renvoie sa réponse. */
  sendChatMessage: 'jaris:send-chat-message',
  /** Étape 272 : bouton « Arrêter » du Chat, comme ChatGPT. */
  cancelChat: 'jaris:cancel-chat',
  /** renderer -> main, étape 276 : dictée du champ de saisie (WAV 16 kHz mono) -> texte transcrit. */
  transcribeDictation: 'jaris:transcribe-dictation',
  /** main -> renderer, étape 273 : une recherche web ou une page lue pendant la réponse en cours (WebActivity). */
  chatWebActivity: 'jaris:chat-web-activity',
  /** main -> renderer : un fragment de la réponse en cours de génération (étape 48), affiché au fil de
   * l'eau dans ChatPanel.tsx plutôt que d'attendre la réponse complète de sendChatMessage. */
  chatStreamToken: 'jaris:chat-stream-token',
  /**
   * renderer <-> main : ouvre le sélecteur de fichier image du Chat/mode Code et renvoie le fichier choisi
   * (null si annulé). Passe par le main process — et non par un `<input type="file">` côté renderer — parce
   * que c'est le SEUL endroit où le garde `dialogOpen` peut encadrer l'ouverture du dialogue natif : sans
   * lui, le 'blur' provoqué par ce dialogue repliait Jaris en widget en plein milieu du choix de l'image
   * (signalé en usage réel par Léo).
   */
  pickImageFile: 'jaris:pick-image-file',
  // Étape 548 : un document (PDF, Word, texte) joint dans le Chat, lu par le main ; l'écran n'en reçoit que le nom.
  // Étape 550 (Léo : « pas un bouton image et un autre PDF, juste image et fichiers ») : UN sélecteur pour les deux.
  pickChatFile: 'jaris:pick-chat-file',
  // Étape 550 : un document glissé sur le Chat ou son widget (l'écran n'a que ses octets).
  readChatDocument: 'jaris:read-chat-document',
  /** renderer <-> main : enregistre une image dessinée par Jaris là où Léo le choisit (étape 185). */
  saveGeneratedImage: 'jaris:save-generated-image',
  /** Mode Image (étape 200) : état du moteur, installation, dessin, et images déjà dessinées. */
  getImageStudioStatus: 'jaris:get-image-studio-status',
  installImageStudio: 'jaris:install-image-studio',
  imageStudioLog: 'jaris:image-studio-log',
  generateStudioImage: 'jaris:generate-studio-image',
  cancelStudioImage: 'jaris:cancel-studio-image',
  listGeneratedImages: 'jaris:list-generated-images',
  readGeneratedImage: 'jaris:read-generated-image',
  deleteGeneratedImage: 'jaris:delete-generated-image',
  openGeneratedImages: 'jaris:open-generated-images',
  /** Mode Vidéo (étape 203) : même principe que le mode Image, avec Wan 2.2 TI2V 5B. */
  getVideoStudioStatus: 'jaris:get-video-studio-status',
  installVideoStudio: 'jaris:install-video-studio',
  videoStudioLog: 'jaris:video-studio-log',
  generateStudioVideo: 'jaris:generate-studio-video',
  cancelStudioVideo: 'jaris:cancel-studio-video',
  listGeneratedVideos: 'jaris:list-generated-videos',
  readGeneratedVideo: 'jaris:read-generated-video',
  deleteGeneratedVideo: 'jaris:delete-generated-video',
  saveGeneratedVideo: 'jaris:save-generated-video',
  openGeneratedVideos: 'jaris:open-generated-videos',
  /** renderer <-> main : récupère les messages du mode Chat, amorcés depuis conversation-history.json au
   * premier appel après un lancement (voir ChatSession.ensureLoaded) — plus seulement ceux de la session en cours. */
  getChatHistory: 'jaris:get-chat-history',
  /** renderer <-> main : liste les conversations du Chat (étape 96) et laquelle est active. */
  listConversations: 'jaris:list-conversations',
  /** renderer <-> main : crée une conversation vide et la rend active (réutilise l'active si elle est déjà
   * vide, pour ne pas empiler des fils identiques à chaque clic). Renvoie la liste à jour. */
  createConversation: 'jaris:create-conversation',
  /** renderer <-> main : change la conversation active — Chat ET voix, qui écrivent dans la même. */
  selectConversation: 'jaris:select-conversation',
  /** renderer <-> main : supprime définitivement une conversation et ses messages. Renvoie la liste à jour. */
  deleteConversation: 'jaris:delete-conversation',
  /** renderer <-> main : génère une application autonome à partir d'une description (mode Code, étape 30). */
  generateApp: 'jaris:generate-app',
  /** main -> renderer : messages d'avancement pendant la génération d'application (étapes de la boucle). */
  codeGenStatus: 'jaris:code-gen-status',
  codeGenActivity: 'jaris:code-gen-activity',
  codeGenNarration: 'jaris:code-gen-narration',
  codeGenLive: 'jaris:code-gen-live',
  /** main -> renderer : avancement EN DIRECT de l'étape en cours (étape 99) — voir CodeGenProgress. */
  codeGenProgress: 'jaris:code-gen-progress',
  /** renderer -> main : arrête la génération en cours (bouton "Arrêter", étape 99). */
  cancelCodeGen: 'jaris:cancel-code-gen',
  /** Étape 416 : « Écrire le code maintenant » pendant que le modèle du mode Code réfléchit. */
  codeGenWriteNow: 'jaris:code-gen-write-now',
  /** Étape 277 : connexion GitHub et travail sur les dépôts depuis le mode Code (voir GithubStatus). L'arrêt d'un
   * travail en cours passe par `cancelCodeGen`, comme une génération : un seul travail à la fois dans le mode Code. */
  githubStatus: 'jaris:github-status',
  githubStartLogin: 'jaris:github-start-login',
  githubFinishLogin: 'jaris:github-finish-login',
  githubCancelLogin: 'jaris:github-cancel-login',
  githubLogout: 'jaris:github-logout',
  githubListRepos: 'jaris:github-list-repos',
  githubListBranches: 'jaris:github-list-branches',
  githubOpenRepo: 'jaris:github-open-repo',
  githubRunAgent: 'jaris:github-run-agent',
  githubDiscardChanges: 'jaris:github-discard-changes',
  githubPreview: 'jaris:github-preview',
  githubListFiles: 'jaris:github-list-files',
  githubReadFile: 'jaris:github-read-file',
  githubCommit: 'jaris:github-commit',
  /** renderer -> main : ouvre le dossier de l'application générée dans l'explorateur de fichiers. */
  openGeneratedApp: 'jaris:open-generated-app',
  /** renderer <-> main : liste les applications déjà générées (les plus récentes d'abord), pour l'écran
   * "Récents" du mode Code — survit à un redémarrage de Jaris puisque lu directement sur le disque. */
  getGeneratedApps: 'jaris:get-generated-apps',
  /** renderer <-> main : recharge une application déjà générée (depuis "Récents") pour la remontrer dans
   * l'aperçu, avec une nouvelle URL d'aperçu isolée (voir generatedAppPreview.ts). */
  loadGeneratedApp: 'jaris:load-generated-app',
  /** renderer -> main : supprime définitivement une application générée (son dossier). Le chemin est
   * revérifié côté main avant tout effacement, voir deleteGeneratedApp (codeGenerator.ts). */
  deleteGeneratedApp: 'jaris:delete-generated-app',
  /** renderer <-> main, SYNCHRONE (sendSync) : la liste et les conversations du mode Code, lues une fois dans
   * code-conversations.json (dossier de données, voir codeConversationsStore.ts). `null` si le main ne répond pas, ou
   * si le fichier existant n'a pas pu être lu (l'écran n'y écrit alors rien, pour ne jamais l'écraser). */
  loadCodeConversations: 'jaris:load-code-conversations',
  /** renderer -> main : enregistre (ou retire, avec `null`) la conversation d'un élément du mode Code. */
  saveCodeConversation: 'jaris:save-code-conversation',
  /** renderer -> main : enregistre la liste des dépôts GitHub récents du mode Code. */
  saveCodeRepos: 'jaris:save-code-repos',
  /** renderer -> main : reprend l'ancien localStorage dans le fichier ; résolu une fois l'écriture confirmée. */
  importCodeConversations: 'jaris:import-code-conversations',
  /** renderer <-> main : modèles candidats (hardwareScan.ts) apparus depuis le dernier scan de capacité (étape 29), à afficher en popup. */
  getNewModels: 'jaris:get-new-models',
  /** renderer -> main : l'utilisateur a vu le popup de nouveaux modèles, ne plus le remontrer avant les prochains. */
  acknowledgeNewModels: 'jaris:acknowledge-new-models',
  /** renderer <-> main : liste les micros détectés par PortAudio (voir --list-devices dans voice_server.py). */
  listAudioInputDevices: 'jaris:list-audio-input-devices',
  /** renderer <-> main : change le micro utilisé par le sidecar vocal (redémarre le pipeline vocal). */
  setAudioInputDevice: 'jaris:set-audio-input-device',
  /** renderer -> main : démarre le test micro sur le micro actuellement en écoute (reste actif jusqu'à stopTestMicrophone). */
  testMicrophone: 'jaris:test-microphone',
  /** renderer -> main : arrête un test micro démarré par testMicrophone. */
  stopTestMicrophone: 'jaris:stop-test-microphone',
  /** main -> renderer : mesure de niveau sonore pendant un test micro en cours. */
  micTestLevel: 'jaris:mic-test-level',
  /** main -> widget : niveau de la voix (0-1) pendant que Jaris écoute la demande (étape 434). */
  captureLevel: 'jaris:capture-level',
  /** main -> renderer : verdict final d'un test micro (un signal a été détecté ou non). */
  micTestDone: 'jaris:mic-test-done',
  /** renderer -> main : démarre / arrête le test du mot « Jaris » (étape 180). */
  testWakeWord: 'jaris:test-wake-word',
  stopTestWakeWord: 'jaris:stop-test-wake-word',
  /** main -> renderer : une phrase entendue pendant ce test. */
  wakeTestHeard: 'jaris:wake-test-heard',
  /** renderer <-> main : version de Jaris comparée à la dernière Release GitHub stable (étape 20). */
  getAppVersionStatus: 'jaris:get-app-version-status',
  /** renderer -> main : télécharge et lance l'installeur de la dernière version, puis ferme Jaris. */
  updateApp: 'jaris:update-app',
  /** main -> renderer : avancement de ce téléchargement, au fil de l'eau (étape 98). */
  updateProgress: 'jaris:update-progress',
  /** renderer <-> main : version réellement installée (app.getVersion()), jamais bloquée par le réseau. */
  getAppVersion: 'jaris:get-app-version',
  /** renderer <-> main : active/désactive le mot d'activation "Jaris" (redémarre le pipeline vocal, voir
   * Profile.activationWakeWordEnabled) — les deux autres bascules de l'onglet Activation (touche "+", clic
   * sur l'orbe) sont de simples champs du profil, relus à la volée sans redémarrage nécessaire. */
  setWakewordEnabled: 'jaris:set-wakeword-enabled',
  /** renderer -> main : recherche une mise à jour pour de vrai (jamais depuis le cache), erreur remontée
   * telle quelle en cas d'échec — bouton "Rechercher une mise à jour" (Options → Mise à jour). */
  checkForUpdate: 'jaris:check-for-update',
  /** renderer <-> main : emplacement réel actuel des modèles/environnement (voir modelsLocation.ts). */
  getModelsLocationStatus: 'jaris:get-models-location-status',
  /** renderer -> main : ouvre un sélecteur de dossier puis déplace tout dedans (résout une fois terminé). */
  chooseModelsLocation: 'jaris:choose-models-location',
  /** main -> renderer : avancement de ce déplacement, au fil de l'eau. */
  modelsLocationProgress: 'jaris:models-location-progress',
  /** renderer <-> main : ce qui reste à installer sur la machine (Python, Ollama) au premier lancement. */
  getRuntimeSetupStatus: 'jaris:get-runtime-setup-status',
  /** renderer <-> main : installe ce qui manque (étape 16), résout avec le statut final. */
  runRuntimeSetup: 'jaris:run-runtime-setup',
  /** main -> renderer : avancement de cette installation, au fil de l'eau. */
  runtimeSetupProgress: 'jaris:runtime-setup-progress',
  /**
   * renderer -> main : la fenêtre de réglages (`?mode=full`) prévient à chaque changement d'onglet
   * (Agent vocal/Chat/Code, App.tsx) — utilisé pour suspendre l'écoute vocale (VoicePipeline) tant que
   * l'utilisateur est sur Chat ou Code, à sa demande explicite : Jaris ne doit pas réagir à sa voix (mot
   * d'activation, transcription) quand il est en train d'écrire dans un autre mode.
   */
  setActiveMode: 'jaris:set-active-mode',
  /** Étape 355 — Duel : plan d'une session, lancement, demande, tour de B, arrêt, vote, fin, réponse lue, suppression. */
  duelPlan: 'jaris:duel-plan',
  duelStart: 'jaris:duel-start',
  /** renderer -> main, étape 399 : la clé API Claude du juge, et les votes de Claude à valider ou refuser. */
  claudeKeyStatus: 'jaris:claude-key-status',
  claudeKeySave: 'jaris:claude-key-save',
  claudeKeyClear: 'jaris:claude-key-clear',
  duelReviews: 'jaris:duel-reviews',
  duelReviewDecide: 'jaris:duel-review-decide',
  duelAsk: 'jaris:duel-ask',
  /** Étape 475 : l'image d'un Duel Vision (base64), que les deux modèles décrivent. */
  duelAskImage: 'jaris:duel-ask-image',
  /** Étape 476 : les images proposées du Duel Vision (scripts/duel-vision, lues par le main). */
  duelVisionSamples: 'jaris:duel-vision-samples',
  /** Étape 476 : l'avis de Claude (clé API de Léo) avant que Léo vote — étape 480 : pour toutes les catégories. */
  duelAdvice: 'jaris:duel-advice',
  duelAutoVote: 'jaris:duel-auto-vote',
  openStartupSettings: 'jaris:open-startup-settings',
  /** Étape 502 : version Store — ouvre la page « Téléchargements » du Microsoft Store (adresse fixe, côté main). */
  openStoreUpdates: 'jaris:open-store-updates',
  duelAutoVoteStop: 'jaris:duel-auto-vote-stop',
  duelRunB: 'jaris:duel-run-b',
  /** Étape 401 : Léo répond aux deux modèles (même message) avant de voter. */
  duelFollowUp: 'jaris:duel-follow-up',
  duelStop: 'jaris:duel-stop',
  duelVote: 'jaris:duel-vote',
  duelEnd: 'jaris:duel-end',
  duelSeriesMove: 'jaris:duel-series-move',
  duelState: 'jaris:duel-state',
  duelAudio: 'jaris:duel-audio',
  duelDeleteModels: 'jaris:duel-delete-models',
  duelRankings: 'jaris:duel-rankings',
  duelClose: 'jaris:duel-close',
  /** Historique des duels, application d'un duel Code de l'historique, rejouer ou passer un duel gâché par Jaris. */
  duelHistory: 'jaris:duel-history',
  duelHistoryApp: 'jaris:duel-history-app',
  duelHistoryCode: 'jaris:duel-history-code',
  duelExport: 'jaris:duel-export',
  /** renderer -> main, étape 398 : supprimer des duels de l'historique (`'all'` : tous). */
  duelHistoryDelete: 'jaris:duel-history-delete',
  duelSideCode: 'jaris:duel-side-code',
  duelRetry: 'jaris:duel-retry',
  /** renderer -> main : un autre modèle de la session pour ce côté du duel (même demande). */
  duelSwapModel: 'jaris:duel-swap-model',
  duelWriteNow: 'jaris:duel-write-now',
  duelSkip: 'jaris:duel-skip',
  /** renderer -> main, étape 358 : après la révélation des noms, le duel suivant. */
  duelNext: 'jaris:duel-next',
  /** renderer -> main, étape 381 : plusieurs duels Code d'un coup, ouvrir l'un d'eux, revenir à la liste. */
  duelBatchStart: 'jaris:duel-batch-start',
  duelBatchOpen: 'jaris:duel-batch-open',
  duelBatchClose: 'jaris:duel-batch-close',
  /** renderer -> main, étape 362 : tout l'historique des duels dans un fichier choisi par Léo. */
  duelExportVotes: 'jaris:duel-export-votes',
  /** renderer -> main : prépare l'extrait compressé des résultats de tests pas encore envoyés (étape 438). */
  exportTestResults: 'jaris:export-test-results',
  /** renderer -> main, étape 377 : la machine qui fait tourner les modèles des duels (`null` = ce PC). */
  /** Étape 437 : la page Machine — état, connexion (réglages revérifiés côté main), déconnexion, changements. */
  machineGet: 'jaris:machine-get',
  machineConnect: 'jaris:machine-connect',
  machineDisconnect: 'jaris:machine-disconnect',
  machineChanged: 'jaris:machine-changed',
  // Étape 541 : les tâches planifiées (scheduledTasks.ts), et l'ouverture du Chat sur le résultat d'une tâche.
  scheduledTasksList: 'jaris:scheduled-tasks-list',
  scheduledTasksSave: 'jaris:scheduled-tasks-save',
  scheduledTasksDelete: 'jaris:scheduled-tasks-delete',
  scheduledTasksRunNow: 'jaris:scheduled-tasks-run-now',
  scheduledTasksChanged: 'jaris:scheduled-tasks-changed',
  openChatConversation: 'jaris:open-chat-conversation',
  // Étape 542 : raccourcis réglables (shared/shortcuts.ts) et « Montrer à Jaris » (entourer une zone de l'écran).
  setShortcut: 'jaris:set-shortcut',
  shortcutRecording: 'jaris:shortcut-recording',
  circleFrame: 'jaris:circle-frame',
  circleDone: 'jaris:circle-done',
  circleCancel: 'jaris:circle-cancel',
  shownImage: 'jaris:shown-image',
  clearShownImage: 'jaris:clear-shown-image',
  /** main -> écran : nouvel état de la session (ou `null` quand il n'y en a plus). */
  duelChanged: 'jaris:duel-changed',
  /**
   * main -> widget : quelle forme le widget flottant doit prendre, dérivée du dernier mode actif de la
   * fenêtre de réglages (voir `setActiveMode` juste au-dessus). Léo : "quand on se met dans chat, et on part
   * ... ça met une barre de texte en haut au centre comme le widget vocal, et on peut lui demander une
   * question sans aller directement sur l'application".
   *
   * La taille NATIVE de la fenêtre (main.ts) et le contenu DESSINÉ (App.tsx) doivent venir de la même source,
   * sinon les deux se contredisent — piège déjà vécu avec la taille du widget vocal, où le renderer dessinait
   * un orbe déplié dans une fenêtre native forcée à la taille repliée.
   */
  widgetMode: 'jaris:widget-mode',
  /** widget -> main : le widget vient d'être créé et demande sa forme (le `widgetMode` envoyé à l'affichage
   * peut arriver avant que ce renderer soit prêt à l'écouter — sans cette lecture au montage, un widget tout
   * juste créé resterait sur sa forme par défaut jusqu'au repli suivant). */
  getWidgetMode: 'jaris:get-widget-mode',
  /**
   * widget -> main : la hauteur dont le widget texte a besoin, en pixels (ou `null` pour revenir à sa simple
   * barre). L'équivalent, pour le widget texte, de ce que `pipeline.on('emotion')` fait tout seul pour le
   * widget vocal — rien ne passe par le main quand l'utilisateur tape dans la barre, il ne peut donc pas le
   * deviner.
   *
   * Une hauteur MESURÉE plutôt qu'une taille dépliée fixe : la fenêtre reste au-dessus de tout le reste et
   * capte les clics sur toute sa surface une fois dépliée, donc une hauteur fixe calculée pour la réponse la
   * plus longue laisserait, pour une réponse courte, des centaines de pixels invisibles qui avalent les clics
   * en haut de l'écran. Le widget vocal s'en accommode (il se replie tout seul quelques secondes plus tard) ;
   * celui-ci reste ouvert tant que la souris reste dessus, puis revient à son indicateur inactif.
   */
  setChatWidgetHeight: 'jaris:set-chat-widget-height',
  /** widget Chat -> main : protège le brouillon, puis la question/réponse, du repli automatique. */
  setChatWidgetKeepOpen: 'jaris:set-chat-widget-keep-open',
  /** widget Chat -> main : la souris a réellement atteint la barre visible ; arme le filet natif de sortie. */
  armChatWidgetPointer: 'jaris:arm-chat-widget-pointer',
  /** widget -> main : une image glissée sur le petit indicateur du Chat ouvre la barre pour la recevoir (étape 435). */
  openChatWidgetForDrop: 'jaris:open-chat-widget-for-drop',
  /** widget Chat -> main : la souris a quitté toute la barre/réponse, revenir au petit état inactif. */
  collapseChatWidget: 'jaris:collapse-chat-widget',
  /**
   * widget Chat -> main, étape 325 : un clic sur le petit indicateur inactif ouvre la barre de saisie, comme la touche
   * « + » — absente de la plupart des ordinateurs portables (pas de pavé numérique). La grande fenêtre reste joignable
   * par « Ouvrir le Chat » dans la barre.
   */
  /**
   * renderer -> main : OptionsMenu.tsx prévient à chaque ouverture/fermeture de la page Options (elle vit
   * dans la fenêtre normale, pas une fenêtre à part — voir `optionsOpen`, main.ts). Léo : "quand on est
   * dans les option, jaris ne doit pas partir en widget quand on part" — le handler `'blur'` de la fenêtre
   * principale (repli en widget sur perte de focus, étape 73) doit ignorer ce cas comme il ignore déjà un
   * dialogue natif (`dialogOpen`) ou une fermeture volontaire (`quitting`).
   */
  setOptionsOpen: 'jaris:set-options-open',
  setShownEmotion: 'jaris:set-shown-emotion',
  /** renderer <-> main : habillage Windows 11 de la fenêtre principale (WindowChrome). */
  getWindowChrome: 'jaris:get-window-chrome',
  /** main -> renderer : un son court à jouer (design sonore, étape 31) — voir SoundCue plus haut. */
  soundCue: 'jaris:sound-cue',
  /** renderer <-> main : état réel de l'entrée de démarrage de Windows (voir launchAtStartup.ts). */
  getLaunchAtStartup: 'jaris:get-launch-at-startup',
  /** renderer <-> main : active/désactive le lancement de Jaris au démarrage de Windows. */
  setLaunchAtStartup: 'jaris:set-launch-at-startup',
  /** Étape 527 : rapports d'erreurs anonymes (Sentry) — l'accord de la personne, demandé une fois. */
  getErrorReports: 'jaris:get-error-reports',
  setErrorReports: 'jaris:set-error-reports',
  /** Téléphone (étape 214) : état de l'accès, activation, code d'appairage, appareils connectés. */
  getPhoneAccess: 'jaris:get-phone-access',
  setPhoneAccessEnabled: 'jaris:set-phone-access-enabled',
  createPhonePairing: 'jaris:create-phone-pairing',
  removePhoneDevice: 'jaris:remove-phone-device',
  logoutPhoneAccess: 'jaris:logout-phone-access',
  openPhoneAccessLink: 'jaris:open-phone-access-link',
  /** main -> renderer : l'état de l'accès téléphone a changé (connexion Tailscale, adresse prête…). */
  phoneAccessChanged: 'jaris:phone-access-changed',
  // Étape 418 : serveurs MCP (Options → Outils MCP, mcpHub.ts).
  mcpList: 'jaris:mcp-list',
  mcpAdd: 'jaris:mcp-add',
  mcpRemove: 'jaris:mcp-remove',
  mcpSetEnabled: 'jaris:mcp-set-enabled',
  mcpSetToolEnabled: 'jaris:mcp-set-tool-enabled',
  mcpRestart: 'jaris:mcp-restart',
  // Étape 419 : « Découvrir » (catalogue) et connexion avec le compte de Léo (OAuth, mcpAuth.ts).
  mcpCatalogAdd: 'jaris:mcp-catalog-add',
  mcpSignIn: 'jaris:mcp-sign-in',
  mcpCancelSignIn: 'jaris:mcp-cancel-sign-in',
  mcpChanged: 'jaris:mcp-changed',
  /** main -> renderer : un message envoyé depuis le téléphone a rejoint la conversation active. */
  chatHistoryChanged: 'jaris:chat-history-changed',
  /**
   * Étape 346 : main -> renderer, une réponse du Chat est en cours (true) ou plus aucune (false) — y compris pour une
   * question posée depuis le petit widget, que le Chat doit montrer en train de « réfléchir ».
   */
  chatBusy: 'jaris:chat-busy',
  getChatBusy: 'jaris:get-chat-busy',
  /** Une image ou une vidéo a été créée depuis le téléphone : les galeries du PC se rechargent. */
  studioGalleryChanged: 'jaris:studio-gallery-changed',
  /** Modèle ou réflexion changé depuis le téléphone : le sélecteur du PC se remet à jour. */
  modelChoiceChanged: 'jaris:model-choice-changed'
} as const

/** Un téléphone appairé (étape 214) — le jeton n'en fait jamais partie, il ne quitte pas le téléphone. */
export interface PhoneDevice {
  id: string
  name: string
  createdAt: string
  lastSeenAt: string
}

/**
 * Où en est l'accès depuis le téléphone (étape 214) :
 * - 'off' : désactivé (par défaut) ;
 * - 'starting' : le tunnel Tailscale démarre (`message` : l'étape en cours, ex. le certificat) ;
 * - 'login' : se connecter à Tailscale, une fois, dans le navigateur (`actionUrl`) ;
 * - 'enable_funnel' : autoriser l'adresse web publique, une fois (`actionUrl`) ;
 * - 'ready' : l'adresse `address` est joignable depuis le téléphone (`message` : dernière erreur de connexion
 *   sécurisée, s'il y en a une) ;
 * - 'error' : `message` dit pourquoi ;
 * - 'unsupported' : tunnel absent de cette installation.
 */
export interface PhoneAccessStatus {
  state: 'off' | 'starting' | 'login' | 'enable_funnel' | 'ready' | 'error' | 'unsupported'
  address?: string
  actionUrl?: string
  message?: string
  devices: PhoneDevice[]
}

/** Code d'appairage affiché sur le PC : à taper sur le téléphone, ou contenu dans le QR code (`link`). */
export interface PhonePairing {
  code: string
  link: string
  expiresAt: number
}
