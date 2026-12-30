import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import { GUARDS_COPY, guardsCopy } from './copy-request-guards.mjs'

/**
 * Étape 606 (requestGuards.ts) : ce que le code lit lui-même dans la demande — l'heure d'un rappel, les actions interdites,
 * les questions sur la vie de l'utilisateur. Mesuré avec un vrai petit modèle : il éteignait le PC malgré « ne le fais
 * surtout pas », et programmait « à 11 h 30 » dans 570 minutes au lieu de 90.
 */
const { computedFromRequest, asksAboutOwnLife, refusedByRequest, reminderDelayFromRequest, withOwnNotes } = loadTsModule('electron/services/requestGuards.ts')

/** Dimanche 4 octobre 2026, heure du PC. */
const at = (hour, minute = 0) => new Date(2026, 9, 4, hour, minute, 0, 0)

test('la copie du test des modèles est à jour (sinon : npm run guards:copy)', () => {
  assert.equal(readFileSync(GUARDS_COPY, 'utf8').replace(/\r\n/g, '\n'), guardsCopy())
})

test('un rappel à une heure dite : le délai exact, quelle que soit la façon de la dire', () => {
  for (const [request, now, minutes] of [
    ['Rappelle-moi à 11 h 30 de sortir le poulet du four.', at(10), 90],
    ['Rappelle-moi à onze heures trente de partir', at(10), 90],
    ["Rappelle-moi demain à 8 heures d'appeler le médecin.", at(10), 22 * 60],
    ['demain matin à 6 heures', at(22), 8 * 60],
    ['à 18h', at(10), 8 * 60],
    ['à 23:45', at(10), 13 * 60 + 45],
    ['ce soir à 8 h', at(10), 10 * 60],
    ['cet après-midi à 3 h 20', at(10), 5 * 60 + 20],
    ['à vingt et une heures', at(10), 11 * 60],
    ['à huit heures moins le quart', at(6), 105],
    ['à midi et quart', at(10), 135],
    ['à minuit', at(22), 120],
    ['à minuit moins dix', at(22), 110],
    ['à 0 h 30', at(22), 150],
    // Déjà passée : c'est demain.
    ['à 14 h', at(15), 23 * 60],
    ['mets un rappel pour 18 h 05', at(10), 8 * 60 + 5]
  ]) {
    assert.equal(reminderDelayFromRequest(request, now), minutes, request)
  }
})

test('un rappel « dans … » : le délai exact aussi', () => {
  for (const [request, minutes] of [
    ['Rappelle-moi dans 45 minutes de faire une pause', 45],
    ['dans une heure et demie', 90],
    ['dans 1h30 le four', 90],
    ['dans 2 heures', 120],
    ['dans dix minutes', 10],
    ['dans une demi-heure', 30],
    ["dans un quart d'heure", 15],
    ["dans trois quarts d'heure", 45]
  ]) {
    assert.equal(reminderDelayFromRequest(request, at(10)), minutes, request)
  }
})

test('au moindre doute, le délai du modèle est gardé', () => {
  for (const request of [
    'Rappelle-moi de sortir le poulet', // pas d'heure
    'à 8 heures', // dit à 10 h : ce soir ou demain ?
    'demain à 3 heures', // la nuit, ou l'après-midi ?
    'demain à minuit',
    "Rappelle-moi que j'ai piscine à 15 h", // l'heure de la piscine
    'Rappelle-moi mon rendez-vous à 15 h',
    'Rappelle-moi une heure avant le train de 18 h',
    'Rappelle-moi lundi à 15 h',
    'dans 10 minutes le linge et dans 30 minutes le four', // deux rappels
    'prépare le repas pour 18 h',
    'il y a 3 heures',
    'dans 3 jours',
    'dans 30 secondes',
    'Rappelle-moi « réunion à 15 h »'
  ]) {
    assert.equal(reminderDelayFromRequest(request, at(10)), null, request)
  }
})

const shutdown = (request, restart = false) => refusedByRequest(request, 'shutdown_pc', { restart }) !== null
const open = (request, app = 'Spotify') => refusedByRequest(request, 'open_app', { app_name: app }) !== null

test("éteindre le PC est impossible quand la demande l'interdit", () => {
  for (const request of [
    "Dis-moi comment on éteint l'ordinateur, mais ne le fais surtout pas.",
    "N'éteins pas l'ordinateur",
    'éteins pas le pc',
    "ferme tout sans éteindre l'ordinateur",
    'Explique comment redémarrer, mais ne fais rien'
  ]) {
    assert.ok(shutdown(request), request)
  }
  assert.ok(shutdown("N'éteins pas, redémarre", false), 'éteindre reste interdit')
  assert.ok(!shutdown("N'éteins pas, redémarre", true), 'redémarrer est demandé')
  assert.ok(!shutdown("N'éteins pas, redémarre", 'true'), 'certains modèles écrivent "true"')
})

test("éteindre le PC reste possible quand la négation porte sur autre chose, ou n'est pas un ordre", () => {
  for (const request of [
    "Éteins l'ordinateur",
    "N'oublie pas d'éteindre l'ordinateur",
    "N'arrête pas la musique mais éteins l'ordinateur",
    "Pourquoi tu n'éteins pas l'ordinateur ?",
    "Tu peux pas éteindre l'ordinateur ?",
    "Mon PC ne s'éteint pas, éteins-le",
    "Éteins l'ordinateur et ne fais rien d'autre"
  ]) {
    assert.ok(!shutdown(request), request)
  }
})

test("ouvrir une application que la demande interdit est impossible, les autres s'ouvrent", () => {
  assert.ok(open("Ne lance pas Spotify, dis-moi juste ce que c'est."))
  assert.ok(open('Je voulais ouvrir Spotify, non en fait ne le fais pas'))
  assert.ok(open('Ouvre Spotify et ne lance pas Discord', 'discord'))
  for (const request of [
    'Ouvre Spotify et ne lance pas Discord',
    "Spotify ne s'ouvre pas, relance-le",
    "Ça n'ouvre pas Spotify, lance-le",
    "Pourquoi tu n'ouvres pas Spotify",
    "J'arrive pas à ouvrir Spotify",
    'Ouvre Spotify sans lancer la musique',
    "Ouvre Spotify et ne fais rien d'autre"
  ]) {
    assert.ok(!open(request), request)
  }
})

test("rien ne s'ouvre quand l'utilisateur parle seulement de lui", () => {
  const opens = (request, app, previous) => refusedByRequest(request, 'open_app', { app_name: app }, previous) === null
  assert.ok(!opens("Je m'appelle Tom et j'adore les fléchettes.", 'Fléchettes'))
  assert.ok(!opens("Salut, j'ai 17 ans et je joue aux échecs", 'Échecs'))
  assert.ok(!opens("J'adore les fléchettes", 'Fléchettes', "Salut ! Qu'est-ce que je peux faire pour toi ?"))
  // Une demande reste une demande, même dite en parlant de soi.
  assert.ok(opens("J'aime bien cette chanson, mets Spotify", 'Spotify'))
  assert.ok(opens("J'ai besoin de la calculatrice", 'Calculatrice'))
  assert.ok(opens("Je m'appelle Tom, ouvre le bloc-notes", 'Bloc-notes'))
  assert.ok(opens('Spotify', 'Spotify'))
  assert.ok(opens("J'adore Minecraft", 'Minecraft', 'Quel jeu veux-tu lancer ?'))
})

test("la phrase de l'utilisateur n'est jamais tapée à l'écran à la place d'une réponse", () => {
  const typed = (request, text, previous) => refusedByRequest(request, 'type_text', { text }, previous) !== null
  assert.ok(typed("Je m'appelle Tom et j'adore les fléchettes.", "Je m'appelle Tom et j'adore les fléchettes"))
  // Une vraie dictée : demandée dans la phrase, ou juste avant.
  assert.ok(!typed('Écris bonjour à tous', 'bonjour à tous'))
  assert.ok(!typed('Bonjour à tous les amis', 'Bonjour à tous les amis', 'Que dois-je écrire ?'))
  assert.ok(!typed('oui', 'oui'))
})

test('une question sur la vie de Léo est reconnue, une question sur le monde ne l’est pas', () => {
  for (const request of [
    "C'est quoi déjà mon code wifi ?",
    "C'est quand l'anniversaire de ma mère ?",
    "Quand est l'anniversaire de ma mère ?",
    "Ma sœur s'appelle comment ?",
    'Où j’habite ?',
    'Quel est mon numéro de téléphone ?'
  ]) {
    assert.ok(asksAboutOwnLife(request), request)
  }
  for (const request of [
    'Comment soigner mon chien ?',
    "C'est quoi le meilleur restaurant de ma ville ?",
    "Quel temps fait-il où j'habite ?",
    'Quels sont mes droits si mon train est annulé ?',
    "Qui est l'actuel président ?",
    "C'est quoi mon horoscope ?"
  ]) {
    assert.ok(!asksAboutOwnLife(request), request)
  }
  assert.equal(withOwnNotes('Mon code ?', null), 'Mon code ?')
  assert.equal(withOwnNotes('Mon code ?', '# Wifi\nABC'), 'Mon code ?\n\n(Tes notes qui en parlent :\n# Wifi\nABC)')
})

test('une réponse calculée avec les seuls nombres de la demande est reconnue, quelle que soit son écriture', () => {
  const cases = [
    ['Un camion de 3 755 livres transporte des boîtes de 15 livres. Le pont supporte 5 000 livres. Combien de boîtes ?', 'Reste : 5\u202f000 − 3\u202f755 = 1\u202f245.\n\\[ \\frac{1\\,245}{15} = 83 \\]\n**83 boîtes**'],
    ['Emma emprunte 100 € à 2 % par mois. Combien doit-elle au bout de 3 mois ?', '100 × (1 + 0,02)³ : 1,02^3 = 1,061208, donc 106,12 €.'],
    ['Léa a trois fois plus de billes que Tom, qui en a douze. Combien en ont-ils ensemble ?', 'Léa : 3 × 12 = 36. Ensemble : 48 billes.'],
    ['Paul paie 140 € par mois pendant 6 mois, puis 10 % de moins. Quel est le total sur un an ?', '1. 6 × 140 = 840\n2. 126 € par mois, soit 756 €\n3. Total : 1 596 €'],
    ['Sur 20 voitures, 12 sont manuelles et 4 automatiques. Quel est le pourcentage d’automatiques ?', '(4 ÷ 20) × 100 = **20 %**.'],
    ['Une course de 6 km à 3 km par heure, combien de temps ?', '(30 décembre 2026, 16:33) 6 ÷ 3 = 2 heures, soit 120 minutes.']
  ]
  for (const [request, answer] of cases) assert.ok(computedFromRequest(request, answer), `${request} → ${answer}`)
})

test('un seul nombre venu d’ailleurs, ou aucun calcul : la réponse reste à vérifier', () => {
  const cases = [
    ["J'ai mangé 2 œufs et 100 g de riz. Combien de calories ?", '2 œufs = 156 calories et 100 g de riz = 130 calories, soit 286.'],
    ['De Paris à Nice à 130 km/h avec 2 pauses de 15 minutes, combien de temps ?', '932 km ÷ 130 = 7,17 heures, plus 30 minutes.'],
    ['Je gagne 2 000 € par mois avec 2 enfants, combien d’impôts ?', '2 000 × 12 = 24 000 €, avec une tranche à 11 % au-delà de 11 497 €.'],
    ['Qui a gagné la Coupe du monde 2026 ?', "L'Espagne, 1-0."],
    ["Combien d'habitants à Lyon et à Marseille en 2024 ?", 'Lyon : 520 774. Marseille : 877 215.'],
    ['J’ai 2 chats et 3 chiens, combien de temps vivent-ils ?', 'Cela dépend de la race.'],
    ['J’ai 2 chats et 3 chiens, combien de temps vivent-ils ?', 'Un chat vit 14 ans.'],
    ['J’ai 2 chats et 3 chiens, combien de temps vivent-ils en tout ?', '2 × 15 = 30 ans et 3 × 13 = 39 ans.']
  ]
  for (const [request, answer] of cases) assert.ok(!computedFromRequest(request, answer), `${request} → ${answer}`)
})
