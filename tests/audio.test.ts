import { beforeAll, expect, it, vi } from 'vitest'
import { Sound } from '../src/audio/sound'

// Just enough of Web Audio to see what starts, how loud it gets and which way it goes.
class Param { constructor(public value: number) {} setTargetAtTime(v: number): void { this.value = v } }
class Part {
  to: Part[] = []
  gain: Param; frequency: Param
  constructor(_: unknown, readonly o: { gain?: number; frequency?: number; positionX?: number; positionZ?: number; loop?: boolean; buffer?: Float32Array } = {}) { this.gain = new Param(o.gain ?? 1); this.frequency = new Param(o.frequency ?? 0) }
  connect(p: Part): Part { this.to.push(p); return p }
  disconnect(): void { this.to = [] }
}
let started: Source[] = []
class Source extends Part {
  on = false
  start(): void { this.on = true; started.push(this) }
  stop(): void { this.on = false }
}
/** Runs at 96 kHz by itself, as some computers do. */
class Context extends Part {
  state = 'running'; currentTime = 0; destination = new Part(null); sampleRate: number
  listener = Object.fromEntries(['position', 'forward', 'up'].flatMap(k => ['X', 'Y', 'Z'].map(a => [k + a, new Param(0)])))
  constructor(o: { sampleRate?: number }) { super(null); this.sampleRate = o.sampleRate ?? 96000 }
  createGain(): Part { return new Part(this) }
  createBuffer(_: number, n: number): Float32Array { return Object.assign(new Float32Array(n), { copyToChannel(this: Float32Array, d: Float32Array) { this.set(d) } }) }
}
beforeAll(() => {
  vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioBufferSourceNode', Source)
  for (const n of ['Gain', 'BiquadFilter', 'DynamicsCompressor', 'WaveShaper', 'Panner', 'ChannelSplitter', 'ChannelMerger']) vi.stubGlobal(`${n}Node`, Part)
})

it('is mixed at the same rate on every computer, because a higher one makes enemies louder', () => {
  expect(new Sound()['c'].sampleRate).toBe(48000)
})
