import { useEffect, useRef, useState } from 'react'
import { useReportActivity } from '@/lib/useReportActivity'
import Composer from '@/components/Composer'
import Workspace from '@/components/Workspace'
import { formatDuration } from '@/lib/formatCodeGenProgress'
import { formatRecentDate } from '@/lib/formatRecentDate'
import { mediaRatio, mediaRatioStyle } from '@/lib/mediaRatio'
import { playSoundCueIfEnabled } from '@/lib/soundDesign'
import { imageStepFromLog } from '../../shared/imageGallery'
import type { GeneratedImageSummary, ImageStudioStatus } from '../../shared/ipc'
import { DownloadIcon } from './icons'
import type { ImageAttachment } from '@/lib/imageAttachment'
import { fileToImageAttachment, findImageInDataTransfer, pickedFileToImageAttachment } from '@/lib/imageAttachment'
import ImageFormatPicker from './ImageFormatPicker'
import { t } from '@/lib/i18n'
import { ipcErrorMessage } from '@/lib/ipcError'
import { readSaved, writeSaved } from '@/lib/savedSetting'
import { IMAGE_LICENSE, IMAGE_MODEL, imageFormatSpec, isImageFormat, imageQualityLabel, type ImageFormat, type ImageQuality } from '../../shared/imageModel'
import VideoQualityPicker from './VideoQualityPicker'

/** Nombre d'images montrées en vignettes sur l'accueil du mode Image (chacune voyage en entier par l'IPC). */
const GALLERY_SIZE = 8
const QUALITY_KEY = 'jaris.imageQuality'
const FORMAT_KEY = 'jaris.imageFormat'

/** Étape 577 : les versions d'une image qu'on modifie (Annuler / Rétablir, comme Gemini). */
interface EditChain {
  files: string[]
  index: number
}

/**
 * Niveau de départ (étape 494, comme la qualité du mode Vidéo) : le dernier choisi si cette machine le propose encore,
 * sinon le plus fidèle déjà téléchargé, sinon le plus fidèle que la machine peut faire tourner.
 */
function initialQuality(status: ImageStudioStatus): ImageQuality | null {
  const saved = status.qualities.find((q) => q.id === readSaved(QUALITY_KEY))
  if (saved) return saved.id
  const installed = status.qualities.filter((q) => q.installed)
  return (installed[installed.length - 1] ?? status.qualities[status.qualities.length - 1])?.id ?? null
}

/**
 * Mode Image (étape 200, Léo : « enlève Montage, on le remplace par Image comme ChatGPT »). Même présentation
 * que le Chat et le Code — liste à gauche, image au centre, champ en bas. Le dessin lui-même est celui de l'étape 173,
 * en local : rien n'est envoyé sur internet.
 *
 * Étape 577 (Léo, captures de Gemini : « améliore le design d'image un peu comme Gemini ») : FLUX 3 Image Klein sait
 * dessiner ET modifier. Sans image ouverte, une grande carte « Commence avec une idée ou une photo » (un clic ou un
 * glisser y pose une photo de départ) ; pendant le dessin, la carte prend les proportions du format et se remplit de
 * points qui ondulent ; une image ouverte se modifie par le champ (« Décris ta modification »), avec Annuler/Rétablir
 * entre ses versions. Les couleurs restent celles de Jaris (règle : la capture donne la forme, jamais les couleurs).
 */
export default function ImagePanel(): JSX.Element {
  const [status, setStatus] = useState<ImageStudioStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  const [quality, setQuality] = useState<ImageQuality | null>(null)
  const [format, setFormat] = useState<ImageFormat>(() => {
    const saved = readSaved(FORMAT_KEY)
    return isImageFormat(saved) ? saved : 'square'
  })
  const [prompt, setPrompt] = useState('')
  /** Étape 577 : la photo de départ, posée par le « + », la carte, un collage ou un glisser. */
  const [attachment, setAttachment] = useState<ImageAttachment | null>(null)
  const [chain, setChain] = useState<EditChain | null>(null)
  /** Pendant le dessin : modifier l'image ouverte, ou en créer une ? (le titre et les proportions de l'attente). */
  const [pendingEdit, setPendingEdit] = useState<{ editing: boolean; ratio: number } | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [generating, setGenerating] = useState(false)
  useReportActivity('image', generating ? 'thinking' : null)
  const [logLine, setLogLine] = useState<string | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [images, setImages] = useState<GeneratedImageSummary[]>([])
  const [selected, setSelected] = useState<GeneratedImageSummary | null>(null)
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null)
  // Proportions de l'image affichée (étape 271), rangées AVEC l'adresse qu'elles décrivent. Les effacer dans un
  // useEffect à chaque nouvelle image perdait la course quand l'image était déjà en mémoire : son chargement
  // arrivait avant l'effet, qui effaçait alors la bonne valeur, et l'image restait à sa taille d'origine.
  const [loadedRatio, setLoadedRatio] = useState<{ url: string; ratio: number | null } | null>(null)
  const ratio = loadedRatio && loadedRatio.url === selectedUrl ? loadedRatio.ratio : null
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  /** Étape 291 : la demande en cours, rappelée au centre pendant le dessin (le champ est vidé dès l'envoi). */
  const [pendingPrompt, setPendingPrompt] = useState('')
  /** Un dessin arrêté : dit en une ligne discrète au-dessus du champ, plus dans un bandeau. */
  const [stoppedAfterMs, setStoppedAfterMs] = useState<number | null>(null)
  const stoppedRef = useRef(false)

  const refreshImages = async (): Promise<GeneratedImageSummary[]> => {
    const list = await window.jaris.listGeneratedImages()
    setImages(list)
    return list
  }

  const refreshStatus = async (): Promise<ImageStudioStatus> => {
    const next = await window.jaris.getImageStudioStatus()
    setStatus(next)
    setQuality((current) => (current && next.qualities.some((q) => q.id === current) ? current : initialQuality(next)))
    return next
  }

  const loadStatus = (): void => {
    setStatusError(null)
    refreshStatus().catch((err: unknown) => setStatusError(ipcErrorMessage(err)))
  }
  // Une galerie illisible le dit (vrai message), au lieu de rester vide en silence.
  const loadImages = (): void => {
    refreshImages().catch((err: unknown) => setError(ipcErrorMessage(err)))
  }

  useEffect(() => {
    loadStatus()
    loadImages()
  }, [])
  useEffect(() => window.jaris.onImageStudioLog(setLogLine), [])
  // Image créée depuis le téléphone : elle apparaît aussi ici sans avoir à rouvrir le mode.
  useEffect(() => window.jaris.onStudioGalleryChanged?.(loadImages), [])

  useEffect(() => {
    if (!generating) return
    const startedAt = Date.now()
    setElapsedMs(0)
    const timer = setInterval(() => setElapsedMs(Date.now() - startedAt), 1000)
    return () => clearInterval(timer)
  }, [generating])

  const ready = status !== null && status.supported && status.capable && status.installed

  // Vignettes de l'accueil : seulement les plus récentes, pas encore chargées, et seulement quand la galerie est
  // réellement affichée (pas derrière l'écran d'installation : chaque image voyage en entier par l'IPC).
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    for (const image of images.slice(0, GALLERY_SIZE)) {
      if (thumbnails[image.fileName]) continue
      void window.jaris.readGeneratedImage(image.fileName).then((url) => {
        if (!cancelled && url) setThumbnails((prev) => ({ ...prev, [image.fileName]: url }))
      })
    }
    return () => {
      cancelled = true
    }
    // `thumbnails` volontairement absent : il ne fait que grossir, relancer la boucle ne chargerait rien de neuf.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images, ready])

  useEffect(() => {
    setSelectedUrl(null)
    if (!selected) return
    let cancelled = false
    void window.jaris.readGeneratedImage(selected.fileName).then((url) => {
      if (cancelled) return
      if (url) setSelectedUrl(url)
      else setError(t('image.missing'))
    })
    return () => {
      cancelled = true
    }
  }, [selected])

  /** L'arrêt et l'erreur décrivent UNE image : effacés dès qu'on en change (leçon de l'étape 102). */
  const clearFeedback = (): void => {
    setStoppedAfterMs(null)
    setError(null)
    setSaved(false)
    setLogLine(null)
  }

  const install = async (level: ImageQuality): Promise<void> => {
    setError(null)
    setInstalling(true)
    setLogLine(null)
    try {
      await window.jaris.installImageStudio(level)
      await refreshStatus()
      void playSoundCueIfEnabled('success')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setInstalling(false)
    }
  }

  /** L'image ouverte, en base64 (sans le préfixe), pour la modifier. */
  const selectedBase64 = selectedUrl ? selectedUrl.slice(selectedUrl.indexOf(',') + 1) : null
  const editing = selected !== null

  const generate = async (): Promise<void> => {
    const text = prompt.trim()
    if (generating || installing || !quality) return
    // Une photo seule ne dit pas quoi en faire : on le demande, la photo reste jointe.
    if (!text) {
      if (attachment) setError(t('image.needPromptWithImage'))
      return
    }
    clearFeedback()
    if (!status?.qualities.find((q) => q.id === quality)?.installed) {
      setError(t('image.qualityMissing', { quality: imageQualityLabel(quality) }))
      return
    }
    // Étape 577 : une image ouverte se MODIFIE (elle part en image de départ) ; sinon la photo jointe, s'il y en a une.
    const editingNow = editing && selectedBase64 !== null
    if (editing && !editingNow) return
    const reference = editingNow ? selectedBase64 : (attachment?.base64 ?? null)
    const keptAttachment = attachment
    const keptSelected = selected
    const keptChain = chain
    const spec = imageFormatSpec(format)
    setPendingEdit({ editing: reference !== null, ratio: reference !== null ? (editingNow ? (ratio ?? 1) : 1) : spec.width / spec.height })
    // Comme ChatGPT : le champ se vide dès l'envoi, la demande est rappelée au-dessus de l'image en cours.
    setPendingPrompt(text)
    setPrompt('')
    setAttachment(null)
    setSelected(null)
    setGenerating(true)
    stoppedRef.current = false
    const startedAt = Date.now()
    try {
      const image = await window.jaris.generateStudioImage(text, quality, { format, ...(reference ? { reference } : {}) })
      // La fin se voit : l'image prend la place du cadre d'attente (plus de bandeau « Terminé en… »), et un bip.
      setSelected(image)
      // Une modification s'ajoute aux versions de l'image (et efface celles qu'on avait annulées) ; un nouveau dessin
      // commence une nouvelle suite.
      setChain(
        editingNow && keptChain
          ? { files: [...keptChain.files.slice(0, keptChain.index + 1), image.fileName], index: keptChain.index + 1 }
          : { files: [image.fileName], index: 0 }
      )
      void playSoundCueIfEnabled('success')
      void refreshImages()
    } catch (err) {
      // Rien n'est perdu : la demande, sa photo de départ ou l'image qu'on modifiait reviennent telles quelles.
      setPrompt(text)
      setAttachment(keptAttachment)
      setSelected(keptSelected)
      if (stoppedRef.current) {
        setStoppedAfterMs(Date.now() - startedAt)
      } else {
        setError(err instanceof Error ? err.message : String(err))
        void playSoundCueIfEnabled('error')
      }
    } finally {
      setGenerating(false)
      setPendingEdit(null)
      setLogLine(null)
    }
  }

  const chooseQuality = (value: ImageQuality): void => {
    setQuality(value)
    setError(null)
    writeSaved(QUALITY_KEY, value)
  }

  const chooseFormat = (value: ImageFormat): void => {
    setFormat(value)
    writeSaved(FORMAT_KEY, value)
  }

  const stop = (): void => {
    stoppedRef.current = true
    window.jaris.cancelStudioImage()
  }

  const open = (fileName: string): void => {
    clearFeedback()
    setAttachment(null)
    setSelected(images.find((image) => image.fileName === fileName) ?? null)
    setChain({ files: [fileName], index: 0 })
  }

  /** Annuler / Rétablir : passer d'une version de l'image à l'autre (aucune n'est effacée). */
  const goToVersion = (index: number): void => {
    if (!chain || index < 0 || index >= chain.files.length) return
    const image = images.find((i) => i.fileName === chain.files[index])
    if (!image) return
    clearFeedback()
    setSelected(image)
    setChain({ ...chain, index })
  }

  const remove = async (fileName: string): Promise<void> => {
    setError(null)
    try {
      await window.jaris.deleteGeneratedImage(fileName)
      setThumbnails((prev) => {
        const next = { ...prev }
        delete next[fileName]
        return next
      })
      await refreshImages()
      // Une version effacée sort aussi de la suite Annuler/Rétablir (un état qui décrit l'image affichée est effacé
      // par tous les chemins qui la changent).
      setChain((prev) => {
        if (!prev || !prev.files.includes(fileName)) return prev
        const files = prev.files.filter((f) => f !== fileName)
        return files.length ? { files, index: Math.min(prev.index, files.length - 1) } : null
      })
      if (selected?.fileName === fileName) startOver()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const save = async (): Promise<void> => {
    if (!selectedUrl) return
    setSaved(false)
    const result = await window.jaris.saveGeneratedImage(selectedUrl)
    if (result.error) setError(result.error)
    else if (result.saved) setSaved(true)
  }

  const startOver = (): void => {
    setSelected(null)
    setChain(null)
    clearFeedback()
  }

  /** La carte de l'accueil : un clic ouvre le sélecteur natif, un glisser y dépose une photo. */
  const pickPhoto = async (): Promise<void> => {
    try {
      const picked = await window.jaris.pickImageFile()
      if (picked) setAttachment(await pickedFileToImageAttachment(picked))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const dropPhoto = async (event: React.DragEvent): Promise<void> => {
    event.preventDefault()
    setDragOver(false)
    const file = findImageInDataTransfer(event.dataTransfer.items)
    if (!file) return
    try {
      setAttachment(await fileToImageAttachment(file, file.name))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (!status) {
    // Lecture de l'état impossible : le vrai message et « Réessayer », jamais un écran vide pour toujours.
    if (!statusError) return <div className="image-panel image-panel--loading" />
    return (
      <div className="image-panel image-install">
        <div className="image-install__card">
          <h2>{t('app.mode.image')}</h2>
          <p className="code-panel__error" role="alert">
            {statusError}
          </p>
          <button className="image-install__button" onClick={loadStatus}>
            {t('common.retry')}
          </button>
        </div>
      </div>
    )
  }

  const current = status.qualities.find((q) => q.id === quality) ?? null

  if (!ready) {
    return (
      <div className="image-panel image-install">
        <div className="image-install__card">
          <h2>{t('image.install.title')}</h2>
          {!status.supported ? (
            <p className="code-panel__error">{t('image.install.windowsOnly')}</p>
          ) : !status.capable ? (
            <p className="code-panel__error">{t('image.install.notCapable', { reason: status.reason ?? '' })}</p>
          ) : installing ? (
            <div className="options-menu__progress">
              <div className="options-menu__progress-label">{logLine ?? t('media.preparingDownload')}</div>
              <div className="options-menu__progress-sub">
                <span>{t('media.keepOpen')}</span>
              </div>
            </div>
          ) : (
            <>
              <p className="image-install__lead">{t('image.install.missing', { size: current?.downloadLabel ?? '' })}</p>
              {/* Étape 494 : le niveau se choisit AVANT de télécharger — seuls ceux possibles sur ce PC. */}
              {current && (
                <div className="video-install__quality">
                  <span>{t('video.quality')}</span>
                  <VideoQualityPicker qualities={status.qualities} value={current.id} onChange={chooseQuality} name={t('image.quality.name')} />
                </div>
              )}
              <button className="image-install__button" onClick={() => current && void install(current.id)}>
                {t('image.install.button', { quality: current?.label ?? '' })}
              </button>
              {/* Étape 577 : la licence se lit AVANT de télécharger le modèle. */}
              <LicenseNote />
            </>
          )}
          {error && <p className="code-panel__error">{error}</p>}
        </div>
      </div>
    )
  }

  const step = logLine ? imageStepFromLog(logLine) : null
  const gallery = images.slice(0, GALLERY_SIZE)
  const home = !selected && !generating && !installing

  return (
    <Workspace
      searchMode="image"
      newLabel={t('image.new')}
      label={t('app.mode.image')}
      onNew={startOver}
      items={images.map((image) => ({ id: image.fileName, title: image.label, meta: formatRecentDate(image.timestamp) }))}
      activeId={selected?.fileName ?? null}
      onSelect={open}
      onDelete={(fileName) => void remove(fileName)}
      emptyLabel={t('image.listEmpty')}
    >
      <div className="code-panel image-panel image-studio">
        {home && (
          <div className="image-studio__home">
            {/* Étape 577 : la grande carte de Gemini — une idée (le champ) ou une photo (un clic, un glisser). */}
            <div
              className={`image-studio__hero${dragOver ? ' image-studio__hero--drag' : ''}${attachment ? ' image-studio__hero--photo' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => void dropPhoto(e)}
            >
              {attachment ? (
                <>
                  <img className="image-studio__hero-photo" src={attachment.dataUrl} alt={attachment.name || t('image.photo.alt')} />
                  <button type="button" className="image-studio__hero-remove" onClick={() => setAttachment(null)} title={t('image.photo.remove')} aria-label={t('image.photo.remove')}>
                    <CloseIcon />
                  </button>
                  <p className="image-studio__hero-caption">{t('image.photo.hint')}</p>
                </>
              ) : (
                <button type="button" className="image-studio__hero-start" onClick={() => void pickPhoto()}>
                  <span className="image-studio__hero-icon" aria-hidden="true">
                    <SparkPhotoIcon />
                  </span>
                  <strong className="image-studio__hero-title">{t('image.hero.title')}</strong>
                  <span className="image-studio__hero-sub">{t('image.hero.sub')}</span>
                </button>
              )}
            </div>
            {gallery.length > 0 && (
              <section className="image-panel__recent image-studio__recent">
                <h2 className="image-panel__recent-title">{t('image.recent')}</h2>
                <ul className="image-panel__gallery" aria-label={t('image.recent.label')}>
                  {gallery.map((image) => (
                    <li key={image.fileName}>
                      <button className="image-panel__thumb" onClick={() => open(image.fileName)} title={image.label}>
                        {thumbnails[image.fileName] ? <img src={thumbnails[image.fileName]} alt={image.label} /> : <span className="image-panel__thumb-empty" />}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {selected && !generating && (
          <div className="code-panel__result image-panel__result">
            <div className="code-panel__result-actions image-studio__toolbar">
              <button type="button" className="image-studio__tool" onClick={startOver} title={t('image.back')} aria-label={t('image.back')}>
                <BackIcon />
              </button>
              <span className="image-studio__toolbar-gap" />
              {chain && chain.files.length > 1 && (
                <>
                  <button type="button" className="image-studio__tool" onClick={() => goToVersion(chain.index - 1)} disabled={chain.index === 0} title={t('image.undo')} aria-label={t('image.undo')}>
                    <UndoIcon />
                  </button>
                  <span className="image-studio__version">{t('image.version', { index: chain.index + 1, total: chain.files.length })}</span>
                  <button
                    type="button"
                    className="image-studio__tool"
                    onClick={() => goToVersion(chain.index + 1)}
                    disabled={chain.index >= chain.files.length - 1}
                    title={t('image.redo')}
                    aria-label={t('image.redo')}
                  >
                    <UndoIcon redo />
                  </button>
                </>
              )}
              <button className="image-panel__save image-studio__save" onClick={() => void save()} disabled={!selectedUrl} title={t('image.save.title')}>
                <DownloadIcon /> {saved ? t('media.saved') : t('media.save')}
              </button>
              <button className="image-studio__text-tool" onClick={() => void window.jaris.openGeneratedImages(selected.fileName)} title={t('image.reveal')}>
                {t('common.openFolder')}
              </button>
            </div>
            <div className="image-panel__stage">
              <figure className="image-panel__figure">
                {selectedUrl && (
                  <img
                    className="image-panel__image"
                    src={selectedUrl}
                    alt={selected.label}
                    style={mediaRatioStyle(ratio)}
                    onLoad={(e) => setLoadedRatio({ url: selectedUrl, ratio: mediaRatio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight) })}
                  />
                )}
              </figure>
            </div>
          </div>
        )}

        {/* Étape 577 : l'attente dans une carte aux proportions de l'image à venir, remplie de points qui ondulent. */}
        {generating && (
          <ImagePending
            title={t(pendingEdit?.editing ? 'image.editing' : 'image.creating')}
            prompt={pendingPrompt}
            ratio={pendingEdit?.ratio ?? 1}
            detail={step ? t('media.step', { step: step.step, total: step.total }) : logLine}
            fraction={step ? step.step / step.total : null}
            elapsedMs={elapsedMs}
          />
        )}

        {/* Étape 494 : un autre niveau se télécharge depuis son bouton ; l'avancement s'affiche ici. */}
        {installing && (
          <ImagePending title={t('image.downloadingQuality', { quality: current?.label ?? '' })} ratio={1} detail={logLine ?? t('media.preparingDownload')} />
        )}

        {!generating && stoppedAfterMs !== null && <p className="media-note">{t('image.stoppedAfter', { duration: formatDuration(stoppedAfterMs) })}</p>}

        {error && <p className="code-panel__error">{error}</p>}

        <Composer
          value={prompt}
          onChange={setPrompt}
          onSubmit={() => void generate()}
          placeholder={t(editing ? 'image.editPlaceholder' : 'image.placeholder')}
          submitLabel={t(editing ? 'image.editSubmit' : 'image.submit')}
          busyLabel={t('image.busy')}
          busy={generating || installing}
          onStop={generating ? stop : undefined}
          attachment={editing ? null : attachment}
          onAttachmentChange={setAttachment}
          onError={setError}
          // Une image ouverte se modifie elle-même : pas de seconde photo de départ à joindre.
          imagesAllowed={!editing}
          rows={2}
          inline
          extraActions={
            <>
              {/* Une modification garde les proportions de l'image : le format ne sert qu'à un nouveau dessin. */}
              {!editing && <ImageFormatPicker value={format} onChange={chooseFormat} disabled={generating || installing} />}
              {current && (
                <VideoQualityPicker
                  qualities={status.qualities}
                  value={current.id}
                  onChange={chooseQuality}
                  onDownload={(level) => void install(level)}
                  disabled={generating || installing}
                  name={t('image.quality.name')}
                />
              )}
            </>
          }
        />
        <LicenseNote />
      </div>
    </Workspace>
  )
}

/**
 * Étape 577 : la mention de la licence FLUX Kommunity (Black Forest Labs), sous le champ — discrète, mais toujours là,
 * avec le texte exact demandé par la licence au survol et le lien vers elle.
 */
function LicenseNote(): JSX.Element {
  return (
    <p className="image-studio__license" title={IMAGE_LICENSE.notice}>
      {t('image.license', { model: IMAGE_MODEL })}{' '}
      <a href={IMAGE_LICENSE.url} target="_blank" rel="noreferrer">
        {IMAGE_LICENSE.name}
      </a>
    </p>
  )
}

interface PendingProps {
  title: string
  prompt?: string
  ratio: number
  detail?: string | null
  fraction?: number | null
  elapsedMs?: number
}

/**
 * Étape 577 : l'attente façon Gemini — une carte aux proportions de l'image à venir, couverte d'une trame de points aux
 * couleurs de l'orbe qui ondule lentement (rien d'autre ne bouge : `prefers-reduced-motion` l'arrête).
 */
function ImagePending({ title, prompt, ratio, detail, fraction, elapsedMs }: PendingProps): JSX.Element {
  const meta = [detail, elapsedMs !== undefined ? formatDuration(elapsedMs) : null].filter(Boolean).join(' · ')
  return (
    <div className="media-pending image-studio__pending" role="status" aria-live="polite">
      <p className="image-studio__pending-title">
        <span className="image-studio__pending-dots" aria-hidden="true" />
        {title}
      </p>
      <div className="image-studio__pending-frame" style={{ '--pending-ratio': ratio } as React.CSSProperties}>
        <span className="image-studio__halftone" aria-hidden="true" />
        {fraction !== undefined && fraction !== null && (
          <div className="media-pending__bar">
            <div className="media-pending__bar-fill" style={{ width: `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%` }} />
          </div>
        )}
      </div>
      {prompt && <p className="media-pending__prompt">{prompt}</p>}
      {meta && <p className="image-studio__pending-meta">{meta}</p>}
    </div>
  )
}

function SparkPhotoIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="14" height="14" rx="3" />
      <path d="M3 15l4-4 4 4 2-2 4 4" />
      <path d="M19 2.5v5M16.5 5h5" />
    </svg>
  )
}

function CloseIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

function BackIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  )
}

function UndoIcon({ redo = false }: { redo?: boolean }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={redo ? { transform: 'scaleX(-1)' } : undefined}
    >
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 010 11H11" />
    </svg>
  )
}
