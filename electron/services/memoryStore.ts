import { mkdir, readFile, readdir, rm, stat } from 'fs/promises'
import { join } from 'path'
import type { MemoryGraph, MemoryGraphLink } from '../../shared/ipc'
import { readFileWithRetries, writeFileAtomic } from './atomicFile'
import { getDataRoot } from './dataLocation'
import { MEMORY_TITLES_MAX } from './systemPrompt'
import { searchNotes, type Note } from './noteSearch'
import { t } from '../../shared/i18n'

const memoryDir = join(getDataRoot(), 'memory')

/** Noms que Windows refuse pour un fichier, quelle que soit l'extension (« Con.md » ne peut pas être créé). */
const RESERVED_WINDOWS_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * Le nom de fichier d'une note, toujours le même pour un même titre (relancer la fonction sur son résultat ne le
 * change plus). Étape 328 : avant, les blancs étaient retirés AVANT les caractères interdits et la coupe à 80 : un titre
 * comme « "  Vacances » ou un titre long coupé juste après une espace donnait un fichier dont le nom commence ou finit
 * par une espace. Relu depuis le dossier, ce nom ne retombait plus sur le même fichier, et l'écran du Cerveau
 * plantait sur une note introuvable.
 */
function sanitizeTitle(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .trim()
    .slice(0, 80)
    .replace(/[\s.]+$/, '')
  if (!cleaned) return 'note'
  return RESERVED_WINDOWS_NAMES.test(cleaned) ? `${cleaned}_` : cleaned
}

function notePath(title: string): string {
  return join(memoryDir, `${sanitizeTitle(title)}.md`)
}

export async function ensureMemoryDir(): Promise<void> {
  await mkdir(memoryDir, { recursive: true })
}

export function getMemoryDir(): string {
  return memoryDir
}

/**
 * Titres des notes existantes, pour donner à Jaris un aperçu de sa mémoire sans en charger tout le contenu. Étape 606 :
 * quand il y en a trop pour les consignes (MEMORY_TITLES_MAX, systemPrompt.ts), les plus récentes d'abord — ce sont
 * elles que le modèle voit, les autres se retrouvent par leur contenu (recallNote).
 */
export async function listMemoryTitles(): Promise<string[]> {
  await ensureMemoryDir()
  const titles = (await readdir(memoryDir)).filter((file) => file.endsWith('.md')).map((file) => file.replace(/\.md$/, ''))
  if (titles.length <= MEMORY_TITLES_MAX) return titles
  const dated = await Promise.all(
    titles.map(async (title) => ({ title, at: await stat(listedNotePath(title)).then((s) => s.mtimeMs, () => 0) }))
  )
  return dated.sort((a, b) => b.at - a.at).map((note) => note.title)
}

/**
 * Crée ou complète une note markdown. Les liens vers d'autres notes s'écrivent en [[Titre]].
 *
 * Étape 47 (partie 2) : `replace` sert une CORRECTION explicite ("mon adresse a changé", "en fait c'est...")
 * — sans ça, rememberNote ajoutait TOUJOURS un nouvel horodatage à la suite de l'existant, donc une note
 * "corrigée" contenait quand même encore l'ancienne valeur juste au-dessus de la nouvelle : recallNote (et
 * donc le modèle, qui relit la note entière) ne pouvait jamais savoir laquelle des deux était encore valable.
 * `replace: true` réécrit le fichier avec UNIQUEMENT le fait actuel, sans trace de l'ancien. Par défaut
 * (`replace` absent/false), le comportement d'origine est inchangé : une info vraiment nouvelle s'ajoute à la
 * suite de la précédente, jamais à sa place.
 */
/**
 * Une modification à la fois PAR NOTE (relecture puis écriture). Relecture croisée : deux ajouts simultanés à la même
 * note (l'outil « remember » et la mémoire automatique de fin d'échange, par exemple) relisaient tous les deux l'ancien
 * contenu, et le second écrit effaçait le premier.
 */
const noteChains = new Map<string, Promise<unknown>>()
function exclusiveNote<T>(path: string, task: () => Promise<T>): Promise<T> {
  // Windows ne distingue pas « Vacances.md » de « vacances.md » : la même note, la même file.
  const key = path.toLowerCase()
  const run = (noteChains.get(key) ?? Promise.resolve()).then(task, task)
  const settled = run.catch(() => undefined)
  noteChains.set(key, settled)
  void settled.then(() => {
    if (noteChains.get(key) === settled) noteChains.delete(key)
  })
  return run
}

export async function rememberNote(title: string, content: string, replace = false): Promise<string> {
  await ensureMemoryDir()
  const path = notePath(title)
  const timestamp = new Date().toLocaleString('fr-FR')

  await exclusiveNote(path, async () => {
    // Étape 325 : seule une note ABSENTE est une nouvelle note. Avant, une note verrouillée un instant (antivirus) était
    // prise pour une nouvelle, et réécrite avec ce seul ajout : tout son contenu était perdu. Elle fait maintenant échouer
    // l'ajout (DataFileUnreadableError) sans rien écrire.
    let existing = ''
    if (!replace) existing = (await readFileWithRetries(path)) ?? ''

    const entry = `\n\n_${timestamp}_\n${content}`
    // D'un seul tenant (atomicFile.ts) : une coupure en pleine écriture laisse l'ancienne note intacte.
    await writeFileAtomic(path, existing ? existing + entry : `# ${sanitizeTitle(title)}${entry}`)
  })
  return `Noté dans la mémoire ("${title}").`
}

/** Le fichier d'une note listée dans le dossier, sous son nom RÉEL (pas recalculé : une ancienne note garde le sien). */
function listedNotePath(listedTitle: string): string {
  return join(memoryDir, `${listedTitle}.md`)
}

/**
 * Étape 623 : le prénom a changé (Options → Général). La note à ce nom — ce que Jaris sait de l'utilisateur, au centre du
 * Cerveau — suit, sinon elle deviendrait une note comme une autre et la suite s'écrirait dans une seconde. Une note déjà à
 * ce nouveau nom (un ami, peut-être) n'est jamais mélangée ni remplacée : tout reste alors en place. `false` = rien à
 * déplacer.
 */
export async function renameOwnNote(from: string, to: string): Promise<boolean> {
  // Un seul changement de nom à la fois : chacun tient deux notes, deux changements croisés s'attendraient sans fin.
  return exclusiveNote('changement de prénom', async () => {
    const key = (title: string): string => sanitizeTitle(title).toLowerCase()
    // À la casse près, c'est le même fichier pour Windows : rien à déplacer.
    if (key(from) === key(to)) return false
    const titles = await listMemoryTitles()
    const source = titles.find((title) => title.toLowerCase() === key(from))
    if (source === undefined) return false
    const sourcePath = listedNotePath(source)
    const targetPath = notePath(to)
    return exclusiveNote(sourcePath, () =>
      exclusiveNote(targetPath, async () => {
        if ((await listMemoryTitles()).some((title) => title.toLowerCase() === key(to))) return false
        const content = await readFileWithRetries(sourcePath)
        if (content === null) return false
        const heading = `# ${source}`
        const first = content.split(/\r?\n/, 1)[0]
        // Écrite en entier sous le nouveau nom AVANT d'effacer l'ancienne : une coupure laisse deux notes, jamais zéro.
        await writeFileAtomic(targetPath, first === heading ? `# ${sanitizeTitle(to)}${content.slice(first.length)}` : content)
        await rm(sourcePath)
        return true
      })
    )
  })
}

/** Assez pour quelques notes ordinaires ; une note démesurée ne remplit pas la mémoire du modèle à elle seule. */
const RECALL_MAX_CHARS = 8000
const JOINED_MAX_CHARS = 2000

/**
 * Ce que la mémoire sait d'un sujet : la note de ce titre, ou (étape 606) celles qui en parlent. Avant, seul le TITRE
 * comptait : « c'est quoi le code du wifi ? » ne trouvait rien quand le code était noté dans « Maison ».
 */
export async function recallNote(title: string): Promise<string> {
  const wanted = String(title ?? '').trim().toLowerCase()
  // Étape 547 (audit) : `"x".includes("")` vaut vrai — un titre vide rendait la PREMIÈRE note (une adresse, un code…).
  if (!wanted) throw new Error(t('memory.recallNoTitle'))
  const titles = await listMemoryTitles()
  const exact = titles.find((t) => t.toLowerCase() === wanted)
  if (exact) return readFile(listedNotePath(exact), 'utf-8')
  return (await notesAbout(wanted, titles, RECALL_MAX_CHARS)) ?? `Aucune note trouvée pour "${title}".`
}

/**
 * Les notes qui parlent de ce que Léo demande sur sa vie, jointes d'office à sa question (assistant.ts, withOwnNotes) : un
 * petit modèle oublie souvent de les relire, ou va chercher la réponse sur internet.
 */
export async function notesForQuestion(question: string): Promise<string | null> {
  return notesAbout(question, await listMemoryTitles(), JOINED_MAX_CHARS)
}

async function notesAbout(subject: string, titles: string[], maxChars: number): Promise<string | null> {
  const notes: Note[] = []
  for (const listed of titles) {
    // Une note illisible (verrouillée un instant) n'empêche jamais de trouver les autres.
    const content = await readFile(listedNotePath(listed), 'utf-8').catch(() => null)
    if (content !== null) notes.push({ title: listed, content })
  }
  const found = searchNotes(subject, notes)
  if (!found.length) return null
  const text = found.map((note) => note.content.trim()).join('\n\n---\n\n')
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[…]` : text
}

/**
 * Étape 328 : le contenu d'une note pour l'écran du Cerveau — le titre EXACT (à la casse près), null si elle n'existe
 * pas. recallNote sert le modèle : il accepte un titre approché et répond par une phrase française. Cliquer sur son
 * propre prénom au centre du Cerveau affichait donc « Aucune note trouvée pour "Léo". » (en français, quelle que soit
 * la langue choisie), ou pire la première note dont le titre CONTENAIT ce prénom.
 */
export async function readNoteForDisplay(title: string): Promise<string | null> {
  const wanted = title.trim().toLowerCase()
  const match = (await listMemoryTitles()).find((listed) => listed.toLowerCase() === wanted)
  return match === undefined ? null : readFile(listedNotePath(match), 'utf-8')
}

const LINK_PATTERN = /\[\[([^\]]+)\]\]/g

/** Notes existantes et liens [[Titre]] entre elles, pour la vue graphe 3D du "cerveau" de Jaris. */
export async function getMemoryGraph(): Promise<MemoryGraph> {
  const titles = await listMemoryTitles()
  const titleSet = new Set(titles)
  const links: MemoryGraphLink[] = []

  for (const title of titles) {
    // Une note illisible (verrouillée un instant, effacée entre-temps) n'empêche jamais d'afficher les autres.
    let content: string
    try {
      content = await readFile(listedNotePath(title), 'utf-8')
    } catch {
      continue
    }
    for (const match of content.matchAll(LINK_PATTERN)) {
      const target = match[1].trim()
      if (target !== title && titleSet.has(target)) links.push({ source: title, target })
    }
  }

  return { nodes: titles.map((id) => ({ id })), links }
}
