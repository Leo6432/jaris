import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import CapacityScan from '@/components/CapacityScan'
import ChatPanel from '@/components/ChatPanel'
import ChatWidget from '@/components/ChatWidget'
import VoiceWidget from '@/components/VoiceWidget'
import { acceleratorFromKeys, effectiveTalkShortcut } from '../shared/shortcuts'
import { keyboardLayout, refreshKeyboardLayout } from './lib/keyboardLayout'
import ScheduledTasksPanel from '@/components/ScheduledTasksPanel'
import FuturePanel from '@/components/FuturePanel'
import CodePanel from '@/components/CodePanel'
import ErrorBoundary from '@/components/ErrorBoundary'
import ImagePanel from '@/components/ImagePanel'
import VideoPanel from '@/components/VideoPanel'
import ModelsRanking from '@/components/AllModelsOverview'
import KeepAlive from '@/components/KeepAlive'
import RuntimeSetup from '@/components/RuntimeSetup'
import JarisOrb, { setVoiceOutputDevice } from '@/components/JarisOrb'
import MemoryBrain from '@/components/MemoryBrain'
import OptionsMenu from '@/components/OptionsMenu'
import { playSoundCueIfEnabled } from '@/lib/soundDesign'
import { migrateLegacyCodeConversations } from '@/lib/codeConversations'
import { shownEmotion, useJarisStore, type JarisEmotion } from '@/store/useJarisStore'
import { USER_NAME_MAX, cleanUserName } from '../shared/userName'
import type { AppVersionStatus, MemoryGraph, OllamaVersionStatus, WidgetMode, WindowChrome } from '../shared/ipc'
import ModelEffortPicker from '@/components/ModelEffortPicker'
import { SearchRegistryContext, ShellSlotsContext, type SearchMode, type SearchSource } from '@/lib/shellContext'
import PhoneDialog from './components/PhoneDialog'
import SearchDialog from '@/components/SearchDialog'
import logo160 from '@/assets/jaris-logo-160.png'
import ChangelogPanel from './components/ChangelogPanel'
import { LATEST_CHANGELOG_VERSION } from './lib/changelog'
import { t, tn, useLanguage } from '@/lib/i18n'
import { OPEN_CONTEXT_SETTINGS } from '@/lib/contextSettings'
import { ipcErrorMessage } from '@/lib/ipcError'
import { ICON_SUPPORT, SUPPORT_URL } from '@/lib/support'
import SetupSupport from './components/SetupSupport'
import ErrorReportsPrompt from './components/ErrorReportsPrompt'
import SetupDiskChoice from './components/SetupDiskChoice'
import type { MessageKey } from '../shared/i18n'
import { LANGUAGES, languageInfo, type LanguageSetting } from '../shared/i18n/languages'

const STATUS_LABEL: Record<JarisEmotion, MessageKey> = {
  idle: 'app.status.idle',
  listening: 'app.status.listening',
  thinking: 'app.status.thinking',
  happy: 'app.status.happy',
  surprised: 'app.status.surprised'
}

/** Les modes de la barre latérale permanente (étape 30 ; Image à la place du Montage depuis l'étape 200 ; Duel retiré, étape 555). */
type AppMode = 'voice' | 'chat' | 'code' | 'image' | 'video' | 'ranking'

/**
 * Design v2 (maquette « Jaris v2.dc.html », style Windows 11) : un rail d'icônes à gauche, libellé court sous
 * chaque icône, dans cet ordre — l'Agent vocal en premier depuis l'étape 270 (Léo : « c'est le premier »). `label` est le nom affiché dans le rail, `title` celui de l'en-tête, `panel` le
 * titre de la colonne de liste à côté du rail (absente en Vocal : rien à lister).
 */
const MODES: Array<{ id: AppMode; label: MessageKey; title: MessageKey; panel?: MessageKey; icon: string }> = [
  { id: 'voice', label: 'app.mode.voice', title: 'app.mode.voice.title', icon: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3' },
  { id: 'chat', label: 'app.mode.chat', title: 'app.mode.chat', panel: 'app.mode.chat.panel', icon: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z' },
  { id: 'code', label: 'app.mode.code', title: 'app.mode.code', panel: 'app.mode.code.panel', icon: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16' },
  { id: 'image', label: 'app.mode.image', title: 'app.mode.image', panel: 'app.mode.image.panel', icon: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01' },
  { id: 'video', label: 'app.mode.video', title: 'app.mode.video', panel: 'app.mode.video.panel', icon: 'M3 6h13v12H3zM16 10l5-3v10l-5-3' },
  // Léo : « Tous les modèles » quitte les Options et devient cet écran. Étape 555 : le Duel retiré, il n'y a plus de
  // menu « … » — le Classement est un bouton de la barre comme les autres.
  { id: 'ranking', label: 'app.mode.ranking', title: 'app.mode.ranking.title', icon: 'M5 20V11M12 20V5M19 20v-6M3 20h18' }
]

/**
 * Étape 540 : sous cette largeur, la colonne (260 px ouverte) est repliée par défaut et s'ouvre PAR-DESSUS le contenu,
 * comme ChatGPT — 700 px avant, quand la colonne ouverte ne prenait que la liste : à 760 px, le Classement perdait des
 * colonnes. Même valeur que la règle @media de index.css (étape 540).
 */
const NARROW_WINDOW = '(max-width: 900px)'

/** Étape 614 : une courbe qui monte (tracé « trending-up » de Lucide, ISC), pour « Futur Jaris », notre modèle en entraînement. */
/** Étape 541 : un calendrier coché, pour les tâches planifiées. */
/** Le crayon « nouveau » (le même que Workspace.tsx). */
const ICON_NEW = 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'
const ICON_TASKS = 'M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 15l2 2 4-4'
const ICON_BACK = 'M15 18l-6-6 6-6'
// Étape 597 : « Mettre à jour » dans le panneau replié — une flèche vers le bas posée sur un trait.
const ICON_UPDATE = 'M12 3v12m0 0-4-4m4 4 4-4M5 21h14'
const ICON_FUTURE = 'M22 7l-8.5 8.5-5-5L2 17M16 7h6v6'
// Étape 546 : « Nouveautés » — un cadeau (une mise à jour, c'est quelque chose de neuf à découvrir).
const ICON_NEWS = 'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8S10.5 3 8 3a2.5 2.5 0 0 0 0 5M12 8s1.5-5 4-5a2.5 2.5 0 0 1 0 5'

const ICON_BRAIN =
  'M9.5 3a3.5 3.5 0 0 0-3.4 4.4A3.5 3.5 0 0 0 5 13.6 3.5 3.5 0 0 0 9.5 21H12V3H9.5ZM14.5 3a3.5 3.5 0 0 1 3.4 4.4 3.5 3.5 0 0 1 1.1 6.2 3.5 3.5 0 0 1-4.5 7.4H12V3h2.5Z'
// Étape 581 (Léo : « change l'icône paramètre par une vraie icône ») : une vraie roue crantée — le tracé « settings »
// de Lucide (licence ISC) — au lieu du petit soleil (cercle et rayons) qu'elle était.
const ICON_OPTIONS =
  'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'

function LineIcon({ d, size = 18 }: { d: string; size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

/**
 * Barre de titre façon Windows 11 : zone de déplacement de la fenêtre ; les boutons réduire/agrandir/fermer
 * sont les vrais de Windows, posés par-dessus à droite (titleBarOverlay, main.ts).
 */
/**
 * Étape 392 (Léo : « dès qu'il y a l'orbe, tu fais ça n'importe où ») : le logo fixe devient l'orbe animée, qui
 * prend la couleur de ce que fait Jaris (voix, Chat, Code, Image, Vidéo, Duel), comme sur le téléphone.
 */
function LiveOrb({ size, className }: { size: number; className: string }): JSX.Element {
  const emotion = useJarisStore((state) => state.emotion)
  const activity = useJarisStore((state) => state.activity)
  const shown = shownEmotion(emotion, activity)
  return (
    <span className={className} data-emotion={shown} role="img" aria-label="Jaris">
      <JarisOrb emotion={shown} size={size} />
    </span>
  )
}

function TitleBar({ children }: { children?: ReactNode }): JSX.Element {
  return (
    <div className="titlebar">
      {children ?? (
        <>
          <LiveOrb className="titlebar__logo" size={20} />
          <span className="titlebar__name">Jaris</span>
        </>
      )}
    </div>
  )
}

// Étape 586 : un téléphone (le même tracé que la case « Téléphone » d'Options → Jaris partout).
const ICON_PHONE = 'M8.9 2.8h6.2a2.4 2.4 0 0 1 2.4 2.4v13.6a2.4 2.4 0 0 1-2.4 2.4H8.9a2.4 2.4 0 0 1-2.4-2.4V5.2a2.4 2.4 0 0 1 2.4-2.4ZM10.5 5.8h3M11.2 18h1.6'
const ICON_SEARCH = 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4'

/**
 * Étape 540 (Léo : « en haut à gauche, fais exactement ce que tu m'as montré ») : la ligne du haut de la colonne,
 * comme ChatGPT — l'orbe et « Jaris », puis la loupe et le bouton qui replie la colonne. Posée dans la barre de titre
 * de Windows quand Jaris la dessine (zone de déplacement ; ses boutons non), sinon en tête de la colonne.
 * Étape 571 (Léo : « la barre de recherche doit être toujours présente, peu importe le mode ») : la loupe est là dans
 * TOUS les modes et ouvre la recherche de tout Jaris (SearchDialog).
 */
function SideHead({ open, onSearch, onPhone, onToggle }: { open: boolean; onSearch: () => void; onPhone: () => void; onToggle: () => void }): JSX.Element {
  return (
    <div className={`side-head${open ? ' side-head--open' : ''}`}>
      <LiveOrb className="titlebar__logo" size={20} />
      <span className="side-head__name">Jaris</span>
      <span className="side-head__actions">
        {/* Étape 571 : présente aussi colonne repliée (fenêtre étroite) — la recherche est toujours à portée. */}
        {(
          <button
            className="panel__icon-button side-head__search"
            onClick={onSearch}
            title={t('workspace.search')}
            aria-label={t('workspace.search')}
          >
            <LineIcon d={ICON_SEARCH} size={18} />
          </button>
        )}
        {/* Étape 586 (Léo : « se connecter au téléphone sans aller dans Options ») : le QR code en un clic, en haut, à côté
            de la recherche (la barre d'icônes n'a plus de place à la hauteur minimale de la fenêtre, étape 474). */}
        <button className="panel__icon-button side-head__phone" onClick={onPhone} title={t('app.phone.title')} aria-label={t('app.phone.title')}>
          <LineIcon d={ICON_PHONE} size={18} />
        </button>
        <button
          className="panel__icon-button app-sidebar__collapse"
          onClick={onToggle}
          title={t(open ? 'app.list.collapse' : 'app.list.expand')}
          aria-label={t(open ? 'app.list.collapse' : 'app.list.expand')}
          aria-expanded={open}
        >
          <PanelToggleIcon />
        </button>
      </span>
    </div>
  )
}

function PanelToggleIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9 4v16" />
    </svg>
  )
}

/** Une entrée de navigation : icône et libellé, avec un état actif discret. */
function RailButton({ label, icon, active, onClick, title }: {
  label: string
  icon: string
  active: boolean
  onClick: () => void
  title?: string
}): JSX.Element {
  return (
    <button
      className={`rail__item${active ? ' rail__item--active' : ''}`}
      onClick={onClick}
      title={title ?? label}
      aria-current={active ? 'page' : undefined}
    >
      <LineIcon d={icon} size={20} />
      <span className="rail__label">{label}</span>
    </button>
  )
}

/**
 * Deux fenêtres partagent ce même bundle : le widget flottant, toujours là en haut au centre de l'écran
 * (`?mode=widget`, façon "notch" depuis l'étape 68 — bas à droite avant), et la fenêtre de réglages classique
 * pour l'onboarding/Options/cerveau de Jaris (`?mode=full`, ou pas de paramètre du tout en développement).
 */
const MODE = new URLSearchParams(window.location.search).get('mode') === 'widget' ? 'widget' : 'full'


export default function App(): JSX.Element {
  // Toute l'interface se redessine quand la langue change (Options → Général) : chaque texte passe par t().
  const language = useLanguage()
  const emotion = useJarisStore((state) => state.emotion)
  const setEmotion = useJarisStore((state) => state.setEmotion)
  const transcript = useJarisStore((state) => state.transcript)
  const reply = useJarisStore((state) => state.reply)
  const setupStatus = useJarisStore((state) => state.setupStatus)
  const setTranscript = useJarisStore((state) => state.setTranscript)
  const setReply = useJarisStore((state) => state.setReply)
  const setSetupStatus = useJarisStore((state) => state.setSetupStatus)

  const audioRef = useRef<HTMLAudioElement>(null)
  const audioUrlRef = useRef<string | null>(null)

  // Étape 394 : l'icône de la barre des tâches et celle près de l'horloge prennent la même couleur que l'orbe (seule la
  // grande fenêtre est écoutée par le main : le widget ne connaît pas Chat, Code, Image, Vidéo ni Duel).
  const activity = useJarisStore((state) => state.activity)
  const iconEmotion = shownEmotion(emotion, activity)
  useEffect(() => {
    window.jaris.setShownEmotion?.(iconEmotion)
  }, [iconEmotion])

  // undefined = pas encore chargé, null = pas de profil (premier lancement)
  const profileName = useJarisStore((state) => state.userName)
  const setProfileName = useJarisStore((state) => state.setUserName)
  const [capacityScanDone, setCapacityScanDone] = useState<boolean | undefined>(undefined)
  const [runtimeReady, setRuntimeReady] = useState<boolean | undefined>(undefined)
  const [nameInput, setNameInput] = useState('')
  const [onboardingLanguage, setOnboardingLanguage] = useState<LanguageSetting>(() => window.jaris.getLanguageState?.()?.setting ?? 'auto')
  const [memoryGraph, setMemoryGraph] = useState<MemoryGraph | null>(null)
  // Le Cerveau n'a pas pu être lu (bouton du rail) : le vrai message, au lieu d'un clic sans effet. Étape 553 (test
  // singe) : même encadré pour « Nouvelle conversation » refusée par le main — avant, le clic ne faisait rien.
  const [actionError, setActionError] = useState<string | null>(null)
  // Premier écran : prénom ou langue non enregistrés — dit sous le formulaire, au lieu d'un bouton muet.
  const [onboardingError, setOnboardingError] = useState<string | null>(null)
  // Étape 567 : le disque choisi (ou gardé) sur l'écran du disque, avant l'installation — une fois par lancement.
  const [diskConfirmed, setDiskConfirmed] = useState(false)
  const confirmDisk = useCallback(() => setDiskConfirmed(true), [])
  const [newModels, setNewModels] = useState<string[]>([])
  // Étape 252 : ce que Jaris fait pendant une demande vocale (« Je réfléchis… 12 s »), `null` hors demande.
  const [voiceActivity, setVoiceActivity] = useState<string | null>(null)
  // Étape 542 : la zone de l'écran montrée à Jaris, affichée dans la capsule vocale jusqu'à sa lecture.
  const [shownImage, setShownImage] = useState<string | null>(null)
  useEffect(() => window.jaris.onShownImage?.((image) => setShownImage(image && image.target === 'voice' ? image.dataUrl : null)), [])
  const [appMode, setAppMode] = useState<AppMode>('voice')
  const [ollamaVersionStatus, setOllamaVersionStatus] = useState<OllamaVersionStatus | null>(null)
  const [appVersionStatus, setAppVersionStatus] = useState<AppVersionStatus | null>(null)
  // Étape 597 (Léo : « ajoute un bouton mise à jour, pas que dans les paramètres, quand il y a une mise à jour de Jaris
  // ou d'Ollama ») : ce qui se met à jour depuis ce bouton, et où en est le téléchargement.
  const [updating, setUpdating] = useState<'jaris' | 'ollama' | null>(null)
  const [updatePercent, setUpdatePercent] = useState<number | null>(null)
  // Design v2 : colonne de liste repliable (bouton en haut de la colonne, ou en haut à gauche de l'écran une
  // fois repliée), et emplacements qu'elle prête à l'écran affiché (shellContext.ts).
  // Étape 571 : la recherche de tout Jaris — ouverte ou non, et les listes inscrites par chaque écran (Workspace).
  const [searchOpen, setSearchOpen] = useState(false)
  // Étape 586 : connecter un téléphone sans passer par Options.
  const [phoneOpen, setPhoneOpen] = useState(false)
  const [searchSources, setSearchSources] = useState<Partial<Record<SearchMode, SearchSource>>>({})
  const registerSearch = useCallback((mode: SearchMode, source: SearchSource | null) => {
    setSearchSources((previous) => {
      const next = { ...previous }
      if (source) next[mode] = source
      else delete next[mode]
      return next
    })
  }, [])
  const [panelOpen, setPanelOpen] = useState(
    () => !(typeof window !== 'undefined' && window.matchMedia?.(NARROW_WINDOW).matches)
  )
  // Options est un écran du rail, pas un mode : le mode réel (écoute, widget) reste celui d'avant.
  const [optionsShown, setOptionsShown] = useState(false)
  // Étape 609 : ouvert depuis la jauge du contexte — directement sur Modèles, au réglage du contexte.
  const [contextAsked, setContextAsked] = useState(false)
  useEffect(() => {
    const open = (): void => {
      setMemoryGraph(null)
      setFutureShown(false)
      setNewsShown(false)
      setTasksShown(false)
      setContextAsked(true)
      setOptionsShown(true)
    }
    window.addEventListener(OPEN_CONTEXT_SETTINGS, open)
    return () => window.removeEventListener(OPEN_CONTEXT_SETTINGS, open)
  }, [])
  useEffect(() => {
    if (!optionsShown) setContextAsked(false)
  }, [optionsShown])
  // Étape 614 : la page « Futur Jaris » (elle remplace la page Machine de l'étape 437), un écran du rail comme Options.
  const [futureShown, setFutureShown] = useState(false)
  // Étape 541 : la page des tâches planifiées, un écran de la colonne comme Futur Jaris ou Options.
  const [tasksShown, setTasksShown] = useState(false)
  // Étape 546 : la page « Nouveautés » (les mises à jour, src/lib/changelog.ts), un écran de la colonne comme Futur Jaris.
  const [newsShown, setNewsShown] = useState(false)
  // La dernière version vue sur cette page ; `undefined` tant que le profil n'est pas relu (pas de pastille qui clignote).
  const [changelogSeen, setChangelogSeen] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    void window.jaris
      .getProfile()
      .catch(() => null)
      .then((profile) => setChangelogSeen(profile?.changelogSeen ?? null))
  }, [])
  const markChangelogSeen = (): void => {
    setChangelogSeen(LATEST_CHANGELOG_VERSION)
    void window.jaris.patchProfile({ changelogSeen: LATEST_CHANGELOG_VERSION }).catch(() => undefined)
  }
  // Étape 541 : clic sur la notification d'une tâche planifiée — le main a déjà choisi sa conversation, on montre le Chat.
  const showChat = (): void => {
    setAppMode('chat')
    setOptionsShown(false)
    setMemoryGraph(null)
    setFutureShown(false)
    setNewsShown(false)
    setTasksShown(false)
  }
  useEffect(() => window.jaris.onOpenChatConversation?.(showChat), [])
  // Étape 622 : « + » pressé depuis une autre application, Jaris ouvert derrière — le main l'a remis devant, il ne reste
  // qu'à écrire. Le curseur est posé dans un effet : le Chat est alors vraiment affiché (un champ caché refuse le focus).
  const [chatCalls, setChatCalls] = useState(0)
  useEffect(
    () =>
      window.jaris.onFocusChatInput?.(() => {
        showChat()
        setChatCalls((calls) => calls + 1)
      }),
    []
  )
  useEffect(() => {
    if (chatCalls) document.querySelector<HTMLTextAreaElement>('.chat-panel .composer textarea')?.focus()
  }, [chatCalls])
  // Barre de titre dessinée par Jaris — rien tant que le main n'a pas répondu (et jamais
  // hors Windows, où la fenêtre garde sa barre de titre native).
  const [chrome, setChrome] = useState<WindowChrome | null>(null)
  const [newSlot, setNewSlot] = useState<HTMLElement | null>(null)
  const [recentsSlot, setRecentsSlot] = useState<HTMLElement | null>(null)

  // Étape 265 : sur une fenêtre étroite, la liste se pose PAR-DESSUS le contenu (index.css) au lieu de
  // l'écraser à 160 px de large ; choisir une conversation (ou une section d'Options) la referme donc, comme un
  // menu. Écouté sur le DOM : la liste y arrive par portail, et les clics d'un portail ne remontent pas par cet
  // arbre-ci dans React.
  useEffect(() => {
    if (!recentsSlot) return
    const onClick = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.workspace__item, .options-menu__tab') && window.matchMedia?.(NARROW_WINDOW).matches) {
        setPanelOpen(false)
      }
    }
    recentsSlot.addEventListener('click', onClick)
    return () => recentsSlot.removeEventListener('click', onClick)
  }, [recentsSlot])
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null)
  const [appVersion, setAppVersion] = useState<string | null>(null)

  useEffect(() => {
    if (MODE !== 'full') return
    void window.jaris.getAppVersion().then(setAppVersion).catch(() => {})
  }, [])

  // Les conversations du mode Code gardées par l'ancienne version dans le stockage de la fenêtre passent dans leur
  // fichier DÈS l'ouverture, sans attendre une visite de l'écran Code : Jaris s'ouvre sur l'Agent vocal, et un
  // « Déplacer » fait entre-temps efface ce stockage (codeConversations.ts). Fenêtre principale seulement.
  useEffect(() => {
    if (MODE !== 'full') return
    void migrateLegacyCodeConversations()
  }, [])

  useEffect(() => {
    if (MODE !== 'full' || !window.jaris.getWindowChrome) return
    void window.jaris.getWindowChrome().then(setChrome).catch(() => {})
  }, [])

  /**
   * Étape 325 : pourquoi « Parler à Jaris » (ou l'orbe, ou « + ») n'a rien déclenché — écoute qui charge encore, en
   * échec ou arrêtée (`listening`, raison donnée par le main), ou clic désactivé dans Options → Voix (`clickOff`).
   * Affichée près du bouton après un essai seulement, effacée dès que ça redevient possible.
   */
  const [wakeNotice, setWakeNotice] = useState<{ kind: 'listening' | 'clickOff'; text: string } | null>(null)

  /** Bouton « Parler à Jaris » et clic sur le logo de l'Agent vocal : une des 3 façons d'activer Jaris
   *  (Options → Voix, étape 81), relue à la volée comme le « + » plus bas. */
  // Étape 589 (Léo) : un clic sur l'orbe ARRÊTE Jaris s'il réfléchit, pilote l'écran ou parle ; sinon il écoute.
  const wakeFromClick = (): void => {
    void window.jaris
      .stopVoice()
      .catch(() => false)
      .then((stopped) => {
        if (!stopped) listenFromClick()
      })
  }

  const listenFromClick = (): void => {
    void window.jaris.getProfile().catch(() => null).then((profile) => {
      if (profile?.activationOrbClickEnabled === false) {
        // Étape 325 : plus de clic sans effet ni explication — on dit où le réactiver.
        setWakeNotice({ kind: 'clickOff', text: t('app.voice.clickOff') })
        return
      }
      window.jaris.triggerWake()
    })
  }

  // Quitter ou retrouver l'écran vocal oublie la raison : en revenant (par exemple après avoir réactivé le clic dans
  // Options → Voix), un nouvel essai la redonne si elle tient toujours, plutôt qu'une raison périmée. Un essai fait
  // pendant qu'un autre écran est affiché (« + » pressé depuis les Options) n'en laisse aucune en attente.
  const voiceScreenShown = !optionsShown && !memoryGraph && appMode === 'voice'
  const voiceScreenShownRef = useRef(voiceScreenShown)
  voiceScreenShownRef.current = voiceScreenShown
  useEffect(() => {
    setWakeNotice(null)
  }, [voiceScreenShown])

  // Un essai qui échoue fait apparaître la raison ; un essai réussi l'efface ; un simple changement d'état de l'écoute
  // ne fait que mettre à jour une raison déjà affichée, ou l'effacer quand l'écoute est prête (jamais l'inverse : la
  // raison n'apparaît pas sans que Léo ait essayé). Le clic désactivé ne dépend pas de l'écoute : seul un essai réussi
  // (« + ») ou un changement d'écran le retire.
  useEffect(() => {
    if (MODE !== 'full') return
    return window.jaris.onWakeAvailability(({ reason, attempt }) =>
      setWakeNotice((current) => {
        if (reason === null) return attempt || current?.kind === 'listening' ? null : current
        if (!voiceScreenShownRef.current) return current
        if (attempt || current?.kind === 'listening') return { kind: 'listening', text: reason }
        return current
      })
    )
  }, [])

  // Taille de l'orbe de l'Agent vocal : grande, mais toujours avec la place pour le texte et les commandes
  // en dessous, sur une petite fenêtre comme sur un grand écran (le canvas de l'orbe a une taille en pixels).
  const [voiceOrbSize, setVoiceOrbSize] = useState(240)
  useEffect(() => {
    if (MODE !== 'full') return
    const update = (): void =>
      setVoiceOrbSize(
        Math.round(Math.max(140, Math.min(340, window.innerHeight * (window.innerHeight < 700 ? 0.3 : 0.42), (window.innerWidth - 140) * 0.6)))
      )
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  // Le Cerveau s'affiche dans la zone principale, comme Options (étape 265) : en calque plein écran, il passait
  // sous les boutons réduire/agrandir/fermer de Windows, qui recouvraient « Ouvrir le dossier » et « Fermer ».
  const openMemoryBrain = (): void => {
    setActionError(null)
    window.jaris
      .getMemoryGraph()
      .then((graph) => {
        setOptionsShown(false)
        setFutureShown(false)
        setNewsShown(false)
        setTasksShown(false)
        setMemoryGraph(graph)
        closeSidebarIfNarrow()
      })
      .catch((err: unknown) => setActionError(ipcErrorMessage(err)))
  }

  // Fenêtre étroite : la barre ouverte passe par-dessus le contenu (index.css) ; choisir un écran la referme,
  // comme un menu, sinon l'écran choisi resterait caché dessous.
  const closeSidebarIfNarrow = (): void => {
    if (window.matchMedia?.(NARROW_WINDOW).matches) setPanelOpen(false)
  }

  // Suspend la réaction à la voix tant que l'onglet Chat ou Code est actif (à la demande explicite de
  // Léo) : Jaris n'a aucune raison de réagir au mot d'activation pendant que l'utilisateur écrit dans un
  // autre mode. Uniquement depuis la fenêtre de réglages (`?mode=full`, seule à avoir ces onglets) : le
  // widget (`?mode=widget`) n'a pas de sélecteur de mode et ne doit jamais envoyer ce signal.
  useEffect(() => {
    if (MODE !== 'full') return
    window.jaris.setActiveMode(appMode)
    // Repositionne l'état réel côté main quand cette fenêtre redevient visible (ex: rouverte depuis le
    // widget après avoir été repliée) : main.ts force déjà la reprise de l'écoute au repli (voir 'close'/
    // 'minimize' dans main.ts), donc sans ce resync l'onglet resté sur Chat/Code depuis la dernière fois
    // laisserait Jaris écouter alors que l'écran affiche encore Chat/Code, jusqu'au prochain clic d'onglet.
    const resync = (): void => {
      if (document.visibilityState === 'visible') window.jaris.setActiveMode(appMode)
    }
    document.addEventListener('visibilitychange', resync)
    return () => document.removeEventListener('visibilitychange', resync)
  }, [appMode])

  useEffect(() => {
    // Étape 325 : un profil momentanément verrouillé (antivirus) fait échouer la lecture au lieu de passer pour
    // « aucun profil » : on réessaie, plutôt que de laisser l'écran vide pour toujours.
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (): void => {
      window.jaris
        .getProfile()
        .then((profile) => {
          if (cancelled) return
          setProfileName(profile?.name ?? null)
          setCapacityScanDone(profile?.capacityScanDone ?? false)
        })
        .catch(() => {
          if (!cancelled) timer = setTimeout(load, 2000)
        })
    }
    load()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])

  // Ce que la machine a déjà (Python, Ollama) : relu à chaque démarrage plutôt qu'enregistré dans le
  // profil, parce que c'est l'état réel du disque qui compte — une désinstallation d'Ollama en dehors de
  // Jaris, ou une nouvelle dépendance Python ajoutée par une mise à jour, doit être détectée telle quelle.
  useEffect(() => {
    if (MODE !== 'full') return
    window.jaris
      .getRuntimeSetupStatus()
      .then((status) => setRuntimeReady(status.ready))
      // Statut illisible : on ne bloque pas l'utilisateur derrière un écran d'installation à cause de ça.
      .catch(() => setRuntimeReady(true))
  }, [])

  const handleOnboardingSubmit = (event: React.FormEvent): void => {
    event.preventDefault()
    const name = cleanUserName(nameInput)
    if (!name) return
    setOnboardingError(null)
    window.jaris
      .saveProfile({ name })
      .then(() => {
        setProfileName(name)
        setCapacityScanDone(false)
      })
      .catch((err: unknown) => setOnboardingError(ipcErrorMessage(err)))
  }

  useEffect(() => {
    window.jaris.getSetupStatus().then(setSetupStatus)

    const unsubscribers = [
      window.jaris.onEmotion(setEmotion),
      window.jaris.onTranscript(setTranscript),
      window.jaris.onVoiceActivity(setVoiceActivity),
      window.jaris.onSetupStatus(setSetupStatus),
      // Seul le widget a un <audio> monté (voir plus bas) : en mode réglages, audioRef.current reste
      // null et cet appel ne fait rien — pas de double lecture de la voix si les deux fenêtres existent.
      window.jaris.onReply(({ reply: replyText, audio }) => {
        setReply(replyText)

        if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current)
        const blob = new Blob([audio], { type: 'audio/wav' })
        audioUrlRef.current = URL.createObjectURL(blob)
        if (audioRef.current) {
          const el = audioRef.current
          el.src = audioUrlRef.current
          // Relit le profil à chaque réponse plutôt qu'une seule fois au montage : le widget et la fenêtre
          // de réglages sont deux fenêtres/process renderer séparés (voir App.tsx en tête de fichier), donc
          // un changement de haut-parleur fait depuis Options (fenêtre réglages) n'apparaîtrait jamais ici
          // sans le relire. Peu fréquent (une seule fois par réponse parlée), le coût est négligeable.
          // Étape 346 : la voix passe par l'AudioContext de l'orbe (qui l'analyse pour la faire vibrer) : c'est LUI qui
          // doit sortir sur le haut-parleur choisi, la sortie de l'élément <audio> seule n'avait aucun effet.
          void window.jaris.getProfile().catch(() => null).then((profile) => {
            void setVoiceOutputDevice(el, profile?.audioOutputDeviceId ?? '').then(() => el.play())
          })
        }
      }),
      // Étape 31 : widget et fenêtre de réglages reçoivent tous les deux ce signal (broadcast, main.ts),
      // même quand l'un des deux est caché (juste win.hide(), jamais détruit — voir les commentaires plus
      // haut sur MODE/showFullWindow) : sans ce garde par visibilité, les deux joueraient le son en même
      // temps dès que les deux fenêtres existent, pour un bip entendu deux fois. playSoundCueIfEnabled
      // relit le profil à chaque cue (Options → Voix) plutôt que de le mettre en cache une fois.
      window.jaris.onSoundCue((cue) => {
        if (document.visibilityState !== 'visible') return
        void playSoundCueIfEnabled(cue)
      })
    ]

    return () => unsubscribers.forEach((unsubscribe) => unsubscribe())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Popup "nouveaux modèles" (étape 29) : vérifié une seule fois, quand la fenêtre de réglages est prête
  // (onboarding déjà fait) — jamais dans le widget, qui n'a pas la place ni l'onglet Modèles pour agir dessus.
  useEffect(() => {
    if (MODE !== 'full' || !capacityScanDone) return
    window.jaris.getNewModels().then(setNewModels)
  }, [capacityScanDone])

  const dismissNewModels = (): void => {
    void window.jaris.acknowledgeNewModels()
    setNewModels([])
  }

  // Popup "Ollama pas à jour" : même principe que newModels ci-dessus (jamais dans le widget, visible
  // depuis n'importe lequel des 3 modes de la fenêtre de réglages, pas seulement en ouvrant Options →
  // Modèles comme avant) — sinon l'utilisateur pouvait rater l'avertissement pendant des jours s'il
  // n'ouvrait jamais cet onglet précis. Le bandeau détaillé + le bouton "Mettre à jour" restent dans
  // OptionsMenu.tsx (étape 28, sa propre copie de ce même statut) : "Fermer" ici ne fait QUE cacher ce
  // popup pour la session en cours, jamais définitivement — toujours retrouvable dans Options → Modèles.
  useEffect(() => {
    if (MODE !== 'full' || !capacityScanDone) return
    window.jaris.getOllamaVersionStatus().then(setOllamaVersionStatus)
    // Étape 593 : lu une seule fois, l'état arrivait parfois AVANT la fin de la vérification (bandeau jamais affiché),
    // et une version sortie pendant que Jaris tourne n'était jamais annoncée. Chaque nouvel état est suivi.
    return window.jaris.onOllamaVersionStatus(setOllamaVersionStatus)
  }, [capacityScanDone])

  // Popup "Jaris pas à jour" (étape 20) : même principe que celui d'Ollama juste au-dessus — visible
  // depuis n'importe lequel des 3 modes, "Fermer" ne fait que le cacher pour la session en cours, toujours
  // retrouvable dans Options → Modèles (bandeau détaillé + bouton "Mettre à jour", OptionsMenu.tsx).
  useEffect(() => {
    if (MODE !== 'full' || !capacityScanDone) return
    window.jaris.getAppVersionStatus().then(setAppVersionStatus)
    // Étape 593 : la vérification est refaite toutes les quelques heures (updateWatch.ts) — le bandeau suit.
    return window.jaris.onAppVersionStatus(setAppVersionStatus)
  }, [capacityScanDone])

  // Étape 597 : les mêmes actions que les boutons d'Options → Général, sans y aller. Version Store : c'est le Store
  // qui installe, le bouton l'ouvre sur ses mises à jour. Un échec dit sa vraie raison (bandeau d'erreur).
  useEffect(() => {
    if (MODE !== 'full') return
    return window.jaris.onUpdateProgress((progress) => setUpdatePercent(progress.percent === null ? null : Math.round(progress.percent)))
  }, [])
  const startUpdate = (what: 'jaris' | 'ollama'): void => {
    if (updating) return
    if (what === 'jaris' && window.jaris.storeBuild) {
      void window.jaris.openStoreUpdates().catch((err: unknown) => setActionError(ipcErrorMessage(err)))
      return
    }
    setUpdating(what)
    setUpdatePercent(null)
    const run = what === 'jaris' ? window.jaris.updateApp() : window.jaris.updateOllama()
    run
      .then(async ({ success, message }) => {
        if (!success) setActionError(message)
        if (what === 'ollama') setOllamaVersionStatus(await window.jaris.getOllamaVersionStatus())
      })
      .catch((err: unknown) => setActionError(ipcErrorMessage(err)))
      .finally(() => setUpdating(null))
  }
  const updateLabel = (what: 'jaris' | 'ollama'): string =>
    updating === what
      ? updatePercent === null
        ? t('options.update.running')
        : t('app.update.progress', { percent: updatePercent })
      : t(what === 'jaris' ? 'app.update.jaris' : 'app.update.ollama')

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      // Ignoré dès que l'utilisateur est en train d'écrire quelque part (message du mode Chat, description
      // du mode Code, champs du menu Options...) : sans ça, taper un "+" dans un texte déclencherait
      // l'écoute au lieu d'écrire le caractère.
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable
      if (typing) return

      // Étape 542 : le raccourci « Parler à Jaris » choisi dans Options (« + » du pavé numérique par défaut). Le main le
      // rend à Windows tant qu'une fenêtre de Jaris a le focus (étape 328) : c'est donc l'écran qui le reconnaît ici.
      const pressed = event.repeat ? null : acceleratorFromKeys(event, keyboardLayout)
      if (pressed) {
        // Relit le profil à chaque pression plutôt que de garder un état React à synchroniser (voir
        // playSoundCueIfEnabled, soundDesign.ts, même pattern).
        void window.jaris.getProfile().catch(() => null).then((profile) => {
          if (effectiveTalkShortcut(profile) !== pressed) return
          window.jaris.triggerWake()
        })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    // Étape 547 (audit) : la disposition du clavier (AZERTY…), relue quand la fenêtre revient au premier plan.
    refreshKeyboardLayout()
    window.addEventListener('focus', refreshKeyboardLayout)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('focus', refreshKeyboardLayout)
    }
  }, [])

  // Coupe la réponse en cours dès que Jaris se remet à écouter (mot d'activation "Jaris", ou + du pavé
  // numérique) : le sidecar Python écoute en continu, indépendamment de ce que fait
  // Electron (voir voicePipeline.ts), donc "listening" peut très bien arriver pendant que la réponse
  // précédente est encore en train d'être lue. Sans ça, la nouvelle capture démarrait bien mais l'ancienne
  // réponse continuait de parler par-dessus. Sans risque de no-op inutile : appeler pause() sur un <audio>
  // déjà à l'arrêt ne fait rien.
  useEffect(() => {
    // Étape 589 : aussi au retour au repos — un clic sur l'orbe qui arrête Jaris coupe sa voix (après une lecture finie,
    // pause() ne fait rien).
    if ((MODE === 'widget' && emotion === 'listening') || emotion === 'idle') {
      audioRef.current?.pause()
    }
  }, [emotion])

  // La fenêtre du widget est créée transparente côté Electron (voir electron/main.ts), mais ça ne suffit
  // pas : tant que <html>/<body> gardent leur fond dégradé sombre, on verrait quand même un rectangle
  // opaque à la place du widget.
  useEffect(() => {
    if (MODE === 'widget') {
      document.documentElement.classList.add('body--widget')
      document.body.classList.add('body--widget')
    }
  }, [])

  // Léo, en usage réel, juste après le correctif de la taille native du widget : "on voit d'abord jaris
  // essayer d'aller dans le widget quand il est inactif et apres etre actif mais en 0.5s". Le widget est
  // CACHÉ (win.hide()) la plupart du temps, et Chromium ne peint pas une fenêtre cachée : quand l'émotion
  // passe à 'listening' pendant ce temps, le DOM change bien, mais l'ancien état (replié) reste le dernier
  // état réellement PEINT. À l'affichage, le navigateur reprend donc la transition CSS de .widget-rest/
  // .widget-active (320ms, index.css) depuis cet ancien état — d'où la pilule "repos" visible une demi-
  // seconde avant de se déplier, alors que Jaris écoutait déjà avant même le repli.
  // Corrigé en coupant les transitions tant que la fenêtre est cachée (aucune transition en attente ne peut
  // alors se créer) et en ne les réactivant qu'après une vraie frame peinte dans le bon état.
  // Ce que le widget doit être quand on quitte Jaris : le cercle qui écoute (depuis l'Agent vocal) ou une
  // barre de texte (depuis le Chat) — voir WidgetMode, shared/ipc.ts. Le main décide, le renderer se
  // contente de suivre : les deux doivent dessiner et dimensionner la MÊME forme.
  // Lu au montage ET écouté ensuite : le `widgetMode` envoyé juste avant l'affichage peut arriver alors que
  // ce renderer vient tout juste d'être créé et n'écoute pas encore, et la forme change d'un repli à
  // l'autre sur une fenêtre qui, elle, n'est jamais détruite.
  const [widgetMode, setWidgetMode] = useState<WidgetMode>('voice')
  useEffect(() => {
    if (MODE !== 'widget') return
    void window.jaris.getWidgetMode().then(setWidgetMode)
    return window.jaris.onWidgetMode(setWidgetMode)
  }, [])

  const [widgetInstant, setWidgetInstant] = useState(() => document.visibilityState !== 'visible')
  useEffect(() => {
    if (MODE !== 'widget') return
    let firstFrame = 0
    let secondFrame = 0
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') {
        setWidgetInstant(true)
        return
      }
      // Deux frames : la première peint l'état courant sans transition, la seconde rend la main aux
      // animations pour les changements d'émotion suivants, widget déjà à l'écran.
      firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => setWidgetInstant(false))
      })
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
    }
  }, [])

  if (profileName === undefined) {
    return <div className="app" />
  }

  if (MODE === 'full') {
    // Étape 265 : les écrans du premier lancement n'avaient AUCUNE barre de titre — la barre native étant
    // cachée (titleBarStyle: 'hidden'), la fenêtre ne pouvait même plus être déplacée avant la fin de
    // l'installation. Ils gardent maintenant la même barre que le reste de Jaris.
    // Étape 527 : le lien « Support » discret, sur TOUS les écrans du premier lancement (SetupSupport.tsx).
    const setupShell = (screen: JSX.Element): JSX.Element =>
      chrome?.titleBar ? (
        <div className="app-shell app-shell--titlebar app-shell--setup">
          <TitleBar />
          <div className="app-shell__setup">{screen}</div>
          <SetupSupport />
          <ErrorReportsPrompt setup />
        </div>
      ) : (
        <>
          {screen}
          <SetupSupport />
          <ErrorReportsPrompt setup />
        </>
      )

    if (profileName === null) {
      return setupShell(
        <div className="app">
          <form className="app__onboarding" onSubmit={handleOnboardingSubmit}>
            <img className="app__onboarding-logo" src={logo160} alt="Jaris" />
            <h1>{t('app.onboarding.title')}</h1>
            <p>{t('app.onboarding.intro')}</p>
            <input
              autoFocus
              value={nameInput}
              onChange={(event) => setNameInput(event.target.value)}
              placeholder={t('app.onboarding.name')}
              maxLength={USER_NAME_MAX}
            />
            <button type="submit">{t('app.onboarding.start')}</button>
            {/* Dès le tout premier écran : la langue de Windows est déjà appliquée, mais on peut en choisir une autre. */}
            <label className="app__onboarding-language">
              <span>{t('language.label')}</span>
              <select
                value={onboardingLanguage}
                onChange={(event) => {
                  const next = event.target.value as LanguageSetting
                  const previous = onboardingLanguage
                  setOnboardingLanguage(next)
                  setOnboardingError(null)
                  // Refusée : le menu revient sur la langue réellement en place, et le message dit pourquoi.
                  window.jaris.setLanguage(next).catch((err: unknown) => {
                    setOnboardingLanguage(previous)
                    setOnboardingError(ipcErrorMessage(err))
                  })
                }}
              >
                <option value="auto">{t('language.auto', { language: languageInfo(window.jaris.getLanguageState?.()?.systemCode ?? language).name })}</option>
                {LANGUAGES.map((option) => (
                  <option key={option.code} value={option.code} lang={option.code}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            {onboardingError && (
              <p className="options-menu__error" role="alert">
                {onboardingError}
              </p>
            )}
          </form>
        </div>
      )
    }

    // Avant tout le reste : sans Python ni Ollama installés, ni la voix ni la conversation ne peuvent
    // fonctionner. `undefined` = on ne sait pas encore (statut en cours de lecture), surtout pas "à
    // installer" : ça ferait clignoter cet écran à chaque démarrage sur une machine déjà prête.
    // Étape 567 : juste après le prénom, AVANT toute installation, l'écran du disque (où tout va être rangé).
    if (runtimeReady === false && !diskConfirmed) {
      return setupShell(<SetupDiskChoice onContinue={confirmDisk} />)
    }

    if (runtimeReady === false) {
      return setupShell(<RuntimeSetup onDone={() => setRuntimeReady(true)} />)
    }

    if (!capacityScanDone) {
      return setupShell(
        <CapacityScan
          onDone={() => {
            setCapacityScanDone(true)
            // Cette fenêtre reste ouverte et affiche l'accueil (Agent vocal, le mode par défaut) ; le main
            // prépare seulement le widget, caché, pour le moment où on la réduira (étape 295).
            window.jaris.notifyOnboardingFinished()
          }}
        />
      )
    }

    const currentMode = MODES.find((mode) => mode.id === appMode) ?? MODES[0]
    // La section récente n'est visible que pour les écrans qui ont quelque chose à lister. Son conteneur
    // reste monté quand la barre se replie afin que Workspace conserve ses emplacements de portail.
    // Un écran du rail qui n'est pas un mode (Options, Cerveau) remplace le contenu sans changer le mode réel.
    const screenShown = optionsShown || !!memoryGraph || futureShown || tasksShown || newsShown
    // La colonne de liste ne montre que la liste de l'écran affiché, ou les sections d'Options. Étape 270 (Léo :
    // « pourquoi j'ai une conversation dans le mode vocal, faut pas ça à gauche ») : sans liste à lui (Agent
    // vocal, Cerveau), l'écran n'a pas de colonne — la barre d'icônes, elle, ne bouge pas.
    const listTitle = optionsShown ? t('options.title') : memoryGraph ? undefined : currentMode.panel && t(currentMode.panel)
    const hasList = !!listTitle
    const selectMode = (id: AppMode): void => {
      setAppMode(id)
      setOptionsShown(false)
      setMemoryGraph(null)
      setFutureShown(false)
      setNewsShown(false)
      setTasksShown(false)
      closeSidebarIfNarrow()
    }
    const openTasks = (): void => {
      setOptionsShown(false)
      setMemoryGraph(null)
      setFutureShown(false)
      setNewsShown(false)
      setTasksShown(true)
      closeSidebarIfNarrow()
    }
    // « Voir le résultat » d'une tâche : sa conversation, dans le Chat.
    const openTaskResult = (conversationId: string): void => {
      void window.jaris.selectConversation(conversationId).then(() => selectMode('chat'))
    }

    return (
      <SearchRegistryContext.Provider value={registerSearch}>
      <ShellSlotsContext.Provider value={{ newSlot, recentsSlot, titleSlot }}>
      <div className={`app-shell${chrome?.titleBar ? ' app-shell--titlebar' : ''}`}>
        {chrome?.titleBar && (
          <TitleBar>
            <SideHead open={panelOpen} onSearch={() => setSearchOpen(true)} onPhone={() => setPhoneOpen(true)} onToggle={() => setPanelOpen((open) => !open)} />
          </TitleBar>
        )}

        <div className="app-shell__body">
          {/* Étape 540 (Léo, capture de ChatGPT : « fais comme ChatGPT avec les modes en haut, et en bas les
              conversations, et pas 2 colonnes » — remplace l'étape 269, deux colonnes façon Codex) : UNE colonne.
              En haut le bouton pour la replier et « Nouvelle conversation », puis les modes (Duel et Classement
              derrière « Plus »), la liste de l'écran (conversations, projets…), les outils en bas. Repliée, elle
              redevient une barre d'icônes. Seule la conversation ouverte est surlignée ; le mode en cours a son
              icône en couleur et son nom en gras (Léo : « pourquoi la conv, le chat et nouvelle conversation sont
              sélectionnés ? »). */}
          <nav className={`app-rail${panelOpen ? ' app-rail--open' : ''}`} aria-label={t('app.rail.label')}>
            {/* Sans barre de titre dessinée par Jaris (hors Windows) : la même ligne en tête de la colonne. */}
            {!chrome?.titleBar && (
              <div className="app-rail__head">
                <SideHead open={panelOpen} onSearch={() => setSearchOpen(true)} onPhone={() => setPhoneOpen(true)} onToggle={() => setPanelOpen((open) => !open)} />
              </div>
            )}
            {/* Action de création de l'écran de la liste, fournie par Workspace (« Nouvelle conversation »…). Toujours
                montée, même repliée : Workspace y garde ses emplacements de portail. */}
            <div className="panel__new" ref={setNewSlot} hidden={!panelOpen || !hasList || screenShown} />
            {/* Étape 541 : sur un écran sans liste (Tâches planifiées, Vocal, Duel, Options…), « Nouvelle conversation »
                reste en haut, comme ChatGPT : elle ouvre le Chat sur une conversation neuve. */}
            {/* Étape 542 (Léo : « dans les paramètres ça doit pas utiliser la même colonne que Planifié etc. ») : les Options
                ont leur propre colonne — un retour vers Jaris, puis leurs rubriques ; ni modes, ni tâches, ni outils. */}
            {optionsShown && (
              <div className="app-rail__group app-rail__group--back">
                <RailButton label={t('options.back')} icon={ICON_BACK} active={false} onClick={() => setOptionsShown(false)} />
              </div>
            )}
            {panelOpen && !optionsShown && (screenShown || !currentMode.panel) && (
              <div className="panel__new">
                <button
                  className="workspace__new"
                  onClick={() => {
                    setActionError(null)
                    void window.jaris.createConversation().then(() => selectMode('chat'), (err: unknown) => setActionError(ipcErrorMessage(err)))
                  }}
                  title={t('chat.new')}
                >
                  <LineIcon d={ICON_NEW} size={20} />
                  <span className="workspace__new-label">{t('chat.new')}</span>
                </button>
              </div>
            )}
            {/* Étape 541 : les tâches planifiées, sous « Nouvelle conversation » (prototype validé par Léo). */}
            {!optionsShown && (
            <div className="app-rail__group app-rail__group--tasks">
              <RailButton label={t('scheduled.title')} icon={ICON_TASKS} active={tasksShown} onClick={openTasks} />
            </div>
            )}
            {!optionsShown && (
            <div className="app-rail__group">
              {MODES.map(({ id, label, title, icon }) => (
                <RailButton
                  key={id}
                  label={t(label)}
                  title={t(title)}
                  icon={icon}
                  active={!screenShown && appMode === id}
                  onClick={() => selectMode(id)}
                />
              ))}
            </div>
            )}
            {/* La liste de l'écran (conversations, projets, images, vidéos, sections d'Options). */}
            <section className="app-sidebar" aria-label={listTitle} hidden={!panelOpen || !hasList}>
              {optionsShown && (
                <div className="app-sidebar__head">
                  <span className="app-sidebar__title">{listTitle}</span>
                </div>
              )}
              <div className="panel__list" ref={setRecentsSlot} />
            </section>
            {!optionsShown && (
            <div className="app-rail__group app-rail__group--end">
              {/* Étape 597 : panneau replié (fenêtre étroite) — « Mettre à jour » en icône, EN TÊTE du groupe du bas : tout en
                  bas, une fenêtre peu haute les cachait sous le pli (vu à 760×600), alors que rien d'autre ne prévient. */}
              {!panelOpen && appVersionStatus?.outdated && (
                <RailButton label={updateLabel('jaris')} icon={ICON_UPDATE} active={false} onClick={() => startUpdate('jaris')} />
              )}
              {!panelOpen && ollamaVersionStatus?.outdated && (
                <RailButton label={updateLabel('ollama')} icon={ICON_UPDATE} active={false} onClick={() => startUpdate('ollama')} />
              )}
              {/* Étape 546 (Léo : « en bas à gauche, un changelog avec toutes les mises à jour, avec une image ») ; une
                  pastille tant que la dernière version n'a pas été ouverte. */}
              <div className={`rail__news${changelogSeen !== undefined && changelogSeen !== LATEST_CHANGELOG_VERSION ? ' rail__news--unseen' : ''}`}>
                <RailButton
                  label={t('changelog.title')}
                  icon={ICON_NEWS}
                  active={newsShown}
                  onClick={() => {
                    setOptionsShown(false)
                    setMemoryGraph(null)
                    setTasksShown(false)
                    setFutureShown(false)
                    setNewsShown(true)
                    closeSidebarIfNarrow()
                  }}
                />
              </div>
              {/* Étape 614 (Léo : « tu enlèves en bas à gauche Machine », puis « tu vas mettre Futur Jaris, juste que le modèle
                  arrive bientôt ») : notre propre modèle, où en est son entraînement. */}
              <div className="rail__future">
                <RailButton
                  label={t('future.title')}
                  title={t('future.soon')}
                  icon={ICON_FUTURE}
                  active={futureShown}
                  onClick={() => {
                    setOptionsShown(false)
                    setMemoryGraph(null)
                    setTasksShown(false)
                    setNewsShown(false)
                    setFutureShown(true)
                    closeSidebarIfNarrow()
                  }}
                />
              </div>
              <RailButton label={t('app.brain')} title={t('app.brain.title')} icon={ICON_BRAIN} active={!!memoryGraph} onClick={openMemoryBrain} />
              {/* Un lien (et non un bouton) : target="_blank" passe par setWindowOpenHandler (main.ts), qui ouvre les seules
                  adresses web dans le navigateur de Windows, jamais dans Jaris. */}
              <a className="rail__item" href={SUPPORT_URL} target="_blank" rel="noreferrer" title={t('app.support.title')}>
                <LineIcon d={ICON_SUPPORT} size={20} />
                <span className="rail__label">{t('app.support')}</span>
              </a>
              <RailButton
                label={t('options.title')}
                icon={ICON_OPTIONS}
                active={optionsShown}
                onClick={() => {
                  setMemoryGraph(null)
                  setFutureShown(false)
                  setNewsShown(false)
                  setTasksShown(false)
                  setOptionsShown(true)
                  closeSidebarIfNarrow()
                }}
              />
              <div className="panel__status" hidden={!panelOpen}>
                <span className="panel__status-dot" />
                {/* Étape 593 (Léo : « mets version Jaris et version Ollama, la vraie ») : les versions INSTALLÉES ici — celle de
                    Jaris, et celle de l'Ollama qui répond — jamais la dernière publiée. */}
                {t('app.local')}{appVersion ? ` · v${appVersion}` : ''}{ollamaVersionStatus?.current ? ` · Ollama ${ollamaVersionStatus.current}` : ''}
              </div>
              {/* Étape 597 : une mise à jour existe — le bouton est ici, pas seulement dans Options. Il reste tant que la
                  mise à jour n'est pas faite. Panneau replié : la même action en icône, en tête de ce groupe (plus haut). */}
              {panelOpen && (appVersionStatus?.outdated || ollamaVersionStatus?.outdated) && (
                <div className="panel__updates">
                  {appVersionStatus?.outdated && (
                    <button className="panel__update" onClick={() => startUpdate('jaris')} disabled={updating !== null} title={appVersionStatus.latest ?? undefined}>
                      {updateLabel('jaris')}
                    </button>
                  )}
                  {ollamaVersionStatus?.outdated && (
                    <button className="panel__update" onClick={() => startUpdate('ollama')} disabled={updating !== null} title={ollamaVersionStatus.latest ?? undefined}>
                      {updateLabel('ollama')}
                    </button>
                  )}
                </div>
              )}
            </div>
            )}
          </nav>

          <main className="app-main">
            <header className="app-header">
              {/* L'écran affiché y écrit son titre (conversation ouverte...) par portail ; vide (Agent vocal,
                  Options, écran d'installation), le nom de l'écran s'affiche à la place (data-label, index.css). */}
              <span
                className="app-header__title"
                ref={screenShown ? undefined : setTitleSlot}
                data-label={optionsShown ? t('options.title') : memoryGraph ? t('app.brain.title') : futureShown ? t('future.title') : tasksShown ? t('scheduled.title') : newsShown ? t('changelog.title') : t(currentMode.title)}
              />
            </header>

            {newModels.length > 0 && (
              <div className="app__new-models">
                <p>
                  {tn('app.newModels', newModels.length)} <strong>{newModels.join(', ')}</strong>.
                </p>
                <button onClick={dismissNewModels}>{t('common.close')}</button>
              </div>
            )}

            {/* Étape 597 (Léo : « si tu mets ça là, enlève les popups, ça va faire trop ») : plus de bandeau « Jaris pas à
                jour » ni « Ollama pas à jour » — les boutons « Mettre à jour » du panneau (en bas à gauche) les remplacent. */}

            {actionError && (
              <div className="app__new-models" role="alert">
                <p>{actionError}</p>
                <button onClick={() => setActionError(null)}>{t('common.close')}</button>
              </div>
            )}

            {optionsShown && (
              <ErrorBoundary label={t('app.boundary.options')}>
                <OptionsMenu embedded navSlot={panelOpen ? recentsSlot : null} showContext={contextAsked} />
              </ErrorBoundary>
            )}

            {memoryGraph && (
              <ErrorBoundary label={t('app.boundary.brain')}>
                <MemoryBrain graph={memoryGraph} />
              </ErrorBoundary>
            )}

            {futureShown && (
              <ErrorBoundary label={t('future.title')}>
                <FuturePanel />
              </ErrorBoundary>
            )}

            {newsShown && (
              <ErrorBoundary label={t('changelog.title')}>
                <ChangelogPanel onSeen={markChangelogSeen} />
              </ErrorBoundary>
            )}

            {tasksShown && (
              <ErrorBoundary label={t('scheduled.title')}>
                <ScheduledTasksPanel onOpenResult={openTaskResult} />
              </ErrorBoundary>
            )}

            {!screenShown && appMode === 'voice' && (
              // Étape 267, façon mode voix de ChatGPT : la sphère et ce qui se dit au centre, comme des
              // sous-titres (plus de carte), les commandes en bas de l'écran.
              <ErrorBoundary label={t('app.boundary.voice')}>
                <div className="app app--voice voice-screen" data-emotion={emotion}>
                  <div className="voice-screen__stage">
                    {/* Étape 267 (Léo : « utilise l'orbe classique, celui du logo de l'application ») : l'orbe
                        animé de Jaris en grand, seul, sans rond ni bouton autour — le clic dessus réveille Jaris.
                        Étape 402 (Léo) : plus de bouton « Parler à Jaris » — l'orbe, « + » et « Jaris » suffisent ;
                        l'orbe est aussi le chemin au clavier. */}
                    <JarisOrb emotion={emotion} size={voiceOrbSize} onClick={wakeFromClick} label={t('app.voice.talk')} />
                    <h1 className="app__status">
                      {emotion === 'idle'
                        ? profileName
                          ? t('chat.empty.greeting', { name: profileName })
                          : t('app.voice.prompt')
                        : t(STATUS_LABEL[emotion])}
                    </h1>
                    {/* Étape 402 : le choix du modèle juste sous la question (même sélecteur que le Chat et le mode Code). */}
                    <div className="app__model-picker">
                      <ModelEffortPicker mode="voice" />
                    </div>

                    {/* Étape 325 : pourquoi le clic n'a rien déclenché, juste sous l'orbe et sa question. Pas répété quand
                        l'avertissement « la voix ne fonctionne pas » plus bas dit déjà la même chose. */}
                    {wakeNotice && !(wakeNotice.kind === 'listening' && setupStatus && !setupStatus.ready) && (
                      <p className="voice-screen__notice" role="status">
                        {wakeNotice.text}
                      </p>
                    )}

                    {(transcript || reply || voiceActivity) && (
                      <div className="app__conversation">
                        {transcript && <p className="app__transcript">{t('common.quoted', { text: transcript })}</p>}
                        {voiceActivity && <p className="app__activity">{voiceActivity}</p>}
                        {reply && <p className="app__reply">{reply}</p>}
                      </div>
                    )}
                  </div>

                  <div className="app__voice-footer">

                    {setupStatus && !setupStatus.ready && (
                      <div className="app__setup-warning">
                        {/* Étape 234 (bêta) : « pipeline vocal », « sidecar » et « voir le README » ne disaient rien à
                            quelqu'un qui n'a jamais vu le code — et aucun fichier d'explication n'est livré avec Jaris. */}
                        {t('app.voice.broken')}
                        <ul>
                          {setupStatus.missing.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                        {t('app.voice.broken.hint')}
                      </div>
                    )}
                  </div>
                </div>
              </ErrorBoundary>
            )}

            {/* Étape 202 : cachés, jamais détruits, en changeant d'onglet — une génération en cours reste visible au retour. */}
            <KeepAlive active={!screenShown && appMode === 'chat'} preload={searchOpen}>
              <ErrorBoundary label={t('app.boundary.chat')}>
                <ChatPanel />
              </ErrorBoundary>
            </KeepAlive>
            <KeepAlive active={!screenShown && appMode === 'code'} preload={searchOpen}>
              <ErrorBoundary label={t('app.boundary.code')}>
                <CodePanel />
              </ErrorBoundary>
            </KeepAlive>
            <KeepAlive active={!screenShown && appMode === 'image'} preload={searchOpen}>
              <ErrorBoundary label={t('app.boundary.image')}>
                <ImagePanel />
              </ErrorBoundary>
            </KeepAlive>
            <KeepAlive active={!screenShown && appMode === 'video'} preload={searchOpen}>
              <ErrorBoundary label={t('app.boundary.video')}>
                <VideoPanel />
              </ErrorBoundary>
            </KeepAlive>
            <KeepAlive active={!screenShown && appMode === 'ranking'}>
              <ErrorBoundary label={t('app.boundary.ranking')}>
                <ModelsRanking active={!screenShown && appMode === 'ranking'} />
              </ErrorBoundary>
            </KeepAlive>
          </main>
        </div>

        {/* Étape 527 : la question des rapports d'erreurs, une seule fois, pour les installations d'avant. */}
        <ErrorReportsPrompt />
      </div>
        {phoneOpen && <PhoneDialog onClose={() => setPhoneOpen(false)} />}
        {searchOpen && (
          <SearchDialog
            groups={MODES.filter((mode): mode is (typeof MODES)[number] & { id: SearchMode } => mode.id === 'chat' || mode.id === 'code' || mode.id === 'image' || mode.id === 'video').map((mode) => ({
              mode: mode.id,
              label: t(mode.label),
              icon: mode.icon
            }))}
            sources={searchSources}
            onClose={() => setSearchOpen(false)}
            onPick={(mode, id) => {
              setSearchOpen(false)
              // Même ouverture qu'un clic dans la liste de cet écran, puis l'écran s'affiche (Options, Cerveau… fermés).
              searchSources[mode]?.select(id)
              selectMode(mode)
            }}
          />
        )}
      </ShellSlotsContext.Provider>
      </SearchRegistryContext.Provider>
    )
  }

  // Quitter Jaris depuis le Chat donne une barre de texte à la place du cercle qui écoute (voir
  // ChatWidget.tsx). Rendu à part plutôt qu'en variante du widget vocal : les deux n'ont ni le même contenu,
  // ni la même mécanique (l'un suit l'émotion du pipeline vocal, l'autre ce que l'utilisateur tape), et les
  // mélanger dans un seul arbre aurait fait cohabiter deux logiques de dépliage sur les mêmes éléments.
  // Étape 346 : le lecteur de la voix reste monté quelle que soit la forme du widget. Avant, il n'existait que dans la
  // forme « voix » : après un passage par le Chat, la réponse parlée arrivait sans lecteur (Jaris ne parlait plus), et
  // chaque retour à la voix créait un nouveau lecteur — donc un nouvel AudioContext jamais fermé.
  const widgetAudio = (
    <audio
      key="widget-audio"
      ref={audioRef}
      hidden
      onEnded={() => window.jaris.notifyAudioEnded()}
      onError={() => window.jaris.notifyAudioEnded()}
    />
  )

  if (widgetMode === 'chat' || widgetMode === 'chat-idle') {
    return (
      <div className={`app app--widget app--widget-chat${widgetMode === 'chat-idle' ? ' app--widget-chat-idle' : ''}${widgetInstant ? ' app--widget-instant' : ''}`}>
        <ChatWidget inactive={widgetMode === 'chat-idle'} />
        {widgetAudio}
      </div>
    )
  }

  // Étape 432 : une seule capsule qui change de forme (VoiceWidget.tsx). La fenêtre native se replie en même temps sur
  // la même émotion (main.ts, positionWidgetWindow) : la forme dessinée et la taille native ont une seule source.
  const widgetCollapsed = emotion === 'idle'
  return (
    <div
      className={`app app--widget${widgetCollapsed ? ' app--widget-collapsed' : ''}${
        widgetInstant ? ' app--widget-instant' : ''
      }`}
    >
      <VoiceWidget
        emotion={emotion}
        transcript={transcript ?? ''}
        reply={reply ?? ''}
        activity={voiceActivity}
        audioElRef={audioRef}
        onOpen={() => window.jaris.openSettings()}
        shownImage={shownImage}
        onRemoveShown={() => window.jaris.clearShownImage()}
      />
      {widgetAudio}
    </div>
  )
}
