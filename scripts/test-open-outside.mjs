import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 616 (rapport d'erreur reçu d'un PC allemand, version Store 0.113.0) : Windows refuse d'ouvrir le navigateur, le
 * Microsoft Store ou ses Paramètres (0x483 : aucune application associée). Les boutons jetaient l'échec — un clic sans
 * effet. L'échec est désormais une phrase lisible, et tout passe par openOutside.ts.
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n')
// Le message exact du rapport reçu.
const REPORTED = 'Failed to open: Der angegebenen Datei ist keine Anwendung zugeordnet. (0x483)'

function load(fail) {
  const opened = []
  const openExternal = async (url) => {
    if (fail) throw new Error(fail)
    opened.push(url)
  }
  return { opened, ...loadTsModule('electron/services/openOutside.ts', { electron: { shell: { openExternal } } }) }
}

test('une page qui s’ouvre : rien à dire', async () => {
  const outside = load(null)
  await outside.openOutside('https://exemple.fr/')
  assert.deepEqual(outside.opened, ['https://exemple.fr/'])
})

test('refus de Windows : une phrase qui nomme ce qui ne s’ouvre pas, avec le vrai message de Windows', async () => {
  const outside = load(REPORTED)
  const reason = 'Der angegebenen Datei ist keine Anwendung zugeordnet. (0x483)'
  await assert.rejects(outside.openOutside('ms-windows-store://downloadsandupdates'), { message: `Échec de l'ouverture de « Microsoft Store » : ${reason}` })
  await assert.rejects(outside.openOutside('ms-settings:startupapps'), { message: `Échec de l'ouverture de « Paramètres de Windows » : ${reason}` })
  // Une page web sans navigateur par défaut : quoi faire, plutôt que le code de Windows.
  await assert.rejects(outside.openOutside('https://login.tailscale.com/a/abc'), {
    message: "Windows n'a aucun navigateur par défaut. Choisis-en un dans Paramètres → Applications → Applications par défaut."
  })
  await assert.rejects(load('Failed to open: Accès refusé. (0x5)').openOutside('https://exemple.fr/'), {
    message: "Échec de l'ouverture du navigateur : Accès refusé. (0x5)"
  })
})

test('tout Jaris ouvre une page par openOutside.ts ; ailleurs, shell.openExternal seulement là où l’échec est déjà rattrapé', () => {
  const files = readdirSync(join(root, 'electron'), { recursive: true }).map(String).filter((name) => name.endsWith('.ts'))
  assert.ok(files.length > 50, 'dossier electron/ introuvable')
  const direct = files.filter((name) => read(join('electron', name)).includes('shell.openExternal(')).map((name) => name.split(/[\\/]/).at(-1))
  assert.deepEqual(direct.sort(), ['appLauncher.ts', 'browserSearch.ts', 'openOutside.ts'])
  for (const path of ['electron/services/appLauncher.ts', 'electron/services/browserSearch.ts']) assert.match(read(path), /return openFailureMessage\(/)
  // Personne n'attend la réponse (lien cliqué, page ouverte toute seule) : une notification, jamais un rejet perdu.
  const main = read('electron/main.ts')
  assert.match(main, /function openOutsideOrNotify\(url: string\): void \{\n  openOutside\(url\)\.catch\(/)
  assert.doesNotMatch(main, /void openOutside\(/)
})

test('à l’écran, aucun bouton ne jette l’échec d’une ouverture', () => {
  for (const path of ['src/components/OptionsMenu.tsx', 'src/components/PhoneAccessSettings.tsx', 'src/App.tsx']) {
    assert.doesNotMatch(read(path), /void window\.jaris\.(?:openStartupSettings|openStoreUpdates|openPhoneAccessLink)\(\)(?!\.catch)/, path)
  }
})
