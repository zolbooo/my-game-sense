import type { GameId, GameProfile } from '../core/profile'
import { PROFILES } from '../core/profile'
import { Rng } from '../core/rng'
import type { SimEvent } from '../core/sim'
import { Sim, TICK } from '../core/sim'
import type { ActorRec, ShotRec } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { wrap, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import type { ViewFrom } from '../shared/protocol'
import { makeMoment } from '../stage/headless'
import type { BombView, Clock, Moment, Pilot, Stage, PlaceMark } from '../stage/types'
import { Aborted } from '../stage/types'
import { SAME } from '../stage/looked'
import { Arrows } from '../ui/arrows'
import { Caption } from '../ui/caption'
import type { Hud, SoundApi, ViewApi } from './contracts'

/** Seconds a cue stays up once play starts, and a recap after a death. */
const CUE_SEC = 8, RECAP_SEC = 5
/** Moments kept for questions. */
const KEEP = 6
/** Seconds of a moment played before it holds still. */
const REPLAY = 2

/** Behind the menus until the first set. */
const BACKDROP = [span(-9, -13, 9, -13.5, 4), span(-9.5, 4, -9, -13.5, 4), span(3, -7, 3.5, -13, 3.2), box(-3, -9, 1.2, 1.2, 1.2, 'crate'), box(-1.6, -9.6, 1.2, 1.2, 2.4, 'crate')]

export interface Start {
  /** Plays instead of the player. */
  pilot?: Pilot
  /** A tutorial: its own panel says how each try went. */
  lesson?: boolean
  /** Ends the run early, as if the player had left. */
  cap?: { reps?: number; sec: number }
  /** Crosses in a row that end the run with Enough. */
  enough?: number
}

/** Thrown out of a set when so many tries in a row were lost, see Start.enough. */
export class Enough extends Error {
  constructor(readonly won: number, readonly done: number, readonly total: number) { super('too many crosses in a row'); this.name = 'Enough' }
}

const sec = (v: number): string => `${Math.max(0, v).toFixed(2)} s`
/** How a lost duel went, in one line, from what was recorded. `hitT` is when he first hit, `blind` how the player was at the end. */
export function recap(rec: ActorRec, shot: ShotRec | undefined, hitT: number, blind = false): string {
  const { seenT, sawPlayerT } = rec, out: string[] = []
  if (blind) out.push('You were blind when he killed you.')
  else if (seenT === null) out.push('He shot you from somewhere you were not looking.')
  else if (sawPlayerT !== null) {
    const d = seenT - sawPlayerT
    if (Math.abs(d) <= SAME) out.push('You saw each other at the same time.')
    // More than a few seconds apart, the first sight belongs to an earlier meeting.
    else if (Math.abs(d) < 5) out.push(d > 0 ? `He could see you ${sec(d)} before you could see him.` : `You could see him ${sec(-d)} before he could see you.`)
  }
  if (!shot) out.push('You did not shoot at him.')
  else out.push(`Your first shot${seenT !== null && shot.t - seenT < 5 ? ` came ${sec(shot.t - seenT)} after you saw him,` : ' left'} at ${Math.round(shot.speedFrac * 100)}% of run speed.`)
  if (sawPlayerT !== null && hitT - sawPlayerT < 5) out.push(`He hit you ${sec(hitT - sawPlayerT)} after he saw you.`)
  return out.join(' ')
}

/** Runs sets live. Nothing here touches the page: main.ts calls frame() once per animation frame. */
export class BrowserStage implements Stage {
  sim: Sim
  game: GameProfile
  readonly rng: Rng
  hint: Record<string, unknown> = {}
  /** The last few, across sets: a question about one comes a set later. */
  moments: Moment[] = []
  live = false
  paused = false
  /** Only tests change this. */
  speed = 1
  private waiting: { done: () => boolean; end: number; ok: (v: boolean) => void; no: (e: unknown) => void } | null = null
  private acc = 0
  private marks: (boolean | null)[] = []
  /** Why each rep of this set was a cross. Empty for the others. */
  whys: string[] = []
  private lesson = false
  private cap: { reps: number; t: number } | null = null
  private enough = Infinity
  private planted: BombView | null = null
  private clocks: { top: Clock | null; near: Clock | null } = { top: null, near: null }
  private bar = false
  /** The rep in which the player last died. */
  private fell = Infinity
  /** When each bot first hit the player on this map. */
  private struck = new Map<number, number>()
  private clearAt = { cue: Infinity, recap: Infinity }
  private past: { m: Moment; from: ViewFrom; at: number } | null = null
  private count = 0

  constructor(private view: ViewApi, private sound: SoundApi, private hud: Hud, id: GameId, seed: number) {
    this.rng = new Rng(seed)
    this.game = PROFILES[id]
    this.sim = this.fresh()
  }

  private fresh(): Sim {
    const sim = new Sim(this.game, this.rng.int(1, 1e9))
    sim.on(e => this.event(e))
    sim.reset(BACKDROP, { x: 0, y: 0, z: 0 }, 0)
    this.view.setProfile(this.game); this.sound.setProfile(this.game)
    return sim
  }
  /** One Sim serves every set of a game, so people in a remembered moment keep their ids. */
  setGame(id: GameId): void {
    if (id === this.game.id) return
    this.game = PROFILES[id]; this.sim = this.fresh(); this.moments = []
  }

  get running(): boolean { return this.live && !this.paused }

  start(o: Start = {}): void {
    const s = this.sim
    s.input = { fwd: 0, side: 0, walk: false, crouch: false, jump: false, use: false }
    s.control = { look: true, move: true, fire: true }
    s.still = s.player.god = s.weapon.infinite = s.weapon.held = false
    s.holdFire = 0; s.flashLeft = 0; s.pilot = o.pilot ?? null
    this.hint = {}; this.acc = 0; this.marks = []; this.whys = []; this.lesson = o.lesson ?? false
    this.cap = o.cap ? { reps: o.cap.reps ?? Infinity, t: s.time + o.cap.sec } : null
    this.enough = o.enough ?? Infinity
    this.past = null; this.paused = false; this.live = true
    this.clearAt.cue = o.cap ? Infinity : s.time + CUE_SEC
    this.hud.progress(0, 0, []); this.hud.recap(null)
  }
  stop(): void {
    this.live = this.paused = false
    // Whoever leaves while blind can read the card again.
    this.sim.pilot = null; this.sim.trigger(false); this.sim.player.blind = null
    // Whoever is left stands behind the card instead of walking on the spot.
    for (const a of this.sim.actors) { a.vel = { x: 0, y: 0, z: 0 }; a.prev = { ...a.pos } }
    this.bomb(null); this.clock(null); this.places(null); this.meter(false); this.tip(null)
    this.hud.set(null); this.hud.progress(0, 0, []); this.hud.cue(null); this.hud.recap(null)
  }
  /** Leave the set: what it waits for rejects. */
  abort(): void { const w = this.waiting; this.waiting = null; this.live = false; w?.no(new Aborted()) }
  resume(): void { this.paused = false; this.sim.holdFire = this.sim.time + 0.3 }
  /** Claude's line: up until a few seconds into the next set. */
  cue(text: string | null): void { this.clearAt.cue = Infinity; this.hud.cue(text) }
  /** Show a remembered instant instead of the live game: the last seconds once, then still. */
  replay(m: Moment | null, from: ViewFrom = 'mine'): void { this.past = m && { m, from, at: 0 } }

  // What a set uses ----------------------------------------------------------------------------------------------------

  load(boxes: Box[], pos: V3, yaw: number): void {
    this.hint = {}; this.struck.clear()
    this.bomb(null); this.clock(null); this.places(null)
    this.sim.reset(boxes, pos, yaw)
    this.view.setWorld(boxes)
  }
  until(done: () => boolean, maxSec: number): Promise<boolean> {
    if (!this.live) return Promise.reject(new Aborted())
    return new Promise((ok, no) => {
      const end = this.sim.time + maxSec - TICK / 2, now = done()
      if (now || this.sim.time >= end) ok(now); else this.waiting = { done, end, ok, no }
    })
  }
  async wait(s: number): Promise<void> { await this.until(() => false, s) }
  progress(done: number, total: number, ok: boolean | null, why?: string): void {
    // A tutorial says this in its own panel.
    if (this.lesson) { this.marks = [ok]; return }
    if (done > 0) { this.marks[done - 1] = ok; this.whys[done - 1] = ok === false ? why ?? '' : '' }
    this.hud.progress(done, total, this.marks, why)
    if (done > this.fell) { this.fell = Infinity; this.hud.recap(null) }
    const lost = this.marks.slice(-this.enough).filter(m => m === false).length
    if (done < total && lost >= this.enough) throw new Enough(this.marks.filter(m => m === true).length, done, total)
  }
  moment(label: string, truth: string, actor: number | null = null): void {
    this.moments = [...this.moments, makeMoment(this.sim, label, truth, actor, this.count++)].slice(-KEEP)
  }
  bomb(b: BombView | null): void { this.planted = b; this.view.bomb(b) }
  clock(c: Clock | null): void {
    if (c) this.clocks[c.near ? 'near' : 'top'] = c
    else { this.clocks = { top: null, near: null }; this.hud.clock?.(null) }
  }
  private spots: readonly PlaceMark[] | null = null
  private arrows: Arrows | null = null
  private caption: Caption | null = null
  places(list: readonly PlaceMark[] | null): void { this.spots = list; this.view.places?.(list); if (!list) this.arrows?.draw(null, this.sim) }
  tip(say: string | null, last?: string, count?: string): void { this.hud.tip?.(say, last, count, this.marks[0] !== false, this.lesson) }
  meter(on: boolean): void { this.bar = on; if (!on) this.hud.meter?.(null) }

  // Frames -------------------------------------------------------------------------------------------------------------

  /** One animation frame. All of it runs before the browser paints, so what a set changes is on screen at once. */
  async frame(dt: number): Promise<void> {
    const step = Math.min(0.1, dt), on = this.running
    if (on) await this.advance(step * this.speed)
    if (this.past) {
      this.past.at += step
      this.view.drawMoment(this.past.m, this.past.from, Math.max(0, REPLAY - this.past.at), step)
      return
    }
    // After a set the last one down still has to fall. Only a pause holds the picture.
    this.view.draw(this.sim, this.paused ? 0 : step)
    this.caption?.draw(this.live ? this.sim.time : null)
    if (!this.live) return
    this.sound.update(this.sim, this.planted)
    this.show()
  }

  /**
   * Fixed steps. When a wait ends, the set goes on before the next step, however many steps this frame still owes.
   * Otherwise a slow frame would leave the dead lying about and the next rep late.
   */
  private async advance(owed: number): Promise<void> {
    this.acc += owed
    this.sim.alpha = 1
    while (this.acc >= TICK && this.running) {
      if (!this.waiting && !(await this.asked())) break
      this.tick(); this.acc -= TICK
    }
    if (!this.waiting) await this.asked()
    this.acc = Math.min(this.acc, TICK)
    this.sim.alpha = this.acc / TICK
  }
  /** Lets the set run on until it waits again. False when it does not, because it is over. */
  private async asked(): Promise<boolean> {
    for (let i = 0; i < 60 && this.live && !this.waiting; i++) await null
    return this.waiting !== null
  }
  private tick(): void {
    const s = this.sim, w = this.waiting!
    s.step()
    let ok = false
    try { ok = w.done() } catch (e) { this.waiting = null; w.no(e); return }
    if (ok || s.time >= w.end) { this.waiting = null; w.ok(ok) }
    if (this.cap && (s.time >= this.cap.t || this.marks.length >= this.cap.reps)) { this.cap = null; this.abort() }
  }

  private show(): void {
    const s = this.sim, w = s.weapon, h = this.hud
    h.set({ ammo: w.ammo, mag: this.game.rifle.mag, reloading: w.reloading, hp: s.player.hp, flashes: s.flashLeft, throwing: s.time < w.awayUntil })
    if (this.bar) h.meter?.({ now: Math.min(1, s.speedFrac), accurate: this.game.accurateFrac })
    const b = this.planted, { top, near } = this.clocks
    if (top) h.clock?.(top)
    else if (b) h.clock?.({ label: b.defuse === null ? `The ${this.game.bombName} goes off in` : `Defuse at ${Math.round(b.defuse * 100)}%. The ${this.game.bombName} goes off in`, left: () => b.left, of: this.game.bombTime })
    if (near) h.clock?.(near)
    if (this.spots && h.el) (this.arrows ??= new Arrows(h.el)).draw(this.spots, s)
    if (s.time >= this.clearAt.cue) { this.clearAt.cue = Infinity; h.cue(null) }
    if (s.time >= this.clearAt.recap) { this.clearAt.recap = Infinity; h.recap(null) }
  }

  private event(e: SimEvent): void {
    const s = this.sim
    this.view.event(e, s); this.sound.event(e, s)
    if (e.type === 'cue' && e.name === 'voice' && this.hud.below) (this.caption ??= new Caption(this.hud.below)).event(e, s.time)
    if (e.type !== 'hit') return
    if (e.who !== 0) { if (e.by === 0) this.hud.hitmarker(e.killed ? 'kill' : e.zone === 'head' ? 'head' : 'body'); return }
    const by = s.actors.find(a => a.id === e.by)
    if (by) this.hud.hurt(wrap(s.player.yaw - yawTo(s.player.pos, by.pos)))
    if (!this.struck.has(e.by)) this.struck.set(e.by, s.time)
    if (!e.killed || this.lesson) return
    const rec = s.tele.actor(e.by)
    this.hud.recap(recap(rec, s.tele.shots.find(x => x.t === rec.firstShotAtHimT), this.struck.get(e.by)!, s.isBlind(s.player)))
    this.clearAt.recap = s.time + RECAP_SEC; this.fell = this.marks.length + 1
  }
}
