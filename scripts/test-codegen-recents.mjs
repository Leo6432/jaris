import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { posix as posixPath } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { modelChoiceModule } from './load-model-choice.mjs'
import { loadTsModule } from './load-ts-module.mjs'
import { withI18n } from './i18n-test-module.mjs'

// `vm.runInNewContext` crée un realm SANS les globaux de Node : depuis l'étape 99, generateApp arme un
// battement de cœur (setInterval) pendant chaque appel au modèle, qui échouait ici sur un simple
// "setInterval is not defined" — un piège qui ne vient pas du code testé mais du bac à sable du test.
const TIMERS = { setInterval, clearInterval }

/**
 * Reproduit en usage réel (Léo, "si on relance jarvis, on a plus rien dans le code") : chaque application
 * générée était bien enregistrée sur le disque (generated-apps/<horodatage>-<slug>/index.html), mais rien
 * n'exposait la liste — listGeneratedApps()/loadGeneratedApp() (codeGenerator.ts) comblent ça. Mêmes mocks
 * no-op qu'ailleurs pour electron/ollama/hardwareScan/profileStore, non utilisés par ces deux fonctions.
 */
const source = ts.transpileModule(readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function setup({ dirEntries = [], readdirError = null, files = {} } = {}) {
  const modules = {
    electron: { app: { getPath: () => '/fake/userData' } },
    './dataLocation': { getDataRoot: () => '/fake/userData' },
    'fs/promises': {
      readdir: async () => {
        if (readdirError) throw readdirError
        return dirEntries
      },
      readFile: async (path) => {
        if (!(path in files)) throw new Error(`fichier simulé introuvable : ${path}`)
        return files[path]
      },
      mkdir: async () => {},
      writeFile: async () => {}
    },
    // Les vrais calculs de chemin (posix : les chemins simulés s'écrivent en /, quel que soit le système de la CI).
    path: posixPath,
    './ollama': {
      contextLimitOf: async () => null,
      fitToModelContext: async (_model, numCtx) => numCtx,
      // Étape 291 : le modèle est-il déjà chargé ? (« Charge le modèle… » avant le premier mot)
      isModelLoaded: async () => true,
      chatWithOllama: async () => ({ role: 'assistant', content: '' }),
      listInstalledModels: async () => [],
      pullModelIfMissing: async () => {},
      ModelTooLargeError: class extends Error {},
      DiskFullError: class extends Error {}
    },
    // Étape 286 : le VRAI calcul de différences (pur, sans import), pour compter les lignes écrites dans index.html.
    '../../shared/lineDiff': loadTsModule('shared/lineDiff.ts'),
    // Le VRAI contrôle de syntaxe des scripts (compile sans exécuter) : validateGeneratedHtml le consulte à chaque génération.
    './scriptSyntax': loadTsModule('electron/services/scriptSyntax.ts', { vm }),
    './appearanceFix': loadTsModule('electron/services/appearanceFix.ts'),
    './hardwareScan': { pickBestCodeModel: async () => 'test-model' },
    './modelChoice': modelChoiceModule,
    './profileStore': { getProfile: async () => null }
  }
  const exports = {}
  vm.runInNewContext(source, { exports, require: withI18n((name) => modules[name]), module: { exports }, ...TIMERS })
  return exports
}

test('liste les applications générées, les plus récentes en premier', async () => {
  const { listGeneratedApps } = setup({
    dirEntries: ['1000-jeu-snake', '3000-todo-list', '2000-calculatrice']
  })
  const apps = await listGeneratedApps()
  assert.equal(apps.length, 3)
  // Comparé en texte : depuis l'étape 560 (Promise.all), le tableau vient du « royaume » du module (deepEqual échouerait).
  assert.equal(apps.map((a) => a.label).join(' | '), 'todo list | calculatrice | jeu snake')
  assert.equal(apps.map((a) => a.timestamp).join(' '), '3000 2000 1000')
})

test('un dossier au nom inattendu (pas "horodatage-slug") est ignoré sans planter', async () => {
  const { listGeneratedApps } = setup({ dirEntries: ['1000-valide', '.DS_Store', 'sans-horodatage'] })
  const apps = await listGeneratedApps()
  assert.equal(apps.length, 1)
  assert.equal(apps[0].label, 'valide')
})

test('respecte la limite demandée', async () => {
  const { listGeneratedApps } = setup({
    dirEntries: ['1-a', '2-b', '3-c', '4-d']
  })
  const apps = await listGeneratedApps(2)
  assert.equal(apps.length, 2)
  assert.equal(apps.map((a) => a.timestamp).join(' '), '4 3')
})

// deepEqual évité pour les tableaux/objets renvoyés par le module transpilé : vm.runInNewContext leur donne
// un Array/Object d'un autre "royaume" JS, ce qui fait échouer deepStrictEqual (assert/strict) malgré un
// contenu identique — voir le même commentaire dans test-chat-session-restore.mjs.
test("dossier 'generated-apps' pas encore créé (aucune génération) : liste vide, pas une erreur", async () => {
  const { listGeneratedApps } = setup({ readdirError: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
  const apps = await listGeneratedApps()
  assert.equal(apps.length, 0)
})

test('loadGeneratedApp relit le fichier index.html du dossier donné', async () => {
  const { loadGeneratedApp } = setup({
    files: { '/fake/userData/generated-apps/1000-jeu-snake/index.html': '<!DOCTYPE html><html></html>' }
  })
  const result = await loadGeneratedApp('/fake/userData/generated-apps/1000-jeu-snake')
  assert.equal(result.html, '<!DOCTYPE html><html></html>')
  assert.equal(result.path, '/fake/userData/generated-apps/1000-jeu-snake')
  assert.equal(result.issues.length, 0)
})

test('loadGeneratedApp refuse tout dossier qui n’est pas une application générée (étape 328)', async () => {
  const { loadGeneratedApp } = setup({
    files: {
      '/fake/userData/index.html': '<html>données</html>',
      '/fake/userData/generated-apps/index.html': '<html>racine</html>',
      '/fake/userData/generated-apps/1000-jeu/sous/index.html': '<html>profond</html>'
    }
  })
  for (const path of ['/fake/userData', '/fake/userData/generated-apps', '/fake/userData/generated-apps/1000-jeu/sous', '/fake/userData/generated-apps/../']) {
    await assert.rejects(loadGeneratedApp(path), /application générée|generated/i, path)
  }
})

test('rouvrir une application dont le JavaScript ne compile pas la signale encore, en mots simples', async () => {
  // Bug vu en vrai (`function toggleAlarm(false) {`) : l'avertissement de la génération ne doit pas disparaître au
  // prochain lancement, quand on rouvre l'application depuis la liste.
  const { loadGeneratedApp } = setup({
    files: {
      '/fake/userData/generated-apps/1000-reveil/index.html':
        '<!DOCTYPE html>\n<html><body>\n<script>\nfunction toggleAlarm(false) {}\n</script>\n</body></html>'
    }
  })
  const result = await loadGeneratedApp('/fake/userData/generated-apps/1000-reveil')
  assert.equal(result.issues.length, 1)
  assert.match(result.issues[0], /ses boutons et ses animations ne réagiront pas/)
  assert.match(result.issues[0], /ligne 4, « Unexpected token 'false' »/)
  // Rouverte, pas tout juste générée : l'écran ne dit pas « générée mais non corrigée », et ne conseille pas de
  // relancer la génération (le message dit déjà d'écrire « corrige l'erreur »).
  assert.equal(result.reopened, true)
  assert.equal(result.scriptErrors, 1)
})
