/**
 * Étape 561 (Léo : « il doit être aussi fort qu'OpenCode et pi ») : retrouver dans un fichier le passage qu'un modèle
 * veut remplacer, même recopié imparfaitement. Mesuré par Aider : sans application tolérante des modifications, « 9X
 * increase in editing errors » (aider.chat/2023/12/21/unified-diffs.html). C'est aussi la différence la plus nette
 * entre OpenCode (neuf stratégies l'une après l'autre, packages/opencode/src/tool/edit.ts) et pi (une seule).
 *
 * Les stratégies proposent des passages qui EXISTENT dans le fichier, de la plus stricte à la plus souple ; la
 * première qui en trouve un seul l'emporte. Un passage trouvé plusieurs fois n'est jamais deviné : le modèle doit
 * ajouter des lignes autour (ou demander replace_all). Et un échec dit où se trouvent les lignes les plus proches,
 * numérotées, comme le font Aider (« Did you mean these actual lines ») et OpenCode 2.
 *
 * Module pur, sans dépendance : testé seul (scripts/test-edit-match.mjs).
 */

export interface EditPlan {
  /** Le fichier après remplacement. */
  updated: string
  /** Nombre de passages remplacés. */
  count: number
  /** La stratégie qui a trouvé le passage (pour les tests et le journal). */
  strategy: string
}

export type EditFailure =
  | { reason: 'empty' }
  | { reason: 'notFound'; closest: string | null; alreadyApplied: boolean }
  | { reason: 'ambiguous'; count: number }

/** Préfixe de numéro de ligne tel que read_file l'affiche (« 12| texte »), parfois recopié par le modèle. */
const LINE_NUMBER_PREFIX = /^\s*\d+\s*[|│:→]\s?/

function lines(text: string): string[] {
  return text.split('\n')
}

/** Toutes les lignes (non vides) portent un numéro : il vient de read_file, pas du fichier. */
export function stripLineNumbers(text: string): string {
  const all = lines(text)
  const meaningful = all.filter((line) => line.trim() !== '')
  if (meaningful.length === 0 || !meaningful.every((line) => LINE_NUMBER_PREFIX.test(line))) return text
  return all.map((line) => line.replace(LINE_NUMBER_PREFIX, '')).join('\n')
}

/** Guillemets typographiques, espaces insécables, tirets : ce qu'un modèle « corrige » souvent en recopiant. */
function normalizeUnicode(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/…/g, '...')
}

function unescapeModelText(text: string): string {
  return text.replace(/\\(n|t|r|"|'|`|\\)/g, (_all, char: string) =>
    char === 'n' ? '\n' : char === 't' ? '\t' : char === 'r' ? '\r' : char
  )
}

const collapse = (line: string): string => line.trim().replace(/\s+/g, ' ')

function indentOf(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? ''
}

/** Les lignes du fichier entre `start` et `end` (exclu), telles quelles (retours chariot compris). */
function blockText(fileLines: string[], start: number, end: number): string {
  return fileLines.slice(start, end).join('\n')
}

/** Similarité de deux lignes (0 à 1) par paires de caractères (Dice) : rapide, assez juste pour du code. */
export function lineSimilarity(a: string, b: string): number {
  const x = collapse(a)
  const y = collapse(b)
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return 0
  const pairs = new Map<string, number>()
  for (let i = 0; i < x.length - 1; i += 1) {
    const pair = x.slice(i, i + 2)
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
  }
  let shared = 0
  for (let i = 0; i < y.length - 1; i += 1) {
    const pair = y.slice(i, i + 2)
    const left = pairs.get(pair) ?? 0
    if (left > 0) {
      pairs.set(pair, left - 1)
      shared += 1
    }
  }
  return (2 * shared) / (x.length - 1 + (y.length - 1))
}

/** Lignes du passage cherché, sans les lignes vides du début et de la fin (souvent ajoutées ou oubliées). */
function findLines(find: string): string[] {
  const all = lines(find.replace(/\r/g, ''))
  while (all.length > 0 && all[0].trim() === '') all.shift()
  while (all.length > 0 && all[all.length - 1].trim() === '') all.pop()
  return all
}

/** Passages du fichier dont chaque ligne correspond à celle du passage cherché selon `same`. */
function lineBlocks(content: string, find: string, same: (fileLine: string, findLine: string) => boolean): string[] {
  const wanted = findLines(find)
  if (wanted.length === 0) return []
  const fileLines = lines(content)
  const found: string[] = []
  for (let start = 0; start + wanted.length <= fileLines.length; start += 1) {
    let ok = true
    for (let offset = 0; offset < wanted.length; offset += 1) {
      if (!same(fileLines[start + offset].replace(/\r$/, ''), wanted[offset])) {
        ok = false
        break
      }
    }
    if (ok) found.push(blockText(fileLines, start, start + wanted.length))
  }
  return found
}

/** Le passage avec son indentation commune retirée (pour comparer un bloc recopié plus ou moins indenté). */
function dedent(block: string[]): string[] {
  const indents = block.filter((line) => line.trim() !== '').map((line) => indentOf(line).length)
  const common = indents.length > 0 ? Math.min(...indents) : 0
  return block.map((line) => line.slice(Math.min(common, indentOf(line).length)))
}

function indentationFlexible(content: string, find: string): string[] {
  const wanted = dedent(findLines(find)).map((line) => line.replace(/\s+$/, ''))
  if (wanted.length === 0) return []
  const fileLines = lines(content)
  const found: string[] = []
  for (let start = 0; start + wanted.length <= fileLines.length; start += 1) {
    const candidate = dedent(fileLines.slice(start, start + wanted.length).map((line) => line.replace(/\r$/, ''))).map((line) => line.replace(/\s+$/, ''))
    if (candidate.every((line, index) => line === wanted[index])) found.push(blockText(fileLines, start, start + wanted.length))
  }
  return found
}

/**
 * Bloc d'au moins 3 lignes dont la PREMIÈRE et la DERNIÈRE correspondent (espaces mis à part) et dont le milieu se
 * ressemble assez : le modèle a recopié le début et la fin d'une fonction, mais une ligne du milieu de travers.
 */
function blockAnchor(content: string, find: string): string[] {
  const wanted = findLines(find)
  if (wanted.length < 3) return []
  const first = collapse(wanted[0])
  const last = collapse(wanted[wanted.length - 1])
  if (!first || !last) return []
  const fileLines = lines(content)
  const found: string[] = []
  for (let start = 0; start < fileLines.length; start += 1) {
    if (collapse(fileLines[start]) !== first) continue
    // La fin est cherchée près de la longueur attendue (± 25 %, au moins 2 lignes d'écart permises).
    const slack = Math.max(2, Math.ceil(wanted.length / 4))
    for (let end = start + Math.max(2, wanted.length - 1 - slack); end <= Math.min(fileLines.length - 1, start + wanted.length - 1 + slack); end += 1) {
      if (collapse(fileLines[end]) !== last) continue
      const middleFile = fileLines.slice(start + 1, end)
      const middleWanted = wanted.slice(1, -1)
      const compared = Math.max(middleFile.length, middleWanted.length)
      let score = 0
      for (let index = 0; index < Math.min(middleFile.length, middleWanted.length); index += 1) score += lineSimilarity(middleFile[index], middleWanted[index])
      if (compared === 0 || score / compared >= 0.75) found.push(blockText(fileLines, start, end + 1))
    }
  }
  return found
}

interface Strategy {
  name: string
  /** Passages candidats : du texte qui existe tel quel dans `content`. */
  candidates: (content: string, find: string) => string[]
  /** Adapte le remplacement au passage réellement trouvé (indentation, fins de ligne). */
  reindent?: boolean
  /** Le passage a été trouvé sans ses espaces du début et de la fin : le remplacement les perd aussi. */
  trim?: boolean
}

const STRATEGIES: Strategy[] = [
  { name: 'exact', candidates: (_content, find) => [find] },
  // Fichier Windows (CRLF) lu par le modèle et recopié avec de simples \n.
  { name: 'crlf', candidates: (content, find) => (content.includes('\r\n') && !find.includes('\r\n') ? [find.replace(/\n/g, '\r\n')] : []) },
  { name: 'line-numbers', candidates: (_content, find) => (stripLineNumbers(find) !== find ? [stripLineNumbers(find)] : []) },
  { name: 'trimmed', candidates: (_content, find) => (find.trim() && find.trim() !== find ? [find.trim()] : []), trim: true },
  { name: 'line-trimmed', candidates: (content, find) => lineBlocks(content, find, (a, b) => a.trim() === b.trim()), reindent: true },
  { name: 'indentation', candidates: indentationFlexible, reindent: true },
  { name: 'whitespace', candidates: (content, find) => lineBlocks(content, find, (a, b) => collapse(a) === collapse(b)), reindent: true },
  { name: 'unicode', candidates: (content, find) => lineBlocks(content, find, (a, b) => collapse(normalizeUnicode(a)) === collapse(normalizeUnicode(b))), reindent: true },
  {
    name: 'escapes',
    candidates: (content, find) => {
      const unescaped = unescapeModelText(find)
      return unescaped === find ? [] : [unescaped, ...lineBlocks(content, unescaped, (a, b) => a.trim() === b.trim())]
    },
    reindent: true
  },
  { name: 'anchors', candidates: blockAnchor, reindent: true }
]

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let from = 0
  for (;;) {
    const index = haystack.indexOf(needle, from)
    if (index === -1) return count
    count += 1
    from = index + needle.length
  }
}

/**
 * Le remplacement, ajusté au passage réellement trouvé : même décalage d'indentation que entre le passage recopié et
 * celui du fichier (un bloc Python recopié sans son indentation ne doit pas être collé sans elle), et mêmes fins de
 * ligne que le fichier.
 */
function adaptReplacement(found: string, find: string, replacement: string, reindent: boolean, crlf: boolean): string {
  let result = stripLineNumbers(replacement) !== replacement && stripLineNumbers(find) !== find ? stripLineNumbers(replacement) : replacement
  if (reindent) {
    const foundFirst = lines(found).find((line) => line.trim() !== '') ?? ''
    const findFirst = findLines(stripLineNumbers(find))[0] ?? ''
    const have = indentOf(foundFirst.replace(/\r$/, ''))
    const wrote = indentOf(findFirst)
    if (have !== wrote) {
      result = lines(result.replace(/\r/g, ''))
        .map((line) => {
          if (line.trim() === '') return line
          if (have.length > wrote.length && have.startsWith(wrote)) return have.slice(wrote.length) + line
          if (wrote.length > have.length && line.startsWith(wrote.slice(have.length))) return line.slice(wrote.length - have.length)
          return line
        })
        .join('\n')
    }
    // Le bloc trouvé n'a pas les lignes vides du début et de la fin du passage recopié : le remplacement non plus.
    result = result.replace(/^(\s*\n)+/, '').replace(/(\n\s*)+$/, '')
  }
  if (crlf) result = result.replace(/\r?\n/g, '\r\n')
  return result
}

/** Jusqu'à 12 lignes numérotées du fichier qui ressemblent le plus au passage cherché, ou `null`. */
export function closestLines(content: string, find: string): string | null {
  const wanted = findLines(stripLineNumbers(find))
  if (wanted.length === 0) return null
  const fileLines = lines(content)
  const size = Math.min(wanted.length, 12)
  let best = -1
  let bestScore = 0
  for (let start = 0; start + size <= fileLines.length; start += 1) {
    // Rapide : la première ligne d'abord, le reste seulement si elle ressemble déjà un peu.
    const head = lineSimilarity(fileLines[start], wanted[0])
    if (head < 0.3 && size > 1) continue
    let score = head
    for (let offset = 1; offset < size; offset += 1) score += lineSimilarity(fileLines[start + offset], wanted[offset])
    if (score / size > bestScore) {
      bestScore = score / size
      best = start
    }
  }
  if (best < 0 || bestScore < 0.4) return null
  const width = String(best + size).length
  return fileLines
    .slice(best, best + size)
    .map((line, index) => `${String(best + index + 1).padStart(width)}| ${line.replace(/\r$/, '')}`)
    .join('\n')
}

/**
 * Remplace `find` par `replacement` dans `content`. `replaceAll` : toutes les occurrences (sinon le passage doit être
 * unique). Renvoie le nouveau contenu, ou la raison de l'échec — à expliquer au modèle (voir describeEditFailure).
 */
export function planEdit(content: string, find: string, replacement: string, replaceAll = false): EditPlan | EditFailure {
  if (!find) return { reason: 'empty' }
  const crlf = content.includes('\r\n')
  for (const strategy of STRATEGIES) {
    // Tous les passages DIFFÉRENTS que cette stratégie retrouve : deux blocs qui se ressemblent à l'indentation près
    // sont deux passages distincts, chacun présent une fois — c'est quand même ambigu.
    const found = new Map<string, number>()
    for (const candidate of strategy.candidates(content, find)) {
      if (!candidate || found.has(candidate)) continue
      const count = countOccurrences(content, candidate)
      if (count > 0) found.set(candidate, count)
    }
    if (found.size === 0) continue
    const total = [...found.values()].reduce((sum, count) => sum + count, 0)
    // Plusieurs passages possibles : une stratégie plus souple n'en trouverait pas un seul.
    if (total > 1 && !replaceAll) return { reason: 'ambiguous', count: total }
    let updated = content
    for (const candidate of found.keys()) {
      // Remplacement exact : le texte du modèle tel quel (sauf fins de ligne d'un fichier Windows).
      const base = strategy.trim ? replacement.trim() : replacement
      const adapted = strategy.name === 'exact' ? replacement : adaptReplacement(candidate, find, base, strategy.reindent === true, crlf && !base.includes('\r\n'))
      updated = updated.split(candidate).join(adapted)
    }
    return { updated, count: total, strategy: strategy.name }
  }
  const already = replacement.trim() !== '' && (content.includes(replacement) || content.includes(replacement.trim()))
  return { reason: 'notFound', closest: closestLines(content, find), alreadyApplied: already }
}

export const isEditFailure = (result: EditPlan | EditFailure): result is EditFailure => 'reason' in result

/**
 * Étape 590 — vu en vrai avec qwen3.5:4b (banc de mesure, tâche « duree ») : le modèle écrit sa modification dans UN
 * seul bloc, l'ancien passage puis le nouveau, séparés par des lignes d'étiquette (« // Passage actuel (à remplacer) : »
 * … « // Nouveau passage : »), au lieu de deux blocs. Refusé, il relisait le fichier et recommençait pareil : quatre
 * tours perdus, ou l'abandon (« 3 essais illisibles »). On reconnaît cette forme — et celle d'Aider
 * (`<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`) — et on la découpe. `null` : pas cette forme.
 *
 * Une étiquette est une ligne COURTE, seule, qui ne peut pas être du code : un commentaire (ou rien) puis des mots
 * comme « passage actuel », « ancien », « avant », « old », « search » pour la première, « nouveau », « après »,
 * « new », « replace » pour la seconde. La première doit être la toute première ligne non vide du bloc.
 */
const LABEL_PREFIX = String.raw`^\s*(?:\/\/+|#+|--+|\/\*+|<!--|\*+)?\s*`
const LABEL_SUFFIX = String.raw`[^\n]{0,40}?\s*(?:\*\/|-->)?\s*:?\s*$`
const OLD_LABEL = new RegExp(`${LABEL_PREFIX}(?:passage actuel|code actuel|texte actuel|actuel|ancien(?:ne)?(?: passage| code| version)?|avant|à remplacer|old(?: text| code| passage)?|current(?: text| code)?|before|original|search|find)\\b${LABEL_SUFFIX}`, 'i')
const NEW_LABEL = new RegExp(`${LABEL_PREFIX}(?:nouveau(?: passage| code| texte)?|nouvelle(?: version)?|après|remplacement|remplacer par|new(?: text| code| passage)?|after|replace(?:ment| with)?|updated)\\b${LABEL_SUFFIX}`, 'i')

export function splitLabelledEdit(block: string): { oldText: string; newText: string } | null {
  const lines = block.split('\n')
  // Forme d'Aider.
  const search = lines.findIndex((line) => /^<{5,}\s*(SEARCH|ORIGINAL)?\s*$/i.test(line.trim()))
  if (search !== -1 && lines.slice(0, search).every((line) => !line.trim())) {
    const middle = lines.findIndex((line, index) => index > search && /^={5,}$/.test(line.trim()))
    const end = lines.findIndex((line, index) => index > middle && /^>{5,}\s*(REPLACE|UPDATED)?\s*$/i.test(line.trim()))
    if (middle !== -1 && end !== -1) return { oldText: lines.slice(search + 1, middle).join('\n'), newText: lines.slice(middle + 1, end).join('\n') }
  }
  const first = lines.findIndex((line) => line.trim() !== '')
  if (first === -1 || lines[first].length > 80 || !OLD_LABEL.test(lines[first])) return null
  const second = lines.findIndex((line, index) => index > first + 1 && line.length <= 80 && NEW_LABEL.test(line) && !OLD_LABEL.test(line))
  if (second === -1) return null
  const trimBlank = (part: string[]): string => {
    let start = 0
    let end = part.length
    while (start < end && !part[start].trim()) start += 1
    while (end > start && !part[end - 1].trim()) end -= 1
    return part.slice(start, end).join('\n')
  }
  const oldText = trimBlank(lines.slice(first + 1, second))
  const newText = trimBlank(lines.slice(second + 1))
  return oldText ? { oldText, newText } : null
}
