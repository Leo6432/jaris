/**
 * Étape 590 — les « skills » du mode Code (Léo : « et aussi des skills, non ? ») : des fiches de consignes par type
 * de tâche, comme les skills de Claude Code ou les règles de Cursor. Un petit modèle travaille mieux avec des
 * consignes précises, mais TOUTES les lui donner remplirait sa mémoire : une fiche n'est chargée que quand elle sert
 * — toute seule si la demande y correspond (`matchSkills`), sinon à la demande du modèle (outil use_skill, la liste
 * des fiches tient en une ligne chacune). Une dizaine sont fournies ; l'utilisateur ajoute les siennes en déposant
 * un fichier texte dans le dossier « code-skills » de ses données (`parseUserSkill`).
 *
 * Module pur, sans import : le choix des fiches se teste seul. Les fiches sont en français, comme les consignes de
 * l'agent (repoAgent.ts) ; ce sont des consignes pour le modèle, pas des textes d'écran.
 */

export interface CodeSkill {
  /** Nom court, sans espace : celui que le modèle écrit dans use_skill. */
  id: string
  /** Une ligne : à quoi sert la fiche (montrée au modèle dans la liste). */
  description: string
  /** La fiche se charge toute seule quand la DEMANDE correspond (texte sans accents ni majuscules). */
  request?: RegExp
  /** … ou quand le projet contient un fichier de ce genre ET que la demande change du code. */
  files?: RegExp
  body: string
  source: 'builtin' | 'user'
}

/** Au plus deux fiches chargées d'office : au-delà, elles se dilueraient et rempliraient la mémoire. */
export const MAX_AUTO_SKILLS = 2
/** Taille maximale d'une fiche de l'utilisateur (le reste est coupé) et nombre de fiches lues. */
export const USER_SKILL_MAX_CHARS = 6000
export const USER_SKILLS_MAX = 40

/** Sans accents ni majuscules, pour comparer une demande aux mots des fiches. */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

const skill = (id: string, description: string, match: { request?: RegExp; files?: RegExp }, lines: string[]): CodeSkill => ({
  id,
  description,
  ...match,
  body: lines.join('\n'),
  source: 'builtin'
})

export const BUILTIN_CODE_SKILLS: CodeSkill[] = [
  skill(
    'bug',
    'Corriger un bug : trouver la vraie cause, corriger au plus juste, penser aux cas limites.',
    { request: /\b(bug|bogue|corrige|corriger|repare|reparer|fix|erreur|plante|crash|ne marche (pas|plus)|ne fonctionne (pas|plus)|au lieu de|devrait|faux|fausse|incorrect|oublie|manque|perdu|perdue|perdues|casse)\b/ },
    [
      'Méthode pour corriger un bug :',
      '1. Lis le code en cause ET les tests qui existent : ils montrent le comportement attendu.',
      "2. Trouve la CAUSE (la ligne qui produit le mauvais résultat) avant de modifier quoi que ce soit. Suis l'exemple de la demande à la main, valeur par valeur.",
      "3. Corrige au plus juste, à l'endroit de la cause. Ne réécris pas ce qui marche, ne change pas les noms ni la forme des résultats.",
      '4. Vérifie les cas limites que la demande ne cite pas : liste vide, un seul élément, zéro, négatif, dernier élément, texte vide, valeur absente. Le correctif doit rester juste pour eux.',
      "5. Une fonction ne modifie pas ce qu'on lui donne (tableau, objet) sauf si c'est son rôle : travaille sur une copie.",
      '6. Les autres fonctions du fichier qui dépendent de celle que tu corriges doivent continuer de marcher : relis-les.',
      "7. Lance les tests. S'ils échouent, lis le message : il dit la valeur attendue et la valeur obtenue."
    ]
  ),
  skill(
    'tests-js',
    'Écrire ou réparer des tests JavaScript/TypeScript (node:test, Vitest, Jest).',
    { request: /\b(test|tests|teste|tester|unitaire|unitaires|vitest|jest|couverture|coverage)\b/ },
    [
      'Tests JavaScript / TypeScript :',
      "- Reprends le lanceur DÉJÀ utilisé par le projet (regarde package.json et un test existant) : node:test (`import { test } from 'node:test'` et `node:assert/strict`), Vitest ou Jest. N'en ajoute pas un autre.",
      '- Un test = un comportement, avec un nom qui le dit. Trois temps : préparer, agir, vérifier.',
      '- Teste le cas normal, puis les cas limites (vide, un seul élément, valeur invalide, erreur attendue avec assert.throws).',
      "- Compare des valeurs précises (assert.equal, assert.deepEqual), pas seulement « ça ne plante pas ».",
      "- Quand un test échoue à cause du code, corrige le CODE. Ne supprime jamais une vérification et n'affaiblis pas un test pour le faire passer.",
      '- Place le fichier là où sont les autres tests du projet, avec le même nommage.'
    ]
  ),
  skill(
    'ajout',
    'Ajouter une fonction ou une option à du code existant sans rien casser.',
    // « add( » est une fonction citée dans la demande, pas le verbe anglais : jamais suivi d'une parenthèse.
    { request: /\b(ajoute|ajouter|rajoute|rajouter|nouvelle fonction|nouvelle option|nouveau parametre|cree une fonction|add(?!\s*\()|implement|implemente|implementer|accepte|accepter|gere|gerer|prend en charge)\b/ },
    [
      'Ajouter une fonctionnalité à du code existant :',
      "- Lis d'abord le fichier entier et un endroit qui s'en sert : reprends son style (nommage, export, gestion des erreurs).",
      '- Réutilise les fonctions qui existent déjà au lieu de les recopier.',
      "- N'enlève et ne renomme rien de ce qui existe : ce qui marchait avant doit marcher pareil (mêmes paramètres par défaut, mêmes résultats).",
      "- Exporte ce que la demande veut pouvoir appeler, exactement sous le nom demandé.",
      "- Respecte chaque détail de la demande (ordre, format du résultat, texte exact d'une erreur, comportement quand une valeur est absente ou inconnue) : relis-la point par point avant finish.",
      "- Si la fonctionnalité touche plusieurs fichiers, fais ta liste avec todo_write et mets à jour tous ceux qui l'appellent."
    ]
  ),
  skill(
    'renommer',
    'Renommer ou déplacer une fonction, une variable ou un fichier dans tout le projet.',
    { request: /\b(renomme|renommer|rename|deplace|deplacer|refactor|refactorise|refactoriser|reorganise|reorganiser|extrais|extraire)\b/ },
    [
      'Renommer ou réorganiser sans changer le comportement :',
      "1. Cherche TOUTES les occurrences avec grep (le nom exact) avant de commencer : définition, imports, appels, tests, documentation.",
      '2. Fais ta liste de fichiers avec todo_write, puis modifie-les un par un.',
      '3. Mets à jour les imports et les exports (y compris les tests du projet).',
      "4. Refais le même grep à la fin : l'ancien nom ne doit plus apparaître nulle part.",
      '5. Ne change rien d\'autre : mêmes paramètres, mêmes résultats.'
    ]
  ),
  skill(
    'page-web',
    'Page web simple en HTML, CSS et JavaScript (sans framework).',
    { request: /\b(page web|site|html|landing|formulaire|bouton|menu|vitrine|portfolio)\b/, files: /\.html?$/ },
    [
      'Page web en HTML / CSS / JavaScript :',
      '- HTML sémantique : header, main, section, nav, footer, button pour ce qui se clique, label relié à chaque champ.',
      '- <meta name="viewport" content="width=device-width, initial-scale=1"> et une mise en page qui tient sur téléphone (flex ou grid, pas de largeurs fixes en pixels).',
      "- Le JavaScript s'exécute quand la page est prête (script en fin de body, ou `defer`) ; chaque élément lu par getElementById/querySelector doit exister avec exactement cet identifiant.",
      "- Aucun script ni police chargés depuis internet : tout dans le projet, pour marcher hors ligne.",
      '- Chaque bouton fait vraiment quelque chose : relis que son gestionnaire est branché.',
      '- Couleurs lisibles (contraste suffisant), taille de texte confortable, états :hover et :focus visibles.'
    ]
  ),
  skill(
    'css',
    'Mise en page et style CSS : flex, grid, responsive, variables.',
    { request: /\b(css|style|mise en page|responsive|couleur|couleurs|centre|centrer|aligne|aligner|marge|theme sombre|dark mode|design)\b/, files: /\.(css|scss)$/ },
    [
      'CSS :',
      '- Mise en page avec flexbox (une direction) ou grid (deux directions) ; pas de position absolue pour mettre en page.',
      '- Couleurs, espacements et rayons dans des variables (`:root { --couleur: … }`) et réutilise celles du projet.',
      '- Responsive : unités relatives (rem, %, fr), `max-width` plutôt que `width`, une media query pour les petits écrans.',
      "- Un sélecteur précis par composant (classe), pas de style appliqué à toutes les balises d'un coup, pas de `!important` sauf pour passer au-dessus d'une règle qui en a déjà un.",
      '- Dans un conteneur flex horizontal, `min-width: 0` sur l\'enfant qui doit pouvoir rétrécir.',
      '- Vérifie le thème sombre si le projet en a un (`prefers-color-scheme`).'
    ]
  ),
  skill(
    'react',
    'Composants React (hooks, état, listes, effets).',
    { request: /\b(react|composant|component|hook|usestate|useeffect|jsx|tsx|props)\b/, files: /\.[jt]sx$/ },
    [
      'React :',
      "- Composants en fonctions, un composant par rôle. L'état vit au plus bas niveau qui en a besoin.",
      "- Ne modifie jamais l'état directement : `setItems([...items, x])`, `setUser({ ...user, name })`.",
      '- Chaque élément d\'une liste a une `key` stable (un identifiant, pas l\'index si la liste change).',
      "- useEffect : liste de dépendances complète, et une fonction de nettoyage pour ce qui s'abonne (minuterie, écouteur).",
      '- Pas de hook dans une condition ou une boucle.',
      "- Reprends les conventions du projet (TypeScript ou non, façon d'écrire les styles, dossier des composants)."
    ]
  ),
  skill(
    'jeu',
    'Petit jeu dans le navigateur (canvas, boucle de jeu, clavier, score).',
    { request: /\b(jeu|game|canvas|snake|pong|tetris|clicker|flappy|plateforme|collision)\b/ },
    [
      'Jeu dans le navigateur :',
      '- Une boucle avec requestAnimationFrame : mettre à jour (avec le temps écoulé depuis la dernière image, pas un pas fixe), puis dessiner.',
      "- Tout l'état du jeu dans un objet (joueur, ennemis, score, « en cours / perdu ») ; une fonction pour repartir de zéro.",
      '- Clavier : note les touches enfoncées dans keydown/keyup, et lis-les dans la boucle. Ajoute aussi des boutons ou le tactile si c\'est simple.',
      '- Collisions : rectangles qui se chevauchent (x, y, largeur, hauteur).',
      "- Écrans de début et de fin, score affiché, bouton « Rejouer » qui remet tout à zéro.",
      '- Taille du canvas fixée en JavaScript et adaptée à la fenêtre ; rien ne doit sortir de l\'écran.'
    ]
  ),
  skill(
    'api-node',
    'Serveur ou API en Node.js (Express, routes, erreurs).',
    { request: /\b(api|serveur|server|express|route|endpoint|rest|http|fastify|middleware)\b/ },
    [
      'API en Node.js :',
      "- Reprends le framework du projet (Express, Fastify, ou node:http) : n'en ajoute pas un autre.",
      '- Chaque route valide ce qu\'elle reçoit et répond avec le bon code : 200/201 réussi, 400 demande invalide, 404 introuvable, 500 erreur inattendue. Toujours du JSON cohérent.',
      "- Une erreur dans une fonction async doit arriver au gestionnaire d'erreurs (try/catch, ou le middleware d'erreurs), jamais laisser la requête sans réponse.",
      '- Pas de secret ni de mot de passe en dur : variables d\'environnement.',
      "- Ne construis jamais une commande ou une requête SQL en collant du texte reçu : paramètres préparés.",
      '- Le port vient de process.env.PORT avec une valeur par défaut.'
    ]
  ),
  skill(
    'python',
    'Code Python : style, erreurs courantes, pytest.',
    { request: /\b(python|pytest|pip|django|flask|fastapi|pandas)\b/, files: /\.py$/ },
    [
      'Python :',
      "- Indentation de 4 espaces, identique au reste du fichier : une indentation fausse casse tout le fichier.",
      '- Jamais de liste ou de dictionnaire comme valeur par défaut d\'un paramètre (`def f(x=None)` puis `x = x or []`).',
      '- Ouvre les fichiers avec `with open(…, encoding="utf-8")`.',
      "- Lève des exceptions précises (ValueError, KeyError…) plutôt que de renvoyer None en silence ; n'écris pas `except:` tout seul.",
      '- Tests avec pytest si le projet l\'utilise : fichiers test_*.py, fonctions test_*, `assert` simples, `pytest.raises` pour une erreur attendue.',
      "- N'ajoute une dépendance que si elle est déjà dans requirements.txt ou pyproject.toml."
    ]
  ),
  skill(
    'typescript',
    'TypeScript : types précis, pas de any, erreurs du compilateur.',
    { request: /\b(typescript|type|types|typage|interface|generique|tsc|tsconfig)\b/, files: /\.tsx?$/ },
    [
      'TypeScript :',
      "- Pas de `any` : un type précis, `unknown` puis une vérification, ou un type générique.",
      '- Décris la forme des objets avec `interface` ou `type`, et réutilise les types qui existent dans le projet.',
      '- Une valeur qui peut être absente est typée `T | undefined` (ou `?`) et vérifiée avant usage ; pas de `!` pour faire taire le compilateur.',
      "- Les fonctions exportées ont leurs paramètres et leur résultat typés.",
      "- Si le projet a une commande de vérification des types (tsc, « typecheck »), lance-la après tes changements et corrige chaque erreur à sa source."
    ]
  ),
  skill(
    'readme',
    'Écrire ou mettre à jour un README ou une documentation.',
    { request: /\b(readme|documentation|documente|documenter|doc|mode d'emploi|guide)\b/ },
    [
      'README / documentation :',
      "- Commence par une phrase qui dit ce que fait le projet, puis : installer, lancer, exemple d'utilisation, lancer les tests.",
      "- N'écris que ce que tu as VU dans le code (commandes de package.json, options réelles) : jamais de fonction ou de commande inventée.",
      '- Des blocs de code pour chaque commande, un seul sujet par section, des titres courts.',
      "- Garde la langue et le ton de la documentation qui existe déjà."
    ]
  )
]

/**
 * Une fiche écrite par l'utilisateur, dans un fichier texte (.md ou .txt). Le nom du fichier donne son nom. Lignes
 * facultatives en tête : un titre « # … », « description: … », « quand: mot, autre mot » (les mots de la demande qui
 * la chargent toute seule). Le reste est la fiche. `null` : fichier vide.
 */
export function parseUserSkill(fileName: string, text: string): CodeSkill | null {
  const id = foldText(fileName.replace(/\.(md|txt)$/i, ''))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  if (!id) return null
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  let title = ''
  let description = ''
  let words: string[] = []
  let start = 0
  for (; start < lines.length; start += 1) {
    const line = lines[start].trim()
    if (!line) continue
    const heading = /^#+\s*(.+)$/.exec(line)
    const described = /^description\s*:\s*(.+)$/i.exec(line)
    const when = /^(quand|when)\s*:\s*(.+)$/i.exec(line)
    if (heading && !title) title = heading[1].trim()
    else if (described) description = described[1].trim()
    else if (when) words = when[2].split(',').map((word) => foldText(word).trim()).filter(Boolean)
    else break
  }
  const body = lines.slice(start).join('\n').trim().slice(0, USER_SKILL_MAX_CHARS)
  if (!body) return null
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
  return {
    id,
    description: (description || title || id).slice(0, 160),
    ...(escaped.length > 0 ? { request: new RegExp(`(?<![a-z0-9])(${escaped.join('|')})(?![a-z0-9])`) } : {}),
    body,
    source: 'user'
  }
}

/** Les fiches fournies et celles de l'utilisateur ; une fiche de l'utilisateur remplace celle du même nom. */
export function mergeSkills(user: CodeSkill[]): CodeSkill[] {
  const ids = new Set(user.map((entry) => entry.id))
  return [...user, ...BUILTIN_CODE_SKILLS.filter((entry) => !ids.has(entry.id))]
}

/** Une demande qui veut changer du code (pas une simple question) : seul cas où le type de fichiers suffit à charger une fiche. */
const CHANGE_REQUEST = /\b(ajoute|ajouter|cree|creer|corrige|corriger|modifie|modifier|change|changer|fais|faire|ecris|ecrire|mets|mettre|renomme|supprime|retire|ameliore|add|create|fix|make|write|update|remove|implement)\b/

/**
 * Les fiches à charger d'office pour cette demande, les plus pertinentes d'abord (au plus MAX_AUTO_SKILLS) : celles
 * dont les mots sont dans la DEMANDE passent avant celles que seul le type des fichiers du projet désigne. Les fiches
 * de l'utilisateur passent avant celles fournies, à pertinence égale.
 */
export function matchSkills(skills: CodeSkill[], request: string, paths: string[], max = MAX_AUTO_SKILLS): CodeSkill[] {
  const text = foldText(request)
  if (!text.trim()) return []
  const changing = CHANGE_REQUEST.test(text)
  const scored: { entry: CodeSkill; score: number; order: number }[] = []
  skills.forEach((entry, order) => {
    const first = entry.request ? text.search(entry.request) : -1
    let score = 0
    // Plus le mot arrive tôt dans la demande, plus il en est le sujet.
    if (first !== -1) score = 100 - Math.min(first, 50) / 10 + (entry.source === 'user' ? 10 : 0)
    else if (changing && entry.files && paths.some((path) => (entry.files as RegExp).test(path))) score = 10
    if (score > 0) scored.push({ entry, score, order })
  })
  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, max)
    .map((item) => item.entry)
}
