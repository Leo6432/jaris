import { useEffect, useRef, useState } from 'react'
import { useReportActivity } from '@/lib/useReportActivity'
import { playSoundCueIfEnabled } from '@/lib/soundDesign'
import Composer from '@/components/Composer'
import EmptyState from '@/components/EmptyState'
import HomeIdeas from '@/components/HomeIdeas'
import { copyText } from '@/lib/copyText'
import { ipcErrorMessage } from '@/lib/ipcError'
import logo from '@/assets/jaris-logo-64.png'
import Workspace from '@/components/Workspace'
import { formatRecentDate } from '@/lib/formatRecentDate'
import { renderFormattedText } from '@/lib/formatReply'
import { wantsChecklist } from '../../shared/uiBlocks'
import { formatChatProgress } from '@/lib/formatChatProgress'
import { ELAPSED_HINT_MS, formatDuration } from '@/lib/formatCodeGenProgress'
import { useElapsedMs } from '@/lib/useElapsedMs'
import { pickedFileToImageAttachment, type ImageAttachment } from '@/lib/imageAttachment'
import type { ChatMessage, ConversationList, PickedChatDocument, WebActivity } from '../../shared/ipc'
import ModelEffortPicker from './ModelEffortPicker'
import ContextGauge from './ContextGauge'
import WebActivityBlock from './WebActivityBlock'
import { mergeWebActivity } from '@/lib/webActivity'
import { BellIcon, CheckIcon, CopyIcon, DownloadIcon, DrawIcon, GlobeIcon, ScreenIcon, SpeakerIcon, StopIcon } from './icons'
import type { ComposerAddItem } from '@/components/Composer'
import { MCP_LOGOS } from '@/assets/mcp-logos'
import { catalogEntry } from '../../shared/mcpCatalog'
import type { McpServerView } from '../../shared/mcp'
import { t } from '@/lib/i18n'
import { REPLY_NOTICE_TEXT } from '../../shared/replyNotice'

/**
 * Mode Chat (étape 30) : la même conversation que la voix, au clavier. Le fil vit côté main
 * (chatSession.ts) et pas ici, pour qu'il survive au changement de mode dans la colonne latérale.
 *
 * Étape 97 : la liste des conversations est rendue par `Workspace`, le composant partagé avec le mode Code
 * (colonne de gauche façon Claude/ChatGPT) — elle était jusque-là un menu déroulant propre à cet écran.
 */
export default function ChatPanel(): JSX.Element {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  /**
   * Étape 346 : une réponse est en cours pour une question posée AILLEURS (petit widget, téléphone) dans la même
   * conversation. Sans ça, le Chat ouvert pendant la réflexion montrait la question seule, sans « réfléchit », et la
   * réponse n'apparaissait qu'au prochain changement de fenêtre.
   */
  const [externalBusy, setExternalBusy] = useState(false)
  const ownSendRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [streamingReply, setStreamingReply] = useState('')
  // Étape 273 : recherches web et pages lues pendant la réponse en cours (bloc dépliable, comme Claude).
  const [liveWeb, setLiveWeb] = useState<WebActivity[]>([])
  // Étape 392 : l'orbe de Jaris (barre d'icônes) devient orange pendant la réflexion, verte pendant la réponse.
  useReportActivity('chat', sending || externalBusy ? (streamingReply ? 'happy' : 'thinking') : null)
  const [attachment, setAttachment] = useState<ImageAttachment | null>(null)
  /** Conversations (étape 96) : la liste complète et laquelle est active — affichées par Workspace. */
  const [conversations, setConversations] = useState<ConversationList | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  /**
   * Étape 328 : conversation où la question en cours a été posée, et conversation affichée. Une réponse arrivée après
   * un changement de fil s'enregistre dans la sienne (côté main) : ici, elle ne doit ni s'écrire en direct ni
   * s'ajouter dans le fil qu'on regarde maintenant.
   */
  const sendingIn = useRef<string | null>(null)
  const activeIdRef = useRef<string | null>(null)
  activeIdRef.current = conversations?.activeId ?? null
  /**
   * Étape 404 : conversation où Jaris travaille (question posée ici, ou depuis le widget / le téléphone) — son titre
   * scintille dans la liste. Un état, pas une ref : la liste doit se redessiner quand il change.
   */
  const [workingIn, setWorkingIn] = useState<string | null>(null)
  /**
   * Léo (« j'envoie un message, je vais dans une autre conversation, mon message a disparu ») : la réponse en cours
   * est gardée en entier même pendant qu'on regarde un autre fil, pour la retrouver telle quelle en revenant ; et si
   * le fil a changé pendant la réponse, le fil est relu à la fin (le main le tient à jour) au lieu d'y ajouter la
   * réponse seule.
   */
  const streamRef = useRef('')
  const liveWebRef = useRef<WebActivity[]>([])
  const leftDuringSend = useRef(false)
  const answerIsHere = (): boolean => sendingIn.current === null || sendingIn.current === activeIdRef.current
  /** Étape 185 : image tout juste enregistrée (index du message), le temps d'afficher ✓. */
  const [savedIndex, setSavedIndex] = useState<number | null>(null)
  /**
   * Étape 325 : « Jaris réfléchit… » sans durée paraissait figé pendant qu'un modèle se charge ou réfléchit 1 à 2 min
   * (mesuré : granite4.2:8b, 2 min 06, étape 245). Le temps écoulé s'affiche à côté, après une dizaine de secondes.
   */
  const elapsedMs = useElapsedMs(sending || externalBusy)

  /** Étape 426 : réponse tout juste copiée (index du message), le temps d'afficher la coche. */
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const copyReply = async (text: string, index: number): Promise<void> => {
    if (!(await copyText(text))) return
    setCopiedIndex(index)
    setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), 2000)
  }

  /**
   * Étape 548 (Léo : « un petit bouton sous les textes comme sur Claude et ChatGPT, pour écouter à voix haute ») : la
   * réponse lue par la voix de Jaris (synthèse dans le main, readAloud), sur le haut-parleur choisi dans Options. Une
   * seule lecture à la fois ; un second clic l'arrête. `readRequest` écarte une synthèse arrivée après un autre clic.
   */
  const [reading, setReading] = useState<{ index: number; phase: 'loading' | 'playing' } | null>(null)
  const [readError, setReadError] = useState<{ index: number; message: string } | null>(null)
  const readerRef = useRef<HTMLAudioElement | null>(null)
  const readUrlRef = useRef<string | null>(null)
  const readRequest = useRef(0)
  const stopReading = (): void => {
    readRequest.current += 1
    readerRef.current?.pause()
    if (readUrlRef.current) URL.revokeObjectURL(readUrlRef.current)
    readUrlRef.current = null
    setReading(null)
  }
  const readAloud = async (text: string, index: number): Promise<void> => {
    if (reading?.index === index) {
      stopReading()
      return
    }
    stopReading()
    const request = readRequest.current
    setReadError(null)
    setReading({ index, phase: 'loading' })
    try {
      const audio = await window.jaris.readAloud(text)
      if (request !== readRequest.current) return
      const url = URL.createObjectURL(new Blob([audio], { type: 'audio/wav' }))
      readUrlRef.current = url
      const player = readerRef.current ?? (readerRef.current = new Audio())
      player.src = url
      player.onended = () => {
        if (request === readRequest.current) stopReading()
      }
      const profile = await window.jaris.getProfile().catch(() => null)
      const withSink = player as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
      if (withSink.setSinkId && profile?.audioOutputDeviceId) await withSink.setSinkId(profile.audioOutputDeviceId).catch(() => {})
      if (request !== readRequest.current) return
      await player.play()
      setReading({ index, phase: 'playing' })
    } catch (err) {
      if (request !== readRequest.current) return
      stopReading()
      setReadError({ index, message: ipcErrorMessage(err) })
    }
  }
  // Quitter le Chat (ou changer de conversation, qui recrée la liste) arrête la lecture.
  useEffect(() => () => stopReading(), [])
  useEffect(() => {
    if (reading && reading.index >= messages.length) stopReading()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length])

  /**
   * Étape 428 (Léo, capture du menu « + » de ChatGPT : « améliore ça aussi ») : le menu propose ce que Jaris sait
   * vraiment faire depuis le Chat — chaque entrée pose le début de phrase qui déclenche l'outil (modifiable avant
   * l'envoi) — puis les services connectés (« Avec Canva, » : le service est alors VISÉ, étape 423).
   */
  const [services, setServices] = useState<McpServerView[]>([])
  const refreshServices = (): void => {
    const pending = window.jaris.mcpList?.()
    if (!pending) return
    void pending.then((list) => setServices(list.filter((server) => server.enabled && server.status === 'ready'))).catch(() => {})
  }
  useEffect(refreshServices, [])
  /**
   * Étape 548 (Léo : « PDF / Word dans le Chat ») : le document est lu par le main (sélecteur natif, texte extrait sur le
   * PC) ; l'écran n'en garde que l'identifiant et le nom. Une image et un document ne partent jamais ensemble.
   */
  const [chatDocument, setChatDocument] = useState<PickedChatDocument | null>(null)
  const [readingDocument, setReadingDocument] = useState(false)
  /** Étape 550 (Léo : « juste un bouton image et fichiers ») : un sélecteur pour une image ou un document. */
  const pickFile = async (): Promise<void> => {
    setError(null)
    setReadingDocument(true)
    try {
      const picked = await window.jaris.pickChatFile()
      if (picked?.kind === 'document') {
        setChatDocument(picked.document)
        setAttachment(null)
      } else if (picked?.kind === 'image') {
        setAttachment(await pickedFileToImageAttachment(picked.image))
        setChatDocument(null)
      }
    } catch (err) {
      setError(ipcErrorMessage(err))
    } finally {
      setReadingDocument(false)
    }
  }
  /** Étape 550 : un PDF ou un Word glissé (ou collé) dans le champ, lu par le main depuis ses octets. */
  const dropDocument = async (file: File): Promise<void> => {
    setError(null)
    setReadingDocument(true)
    try {
      setChatDocument(await window.jaris.readChatDocument(file.name, await file.arrayBuffer()))
      setAttachment(null)
    } catch (err) {
      setError(ipcErrorMessage(err))
    } finally {
      setReadingDocument(false)
    }
  }
  const menuItems: ComposerAddItem[] = [
    { id: 'draw', label: t('composer.menu.draw'), icon: <DrawIcon />, prefix: t('composer.menu.draw.prefix') },
    { id: 'web', label: t('composer.menu.web'), icon: <GlobeIcon />, prefix: t('composer.menu.web.prefix') },
    { id: 'screen', label: t('composer.menu.screen'), icon: <ScreenIcon />, prefix: t('composer.menu.screen.prefix') },
    { id: 'reminder', label: t('composer.menu.reminder'), icon: <BellIcon />, prefix: t('composer.menu.reminder.prefix') },
    ...services.map((server): ComposerAddItem => {
      const entry = catalogEntry(server.catalogId)
      const logo = entry ? MCP_LOGOS[entry.logo ?? entry.id] : undefined
      return {
        id: `mcp:${server.id}`,
        label: server.name,
        icon: logo ? <img className="composer__menu-logo" src={logo} alt="" width={18} height={18} /> : <GlobeIcon />,
        prefix: t('composer.menu.service.prefix', { name: server.name })
      }
    })
  ]

  /** Étape 426 : le prénom de Léo dans l'accueil (« Que puis-je faire pour toi, Léo ? »), comme ChatGPT. */
  const [userName, setUserName] = useState('')
  useEffect(() => {
    void window.jaris.getProfile().then((profile) => setUserName(profile?.name?.trim() ?? '')).catch(() => {})
  }, [])

  const saveImage = async (dataUrl: string, index: number): Promise<void> => {
    const result = await window.jaris.saveGeneratedImage(dataUrl)
    if (result.error) setError(result.error)
    if (!result.saved) return
    setSavedIndex(index)
    setTimeout(() => setSavedIndex((current) => (current === index ? null : current)), 2000)
  }

  useEffect(() => {
    void window.jaris.getChatHistory().then(setMessages)
    void window.jaris.listConversations().then(setConversations)
  }, [])

  /**
   * Une question posée depuis le widget texte (ChatWidget.tsx, au repli du mode Chat) part dans la MÊME
   * conversation, mais dans une autre fenêtre : cette fenêtre-ci n'est jamais détruite (juste cachée), donc
   * sans relecture son fil resterait figé sur ce qu'il affichait avant le repli, et l'échange fait depuis le
   * widget n'apparaîtrait jamais. Même famille de piège que les deux historiques court terme voix/chat
   * désynchronisés : deux vues de la même donnée doivent la relire, pas la deviner.
   */
  useEffect(() => {
    const refresh = (): void => {
      // Pendant une réponse demandée d'ici, le fil affiché est tenu à jour par send() (avec la vignette de l'image
      // jointe, que le fil du main n'a pas) : une relecture le remplacerait.
      if (document.visibilityState !== 'visible' || ownSendRef.current) return
      void window.jaris.getChatHistory().then(setMessages)
      void window.jaris.listConversations().then(setConversations)
    }
    document.addEventListener('visibilitychange', refresh)
    // Étape 214 : un message envoyé depuis le téléphone rejoint la conversation active pendant que le Chat
    // est peut-être affiché : il doit apparaître tout de suite, pas au prochain changement de fenêtre.
    const unsubscribe = window.jaris.onChatHistoryChanged?.(refresh)
    const followBusy = (busy: boolean): void => {
      if (ownSendRef.current) return
      setExternalBusy(busy)
      // La question venue du widget ou du téléphone part dans la conversation active à ce moment-là.
      setWorkingIn(busy ? activeIdRef.current : null)
      // L'étape affichée (« Recherche sur internet… ») était celle de cette réponse : elle ne doit pas rester.
      if (!busy) setProgress(null)
    }
    void window.jaris.getChatBusy?.().then(followBusy)
    const unsubscribeBusy = window.jaris.onChatBusy?.(followBusy)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      unsubscribe?.()
      unsubscribeBusy?.()
    }
  }, [])

  /**
   * Toute action sur les conversations (créer, changer, supprimer) renvoie la liste à jour ET remet le fil
   * à zéro côté main : le fil affiché est donc relu derrière, jamais deviné ici. Sans cette relecture, le
   * nouveau fil s'ouvrirait avec les messages de l'ancien encore à l'écran.
   */
  const applyConversationChange = async (result: Promise<ConversationList>): Promise<void> => {
    setError(null)
    try {
      const list = await result
      activeIdRef.current = list.activeId
      setConversations(list)
      // Réponse en cours : elle n'est affichée que dans SON fil (answerIsHere), et reprise telle quelle au retour.
      if (ownSendRef.current) leftDuringSend.current = true
      else {
        setStreamingReply('')
        setLiveWeb([])
      }
      setProgress(null)
      setMessages(await window.jaris.getChatHistory())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  // computer_use_task (étape 34) peut prendre plusieurs minutes (jusqu'à 20 allers-retours capture d'écran
  // + clic) sans jamais donner signe de vie autrement — constaté en usage réel : Léo pensait Jaris bloqué
  // après plusieurs minutes à voir juste "Jaris réfléchit…" sans rien de plus. onLog (déjà diffusé côté main
  // pour chaque étape, voir computerUse.ts/assistant.ts) remplace ce texte statique par la dernière étape en
  // cours tant qu'une réponse est en vol.
  useEffect(() => {
    return window.jaris.onLog((message) => {
      const visible = formatChatProgress(message)
      if (visible) setProgress(visible)
    })
  }, [])

  // Étape 48 : la réponse s'affiche au fil de sa génération plutôt que d'un bloc à la fin — un tour qui
  // appelle un outil ne "raconte" en général rien pendant qu'il tourne (voir le commentaire d'onToken,
  // ollama.ts), donc ces fragments n'arrivent en pratique que pendant le tour qui répond vraiment, juste
  // après les étapes d'outil éventuelles montrées par `progress` ci-dessus.
  useEffect(() => {
    return window.jaris.onChatStreamToken((delta) => {
      if (!ownSendRef.current) {
        if (answerIsHere()) setStreamingReply((prev) => prev + delta)
        return
      }
      streamRef.current += delta
      setStreamingReply(streamRef.current)
    })
  }, [])
  useEffect(() => {
    return window.jaris.onChatWebActivity((activity) => {
      if (ownSendRef.current) {
        liveWebRef.current = mergeWebActivity(liveWebRef.current, activity)
        setLiveWeb(liveWebRef.current)
        if (!activity.pending && answerIsHere()) setProgress(null)
        return
      }
      if (!answerIsHere()) return
      setLiveWeb((prev) => mergeWebActivity(prev, activity))
      // Étape 274 : recherche terminée — « Recherche sur internet… » n'est plus vrai, Jaris lit les résultats.
      if (!activity.pending) setProgress(null)
    })
  }, [])

  // Toujours coller au dernier message : pendant que Jaris réfléchit, l'indicateur en bas doit rester
  // visible sans avoir à faire défiler à la main. Une recherche web qui commence ou se termine aussi (étape 274).
  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, sending, streamingReply, liveWeb])

  /** `text` : une suggestion de l'écran vide, envoyée telle quelle sans passer par le champ. */
  const send = async (text?: string): Promise<void> => {
    const prompt = (text ?? input).trim()
    const image = text === undefined ? attachment : null
    const doc = text === undefined ? chatDocument : null
    if ((!prompt && !image && !doc) || sending || externalBusy) return

    setError(null)
    if (text === undefined) {
      setInput('')
      setAttachment(null)
      setChatDocument(null)
    }
    ownSendRef.current = true
    streamRef.current = ''
    liveWebRef.current = []
    leftDuringSend.current = false
    setExternalBusy(false)
    setSending(true)
    setProgress(null)
    setStreamingReply('')
    setLiveWeb([])
    // Étape 31 : joué directement ici (pas via IPC main -> renderer comme les autres cues, voir App.tsx)
    // puisque l'action vient de CETTE fenêtre — inutile d'attendre un aller-retour pour un son immédiat.
    void playSoundCueIfEnabled('send')
    // Affiché tout de suite, sans attendre la réponse : côté main le message est de toute façon ajouté au
    // fil dès réception, donc les deux restent cohérents.
    // Étape 548 : même texte que celui gardé par le main (nom du document, puis la question).
    const shown = doc ? `${t('chat.document.sent', { name: doc.name })}\n\n${prompt || t('chat.document.defaultQuestion')}` : prompt
    setMessages((prev) => [...prev, { role: 'user', content: shown, image: image?.dataUrl }])
    sendingIn.current = activeIdRef.current
    setWorkingIn(activeIdRef.current)

    try {
      const reply = await window.jaris.sendChatMessage(prompt, image?.base64, doc?.id)
      if (answerIsHere()) {
        if (leftDuringSend.current) setMessages(await window.jaris.getChatHistory())
        else setMessages((prev) => [...prev, reply])
      }
      // Le titre d'une conversation est dérivé de son PREMIER message (conversationStore.ts) : sans cette
      // relecture, la liste afficherait encore "Nouvelle conversation" après le tout premier échange.
      setConversations(await window.jaris.listConversations())
    } catch (err) {
      if (answerIsHere()) setError(err instanceof Error ? err.message : String(err))
    } finally {
      ownSendRef.current = false
      sendingIn.current = null
      setWorkingIn(null)
      setSending(false)
      setProgress(null)
      setStreamingReply('')
      setLiveWeb([])
    }
  }

  return (
    <Workspace
      searchMode="chat"
      newLabel={t('chat.new')}
      label={t('app.mode.chat')}
      onNew={() => void applyConversationChange(window.jaris.createConversation())}
      items={(conversations?.conversations ?? []).map((conversation) => ({
        id: conversation.id,
        title: conversation.title,
        meta: formatRecentDate(Date.parse(conversation.updatedAt)),
        working: conversation.id === workingIn
      }))}
      activeId={conversations?.activeId ?? null}
      onSelect={(id) => void applyConversationChange(window.jaris.selectConversation(id))}
      onDelete={(id) => void applyConversationChange(window.jaris.deleteConversation(id))}
      emptyLabel={t('chat.listEmpty')}
    >
      <div className="chat-panel">
        <div className="chat-panel__thread" ref={threadRef}>
          {messages.length === 0 && !(sending && answerIsHere()) && !externalBusy && (
            // Étape 426 (Léo : « fais comme ChatGPT ») : une seule phrase, avec son prénom, juste au-dessus du champ.
            <EmptyState minimal title={userName ? t('chat.empty.greeting', { name: userName }) : t('app.voice.prompt')} />
          )}

          {messages.map((message, index) => (
            // La clé porte la conversation : en changer remonte chaque message (et ses blocs interactifs, qui gardent un
            // état à eux — cases cochées, choix), au lieu de faire hériter le message n°3 de l'autre conversation.
            <div key={`${conversations?.activeId ?? ''}:${index}`} className={`chat-panel__message chat-panel__message--${message.role}`}>
              {message.role === 'assistant' && <img className="chat-panel__avatar" src={logo} alt="" />}
              <div className="chat-panel__body">
              {message.web && <WebActivityBlock items={message.web} />}
              {message.image && message.role === 'user' && (
                <img className="chat-panel__message-image" src={message.image} alt={t('chat.image.sent')} />
              )}
              {/* Choix cliquables seulement sur la DERNIÈRE réponse, et pas pendant qu'une autre s'écrit : un choix
                  d'une vieille réponse partirait hors de propos. */}
              {renderFormattedText(message.content, {
                onChoice:
                  message.role === 'assistant' && index === messages.length - 1 && !sending
                    ? (option) => void send(option)
                    : undefined,
                checkableLists: message.role === 'assistant' && wantsChecklist(messages[index - 1]?.content ?? '')
              })}
              {/* Étape 272 : réponse coupée par « Arrêter » — dit discrètement, pour qu'une phrase tronquée ne
                  passe pas pour une réponse complète. */}
              {message.stopped && message.content !== t('chat.stopped') && <p className="chat-panel__stopped">{t('chat.stopped')}</p>}
              {/* Étape 608 : mémoire de travail du modèle pleine — dit sous la réponse, avec « Continuer » pour une
                  réponse coupée (seulement la dernière : la suite d'une vieille réponse partirait hors de propos). */}
              {message.notice && (
                <p className="chat-panel__notice" role="note">
                  <span>{t(REPLY_NOTICE_TEXT[message.notice])}</span>
                  {message.notice === 'cut' && index === messages.length - 1 && !sending && (
                    <button type="button" className="chat-panel__notice-button" onClick={() => void send(t('chat.notice.continue.prompt'))}>
                      {t('chat.notice.continue')}
                    </button>
                  )}
                </p>
              )}
              {/* Étape 426 : sous chaque réponse, comme ChatGPT — « Copier » (toujours visible sous la dernière, au
                  survol sous les autres). */}
              {message.role === 'assistant' && message.content.trim() && (
                <div
                  className={`chat-panel__reply-actions${index === messages.length - 1 || reading?.index === index ? ' chat-panel__reply-actions--last' : ''}`}
                >
                  <button
                    type="button"
                    className={`chat-panel__reply-action${reading?.index === index ? ' chat-panel__reply-action--active' : ''}${reading?.index === index && reading.phase === 'loading' ? ' chat-panel__reply-action--loading' : ''}`}
                    title={reading?.index === index ? t('chat.readAloud.stop') : t('chat.readAloud')}
                    aria-label={reading?.index === index ? t('chat.readAloud.stop') : t('chat.readAloud')}
                    aria-pressed={reading?.index === index}
                    onClick={() => void readAloud(message.content, index)}
                  >
                    {reading?.index === index && reading.phase === 'playing' ? <StopIcon /> : <SpeakerIcon />}
                  </button>
                  <button
                    type="button"
                    className="chat-panel__reply-action"
                    title={copiedIndex === index ? t('chat.copied') : t('chat.copy')}
                    aria-label={copiedIndex === index ? t('chat.copied') : t('chat.copy')}
                    onClick={() => void copyReply(message.content, index)}
                  >
                    {copiedIndex === index ? <CheckIcon /> : <CopyIcon />}
                  </button>
                  {readError?.index === index && (
                    <span className="chat-panel__reply-error" role="alert">
                      {readError.message}
                    </span>
                  )}
                </div>
              )}
              {/* Étape 173 : image dessinée par Jaris, sous sa réponse et en grand. */}
              {message.image && message.role === 'assistant' && (
                <figure className="chat-panel__generated">
                  <img
                    className="chat-panel__message-image chat-panel__message-image--generated"
                    src={message.image}
                    alt={t('chat.image.drawn')}
                  />
                  {/* Étape 185 : Windows demande où l'enregistrer (fenêtre « Enregistrer sous », côté main). */}
                  <button
                    type="button"
                    className="chat-panel__save-image"
                    title={savedIndex === index ? t('chat.image.saved') : t('chat.image.download')}
                    aria-label={savedIndex === index ? t('chat.image.saved') : t('chat.image.download')}
                    onClick={() => void saveImage(message.image as string, index)}
                  >
                    {savedIndex === index ? '✓' : <DownloadIcon />}
                  </button>
                </figure>
              )}
              </div>
            </div>
          ))}

          {((sending && answerIsHere()) || (externalBusy && !sending)) && (
            <div className={`chat-panel__message chat-panel__message--${streamingReply ? 'assistant' : 'pending'}`}>
              <img className="chat-panel__avatar" src={logo} alt="" />
              <div className="chat-panel__body">
                {/* Étape 274 (Léo : « il est mal fait », capture du bloc collé à côté de « Recherche sur internet… ») :
                    le bloc au-dessus, l'indicateur en dessous ; et pas d'indicateur pendant qu'une recherche est en
                    cours, le bloc dit déjà ce qui est cherché. */}
                <WebActivityBlock items={liveWeb} />
                {streamingReply ? (
                  renderFormattedText(streamingReply)
                ) : (
                  !liveWeb[liveWeb.length - 1]?.pending && (
                    <div className="chat-panel__thinking">
                      <span className="chat-panel__typing" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                      <span className="chat-panel__progress">
                        {progress ?? t('app.status.thinking')}
                        {/* Étape 325 : à côté de l'étape en cours (recherche, lecture d'une page…), jamais à sa place. */}
                        {elapsedMs >= ELAPSED_HINT_MS && <span className="chat-panel__elapsed"> · {formatDuration(elapsedMs)}</span>}
                      </span>
                    </div>
                  )
                )}
              </div>
            </div>
          )}
        </div>

        {error && <p className="chat-panel__error">{error}</p>}

        <Composer
          value={input}
          onChange={setInput}
          onSubmit={() => void send()}
          placeholder={t('chat.placeholder')}
          submitLabel={t('common.send')}
          busyLabel={t('chat.sending')}
          /* Étape 551 (Léo, capture « Jaris réfléchit… · 1 min 49 » sans carré : « pourquoi je peux pas couper cette
             demande ? ») : une réponse en cours pour une question posée AILLEURS (widget, téléphone) ou avant que ce
             panneau ne soit rouvert s'arrête aussi — même « Jaris réfléchit », même carré. */
          busy={sending || externalBusy}
          onStop={() => window.jaris.cancelChat()}
          extraActions={
            <>
              {/* Étape 609 : ce que la conversation affichée prend dans le contexte (dernière réponse qui a servi le modèle). */}
              <ContextGauge mode="chat" usage={[...messages].reverse().find((message) => message.context)?.context ?? null} />
              <ModelEffortPicker mode="chat" disabled={sending || externalBusy} />
            </>
          }
          attachment={attachment}
          onAttachmentChange={(next) => {
            setAttachment(next)
            if (next) setChatDocument(null)
          }}
          documentName={readingDocument ? t('composer.document.reading') : chatDocument?.name ?? null}
          onDocumentRemove={() => setChatDocument(null)}
          onPickFile={() => void pickFile()}
          onFileDrop={(file) => void dropDocument(file)}
          onError={setError}
          submitOnEnter
          inline
          addItems={menuItems}
          onMenuOpen={refreshServices}
        />
        {/* Étape 606 : tant que la conversation est vide, quatre choses que Jaris sait faire (internet, écran, rappel, image). */}
        {messages.length === 0 && !sending && !externalBusy && (
          <HomeIdeas
            onPick={setInput}
            ideas={[
              { icon: <GlobeIcon />, text: t('chat.idea.news') },
              { icon: <ScreenIcon />, text: t('chat.idea.screen') },
              { icon: <BellIcon />, text: t('chat.idea.reminder') },
              { icon: <DrawIcon />, text: t('chat.idea.draw') }
            ]}
          />
        )}
        {/* Étape 426 : comme ChatGPT, la mise en garde discrète sous le champ — seulement dans une conversation. */}
        {messages.length > 0 && <p className="chat-panel__disclaimer">{t('chat.disclaimer')}</p>}
      </div>
    </Workspace>
  )
}
