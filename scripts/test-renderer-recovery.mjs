import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 565 (Léo : « quand je clique de partout, ça bloque ou ça fait écran noir » ; Sentry : renderer « crashed ») : la
 * page de Jaris qui plante est rechargée au lieu de rester noire ; trois plantages en une minute = on arrête et Léo est
 * prévenu ; chaque plantage est noté avec la raison, le code de Windows (hexadécimal) et ce que Jaris a fait.
 * Vérifié aussi dans le VRAI Jaris (Electron sous Xvfb, plantage forcé par `Page.crash`) : la page revient ; sans le
 * correctif, elle restait morte.
 */
const recovery = loadTsModule('electron/services/rendererRecovery.ts')

function harness() {
  let now = 0
  const reloads = []
  const reports = []
  let warned = 0
  const recover = recovery.createRendererRecovery({
    now: () => now,
    reload: () => reloads.push(now),
    report: (info) => reports.push(info),
    giveUp: () => warned++
  })
  return { recover, reloads, reports, warned: () => warned, advance: (ms) => (now += ms) }
}

test('une page qui plante est rechargée, et le plantage est noté avec le code de Windows', () => {
  const h = harness()
  assert.equal(h.recover({ reason: 'crashed', exitCode: -1073741819 }), 'reloaded')
  assert.deepEqual(h.reloads, [0])
  assert.equal(JSON.stringify(h.reports), JSON.stringify([{ reason: 'crashed', exitCode: '0xC0000005', outcome: 'reloaded' }]))
})

test('une page fermée normalement n’est ni rechargée ni notée', () => {
  const h = harness()
  assert.equal(h.recover({ reason: 'clean-exit', exitCode: 0 }), 'ignored')
  assert.deepEqual(h.reloads, [])
  assert.deepEqual(h.reports, [])
})

test('plantages à répétition : 3 rechargements par minute au plus, puis Léo est prévenu UNE fois', () => {
  const h = harness()
  for (let i = 0; i < 3; i++) {
    assert.equal(h.recover({ reason: 'crashed', exitCode: 5 }), 'reloaded')
    h.advance(5_000)
  }
  assert.equal(h.recover({ reason: 'crashed', exitCode: 5 }), 'gave-up')
  assert.equal(h.recover({ reason: 'crashed', exitCode: 5 }), 'gave-up')
  assert.equal(h.reloads.length, 3)
  assert.equal(h.warned(), 1)
  assert.equal(h.reports.at(-1).outcome, 'gave-up')
})

test('des plantages espacés (plus d’une minute) sont toujours rechargés', () => {
  const h = harness()
  for (let i = 0; i < 6; i++) {
    assert.equal(h.recover({ reason: 'oom', exitCode: -536870904 }), 'reloaded')
    h.advance(61_000)
  }
  assert.equal(h.warned(), 0)
  assert.equal(h.reports[0].exitCode, '0xE0000008')
})

test('code de sortie lisible : hexadécimal pour un code Windows, décimal pour un petit code', () => {
  assert.equal(recovery.exitCodeLabel(-1073741819), '0xC0000005')
  assert.equal(recovery.exitCodeLabel(-1073740791), '0xC0000409')
  assert.equal(recovery.exitCodeLabel(5), '5')
  assert.equal(recovery.exitCodeLabel(0x80000003), '0x80000003')
})

test('main.ts : la garde est posée pour TOUTES les pages, jamais pour une page de recherche ni une appli vérifiée', () => {
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const at = main.indexOf("app.on('web-contents-created'")
  const block = main.slice(at, main.indexOf('\n})\n', at))
  assert.match(block, /createRendererRecovery\(/)
  assert.match(block, /contents\.on\('render-process-gone'[\s\S]*isSearchContents\(contents\.id\)[\s\S]*isAppCheckContents\(contents\.id\)[\s\S]*recover\(details\)/)
  assert.match(block, /contents\.reload\(\)/)
  assert.match(block, /reportRendererGone\(/)
})
