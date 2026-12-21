/**
 * Recopie electron/services/requestGuards.ts et noteSearch.ts dans scripts/benchmark-guards.mjs, sans les types : le test
 * des modèles (livré avec Jaris, sans TypeScript) a ainsi exactement les mêmes garde-fous et la même recherche dans les
 * notes que Jaris. À relancer après chaque changement de l'un des deux (npm run guards:copy) ; test-request-guards.mjs
 * échoue si la copie n'est plus à jour.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCES = ['requestGuards.ts', 'noteSearch.ts']
export const GUARDS_COPY = join(ROOT, 'scripts', 'benchmark-guards.mjs')

export function guardsCopy() {
  const parts = SOURCES.map((name) => {
    const source = readFileSync(join(ROOT, 'electron', 'services', name), 'utf8').replace(/\r\n/g, '\n')
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, newLine: ts.NewLineKind.LineFeed } })
    return `// Copie de electron/services/${name}, écrite par scripts/copy-request-guards.mjs : ne pas modifier ici.\n${outputText}`
  })
  return parts.join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeFileSync(GUARDS_COPY, guardsCopy())
