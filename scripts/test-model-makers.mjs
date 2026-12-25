import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/**
 * Étape 617 : le logo de chaque modèle dans le sélecteur (src/lib/modelMakers.ts). Un modèle ajouté au catalogue sans son
 * créateur s'afficherait avec un cube anonyme, sans que personne ne le remarque.
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'jaris-model-makers-'))
let modules
try {
  await build({
    stdin: {
      contents: "export { modelMaker } from './src/lib/modelMakers'; export { modelTitle } from './shared/modelNames'; export { MODEL_SCORES } from './shared/modelScores'",
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    format: 'esm',
    alias: { '@': join(root, 'src') },
    loader: { '.png': 'dataurl' },
    outfile: join(dir, 'makers.mjs'),
    logLevel: 'error'
  })
  modules = await import(pathToFileURL(join(dir, 'makers.mjs')).href)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const { modelMaker, modelTitle, MODEL_SCORES } = modules

test('chaque modèle du catalogue a son créateur et son logo', () => {
  const missing = Object.keys(MODEL_SCORES).filter((model) => !modelMaker(model)?.logo.startsWith('data:image/png'))
  assert.deepEqual(missing, [])
})

test('le bon créateur, même quand un autre nom apparaît dans l’identifiant', () => {
  const makers = {
    'qwen4:35b-a3b': 'Alibaba',
    'muse-glimmer-1.5:30b-q4_K': 'Meta',
    'mistral-5-nano:95b-a7b-q4_K_M': 'Mistral AI',
    'hf.co/bartowski/Nanbeige_Nanbeige4.3-33B-GGUF:Q4_K_M': 'Nanbeige Lab',
    'hf.co/IFM/K2-Horizon-MoVA-36B-A4B-GGUF:Q4_K_M': 'IFM',
    'gemma4:26b': 'Google',
    'nemotron-3-nano:4b': 'NVIDIA',
    'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M': 'OpenBMB',
    'inkling-2-mini:26b-a5b-iq4_NL': 'Thinking Machines',
    'lfm3:1.7b': 'Liquid AI',
    'north-mini-code-1.0': 'Cohere'
  }
  for (const [model, maker] of Object.entries(makers)) assert.equal(modelMaker(model)?.maker, maker, model)
  assert.equal(modelMaker('modele-inconnu:7b'), null, 'jamais un logo au hasard')
  // Un logo par créateur : deux créateurs ne partagent jamais la même image.
  const logos = Object.keys(makers).map((model) => modelMaker(model).logo)
  assert.equal(new Set(logos).size, logos.length)
})

test('un nom lisible, sans dépôt, qualité ni variante', () => {
  assert.equal(modelTitle('muse-glimmer-1.5:30b-q4_K'), 'Muse Glimmer 1.5')
  assert.equal(modelTitle('mistral-5-nano:95b-a7b-q4_K_M'), 'Mistral 5 Nano Preview', 'étape 618 : version d’essai, dite partout')
  assert.equal(modelTitle('hf.co/quelquun/Un-Modele-7B-GGUF:Q4_K_M'), 'Un-Modele-7B')
  assert.equal(modelTitle('mystere:latest'), 'mystere')
  assert.equal(modelTitle('mystere:35b-a3b'), 'mystere:35b-a3b')
  for (const model of Object.keys(MODEL_SCORES)) assert.doesNotMatch(modelTitle(model), /hf\.co|GGUF|q4|\(/i, model)
})
