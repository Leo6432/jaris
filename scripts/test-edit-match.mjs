import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 561 : retrouver le passage à remplacer même recopié imparfaitement par un petit modèle (editMatch.ts). Chaque
 * cas reproduit une erreur de recopie réelle ou documentée (Aider, OpenCode) ; un passage ambigu n'est JAMAIS deviné.
 */
const { planEdit, isEditFailure, stripLineNumbers, closestLines, splitLabelledEdit } = loadTsModule('electron/services/editMatch.ts')

const ok = (result) => {
  assert.equal(isEditFailure(result), false, JSON.stringify(result))
  return result
}

const FILE = ['function score(points) {', '  if (points > 10) {', '    return "gagné"', '  }', '  return "perdu"', '}', ''].join('\n')

test('passage exact : remplacé tel quel', () => {
  const result = ok(planEdit(FILE, 'return "perdu"', 'return "encore"'))
  assert.equal(result.strategy, 'exact')
  assert.match(result.updated, /return "encore"/)
})

test('fichier Windows (CRLF) recopié avec de simples retours à la ligne', () => {
  const crlf = FILE.replace(/\n/g, '\r\n')
  const result = ok(planEdit(crlf, '  if (points > 10) {\n    return "gagné"', '  if (points > 20) {\n    return "bravo"'))
  assert.match(result.updated, /points > 20\) \{\r\n    return "bravo"/)
  assert.ok(!/[^\r]\n/.test(result.updated), 'aucune fin de ligne Unix glissée dans un fichier Windows')
})

test('numéros de ligne de read_file recopiés : retirés du passage ET du remplacement', () => {
  const result = ok(planEdit(FILE, '2|   if (points > 10) {\n3|     return "gagné"', '2|   if (points > 5) {\n3|     return "gagné"'))
  assert.equal(result.strategy, 'line-numbers')
  assert.match(result.updated, /^ {2}if \(points > 5\) \{$/m)
  assert.ok(!/\d\|/.test(result.updated))
})

test('indentation oubliée : retrouvé, et le remplacement reprend l’indentation du fichier', () => {
  const result = ok(planEdit(FILE, 'if (points > 10) {\n  return "gagné"\n}', 'if (points > 10) {\n  return "champion"\n}'))
  assert.match(result.updated, /^ {2}if \(points > 10\) \{\n {4}return "champion"\n {2}\}$/m)
})

test('espaces en trop au milieu d’une ligne', () => {
  const result = ok(planEdit(FILE, 'if (points  >  10)   {', 'if (points >= 10) {'))
  assert.match(result.updated, /if \(points >= 10\) \{/)
})

test('guillemets typographiques au lieu de droits', () => {
  const result = ok(planEdit(FILE, 'return “perdu”', 'return "raté"'))
  assert.match(result.updated, /return "raté"/)
})

test('lignes vides en trop autour du passage : le remplacement ne les ajoute pas', () => {
  const result = ok(planEdit(FILE, '\n\n  return "perdu"\n\n', '\n  return "nul"\n'))
  assert.equal(result.updated, FILE.replace('return "perdu"', 'return "nul"'))
})

test('une ligne du milieu recopiée de travers : retrouvé par le début et la fin du bloc', () => {
  const big = ['function a() {', '  const x = compute(1, 2, 3)', '  const y = other(x)', '  log(x, y)', '  return x + y', '}'].join('\n')
  const result = ok(planEdit(big, 'function a() {\n  const x = compute(1, 2, 3)\n  const y = othr(x)\n  log(x, y)\n  return x + y\n}', 'function a() {\n  return 0\n}'))
  assert.equal(result.strategy, 'anchors')
  assert.equal(result.updated, 'function a() {\n  return 0\n}')
})

test('un passage présent deux fois n’est jamais deviné ; replace_all les remplace tous', () => {
  const twice = 'a = 1\nb = 1\na = 1\n'
  const failure = planEdit(twice, 'a = 1', 'a = 2')
  assert.equal(failure.reason, 'ambiguous')
  assert.equal(failure.count, 2)
  const all = ok(planEdit(twice, 'a = 1', 'a = 2', true))
  assert.equal(all.updated, 'a = 2\nb = 1\na = 2\n')
  assert.equal(all.count, 2)
})

test('ambigu avec une stratégie souple aussi (deux blocs identiques à l’indentation près)', () => {
  const text = 'if (x) {\n  go()\n}\n  if (x) {\n    go()\n  }\n'
  const failure = planEdit(text, 'if (x) {\n go()\n}', 'if (y) {\n go()\n}')
  assert.equal(isEditFailure(failure), true)
  assert.equal(failure.reason, 'ambiguous')
})

test('introuvable : les lignes les plus proches, numérotées ; « déjà fait » quand le nouveau texte y est', () => {
  const failure = planEdit(FILE, 'if (pts > 10) {\n    return "gagne"', 'x')
  assert.equal(failure.reason, 'notFound')
  assert.match(failure.closest, /2\| {3}if \(points > 10\) \{/)
  assert.match(failure.closest, /3\| {5}return "gagné"/)
  const done = planEdit(FILE, 'return "fini"', 'return "perdu"')
  assert.equal(done.reason, 'notFound')
  assert.equal(done.alreadyApplied, true)
})

test('rien de proche : pas de fausse piste', () => {
  assert.equal(closestLines(FILE, 'zzzz qqqq wwww'), null)
  assert.equal(planEdit(FILE, '', 'x').reason, 'empty')
})

test('stripLineNumbers ne touche pas un texte dont une seule ligne commence par un nombre', () => {
  assert.equal(stripLineNumbers('12: ok\nsuite'), '12: ok\nsuite')
  assert.equal(stripLineNumbers('  7| a\n  8| b'), 'a\nb')
})

test('Python : un bloc recopié trop indenté est remis au bon niveau', () => {
  const py = 'def f():\n    if ok:\n        run()\n    return 1\n'
  const result = ok(planEdit(py, '        if ok:\n            run()', '        if ok:\n            run()\n            log()'))
  assert.equal(result.updated, 'def f():\n    if ok:\n        run()\n        log()\n    return 1\n')
})

// Étape 590 — vu en vrai avec qwen3.5:4b (banc de mesure) : l'ancien passage et le nouveau dans UN seul bloc.
test('étape 590 : un seul bloc avec « Passage actuel » puis « Nouveau passage » → découpé ; du vrai code ne l’est jamais', () => {
  const real = [
    '// Passage actuel (à remplacer) :',
    'export function formatDuration(totalSeconds) {',
    "  parts.push(seconds + ' s')",
    '}',
    '',
    '// Nouveau passage :',
    'export function formatDuration(totalSeconds) {',
    "  if (hours > 0) parts.push(hours + ' h')",
    '}',
    ''
  ].join('\n')
  assert.equal(JSON.stringify(splitLabelledEdit(real)), JSON.stringify({
    oldText: "export function formatDuration(totalSeconds) {\n  parts.push(seconds + ' s')\n}",
    newText: "export function formatDuration(totalSeconds) {\n  if (hours > 0) parts.push(hours + ' h')\n}"
  }))
  // Autres étiquettes courantes, dans d'autres langages et langues.
  assert.equal(JSON.stringify(splitLabelledEdit('# Avant :\nx = 1\n# Après :\nx = 2')), JSON.stringify({ oldText: 'x = 1', newText: 'x = 2' }))
  assert.equal(JSON.stringify(splitLabelledEdit('OLD:\na\nNEW:\nb')), JSON.stringify({ oldText: 'a', newText: 'b' }))
  assert.equal(JSON.stringify(splitLabelledEdit('<!-- Ancien -->\n<p>a</p>\n<!-- Nouveau -->\n<p>b</p>')), JSON.stringify({ oldText: '<p>a</p>', newText: '<p>b</p>' }))
  // La forme d'Aider.
  assert.equal(JSON.stringify(splitLabelledEdit('<<<<<<< SEARCH\nold()\n=======\nnew()\n>>>>>>> REPLACE')), JSON.stringify({ oldText: 'old()', newText: 'new()' }))
  // Un remplacement vide (suppression du passage) reste possible.
  assert.equal(JSON.stringify(splitLabelledEdit('// Ancien :\nlog(x)\n// Nouveau :\n')), JSON.stringify({ oldText: 'log(x)', newText: '' }))

  // Jamais sur un passage ordinaire : un commentaire qui n'est pas une étiquette en tête, du code qui contient
  // « old » ou « new », une seule étiquette, une étiquette qui n'est pas la première ligne.
  for (const code of [
    'const oldValue = 1\nconst newValue = 2',
    '// Calcule le total\nfunction total() {}\n// Nouveau : arrondi\nreturn 1',
    '// Passage actuel :\nfoo()',
    'foo()\n// Ancien :\na\n// Nouveau :\nb',
    '// avant de commencer, on vérifie que la liste est triée et que chaque élément est bien un nombre entier positif\na\n// après\nb',
    ''
  ]) assert.equal(splitLabelledEdit(code), null, code)
})
