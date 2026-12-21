/**
 * Étape 606 : retrouver les notes de la mémoire qui parlent d'un sujet, par leur titre ET leur texte. Module pur : pas de
 * modèle ni d'index à tenir à jour, une mémoire personnelle fait quelques dizaines de petites notes. Copié dans
 * scripts/benchmark-guards.mjs (npm run guards:copy).
 */
export interface Note {
  title: string
  content: string
}

/** Au plus ce nombre de notes rendues : au-delà, un petit modèle s'y perd. */
const MAX_FOUND = 3

/** Mots qui ne désignent aucun sujet (français et anglais, les langues les plus employées avec Jaris). */
const EMPTY_WORDS = new Set(
  (
    'a ai as au aux avec ce ces cet cette c d dans de des du elle en est et eu il ils j je l la le les leur lui m ma mais me mes moi mon ' +
    'n ne nos notre nous on ou par pas pour qu que quel quelle quels quelles qui quoi s sa sans ses son sur t ta te tes toi ton tu un ' +
    'une vos votre vous y deja quand comment combien sont etait appelle appellent habite the of my your is are what which who ' +
    'where when how for to in on and an it its me note notes'
  ).split(' ')
)

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/** « voitures » et « voiture », « gâteaux » et « gâteau » : le même mot. */
const singular = (word: string): string => (word.length > 3 ? word.replace(/[sx]$/, '') : word)
/** « l'anniversaire de ma mère » retrouve la note « Anniversaire de maman ». */
const SAME_WORD: Record<string, string> = { maman: 'mere', papa: 'pere', mamie: 'grandmere', papi: 'grandpere', papy: 'grandpere' }
const wordsOf = (text: string): string[] =>
  (plain(text).replace(/grands?[- ](mere|pere)s?/g, 'grand$1').match(/[\p{L}\p{N}]+/gu) ?? []).map(singular).map((word) => SAME_WORD[word] ?? word)

/** Le mot est-il dans le texte ? Un mot entier, ou le début d'un mot plus long quand il est assez long pour être sûr. */
function contains(words: Set<string>, text: string, wanted: string): boolean {
  if (words.has(wanted)) return true
  // Chinois, japonais, thaï… : pas d'espaces entre les mots, le « mot » est cherché dans le texte.
  if (/[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff]/.test(wanted)) return text.includes(wanted)
  return wanted.length >= 4 && [...words].some((word) => word.startsWith(wanted))
}

/**
 * Les notes qui répondent le mieux : celles qui contiennent le PLUS de mots cherchés, puis celles qui les ont dans leur
 * titre. Une note qui en contient moins que la meilleure n'est pas rendue (« code wifi » ne rapporte pas le code postal).
 */
export function searchNotes(query: string, notes: Note[]): Note[] {
  const asked = [...new Set(wordsOf(query))]
  const useful = asked.filter((word) => !EMPTY_WORDS.has(word))
  const wanted = useful.length ? useful : asked
  if (!wanted.length) return []
  const scored = notes.map((note) => {
    const titleText = plain(note.title)
    const allText = `${titleText}\n${plain(note.content)}`
    const titleWords = new Set(wordsOf(note.title))
    const allWords = new Set(wordsOf(`${note.title}\n${note.content}`))
    const matched = wanted.filter((word) => contains(allWords, allText, word)).length
    const inTitle = wanted.filter((word) => contains(titleWords, titleText, word)).length
    return { note, matched, inTitle }
  })
  const best = Math.max(0, ...scored.map((entry) => entry.matched))
  if (!best) return []
  const kept = scored.filter((entry) => entry.matched === best).sort((a, b) => b.inTitle - a.inTitle)
  // Un titre qui porte tout le sujet répond seul, comme avant (« voiture » → la note Voiture, pas chaque note qui en parle).
  const named = kept.filter((entry) => entry.inTitle === best)
  return (named.length ? named : kept).slice(0, MAX_FOUND).map((entry) => entry.note)
}
