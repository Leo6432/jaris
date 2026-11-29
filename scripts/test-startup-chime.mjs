import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 538 (Léo : « un petit son d'ouverture comme Netflix et Mac » ; « doux et lumineux ») : le son est fabriqué par
 * Web Audio (aucun fichier), un arpège montant sur une note grave, volume modéré ; sans audio, aucune erreur.
 */
const chime = loadTsModule('src/lib/startupChime.ts')

function fakeContext() {
  const log = { started: [], gains: [], closed: false, resumed: false }
  const param = (value = 0) => ({ value, setValueAtTime() {}, exponentialRampToValueAtTime() {} })
  const node = (extra = {}) => ({ connect() {}, ...extra })
  const ctx = {
    currentTime: 0,
    destination: {},
    resume: async () => {
      log.resumed = true
    },
    close: async () => {
      log.closed = true
    },
    createGain: () => {
      const gain = node({ gain: param(1) })
      log.gains.push(gain)
      return gain
    },
    createBiquadFilter: () => node({ type: '', frequency: param() }),
    createDelay: () => node({ delayTime: param() }),
    createOscillator: () => {
      const osc = node({ type: '', frequency: param(), start: (at) => log.started.push({ frequency: osc.frequency.value, at, type: osc.type }), stop() {} })
      return osc
    }
  }
  return { ctx, log }
}

test('étape 538 : arpège montant de 4 notes (+ brillance) sur une note grave, volume modéré, audio réveillé', () => {
  const { ctx, log } = fakeContext()
  assert.equal(chime.playStartupChime(() => ctx), true)
  assert.equal(log.resumed, true, 'audio réveillé (sinon Chromium peut le garder en pause)')
  const sines = log.started.filter((n) => n.type === 'sine')
  assert.equal(sines.length, 5, 'la note grave + les 4 notes')
  const arpeggio = sines.filter((n) => n.frequency > 300)
  assert.deepEqual(arpeggio.map((n) => n.frequency), chime.CHIME_NOTES)
  // Montant, et chaque note après la précédente.
  for (let i = 1; i < arpeggio.length; i++) {
    assert.ok(arpeggio[i].frequency > arpeggio[i - 1].frequency && arpeggio[i].at > arpeggio[i - 1].at)
  }
  assert.ok(sines.some((n) => n.frequency < 200), 'une note grave tenue')
  assert.equal(log.started.filter((n) => n.type === 'triangle').length, 4, 'brillance discrète')
  assert.equal(log.gains[0].gain.value, chime.CHIME_VOLUME)
  assert.ok(chime.CHIME_VOLUME > 0 && chime.CHIME_VOLUME <= 0.3, 'présent sans surprendre')
  assert.ok(chime.CHIME_DURATION_S >= 1 && chime.CHIME_DURATION_S <= 2.5)
})

test('étape 538 : sans audio (création refusée ou erreur), pas de son et aucune erreur', () => {
  assert.equal(
    chime.playStartupChime(() => {
      throw new Error('pas de carte son')
    }),
    false
  )
  const { ctx, log } = fakeContext()
  ctx.createOscillator = () => {
    throw new Error('cassé')
  }
  assert.equal(chime.playStartupChime(() => ctx), false)
  assert.equal(log.closed, true, 'les ressources audio sont rendues')
})
