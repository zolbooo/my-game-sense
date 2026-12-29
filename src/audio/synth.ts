import { Rng } from '../core/rng'

/** Every sound in the game, drawn sample by sample. No Web Audio in here, so it runs anywhere. */
export type Surface = 'floor' | 'metal' | 'wood'
const TAU = Math.PI * 2

/** A buffer that sounds are painted into. Times in seconds, levels as peak amplitude. */
class Pad {
  readonly d: Float32Array
  constructor(private rate: number, sec: number, private r: Rng) { this.d = new Float32Array(Math.ceil(rate * sec)) }

  /** Noise between two frequencies. It starts at full level, which is what lets the ear place it. */
  noise(at: number, fall: number, level: number, lo: number, hi: number, rise = 0): this {
    const { d, rate, r } = this, i0 = Math.round(at * rate), n = Math.min(d.length - i0, Math.ceil((rise + fall * 7) * rate))
    const a = 1 - Math.exp(-TAU * Math.min(0.45, hi / rate)), b = 1 - Math.exp((-TAU * lo) / rate)
    let l1 = 0, l2 = 0, h1 = 0, h2 = 0, peak = 1e-9
    const out = new Float32Array(Math.max(0, n))
    // A short run-in settles the filters, so the first sample is already as loud as the rest.
    for (let i = -400; i < n; i++) {
      l1 += a * (r.range(-1, 1) - l1); l2 += a * (l1 - l2)
      h1 += b * (l2 - h1); const x = l2 - h1; h2 += b * (x - h2)
      if (i < 0) continue
      const t = i / rate, y = x - h2
      peak = Math.max(peak, Math.abs(y))
      out[i] = y * (t < rise ? t / rise : Math.exp(-(t - rise) / fall))
    }
    for (let i = 0; i < n; i++) d[i0 + i] += (out[i] / peak) * level
    return this
  }

  /** A sine that can slide from one pitch to another. */
  tone(at: number, fall: number, level: number, from: number, to = from, slide = fall, rise = 0.0004): this {
    const { d, rate } = this, i0 = Math.round(at * rate), n = Math.min(d.length - i0, Math.ceil(fall * 8 * rate))
    let ph = 0
    for (let i = 0; i < n; i++) {
      const t = i / rate
      ph += (TAU * (to + (from - to) * Math.exp(-t / slide))) / rate
      d[i0 + i] += Math.sin(ph) * level * Math.min(1, t / rise) * Math.exp(-t / fall)
    }
    return this
  }

  /** A held beep with soft ends. */
  beep(at: number, len: number, level: number, freq: number, third = 0): this {
    const { d, rate } = this, i0 = Math.round(at * rate), n = Math.min(d.length - i0, Math.round(len * rate))
    for (let i = 0; i < n; i++) {
      const t = i / rate, env = Math.min(1, t / 0.002, (len - t) / 0.006)
      d[i0 + i] += (Math.sin(TAU * freq * t) + third * Math.sin(TAU * 3 * freq * t)) * level * env
    }
    return this
  }

  /** Give it a fixed energy. Every take of a step must be equally loud, because loudness is how far away it is. */
  even(energy: number): Float32Array {
    let e = 0, m = 0
    for (const x of this.d) { e += x * x; m = Math.max(m, Math.abs(x)) }
    return this.done(m * Math.sqrt((energy * this.rate) / e))
  }

  /** Set the peak and take the end down to zero so it never clicks. */
  done(peak: number): Float32Array {
    const { d, rate } = this, tail = Math.min(d.length, Math.round(rate * 0.008))
    let m = 1e-9
    for (const x of d) m = Math.max(m, Math.abs(x))
    for (let i = 0; i < d.length; i++) d[i] *= peak / m
    for (let i = 0; i < tail; i++) d[d.length - 1 - i] *= i / tail
    return d
  }
}

/** Metal rings on for longer, so it gets a little more to sound as near as the others. */
const ENERGY: Record<Surface, number> = { floor: 0.0012, metal: 0.0013, wood: 0.0012 }

/** Heel, then ball of the foot. The two contacts and the surface under them are all a player gets, so they differ a lot. */
function step(p: Pad, r: Rng, on: Surface): Float32Array {
  const gap = r.range(0.055, 0.075), k = r.range(0.94, 1.06)
  if (on === 'metal') {
    for (const [t, v] of [[0, 1], [gap, 0.45]]) {
      p.noise(t, 0.004, 0.9 * v, 900, 13000)
      p.noise(t, 0.03, 0.22 * v, 2200, 9000)
      for (const [f, fall, a] of [[410, 0.07, 0.34], [1130, 0.055, 0.3], [1790, 0.05, 0.26], [2960, 0.04, 0.24], [4720, 0.03, 0.2]]) p.tone(t, fall * r.range(0.8, 1.2), a * v * r.range(0.7, 1.2), f * k)
    }
  } else if (on === 'wood') {
    for (const [t, v] of [[0, 1], [gap, 0.5]]) {
      p.noise(t, 0.0035, 0.75 * v, 500, 8500)
      p.noise(t, 0.022, 0.2 * v, 900, 4200)
      for (const [f, fall, a] of [[168, 0.05, 0.62], [305, 0.036, 0.5], [590, 0.02, 0.34]]) p.tone(t, fall, a * v * r.range(0.8, 1.15), f * k * 1.12, f * k, 0.012)
    }
  } else {
    p.noise(0, 0.005, 1.1, 700, 14000).noise(0, 0.02, 0.6, 1500, 10000).tone(0, 0.026, 0.3, 160 * k, 85 * k, 0.012)
    p.noise(gap, 0.005, 0.4, 900, 12000).noise(gap + 0.004, 0.028, 0.26, 2200, 10000, 0.003)
  }
  return p.even(ENERGY[on])
}

const rifle = (p: Pad): Float32Array => p
  .noise(0, 0.0035, 1, 600, 15000).noise(0.0005, 0.028, 0.85, 220, 5200).noise(0.002, 0.085, 0.3, 90, 1700).noise(0.012, 0.16, 0.09, 150, 900)
  .tone(0, 0.045, 0.95, 210, 62, 0.018).done(0.95)

export type Sample =
  | `step-${Surface}` | 'shot' | 'far' | 'dry' | 'magOut' | 'magIn' | 'bolt' | 'flesh' | 'dink' | 'kill' | 'hurt' | 'death' | 'land'
  | 'plant' | 'defuse' | 'defuseStop' | 'beep' | 'boom' | 'voice' | 'good' | 'bad' | 'level' | 'click'
  | 'throw' | 'bounce' | 'pop' | 'ring'

/** Draw them all. More than one take where the ear would notice a repeat. */
export function synth(rate: number): Record<Sample, Float32Array[]> {
  const r = new Rng(4021)
  const takes = (n: number, sec: number, draw: (p: Pad) => Float32Array): Float32Array[] => Array.from({ length: n }, () => draw(new Pad(rate, sec, r)))
  return {
    'step-floor': takes(5, 0.22, p => step(p, r, 'floor')),
    'step-metal': takes(5, 0.42, p => step(p, r, 'metal')),
    'step-wood': takes(5, 0.32, p => step(p, r, 'wood')),
    shot: takes(3, 0.5, rifle),
    // What is left of a shot after the air and the walls: the crack arrives, then the room.
    far: takes(3, 0.75, p => p.noise(0, 0.004, 1, 500, 9000).noise(0.001, 0.04, 0.6, 200, 3200).noise(0.03, 0.2, 0.2, 120, 1300, 0.02).tone(0, 0.05, 0.6, 170, 70, 0.02).done(0.95)),
    dry: takes(1, 0.06, p => p.noise(0, 0.002, 1, 1800, 9000).tone(0, 0.006, 0.5, 1500).done(0.7)),
    magOut: takes(1, 0.2, p => p.noise(0, 0.003, 0.8, 1500, 9000).noise(0.02, 0.03, 0.3, 700, 4000, 0.01).noise(0.09, 0.004, 0.5, 900, 6000).done(0.7)),
    magIn: takes(1, 0.18, p => p.noise(0, 0.004, 0.6, 900, 7000).noise(0.045, 0.004, 1, 700, 8000).tone(0.045, 0.02, 0.7, 260, 150).done(0.8)),
    bolt: takes(1, 0.24, p => p.noise(0, 0.004, 0.8, 1800, 10000).noise(0.006, 0.035, 0.25, 2000, 7000).noise(0.1, 0.004, 1, 1300, 10000).tone(0.1, 0.02, 0.5, 820).tone(0.1, 0.014, 0.4, 1910).done(0.8)),
    flesh: takes(3, 0.14, p => p.noise(0, 0.004, 0.7, 700, 5000).noise(0, 0.018, 0.6, 200, 1500).tone(0, 0.022, 0.8, 330, 150, 0.01).done(0.85)),
    // Partials of a struck steel plate. They sit above the body of a rifle shot, so they are heard through it.
    dink: takes(1, 0.5, p => {
      p.noise(0, 0.0015, 0.9, 3000, 15000)
      for (const [f, fall, a] of [[2140, 0.075, 0.55], [3370, 0.09, 0.8], [4910, 0.06, 0.6], [6780, 0.035, 0.4], [9150, 0.02, 0.25]]) p.tone(0, fall, a, f, f, 1, 0.00015)
      return p.done(0.95)
    }),
    kill: takes(1, 0.4, p => p.noise(0.05, 0.003, 0.4, 1200, 7000).tone(0.05, 0.05, 0.8, 520, 390, 0.02).tone(0.05, 0.035, 0.35, 1040, 780, 0.02).tone(0.05, 0.05, 0.6, 130, 70, 0.02).done(0.8)),
    hurt: takes(3, 0.24, p => p.noise(0, 0.004, 0.9, 300, 4500).noise(0, 0.03, 0.5, 100, 900).tone(0, 0.045, 1, 175, 80, 0.02).done(0.9)),
    death: takes(1, 0.9, p => p.noise(0, 0.03, 0.6, 100, 1800).tone(0, 0.2, 1, 150, 42, 0.12).noise(0.26, 0.03, 0.5, 80, 1200).tone(0.26, 0.06, 0.6, 95, 50).done(0.9)),
    land: takes(3, 0.26, p => p.noise(0, 0.006, 1, 400, 9000).noise(0, 0.03, 0.45, 300, 4000).tone(0, 0.045, 0.9, 130, 60, 0.02).noise(r.range(0.02, 0.035), 0.006, 0.6, 700, 9000).done(0.95)),
    plant: takes(1, 0.75, p => {
      for (let i = 0; i < 5; i++) p.beep(i * 0.09, 0.045, 0.4, [1320, 1480, 1320, 1760, 1980][i], 0.15)
      return p.noise(0.52, 0.005, 1, 700, 9000).tone(0.52, 0.04, 0.8, 190, 110).done(0.8)
    }),
    defuse: takes(1, 0.45, p => p.noise(0, 0.003, 1, 1500, 11000).tone(0, 0.012, 0.5, 1250).noise(0.1, 0.05, 0.35, 2600, 9000, 0.03).noise(0.24, 0.003, 0.9, 1800, 11000).tone(0.24, 0.05, 0.5, 1900).done(0.85)),
    defuseStop: takes(1, 0.3, p => p.noise(0, 0.004, 1, 900, 8000).tone(0, 0.04, 0.6, 900, 420, 0.04).noise(0.08, 0.005, 0.5, 600, 5000).done(0.8)),
    beep: takes(1, 0.11, p => p.beep(0, 0.09, 1, 2050, 0.3).done(0.8)),
    boom: takes(1, 2.6, p => p.noise(0, 0.02, 1, 60, 9000).noise(0.004, 0.32, 0.8, 30, 1200).noise(0.06, 0.55, 0.35, 25, 420, 0.04).tone(0, 0.38, 1, 74, 27, 0.2).done(0.98)),
    // Squelch, two syllables of buzz in the voice band, squelch.
    voice: takes(1, 0.42, p => {
      p.noise(0, 0.012, 0.5, 900, 4200)
      for (const [t, len, f] of [[0.04, 0.12, 128], [0.2, 0.13, 112]]) for (let h = 3; h < 22; h++) p.beep(t, len, 0.55 / (1 + Math.abs(h * f - (t < 0.1 ? 620 : 1150)) / 260), h * f)
      return p.noise(0.35, 0.014, 0.6, 900, 4200).done(0.7)
    }),
    good: takes(1, 0.16, p => p.tone(0, 0.028, 1, 990).tone(0, 0.016, 0.3, 1980).done(0.5)),
    bad: takes(1, 0.16, p => p.tone(0, 0.028, 1, 440).tone(0, 0.016, 0.3, 880).done(0.5)),
    level: takes(1, 0.7, p => p.tone(0, 0.06, 0.8, 660).tone(0.11, 0.06, 0.8, 880).tone(0.22, 0.11, 0.9, 990).done(0.55)),
    click: takes(1, 0.05, p => p.noise(0, 0.002, 0.6, 1500, 8000).tone(0, 0.007, 0.7, 1300).done(0.5)),
    // A flash: the click of its lever and the swing of an arm.
    throw: takes(2, 0.26, p => p.noise(0, 0.0015, 0.5, 2500, 9000).noise(0.004, 0.03, 1, 400, 1800, 0.035).done(0.7)),
    // A small can that touches the floor twice. Higher than a head shot and over much sooner.
    bounce: takes(3, 0.16, p => {
      const k = r.range(0.93, 1.07)
      for (const [t, v] of [[0, 1], [r.range(0.022, 0.034), 0.4]]) {
        p.noise(t, 0.0012, 0.8 * v, 1500, 15000)
        for (const [f, fall, a] of [[1240, 0.012, 0.55], [3650, 0.016, 0.6], [5900, 0.011, 0.45], [8300, 0.007, 0.3]]) p.tone(t, fall, a * v, f * k, f * k, 1, 0.0002)
      }
      return p.done(0.8)
    }),
    // Brighter than a rifle, with a hiss after it. The middle and the thump are what gets through a wall.
    pop: takes(3, 0.5, p => p.noise(0, 0.002, 1, 1200, 16000).noise(0, 0.035, 1, 300, 1800).noise(0.0005, 0.03, 0.6, 2000, 9000).noise(0.002, 0.07, 0.4, 2500, 8000).tone(0, 0.045, 0.6, 220, 65, 0.02).done(0.95)),
    // One second of whole waves without soft ends, so that it goes round without a seam.
    ring: [Float32Array.from({ length: rate }, (_, i) => Math.sin((TAU * 5200 * i) / rate))],
  }
}
