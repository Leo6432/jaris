import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModelChoice } from './load-model-choice.mjs'

/**
 * electron/services/modelChoice.ts — étape 141, Léo : « ajoute dans chat code vocal, la possibilité de
 * choisir le model ou faire auto ». Le module est pur : ce qui est testé ici est exactement ce qu'utilisent
 * main.ts (enregistrement du choix), assistant.ts (Chat/Vocal) et codeGenerator.ts (Code).
 */
const { resolveChosenModel, selectableModels, conversationModels, buildModelChoiceInfo, applyModelChoice } = loadModelChoice()

const installed = ['qwen3.5:4b', 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF:latest', 'nomic-embed-text:latest', 'gemma4:12b']

test('Auto par défaut : aucun choix enregistré, aucun profil', () => {
  assert.equal(resolveChosenModel(null, 'chat', installed), null)
  assert.equal(resolveChosenModel({ modelChoices: {} }, 'voice', installed), null)
})

test('un rôle choisi utilise le modèle actuel de ce rôle, pour CE mode seulement', () => {
  const profile = { models: { flash: 'qwen3.5:4b', medium: 'gemma4:12b', large: 'qwen3.5:4b' }, modelChoices: { chat: 'role:medium' } }
  assert.equal(resolveChosenModel(profile, 'chat', installed), 'gemma4:12b')
  assert.equal(resolveChosenModel(profile, 'voice', installed), null)
  assert.equal(resolveChosenModel(profile, 'code', installed), null)
})

test('un nom sans tag et son écriture `:latest` désignent le même modèle installé', () => {
  const profile = { modelChoices: { chat: 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF' } }
  assert.equal(resolveChosenModel(profile, 'chat', installed), 'hf.co/bartowski/ai9stars_G9v3-3B-GGUF')
})

test('un modèle choisi puis supprimé retombe sur Auto', () => {
  assert.equal(resolveChosenModel({ models: { flash: 'llama3:8b' }, modelChoices: { chat: 'role:flash' } }, 'chat', installed), null)
})

test("un modèle d'embedding n'est jamais proposé ni accepté (il ne sait pas discuter)", () => {
  assert.ok(!selectableModels(installed).includes('nomic-embed-text:latest'))
  assert.equal(resolveChosenModel({ modelChoices: { chat: 'nomic-embed-text:latest' } }, 'chat', installed), null)
  assert.throws(() => applyModelChoice({ models: { flash: 'nomic-embed-text:latest' } }, 'chat', 'role:flash', installed), /pas installé/)
})

test("enregistrer : un rôle non installé est refusé, null remet Auto, les autres modes sont conservés", () => {
  assert.throws(() => applyModelChoice({}, 'chat', 'role:medium', installed), /pas installé/)
  const set = applyModelChoice({ name: 'Léo', models: { medium: 'gemma4:12b' }, modelChoices: { voice: 'role:flash' } }, 'chat', 'role:medium', installed)
  assert.equal(JSON.stringify(set.modelChoices), JSON.stringify({ voice: 'role:flash', chat: 'role:medium' }))
  assert.equal(set.name, 'Léo', 'le reste du profil est intact')
  const reset = applyModelChoice(set, 'chat', null, [])
  assert.equal(JSON.stringify(reset.modelChoices), JSON.stringify({ voice: 'role:flash' }))
})

test('un mode inconnu venant du renderer est refusé', () => {
  assert.throws(() => applyModelChoice({}, 'admin', 'role:medium', installed), /Mode inconnu/)
})

test('le sélecteur expose les cinq rôles sans utiliser les noms comme choix', () => {
  const profile = { models: { flash: 'qwen3.5:4b', medium: 'gemma4:12b', large: 'qwen3.5:4b' }, visionModel: 'gemma4:12b', codeModel: 'qwen3.5:4b', modelChoices: { voice: 'role:medium' } }
  const code = buildModelChoiceInfo(profile, 'code', installed)
  assert.equal(code.autoModel, 'qwen3.5:4b')
  assert.equal(code.selected, null)
  const voice = buildModelChoiceInfo(profile, 'voice', installed)
  assert.equal(voice.autoModel, null)
  assert.equal(voice.selected, 'role:medium')
  assert.deepEqual(Array.from(voice.roles, (role) => role.label), ['Faible', 'Moyen', 'Élevé'], 'ni Vision (étape 198) ni Code (étape 201) pour discuter')
  assert.deepEqual(Array.from(code.roles), [], 'en Code, aucun choix : toujours le modèle Code (étape 201)')
  assert.ok(!voice.installed.includes('nomic-embed-text:latest'))
})

test('un rôle suit le nouveau modèle du profil après un retest de configuration', () => {
  const profile = { models: { flash: 'qwen3.5:4b' }, modelChoices: { chat: 'role:flash' } }
  assert.equal(resolveChosenModel(profile, 'chat', installed), 'qwen3.5:4b')
  profile.models.flash = 'gemma4:12b'
  assert.equal(resolveChosenModel(profile, 'chat', installed), 'gemma4:12b')
})

test("Ollama injoignable : le choix enregistré reste affiché, jamais présenté comme perdu", () => {
  const info = buildModelChoiceInfo({ modelChoices: { chat: 'gemma4:12b' } }, 'chat', null)
  assert.equal(info.selected, 'gemma4:12b')
  assert.equal(info.installed, null)
})

test('étape 198 : un ancien choix « role:vision » retombe sur Auto, et ne peut plus être enregistré', () => {
  const profile = { models: { flash: 'qwen3.5:4b', medium: 'gemma4:12b', large: 'qwen3.5:4b' }, visionModel: 'gemma4:12b', modelChoices: { chat: 'role:vision' } }
  assert.equal(resolveChosenModel(profile, 'chat', ['gemma4:12b', 'qwen3.5:4b']), null)
  assert.equal(buildModelChoiceInfo(profile, 'chat', ['gemma4:12b', 'qwen3.5:4b']).selected, null)
  assert.throws(() => applyModelChoice(profile, 'chat', 'role:vision', ['gemma4:12b']))
})

test('étape 201 : Code ne se choisit pas, et « role:code » n’existe plus en Chat/Vocal', () => {
  const profile = { models: { flash: 'qwen3.5:4b', medium: 'gemma4:12b', large: 'qwen3.5:4b' }, codeModel: 'gemma4:12b', modelChoices: { chat: 'role:code', code: 'role:large' } }
  assert.equal(resolveChosenModel(profile, 'chat', ['gemma4:12b', 'qwen3.5:4b']), null, 'ancien choix Code en Chat → Auto')
  assert.equal(resolveChosenModel(profile, 'code', ['gemma4:12b', 'qwen3.5:4b']), null, 'ancien choix en Code ignoré')
  assert.throws(() => applyModelChoice(profile, 'code', 'role:large', ['qwen3.5:4b']), /toujours le modèle Code/)
  assert.throws(() => applyModelChoice(profile, 'chat', 'role:code', ['gemma4:12b']))
  assert.equal(applyModelChoice(profile, 'code', null, []).modelChoices.code, undefined, 'revenir à Auto reste possible')
})

test('étape 617 : tous les modèles installés qui savent discuter, avec un nom lisible, jamais en Code', () => {
  const own = ['muse-glimmer-1.5:30b-q4_K', 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', 'nomic-embed-text:latest', 'hf.co/mradermacher/MAI-UI-8B-GGUF:Q4_K_M', 'lfm3-vl:2b', 'inconnu:latest']
  const info = buildModelChoiceInfo({ models: { flash: own[1] } }, 'chat', own)
  assert.equal(JSON.stringify(info.models), JSON.stringify([
    { model: 'inconnu', title: 'inconnu' },
    { model: 'muse-glimmer-1.5:30b-q4_K', title: 'Muse Glimmer 1.5' },
    { model: 'hf.co/Nanbeige/Nanbeige4.3-3B-GGUF:Q4_K_M', title: 'Nanbeige4.3-3B' }
  ]))
  assert.equal(buildModelChoiceInfo({}, 'code', own).models.length, 0)
  assert.equal(buildModelChoiceInfo({}, 'chat', null).models.length, 0, 'Ollama injoignable')
})

test('étape 617 : un modèle précis est accepté s’il est vraiment installé, et gardé sous le nom que Jaris connaît', () => {
  const own = ['muse-glimmer-1.5:30b-q4_K', 'north-mini-code-1.0:latest', 'lfm3-vl:2b', 'inconnu:latest', 'hf.co/mradermacher/MAI-UI-8B-GGUF:Q4_K_M']
  const chosen = applyModelChoice({}, 'voice', 'muse-glimmer-1.5:30b-q4_K', own)
  assert.equal(chosen.modelChoices.voice, 'muse-glimmer-1.5:30b-q4_K')
  assert.equal(resolveChosenModel(chosen, 'voice', own), 'muse-glimmer-1.5:30b-q4_K')
  assert.equal(buildModelChoiceInfo(chosen, 'voice', own).selected, 'muse-glimmer-1.5:30b-q4_K')
  // Sans « :latest » : les nettoyages comparent ce nom à celui du catalogue pour ne jamais effacer un modèle choisi.
  assert.equal(applyModelChoice({}, 'chat', 'inconnu:latest', own).modelChoices.chat, 'inconnu')
  assert.equal(resolveChosenModel({ modelChoices: { chat: 'inconnu' } }, 'chat', own), 'inconnu')
  for (const refused of ['qwen4:35b-a3b', 'lfm3-vl:2b', 'north-mini-code-1.0', own[4], '']) {
    assert.throws(() => applyModelChoice({}, 'chat', refused, own), /pas installé/, refused)
  }
  assert.throws(() => applyModelChoice({}, 'code', 'muse-glimmer-1.5:30b-q4_K', own), /toujours le modèle Code/)
})
