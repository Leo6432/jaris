/**
 * Étape 538 (Léo : « ajoute un petit son d'ouverture comme Netflix et Mac, et une animation » ; réponses : « quand
 * Jaris est prêt », « doux et lumineux », « on peut le couper dans Options ») : le son d'ouverture de Jaris.
 *
 * Fabriqué ici avec Web Audio, note par note — aucun fichier son, rien de repris d'un autre logiciel : un accord de
 * ré majeur (avec la neuvième) joué en arpège montant, chaque note douce (attaque courte, longue extinction), sur une
 * note grave tenue, avec un léger écho. Environ 1,8 seconde, volume modéré.
 */

/** Les notes de l'arpège (Hz) : ré, fa dièse, la, puis mi aigu (neuvième), qui donne le côté « lumineux ». */
export const CHIME_NOTES = [587.33, 739.99, 880, 1318.51]
/** Écart entre deux notes de l'arpège (secondes). */
export const CHIME_STEP_S = 0.09
/** Durée totale, extinction et écho compris (secondes). */
export const CHIME_DURATION_S = 1.8
/** Volume général (0 à 1) : présent sans surprendre. */
export const CHIME_VOLUME = 0.22

type AudioContextLike = AudioContext

/**
 * Joue le son et renvoie `true`, ou `false` si l'audio n'est pas disponible (aucune erreur : un démarrage sans son
 * reste un démarrage). `createContext` est injectable pour les tests.
 */
export function playStartupChime(createContext: () => AudioContextLike = () => new AudioContext()): boolean {
  let ctx: AudioContextLike
  try {
    ctx = createContext()
  } catch {
    return false
  }
  try {
    void ctx.resume?.().catch(() => undefined)
    const start = ctx.currentTime + 0.03
    const master = ctx.createGain()
    master.gain.value = CHIME_VOLUME
    // Un filtre doux enlève le côté « bip » des notes aiguës.
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.frequency.value = 5200
    tone.connect(master)
    master.connect(ctx.destination)

    // Léger écho : un retard réinjecté, bas en volume.
    const delay = ctx.createDelay(1)
    delay.delayTime.value = 0.19
    const feedback = ctx.createGain()
    feedback.gain.value = 0.28
    const wet = ctx.createGain()
    wet.gain.value = 0.32
    delay.connect(feedback)
    feedback.connect(delay)
    delay.connect(wet)
    wet.connect(tone)

    const note = (frequency: number, at: number, length: number, level: number, type: OscillatorType): void => {
      const osc = ctx.createOscillator()
      osc.type = type
      osc.frequency.value = frequency
      const env = ctx.createGain()
      env.gain.setValueAtTime(0.0001, at)
      env.gain.exponentialRampToValueAtTime(level, at + 0.018)
      env.gain.exponentialRampToValueAtTime(0.0001, at + length)
      osc.connect(env)
      env.connect(tone)
      env.connect(delay)
      osc.start(at)
      osc.stop(at + length + 0.05)
    }

    // La note grave tenue (ré, deux octaves plus bas), très douce : elle donne le corps.
    note(CHIME_NOTES[0] / 4, start, 1.5, 0.35, 'sine')
    CHIME_NOTES.forEach((frequency, i) => {
      const at = start + i * CHIME_STEP_S
      const length = 1.25 - i * 0.08
      note(frequency, at, length, 0.5, 'sine')
      // Une harmonique discrète (triangle à l'octave) donne la brillance.
      note(frequency * 2, at, length * 0.6, 0.06, 'triangle')
    })
    // L'audio libère ses ressources une fois le son fini.
    setTimeout(() => void ctx.close?.().catch(() => undefined), (CHIME_DURATION_S + 0.4) * 1000)
    return true
  } catch {
    void ctx.close?.().catch(() => undefined)
    return false
  }
}
