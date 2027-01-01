import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'

/**
 * Deux états que main.ts doit tenir à jour : `optionsOpen` (Léo : « quand on est dans les options, Jaris ne doit pas
 * partir en widget » — réduit, il reste dans la barre des tâches, et l'écoute est en pause), et l'arrêt des programmes de
 * la voix quand on quitte. Les gardes de l'ancien repli à la perte de focus sont partis avec lui (étape 622).
 * Test STRUCTUREL : ni Windows ni vraie fenêtre ici.
 */
const projectRoot = fileURLToPath(new URL('..', import.meta.url))

function sourceWithoutComments(relativePath, jsx = ts.JsxEmit.None) {
  return ts.transpileModule(readFileSync(join(projectRoot, relativePath), 'utf8'), {
    compilerOptions: { removeComments: true, jsx, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
  }).outputText
}

const mainSource = sourceWithoutComments('electron/main.ts')

test('`optionsOpen` est bien mis à jour par le canal IPC dédié, pas laissé figé à sa valeur initiale', () => {
  assert.match(
    mainSource,
    /ipcMain\.on\(IPC_CHANNELS\.setOptionsOpen,\s*\(_event,\s*open[^)]*\)\s*=>\s*\{\s*optionsOpen = open/,
    'aucun handler `ipcMain.on(IPC_CHANNELS.setOptionsOpen, ...)` trouvé qui affecte `optionsOpen`'
  )
})

test('OptionsMenu.tsx prévient bien main.ts à chaque ouverture/fermeture de la page Options', () => {
  const optionsMenuSource = sourceWithoutComments('src/components/OptionsMenu.tsx', ts.JsxEmit.Preserve)
  assert.match(
    optionsMenuSource,
    /window\.jaris\.setOptionsOpen\(/,
    "OptionsMenu.tsx n'appelle jamais window.jaris.setOptionsOpen : main.ts ne peut alors jamais savoir " +
      'que la page Options est ouverte, et `optionsOpen` reste figé à `false` pour toute la session'
  )
})

test("quitter Jaris arrête aussi les deux programmes Python de la voix (étape 153)", () => {
  // app.quit() (mise à jour, croix, « Quitter ») ne déclenche pas 'window-all-closed' : sans cet arrêt dans
  // 'before-quit', l'écoute et la synthèse vocale survivaient à Jaris, micro ouvert.
  const source = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const handler = source.match(/app\.on\('before-quit', \(\) => \{([\s\S]*?)\n\}\)/)
  assert.ok(handler, "gestionnaire 'before-quit' introuvable")
  assert.match(handler[1], /pipeline\?\.stop\(\)/)
  assert.match(handler[1], /ttsClient\.stop\(\)/)
})
