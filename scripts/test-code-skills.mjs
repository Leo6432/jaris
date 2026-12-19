import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as fsPromises from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 590 (Léo : « et aussi des skills, non ? ») : les fiches de consignes du mode Code — une dizaine fournies,
 * chargées seulement quand la demande y correspond (au plus deux), celles de l'utilisateur lues dans un dossier.
 */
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

test('fiche de l’utilisateur : nom du fichier, lignes facultatives en tête, mots « quand », fichier vide ignoré', () => {
  const full = skills.parseUserSkill('Mon Projet.md', '\uFEFF# Mon projet\r\ndescription: Les règles de mon projet\r\nquand: projet, site vitrine\r\n\r\nToujours en français.\r\nFonctions courtes.\r\n')
  assert.equal(full.id, 'mon-projet')
  assert.equal(full.description, 'Les règles de mon projet')
  assert.equal(full.body, 'Toujours en français.\nFonctions courtes.', 'fins de ligne de Windows et marque d’ordre des octets retirées')
  assert.equal(full.source, 'user')
  assert.equal(full.request.test('refais mon site  vitrine'), true)
  assert.equal(full.request.test('un projecteur'), false, 'mot entier seulement')

  const bare = skills.parseUserSkill('règles.txt', 'Pas de var.\n')
  assert.deepEqual([bare.id, bare.description, bare.body, bare.request], ['regles', 'regles', 'Pas de var.', undefined])
  assert.equal(skills.parseUserSkill('when.md', 'when: api\n\nRègle.').request.test('mon api'), true, '« when: » marche aussi')
  assert.equal(skills.parseUserSkill('vide.md', '# Titre seul\n'), null)
  assert.equal(skills.parseUserSkill('.md', 'texte'), null)
  assert.equal(skills.parseUserSkill('long.md', 'x'.repeat(20000)).body.length, skills.USER_SKILL_MAX_CHARS)
})

test('une fiche de l’utilisateur remplace celle du même nom et passe devant à pertinence égale', () => {
  const mine = skills.parseUserSkill('bug.md', 'quand: bug\n\nMa méthode à moi.')
  const merged = skills.mergeSkills([mine])
  assert.equal(merged.filter((entry) => entry.id === 'bug').length, 1)
  assert.equal(merged.find((entry) => entry.id === 'bug').body, 'Ma méthode à moi.')
  assert.equal(merged.length, skills.BUILTIN_CODE_SKILLS.length)
  const extra = skills.parseUserSkill('maison.md', 'quand: bug\n\nRègles de la maison.')
  assert.deepEqual(ids(skills.matchSkills(skills.mergeSkills([extra]), 'corrige le bug', [])), ['maison', 'bug'])
})

test('dossier des fiches : .md et .txt lus, mode d’emploi (« _ ») et autres fichiers ignorés, dossier absent = aucune', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaris-skills-'))
  try {
    const service = loadTsModule('electron/services/codeSkills.ts', {
      'node:fs/promises': fsPromises,
      'node:path': path,
      '../../shared/codeSkills': skills,
      '../../shared/i18n': { t: (key, values) => `${key} ${values?.builtin ?? ''}` },
      './dataLocation': { getDataRoot: () => root }
    })
    assert.deepEqual(await service.readUserSkills(), [], 'dossier absent')
    const dir = await service.ensureCodeSkillsDir()
    assert.equal(dir, path.join(root, 'code-skills'))
    assert.deepEqual(await service.readUserSkills(), [], 'le mode d’emploi n’est pas une fiche')
    writeFileSync(path.join(dir, 'b-regles.md'), 'quand: site\n\nRègle B.')
    writeFileSync(path.join(dir, 'a-style.txt'), 'Règle A.')
    writeFileSync(path.join(dir, 'image.png'), 'PNG')
    writeFileSync(path.join(dir, 'vide.md'), '')
    mkdirSync(path.join(dir, 'dossier.md'))
    assert.deepEqual(ids(await service.readUserSkills()), ['a-style', 'b-regles'])
    const all = await service.loadCodeSkills()
    assert.deepEqual(ids(all).slice(0, 2), ['a-style', 'b-regles'])
    assert.equal(all.length, skills.BUILTIN_CODE_SKILLS.length + 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
