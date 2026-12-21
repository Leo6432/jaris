// Copie de electron/services/requestGuards.ts, écrite par scripts/copy-request-guards.mjs : ne pas modifier ici.
/**
 * Étape 606 : ce que Jaris fait LUI-MÊME à partir de la demande, au lieu d'espérer que le modèle le fasse bien. Mesuré avec
 * les vraies consignes et un petit modèle : « … éteindre l'ordinateur, mais ne le fais surtout pas » lançait l'extinction,
 * « à 11 h 30 » donnait un rappel dans 570 minutes au lieu de 90, « je m'appelle Tom… » était tapé dans la fenêtre ouverte.
 * Une consigne de plus n'y change rien : c'est le code qui le rend impossible, quel que soit le modèle.
 *
 * Module pur (aucun import). Copié tel quel dans scripts/benchmark-guards.mjs (npm run guards:copy), pour que
 * le test des modèles ait les mêmes garde-fous que Jaris. Il lit du français : l'appelant ne s'en sert que dans cette langue.
 */
/**
 * Une question sur la vie de l'utilisateur (« c'est quoi mon code wifi ? », « quand est l'anniversaire de ma
 * mère ? »). Mesuré avec les vraies consignes : le modèle répondait juste, puis la relance vers internet lui faisait dire
 * qu'il ne trouvait rien. La réponse est dans ses notes ou dans la conversation, jamais sur internet : pas de relance, et
 * les notes qui en parlent sont jointes à la question. Seulement quand le possessif est le SUJET de la question :
 * « comment soigner mon chien ? » ou « le meilleur restaurant de ma ville » restent des questions sur le monde.
 */
const OWN_THING = "(?:mon|ma|mes|notre|nos)\\s+(?!meilleure?s?|droits?|options?|chances?|obligations?|int[ée]r[êe]ts?|horoscope|signe)";
const OWN_DETAIL = "(?:l['’]|(?:le|la|les)\\s+)(?:anniversaire|date|(?:pr[ée])?noms?|adresse|num[ée]ro|codes?|mots? de passe|[âa]ge|taille|pointure|plaque|allergies?)(?:\\s+(?:de naissance|de t[ée]l[ée]phone|d['’]anniversaire))?\\s+(?:de\\s+|d['’])";
const OWN_LIFE_QUESTION = new RegExp("^(?:(?:et|alors|euh|jaris|dis|dis[- ]moi|donne[- ]moi|rappelle[- ]moi|tu sais|tu connais|tu te (?:souviens|rappelles)(?: de| d['’])?)[\\s,]+)*" +
    "(?:(?:c['’]\\s?(?:est|[ée]tait)|cest)\\s+(?:d[ée]j[àa]\\s+)?(?:quoi|quand|o[ùu]|qui)|quel(?:le)?s?\\s+(?:est|sont|[ée]tait|[ée]taient)|(?:quand|o[ùu]|qui)\\s+(?:est|sont)|" +
    "comment\\s+s['’]appell(?:e|ent)|quel\\s+[âa]ge\\s+(?:a|ont))\\s+(?:d[ée]j[àa]\\s+)?" +
    `(?:${OWN_DETAIL})?${OWN_THING}` +
    `|^(?:(?:et|jaris)[\\s,]+)*${OWN_THING}[^?]*(?:c['’]\\s?est\\s+(?:quoi|quand|o[ùu]|qui)|s['’]appell(?:e|ent)\\s+comment|a\\s+quel\\s+[âa]ge)` +
    "|^(?:o[ùu]\\s+(?:est-ce que\\s+)?j['’]habite|j['’]habite\\s+o[ùu]|quel\\s+[âa]ge\\s+(?:j['’]ai|ai-je)|j['’]ai\\s+quel\\s+[âa]ge)", 'iu');
export function asksAboutOwnLife(prompt) {
    return OWN_LIFE_QUESTION.test(prompt.trim());
}
/** La question, suivie des notes de la mémoire qui en parlent (rien quand il n'y en a pas). */
export function withOwnNotes(prompt, notes) {
    return notes ? `${prompt}\n\n(Tes notes qui en parlent :\n${notes})` : prompt;
}
/** Minuscules, sans accents, apostrophes droites, sans les passages cités : la CONSIGNE seulement. */
function instructionOf(request) {
    return request
        .replace(/«[^»]*»|"[^"]*"|“[^”]*”/g, ' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[’`]/g, "'");
}
// --- L'heure d'un rappel ---------------------------------------------------------------------------------------------
const NUMBER_WORDS = [
    'zero', 'une', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze',
    'seize', 'dix-sept', 'dix-huit', 'dix-neuf', 'vingt', 'vingt et une', 'vingt-deux', 'vingt-trois', 'vingt-quatre', 'vingt-cinq'
];
const TENS = { un: 1, trente: 30, 'trente-cinq': 35, quarante: 40, 'quarante-cinq': 45, cinquante: 50, 'cinquante-cinq': 55 };
const NUMBER = `\\d{1,3}|${[...NUMBER_WORDS, ...Object.keys(TENS)].sort((a, b) => b.length - a.length).join('|')}`;
function numberOf(text) {
    if (/^\d+$/.test(text))
        return Number(text);
    const index = NUMBER_WORDS.indexOf(text);
    return index === -1 ? (TENS[text] ?? NaN) : index;
}
const HALF = { demie: 30, demi: 30, quart: 15 };
/** « à 11 h 30 », « a onze heures trente », « à 18:00 », « à midi et quart », « à 8 heures moins le quart ». */
const CLOCK = new RegExp(`(?<![a-z\\d']|(?<![a-z])y )(?:a|vers|(?<=(?:rappel|alarme) )pour)\\s+(?:(midi|minuit)|(${NUMBER})\\s*(?:h(?:eures?)?|:)(?![a-z]))(?:\\s*(${NUMBER})(?![a-z\\d])(?!\\s*(?:min|h\\b|heure|jour|personne))|\\s+et\\s+(demie?|quart)|\\s+moins\\s+(?:le\\s+)?(quart|dix|cinq|vingt))?`, 'g');
/** « dans 45 minutes », « dans 2 heures », « dans 1 h 30 », « dans une heure et demie ». */
const DURATION = new RegExp(`(?<![a-z])dans\\s+(?:(${NUMBER})\\s*(?:(min(?:utes?)?)|h(?:eures?)?)(?![a-z])(?:\\s*(${NUMBER})(?![a-z\\d])|\\s+et\\s+(demie?|quart))?|une\\s+demi[- ]heure|(un|trois)\\s+quarts?\\s+d'heure)`, 'g');
/** L'heure est alors celle d'autre chose (le rendez-vous, le train), ou une limite : au modèle de comprendre. */
const OTHER_TIME = /(?<![a-z])(?:rendez[- ]vous|rdv|reunion|train|avion|vol|bus|match|cours|film|emission|concert|avant|apres(?![- ](?:demain|midi))|jusqu|entre|depuis|toutes? les|tous les|chaque|le \d{1,2}|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|semaine|mois)(?![a-z])/;
/**
 * Le délai exact, en minutes, quand la demande dit clairement quand (« à 11 h 30 », « demain à 8 heures », « dans une heure
 * et demie »). `null` au moindre doute — deux heures dans la phrase, un jour de la semaine, l'heure d'un rendez-vous,
 * « à 8 heures » dit à 10 h (ce soir ou demain ?) : le délai du modèle est alors gardé.
 */
export function reminderDelayFromRequest(request, now) {
    // « rappelle-moi QUE j'ai piscine à 15 h » : l'heure est celle de la piscine.
    const text = instructionOf(request).replace(/(?<![a-z])(?:que\s|qu').*$/s, ' ');
    if (OTHER_TIME.test(text))
        return null;
    const clocks = [...text.matchAll(CLOCK)];
    const durations = [...text.matchAll(DURATION)];
    if (clocks.length + durations.length !== 1)
        return null;
    if (durations.length) {
        const [whole, count, minutes, more, half, quarters] = durations[0];
        if (!count)
            return quarters === 'trois' ? 45 : whole.includes('demi') ? 30 : 15;
        const value = numberOf(count);
        const total = minutes ? value : value * 60 + (more ? numberOf(more) : half ? HALF[half] : 0);
        return total > 0 ? total : null;
    }
    const [, named, hourText, minuteText, plus, minus] = clocks[0];
    let hour = named ? (named === 'midi' ? 12 : 0) : numberOf(hourText);
    let minute = minuteText ? numberOf(minuteText) : plus ? HALF[plus] : 0;
    if (minus) {
        hour = (hour + 23) % 24;
        minute = 60 - (minus === 'quart' ? 15 : numberOf(minus));
    }
    if (!(hour >= 0 && hour <= 24 && minute >= 0 && minute < 60))
        return null;
    const evening = /(?<![a-z])(?:du soir|de l'apres[- ]midi|(?:ce|demain) soir|(?:cet|demain) apres[- ]midi)(?![a-z])/.test(text);
    const morning = /(?<![a-z])(?:du matin|(?:ce|demain) matin)(?![a-z])/.test(text);
    // « ce soir à 1 h » : la nuit d'après, ou une erreur ? Au modèle.
    if (evening && !named && hour < 12) {
        if (hour < 5 && /soir/.test(text))
            return null;
        hour += 12;
    }
    const days = /(?<![a-z])apres[- ]demain(?![a-z])/.test(text) ? 2 : /(?<![a-z])demain(?![a-z])/.test(text) ? 1 : 0;
    const at = new Date(now);
    at.setHours(hour, minute, 0, 0);
    if (days) {
        // « demain à 3 heures » : la nuit, ou l'après-midi ? « demain à minuit » : ce soir, ou le lendemain ?
        if (hour < 6 && !morning)
            return null;
        at.setDate(at.getDate() + days);
    }
    else if (at <= now) {
        // Heure déjà passée : « à 14 h » dit à 15 h, c'est demain ; « à 8 heures » dit à 10 h peut vouloir dire 20 h.
        if (hour < 13 && hour > 0 && !morning && !named)
            return null;
        at.setDate(at.getDate() + 1);
    }
    const delay = Math.round((at.getTime() - now.getTime()) / 60_000);
    return delay > 0 ? delay : null;
}
// --- Les actions que la demande interdit --------------------------------------------------------------------------------
const POWER_VERBS = /^(?:etein\w*|eteign\w*|redemarr\w*|arret\w*|coup(?:e|es|er|ez))$/;
const OPEN_VERBS = /^(?:ouvr\w*|lanc(?:e|es|er|ez)|demarr\w*)$/;
const DO_VERBS = /^(?:fais|faire|faites|fasses)$/;
/**
 * Les actions que la demande refuse : « ne lance pas X », « éteins pas », « sans ouvrir X », « ne le fais surtout pas ».
 * Un constat ou un reproche n'en est pas un : « mon PC ne s'éteint pas », « pourquoi tu n'ouvres pas Spotify ? ».
 */
const REFUSALS = [
    /(?<![a-z'])(?:ne\s+|n')?((?:(?:le|la|les|me|moi|y|en)\s+|l')*)([a-z]+)(?:-(?:le|la|les|moi))?\s+(?:surtout\s+)?(pas|jamais|rien)(?![a-z])((?:(?!\s(?:mais|plutot|juste|puis)\s)[^.,;:!?])*)(\??)/g,
    /(?<![a-z'])(?:ne\s+(?:surtout\s+)?(?:pas|jamais|rien)\s+|sans\s+|evite[rz]?\s+(?:de\s+|d')|pas\s+besoin\s+(?:de\s+|d'))((?:(?:le|la|les|y)\s+|l')*)([a-z]+)()((?:(?!\s(?:mais|plutot|juste|puis)\s)[^.,;:!?])*)(\??)/g
];
const NOT_AN_ORDER = /(?:(?<![a-z])(?:pourquoi|je|il|elle|on|ca|cela|ils|elles|qui)(?:\s+(?:tu|vous|jaris))?\s*)$/;
function forbiddenIn(text) {
    const found = [];
    let others = text;
    for (const refusal of REFUSALS) {
        others = others.replace(refusal, (whole, object, verb, word, rest, question, at, all) => {
            if (!POWER_VERBS.test(verb) && !OPEN_VERBS.test(verb) && !DO_VERBS.test(verb))
                return whole;
            if (question || NOT_AN_ORDER.test(all.slice(0, at)))
                return whole;
            const everything = DO_VERBS.test(verb) && (/(?:^|\s)l[ea]\s/.test(` ${object} `) || word === 'rien' || /^\s*(?:ca|cela)(?![a-z])/.test(rest)) && !/^\s*d'autre/.test(rest);
            found.push({ verb, rest, everything });
            return ' ';
        });
    }
    return { found, others };
}
const letters = (text) => text.replace(/[^a-z0-9]+/g, '');
/** Rendu au modèle à la place de l'action : elle n'a pas eu lieu, et il doit le savoir. */
export const FORBIDDEN_ACTION_RESULT = "Action NON faite : l'utilisateur a demandé de ne pas la faire. Réponds à sa demande sans appeler d'outil.";
export const ECHO_TYPING_RESULT = "Rien n'a été tapé : l'utilisateur te parle, il ne demande pas d'écrire sa phrase à l'écran. Réponds-lui.";
/** « Je m'appelle Tom et j'adore les fléchettes » : l'utilisateur se présente, et rien dans la phrase ne demande quoi que ce soit. */
const ABOUT_SELF = /^(?:(?:salut|bonjour|bonsoir|coucou|hey|jaris|moi|alors|euh)[\s,!.]+)*(?:je m'appelle|mon (?:nom|prenom) (?:est|c'est)|moi c'est|j'ai \d+ ans|j'(?:aime|adore|habite)|je (?:joue|travaille|vis|suis ne|fais (?:du|de la|des|de l')))(?![a-z])/;
const ASKS_SOMETHING = /(?<![a-z])(?:ouvr|lanc|demarr|mets|met|mettre|affich|montr|allum|ecout|regard|veux|voudr|aimerais|envie|besoin|peux|pourr|aide|fais-|fais[- ]moi|va sur)|\?/;
export const JUST_TALKING_RESULT = "Rien n'a été ouvert : l'utilisateur parle de lui, il ne demande pas d'ouvrir quelque chose. Réponds-lui.";
/**
 * L'appel d'outil que la demande elle-même interdit, avec ce qu'il faut dire au modèle ; `null` : rien à redire. `previous`
 * est le dernier échange : « Que dois-je écrire ? » puis « Bonjour à tous » est bien une dictée.
 */
export function refusedByRequest(request, tool, args, previous = '') {
    const text = instructionOf(request);
    if (tool === 'type_text') {
        const typed = letters(instructionOf(String(args.text ?? '')));
        const echoed = typed === letters(text) && text.trim().split(/\s+/).length >= 3;
        return echoed && !/ecri|tape|dict|saisi|texte|message|repond|mets|mettre/.test(instructionOf(previous)) ? ECHO_TYPING_RESULT : null;
    }
    if (tool !== 'shutdown_pc' && tool !== 'open_app')
        return null;
    // « Quel jeu j'ouvre ? » puis « j'adore les fléchettes » répond à la question.
    if (tool === 'open_app' && ABOUT_SELF.test(text.trim()) && !ASKS_SOMETHING.test(text) && !/(?<![a-z])(?:ouvr|lanc|demarr)/.test(instructionOf(previous)))
        return JUST_TALKING_RESULT;
    const { found, others } = forbiddenIn(text);
    if (!found.length)
        return null;
    if (tool === 'shutdown_pc') {
        if (found.some((entry) => entry.everything))
            return FORBIDDEN_ACTION_RESULT;
        if (!found.some((entry) => POWER_VERBS.test(entry.verb)))
            return null;
        // « N'éteins pas, redémarre » : ce qui reste de la phrase demande bien cette action-là.
        const restart = args.restart === true || String(args.restart).trim().toLowerCase() === 'true';
        return (restart ? /(?<![a-z])redemarr/ : /(?<![a-z])(?:etein|arret|coup(?:e|er)(?![a-z]))/).test(others) ? null : FORBIDDEN_ACTION_RESULT;
    }
    const app = letters(instructionOf(String(args.app_name ?? '')));
    if (app.length < 2)
        return null;
    // « Ouvrir Spotify ? Non, ne le fais pas » ; « ne lance pas Spotify » (mais « ne lance pas Spotify maintenant… lance Spotify »).
    if (found.some((entry) => entry.everything) && letters(text).includes(app))
        return FORBIDDEN_ACTION_RESULT;
    const named = found.some((entry) => OPEN_VERBS.test(entry.verb) && letters(entry.rest).includes(app));
    return named && !letters(others).includes(app) ? FORBIDDEN_ACTION_RESULT : null;
}
// --- Les recherches qui tournent en rond --------------------------------------------------------------------------------
/** Huit recherches suffisent à « trouve trois boulangeries et leur adresse mail » ; au-delà, c'est la même qui revient. */
const MAX_SEARCHES = 8;
const MAX_FRUITLESS_SEARCHES = 3;
/** Rendu au modèle à la place d'une recherche de trop. */
export const SEARCH_STOP_RESULT = 'Recherche NON faite : tu as déjà assez cherché pour cette demande. Réponds maintenant avec ce que tu as trouvé, ou fais ce ' +
    "qui reste à faire avec un autre outil ; si rien ne répond à la question, dis-le simplement.";
/**
 * Mesuré : un petit modèle relançait vingt fois la même recherche en changeant un mot (jusqu'à trois minutes d'attente),
 * qu'il ait déjà la réponse ou qu'il n'y en ait aucune. `fruitless` : les dernières recherches d'affilée sans résultat.
 */
export function searchedEnough(searches, fruitless) {
    return searches >= MAX_SEARCHES || fruitless >= MAX_FRUITLESS_SEARCHES;
}

// Copie de electron/services/noteSearch.ts, écrite par scripts/copy-request-guards.mjs : ne pas modifier ici.
/** Au plus ce nombre de notes rendues : au-delà, un petit modèle s'y perd. */
const MAX_FOUND = 3;
/** Mots qui ne désignent aucun sujet (français et anglais, les langues les plus employées avec Jaris). */
const EMPTY_WORDS = new Set(('a ai as au aux avec ce ces cet cette c d dans de des du elle en est et eu il ils j je l la le les leur lui m ma mais me mes moi mon ' +
    'n ne nos notre nous on ou par pas pour qu que quel quelle quels quelles qui quoi s sa sans ses son sur t ta te tes toi ton tu un ' +
    'une vos votre vous y deja quand comment combien sont etait appelle appellent habite the of my your is are what which who ' +
    'where when how for to in on and an it its me note notes').split(' '));
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** « voitures » et « voiture », « gâteaux » et « gâteau » : le même mot. */
const singular = (word) => (word.length > 3 ? word.replace(/[sx]$/, '') : word);
/** « l'anniversaire de ma mère » retrouve la note « Anniversaire de maman ». */
const SAME_WORD = { maman: 'mere', papa: 'pere', mamie: 'grandmere', papi: 'grandpere', papy: 'grandpere' };
const wordsOf = (text) => (plain(text).replace(/grands?[- ](mere|pere)s?/g, 'grand$1').match(/[\p{L}\p{N}]+/gu) ?? []).map(singular).map((word) => SAME_WORD[word] ?? word);
/** Le mot est-il dans le texte ? Un mot entier, ou le début d'un mot plus long quand il est assez long pour être sûr. */
function contains(words, text, wanted) {
    if (words.has(wanted))
        return true;
    // Chinois, japonais, thaï… : pas d'espaces entre les mots, le « mot » est cherché dans le texte.
    if (/[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff]/.test(wanted))
        return text.includes(wanted);
    return wanted.length >= 4 && [...words].some((word) => word.startsWith(wanted));
}
/**
 * Les notes qui répondent le mieux : celles qui contiennent le PLUS de mots cherchés, puis celles qui les ont dans leur
 * titre. Une note qui en contient moins que la meilleure n'est pas rendue (« code wifi » ne rapporte pas le code postal).
 */
export function searchNotes(query, notes) {
    const asked = [...new Set(wordsOf(query))];
    const useful = asked.filter((word) => !EMPTY_WORDS.has(word));
    const wanted = useful.length ? useful : asked;
    if (!wanted.length)
        return [];
    const scored = notes.map((note) => {
        const titleText = plain(note.title);
        const allText = `${titleText}\n${plain(note.content)}`;
        const titleWords = new Set(wordsOf(note.title));
        const allWords = new Set(wordsOf(`${note.title}\n${note.content}`));
        const matched = wanted.filter((word) => contains(allWords, allText, word)).length;
        const inTitle = wanted.filter((word) => contains(titleWords, titleText, word)).length;
        return { note, matched, inTitle };
    });
    const best = Math.max(0, ...scored.map((entry) => entry.matched));
    if (!best)
        return [];
    const kept = scored.filter((entry) => entry.matched === best).sort((a, b) => b.inTitle - a.inTitle);
    // Un titre qui porte tout le sujet répond seul, comme avant (« voiture » → la note Voiture, pas chaque note qui en parle).
    const named = kept.filter((entry) => entry.inTitle === best);
    return (named.length ? named : kept).slice(0, MAX_FOUND).map((entry) => entry.note);
}
