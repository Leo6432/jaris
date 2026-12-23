import { useEffect, useRef, useState } from 'react'
import { renderFormattedText } from '@/lib/formatReply'
import { playSoundCueIfEnabled } from '@/lib/soundDesign'
import { formatChatProgress } from '@/lib/formatChatProgress'
import { ELAPSED_HINT_MS, formatDuration } from '@/lib/formatCodeGenProgress'
import { useElapsedMs } from '@/lib/useElapsedMs'
import { t } from '@/lib/i18n'
import { REPLY_NOTICE_TEXT } from '../../shared/replyNotice'
import { fileToImageAttachment, findImageInDataTransfer, firstFileInDataTransfer, type ImageAttachment } from '@/lib/imageAttachment'
import { ipcErrorMessage } from '@/lib/ipcError'
import { DocumentIcon } from './icons'
import type { PickedChatDocument } from '../../shared/ipc'
import JarisOrb from './JarisOrb'
import { PilotQuestion, usePilotQuestion } from './PilotCursor'
import { VOICE_WIDGET_ORB_SIZE } from './VoiceWidget'

// Délai de disparition automatique de la réponse, volontairement confortable pour la lecture
// (300ms par mot) — voir computeReplyDismissDelayMs et l'effet plus bas. Une réponse courte reste au
// moins 5 secondes. À la demande de Léo, aucune limite haute ne coupe une réponse longue avant que son
// temps de lecture calculé soit écoulé.
const REPLY_DISMISS_MS_PER_WORD = 300
const MIN_REPLY_DISMISS_MS = 5000

/** Étape 435 : un glisser venu de l'Explorateur porte des fichiers (un texte glissé, non). */
function draggingFiles(event: React.DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

/** Exportée pour être testée directement (le vrai délai, plusieurs secondes à minutes, est trop lent à
 * attendre dans un test — voir scripts/test-chat-widget-ui.mjs, qui vérifie séparément que l'effet s'en
 * sert vraiment via de vraies attentes bornées sur le plancher de 4s, l'horloge simulée de Playwright
 * s'étant révélée instable dans cet environnement). */
export function computeReplyDismissDelayMs(reply: string): number {
  const words = reply.trim().split(/\s+/).filter(Boolean).length
  return Math.max(MIN_REPLY_DISMISS_MS, words * REPLY_DISMISS_MS_PER_WORD)
}

/**
 * Le widget quand on quitte Jaris depuis le mode Chat : une barre de texte au même endroit que le cercle
 * vocal (en haut au centre, même pilule HUD), pour poser une question écrite sans rouvrir l'application.
 *
 * Demande de Léo : "quand on se met dans chat, et on part ... ça met une barre de texte en haut au centre
 * comme le widget vocal, et on peut lui demander une question sans aller directement sur l'application" —
 * puis, en précisant : "comme pour le vocal en inactif, sauf qu'à la place d'avoir un cercle, et qui
 * écoute, ... une barre de texte pour le chat", et la réponse "comme pour le widget vocal mais à la place
 * une barre".
 *
 * La question part par le MÊME chemin que le mode Chat (`sendChatMessage`), donc elle atterrit dans la même
 * conversation : ce qui est demandé ici se retrouve dans le fil en rouvrant Jaris, et la voix continue le
 * même fil. Rien de dupliqué côté main — le widget n'est qu'une deuxième porte d'entrée sur le Chat.
 */
export default function ChatWidget({ inactive = false }: { inactive?: boolean }): JSX.Element {
  // Étape 588 : une question du pilotage en cours (pilotCursor.ts) remplace les boutons du widget.
  const pilotQuestion = usePilotQuestion()
  const [input, setInput] = useState('')
  const [question, setQuestion] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [progress, setProgress] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hovering, setHovering] = useState(false)
  // Étape 435 (Léo : « dans le widget message, pour ajouter une image ») : une image glissée sur la barre est jointe
  // au message, comme dans le Chat — même lecture et même réduction (imageAttachment.ts).
  const [attachment, setAttachment] = useState<ImageAttachment | null>(null)
  // Étape 550 (capture de Léo : un PDF glissé sur le widget était refusé) : un document lu par le main (son nom ici).
  const [chatDocument, setChatDocument] = useState<PickedChatDocument | null>(null)
  const [readingDocument, setReadingDocument] = useState(false)
  const [questionImage, setQuestionImage] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const [dropError, setDropError] = useState<string | null>(null)
  // Étape 325 : même compteur que le Chat — sans lui, « Jaris réfléchit… » paraît figé pendant une longue attente.
  const elapsedMs = useElapsedMs(sending)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const expanded = question !== null

  /**
   * La fenêtre native ne peut pas deviner qu'une question vient de partir : rien ne passe par le main quand
   * on tape dans la barre (contrairement au widget vocal, que `pipeline.on('emotion')` redimensionne tout
   * seul). C'est donc ce renderer qui lui donne sa hauteur — MESURÉE sur ce qu'il dessine vraiment, pour
   * que la fenêtre et son contenu viennent d'une seule source.
   *
   * Mesurée plutôt que fixe parce qu'une fois dépliée, cette fenêtre capte les clics sur toute sa surface
   * et reste ouverte tant qu'on ne l'a pas fermée : une hauteur taillée pour la réponse la plus longue
   * laisserait, sur une réponse courte, des centaines de pixels invisibles qui avalent les clics en haut de
   * l'écran. Le widget vocal peut s'en passer, lui se replie tout seul.
   *
   * Le nœud observé est la RACINE (barre + réponse), pas seulement la réponse : c'est la hauteur totale du
   * contenu que la fenêtre doit contenir. Il existe à chaque rendu, donc un `ref` classique suffit ici —
   * pas le cas de figure qui impose une callback ref (un nœud rendu conditionnellement).
   */
  useEffect(() => {
    const node = rootRef.current
    if (!node || inactive || !expanded) {
      window.jaris.setChatWidgetHeight(null)
      return
    }
    const report = (): void => {
      // Le BAS du contenu (et non sa seule hauteur) plus le padding du bas : le conteneur ajoute un peu de
      // marge autour (voir `.app--widget-chat`), et prendre `bottom` plutôt que `height` compte aussi ce qui
      // sépare le contenu du haut de la fenêtre sans avoir à supposer que les deux marges sont égales.
      // `document.documentElement.scrollHeight`, essayé d'abord, ne marche PAS ici : il renvoie le maximum
      // entre le contenu et la fenêtre, donc la hauteur actuelle de la fenêtre dès que le contenu est plus
      // court — exactement ce qu'on cherche à recalculer (mesuré : 400 renvoyé pour 169 de contenu réel).
      const parent = node.parentElement
      const paddingBottom = parent ? parseFloat(getComputedStyle(parent).paddingBottom) : 0
      window.jaris.setChatWidgetHeight(Math.ceil(node.getBoundingClientRect().bottom + paddingBottom))
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(node)
    return () => observer.disconnect()
  }, [expanded, inactive])

  useEffect(() => {
    if (!inactive) inputRef.current?.focus()
  }, [inactive])

  useEffect(() => {
    // Ne jamais utiliser trim() ici : un espace est déjà un caractère saisi et fait donc partie du
    // brouillon que Léo demande de protéger quand il clique ailleurs. Après l'envoi, le champ redevient
    // vide mais `expanded` reste vrai pendant la réflexion ET une fois la réponse affichée : protéger les
    // deux évite que la question disparaisse précisément pendant que Léo attend de pouvoir lire la réponse.
    // Étape 435 : une image déjà jointe est un brouillon, protégée comme le texte.
    window.jaris.setChatWidgetKeepOpen(input.length > 0 || expanded || attachment !== null || chatDocument !== null)
  }, [input, expanded, attachment, chatDocument])

  useEffect(() => {
    if (!dropError) return undefined
    const timer = setTimeout(() => setDropError(null), 3000)
    return () => clearTimeout(timer)
  }, [dropError])

  useEffect(() => {
    if (!inactive) return
    // Le prochain + doit rouvrir une simple barre, pas ressusciter l'ancienne réponse dépliée. Le texte en
    // cours de saisie est conservé comme brouillon ; seuls les éléments de réponse sont remis au repos.
    setQuestion(null)
    setReply('')
    setError(null)
    setProgress(null)
  }, [inactive])

  useEffect(() => {
    return window.jaris.onChatStreamToken((delta) => setReply((prev) => prev + delta))
  }, [])

  // Étape 542 (« Montrer à Jaris ») : la zone entourée arrive comme une image jointe ; la barre repart d'une question
  // neuve (une réponse précédente encore affichée est remise au repos), clavier prêt pour la question.
  useEffect(() => {
    return window.jaris.onShownImage?.((image) => {
      if (!image || image.target !== 'chat') return
      setQuestion(null)
      setReply('')
      setError(null)
      setProgress(null)
      setAttachment({ dataUrl: image.dataUrl, base64: image.base64, name: t('show.attachmentName') })
      inputRef.current?.focus()
    })
  }, [])

  // Même raison que dans ChatPanel : un appel d'outil peut prendre longtemps sans fragment de réponse. Les
  // journaux techniques sont transformés en état humain ; « Outil appelé » et le résultat brut ne doivent
  // jamais apparaître dans le widget.
  useEffect(() => {
    return window.jaris.onLog((message) => {
      const visible = formatChatProgress(message)
      if (visible) setProgress(visible)
    })
  }, [])

  const send = async (): Promise<void> => {
    const prompt = input.trim()
    const image = attachment
    const doc = chatDocument
    if ((!prompt && !image && !doc) || sending) return

    setError(null)
    setInput('')
    setAttachment(null)
    setChatDocument(null)
    setQuestionImage(image?.dataUrl ?? null)
    // Étape 550 : même texte que celui gardé par le main (nom du document, puis la question).
    setQuestion(doc ? `${t('chat.document.sent', { name: doc.name })} · ${prompt || t('chat.document.defaultQuestion')}` : prompt)
    setReply('')
    setProgress(null)
    setSending(true)
    void playSoundCueIfEnabled('send')

    try {
      const message = await window.jaris.sendChatMessage(prompt, image?.base64, doc?.id)
      // Étape 608 : la carte n'a que le texte — l'avertissement (réponse coupée…) y est ajouté à la fin.
      setReply(message.notice ? `${message.content}\n\n*${t(REPLY_NOTICE_TEXT[message.notice])}*` : message.content)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
      setProgress(null)
    }
  }

  /** Retour à la simple barre : la fenêtre se replie et rend l'écran à ce qu'il y avait derrière. */
  const dismiss = (): void => {
    setQuestion(null)
    setQuestionImage(null)
    setReply('')
    setError(null)
    setProgress(null)
  }

  /** Ferme la réponse ET la fenêtre : la barre retourne tout de suite au petit indicateur. */
  const close = (): void => {
    dismiss()
    window.jaris.setChatWidgetKeepOpen(false)
    window.jaris.collapseChatWidget()
  }

  /**
   * Étape 346 : une fois la réponse affichée, le champ (et son écoute d'Échap) n'existe plus — Échap ne faisait plus
   * rien, et une erreur restait ouverte sans aucun moyen de la fermer au clavier. Écouté ici pour toute la fenêtre.
   */
  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded])

  /**
   * Léo : "quand on envoie un message dans le widget chat, ça réponse doit disparaitre après, ça doit
   * varier selon la longueur de la réponse" — la réponse se referme donc TOUTE SEULE après un délai de
   * lecture, plus long pour un texte plus long, plutôt que de rester ouverte indéfiniment.
   *
   * Ne se déclenche QUE sur une réponse reçue avec succès (`!sending`, `!error`) : un message d'erreur reste
   * affiché jusqu'à une action explicite, il n'y a rien à "laisser le temps de lire" dans un texte d'échec
   * qui appelle plutôt une action de la part de Léo. Suspendu tant que la souris survole le widget ou qu'un
   * brouillon est en cours de saisie : le but même de ce délai est de laisser le temps de lire, le couper
   * pendant que Léo est justement en train de lire ou de composer une suite serait contre-productif.
   */
  useEffect(() => {
    if (inactive || sending || error || !reply || hovering || input.length > 0) return
    // Le repli doit arriver APRÈS le délai de lecture, jamais dès la fin de génération. close() relâche d'abord la
    // protection : `expanded` est encore vrai dans ce rendu et le main refuserait sinon de remettre la fenêtre en
    // mode inactif.
    const timer = setTimeout(close, computeReplyDismissDelayMs(reply))
    return () => clearTimeout(timer)
  }, [inactive, sending, error, reply, hovering, input])

  /** Dépôt d'un fichier sur la barre : une image est jointe, autre chose est refusé avec la raison. */
  const drop = (event: React.DragEvent): void => {
    if (!draggingFiles(event)) return
    event.preventDefault()
    setDropping(false)
    if (expanded) return
    const file = findImageInDataTransfer(event.dataTransfer.items)
    if (!file) {
      // Étape 550 : un PDF, un Word ou un texte — lu par le main depuis ses octets, avec la vraie raison d'un refus.
      const other = firstFileInDataTransfer(event.dataTransfer.items)
      if (!other) {
        setDropError(t('widget.chat.dropNotImage'))
        return
      }
      setDropError(null)
      setReadingDocument(true)
      other
        .arrayBuffer()
        .then((bytes) => window.jaris.readChatDocument(other.name, bytes))
        .then((picked) => {
          setChatDocument(picked)
          setAttachment(null)
          inputRef.current?.focus()
        })
        .catch((err) => setDropError(ipcErrorMessage(err)))
        .finally(() => setReadingDocument(false))
      return
    }
    fileToImageAttachment(file, file.name)
      .then((image) => {
        setAttachment(image)
        setChatDocument(null)
        setDropError(null)
        inputRef.current?.focus()
      })
      .catch((err) => setDropError(err instanceof Error ? err.message : String(err)))
  }

  if (inactive) {
    // Étape 338 : un clic ramène Jaris, comme le petit orbe du mode vocal ; seule la touche « + » ouvre la barre de
    // saisie. L'étape 325 avait fait ouvrir la barre au clic : on ne pouvait alors plus revenir à l'application.
    return (
      <button
        className="chat-widget__idle"
        type="button"
        title={t('widget.chat.idle.title')}
        aria-label={t('widget.chat.idle')}
        onClick={() => window.jaris.openSettings()}
        // Étape 435 : une image glissée sur le petit indicateur ouvre la barre pour être déposée dedans.
        onDragEnter={(event) => {
          if (!draggingFiles(event)) return
          event.preventDefault()
          window.jaris.openChatWidgetForDrop()
        }}
        onDragOver={(event) => {
          if (draggingFiles(event)) event.preventDefault()
        }}
      >
        <ChatIcon />
      </button>
    )
  }

  return (
    <div
      className={`chat-widget${expanded ? ' chat-widget--expanded' : ''}`}
      ref={rootRef}
      onMouseEnter={() => {
        setHovering(true)
        window.jaris.armChatWidgetPointer()
      }}
      onMouseLeave={() => {
        setHovering(false)
        window.jaris.collapseChatWidget()
      }}
      onDragEnter={(event) => {
        if (!draggingFiles(event) || expanded) return
        event.preventDefault()
        setDropping(true)
        window.jaris.armChatWidgetPointer()
      }}
      onDragOver={(event) => {
        if (!draggingFiles(event)) return
        event.preventDefault()
        if (!expanded) setDropping(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={drop}
    >
      {!expanded && (
        <form
          className={`chat-widget__bar${dropping ? ' chat-widget__bar--drop' : ''}`}
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          {/* Étape 432 : la même capsule que le widget vocal (noire en sombre, blanche en clair), l'orbe à gauche. */}
          <JarisOrb emotion="idle" size={VOICE_WIDGET_ORB_SIZE} />
          {attachment && (
            <span className="chat-widget__thumb">
              <img src={attachment.dataUrl} alt={t('composer.attachment.preview')} />
              <button
                type="button"
                className="chat-widget__thumb-remove"
                onClick={() => setAttachment(null)}
                title={t('composer.attachment.remove')}
                aria-label={t('composer.attachment.remove')}
              >
                ✕
              </button>
            </span>
          )}
          {chatDocument && (
            <span className="chat-widget__thumb chat-widget__thumb--document" title={chatDocument.name}>
              <DocumentIcon />
              <button
                type="button"
                className="chat-widget__thumb-remove"
                onClick={() => setChatDocument(null)}
                title={t('composer.document.remove')}
                aria-label={t('composer.document.remove')}
              >
                ✕
              </button>
            </span>
          )}
          {/* Pendant le glisser, la barre devient la zone où déposer (cadre en pointillés) ; un refus dit pourquoi. */}
          {(dropping || dropError || readingDocument) && (
            <span className={`chat-widget__drop${dropError ? ' chat-widget__drop--error' : ''}`} role="status">
              {dropError ?? (readingDocument && !dropping ? t('composer.document.reading') : t('widget.chat.dropHere'))}
            </span>
          )}
          <input
            ref={inputRef}
            className="chat-widget__input"
            type="text"
            value={input}
            placeholder={
              chatDocument ? t('widget.chat.placeholderDocument', { name: chatDocument.name }) : attachment ? t('widget.chat.placeholderImage') : t('widget.chat.placeholder')
            }
            aria-label={t('widget.chat.label')}
            disabled={sending}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              // Échap referme la réponse sans avoir à viser un bouton — le geste attendu pour une fenêtre
              // qui flotte par-dessus tout le reste.
              if (event.key === 'Escape') dismiss()
            }}
          />
          <button className="chat-widget__send" type="submit" disabled={sending || (!input.trim() && !attachment && !chatDocument)} title={t('common.send')}>
            <SendIcon />
          </button>
        </form>
      )}

      {expanded && (
        <div className="chat-widget__answer">
          <div className="chat-widget__head">
            <JarisOrb emotion={error ? 'surprised' : sending ? 'thinking' : 'happy'} size={VOICE_WIDGET_ORB_SIZE} />
            <span className="chat-widget__name">Jaris</span>
          </div>
          {questionImage && <img className="chat-widget__question-image" src={questionImage} alt={t('composer.attachment.preview')} />}
          {question && <p className="chat-widget__question">{t('common.quoted', { text: question })}</p>}
          {error ? (
            <p className="chat-widget__error">{error}</p>
          ) : (
            <div className="chat-widget__reply">
              {reply ? (
                renderFormattedText(reply)
              ) : (
                <>
                  {progress ?? t('app.status.thinking')}
                  {elapsedMs >= ELAPSED_HINT_MS && <span className="chat-widget__elapsed"> · {formatDuration(elapsedMs)}</span>}
                </>
              )}
            </div>
          )}
          {/* Étape 588 : la question « Oui / Non » du pilotage, dans le widget lui-même et SEULE (Léo : « il n'y a que la
              demande ») — « Arrêter » et « Ouvrir le Chat » reviennent une fois répondu. */}
          <PilotQuestion confirm={pilotQuestion} />
          {!pilotQuestion && <div className="chat-widget__actions">
            {/* Étape 551 : comme dans le Chat, une réponse en cours s'arrête d'ici, sans ouvrir la grande fenêtre. */}
            {sending && (
              <button className="chat-widget__action chat-widget__action--stop" onClick={() => window.jaris.cancelChat()}>
                {t('common.stop')}
              </button>
            )}
            <button className="chat-widget__action" onClick={() => window.jaris.openSettings()}>
              {t('widget.chat.open')}
            </button>
          </div>}
        </div>
      )}
    </div>
  )
}

function ChatIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" focusable="false">
      <path d="M5 5.5h14v9H10l-4 3v-3H5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M8.5 9h7M8.5 12h4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/** Même famille que l'icône de pièce jointe du composeur : un SVG inline qui hérite de `currentColor`. */
function SendIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path
        d="M4 12h13M12 6l6 6-6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
