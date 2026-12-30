import type { SoundApi } from '../app/contracts'
import type { GameProfile } from '../core/profile'
import { beepGap, PROFILES } from '../core/profile'
import type { Sim, SimEvent } from '../core/sim'
import type { V3 } from '../core/vec'
import { dist, dist2d, wrap, yawTo } from '../core/vec'
import type { Material } from '../core/world'
import { isOpaque, isSolid } from '../core/world'
import type { BombView } from '../stage/types'
import type { Sample } from './synth'
import { synth } from './synth'

/** Sounds placed in the world at once. HRTF costs a convolution each. */
const VOICES = 24
/** Limiter threshold in dB and ratio. */
const LIMIT = -5, RATIO = 20
/** Extra dB taken off the ear that faces away. */
const FAR_EAR = 7
const PLAYER = 0
const UNDERFOOT: Partial<Record<Material, Sample>> = { metal: 'step-metal', wood: 'step-wood', crate: 'step-wood' }
/** A flash: level right next to the ear, metres at which it is gone, and rank. The pop is as loud as it can be from any side without passing the player's own shot. */
const FLASH: Record<Extract<SimEvent, { type: 'flash' }>['what'], { gain: number; range: number; rank: number }> = {
  throw: { gain: 0.28, range: 28, rank: 2 }, bounce: { gain: 0.36, range: 43, rank: 3 }, pop: { gain: 0.33, range: 70, rank: 4 },
}
/** For a player who sees nothing but white: level of the ringing, about that of his own steps, and Hz from which on everything else is dull. */
const RING = 0.008, DULL = 2500

interface Voice { src: AudioBufferSourceNode; rank: number; gain: number }
interface Play { gain: number; at?: V3; rate?: number; delay?: number; /** Goes round until it is stopped. */ loop?: boolean; /** Who keeps a voice when there are too many. Steps outrank shots. */ rank?: number; /** 0..1, how much treble the air has taken. */ air?: number; muffled?: boolean; /** -1 full left to 1 full right. */ side?: number; /** 0 beside or ahead, 1 straight behind. */ back?: number }

/** Falls steadily from 1 to nothing at `range`, with half left after a bit more than a third of the way. */
const fade = (d: number, range: number): number => Math.max(0, 1 - d / range) ** 1.53

/** Level of a running step, 0..1. CS2 falls steadily to half at 10 m. Valorant is nearly flat and then stops. */
export function stepLevel(p: GameProfile, d: number): number {
  const x = d / p.stepRange
  if (x >= 1) return 0
  return p.id === 'cs2' ? fade(d, p.stepRange) : (1 - 0.3 * x) * Math.min(1, (1 - x) / 0.06)
}

export class Sound implements SoundApi {
  private bank = new Map<Sample, AudioBuffer[]>()
  private last = new Map<Sample, number>()
  private world: GainNode
  /** The way into `world` for everything but the ringing. Wide open unless the player is blind. */
  private ears: BiquadFilterNode
  private ring: GainNode
  private ringing: AudioBufferSourceNode | null = null
  /** How blind the ears think he is. */
  private white = 0
  private menu: GainNode
  private out: GainNode
  private voices: Voice[] = []
  private reload: AudioBufferSourceNode[] = []
  private p: GameProfile = PROFILES.cs2
  private ducked = false
  private nextBeep = 0
  private setBeeps = -99

  // Chrome's head model gets louder with the rate, by 7 dB at 96 kHz. At one fixed rate an enemy is as loud next to the player's own shot on every computer.
  constructor(private c: BaseAudioContext = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })) {
    for (const [name, takes] of Object.entries(synth(c.sampleRate)) as [Sample, Float32Array<ArrayBuffer>[]][]) {
      this.bank.set(name, takes.map(d => { const b = c.createBuffer(1, d.length, c.sampleRate); b.copyToChannel(d, 0); return b }))
    }
    this.world = c.createGain(); this.menu = c.createGain(); this.out = c.createGain()
    // Always two channels. The player's own sounds are mono, the world's are stereo, and Chrome empties a filter when that changes, which is a jump in the sound.
    this.ears = new BiquadFilterNode(c, { type: 'lowpass', Q: -3, frequency: c.sampleRate / 2, channelCount: 2, channelCountMode: 'explicit' }); this.ring = new GainNode(c, { gain: 0 })
    this.ears.connect(this.world); this.ring.connect(this.world)
    // Chrome moves a filter only while something plays through it. So the ringing also runs through the ears, at no volume, or they would open during the next sound instead of before it.
    this.ring.connect(new GainNode(c, { gain: 0 })).connect(this.ears)
    // The compressor adds make-up gain by itself, so that is taken back out. What still overshoots is bent, never clipped.
    const limiter = new DynamicsCompressorNode(c, { threshold: LIMIT, knee: 0, ratio: RATIO, attack: 0.001, release: 0.09 })
    const trim = new GainNode(c, { gain: 10 ** ((0.6 * LIMIT * (1 - 1 / RATIO)) / 20) })
    const curve = Float32Array.from({ length: 2049 }, (_, i) => { const x = i / 1024 - 1, a = Math.abs(x); return Math.sign(x) * (a < 0.7 ? a : 0.7 + 0.25 * Math.tanh((a - 0.7) / 0.25)) })
    this.world.connect(limiter); this.menu.connect(limiter)
    limiter.connect(trim).connect(new WaveShaperNode(c, { curve })).connect(this.out).connect(c.destination)
    this.setVolume(0.7)
    // The first HRTF panner makes the browser load its head model. Do it now, not at the first footstep.
    new PannerNode(c, { panningModel: 'HRTF' }).connect(this.world)
  }

  unlock(): void { if (this.c instanceof AudioContext && this.c.state !== 'running') void this.c.resume() }
  setVolume(v: number): void { this.out.gain.setTargetAtTime(Math.max(0, Math.min(1, v)) ** 1.7, this.c.currentTime, 0.01) }
  setProfile(p: GameProfile): void { this.p = p }

  duck(on: boolean): void {
    if (on === this.ducked) return
    this.ducked = on
    this.world.gain.setTargetAtTime(on ? 0 : 1, this.c.currentTime, 0.02)
    if (on) { this.stopReload(); this.deafen(0) }
  }

  ui(kind: 'good' | 'bad' | 'level' | 'click'): void { this.play(kind, { gain: kind === 'level' ? 0.4 : 0.28 }, this.menu) }

  event(e: SimEvent, sim: Sim): void {
    if (this.ducked) return
    const own = 'who' in e && e.who === PLAYER
    switch (e.type) {
      case 'step': case 'land': {
        const name: Sample = e.type === 'land' ? 'land' : UNDERFOOT[e.surface] ?? 'step-floor', rate = 0.96 + Math.random() * 0.08
        if (own) this.play(name, { gain: e.type === 'land' ? 0.22 : 0.1, rate })
        // Feet sound from ear height plus the difference in floor, or close steps would come from below and lose their side.
        else {
          const d = dist(sim.player.pos, e.pos), at = { ...e.pos, y: e.pos.y + sim.eye().y - sim.player.pos.y }
          this.place(name, sim, at, stepLevel(this.p, d) * (this.p.id === 'cs2' ? 0.55 : 0.36), { rate, rank: 3, air: d / this.p.stepRange })
        }
        break
      }
      case 'shot': {
        const rate = (this.p.id === 'cs2' ? 1 : 1.12) * (0.98 + Math.random() * 0.04)
        if (own) { this.play('shot', { gain: 0.5, rate }); break }
        const d = dist(sim.eye(), e.from)
        this.place(d > 35 || this.blocked(sim, e.from) ? 'far' : 'shot', sim, e.from, 0.7 / (1 + d / 16), { rate, rank: 1, air: d / 120 })
        break
      }
      case 'hit':
        if (own) this.play(e.killed ? 'death' : 'hurt', { gain: e.killed ? 0.7 : 0.55 })
        else if (e.by === PLAYER) {
          if (e.zone === 'head') this.play('dink', { gain: 0.62 })
          else this.play('flesh', { gain: 0.42 })
          if (e.killed) this.play('kill', { gain: 0.45 })
        } else this.place('flesh', sim, e.pos, 0.4 / (1 + dist(sim.eye(), e.pos) / 8), { rank: 0 })
        break
      case 'reload': {
        const long = this.p.rifle.reload, parts: [Sample, number][] = [['magOut', 0.12], ['magIn', 0.55], ['bolt', 0.85]]
        if (own) this.stopReload()
        for (const [name, k] of parts) {
          if (own) { const v = this.play(name, { gain: 0.24, delay: k * long }); if (v) this.reload.push(v) }
          else { const o = sim.actors.find(a => a.id === e.who); if (o) this.place(name, sim, { ...o.pos, y: o.pos.y + 1.2 }, 0.5 * stepLevel(this.p, dist(sim.player.pos, o.pos)), { delay: k * long, rank: 2 }) }
        }
        break
      }
      case 'dry': this.play('dry', { gain: 0.35 }); break
      case 'flash': {
        const { gain, range, rank } = FLASH[e.what], d = dist(sim.eye(), e.pos), rate = 0.96 + Math.random() * 0.08
        if (own && e.what === 'throw') this.play('throw', { gain: 0.12, rate })
        else this.place(e.what, sim, e.pos, gain * fade(d, range), { rate, rank, air: d / range })
        break
      }
      case 'cue':
        if (e.name === 'beep') { this.setBeeps = sim.time; this.beep(sim, e.pos) }
        else if (e.name === 'voice') this.play('voice', { gain: 0.3 })
        else if (e.name === 'boom') this.place('boom', sim, e.pos, 1 / (1 + dist(sim.eye(), e.pos) / 40), { rank: 4 })
        else this.place(e.name, sim, { ...e.pos, y: e.pos.y + 1 }, 0.8 / (1 + dist(sim.eye(), e.pos) / 12), { rank: 4 })
    }
  }

  update(sim: Sim, bomb: BombView | null): void {
    this.listen(sim)
    this.deafen(this.ducked || !sim.player.alive ? 0 : sim.blind)
    if (this.reload.length && !sim.weapon.reloading) this.stopReload()
    if (!bomb || bomb.left <= 0 || this.ducked) { this.nextBeep = 0; return }
    // A set may beep by itself with the 'beep' cue. Then this stays quiet.
    if (Math.abs(sim.time - this.setBeeps) < 1.3) return
    const gap = beepGap(this.p, bomb.left)
    if (Math.abs(this.nextBeep - sim.time) > 1.1) this.nextBeep = sim.time
    if (sim.time >= this.nextBeep) { this.nextBeep = sim.time + gap; this.beep(sim, bomb.pos) }
  }

  /** As long as the player sees white his ears ring and the rest of the world is dull. */
  private deafen(white: number): void {
    if (!white && !this.white) return
    this.white = white
    const t = this.c.currentTime, top = this.c.sampleRate / 2
    // Not at once: the crack of the flash itself has to come through.
    this.ears.frequency.setTargetAtTime(top * (DULL / top) ** white, t, 0.06)
    // Half a second after the last frame it ends by itself. A tab in the background draws none, and the rookie's clip does not pause there.
    this.ring.gain.cancelScheduledValues(t).setTargetAtTime(RING * white ** 2, t, 0.06).setTargetAtTime(0, t + 0.5, 0.06)
    if (white) this.ringing ??= this.play('ring', { gain: 1, loop: true }, this.ring)
    else { this.ringing?.stop(t + 0.4); this.ringing = null }
  }

  private beep(sim: Sim, pos: V3): void {
    this.place('beep', sim, { ...pos, y: pos.y + 1 }, 0.55 / (1 + dist(sim.eye(), pos) / 14), { rank: 2, rate: this.p.id === 'cs2' ? 1 : 0.72 })
  }

  private listen(sim: Sim): void {
    const l = this.c.listener, e = sim.eye(), yaw = sim.viewAngles().yaw, x = -Math.sin(yaw), z = -Math.cos(yaw)
    // Looking up or down is left out: it would only blur left and right.
    if (l.positionX) {
      l.positionX.value = e.x; l.positionY.value = e.y; l.positionZ.value = e.z
      l.forwardX.value = x; l.forwardY.value = 0; l.forwardZ.value = z
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0
    } else { l.setPosition(e.x, e.y, e.z); l.setOrientation(x, 0, z, 0, 1, 0) }
  }

  /** Smoke hides people, it does not muffle them, so only solid boxes count. */
  private blocked(sim: Sim, at: V3): boolean {
    const e = sim.eye(), l = dist(e, at)
    return l > 0.01 && sim.world.raycast(e, { x: (at.x - e.x) / l, y: (at.y - e.y) / l, z: (at.z - e.z) / l }, l - 1e-3, b => isOpaque(b) && isSolid(b), false) !== null
  }

  private place(name: Sample, sim: Sim, at: V3, gain: number, o: Omit<Play, 'gain' | 'at' | 'muffled' | 'side' | 'back'>): void {
    if (gain < 0.001) return
    this.listen(sim)
    const muffled = this.blocked(sim, at)
    const e = sim.eye(), a = wrap(sim.viewAngles().yaw - yawTo(e, at)), flat = dist2d(e, at) / (dist(e, at) || 1)
    this.play(name, { ...o, at, gain: muffled ? gain * 0.62 : gain, muffled, side: Math.sin(a) * flat, back: Math.max(0, -Math.cos(a)) * flat })
  }

  private play(name: Sample, o: Play, bus: AudioNode = this.ears): AudioBufferSourceNode | null {
    const c = this.c
    // Sources started while the browser holds sound back would all go off together later.
    if (c instanceof AudioContext && c.state !== 'running') return null
    const takes = this.bank.get(name)!, prev = this.last.get(name) ?? -1
    const i = takes.length > 1 ? (prev + 1 + Math.floor(Math.random() * (takes.length - 1))) % takes.length : 0
    this.last.set(name, i)
    const src = new AudioBufferSourceNode(c, { buffer: takes[i], playbackRate: o.rate ?? 1, loop: o.loop }), vol = new GainNode(c, { gain: o.gain })
    if (o.at) {
      const rank = o.rank ?? 0
      if (this.voices.length >= VOICES) {
        const low = this.voices.reduce((a, b) => (b.rank < a.rank || (b.rank === a.rank && b.gain < a.gain) ? b : a))
        if (low.rank > rank || (low.rank === rank && low.gain > o.gain)) return null
        low.src.stop()
        this.voices.splice(this.voices.indexOf(low), 1)
      }
      const voice: Voice = { src, rank, gain: o.gain }
      const tone = new BiquadFilterNode(c, { type: 'lowpass', Q: -3, frequency: (o.muffled ? 1500 : 19000 * (1 - 0.62 * Math.min(1, o.air ?? 0))) * (1 - 0.35 * (o.back ?? 0)) })
      // Distance is already in the gain.
      const pan = new PannerNode(c, { panningModel: 'HRTF', rolloffFactor: 0, positionX: o.at.x, positionY: o.at.y, positionZ: o.at.z })
      // A real head hardly shades low sound, and small headphones make that worse. Taking some off the far ear keeps the side clear.
      const side = o.side ?? 0, ears = new ChannelSplitterNode(c, { numberOfOutputs: 2 }), both = new ChannelMergerNode(c, { numberOfInputs: 2 })
      src.connect(tone).connect(vol).connect(pan).connect(ears)
      for (const ear of [0, 1]) ears.connect(new GainNode(c, { gain: 10 ** ((-FAR_EAR * Math.max(0, ear ? -side : side)) / 20) }), ear).connect(both, 0, ear)
      both.connect(bus)
      this.voices.push(voice)
      src.onended = () => { both.disconnect(); const k = this.voices.indexOf(voice); if (k >= 0) this.voices.splice(k, 1) }
    } else {
      src.connect(vol).connect(bus)
      src.onended = () => vol.disconnect()
    }
    src.start(c.currentTime + (o.delay ?? 0))
    return src
  }

  private stopReload(): void { for (const s of this.reload) s.stop(); this.reload = [] }
}
