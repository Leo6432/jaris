import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import { searchNotes as benchmarkSearchNotes } from './benchmark-guards.mjs'

/**
 * Étape 606 : la mémoire est cherchée dans le TEXTE des notes, plus seulement dans leur titre. Avant, « quel est le code
 * du wifi ? » ne trouvait rien si la note s'appelait « Maison ».
 */
const { searchNotes } = loadTsModule('electron/services/noteSearch.ts')

const NOTES = [
  { title: 'Maison', content: '# Maison\n\nLe code du wifi est jaris-4521. Le code postal est 35000.' },
  { title: 'Voiture', content: '# Voiture\n\nClio grise, contrôle technique en mars.' },
  { title: 'Vacances', content: '# Vacances\n\nPartir en voiture à Bénodet, départ le 12 août.' },
  { title: 'Sœur', content: '# Sœur\n\nCamille, anniversaire le 3 mai, aime les échecs.' },
  { title: 'Anniversaire de maman', content: '# Anniversaire de maman\n\nLe 14 mars.' },
  { title: 'Travail', content: '# Travail\n\nMot de passe du serveur : hortensia.' }
]
const found = (query, notes = NOTES) => searchNotes(query, notes).map((note) => note.title)

const CASES = [
  ['wifi', ['Maison'], 'un mot du texte, absent du titre'],
  ['le code du WiFi', ['Maison'], 'petits mots ignorés, majuscules sans importance'],
  ['voiture', ['Voiture'], 'le titre qui porte tout le sujet répond seul, pas chaque note qui en parle'],
  ['voitures', ['Voiture'], 'le pluriel'],
  ['benodet', ['Vacances'], 'sans les accents'],
  ["C'est quand déjà l'anniversaire de ma mère ?", ['Anniversaire de maman'], 'une question entière'],
  ['ma mère', ['Anniversaire de maman'], '« mère » et « maman » sont la même personne'],
  ["C'est quoi déjà mon code wifi ?", ['Maison'], 'une question entière'],
  ['anniversaire de Camille', ['Sœur'], 'la note qui contient le plus de mots'],
  ['serveur mot de passe', ['Travail'], 'dans le désordre'],
  ['plombier', [], 'rien ne parle du sujet : aucune note au hasard'],
  ['', [], 'recherche vide'],
  ['?!', [], 'aucun mot'],
  ['wif', [], 'un bout de mot trop court pour être sûr']
]
for (const [query, titles, why] of CASES) {
  test(`mémoire : « ${query} » → ${titles.join(', ') || 'rien'} (${why})`, () => assert.deepEqual(found(query), titles))
}

test('mémoire : trois notes au plus, et une langue sans espaces entre les mots se cherche aussi', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ title: `Projet ${i}`, content: 'le jardin partagé' }))
  assert.equal(found('jardin', many).length, 3)
  assert.deepEqual(found('誕生日', [{ title: '家族', content: '母の誕生日は五月三日です' }, { title: '車', content: '灰色の車' }]), ['家族'])
})

test('la copie du test des modèles (benchmark-guards.mjs) trouve exactement les mêmes notes', () => {
  for (const [query] of CASES) {
    assert.deepEqual(benchmarkSearchNotes(query, NOTES).map((note) => note.title), found(query), query)
  }
})
