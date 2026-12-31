#!/usr/bin/env node
/**
 * Étape 553 (Léo : « un logiciel qui analyse l'app… ajoute le test singe ») : un robot qui utilise la VRAIE interface de
 * Jaris (App.tsx entier, CSS compilé de out/) n'importe comment, longtemps, et note chaque défaut :
 *  - exception non rattrapée, écran tombé dans l'ErrorBoundary, page blanche ;
 *  - promesse rejetée que personne ne gère (une action qui échoue « sans rien dire ») ;
 *  - écran figé (la page ne répond plus) ;
 *  - page qui déborde à droite (barre de défilement horizontale) ;
 *  - avertissements de React (clés manquantes, mise à jour d'un composant démonté…).
 *
 * Le processus principal (Windows, Ollama, voix) est remplacé par un faux pont `window.jaris`, construit à partir des
 * TYPES de src/global.d.ts pour ne jamais inventer de faux bugs :
 *  - une fonction qui peut légitimement rendre `null`/rien le rend ;
 *  - une fonction qui doit rendre une valeur a une fausse valeur réaliste (FAKES ci-dessous) ou, à défaut, ÉCHOUE avec
 *    une vraie erreur — ce que le vrai main fait quand Ollama est arrêté, le disque plein… L'écran doit toujours le
 *    supporter : un plantage après une erreur est un vrai bug ;
 *  - même une fonction simulée échoue de temps en temps (FAIL_RATE), sauf les lectures du démarrage.
 *
 * Pas dans `npm test` (aléatoire et long) : `npm run test:monkey -- --minutes 10 --seed 7`. Même graine = mêmes
 * choix, mais le minutage peut différer : le rapport garde les 20 dernières actions avant chaque défaut, et une capture.
 * Rapport : monkey-results/ (ignoré par git).
 */
import { buildSync } from 'esbuild'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]?.startsWith('--') ? 'true' : all[i + 1] ?? 'true']] : pairs), [])
)
const MINUTES = Number(args.minutes ?? 5)
const FIRST_SEED = Number(args.seed ?? 1)
const ACTIONS_PER_SESSION = Number(args.actions ?? 250)
const FAIL_RATE = Number(args.failRate ?? 0.15)
const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const outRoot = args.out ?? join(projectRoot, 'monkey-results')

let chromium
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'))
} catch {
  ;({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs'))
}

/** Lit src/global.d.ts : pour chaque fonction du pont, « peut rendre rien », « doit rendre une valeur », synchrone ou non. */
function bridgeShape() {
  const file = join(projectRoot, 'src', 'global.d.ts')
  const program = ts.createProgram([file], { strict: true, noEmit: true, skipLibCheck: true, types: [] })
  const checker = program.getTypeChecker()
  const shape = { mayBeEmpty: [], needsValue: [], sync: [], events: [] }
  const visit = (node) => {
    if (ts.isPropertySignature(node) && ts.isTypeLiteralNode(node.parent) && ts.isPropertySignature(node.parent.parent) && node.parent.parent.name.getText() === 'jaris') {
      const name = node.name.getText()
      // Étape 555 : un membre facultatif (`getLanguageState?:`) est « fonction | undefined » : sans getNonNullableType, il
      // n'avait pas de signature, passait pour asynchrone, et l'écran tournait en anglais (« 1.7 Go », « December 4 »).
      const signature = checker.getNonNullableType(checker.getTypeAtLocation(node)).getCallSignatures()[0]
      if (!signature) return
      if (name.startsWith('on')) return void shape.events.push(name)
      let returned = signature.getReturnType()
      if (returned.symbol?.name === 'Promise') returned = checker.getTypeArguments(returned)[0] ?? returned
      else shape.sync.push(name)
      const text = checker.typeToString(returned, undefined, ts.TypeFormatFlags.NoTruncation)
      ;(/\bnull\b|\bvoid\b|\bundefined\b|^unknown$|^any$/.test(text) ? shape.mayBeEmpty : shape.needsValue).push(name)
    }
    ts.forEachChild(node, visit)
  }
  visit(program.getSourceFile(file))
  return shape
}

/**
 * Fausses valeurs réalistes (formes relues dans shared/ipc.ts) : de quoi afficher chaque mode. `startup: true` = lue au
 * démarrage ou à l'ouverture d'un mode, jamais en échec simulé (le vrai main les sert depuis des fichiers locaux).
 */
const PAGE_FAKES = String.raw`
const now = Date.now()
const conversations = [
  { id: 'a', title: 'Recette de crêpes', createdAt: '', updatedAt: new Date(now - 3600e3).toISOString(), messageCount: 2 },
  { id: 'b', title: 'Relance facture', createdAt: '', updatedAt: new Date(now - 86400e3).toISOString(), messageCount: 4 }
]
let activeId = 'a'
let created = 0
const threads = {
  // Étape 619 : une longue conversation qui finit par des questions à cocher (l'écran devenait noir au clic).
  a: [...Array.from({ length: 10 }, (_, i) => [{ role: 'user', content: 'Essai ' + i }, { role: 'assistant', content: 'Voici une réponse. '.repeat(25) }]).flat(), { role: 'user', content: 'salut' }, { role: 'assistant', content: 'Salut Léo ! **Comment** puis-je t’aider ?` + '\\n```jaris-ui\\n{"type":"form","questions":[{"question":"Quoi ?","options":["Texte","Image"]},{"question":"Quand ?","options":["Maintenant","Demain"]}]}\\n```\\n```jaris-ui\\n{"type":"checklist","items":["Pain","Lait"]}\\n```' + String.raw`', context: { model: 'lfm3:1.7b', window: 16384, used: 5200, parts: { instructions: 4500, conversation: 300, documents: 0, reply: 400 } } }],
  b: [{ role: 'user', content: 'écris une relance' }, { role: 'assistant', content: '- point 1\n- point 2\n\n` + '```js\\nconsole.log(1)\\n```' + String.raw`' }]
}
const list = () => ({ conversations: conversations.map((c) => ({ ...c })), activeId })
const replies = ['D’accord.', 'Voici une liste :\n\n1. un\n2. deux', '| a | b |\n|---|---|\n| 1 | 2 |', 'Un très long mot ' + 'x'.repeat(400), '# Titre\n\nTexte **gras** et [lien](https://example.com).']
let sending = 0
const contextSteps = (list) => list.map(([tokens, gb, fit]) => ({ tokens, gb, fit }))
let contextSettings: ContextSettings = {
  gpuGb: 7, totalGb: 33, chatModel: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', codeModel: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M',
  models: [
    { model: 'lfm3:1.7b', usedIn: ['Faible'], automatic: 65536, chosen: null, largest: 262144, limits: { chat: 65536, app: 65536, agent: 32768 },
      steps: contextSteps([[16384, 2.2, 'gpu'], [32768, 2.4, 'gpu'], [65536, 2.9, 'gpu'], [131072, 3.9, 'gpu'], [262144, 5.7, 'gpu']]) },
    { model: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', usedIn: ['Moyen', 'Élevé', 'Code'], automatic: 16384, chosen: null, largest: 131072, limits: { chat: 16384, app: 65536, agent: 32768 },
      steps: contextSteps([[16384, 6, 'gpu'], [32768, 8.5, 'ram'], [65536, 13.4, 'ram'], [131072, 23.2, 'ram'], [262144, 42.8, 'none'], [524288, 82, 'none']]) },
    { model: 'gemma4:e4b', usedIn: [], automatic: 32768, chosen: null, largest: 131072, limits: { chat: 32768, app: 65536, agent: 32768 },
      steps: contextSteps([[16384, 8.2, 'ram'], [32768, 8.5, 'ram'], [65536, 9.3, 'ram'], [131072, 10.8, 'ram']]) }
  ]
}
export const FAKES: Fakes = {
  getProfile: { startup: true, value: () => ({ name: 'Léo', capacityScanDone: true, models: { flash: 'lfm3:1.7b', medium: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', large: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M' }, theme: 'system', changelogSeen: '0.0.0' }) },
  getRuntimeSetupStatus: { startup: true, value: () => ({ ready: true, pythonReady: true, ollamaReady: true }) },
  getSetupStatus: { startup: true, value: () => ({ ready: true, missing: [] }) },
  getStartupState: { startup: true, value: () => ({ ready: true, timedOut: false, steps: [] }) },
  getWindowChrome: { startup: true, value: () => ({ titleBar: true }) },
  getLanguageState: { startup: true, value: () => ({ setting: 'fr', code: 'fr', systemCode: 'fr', messages: {} }) },
  getWidgetMode: { startup: true, value: () => 'voice' },
  getNewModels: { startup: true, value: () => [] },
  getAppVersion: { startup: true, value: () => '0.93.2' },
  getChatBusy: { startup: true, value: () => sending > 0 },
  listConversations: { startup: true, value: list },
  createConversation: { value: () => { const id = 'c' + ++created; conversations.unshift({ id, title: 'Nouvelle conversation', createdAt: '', updatedAt: new Date().toISOString(), messageCount: 0 }); threads[id] = []; activeId = id; return list() } },
  selectConversation: { value: (id) => { if (threads[id]) activeId = id; return list() } },
  deleteConversation: { value: (id) => { const i = conversations.findIndex((c) => c.id === id); if (i >= 0) conversations.splice(i, 1); delete threads[id]; if (activeId === id) activeId = conversations[0]?.id ?? null; return list() } },
  getChatHistory: { startup: true, value: () => (threads[activeId] ?? []).map((m) => ({ ...m })) },
  sendChatMessage: { value: async (prompt) => {
    sending++
    try {
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 1500))
      const reply = { role: 'assistant' as const, content: replies[Math.floor(Math.random() * replies.length)] }
      ;(threads[activeId] ??= []).push({ role: 'user', content: String(prompt) }, reply)
      return reply
    } finally { sending-- }
  } },
  getGeneratedApps: { startup: true, value: () => [] },
  loadCodeConversations: { startup: true, value: () => ({ repos: [], conversations: {} }) },
  githubStatus: { startup: true, value: () => ({ available: false, connected: false, login: null }) },
  listGeneratedImages: { startup: true, value: () => [] },
  listGeneratedVideos: { startup: true, value: () => [] },
  getImageStudioStatus: { startup: true, value: () => ({ supported: true, capable: true, reason: null, installed: true, qualities: [{ id: 'q4', label: 'Q4', installed: true, downloadLabel: '6,6 Go' }] }) },
  getVideoStudioStatus: { startup: true, value: () => ({ supported: true, capable: true, reason: null, qualities: [{ id: 'q6', label: 'Q6', installed: true, downloadLabel: '9 Go' }] }) },
  getMemoryGraph: { startup: true, value: () => ({ nodes: [{ id: 'Léo', isCenter: true }, { id: 'Travail' }], links: [{ source: 'Léo', target: 'Travail' }] }) },
  // Étape 614 : la page « Futur Jaris » ne fait que lire où en est notre modèle.
  futureModelGet: { startup: true, value: () => ({ model: { progress: 0.123, parameters: 990723072, updatedAt: Date.now() - 300000, exams: [{ progress: 0.02, score: 6.1, levels: [7, 7, 7, 4] }, { progress: 0.12, score: 24.5, levels: [30, 25, 28, 15] }] }, failed: false }) },
  // Étape 555 : le vrai catalogue (14 modèles notés par Artificial Analysis), leurs vitesses publiées (RTX 3070).
  getModelOverview: { startup: true, value: () => ({ vramGb: 8, codeModel: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', entries: [
    { model: "lfm3:1.7b", contextTokens: 262144, vramGb: 1.7, category: "Rapide", readsImages: false, usedIn: ["Faible"], intelligence: 6, localSpeed: 150, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M", contextTokens: 131072, vramGb: 1.7, category: "Rapide", readsImages: false, usedIn: [], intelligence: 3, localSpeed: 227.8, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M", contextTokens: 524288, vramGb: 5.8, category: "Moyen", readsImages: false, usedIn: ["Moyen","Élevé","Code"], intelligence: 8, localSpeed: 69.4, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "gemma4:e4b", contextTokens: 131072, vramGb: 7.4, category: "Moyen", readsImages: true, usedIn: [], intelligence: 5, localSpeed: 89.5, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M", contextTokens: 524288, vramGb: 8.3, category: "Moyen", readsImages: false, usedIn: [], intelligence: 11, localSpeed: 29, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "muse-glimmer:30b", contextTokens: 131072, vramGb: 19.2, category: "Puissant", readsImages: true, usedIn: [], intelligence: 6, localSpeed: 4, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "qwen3.8:27b", contextTokens: 262144, vramGb: 19.6, category: "Puissant", readsImages: true, usedIn: [], intelligence: 18, localSpeed: 4.7, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "north-mini-code-1.0", contextTokens: 500000, vramGb: 19.7, category: "Puissant", readsImages: false, usedIn: [], intelligence: 3, localSpeed: 32.2, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "gemma4:26b", contextTokens: 262144, vramGb: 19.9, category: "Puissant", readsImages: true, usedIn: ["Vision"], intelligence: 4, localSpeed: 37.1, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "inkling-2-mini:26b-a5b-iq4_NL", contextTokens: 1048576, vramGb: 23.1, category: "Puissant", readsImages: true, usedIn: [], intelligence: 20, localSpeed: 9.6, localSpeedKind: 'published', quantization: "IQ4_NL" },
    { model: "gemma4:31b", contextTokens: 262144, vramGb: 24, category: "Puissant", readsImages: true, usedIn: [], intelligence: 4, localSpeed: 5, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "nemotron-3.5-lightning:30b", contextTokens: 1048576, vramGb: 24.7, category: "Puissant", readsImages: false, usedIn: [], intelligence: 6, localSpeed: 33.4, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M", contextTokens: 524288, vramGb: 25.3, category: "Puissant", readsImages: false, usedIn: [], intelligence: 20, localSpeed: 3.3, localSpeedKind: 'published', quantization: "Q4_K_M" },
    { model: "hf.co/IFM/K2-Horizon-32B-GGUF:Q4_K_M", contextTokens: 524288, vramGb: 25.8, category: "Puissant", readsImages: false, usedIn: [], intelligence: 14, localSpeed: 3.2, localSpeedKind: 'published', quantization: "Q4_K_M" }
  ] }) },
  // Étape 609 : le contexte maximal (carte de 8 Go) — un modèle léger, un qui déborde, une taille impossible.
  getContextSettings: { startup: true, value: () => contextSettings },
  setContextMax: { value: (model, tokens) => {
    contextSettings = { ...contextSettings, models: contextSettings.models.map((m) => (m.model === model ? { ...m, chosen: tokens as number | null, limits: { chat: (tokens as number | null) ?? m.automatic, app: (tokens as number | null) ?? 65536, agent: (tokens as number | null) ?? 32768 } } : m)) }
    return contextSettings
  } },
  getErrorReports: { startup: true, value: () => ({ asked: true, enabled: false }) },
  scheduledTasksList: { startup: true, value: () => ({ tasks: [], running: null }) },
  mcpList: { startup: true, value: () => [] },
  listAudioInputDevices: { startup: true, value: () => [{ index: 0, name: 'Micro' }, { index: 3, name: 'Casque USB' }] },
  getConversationHistory: { startup: true, value: () => [] },
  getLaunchAtStartup: { startup: true, value: () => ({ supported: true, enabled: false, blockedByWindows: false }) },
  getModelChoice: { startup: true, value: () => ({ selected: null, installed: ['lfm3:1.7b', 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'], autoModel: null, thinking: null, roles: [
    { value: 'role:flash', label: 'Faible', model: 'lfm3:1.7b', installed: true },
    { value: 'role:medium', label: 'Moyen', model: 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', installed: true }
  ], models: [{ model: 'muse-glimmer-1.5:30b-q4_K', title: 'Muse Glimmer 1.5' }, { model: 'gemma4:26b', title: 'Gemma 4 26B A4B' }] }) },
  getPhoneAccess: { startup: true, value: () => ({ state: 'off', devices: [] }) },
  getModelsLocationStatus: { startup: true, value: () => ({ root: 'D:\\Jaris', items: [{ label: 'Modèles', path: 'D:\\Jaris\\models' }] }) },
  getMyModelPicks: { startup: true, value: () => {
    // Étape 555 : les vrais choix de Jaris (Équilibré) pour une carte de 8 Go et 32 Go de RAM, notes et vitesses publiées.
    const entry = (model: string, vramGb: number, intelligence: number, localSpeed: number, readsImages = false) => ({ model, vramGb, category: 'Rapide' as const, readsImages, usedIn: [], intelligence, localSpeed, localSpeedKind: 'published' as const })
    const k2 = entry('hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M', 5.8, 8, 69.4)
    return { gpuName: 'NVIDIA GeForce RTX 3070', vramGb: 8, ramGb: 32, flash: entry('lfm3:1.7b', 1.7, 6, 150), medium: k2, large: k2, vision: entry('gemma4:26b', 19.9, 4, 37.1, true), code: k2, upgrades: {}, installCheck: { notInstalled: [], otherInstalled: ['qwen3.5:9b'] } }
  } },
  checkForUpdate: { value: () => ({ status: null, error: null }) },
  getSpeedTestModels: { startup: true, value: () => [{ model: 'lfm3:1.7b', sizeGb: 1.1, installed: true, speed: 150, testedAt: null, published: true, memoryGb: null, memoryPublished: false }] }
}
`

/**
 * Les fausses valeurs sont vérifiées par TypeScript contre les VRAIS types du pont (src/global.d.ts) : une fausse valeur
 * qui n'a pas la forme de la vraie crée un faux défaut (vu : des micros sans `index` → « clé manquante » inventée).
 */
const FAKES_TYPE = `
type Bridge = Window['jaris']
type ContextSettings = Awaited<ReturnType<Bridge['getContextSettings']>>
type Fake<F> = F extends (...args: infer A) => infer R ? { startup?: boolean; value: (...args: A) => Awaited<R> | Promise<Awaited<R>> } : never
type Fakes = { [K in keyof Bridge]?: Fake<Bridge[K]> }
`
function checkFakes() {
  const file = join(projectRoot, `tmp-monkey-fakes-${process.pid}.ts`)
  writeFileSync(file, `/// <reference path="./src/global.d.ts" />\n${FAKES_TYPE}\n${PAGE_FAKES}`)
  let problems
  try {
    const program = ts.createProgram([file], { noEmit: true, strict: false, skipLibCheck: true, types: [], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler })
    problems = ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName === file)
  } finally {
    rmSync(file, { force: true })
  }
  // Après l'effacement du fichier temporaire (process.exit dans le try l'aurait laissé dans le dépôt).
  if (problems.length) {
    for (const d of problems) console.error('Fausse valeur hors type :', ts.flattenDiagnosticMessageText(d.messageText, '\n').slice(0, 400))
    process.exit(1)
  }
}

function pageEntry(shape) {
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './src/App'
import { initRendererLanguage } from './src/lib/i18n'
${FAKES_TYPE}
${PAGE_FAKES}
const SHAPE = ${JSON.stringify(shape)}
const mayBeEmpty = new Set(SHAPE.mayBeEmpty)
const sync = new Set(SHAPE.sync)
const monkey = (window.__monkey = { calls: {}, unfaked: {}, listeners: {}, failRate: ${FAIL_RATE}, errors: [] })
window.addEventListener('error', (event) => monkey.errors.push({ kind: 'exception', message: String(event.error?.message ?? event.message), stack: String(event.error?.stack ?? '') }))
window.addEventListener('unhandledrejection', (event) => monkey.errors.push({ kind: 'unhandled', message: String(event.reason?.message ?? event.reason), stack: String(event.reason?.stack ?? '') }))
window.open = () => null
window.jaris = new Proxy({}, {
  get(_target, key) {
    if (typeof key !== 'string' || key === 'then') return undefined
    // Étape 621 : une graine sur deux, la version Microsoft Store (réglages et écran du disque différents).
    if (key === 'storeBuild') return window.__store === true
    if (key.startsWith('on')) return (callback) => { (monkey.listeners[key] ??= []).push(callback); return () => { monkey.listeners[key] = (monkey.listeners[key] ?? []).filter((c) => c !== callback) } }
    return (...args) => {
      monkey.calls[key] = (monkey.calls[key] ?? 0) + 1
      const fake = FAKES[key]
      const fail = () => new Error('Échec simulé par le test singe : ' + key)
      if (sync.has(key)) {
        if (fake) return fake.value(...args)
        if (mayBeEmpty.has(key)) return undefined
        monkey.unfaked[key] = (monkey.unfaked[key] ?? 0) + 1
        throw fail()
      }
      if (fake && (fake.startup || Math.random() >= monkey.failRate)) return Promise.resolve().then(() => fake.value(...args))
      if (fake) return Promise.reject(fail())
      if (mayBeEmpty.has(key)) return Promise.resolve(null)
      monkey.unfaked[key] = (monkey.unfaked[key] ?? 0) + 1
      return Promise.reject(fail())
    }
  }
})
initRendererLanguage()
createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>)
`
}

function buildPage(shape, dir) {
  const entryPath = join(projectRoot, `tmp-monkey-entry-${process.pid}.tsx`)
  const bundlePath = join(dir, 'bundle.js')
  writeFileSync(entryPath, pageEntry(shape))
  try {
    buildSync({
      entryPoints: [entryPath],
      bundle: true,
      format: 'iife',
      jsx: 'automatic',
      alias: { '@': join(projectRoot, 'src') },
      loader: { '.png': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl', '.jpg': 'dataurl', '.wav': 'dataurl', '.mp3': 'dataurl' },
      // Le React de développement : ses messages d'erreur nomment le composant (et il avertit des clés manquantes…).
      define: { 'process.env.NODE_ENV': '"development"' },
      outfile: bundlePath,
      logLevel: 'silent'
    })
  } finally {
    rmSync(entryPath, { force: true })
  }
  const assets = join(projectRoot, 'out', 'renderer', 'assets')
  const cssFile = globSync(join(assets, 'index-*.css'))[0]
  if (!cssFile) throw new Error('CSS compilé introuvable : lance d’abord « npm run build ».')
  const css = readFileSync(cssFile, 'utf8').replace(/url\(\.\/([^)]+\.woff2?)\)/g, (_, file) => `url(${pathToFileURL(join(assets, file)).href})`)
  const pagePath = join(dir, 'page.html')
  writeFileSync(pagePath, `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`)
  return pagePath
}

/** Générateur pseudo-aléatoire à graine (mulberry32) : la même graine refait les mêmes choix. */
function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TEXTS = [
  'bonjour', "j'ai plus de connexion, je fais quoi ?", 'ouvre le bloc-notes', 'dessine un chat', '', '   ', '?',
  'x'.repeat(3000), '😀🎉 émojis et accents àéîõü', '<img src=x onerror=alert(1)>', '```js\nconsole.log("code")\n```',
  'https://example.com', '1234567890', 'ligne 1\nligne 2\nligne 3', 'مرحبا بالعالم', '%s %d {{x}} ${y}', 'rappelle-moi dans 5 minutes'
]
const KEYS = ['Escape', 'Enter', 'Tab', 'Shift+Tab', 'ArrowDown', 'ArrowUp', 'Space', 'Control+a', 'Backspace']
const WIDTHS = [480, 760, 1024, 1366, 1920]

const firstLine = (text) => String(text).split('\n')[0].slice(0, 300)
/** Signature d'un défaut : son message sans les nombres, et le premier emplacement de NOTRE code dans la pile. */
function signature(kind, message, stack = '') {
  // Les piles viennent du paquet (bundle.js) : la première fonction nommée sert à distinguer deux mêmes messages.
  const where = String(stack).split('\n').map((line) => line.match(/at (\w[\w.$]*) \(/)?.[1]).find(Boolean) ?? ''
  return `${kind} | ${firstLine(message).replace(/\d+/g, 'N')} | ${where}`
}

async function session(browser, pagePath, seed, deadline, findings, coverage, outDir) {
  const rng = random(seed)
  const pick = (items) => items[Math.floor(rng() * items.length)]
  const width = pick(WIDTHS)
  const colorScheme = rng() < 0.5 ? 'dark' : 'light'
  const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme })
  await page.addInitScript(`window.__store = ${seed % 2 === 0}`)
  const actions = []
  const record = (kind, message, stack, extra = {}) => {
    const sig = signature(kind, message, stack)
    const known = findings.get(sig)
    if (known) return void known.count++
    const shot = join(outDir, `defaut-${findings.size + 1}.png`)
    findings.set(sig, { kind, message: firstLine(message), stack: String(stack).split('\n').slice(0, 8).join('\n'), count: 1, seed, width, colorScheme, lastActions: actions.slice(-20), screenshot: shot, ...extra })
    page.screenshot({ path: shot }).catch(() => {})
  }
  page.on('console', async (message) => {
    // React écrit ses avertissements avec des « %s » : on les remplit avec les vrais arguments (nom du composant…).
    let text = message.text()
    if (text.includes('%s')) {
      const values = await Promise.all(message.args().slice(1).map((arg) => arg.jsonValue().catch(() => '?')))
      if (args.debug) console.log('[console]', values.join(' | ').slice(0, 3000))
      text = values.reduce((acc, value) => acc.replace('%s', String(value).slice(0, 400)), text.split(/\s+at /)[0])
      // « Check the render method of `OptionsMenu` » est sur la ligne suivante : tout sur une ligne, sans la pile.
      text = text.split(/\n\s+at /)[0].replace(/\s+/g, ' ')
    }
    if (message.type() === 'error') {
      // Les échecs simulés non gérés et les exceptions arrivent aussi par la page elle-même (comptés une seule fois).
      if (text.startsWith('Uncaught') || text.includes('Échec simulé par le test singe')) return
      record(/\[ErrorBoundary\]/.test(text) ? 'écran tombé' : 'console.error', text, message.location()?.url ?? '')
    } else if (message.type() === 'warning' && /^Warning:|React/.test(text)) record('avertissement React', text, '')
  })
  page.on('dialog', (dialog) => (rng() < 0.5 ? dialog.accept() : dialog.dismiss()).catch(() => {}))
  page.on('popup', (popup) => popup.close().catch(() => {}))
  await page.route(/^(?!file:|data:|blob:)/, (route) => route.abort())
  const pageUrl = pathToFileURL(pagePath).href
  await page.goto(pageUrl)
  await page.waitForSelector('.app-rail', { timeout: 15_000 }).catch(() => record('page blanche', 'La fenêtre ne s’affiche pas au démarrage', ''))

  for (let step = 0; step < ACTIONS_PER_SESSION && Date.now() < deadline; step++) {
    const roll = rng()
    try {
      if (roll < 0.68) {
        const targets = await page.evaluate(() => {
          const selector = 'button, [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], a[href], summary, label, select, input[type=checkbox], input[type=radio], input[type=range], .rail__item'
          return [...document.querySelectorAll(selector)]
            .filter((el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true')
            .map((el) => {
              const box = el.getBoundingClientRect()
              const visible = box.width > 2 && box.height > 2 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth
              const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60)
              return visible && { x: box.left + box.width / 2, y: box.top + box.height / 2, label: `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} « ${label} »` }
            })
            .filter(Boolean)
        })
        if (!targets.length) continue
        const target = pick(targets)
        actions.push(`clic ${target.label}`)
        coverage.add(target.label)
        await page.mouse.click(target.x, target.y)
      } else if (roll < 0.83) {
        const fields = await page.evaluate(() =>
          [...document.querySelectorAll('textarea, input:not([type]), input[type=text], input[type=search], input[type=url], input[type=number], input[type=email], input[type=password], [contenteditable=true]')]
            .filter((el) => !el.disabled && !el.readOnly)
            .map((el, i) => {
              const box = el.getBoundingClientRect()
              el.dataset.monkeyField = String(i)
              return box.width > 2 && box.height > 2 && box.top < innerHeight && box.left < innerWidth ? { i, label: (el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.className || '').slice(0, 50) } : null
            })
            .filter(Boolean)
        )
        if (!fields.length) continue
        const field = pick(fields)
        const text = pick(TEXTS)
        actions.push(`écrit dans « ${field.label} » : ${JSON.stringify(text.slice(0, 40))}${text.length > 40 ? '…' : ''}`)
        await page.fill(`[data-monkey-field="${field.i}"]`, text, { timeout: 2000 })
        if (rng() < 0.5) {
          actions.push('touche Entrée')
          await page.keyboard.press('Enter')
        }
      } else if (roll < 0.93) {
        const key = pick(KEYS)
        actions.push(`touche ${key}`)
        await page.keyboard.press(key)
      } else if (roll < 0.97) {
        const next = pick(WIDTHS)
        actions.push(`largeur ${next} px`)
        await page.setViewportSize({ width: next, height: 800 })
      } else {
        actions.push('défilement')
        await page.mouse.wheel(0, (rng() - 0.3) * 2000)
      }
    } catch (err) {
      // Un élément qui a disparu entre la liste et le clic : normal dans une interface vivante, pas un défaut.
      if (!/Target (page|closed)|detached|not attached|Timeout/i.test(String(err))) actions.push(`(action impossible : ${firstLine(err.message)})`)
    }
    await page.waitForTimeout(20 + rng() * 200)

    // L'écran répond-il encore ? (une boucle infinie ou un calcul énorme le fige)
    const alive = await Promise.race([page.evaluate(() => true).catch(() => false), new Promise((r) => setTimeout(() => r('figé'), 5000))])
    if (alive === 'figé') {
      record('écran figé', 'La page ne répond plus depuis 5 secondes', '')
      break
    }
    const health = await page.evaluate(() => {
      const errors = window.__monkey.errors.splice(0)
      return {
        errors,
        rail: Boolean(document.querySelector('.app-rail')),
        fallen: [...document.querySelectorAll('.error-panel__detail')].map((el) => el.textContent),
        overflow: document.documentElement.scrollWidth - innerWidth,
        // Étape 619 : une grande zone sans barre de défilement (overflow hidden) qui a défilé toute seule = écran noir.
        shifted: [...document.querySelectorAll('html, body, #root, #root *')]
          .filter((el) => el.scrollTop > 40 && el.clientHeight > 300 && ['hidden', 'visible'].includes(getComputedStyle(el).overflowY))
          .map((el) => `${el.className || el.tagName} (${Math.round(el.scrollTop)} px)`),
        mode: document.querySelector('.rail__item[aria-current="page"], .rail__item--active')?.getAttribute('aria-label') ?? ''
      }
    }).catch(() => null)
    if (!health) break
    if (page.url() !== pageUrl) {
      record('navigation', `La fenêtre a quitté Jaris pour ${firstLine(page.url())}`, '')
      await page.goto(pageUrl)
      await page.waitForSelector('.app-rail', { timeout: 15_000 }).catch(() => {})
      continue
    }
    for (const error of health.errors) {
      if (error.kind === 'unhandled' && /Échec simulé par le test singe/.test(error.message)) {
        // À l'ouverture d'un écran (effet React) ou après un clic : le second est un « ça ne fait rien » pour Léo.
        const when = /commitHookEffectListMount|commitPassive/.test(error.stack) ? 'à l’ouverture d’un écran' : 'après une action'
        record(`échec non géré (${when})`, error.message.replace(/.*: /, 'Échec non affiché de '), error.stack)
      }
      else if (error.kind !== 'unhandled' || !/Échec simulé/.test(error.message)) record(error.kind, error.message, error.stack)
    }
    for (const detail of health.fallen) record('écran tombé', detail ?? '', '')
    if (!health.rail) {
      record('page blanche', 'La barre de gauche a disparu (tout l’écran est tombé)', '')
      break
    }
    for (const zone of health.shifted) record('écran décalé', `${zone.replace(/ \(.*/, '')} a défilé alors qu’il n’a pas de barre`, zone)
    if (health.overflow > 1) record('débordement', `La page déborde de ${health.overflow} px à droite (mode ${health.mode || '?'})`, '', { width: page.viewportSize()?.width })
  }
  const calls = await page.evaluate(() => ({ calls: window.__monkey.calls, unfaked: window.__monkey.unfaked })).catch(() => ({ calls: {}, unfaked: {} }))
  await page.close().catch(() => {})
  return calls
}

checkFakes()
const shape = bridgeShape()
const runDir = join(outRoot, new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(runDir, { recursive: true })
const buildDir = mkdtempSync(join(tmpdir(), 'jaris-monkey-'))
const pagePath = buildPage(shape, buildDir)
const browser = await chromium.launch()
const findings = new Map()
const coverage = new Set()
const calls = {}
const unfaked = {}
const deadline = Date.now() + MINUTES * 60_000
let seed = FIRST_SEED
let sessions = 0
console.log(`Test singe : ${MINUTES} min, graine ${FIRST_SEED}, ${ACTIONS_PER_SESSION} actions par session, échecs simulés ${Math.round(FAIL_RATE * 100)} %`)
try {
  while (Date.now() < deadline) {
    const result = await session(browser, pagePath, seed, deadline, findings, coverage, runDir)
    for (const [k, v] of Object.entries(result.calls)) calls[k] = (calls[k] ?? 0) + v
    for (const [k, v] of Object.entries(result.unfaked)) unfaked[k] = (unfaked[k] ?? 0) + v
    sessions++
    seed++
    process.stdout.write(`  session ${sessions} (graine ${seed - 1}) : ${findings.size} défaut(s) distinct(s) jusqu'ici\n`)
  }
} finally {
  await browser.close()
  rmSync(buildDir, { recursive: true, force: true })
}

const sorted = [...findings.values()].sort((a, b) => b.count - a.count)
const report = [
  `# Test singe — ${new Date().toLocaleString('fr-FR')}`,
  '',
  `${sessions} session(s), graines ${FIRST_SEED} à ${seed - 1}, ${coverage.size} éléments différents cliqués, ${Object.keys(calls).length} fonctions du pont appelées.`,
  `**${sorted.length} défaut(s) distinct(s).**`,
  '',
  ...sorted.flatMap((f, i) => [
    `## ${i + 1}. [${f.kind}] ${f.message}`,
    `- ${f.count} fois ; première fois : graine ${f.seed}, ${f.width} px, thème ${f.colorScheme}, capture ${f.screenshot}`,
    f.stack ? '```\n' + f.stack + '\n```' : '',
    '- Dernières actions :',
    ...f.lastActions.map((a) => `  - ${a}`),
    ''
  ]),
  '## Fonctions du pont appelées sans fausse valeur (elles ont échoué exprès)',
  ...Object.entries(unfaked).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k} : ${v}`)
].join('\n')
writeFileSync(join(runDir, 'rapport.md'), report)
writeFileSync(join(runDir, 'defauts.json'), JSON.stringify(sorted, null, 2))
console.log(`\n${sorted.length} défaut(s) distinct(s). Rapport : ${join(runDir, 'rapport.md')}`)
