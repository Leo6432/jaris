import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'

/**
 * Charge le VRAI electron/services/modelChoice.ts (étape 141) pour les faux ponts de modules des tests
 * d'assistant.ts et de codeGenerator.ts. Le module est pur (à l'exécution, seulement les noms des modèles : de vrais
 * fichiers eux aussi), donc aucun faux pont à lui fournir — et le vrai module plutôt qu'un bouchon : un bouchon qui répond toujours « Auto » ne
 * vérifierait jamais que le choix à la main est réellement pris en compte.
 */
export function loadModelChoice() {
  const load = (path, require) => {
    const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const module = { exports: {} }
    vm.runInThisContext(`(function (exports, require, module) {${source}\n})`)(module.exports, require, module)
    return module.exports
  }
  const names = load('../shared/modelNames.ts', () => load('../shared/modelScores.ts', () => ({})))
  return load('../electron/services/modelChoice.ts', withI18n((name) => (name === '../../shared/modelNames' ? names : {})))
}

export const modelChoiceModule = loadModelChoice()
