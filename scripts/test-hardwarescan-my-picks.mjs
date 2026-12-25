import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { promisify } from 'node:util'
import ts from 'typescript'
import { withI18n } from './i18n-test-module.mjs'
import { scoresModule } from './verified-scores-for-tests.mjs'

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
 * leur forme « 6/6 » pour se lire facilement ; elles deviennent ici des notes (6/6 → 20, 5/6 → 16,7) : deux modèles à
 * égalité le restent, un modèle moins bon le reste aussi. Étape 555 : ces notes remplacent celles d'Artificial Analysis
 * (module shared/modelScores.ts, une seule note pour tous les rôles) au lieu des notes UGI, sur des modèles encore au
 * catalogue (les anciens exemples qwen3.5, gemma4:12b… sont retirés de Jaris) ; Ollama 0.40.18, qui charge K2 Horizon.
 */
const nodeRequire = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../electron/services/hardwareScan.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

/** « | modèle | 5/6 | » → note proportionnelle (sur 20), au format de shared/modelScores.ts (étape 555). */
function asScores(md) {
  const scores = {}
  for (const [, model, ok, total] of md.matchAll(/^\| ([^|]+?) \| (\d+)\/(\d+) \|$/gm)) scores[model] = Math.round((2000 * Number(ok)) / Number(total)) / 100
  return scoresModule(scores)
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
      readFileSync: () => {
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      }
    },
    '../../shared/modelScores': asScores(verifiedToolScoresMd),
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
  exports.setOllamaVersionSource(() => '0.40.18')
  return exports
}

// K2 Horizon 3.7B (5,8 Go chargé, contexte 16 384) et gemma4:e4b (7,4 Go) sont tous deux candidats Médium
// (MEDIUM_CANDIDATES, hardwareScan.ts) : ils deviennent atteignables à 5,8+1=6,8 Go et 7,4+1=8,4 Go de VRAM totale
// (GPU_RESERVED_GB=1 dans le vrai fichier depuis l'étape 158 : la transcription ne prend plus la carte).
// Étape 555 : la paire était qwen3.5:4b/gemma4:12b, retirés (pas de note d'Artificial Analysis). K2 Horizon 0.9B (1,7 Go
// chargé, moins bien noté) fixe le gabarit des « petits » (étape 318 : deux fois le plus léger noté, 3,4 Go) : sans lui,
// les deux modèles de la paire seraient dans le même gabarit et le repli des petites cartes déciderait à leur place.
const K2_TINY = 'hf.co/IFM/K2-Horizon-0.9B-GGUF:Q4_K_M'
const K2_SMALL = 'hf.co/IFM/K2-Horizon-3.7B-GGUF:Q4_K_M'
const K2_MID = 'hf.co/IFM/K2-Horizon-7B-GGUF:Q4_K_M'
const E4B = 'gemma4:e4b'
const VERIFIED_MD = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', `| ${K2_TINY} | 3/6 |`, `| ${K2_SMALL} | 6/6 |`, `| ${E4B} | 6/6 |`].join('\n')

test('deux VRAM TOTALES dans le même intervalle obtiennent garanti le même modèle Médium', async () => {
  const { pickBestModelsFromBenchmark: pick7 } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 7 * 1024 })
  const { pickBestModelsFromBenchmark: pick8 } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 8 * 1024 })
  const result7 = await pick7()
  const result8 = await pick8()
  assert.equal(result7.models.medium, K2_SMALL)
  assert.equal(result8.models.medium, K2_SMALL)
})

test('une VRAM au-delà du seuil suivant obtient le modèle Médium suivant (gemma4:e4b), dès 10 Go', async () => {
  // Étape 602 : gemma4:e4b prend 8,2 Go chargé (mesuré par Léo, contexte 16 384 ; 7,8 estimés avant) : il faut 10 Go de
  // carte (1 Go réservé), plus 9.
  const { pickBestModelsFromBenchmark } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 10 * 1024 })
  const result = await pickBestModelsFromBenchmark()
  assert.equal(result.models.medium, E4B)
})

// Étapes 498-499 : plus d'autre table pour départager. À note égale, seule la taille (colonne VRAM) départage : le plus
// gros. Étape 555 : la paire qwen3.5:4b/qwen3.5:9b (retirés) devient K2 Horizon 3.7B/7B (5,8 et 8,3 Go chargés).
test('étape 499 : à note égale, le plus gros (K2 Horizon 7B)', async () => {
  const md = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', `| ${K2_SMALL} | 6/6 |`, `| ${K2_MID} | 6/6 |`].join('\n')
  const { pickBestModelsFromBenchmark } = setup({ verifiedToolScoresMd: md, vramMib: 12 * 1024 })
  assert.equal((await pickBestModelsFromBenchmark()).models.medium, K2_MID)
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
// Étape 555 : qwen3.5:35b et qwen3.5:0.8b (retirés) deviennent nemotron-3.5-lightning:30b (24,7 Go chargé, fait pour
// déborder) et K2 Horizon 0.9B.
const BIG = 'nemotron-3.5-lightning:30b'
const VERIFIED_MD_OFFLOAD = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', `| ${BIG} | 6/6 |`, `| ${K2_TINY} | 6/6 |`].join('\n')

test('la vraie RAM de la machine compte pour Puissant (choix personnalisé)', async () => {
  const { getMyModelPicks: littleRam } = setup({ verifiedToolScoresMd: VERIFIED_MD_OFFLOAD, vramMib: 8 * 1024, ramGb: 8 })
  const { getMyModelPicks: lotsOfRam } = setup({ verifiedToolScoresMd: VERIFIED_MD_OFFLOAD, vramMib: 8 * 1024, ramGb: 64 })
  assert.equal((await littleRam()).large.model, K2_TINY, '8 Go de RAM : pas assez pour faire déborder un modèle de 25 Go')
  assert.equal((await lotsOfRam()).large.model, BIG, '64 Go de RAM : le gros modèle Puissant devient atteignable')
})

// Étape 138, Léo : "dans le palier rapide j'ai G9v3-3B mais il utilise pas G9v3-3B ça a rien telecharger".
// La carte affichait le modèle IDÉAL, pas celui du profil (celui que Jaris utilise vraiment).
// Étape 360 : à note égale, le modèle en service reste (pas de changement entre modèles équivalents). Le meilleur choix
// signalé ici l'est donc par une vraie différence : la fiabilité du modèle en service est moins bonne.
const VERIFIED_MD_UPGRADE = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', `| ${K2_TINY} | 3/6 |`, `| ${K2_SMALL} | 5/6 |`, `| ${E4B} | 6/6 |`].join('\n')

test('la carte montre le modèle RÉELLEMENT utilisé (profil), et le meilleur à part s\'il diffère', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD_UPGRADE, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({ name: 'Léo', models: { flash: K2_SMALL, medium: K2_SMALL, large: K2_SMALL } })
  assert.equal(picks.medium.model, K2_SMALL, 'la ligne Médium doit montrer le modèle utilisé, pas l\'idéal')
  assert.equal(picks.upgrades.medium?.model, E4B, 'le meilleur choix (gemma4:e4b) doit être signalé à part')
  assert.equal(picks.upgrades.medium?.blockedReason, null, 'pas bloqué : il suffit de retester')
})

test('étape 360 : à note égale (aucun vote, même fiabilité), le modèle en service reste, aucun meilleur choix signalé', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({ name: 'Léo', models: { flash: K2_SMALL, medium: K2_SMALL, large: K2_SMALL } })
  assert.equal(picks.medium.model, K2_SMALL)
  assert.equal(picks.upgrades.medium, undefined)
})

// 03/10/2026, Léo : « qwen3.8:27b 46 tok/s Intelligence 33,7 — » sur la ligne Code. Un modèle de conversation
// choisi pour le code n'a pas de score de code : sa ligne doit montrer son score de conversation.
// Étape 555 : plus de note UGI ni de force aux duels — la ligne porte la note d'Artificial Analysis du modèle du profil
// (16,67 ici), pas celle du modèle idéal (gemma4:e4b, 20). Une seule note : plus de note de code à part.
test('ligne Code : le modèle du profil affiche SES notes, jamais « — »', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD_UPGRADE, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({ name: 'Léo', codeModel: K2_SMALL })
  assert.equal(picks.code.model, K2_SMALL)
  assert.equal(picks.upgrades.code?.model, E4B, 'le modèle idéal est un autre : la ligne montre bien celui du profil')
  assert.equal(picks.code.intelligence, 16.67)
  assert.equal('coding' in picks.code, false, 'plus de note de code à part')
})

test('un meilleur modèle bloqué au téléchargement est signalé avec sa raison', async () => {
  const { getMyModelPicks } = setup({ verifiedToolScoresMd: VERIFIED_MD_UPGRADE, vramMib: 12 * 1024 })
  const picks = await getMyModelPicks({
    name: 'Léo',
    models: { flash: K2_SMALL, medium: K2_SMALL, large: K2_SMALL },
    blockedModels: { [E4B]: 'bloqué par ta version d\'Ollama' }
  })
  assert.equal(picks.upgrades.medium?.blockedReason, 'bloqué par ta version d\'Ollama')
})

// Étape 611, Léo : « il me dit maintenant d'aller sur qwen mais il m'avait dit glimmer ». « Meilleur choix disponible »
// désignait un modèle MOINS bien noté : c'est sa vitesse qui le fait conseiller (étape 539), l'écran doit pouvoir le dire.
const UPGRADE_SPEEDS_MD = ['## Conversation', '| Modèle | Fiabilité |', '| --- | --- |', `| ${K2_TINY} | 3/6 |`, `| ${K2_SMALL} | 5/6 |`, `| ${E4B} | 6/6 |`].join('\n')
async function upgradesFor(inUse, speeds, vramGb = 12) {
  const scan = setup({ verifiedToolScoresMd: UPGRADE_SPEEDS_MD, vramMib: vramGb * 1024 })
  scan.setLocalSpeedResolver((model) => (model in speeds ? { speed: speeds[model], kind: 'measured' } : { speed: null, kind: null }))
  return (await scan.getMyModelPicks({ name: 'Léo', models: { flash: K2_SMALL, medium: inUse, large: inUse } })).upgrades
}
const largeUpgrade = async (inUse, speeds) => (await upgradesFor(inUse, speeds)).large

test('étape 611 : modèle en service mieux noté mais trop lent : le conseil dit que l\'autre est plus rapide, avec sa vitesse et sa note', async () => {
  const upgrade = await largeUpgrade(E4B, { [E4B]: 4.6, [K2_SMALL]: 26.1, [K2_TINY]: 60 })
  assert.equal(upgrade?.model, K2_SMALL)
  assert.equal(upgrade.faster?.model, K2_SMALL)
  assert.equal(upgrade.faster.localSpeed, 26.1)
  assert.equal(upgrade.faster.intelligence, 16.67)
})

test('étape 611 : conseil dû à la note, pas à la vitesse : jamais présenté comme « plus rapide »', async () => {
  // Le modèle en service n'est pas lent : l'autre est conseillé pour sa note.
  const better = await largeUpgrade(K2_SMALL, { [E4B]: 40, [K2_SMALL]: 30, [K2_TINY]: 60 })
  assert.equal(better?.model, E4B)
  assert.equal(better.faster, null)
  // Lent, mais l'autre est aussi mieux noté : « meilleur choix » reste exact.
  const both = await largeUpgrade(K2_SMALL, { [E4B]: 40, [K2_SMALL]: 5, [K2_TINY]: 60 })
  assert.equal(both?.model, E4B)
  assert.equal(both.faster, null)
  // Vitesse du modèle conseillé inconnue : on ne promet pas qu'il est plus rapide.
  const unknown = await largeUpgrade(E4B, { [E4B]: 4.6 })
  assert.equal(unknown?.model, K2_SMALL)
  assert.equal(unknown.faster, null)
  // Moyen ne tient plus sur la carte (8,2 Go pour 7) mais répond à 15 tokens/s : jamais annoncé « lent ».
  const { medium } = await upgradesFor(E4B, { [E4B]: 15, [K2_SMALL]: 40, [K2_TINY]: 60 }, 8)
  assert.equal(medium?.model, K2_SMALL)
  assert.equal(medium.faster, null)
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

test('étape 617 : le sélecteur propose exactement les modèles du catalogue qui savent discuter', async () => {
  const { conversationModels } = await import('./load-model-choice.mjs').then((m) => m.modelChoiceModule)
  const hs = setup({ vramMib: 24576 })
  const catalog = Array.from(hs.listCatalogNeeds(), ({ model }) => model)
  assert.ok(catalog.length > 15, 'le vrai catalogue')
  // pickSafeModel ne bascule une conversation que sur un modèle fait pour ça (CONVERSATION_MODELS).
  const canTalk = catalog.filter((model) => hs.pickSafeModel(Number.MAX_SAFE_INTEGER, [model], 'aucun') === model)
  assert.deepEqual([...conversationModels(catalog)].sort(), [...canTalk].sort())
})
