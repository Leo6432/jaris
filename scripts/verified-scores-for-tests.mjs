import { readFileSync } from 'node:fs'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 531 : le vrai fichier de scores liste les 54 modèles « à remesurer » (test refait exactement comme Jaris). Les
 * tests qui portent sur autre chose (choix des modèles, rejeu, durées…) partent du fichier tel qu'il était avant :
 * section « À remesurer » vide. scripts/test-verified-scores.mjs vérifie, lui, la vraie liste.
 */
export function withoutRemeasure(text) {
  return text.replace(/(## À remesurer[^\n]*\n[\s\S]*?\|---\|---\|\r?\n)(?:\|[^\n]*\r?\n)*/, '$1')
}

export const REAL_SCORES_FILE = readFileSync(new URL('./verified-tool-scores.md', import.meta.url), 'utf8')
export const SCORES_WITHOUT_REMEASURE = withoutRemeasure(REAL_SCORES_FILE)

/**
 * Étape 555 (notes d'Artificial Analysis à la place d'UGI) : le VRAI module des notes (shared/modelScores.ts), et une
 * petite table faite à la main pour un test de mécanique : `scoresModule({ 'gemma4:e4b': 20 })` — une seule note pour tous
 * les rôles, Code compris. À fournir sous '../../shared/modelScores' au hardwareScan.ts chargé par le test.
 */
export const REAL_SCORES_MODULE = loadTsModule('shared/modelScores.ts')
export function scoreTable(notes) {
  return Object.fromEntries(Object.entries(notes).map(([model, value]) => [model, { sourceName: model, intelligence: value }]))
}
export function scoresModule(notes) {
  return { ...REAL_SCORES_MODULE, MODEL_SCORES: scoreTable(notes) }
}
