import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as fsPromises from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 590 (Léo : « et aussi des skills, non ? ») : les fiches de consignes du mode Code — une dizaine fournies,
 * chargées seulement quand la demande y correspond (au plus deux). Étape 592 : plus de fiches de l'utilisateur.
 */
const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const skills = loadTsModule('shared/codeSkills.ts')
const ids = (list) => list.map((entry) => entry.id)
const match = (request, paths = []) => ids(skills.matchSkills(skills.BUILTIN_CODE_SKILLS, request, paths))

test('fiches fournies : une dizaine, noms uniques sans espace, une ligne de description, une vraie fiche', () => {
  const list = skills.BUILTIN_CODE_SKILLS
  assert.ok(list.length >= 10, `${list.length} fiches`)
  assert.equal(new Set(ids(list)).size, list.length)
  for (const entry of list) {
    assert.match(entry.id, /^[a-z0-9-]+$/)
    assert.ok(entry.description.length > 20 && entry.description.length < 140 && !entry.description.includes('\n'), entry.id)
    assert.ok(entry.body.length > 200 && entry.body.length < 2500, `${entry.id} : ${entry.body.length} caractères`)
    assert.ok(entry.request, `${entry.id} : sans mots de la demande, elle ne se chargerait jamais seule`)
    assert.equal(entry.source, 'builtin')
  }
})

test('la bonne fiche pour la demande — accents et majuscules ignorés, au plus deux, rien pour une demande sans rapport', () => {
  assert.deepEqual(match('sum([1, 2, 3]) renvoie 3 au lieu de 6. Corrige le bug.'), ['bug'])
  assert.deepEqual(match('Répare : ça ne marche plus'), ['bug'])
  assert.deepEqual(match('Renomme la fonction calc en computeTotal partout'), ['renommer'])
  assert.deepEqual(match('Ajoute une fonction titleCase dans src/text.js'), ['ajout'])
  assert.deepEqual(match('écris des tests pour cart.js'), ['tests-js'])
  assert.deepEqual(match('Fais-moi un jeu de snake'), ['jeu'])
  assert.deepEqual(match('crée un composant React pour la liste'), ['react'])
  assert.deepEqual(match('Ajoute une route à mon API Express'), ['ajout', 'api-node'], 'le sujet cité en premier passe devant')
  assert.equal(match('corrige le bug du test de la page web en css avec react').length, 2, 'jamais plus de deux')
  assert.deepEqual(match('bonjour, ça va ?'), [])
  assert.deepEqual(match(''), [])
  // Un mot DANS un autre ne compte pas (« contest » n'est pas « test », « typer » n'est pas « type »).
  assert.deepEqual(match('explique le contest'), [])
})

test('le type des fichiers du projet ne charge une fiche que si la demande change du code', () => {
  assert.deepEqual(match('mets le titre en rouge', ['index.html', 'style.css']), ['page-web', 'css'])
  assert.deepEqual(match('que fait ce projet ?', ['index.html', 'style.css']), [], 'une question ne charge rien')
  assert.deepEqual(match('corrige le bug du score', ['app.py']), ['bug', 'python'], 'les mots de la demande passent avant le type de fichiers')
})

// Étape 592 (Léo : « enlève fiche skill ») : plus de bouton ni de dossier de fiches de l'utilisateur ; les fiches
// fournies restent. Le mode d'emploi déposé par la 0.105.0 est effacé, jamais une fiche écrite par l'utilisateur.
test('étape 592 : bouton et dossier des fiches retirés partout ; mode d’emploi effacé, fiches de l’utilisateur gardées', async () => {
  const read = (...parts) => readFileSync(path.join(projectRoot, ...parts), 'utf8')
  assert.equal(existsSync(path.join(projectRoot, 'electron', 'services', 'codeSkills.ts')), false)
  for (const parts of [['shared', 'ipc.ts'], ['electron', 'preload.ts'], ['electron', 'main.ts'], ['src', 'global.d.ts'], ['src', 'components', 'CodePanel.tsx']]) {
    assert.doesNotMatch(read(...parts), /openCodeSkillsFolder|code\.skills\./, parts.join('/'))
  }
  assert.doesNotMatch(read('shared', 'i18n', 'fr.ts'), /"code\.skills\.|changelog\.v01050\.skills/)
  assert.equal(typeof skills.parseUserSkill, 'undefined')
  for (const file of ['folderSession.ts', 'githubSession.ts']) assert.match(read('electron', 'services', file), /skills: mergeSkills\(\[\]\)/, `${file} : fiches fournies toujours données à l’agent`)

  const cleanup = loadTsModule('electron/services/legacyCleanup.ts', {
    child_process: { execFile: () => { throw new Error('jamais appelé dans ce test') } },
    'fs/promises': fsPromises,
    path
  })
  const root = mkdtempSync(path.join(tmpdir(), 'jaris-skills-'))
  try {
    const dir = path.join(root, 'code-skills')
    assert.equal(await cleanup.removeLeftoverCodeSkillsGuide(root), false, 'dossier absent : rien à faire')
    mkdirSync(dir)
    writeFileSync(path.join(dir, '_LISEZ-MOI.txt'), 'guide')
    assert.equal(await cleanup.removeLeftoverCodeSkillsGuide(root), true)
    assert.equal(existsSync(dir), false, 'dossier vide retiré avec le mode d’emploi')
    mkdirSync(dir)
    writeFileSync(path.join(dir, '_LISEZ-MOI.txt'), 'guide')
    writeFileSync(path.join(dir, 'mes-regles.md'), 'Règle à moi.')
    await cleanup.removeLeftoverCodeSkillsGuide(root)
    assert.deepEqual(readdirSync(dir), ['mes-regles.md'], 'la fiche de l’utilisateur reste')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
