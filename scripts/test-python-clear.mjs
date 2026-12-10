import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 576 (Sentry, PC en Jamaïque, quelques secondes après le lancement : « The Python installation failed: EPERM:
 * operation not permitted, unlink '…\.jaris\python-runtime\tools\python312.dll' ») : avant de réinstaller Python, les
 * programmes lancés depuis son dossier sont arrêtés, l'effacement est réessayé (antivirus), et s'il reste impossible
 * le message dit quel fichier et quoi faire — jamais « EPERM ».
 */
const nodeRequire = createRequire(import.meta.url)
const builtins = Object.fromEntries(['child_process', 'crypto', 'fs', 'fs/promises', 'path'].map((id) => [id, nodeRequire(id)]))
const python = loadTsModule('electron/services/pythonRuntime.ts', {
  ...builtins,
  './stopProgramsIn': { stopProgramsIn: async () => {} },
  './zipArchive': { unzipTo: async () => {} },
  '../config': { config: {} },
  '../paths': { pythonScriptsDir: () => '' },
  './storageRoot': { getStorageRoot: () => null },
  './jarisLocalDir': { jarisLocalDir: () => '' },
  './download': { downloadToFile: async () => 0 },
  '../../shared/failureDetail': { failureDetail: (x) => String(x) }
})

function runtimeWithFiles() {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-python-'))
  mkdirSync(join(dir, 'tools'))
  writeFileSync(join(dir, 'tools', 'python312.dll'), 'dll')
  writeFileSync(join(dir, 'stamp'), 'x')
  return dir
}

const locked = (path) => Object.assign(new Error(`EPERM: operation not permitted, unlink '${path}'`), { code: 'EPERM', path })

test('les programmes lancés depuis le dossier sont arrêtés AVANT d’effacer', async () => {
  const dir = runtimeWithFiles()
  const events = []
  try {
    await python.clearRuntimeDir(dir, {
      stop: async (folder) => events.push(`stop ${folder}`),
      remove: async (path) => {
        events.push('remove')
        rmSync(path, { recursive: true, force: true })
      },
      delays: []
    })
    assert.equal(events[0], `stop ${dir}`)
    assert.deepEqual(readdirSync(dir), [], 'dossier vidé')
    assert.ok(existsSync(dir), 'le dossier lui-même reste (jonction possible vers un autre disque)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('un fichier encore tenu un instant (antivirus) : réessayé, puis effacé', async () => {
  const dir = runtimeWithFiles()
  let refusals = 2
  try {
    await python.clearRuntimeDir(dir, {
      stop: async () => {},
      remove: async (path) => {
        if (path.endsWith('tools') && refusals-- > 0) throw locked(join(path, 'python312.dll'))
        rmSync(path, { recursive: true, force: true })
      },
      delays: [0, 0, 0]
    })
    assert.deepEqual(readdirSync(dir), [])
    assert.equal(refusals, -1, 'deux refus, puis réussi au troisième essai')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('un fichier tenu pour de bon : une phrase qui nomme le fichier et dit quoi faire, jamais « EPERM »', async () => {
  const dir = runtimeWithFiles()
  let tries = 0
  try {
    await assert.rejects(
      python.clearRuntimeDir(dir, {
        stop: async () => {},
        remove: async (path) => {
          tries++
          throw locked(join(path, 'python312.dll'))
        },
        delays: [0, 0]
      }),
      (err) => {
        assert.match(err.message, /python312\.dll/)
        assert.match(err.message, /Redémarre ton PC/)
        assert.doesNotMatch(err.message, /EPERM|unlink/)
        return true
      }
    )
    assert.equal(tries, 3, '1 essai + 2 nouveaux essais')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('une autre erreur (disque débranché…) n’est pas réessayée et garde son vrai message', async () => {
  const dir = runtimeWithFiles()
  try {
    await assert.rejects(
      python.clearRuntimeDir(dir, {
        stop: async () => {},
        remove: async () => {
          throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
        },
        delays: [0, 0]
      }),
      /ENOENT/
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('l’installation de Python passe par clearRuntimeDir (plus d’effacement direct)', () => {
  const source = nodeRequire('node:fs').readFileSync(join('electron', 'services', 'pythonRuntime.ts'), 'utf8')
  const install = source.slice(source.indexOf('export async function installPythonRuntime'))
  assert.match(install, /await clearRuntimeDir\(dir\)/)
  assert.doesNotMatch(install, /for \(const entry of await readdir\(dir\)\) await rm/)
})
