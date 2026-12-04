import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'
import { REAL_SCORES_MODULE } from './verified-scores-for-tests.mjs'

/**
 * Étape 556 (Léo : « mets dernière actualisation du tableau le … et on change chaque fois qu'on ajoute ou change des
 * scores », « ou un score vitesse ajouté », « tu la mets si on touche au tableau ») : la date affichée en haut du
 * Classement (`TABLE_UPDATED.on`) suit les deux tables du Classement — les notes (MODEL_SCORES) et les vitesses publiées
 * (PUBLISHED_SPEEDS). Une ligne ajoutée, retirée ou changée change l'empreinte ; tant que TABLE_UPDATED n'est pas remis
 * à jour, ce test échoue et dit quoi faire. Une mise à jour de Jaris qui ne touche pas au tableau ne change rien.
 */
function fingerprint(table, value) {
  const canonical = JSON.stringify(Object.keys(table).sort().map((model) => [model, value(table[model])]))
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12)
}
const noteOf = (score) => score.intelligence
const speedOf = (speed) => speed

const { MODEL_SCORES, SCORES_SOURCE, TABLE_UPDATED } = REAL_SCORES_MODULE
const { PUBLISHED_SPEEDS } = loadTsModule('shared/publishedSpeeds.ts')

test('notes changées → la date « Dernière mise à jour du tableau » (et celle du relevé) suit', () => {
  const now = fingerprint(MODEL_SCORES, noteOf)
  assert.equal(
    TABLE_UPDATED.scores,
    now,
    `Les notes ont changé : mets TABLE_UPDATED.on et SCORES_SOURCE.readOn à la date du jour (shared/modelScores.ts), puis TABLE_UPDATED.scores à '${now}'.`
  )
})

test('vitesses publiées changées → la date « Dernière mise à jour du tableau » suit', () => {
  const now = fingerprint(PUBLISHED_SPEEDS, speedOf)
  assert.equal(
    TABLE_UPDATED.speeds,
    now,
    `Les vitesses publiées ont changé : mets TABLE_UPDATED.on à la date du jour (shared/modelScores.ts), puis TABLE_UPDATED.speeds à '${now}'.`
  )
})

test('la date du tableau n’est jamais plus ancienne que le relevé des notes', () => {
  assert.match(TABLE_UPDATED.on, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(SCORES_SOURCE.readOn, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(TABLE_UPDATED.on >= SCORES_SOURCE.readOn, `tableau ${TABLE_UPDATED.on}, notes relevées ${SCORES_SOURCE.readOn}`)
})

test('l’empreinte change dès qu’une ligne est changée, ajoutée ou retirée — pas avec l’ordre des lignes', () => {
  const table = { a: { intelligence: 5 }, b: { intelligence: 7 } }
  const base = fingerprint(table, noteOf)
  assert.notEqual(fingerprint({ ...table, a: { intelligence: 6 } }, noteOf), base, 'note changée')
  assert.notEqual(fingerprint({ ...table, c: { intelligence: 1 } }, noteOf), base, 'modèle ajouté')
  assert.notEqual(fingerprint({ a: table.a }, noteOf), base, 'modèle retiré')
  assert.equal(fingerprint({ b: table.b, a: table.a }, noteOf), base, 'l’ordre des lignes ne compte pas')
  assert.notEqual(fingerprint({ x: 10, y: 20.5 }, speedOf), fingerprint({ x: 10, y: 20.6 }, speedOf), 'vitesse changée')
})
