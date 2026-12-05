import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 561 : les échanges précédents d'une conversation du mode Code, donnés au modèle (« corrige-le » doit savoir de
 * quoi on parle) — construits par l'écran (historyOf), revérifiés par le main (sanitizeCodeHistory) avant le modèle.
 */
const shared = loadTsModule('shared/codeConversations.ts')
const { historyOf } = loadTsModule('src/lib/codeConversations.ts', { '../../shared/codeConversations': shared })

test('historyOf : chaque demande avec la réponse de Jaris, ou les fichiers changés, ou l’arrêt', () => {
  const turns = [
    { id: 1, kind: 'note', text: 'Téléchargement du modèle…' },
    { id: 2, kind: 'user', text: 'un jeu snake', image: 'data:image/png;base64,AAAA' },
    { id: 3, kind: 'activity', activity: { kind: 'create', path: 'index.html' } },
    { id: 4, kind: 'worked', durationMs: 1000 },
    { id: 5, kind: 'changes', files: [{ path: 'index.html', kind: 'added', added: 10, removed: 0 }] },
    { id: 6, kind: 'user', text: 'pourquoi ça plante ?' },
    { id: 7, kind: 'reply', text: 'La fonction lancer manquait.' },
    { id: 8, kind: 'reply', text: 'Je l’ai ajoutée.' },
    { id: 9, kind: 'user', text: 'ajoute un score' },
    { id: 10, kind: 'worked', durationMs: 500, stopped: true }
  ]
  assert.equal(
    JSON.stringify(historyOf(turns)),
    JSON.stringify([
      { request: 'un jeu snake', reply: 'index.html (créé)' },
      { request: 'pourquoi ça plante ?', reply: 'La fonction lancer manquait.\nJe l’ai ajoutée.' },
      { request: 'ajoute un score', reply: '(arrêté avant la fin)' }
    ])
  )
  assert.equal(historyOf(turns, 1).length, 1)
  assert.equal(historyOf([]).length, 0)
})

test('sanitizeCodeHistory : forme, nombre et longueur revérifiés ; le reste ignoré sans erreur', () => {
  const long = 'x'.repeat(5000)
  const clean = shared.sanitizeCodeHistory([
    { request: 'a', reply: 'b' },
    null,
    'texte',
    ['tableau'],
    { request: '   ', reply: 'sans demande' },
    { request: long, reply: 42 },
    ...Array.from({ length: 10 }, (_, index) => ({ request: `r${index}`, reply: '' }))
  ])
  assert.equal(clean.length, 6)
  assert.deepEqual(clean.map((entry) => entry.request), ['r4', 'r5', 'r6', 'r7', 'r8', 'r9'])
  const kept = shared.sanitizeCodeHistory([{ request: long, reply: 42 }])
  assert.equal(kept[0].request.length, 1000)
  assert.equal(kept[0].reply, '')
  assert.equal(shared.sanitizeCodeHistory('nope').length, 0)
})
