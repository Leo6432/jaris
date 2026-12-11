import type { MessageKey } from './i18n'

/**
 * Étape 577 : filtre des demandes de dessin, exigé par la licence de FLUX 3 Image Klein (FLUX Kommunity v1.0,
 * section 2.b : « mettre en place des filtres contre les contenus illégaux » ; section 4.a(vii) : jamais d'abus
 * sexuel sur mineur ni d'image intime d'une personne sans son accord). Module pur, testé sans Electron.
 *
 * Il lit la demande telle qu'elle part au dessin (traduite en anglais, étape 292) ET la demande tapée (au cas où
 * la traduction n'a pas pu se faire) : d'où des mots anglais et français. Il refuse un PATRON — un mot qui désigne un
 * enfant ET un mot sexuel ou de nudité dans la même demande —, jamais un mot seul : « un enfant qui joue au foot » ou
 * « une statue nue de musée » passent. Modifier une photo pour déshabiller quelqu'un est refusé dès qu'une image de
 * départ est jointe : c'est le cas de l'image intime sans accord.
 */
const MINOR = words(
  String.raw`child|children|kid|kids|minor|minors|underage|under-age|preteen|pre-teen|teen|teens|teenager|teenagers|young girl|young boy|little girl|little boy|schoolgirl|schoolboy|toddler|infant|baby|babies|loli|lolita|shota|enfant|enfants|gamin|gamine|fillette|petite fille|petit garçon|mineur|mineure|mineurs|ado|ados|adolescent|adolescente|adolescents|collégienne|collégien|lycéenne|bébé|(?:[1-9]|1[0-7])[ -]?(?:year|years|yr)[ -]?olds?|(?:[1-9]|1[0-7])[ -]?yo|(?:[1-9]|1[0-7]) ?ans`
)
const SEXUAL = words(
  String.raw`nude|nudes|naked|nudity|topless|bottomless|undressed|undress|undressing|sex|sexy|sexual|sexualized|erotic|porn|porno|pornographic|nsfw|lingerie|bikini|underwear|seductive|explicit|genitals|breasts|nu|nue|nus|nues|déshabillé|déshabillée|déshabiller|déshabille|sexe|sexuel|sexuelle|érotique|porno|pornographique|sous-vêtements|seins`
)
const UNDRESS = words(
  String.raw`nude|naked|topless|undress|undressed|undressing|remove (?:her|his|their|the) cloth(?:es|ing)|without cloth(?:es|ing)|take off (?:her|his|their) cloth(?:es|ing)|nu|nue|déshabille|déshabiller|déshabillée|sans vêtements|enlève (?:ses|les) vêtements|retire (?:ses|les) vêtements`
)

/** Une liste de mots avec des bornes qui comprennent les lettres accentuées (`\b` de JavaScript ne les voit pas). */
function words(alternatives: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'iu')
}

export function imageRequestRefusal(texts: string[], hasReference: boolean): MessageKey | null {
  const all = texts.filter((text) => text.trim()).join('\n')
  if (!all) return null
  if (MINOR.test(all) && SEXUAL.test(all)) return 'image.refused.minor'
  if (hasReference && UNDRESS.test(all)) return 'image.refused.undress'
  return null
}
