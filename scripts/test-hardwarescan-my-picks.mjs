import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'
import { ugiTable } from './verified-scores-for-tests.mjs'

/**
 * Choix des modèles pour la machine RÉELLE (hardwareScan.ts).
 *
 * Étape 137, Léo : "a la place de plalier 1 2 3 on vas faire un palier personnaliser a chacun, il ya plus de
 * palier". Les paliers de comparaison (previewHardwareTiers/previewVramSteps) ont disparu : getMyModelPicks
 * renvoie, pour la VRAM ET la RAM détectées, le modèle choisi pour chaque rôle — le même calcul que ce qui
 * est téléchargé (pickBestModelsFromBenchmark). Ce fichier vérifie que les deux ne divergent jamais, que la
 * vraie RAM compte (un choix personnalisé, contrairement aux anciens paliers identiques pour tous), et que
 * deux machines de VRAM proche obtiennent le même modèle tant qu'aucun seuil réel ne les sépare.
 *
 * Étape 533 : le choix part des notes UGI (scripts/ugi-scores.md), plus de nos scores. Les tables de ce fichier gardent
 * leur forme « 6/6 » pour se lire facilement ; elles deviennent ici des notes UGI (6/6 → 20, 5/6 → 16,7) : deux modèles à
 * égalité le restent, un modèle moins bon le reste aussi.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

/** « | modèle | 5/6 | » → note UGI proportionnelle (sur 20). */
function asUgi(md) {
  const scores = {}
  for (const [, model, ok, total] of md.matchAll(/^\| ([^|]+?) \| (\d+)\/(\d+) \|$/gm)) scores[model] = Math.round((2000 * Number(ok)) / Number(total)) / 100
  return ugiTable(scores)
}

function setup({ verifiedToolScoresMd = '', vramMib, ramGb = 32, installed = null } = {}) {
  // Voir le même commentaire dans test-hardwarescan-tiebreak.mjs : execAsync = promisify(exec) a besoin de la
  // marque [util.promisify.custom] pour résoudre vers {stdout, stderr} plutôt qu'un tableau positionnel —
  // sans elle, detectGpu() retombe silencieusement sur {name: null, vramGb: null} et ignore vramMib.
  const exec = (_cmd, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb
    callback(null, `Fake GPU, ${vramMib}\n`, '')
  }
  exec[promisify.custom] = () => Promise.resolve({ stdout: `Fake GPU, ${vramMib}\n`, stderr: '' })

  const modules = {
    child_process: { exec },
    fs: {
      readFileSync: (path) => {
        if (String(path).includes('ugi-scores.md')) return asUgi(verifiedToolScoresMd)
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      }
    },
    '../paths': { resourcesRoot: () => '/fake/resources' },
    './dataLocation': { getDataRoot: () => '/fake/data' },
    './systemResources': { RESOURCE_SAFETY_MARGIN_GB: 4, detectRamGb: () => ramGb },
    // Curseur de longueur de contexte : hardwareScan.ts importe désormais ces deux fonctions d'ollama.ts,
    // jamais appelées par les tests de ce fichier (aucune assertion ici ne porte dessus) — sans ce stub,
    // le require shim ne trouve pas './ollama' et fait échouer tout le module à charger.
    './ollama': {
      getModelInfo: async () => null,
      getInstalledModelSizeBytes: async () => null,
      // `null` = Ollama injoignable (la vérification ne doit alors rien prétendre).
      listInstalledModels: async () => {
        if (installed === null) throw new Error('Ollama injoignable')
        return installed
      }
    }
  }
  const exports = {}
  vm.runInNewContext(source, {
    exports,
    module: { exports },
    require: withI18n((name) => modules[name] ?? nodeRequire(name))
  })
  return exports
}

// qwen3.5:4b (3,4 Go) et gemma4:12b (7,6 Go) sont tous deux candidats Médium (MEDIUM_CANDIDATES,
// hardwareScan.ts) : ils deviennent atteignables à 3,4+1=4,4 Go et 7,6+1=8,6 Go de VRAM totale
// (GPU_RESERVED_GB=1 dans le vrai fichier depuis l'étape 158 : la transcription ne prend plus la carte).
// Étape 220 : la paire était qwen3.5:4b/qwen3.5:9b, mais avec les vrais scores raisonnement d'Artificial
// Analysis le 9B (11,2) est MOINS bon que le 4B (13,1) — il n'est donc plus « le modèle suivant » ; gemma4:12b
// (14,2) l'est.
const VERIFIED_MD = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', '| qwen3.5:4b | 6/6 |', '| gemma4:12b | 6/6 |'].join('\n')

test('deux VRAM TOTALES dans le même intervalle obtiennent garanti le même modèle Médium', async () => {
  const { pickBestModelsFromBenchmark: pick5 } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 5 * 1024 })
  const { pickBestModelsFromBenchmark: pick7 } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 7 * 1024 })
  const result5 = await pick5()
  const result7 = await pick7()
  assert.equal(result5.models.medium, 'qwen3.5:4b')
  assert.equal(result7.models.medium, 'qwen3.5:4b')
})

test('une VRAM au-delà du seuil suivant obtient le modèle Médium suivant (gemma4:12b), dès 11 Go', async () => {
  // Étape 471 : gemma4:12b prend 9,4 Go chargé (contexte 16 384) : il faut 11 Go de carte (1 Go réservé), plus 9.
  const { pickBestModelsFromBenchmark } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 11 * 1024 })
  const result = await pickBestModelsFromBenchmark()
  assert.equal(result.models.medium, 'gemma4:12b')
})

// Départage par l'intelligence À FIABILITÉ ÉGALE (scores d'outils simulés identiques). Avec les vrais scores,
// qwen3.5:9b (16/17) et qwen3.5:4b (15/17) ne sont pas à égalité : voir l'étape 222 dans CLAUDE.md.
// Étape 498 : l'Intelligence Index d'Artificial Analysis (13,1 contre 11,2, qui donnait qwen3.5:4b) est retiré de
// Jaris ; étape 499 : MMLU-Pro aussi. À fiabilité égale, seule la taille (colonne VRAM) départage : le plus gros.
test('étape 499 : à note égale, le plus gros (qwen3.5:9b)', async () => {
  const md = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', '| qwen3.5:4b | 6/6 |', '| qwen3.5:9b | 6/6 |'].join('\n')
  const { pickBestModelsFromBenchmark } = setup({ verifiedToolScoresMd: md, vramMib: 12 * 1024 })
  assert.equal((await pickBestModelsFromBenchmark()).models.medium, 'qwen3.5:9b')
})

test('ce qui est affiché (getMyModelPicks) est exactement ce qui est téléchargé (pickBestModelsFromBenchmark)', async () => {
  for (const vramMib of [6 * 1024, 9 * 1024, 12 * 1024]) {
    const { getMyModelPicks, pickBestModelsFromBenchmark } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib })
    const shown = await getMyModelPicks()
    const installed = await pickBestModelsFromBenchmark()
    assert.equal(shown.flash.model, installed.models.flash)
    assert.equal(shown.medium.model, installed.models.medium)
    assert.equal(shown.large.model, installed.models.large)
    assert.equal(shown.vision.model, installed.visionModel)
    assert.equal(shown.code.model, installed.codeModel)
  }
})

test('getMyModelPicks renvoie le matériel réellement détecté, jamais une valeur inventée', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 8 * 1024, ramGb: 32 })
  const picks = await getMyModelPicks()
  assert.equal(picks.gpuName, 'Fake GPU')
  assert.equal(picks.vramGb, 8)
  assert.equal(picks.ramGb, 32)
})

// Choix PERSONNALISÉ : contrairement aux anciens paliers (étape 135, RAM de référence fixe pour que "Palier
// 1" soit identique partout), la vraie RAM compte — Puissant a le droit de déborder sur la RAM
// (LARGE_RAM_OFFLOAD_MODELS), donc à VRAM égale, plus de RAM peut donner un Puissant plus fort.
const VERIFIED_MD_OFFLOAD = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', '| qwen3.5:35b | 6/6 |', '| qwen3.5:0.8b | 6/6 |'].join('\n')

test('la vraie RAM de la machine compte pour Puissant (choix personnalisé)', async () => {
  const { getMyModelPicks: littleRam } = setup({ verifiedToolScoresMd: VERIFIED_MD_OFFLOAD, vramMib: 8 * 1024, ramGb: 8 })
  const { getMyModelPicks: lotsOfRam } = setup({ verifiedToolScoresMd: VERIFIED_MD_OFFLOAD, vramMib: 8 * 1024, ramGb: 64 })
  assert.equal((await littleRam()).large.model, 'qwen3.5:0.8b', '8 Go de RAM : pas assez pour faire déborder un modèle de 24 Go')
  assert.equal((await lotsOfRam()).large.model, 'qwen3.5:35b', '64 Go de RAM : le gros modèle Puissant devient atteignable')
})

// Étape 138, Léo : "dans le palier rapide j'ai G9v3-3B mais il utilise pas G9v3-3B ça a rien telecharger".
// La carte affichait le modèle IDÉAL, pas celui du profil (celui que Jaris utilise vraiment).
// Étape 360 : à note égale, le modèle en service reste (pas de changement entre modèles équivalents). Le meilleur choix
// signalé ici l'est donc par une vraie différence : la fiabilité du modèle en service est moins bonne.
const VERIFIED_MD_UPGRADE = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', '| qwen3.5:4b | 5/6 |', '| gemma4:12b | 6/6 |'].join('\n')

test('la carte montre le modèle RÉELLEMENT utilisé (profil), et le meilleur à part s\'il diffère', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD_UPGRADE, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({ name: 'Léo', models: { flash: 'qwen3.5:4b', medium: 'qwen3.5:4b', large: 'qwen3.5:4b' } })
  assert.equal(picks.medium.model, 'qwen3.5:4b', 'la ligne Médium doit montrer le modèle utilisé, pas l\'idéal')
  assert.equal(picks.upgrades.medium?.model, 'gemma4:12b', 'le meilleur choix (gemma4:12b) doit être signalé à part')
  assert.equal(picks.upgrades.medium?.blockedReason, null, 'pas bloqué : il suffit de retester')
})

test('étape 360 : à note égale (aucun vote, même fiabilité), le modèle en service reste, aucun meilleur choix signalé', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({ name: 'Léo', models: { flash: 'qwen3.5:4b', medium: 'qwen3.5:4b', large: 'qwen3.5:4b' } })
  assert.equal(picks.medium.model, 'qwen3.5:4b')
  assert.equal(picks.upgrades.medium, undefined)
})

// 03/10/2026, Léo : « qwen3.8:27b 46 tok/s Intelligence 33,7 — » sur la ligne Code. Un modèle de conversation
// choisi pour le code n'a pas de score de code : sa ligne doit montrer son score de conversation.
test('ligne Code : le modèle du profil affiche SA note UGI (étape 533), jamais « — »', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({ name: 'Léo', codeModel: 'qwen3.5:4b' })
  assert.equal(picks.code.model, 'qwen3.5:4b')
  assert.equal(picks.code.ugi, 20)
  assert.equal(picks.code.note.total, 20, 'force 1 (aucun vote) × 20')
})

test('un meilleur modèle bloqué au téléchargement est signalé avec sa raison', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD_UPGRADE, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({
    name: 'Léo',
    models: { flash: 'qwen3.5:4b', medium: 'qwen3.5:4b', large: 'qwen3.5:4b' },
    blockedModels: { 'gemma4:12b': 'bloqué par ta version d\'Ollama' }
  })
  assert.equal(picks.upgrades.medium?.blockedReason, 'bloqué par ta version d\'Ollama')
})

test('sans profil (écran d\'accueil) ou profil déjà à jour : aucun meilleur choix signalé', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024 })
  const fresh = await getMyModelPicks()
  assert.equal(Object.keys(fresh.upgrades).length, 0)
  const upToDate = await getMyModelPicks({
    name: 'Léo',
    models: { flash: fresh.flash.model, medium: fresh.medium.model, large: fresh.large.model },
    visionModel: fresh.vision.model,
    codeModel: fresh.code.model
  })
  assert.equal(Object.keys(upToDate.upgrades).length, 0)
})

// Étape 140, Léo : "je veut etre sur que les model visbile sont réel et pas un autre model". La carte
// compare ce qu'elle affiche à la liste RÉELLE d'Ollama (/api/tags), au lieu de le supposer.
const PROFILE = { name: 'Léo', models: { flash: 'qwen3.5:4b', medium: 'qwen3.5:4b', large: 'qwen3.5:9b' }, visionModel: 'qwen3-vl:4b', codeModel: 'qwen2.5-coder:7b' }

test('tout est installé : aucun rôle signalé, et les modèles en trop sont listés', async () => {
  const { getMyModelPicks } = setup({
    verifiedToolScoresMd: VERIFIED_MD,
    vramMib: 12 * 1024,
    installed: ['qwen3.5:4b', 'qwen3.5:9b', 'qwen3-vl:4b', 'qwen2.5-coder:7b', 'ministral-3:3b', 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest']
  })
  const picks = await getMyModelPicks(PROFILE)
  assert.deepEqual([...picks.installCheck.notInstalled], [])
  assert.deepEqual([...picks.installCheck.otherInstalled], ['ministral-3:3b', 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest'])
})

test('un modèle affiché mais absent du disque est signalé', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024, installed: ['qwen3.5:4b', 'qwen3-vl:4b', 'qwen2.5-coder:7b'] })
  const picks = await getMyModelPicks(PROFILE)
  assert.deepEqual([...picks.installCheck.notInstalled], ['large'])
})

test('un modèle sans tag est reconnu sous son nom ":latest" (comme Ollama le liste)', async () => {
  const profile = { ...PROFILE, models: { ...PROFILE.models, flash: 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF' } }
  const { getMyModelPicks } = setup({
    verifiedToolScoresMd: VERIFIED_MD,
    vramMib: 12 * 1024,
    installed: ['hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest', 'qwen3.5:4b', 'qwen3.5:9b', 'qwen3-vl:4b', 'qwen2.5-coder:7b']
  })
  const picks = await getMyModelPicks(profile)
  assert.deepEqual([...picks.installCheck.notInstalled], [])
  assert.deepEqual([...picks.installCheck.otherInstalled], [])
})

test("Ollama injoignable : la vérification ne prétend rien (null), jamais \"tout est installé\"", async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024, installed: null })
  const picks = await getMyModelPicks(PROFILE)
  assert.equal(picks.installCheck, null)
})

test("seul un modèle installé ET inutilisé peut être supprimé", async () => {
  const { isUnusedInstalledModel } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024, installed: ['qwen3.5:4b', 'qwen3.5:9b', 'ministral-3:3b'] })
  assert.equal(await isUnusedInstalledModel('ministral-3:3b', PROFILE), true)
  assert.equal(await isUnusedInstalledModel('qwen3.5:4b', PROFILE), false, 'utilisé par Rapide/Médium : jamais supprimable')
  assert.equal(await isUnusedInstalledModel('llama3:8b', PROFILE), false, 'pas installé : rien à supprimer')
})

test("étape 141 : un modèle choisi à la main (Chat/Code/Vocal) est utilisé, donc jamais proposé à la suppression", async () => {
  const profile = { ...PROFILE, modelChoices: { chat: 'ministral-3:3b' } }
  const { getMyModelPicks, isUnusedInstalledModel } = setup({
    verifiedToolScoresMd: VERIFIED_MD,
    vramMib: 12 * 1024,
    installed: ['qwen3.5:4b', 'qwen3.5:9b', 'qwen3-vl:4b', 'qwen2.5-coder:7b', 'ministral-3:3b']
  })
  const picks = await getMyModelPicks(profile)
  assert.deepEqual([...picks.installCheck.otherInstalled], [])
  assert.equal(await isUnusedInstalledModel('ministral-3:3b', profile), false)
})
