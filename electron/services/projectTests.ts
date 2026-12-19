/**
 * Étape 590 — la boucle « teste et corrige » du mode Code. Les harnais mesurés (SWE-agent, Aider, OpenCode) gagnent
 * surtout en montrant au modèle ses erreurs ; la consigne « lance les tests après tes changements » existait déjà
 * (étape 562), mais un petit modèle l'oublie, ou voit les tests échouer puis annonce « terminé » (vu en vrai avec
 * qwen3.5:4b sur la tâche la plus simple du banc de mesure). Règle de CLAUDE.md : quand une consigne échoue face à un
 * petit modèle, le garantir dans le code — repoAgent.ts lance lui-même les tests avant « finish » et refuse de
 * terminer tant qu'ils échouent. Ici, les parties pures : trouver la commande de tests d'un projet, reconnaître une
 * commande de tests, garder l'essentiel d'une sortie trop longue.
 */

type ReadFile = (path: string) => Promise<string | null | undefined>

/** Le texte que npm met par défaut dans un package.json neuf : ce n'est pas une vraie commande de tests. */
const NPM_PLACEHOLDER = /no test specified/i

/**
 * La commande qui lance les tests de ce projet, ou `null` s'il n'en a pas de reconnaissable. Seulement des signes
 * sûrs, à la racine : une commande devinée à tort ferait refuser « finish » pour rien.
 */
export async function detectTestCommand(paths: string[], readFile: ReadFile): Promise<string | null> {
  const has = (path: string): boolean => paths.includes(path)
  if (has('package.json')) {
    try {
      const pkg = JSON.parse((await readFile('package.json')) ?? '') as { scripts?: Record<string, unknown> }
      const script = pkg.scripts?.test
      if (typeof script === 'string' && script.trim() && !NPM_PLACEHOLDER.test(script)) return 'npm test'
    } catch {
      // package.json illisible : pas de commande sûre.
    }
  }
  if (has('Cargo.toml')) return 'cargo test'
  if (has('go.mod')) return 'go test ./...'
  const pythonTests = paths.some((path) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path))
  if (pythonTests && (has('pytest.ini') || has('conftest.py') || has('pyproject.toml') || has('setup.cfg') || has('tox.ini'))) return 'python -m pytest -q'
  return null
}

/** Une commande qui lance des tests (celle du projet, ou un lanceur de tests connu), pas une simple compilation. */
export function isTestCommand(command: string, projectCommand: string | null = null): boolean {
  const text = command.trim().toLowerCase().replace(/\s+/g, ' ')
  if (projectCommand && text === projectCommand.toLowerCase()) return true
  return /(^|[\s;&|(])(npm|pnpm|yarn|bun)( run)? test(?![\w:-])|(^|[\s;&|(])(npx |pnpm exec |yarn )?(vitest|jest|mocha|ava|pytest|tap)(\s|$)|node (--experimental-[\w-]+ )*--test|python\d?(\.\d+)? -m (pytest|unittest)|cargo test|go test|dotnet test|mvn (-\S+ )*test|gradlew? test|phpunit|rspec/.test(text)
}

const EXCERPT_HEAD = 900
const EXCERPT_TAIL = 2600

/**
 * L'essentiel d'une sortie de tests pour le modèle : le début (quel test démarre, première erreur) et la fin (le
 * résumé des échecs), le milieu coupé — une sortie entière remplirait sa mémoire pour rien.
 */
export function testOutputExcerpt(output: string): string {
  const text = output.trim()
  if (text.length <= EXCERPT_HEAD + EXCERPT_TAIL + 200) return text || '(aucune sortie)'
  const cut = text.length - EXCERPT_HEAD - EXCERPT_TAIL
  return `${text.slice(0, EXCERPT_HEAD)}\n[… ${cut} caractères coupés …]\n${text.slice(-EXCERPT_TAIL)}`
}

/**
 * Une réponse sans action qui ANNONCE un travail au lieu de le rendre (« Je vais vérifier… », « Let me… ») : vu en
 * vrai, le modèle voit les tests échouer puis répond « Je vais vérifier si le fichier a été modifié » — et le travail
 * s'arrêtait là, présenté comme terminé. On regarde la forme de la première phrase (futur proche à la première
 * personne), pas un mot précis.
 */
export function looksLikePromise(reply: string): boolean {
  const first = reply.trim().split(/(?<=[.!?…])\s|\n/)[0] ?? ''
  // (?![\p{L}]) et non \b : en JavaScript, \b ne connaît pas les lettres accentuées (« à » suivi d'une espace).
  return /^(je vais|je m['’]apprête à|je commence par|je dois|commençons par|i will|i['’]ll|i am going to|i['’]m going to|let me|let['’]s)(?![\p{L}])/iu.test(first.trim())
}
