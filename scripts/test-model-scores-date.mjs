import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { REAL_SCORES_MODULE } from './verified-scores-for-tests.mjs'

/**
 * Étape 556 (Léo : « mets dernière actualisation du tableau le … et on change chaque fois qu'on ajoute ou change des
 * scores ») : la date affichée en haut du Classement (`SCORES_SOURCE.readOn`) doit suivre la table des notes. Une note
 * ajoutée, retirée ou changée change l'empreinte ; tant que `SCORES_TABLE_CHECK` n'est pas remis à jour (avec la date),
 * ce test échoue et dit quoi faire.
 */
function fingerprint(table) {
  const canonical = JSON.stringify(Object.keys(table).sort().map((model) => [model, table[model].intelligence]))
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12)
}

test('la date « Dernière mise à jour du tableau » suit chaque changement de note', () => {
  const { MODEL_SCORES, SCORES_SOURCE, SCORES_TABLE_CHECK } = REAL_SCORES_MODULE
  const now = fingerprint(MODEL_SCORES)
  assert.equal(
    SCORES_TABLE_CHECK.fingerprint,
    now,
    `Les notes ont changé : mets SCORES_SOURCE.readOn à la date du jour (shared/modelScores.ts), puis SCORES_TABLE_CHECK à { fingerprint: '${now}', readOn: <la même date> }.`
  )
  assert.equal(SCORES_TABLE_CHECK.readOn, SCORES_SOURCE.readOn, 'la date affichée n’a pas été changée avec les notes')
  assert.match(SCORES_SOURCE.readOn, /^\d{4}-\d{2}-\d{2}$/)
})

test('l’empreinte change dès qu’une note, un modèle ajouté ou retiré change', () => {
  const table = { a: { sourceName: 'A', intelligence: 5 }, b: { sourceName: 'B', intelligence: 7 } }
  const base = fingerprint(table)
  assert.notEqual(fingerprint({ ...table, a: { sourceName: 'A', intelligence: 6 } }), base, 'note changée')
  assert.notEqual(fingerprint({ ...table, c: { sourceName: 'C', intelligence: 1 } }), base, 'modèle ajouté')
  assert.notEqual(fingerprint({ a: table.a }), base, 'modèle retiré')
  assert.equal(fingerprint({ b: table.b, a: table.a }), base, 'l’ordre des lignes ne compte pas')
})
