/**
 * Étape 588 — ce que Jaris ne fait pas sans demander pendant qu'il pilote l'écran (idée reprise de Freefall, MIT :
 * « demande seulement avant ce qu'on ne peut pas annuler »). Envoyer, supprimer, payer, écrire un mot de passe : une
 * question avant ; tout le reste se fait sans question. Module pur (aucun import) : testé seul.
 *
 * On reconnaît le GESTE à son nom (bouton « Envoyer », champ « Mot de passe »…), dans les langues de Jaris : les noms
 * viennent de Windows, donc de la langue de l'application pilotée, pas forcément de celle de Jaris. Mot entier,
 * accents et majuscules ignorés. « Effacer » n'y est pas : c'est la touche C de la Calculatrice (vu par les tests de
 * l'étape 263), pas une suppression. Dans le doute, on demande : une question de trop coûte un clic, un envoi de trop ne
 * se rattrape pas.
 */

export type PilotRisk = 'send' | 'delete' | 'pay' | 'password'

/** Sans accents ni majuscules, pour comparer les noms de Windows aux listes ci-dessous. */
export function foldName(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

// Listes écrites sans accents (comparées à foldName). Chaque entrée est un mot ou une suite de mots entiers.
const WORDS: Record<PilotRisk, string[]> = {
  send: [
    'send', 'send now', 'envoyer', 'envoi', 'publier', 'publish', 'post', 'tweet', 'senden', 'absenden', 'verschicken',
    'enviar', 'inviare', 'invia', 'verzenden', 'verstuur', 'versturen', 'wyslij', 'odeslat', 'odeslat zpravu', 'odoslat',
    'kuldes', 'kuldese', 'elkuld', 'trimite', 'trimitere', 'изпрати', 'изпращане', 'αποστολη', 'отправить', 'отправка',
    'надіслати', 'надiслати', 'skicka', 'laheta', 'saada', 'sutit', 'siusti', 'posalji', 'poslji', 'posli', 'poslat'
  ],
  delete: [
    'delete', 'delete forever', 'supprimer', 'vider la corbeille', 'empty trash', 'loschen', 'entfernen',
    'eliminar', 'borrar', 'elimina', 'cancella', 'verwijderen', 'verwijder', 'usun', 'smazat', 'odstranit', 'torles',
    'torol', 'sterge', 'stergere', 'изтрий', 'изтриване', 'διαγραφη', 'удалить', 'видалити', 'slet', 'ta bort',
    'radera', 'poista', 'kustuta', 'dzest', 'istrinti', 'izbrisi', 'obrisi', 'izbrisati'
  ],
  pay: [
    'pay', 'pay now', 'payer', 'paiement', 'payment', 'buy', 'buy now', 'acheter', 'achat', 'purchase', 'checkout',
    'place order', 'passer la commande', 'commander', 'valider la commande', 'confirmer la commande', 'subscribe',
    "s'abonner", 'bezahlen', 'kaufen', 'jetzt kaufen', 'zahlungspflichtig bestellen', 'comprar', 'pagar', 'acquista',
    'paga', 'betalen', 'kopen', 'bestellen', 'zaplac', 'kup', 'kupuje', 'zaplatit', 'koupit', 'fizetes', 'vasarlas',
    'plateste', 'cumpara', 'плати', 'купи', 'плащане', 'πληρωμη', 'αγορα', 'оплатить', 'купить', 'сплатити', 'купити',
    'betal', 'kob', 'kop', 'maksa', 'osta', 'apmaksat', 'pirkt', 'moketi', 'pirkti', 'plati', 'kupi', 'placaj'
  ],
  password: [
    'password', 'mot de passe', 'passwort', 'kennwort', 'contrasena', 'senha', 'password', 'wachtwoord', 'haslo',
    'heslo', 'jelszo', 'parola', 'парола', 'κωδικος', 'пароль', 'adgangskode', 'losenord', 'salasana', 'parool',
    'parole', 'slaptazodis', 'lozinka', 'geslo', 'pin', 'code secret', 'passcode'
  ]
}

function wordPattern(words: string[]): RegExp {
  const escaped = [...new Set(words)].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
  // Mot entier : ni lettre ni chiffre juste avant ou juste après (« postal » n'est pas « post », « resend » n'est pas « send »).
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'u')
}

const PATTERNS: Record<PilotRisk, RegExp> = {
  send: wordPattern(WORDS.send),
  delete: wordPattern(WORDS.delete),
  pay: wordPattern(WORDS.pay),
  password: wordPattern(WORDS.password)
}

/** Le geste que ce nom de bouton déclenche, s'il ne s'annule pas (ordre : payer, supprimer, envoyer). */
export function buttonRisk(name: string | undefined): PilotRisk | null {
  if (!name?.trim()) return null
  const folded = foldName(name)
  for (const risk of ['pay', 'delete', 'send'] as const) if (PATTERNS[risk].test(folded)) return risk
  return null
}

/** Un champ où l'on écrit un mot de passe (ou un code secret). */
export function isSecretField(name: string | undefined): boolean {
  return !!name?.trim() && PATTERNS.password.test(foldName(name))
}

/** Entrée dans une tâche qui envoie quelque chose : c'est souvent la touche qui envoie (messagerie, mail). */
export function keyRisk(key: string | undefined, goal: string): PilotRisk | null {
  const k = foldName(key ?? '').trim()
  if (k !== 'enter' && k !== 'return' && k !== 'entree') return null
  return PATTERNS.send.test(foldName(goal)) || /(?<![\p{L}])(envoie|envoies|envoyez|send|sends)(?![\p{L}])/u.test(foldName(goal)) ? 'send' : null
}
