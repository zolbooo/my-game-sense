import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Sound } from '../src/audio/sound'
import { PROFILES } from '../src/core/profile'
import type { SimEvent } from '../src/core/sim'
import { Sim } from '../src/core/sim'
import type { V3 } from '../src/core/vec'
import { v3 } from '../src/core/vec'
import { span } from '../src/core/world'

// Just enough of Web Audio to see what starts, how loud it gets and which way it goes.
let clock = 0, started: Source[] = []
/** Moves towards each new value from its time on, but as in Chrome only while something plays through its part. */
class Param {
  private plan: [to: number, at: number, tau: number][] = []
  constructor(public value: number) {}
  setTargetAtTime(...p: [number, number, number]): this { this.plan.push(p); return this }
  cancelScheduledValues(t: number): this { this.plan = this.plan.filter(p => p[1] < t); return this }
  run(end: number): void {
    this.plan.forEach(([to, at, tau], i) => { const sec = Math.min(end, this.plan[i + 1]?.[1] ?? end) - Math.max(clock, at); if (sec > 0) this.value = to + (this.value - to) * Math.exp(-sec / tau) })
  }
}
class Part {
  to: Part[] = []
  gain: Param; frequency: Param
  constructor(_: unknown, readonly o: { gain?: number; frequency?: number; positionX?: number; positionZ?: number; loop?: boolean; playbackRate?: number; channelCountMode?: string; buffer?: Float32Array & { duration: number } } = {}) { this.gain = new Param(o.gain ?? 1); this.frequency = new Param(o.frequency ?? 0) }
  connect(p: Part): Part { this.to.push(p); return p }
  disconnect(): void { this.to = [] }
}
class Source extends Part {
  private end = 0
  get on(): boolean { return clock < this.end }
  start(t = 0): void { const { buffer, loop, playbackRate = 1 } = this.o; this.end = loop ? Infinity : t + buffer!.duration / playbackRate; started.push(this) }
  stop(t = 0): void { this.end = Math.min(this.end, t) }
}
/** Time goes on for whatever a sound runs through, whether the game draws frames or not. */
function run(sec: number): void {
  const reach = (p: Part): Part[] => [p, ...p.to.flatMap(reach)]
  for (const end = clock + sec; clock < end;) {
    const next = Math.min(end, clock + 0.01)
    for (const p of new Set(started.filter(s => s.on).flatMap(reach))) { p.gain.run(next); p.frequency.run(next) }
    clock = next
  }
}
/** Runs at 96 kHz by itself, as some computers do. */
class Context extends Part {
  state = 'running'; destination = new Part(null); sampleRate: number
  listener = Object.fromEntries(['position', 'forward', 'up'].flatMap(k => ['X', 'Y', 'Z'].map(a => [k + a, new Param(0)])))
  constructor(o: { sampleRate?: number }) { super(null); this.sampleRate = o.sampleRate ?? 96000 }
  get currentTime(): number { return clock }
  createGain(): Part { return new Part(this) }
  createBuffer(_: number, n: number, rate: number): Float32Array { return Object.assign(new Float32Array(n), { duration: n / rate, copyToChannel(this: Float32Array, d: Float32Array) { this.set(d) } }) }
}
beforeAll(() => {
  vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioBufferSourceNode', Source)
  for (const n of ['Gain', 'BiquadFilter', 'DynamicsCompressor', 'WaveShaper', 'Panner', 'ChannelSplitter', 'ChannelMerger']) vi.stubGlobal(`${n}Node`, Part)
})

it('is mixed at the same rate on every computer, because a higher one makes enemies louder', () => {
  expect(new Sound()['c'].sampleRate).toBe(48000)
})

/** Everything on the way from here to the loudspeaker. */
const way = (p: Part): Part[] => [p, ...(p.to.length ? way(p.to[0]) : [])]
/** How much of a sample arrives at the louder ear. */
const share = (p: Part): number => p.gain.value * Math.max(...(p.to.length ? p.to.map(share) : [1]))
const peak = (s: Source): number => s.o.buffer!.reduce((m, x) => Math.max(m, Math.abs(x)), 0) * share(s)
const energy = (s: Source): number => s.o.buffer!.reduce((m, x) => m + x * x, 0) * share(s) ** 2

interface Rig { sound: Sound; sim: Sim; /** What an event starts. */ send(e: SimEvent): Source[]; /** Names of the samples that started so far. */ names(): string[] }
/** The player looks along -z from the middle of an empty map. A low rate, because drawing every sample takes a while. */
function rig(rate = 8000): Rig {
  clock = 0; started = []
  const sound = new Sound(new Context({ sampleRate: rate }) as unknown as BaseAudioContext), sim = new Sim(PROFILES.cs2), bank = [...sound['bank']] as unknown as [string, Float32Array[]][]
  sim.reset([], v3(), 0)
  return { sound, sim, send: e => { const n = started.length; sound.event(e, sim); return started.slice(n) }, names: () => started.map(s => bank.find(([, takes]) => takes.includes(s.o.buffer!))![0]) }
}

type Of<K extends SimEvent['type']> = Extract<SimEvent, { type: K }>
type What = Of<'flash'>['what']
type How = 'heard' | 'silent on purpose'
const pos = v3(3, 0, -4), flash = (what: What, who = 1, at: V3 = pos): SimEvent => ({ type: 'flash', what, who, pos: at })
const shot: SimEvent = { type: 'shot', who: 0, from: pos, to: pos, hit: null, surface: null, normal: null }
// Whoever adds an event, a cue or something a flash does has to say here how it is, or this does not compile.
const WHATS: Record<What, How> = { throw: 'heard', bounce: 'heard', pop: 'heard' }
const CUES: Record<Of<'cue'>['name'], How> = { plant: 'heard', defuse: 'heard', defuseStop: 'heard', beep: 'heard', boom: 'heard', voice: 'heard' }
const REST: { [K in Exclude<SimEvent['type'], 'flash' | 'cue'>]: [Of<K>, How] } = {
  step: [{ type: 'step', who: 0, pos, surface: 'floor', loud: 1 }, 'heard'],
  land: [{ type: 'land', who: 0, pos }, 'heard'],
  shot: [shot, 'heard'],
  hit: [{ type: 'hit', who: 0, by: 1, zone: 'body', damage: 27, killed: false, pos }, 'heard'],
  reload: [{ type: 'reload', who: 0 }, 'heard'],
  dry: [{ type: 'dry' }, 'heard'],
}
const EVERY: [SimEvent, How][] = [
  ...Object.values(REST),
  ...Object.entries(WHATS).map(([what, how]): [SimEvent, How] => [flash(what as What), how]),
  ...Object.entries(CUES).map(([name, how]): [SimEvent, How] => [{ type: 'cue', name: name as Of<'cue'>['name'], pos }, how]),
]

it('every event is heard, whoever it is about, or silent on purpose', () => {
  const { sim, send } = rig(), other = sim.spawn({ pos }).id
  for (const [e, how] of EVERY) for (const who of 'who' in e ? [0, other] : [0]) {
    const n = send('who' in e ? { ...e, who } : e).filter(s => share(s) > 0).length
    if (how === 'heard') expect(n, JSON.stringify({ ...e, who })).toBeGreaterThan(0); else expect(n, JSON.stringify(e)).toBe(0)
  }
})

describe('a flash', () => {
  it('is heard from the hand to the crack, the player\'s and the enemy\'s', () => {
    for (const mine of [true, false]) {
      const { sound, sim, names } = rig()
      sim.reset([span(-9, -9, 9, -9.5, 4)], v3(), 0); sim.on(e => sound.event(e, sim)); sim.flashLeft = 1
      // The enemy's would go off behind the wall, so it comes back from it.
      if (mine) sim.throwFlash(); else sim.botFlash(sim.spawn({ pos: v3(0, 0, -5), brain: { fire: 'never' } }), v3(0, 1, -16))
      while (!sim.tele.flashes.length) sim.step()
      expect([...new Set(names())], mine ? 'his own' : 'the enemy\'s').toEqual(['throw', 'bounce', 'pop'])
    }
  })
  it('is heard leaving the hand up to 28 m away, on the floor up to 43 m and going off up to 70 m', () => {
    for (const [what, far] of [['throw', 28], ['bounce', 43], ['pop', 70]] as const) {
      const { send } = rig(), at = (d: number): number => Math.max(0, ...send(flash(what, 1, v3(0, 1.6, -d))).map(share))
      expect(at(far + 0.5), what).toBe(0); expect(at(far * 0.8), what).toBeGreaterThan(0)
      expect(at(2), what).toBeGreaterThan(at(far / 3)); expect(at(far / 3), what).toBeGreaterThan(at(far * 0.8))
    }
  })
  it('leaves the player\'s own hand in the middle of his head. The rest comes from where it happens', () => {
    const { send } = rig(), from = (e: SimEvent): number[][] => send(e).map(s => way(s).filter(p => p.o.positionX !== undefined).flatMap(p => [p.o.positionX!, p.o.positionZ!]))
    expect(from(flash('throw', 0))).toEqual([[]])
    for (const e of [flash('throw'), flash('bounce', 0), flash('bounce'), flash('pop', 0), flash('pop')]) expect(from(e)).toEqual([[pos.x, pos.z]])
  })
  it('never passes the player\'s own shot, not even in his face', () => {
    const { send } = rig(48000), own = Array.from({ length: 9 }, () => send(shot)[0]), face = v3(0, 1.6, -0.3)
    // The ear that faces a sound gets up to 1.4 times what the sample holds. Measured in Chrome.
    for (const what of ['throw', 'bounce', 'pop'] as const) for (const who of [0, 1]) {
      const all = Array.from({ length: 9 }, () => send(flash(what, who, face))).flat()
      expect(all, what).toHaveLength(9)
      expect(Math.max(...all.map(peak)) * 1.4, what).toBeLessThan(Math.min(...own.map(peak))); expect(Math.max(...all.map(energy)) * 1.4 ** 2, what).toBeLessThan(Math.min(...own.map(energy)))
    }
  })
})

describe('a blind player', () => {
  const blind = (sim: Sim, hold: number, clear: number): void => { sim.player.blind = { t: sim.time, hold: sim.time + hold, end: sim.time + hold + clear } }
  const rings = (): Source[] => started.filter(s => s.o.loop && s.on)
  /** Hz from which on a sound is dull as it starts. */
  const tone = (r: Rig, e: SimEvent): number => Math.min(...way(r.send(e)[0]).map(p => p.o.frequency === undefined ? Infinity : p.frequency.value))
  /** So many seconds of the game, frame by frame. */
  const later = (r: Rig, sec: number): void => { const n = Math.ceil(sec * 60) || 1; for (let i = 0; i < n; i++) { run(sec / n); r.sim.time += sec / n; r.sound.update(r.sim, null) } }

  it('hears one quiet ringing that fades as the white fades', () => {
    const r = rig(48000)
    later(r, 0); expect(rings()).toHaveLength(0)
    blind(r.sim, 1, 2)
    later(r, 0.5); expect(rings()).toHaveLength(1)
    const [ring] = rings(), full = peak(ring), own = peak(r.send(shot)[0])
    expect(full).toBeGreaterThan(0); expect(full).toBeLessThan(own / 30)
    later(r, 0.4); expect(peak(ring)).toBeCloseTo(full, 5)
    later(r, 1.1); expect(peak(ring)).toBeLessThan(full * 0.6); expect(peak(ring)).toBeGreaterThan(0)
    later(r, 0.9); expect(peak(ring)).toBeLessThan(full * 0.02); expect(rings()).toEqual([ring])
    later(r, 0.6); expect(rings()).toHaveLength(0)
  })
  it('hears everything else duller until he sees again', () => {
    const r = rig(48000), pop = flash('pop'), clear = tone(r, pop)
    blind(r.sim, 1, 1)
    later(r, 0.5); expect(tone(r, pop)).toBeLessThan(clear / 4); expect(way(rings()[0]).some(p => p.o.frequency !== undefined), 'the ringing itself').toBe(false)
    later(r, 1); expect(tone(r, pop)).toBeGreaterThan(clear / 4); expect(tone(r, pop)).toBeLessThan(clear)
    later(r, 1); expect(tone(r, pop)).toBe(clear)
  })
  it('hears his next shot clearly from its start, even if nothing has played since the flash', () => {
    const r = rig(48000), clear = tone(r, shot)
    later(r, 1); blind(r.sim, 1, 1); r.send(flash('pop'))
    later(r, 3); expect(tone(r, shot)).toBeGreaterThan(clear * 0.99)
  })
  it('hears the next set clearly, even if he was blind when he left the last one', () => {
    const r = rig(48000), clear = tone(r, shot)
    blind(r.sim, 9, 1); later(r, 1)
    r.sound.duck(true); r.sim.player.blind = null; run(1); r.sound.duck(false)
    expect(tone(r, shot)).toBeGreaterThan(clear * 0.99)
  })
  it('hears no jump between his own sounds, which are mono, and those of the world, which are stereo', () => {
    // Chrome empties a filter when its number of channels changes, so one that both go through needs a fixed number.
    const { send } = rig(), [own] = send(shot), [his] = send(flash('pop'))
    for (const p of way(own).filter(p => p.o.frequency !== undefined && way(his).includes(p))) expect(p.o.channelCountMode).toBe('explicit')
  })
  it('hears no ringing in a pause, and the rest of it afterwards', () => {
    const r = rig()
    blind(r.sim, 1, 2); later(r, 0.1)
    r.sound.duck(true); run(0.5); expect(rings()).toHaveLength(0)
    later(r, 0); later(r, 0); expect(rings()).toHaveLength(0)
    r.sound.duck(false); later(r, 0); expect(rings()).toHaveLength(1)
  })
  it('hears none from a tab in the background, which draws no frames, and the rest of it when he is back', () => {
    const r = rig(), level = (): number => Math.max(0, ...rings().map(share))
    blind(r.sim, 1, 2); later(r, 0.5)
    const full = level()
    run(1); expect(level()).toBeLessThan(full / 100)
    later(r, 0.3); expect(level()).toBeGreaterThan(full * 0.9)
  })
  it('hears none once he is dead', () => {
    const r = rig()
    blind(r.sim, 1, 2); later(r, 0.1); expect(rings()).toHaveLength(1)
    r.sim.player.alive = false; later(r, 0.5); expect(rings()).toHaveLength(0)
  })
})
