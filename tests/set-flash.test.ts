import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import { chestOf, eyeOf, headOf, makeBody, sight } from '../src/core/body'
import type { Flash, FlashRec } from '../src/core/flash'
import { aimToss, fly } from '../src/core/flash'
import type { GameId, GameProfile } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import { Rng } from '../src/core/rng'
import { Sim, TICK } from '../src/core/sim'
import type { V3 } from '../src/core/vec'
import { DEG, angleDeg, dirFrom, dist2d, mad, sub, v3, wrap, yawTo } from '../src/core/vec'
import { World, isSolid, span } from '../src/core/world'
import type { Hint, Post, Site } from '../src/skills/flash'
import { chain, flash, target, walk, works } from '../src/skills/flash'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Clock, Orders, Pilot, SetResult } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Hundreds of whole sets are simulated here.
vi.setConfig({ testTimeout: 300_000 })

const GAMES = ['cs2', 'val'] as const, TIERS = [1, 2, 3, 4, 5]
const LIMIT = [20, 20, 15, 15, 15]
/** Seconds until someone who took this can see again: a bot looks again once it is no more than 35% white. */
const until = (z: { hold: number; clear: number }): number => z.hold + z.clear * 0.65
const whole = (p: GameProfile): number => until(p.flash.blind(0, 0))

/** What the player got of a flash: when, seconds of white, seconds until he could see again, degrees off the middle of his screen. */
interface Got { t: number; white: number; back: number; angle: number }
/** One of those to be killed. `at`: where he stood when the fight began. `blind`: seconds until he could see again. `saw`: first time that the player's flash was in front of him. `dodged`: he was down, or had turned his back to it. `met`: first line to the player after it went off. `line`: he had one at all. */
interface Man { a: Actor; at: V3; blind: number; saw: number | null; dodged: boolean; met: number | null; line: boolean; /** When the fight was counted. */ dead: boolean }
/** What really happened in one fight, kept apart from what the set itself counts. */
interface Fight {
  h: Hint; start: number; men: Man[]; call: string
  pressed: boolean; threw: number | null; own: Got | null
  hisThrows: number; /** When his first one left his hand. */ hisAt: number | null; his: Got[]
  /** The nearest that the player came to the middle of the opening, in metres. */
  near: number
  /** Since his last flash went off: whether the player could see the opening, and when he first had him on his screen. */
  back: boolean; view: number | null
  shots: { t: number; hit: boolean }[]
  /** The first bullet at the player since then: how far he was turned away from the shooter, how white his screen was, and how far the shooter had come from where he waited. */
  first: { t: number; off: number; white: number; came: number } | null
  /** When an enemy fired last, and when he began: half a second without a bullet ends a burst. */
  fired: number; burst: number
  died: { t: number; by: number; past: number; reloading: boolean; ammo: number } | null
  over: number; ok: boolean; why: string
  /** What the top clock and the bar said, once for each change. */
  top: string[]; bar: string[]
}

/** Records every fight and what is on the screen, tick by tick. */
class Screen extends HeadlessStage {
  fights: Fight[] = []
  now: Fight | null = null
  top: Clock | null = null
  bar: Clock | null = null
  widest = 0
  /** Whatever the clocks did wrong. */
  bad = new Set<string>()
  /** Jumps of the player: over a metre in one tick, without having died. */
  moved = 0
  private seen: unknown = null
  private call = ''
  private was: V3 | null = null

  constructor(game: GameId, seed: number, readonly tier: number) {
    super(game, seed)
    const { sim } = this, step = sim.step.bind(sim)
    sim.on(e => {
      if (e.type === 'cue' && e.name === 'voice') this.call = e.text ?? ''
      const f = this.now
      if (!f || !sim.player.alive && e.type !== 'hit') return
      if (e.type === 'flash' && e.what === 'throw') { if (e.who === 0) f.threw = sim.time; else { f.hisThrows++; f.hisAt ??= sim.time } }
      if (e.type === 'flash' && e.what === 'pop') this.popped(f, sim.tele.flashes[sim.tele.flashes.length - 1])
      if (e.type === 'shot' && e.who === 0) f.shots.push({ t: sim.time, hit: e.hit !== null })
      const by = e.type === 'shot' && e.who !== 0 ? sim.actors.find(a => a.id === e.who) : undefined
      if (by) { if (sim.time - f.fired > 0.5) f.burst = sim.time; f.fired = sim.time }
      if (by && !f.first) f.first = { t: sim.time, off: this.off(by.pos), white: sim.blind, came: dist2d(by.pos, f.men.find(m => m.a === by)?.at ?? by.pos) }
      if (e.type === 'hit' && e.who === 0 && e.killed) f.died = { t: sim.time, by: e.by, past: f.h.site.past(sim.player.pos), reloading: sim.weapon.reloading, ammo: sim.weapon.ammo }
    })
    sim.step = () => { step(); this.after() }
  }
  /** Degrees between the middle of the player's screen and a place. */
  private off(q: V3): number { const { player } = this.sim; return Math.abs(wrap(yawTo(player.pos, q) - player.yaw)) / DEG }
  private popped(f: Fight, r: FlashRec): void {
    const { sim } = this, eye = sim.eye(1), z = r.hit.find(x => x.who === 0)
    const got: Got = { t: sim.time, white: z ? z.hold + z.clear : 0, back: z ? until(z) : 0, angle: angleDeg(sub(r.pos, eye), dirFrom(sim.player.yaw, sim.player.pitch)) }
    if (r.who !== 0) { if (f.h.kind === 'his' && r.bornT >= f.start) { f.his.push(got); f.first = f.view = null; f.back = false } return }
    if (r.bornT < f.start || f.own) return
    f.own = got
    for (const m of f.men) {
      const x = r.hit.find(y => y.who === m.a.id)
      m.blind = x && until(x) > 0.05 && sim.isBlind(m.a) ? until(x) : 0
      m.dodged ||= Math.abs(wrap(yawTo(m.a.pos, r.pos) - m.a.yaw)) > 90 * DEG
    }
  }
  private after(): void {
    const { sim, game } = this, h = this.hint as unknown as Hint
    if (this.was && sim.player.alive && dist2d(this.was, sim.player.pos) > 1 && this.hint === this.seen) this.moved++
    this.was = sim.player.alive ? { ...sim.player.pos } : null
    if (this.hint !== this.seen && h.rep !== undefined) {
      this.seen = this.hint
      const men = sim.actors.filter(a => a.alive).map((a): Man => ({ a, at: { ...a.pos }, blind: 0, saw: null, dodged: false, met: null, line: false, dead: false }))
      this.now = { h, start: h.since, men, call: this.call, pressed: false, threw: null, own: null, hisThrows: 0, hisAt: null, his: [], near: Infinity, back: false, view: null, shots: [], first: null, fired: -Infinity, burst: -Infinity, died: null, over: 0, ok: false, why: '', top: [], bar: [] }
    }
    for (const { alive, pos: q } of sim.actors) if (alive && sim.world.boxes.some(b => isSolid(b) && b.max.y > 0.5 && q.x > b.min.x + 0.02 && q.x < b.max.x - 0.02 && q.z > b.min.z + 0.02 && q.z < b.max.z - 0.02)) this.bad.add('someone stands inside a wall or a crate')
    const f = this.now
    if (!f) { if (this.top || this.bar) this.bad.add('a clock is on screen between two fights'); return }
    if (f.h.kind === 'mine' && sim.flashLeft === 0) f.pressed = true
    if (sim.player.alive) {
      const { gap, posts } = f.h.site
      f.near = Math.min(f.near, dist2d(sim.player.pos, gap)); f.back ||= sim.blind < 0.36 && [gap, ...posts.map(p => p.edge)].some(q => this.off(q) < 52)
      if (f.view === null && f.men.some(m => m.a.alive && this.off(m.a.pos) < 52 && sight(sim.world, sim.eye(1), m.a, game).any)) f.view = sim.time
    }
    for (const m of f.men) {
      if (!m.a.alive) continue
      const eye = eyeOf(m.a, game)
      if (m.saw === null && sim.flashes.some(x => x.who === 0 && Math.abs(wrap(yawTo(eye, x.pos) - m.a.yaw)) < 60 * DEG && sim.world.los(eye, x.pos))) m.saw = sim.time
      if (m.saw !== null && !f.own && m.a.crouch > 0.1) m.dodged = true
      const line = sim.player.alive && sight(sim.world, eye, sim.player, game).any
      if (line) { m.line = true; if (f.own) m.met ??= sim.time }
    }
    this.clocks(f)
  }
  private clocks(f: Fight): void {
    const { sim } = this, { top, bar } = this
    if (!top) { this.bad.add('the time counts and is not on screen'); return }
    const left = LIMIT[this.tier - 1] - (sim.time - f.start)
    if (Math.abs(top.left() - left) > 0.02 || top.of !== LIMIT[this.tier - 1]) this.bad.add(`the clock shows ${top.left().toFixed(2)} s of ${top.of} s with ${left.toFixed(2)} s left`)
    const held = f.h.kind === 'mine' ? sim.flashLeft : f.h.his - f.hisThrows
    const says = f.h.kind === 'mine' ? (held ? 'You have a flash. Time left' : 'Time left') : held > 1 ? 'He has two flashes. Time left' : held ? 'He has a flash. Time left' : 'Time left'
    if (top.label !== says) this.bad.add(`the clock says "${top.label}" and should say "${says}"`)
    this.widest = Math.max(this.widest, `${top.label} ${Math.max(0, top.left()).toFixed(1)} s`.length)
    if (f.top[f.top.length - 1] !== top.label) f.top.push(top.label)
    const on = !!bar && (bar.on ? bar.on() : bar.left() < bar.of), blind = f.men.some(m => m.a.alive && sim.isBlind(m.a))
    if (on && f.bar[f.bar.length - 1] !== bar.label) f.bar.push(bar.label)
    if (on && this.tier > 2) this.bad.add('a bar above the crosshair from tier 3 up')
    if (on && !blind && bar.left() > 0.02) this.bad.add('the bar says that he is blind and he is not')
    if (!on && blind && this.tier < 3 && f.h.kind === 'mine' && f.own && sim.time > f.own.t + 0.02 && f.own.t + f.men[0].blind > sim.time + 0.02) this.bad.add('he is blind and the bar does not say so')
  }
  clock(c: Clock | null): void { if (!c) this.top = this.bar = null; else if (c.near) this.bar = c; else this.top = c }
  override progress(done: number, total: number, ok: boolean | null, why = ''): void {
    super.progress(done, total, ok, why)
    const f = this.now
    if (!f || ok === null) return
    for (const m of f.men) m.dead = !m.a.alive
    Object.assign(f, { ok, why, over: this.sim.time }); this.fights.push(f); this.now = null
  }
}

type Play = (s: Screen, tier: number) => Pilot
async function run(game: GameId, tier: number, seed: number, play?: Play | Orders): Promise<{ s: Screen; result: SetResult }> {
  const s = new Screen(game, seed, tier)
  s.sim.pilot = typeof play === 'function' ? play(s, tier) : flash.pilot({ ...flash.best(tier, s.game), ...play }, s, tier)
  return { s, result: await flash.run(s, tier) }
}

// Players who make one mistake ------------------------------------------------------------------------------------------

interface Now { s: Screen; sim: Sim; f: Fight; h: Hint; hands: Hands; /** The nearest enemy he can see. */ foe: Actor | null; /** His own flash, or the one that comes. */ air: { pos: V3; left: number } | null }
/** Plays the right way, except where `slip` takes over: it returns true for each tick that it has dealt with. */
const but = (slip: (x: Now) => boolean, orders: Orders = {}): Play => (s, tier) => {
  const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 }), right = flash.pilot({ ...flash.best(tier, s.game), ...orders }, s, tier)
  let rep = -1
  return sim => {
    const f = s.now
    if (f) {
      if (f.h.rep !== rep) { rep = f.h.rep; hands.reset() }
      const flying = sim.flashes.find(x => (x.who === 0) === (f.h.kind === 'mine'))
      const x: Now = { s, sim, f, h: f.h, hands, foe: sim.blind < 0.35 ? hands.enemies(sim)[0] ?? null : null, air: flying ? { pos: flying.pos, left: flying.popT - sim.time } : null }
      if (slip(x)) return
    }
    right(sim)
  }
}
/** Runs to a place, round whatever stands in the way. True when there. */
const to = ({ sim, hands }: Now, q: V3): boolean => { const [n] = walk(sim.world, sim.player.pos, q, 0.45); return hands.go(sim, n.x, n.z, 'run', 0.25) && dist2d(sim.player.pos, q) < 0.3 }
const face = ({ sim, hands }: Now, name: string, q: V3): number => hands.aim(sim, name, { ...q, y: sim.profile.headY }, true)
/** A place in front of the wall where someone at `from` has a line to the player. */
function exposed({ sim, h }: Now, from: V3, near = 1.7): V3 | null {
  const p = sim.profile, { site } = h, eye = eyeOf(makeBody(from), p), fw = { x: -Math.sin(site.yaw), z: -Math.cos(site.yaw) }, back = site.past(site.start)
  for (let v = -near; v > -4.5; v -= 0.4) for (let u = 0; u < 6.4; u += 0.4) for (const m of [1, -1]) {
    const q = v3(site.start.x + fw.x * (v - back) - fw.z * u * m, 0, site.start.z + fw.z * (v - back) + fw.x * u * m)
    if (sim.world.fits(q, p.radius, p.height) && sight(sim.world, eye, makeBody(q), p).share > 0.6) return q
  }
  return null
}
/** Looks this many degrees past a flash that is about to go off. */
const partly = ({ sim, hands }: Now, at: V3, deg = 78): boolean => { hands.still(sim); hands.sweep(sim, yawTo(sim.eye(1), at) + deg * DEG, 0, 1000); return true }
/** Fires at his head, beside him, at his chest, or not at all, and stays where he is. */
const shoot = ({ sim, hands, f }: Now, foe: Actor, how: 'kill' | 'beside' | 'once' | 'never'): boolean => {
  const head = headOf(foe, sim.profile), eye = sim.eye(1), yaw = yawTo(eye, head)
  const at = how === 'beside' ? mad(head, { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) }, 1.1) : how === 'once' ? chestOf(foe, sim.profile) : head
  hands.counter(sim)
  const off = hands.aim(sim, `shoot ${foe.id}`, at, true)
  if (how !== 'never' && off < (how === 'kill' ? (Math.atan2(sim.profile.headR, dist2d(eye, head)) / DEG) * 1.1 : 1.5) && sim.steady && !(how === 'once' && f.shots.some(x => x.hit)) && sim.time > (f.shots[f.shots.length - 1]?.t ?? 0) + (how === 'kill' ? 0.17 : 0.2)) hands.tap(sim)
  return true
}
const PAST = "hard, straight through the gap"
/** Runs through the opening and at the place where he waits. */
const rush = (x: Now): boolean => { const him = x.f.men[0].at; face(x, 'him', him); to(x, x.h.site.past(x.sim.player.pos) < 0.6 ? x.h.site.gap : him); return true }
/** Steps in front of the opening, where he sees the player from where he waits. */
const showUp = (x: Now): boolean => { const q = exposed(x, x.f.men[0].at); if (!q) return false; face(x, 'gap', x.h.site.gap); to(x, q); return true }
/** While the first `n` of his flashes go off a wall stands in front of the player, so they do not get to him and he has no reason to turn. `then`: what he does after the last one. */
const covered = (n: number, then: (x: Now) => boolean): Play => (s, tier) => {
  let open: World | null = null, gone = 0
  return but(x => {
    const { sim, f, h } = x
    if (open && f.his.length > gone) { sim.world = open; open = null }
    if (h.kind !== 'his') return false
    if (f.his.length >= h.his) return then(x)
    if (!x.air) return false
    if (!open && f.his.length < n && x.air.left < TICK * 1.5) {
      const eye = sim.eye(1), c = mad(eye, dirFrom(yawTo(eye, x.air.pos), 0), 1)
      gone = f.his.length; open = sim.world; sim.world = new World([...open.boxes, span(c.x - 0.8, c.z - 0.8, c.x + 0.8, c.z + 0.8, 4)])
    }
    x.hands.still(sim); face(x, 'gap', h.site.gap)
    return true
  })(s, tier)
}
/** Beside his line and out of his sight until his last flash has gone off, then right in front of the opening, before he has come out. `looks`: at the flash. `back`: he still has his back to the opening then. */
const early = (looks: boolean, back = false): Play => but(x => {
  const { sim, hands, f, h } = x, over = f.his.length >= h.his, q = exposed(x, f.men[0].at)
  const look = (at: V3, away: boolean): void => { const eye = sim.eye(1); hands.sweep(sim, away ? yawTo(at, eye) : yawTo(eye, at), 0, 1000) }
  if (h.kind !== 'his' || !f.hisThrows || !q || (over && f.view !== null && !x.foe)) return false
  if (over && x.foe) return shoot(x, x.foe, 'never')
  const eye = eyeOf(makeBody(f.men[0].at), sim.profile), { yaw, gap } = h.site
  const beside = [0.8, 1.2, 1.6, 2, 2.4].flatMap(d => [d, -d]).map(d => v3(q.x + Math.cos(yaw) * d, 0, q.z - Math.sin(yaw) * d)).find(c => sim.world.fits(c, sim.profile.radius, sim.profile.height) && !sight(sim.world, eye, makeBody(c), sim.profile).any)
  if (!over && !beside) return false
  if (over && back) look(gap, true); else if (!over && x.air && x.air.left < 0.35) look(x.air.pos, !looks); else face(x, 'gap', gap)
  to(x, over ? q : beside!)
  return true
})

/** Name of the mistake, tiers it is made at, and how. */
const SLIPS: [string, number[], Play | Orders][] = [
  ['goes in without it', [2, 4], { toss: 'keeps it' }],
  ['throws it straight in', [2, 4], { toss: PAST }],
  ['waits until it is safe', [2, 4], { go: 'waits until it is surely safe' }],
  ['never turns away', [2], { his: 'keeps looking' }],
  ['turns away for too long', [3], { his: 'turns away and stays turned' }],
  ['turns back after the first', [5], { second: 'turns back after the first' }],
  ['is the rookie', [2, 5], flash.rookie],
  ['goes in as the time runs out, without a look at him', [2, 3], but(x => {
    if (x.h.kind !== 'mine') return false
    const { gap, start } = x.h.site, left = x.s.top?.left() ?? Infinity
    face(x, 'back', start); to(x, left < 0.5 ? gap : x.h.post!.beside)
    return true
  })],
  ['throws it in the opening', [2, 4], but(x => {
    if (x.h.kind !== 'mine' || x.f.pressed) return false
    face(x, 'post', x.h.post!.about); to(x, x.h.post!.wide)
    if (x.h.site.past(x.sim.player.pos) > -1.2) x.sim.throwFlash(true)
    return true
  })],
  ['walks into his line in front of the wall', [2, 4], but(x => {
    if (x.h.kind !== 'mine' || x.f.pressed) return false
    const q = exposed(x, x.h.post!.at)
    if (!q) return false
    face(x, 'gap', x.h.site.gap); to(x, q)
    return true
  })],
  ['goes in while it flies', [2, 4], but(x => {
    if (x.h.kind !== 'mine' || !x.air) return false
    face(x, 'post', x.h.post!.about); to(x, x.h.post!.wide)
    return true
  }, { toss: PAST })],
  ['walks into his line while it flies', [2, 4], but(x => {
    if (x.h.kind !== 'mine' || !x.air) return false
    const q = exposed(x, x.h.post!.at)
    if (!q) return false
    face(x, 'gap', x.h.site.gap); to(x, q)
    return true
  }, { toss: PAST })],
  ['turns only half way from his own', [2, 3], but(x => (x.h.kind === 'mine' && x.air && x.air.left < 0.3 ? partly(x, x.air.pos) : false), { toss: PAST })],
  ['throws it behind himself', [2, 4], but(x => {
    if (x.h.kind !== 'mine' || x.f.pressed) return false
    const { sim, hands, h } = x, eye = sim.eye(1)
    if (hands.aim(sim, 'back', mad(eye, dirFrom(yawTo(h.site.gap, eye), 0), 8), true) < 3) sim.throwFlash(true)
    return true
  })],
  ['throws it any old way', [1, 2, 4], (s, tier) => {
    const rng = s.rng.fork(), plans = new Map<number, { at: V3; yaw: number; pitch: number; soft: boolean }>()
    return but(x => {
      if (x.h.kind !== 'mine' || x.f.pressed) return false
      const { sim, hands, h } = x, { site } = h, back = site.past(site.start), fw = dirFrom(site.yaw, 0), p = sim.profile
      let plan = plans.get(h.rep)
      for (let n = 0; !plan && n < 50; n++) {
        const u = rng.range(-5, 5), v = rng.range(-6.5, -1.5), at = v3(site.start.x + fw.x * (v - back) - fw.z * u, 0, site.start.z + fw.z * (v - back) + fw.x * u)
        if (sim.world.fits(at, p.radius + 0.1, p.height) && sim.world.los({ ...site.stand, y: 1 }, { ...at, y: 1 }) && !sight(sim.world, eyeOf(makeBody(h.post!.at), p), makeBody(at), p).any) plan = { at, yaw: yawTo(at, site.gap) + rng.range(-25, 25) * DEG, pitch: rng.range(-15, 45) * DEG, soft: rng.chance(0.6) }
      }
      if (!plan) return false
      plans.set(h.rep, plan)
      if (!to(x, plan.at)) { face(x, 'gap', site.gap); return true }
      if (hands.aim(sim, 'throw', mad(sim.eye(1), dirFrom(plan.yaw, plan.pitch), 8), true) < 2) sim.throwFlash(plan.soft)
      return true
    })(s, tier)
  }],
  ['shoots beside him', [2, 4], but(x => (x.foe ? shoot(x, x.foe, 'beside') : false))],
  ['never shoots', [2, 4], but(x => (x.foe ? shoot(x, x.foe, 'never') : false))],
  ['hits him once and stops', [2, 4], but(x => (x.foe ? shoot(x, x.foe, 'once') : false))],
  ['kills one of two and stops', [4], but(x => (x.foe && x.f.men.some(m => !m.a.alive) ? shoot(x, x.foe, 'never') : false))],
  ['does nothing', [2, 5], () => () => {}],
  ['looks in and goes back', [1, 4], but(x => {
    if (x.h.kind !== 'mine' || !x.f.own || !x.f.men.some(m => m.met !== null)) return false
    to(x, x.h.post!.toss.at)
    return true
  })],
  ['runs at him', [2, 3], but(x => {
    return x.h.kind === 'his' && !x.f.his.length && rush(x)
  })],
  ['walks into the line of the one who throws', [2, 3], but(x => {
    return x.h.kind === 'his' && !x.f.his.length && showUp(x)
  })],
  ['stays where he is', [2, 4], but(x => { if (x.h.kind !== 'his') return false; face(x, 'gap', x.h.site.gap); x.hands.still(x.sim); return true })],
  ['turns only half way from his', [2, 3], but(x => (x.h.kind === 'his' && x.air && x.air.left < 0.3 ? partly(x, x.air.pos) : false))],
  ['turns only half way from the second', [5], but(x => (x.h.kind === 'his' && x.f.his.length === 1 && x.h.his > 1 && x.air && x.air.left < 0.3 ? partly(x, x.air.pos) : false))],
  ['takes cover from the first', [2, 5], covered(1, () => false)],
  ['takes cover, then goes in', [2, 5], covered(2, rush)],
  ['takes cover, then shows up', [2, 5], covered(2, showUp)],
  ['looks at it, then shows up blind', [1, 2], early(true)],
  // Right to turn away, but then he steps in front of the opening before the other one has come out.
  ['turns back and shows up at once', [1, 2], early(false)],
  ['shows up with his back turned', [1, 2], early(false, true)],
  ['turns back, then away again', [2, 3], but(x => {
    if (x.h.kind !== 'his' || x.f.his.length < x.h.his || !x.f.back) return false
    x.hands.still(x.sim); x.hands.sweep(x.sim, yawTo(x.h.site.gap, x.sim.eye(1)), 0, 1000)
    return true
  })],
  ['reloads as he comes', [2, 3], but(x => {
    if (x.h.kind === 'his' && x.f.his.length >= x.h.his && x.f.view === null && !x.sim.weapon.reloading) { x.sim.weapon.ammo = 1; x.sim.reload() }
    return false
  })],
  ['has no bullet left', [2, 3], but(x => {
    if (x.h.kind !== 'his' || !x.f.his.length) return false
    x.sim.weapon.ammo = 0
    return x.foe ? shoot(x, x.foe, 'never') : false
  })],
  ['cannot be hurt and never shoots', [2], but(x => {
    if (x.h.kind !== 'his') { x.sim.player.god = false; return false }
    x.sim.player.god = x.sim.time < x.f.start + LIMIT[1] + 0.05
    return x.foe ? shoot(x, x.foe, 'never') : false
  })],
]

// Ways round the skill ---------------------------------------------------------------------------------------------------

/** The nearest place where he fits and `good` holds, out of those up to `far` metres from `from`. */
function nearest({ sim }: Now, from: V3, far: number, good: (q: V3) => boolean): V3 | null {
  let best: V3 | null = null
  for (let x = -far; x <= far; x += 0.3) for (let z = -far; z <= far; z += 0.3) {
    const q = v3(from.x + x, 0, from.z + z)
    if ((!best || dist2d(q, sim.player.pos) < dist2d(best, sim.player.pos)) && sim.world.fits(q, sim.profile.radius + 0.05, sim.profile.height) && good(q)) best = q
  }
  return best
}
/** Keeps what `find` returns for the length of a fight. */
const kept = (find: (x: Now) => V3 | null): ((x: Now) => V3 | null) => { const seen = new WeakMap<Fight, { q: V3 | null }>(); return x => { if (!seen.has(x.f)) seen.set(x.f, { q: find(x) }); return seen.get(x.f)!.q } }
/** Behind the last wall, out of sight of this opening. The first wall of a map has none before it. */
const lastWall = kept(x => {
  const old = x.h.rep % 4 ? x.s.fights[x.s.fights.length - 1].h.site : null, { gap } = x.h.site, y = x.sim.profile.eye
  return old && nearest(x, old.gap, 4, q => old.past(q) < -0.6 && !x.sim.world.los({ ...q, y }, { ...gap, y }) && x.sim.world.los({ ...q, y }, { ...old.gap, y }))
})
/** Behind a crate from the opening. */
const crated = kept(x => {
  const { gap } = x.h.site, list = x.sim.world.boxes.filter(b => b.mat === 'crate').map(b => v3((b.min.x + b.max.x) / 2, 0, (b.min.z + b.max.z) / 2)).filter(c => x.h.site.past(c) < -1 && dist2d(c, gap) < 6.4)
  const spots = list.map(c => mad(c, { x: (c.x - gap.x) / dist2d(c, gap), y: 0, z: (c.z - gap.z) / dist2d(c, gap) }, 0.95)).filter(q => x.sim.world.fits(q, x.sim.profile.radius, x.sim.profile.height))
  return spots.sort((a, b) => dist2d(a, x.sim.player.pos) - dist2d(b, x.sim.player.pos))[0] ?? null
})
/** `where` is a place to be and what to look at, null for the right way to play. */
const instead = (kind: 'mine' | 'his', where: (x: Now) => { at: V3; look: V3 } | null): ((used: Set<Fight>) => Play) => used => but(x => {
  const w = x.h.kind === kind && !x.f.own ? where(x) : null
  if (!w) return false
  used.add(x.f)
  // Handing over to the right way to play would cost him his reaction time once more.
  if (x.foe) return shoot(x, x.foe, 'kill')
  face(x, 'look', w.look); to(x, w.at)
  return true
})
/** Up to the edge of the opening, then out into it. */
const outAt = (edge: (x: Now) => Post): ((x: Now) => V3) => { const there = new WeakSet<Fight>(); return x => { const p = edge(x); if (dist2d(x.sim.player.pos, p.beside) < 0.35) there.add(x.f); return there.has(x.f) ? p.wide : p.beside } }
const byHim = (x: Now): Post => [...x.h.site.posts].sort((a, b) => dist2d(a.edge, x.f.men[0].at) - dist2d(b.edge, x.f.men[0].at))[0]
const swing = outAt(byHim), post = outAt(x => x.h.post!)
/** Where the one with the flash usually waits, for someone who has learned it and guesses the side right. The exact place differs by two or three metres each time. */
const usual = (x: Now): V3 => { const { gap, yaw } = x.h.site, { edge } = byHim(x), l = dist2d(edge, gap); return v3(edge.x + ((edge.x - gap.x) / l) * 2.5 - Math.sin(yaw) * 2, 0, edge.z + ((edge.z - gap.z) / l) * 2.5 - Math.cos(yaw) * 2) }
/** He dodges a flash that he sees coming. Nobody should win by that alone: thrown hard through the opening, `up` degrees up, and in after `lead` seconds. */
const dodged = (up: number, lead: number) => (used: Set<Fight>): Play => {
  const there = new WeakSet<Fight>()
  return but(x => {
    const { sim, hands, f, h } = x, eye = sim.eye(1)
    if (h.kind !== 'mine') return false
    used.add(f)
    const { gap, yaw } = h.site, { wide, beside, about } = h.post!, fw = { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }
    if (f.threw === null) {
      // From four metres before the opening, a little to the side on which he will come in.
      const from = mad(v3(gap.x + (wide.x - gap.x) * 0.6, 0, gap.z + (wide.z - gap.z) * 0.6), fw, -4)
      if (!f.pressed && !to(x, from)) { face(x, 'gap', gap); return true }
      if (hands.aim(sim, 'up', mad(eye, dirFrom(yawTo(eye, gap), up * DEG), 8), true) < 2 && !f.pressed) sim.throwFlash(false)
      hands.still(sim)
      return true
    }
    if (x.foe && sim.time > f.threw + sim.profile.flash.back) return shoot(x, x.foe, 'kill')
    const go = sim.time > f.threw + lead, away = x.air && x.air.left < 0.28 && sim.world.los(eye, x.air.pos)
    if (away) hands.sweep(sim, yawTo(x.air!.pos, eye), 0, 1000); else face(x, 'post', about)
    if (dist2d(sim.player.pos, wide) < 0.3) there.add(f)
    if (away && !go) hands.still(sim); else to(x, !go ? beside : there.has(f) ? mad(wide, fw, 1.4 - h.site.past(wide)) : wide)
    return true
  })
}
/** What someone could try who does not want to learn it, and the tiers to try it at. Each marks the fights he tried it in. */
const ROUND: [string, (used: Set<Fight>) => Play, number[]?][] = [
  ['runs in before he throws', instead('his', x => ({ at: x.h.site.past(x.sim.player.pos) < 0.5 ? x.h.site.gap : usual(x), look: usual(x) }))],
  ['swings out before he throws', instead('his', x => ({ at: swing(x), look: usual(x) }))],
  ['goes back behind the last wall', instead('his', x => { const at = lastWall(x); return at && { at, look: x.h.site.gap } })],
  ['goes back behind the last wall as soon as he has thrown', instead('his', x => { const at = lastWall(x); return at && { at: x.f.hisThrows ? at : dist2d(x.sim.player.pos, x.h.site.gap) > 7.3 ? x.h.site.stand : { ...x.sim.player.pos }, look: x.h.site.gap } })],
  ['gets down behind a crate', used => { const go = instead('his', x => { const at = crated(x); return at && { at, look: x.h.site.gap } })(used); return (s, tier) => { const p = go(s, tier); return sim => { p(sim); const f = s.now, at = f && used.has(f) ? sim.input : null; if (at) at.crouch = f!.his.length < f!.h.his && sim.speedFrac < 0.3; else sim.input.crouch = false } } }],
  ['has his back to it before he throws', instead('his', x => (x.f.his.length < x.h.his ? { at: { ...x.sim.player.pos }, look: mad(x.sim.player.pos, dirFrom(yawTo(x.h.site.gap, x.sim.player.pos), 0), 5) } : null))],
  ['jumps in', used => { const go = instead('mine', x => ({ at: post(x), look: x.h.post!.about }))(used); return (s, tier) => { const p = go(s, tier); return sim => { p(sim); const f = s.now; sim.input.jump = !!f && used.has(f) && sim.player.ground && dist2d(sim.player.pos, f.h.post!.beside) < 0.5 } } }],
  ['crouches in', used => { const go = instead('mine', x => ({ at: post(x), look: x.h.post!.about }))(used); return (s, tier) => { const p = go(s, tier); return sim => { p(sim); const f = s.now; sim.input.crouch = !!f && f.h.kind === 'mine' && used.has(f) } } }],
  ['throws it high and runs in under it', dodged(35, 0.6)],
  ['throws it hard and comes in just as he dodges it', dodged(10, 1.5), [2, 3]],
]

// What each cross claims, checked against what happened -------------------------------------------------------------------

const near = (a: number, b: string, by = 0.07): boolean => Math.abs(a - Number(b)) <= by
/** `m`: the match, `k`: the man who killed the player, `p`: the game. */
type Claim = [string, RegExp, (f: Fight, m: string[], k: Man | undefined, p: GameProfile) => boolean]
const outside = (f: Fight): boolean => !!f.died && f.died.past <= -0.8, inside = (f: Fight): boolean => !!f.died && f.died.past >= -1
/** A lane that turns has two places to hold from. There he sees the player round the corner, everywhere else through the opening. */
const sees = (f: Fight, how: string): boolean => (how === 'round the corner') === (f.h.site.posts.length === 2)
/** He had set off when he fired, or shot from where he waited. */
const came = (f: Fight, how: string): boolean => (how === 'came' || how === ' come' ? f.first!.came > 0 : f.first!.came === 0)
/** Turned away from a flash, but further would have spared him more: past 101 degrees it makes no difference in either game. */
const half = (x: Got): boolean => x.angle > 51 && x.angle < 102
/** He had thrown, and none had gone off yet when he began to fire. */
const flew = (f: Fight): boolean => f.hisThrows > 0 && !f.his.some(x => x.t < f.burst)
const hid = (f: Fight): boolean => f.his.length > 0 && f.his.every(x => !x.white)
/** The player's bullets since he had him on his screen. */
const since = (f: Fight): { t: number; hit: boolean }[] => (f.view === null ? [] : f.shots.filter(x => x.t >= f.view! - 0.02))
const facing = (f: Fight): boolean => f.first!.off < 53 && f.first!.white <= 0.36
const during = (f: Fight, k: Man): { t: number; hit: boolean }[] => f.shots.filter(x => x.t > f.own!.t && x.t < f.own!.t + k.blind)
const wasBlind = (f: Fight, who: string, k: Man | undefined): boolean => !!f.own && !!k && f.men.every(x => x.blind > 0) && f.men.length === (who === 'He was' ? 1 : 2) && f.died!.t > f.own.t + k.blind - 0.02 && k.met !== null && k.met <= f.own.t + k.blind + 0.02
/** Only in CS2: there even someone who turned right round sees white for a second, in Valorant for a sixth of one. */
const WHITE = 'still white'
const CLAIMS: Claim[] = [
  ['went in without it', /^You went in without your flash, and (he was|they were) ready$/, (f, m) => !f.pressed && inside(f) && (m[1] === 'they were') === (f.men.length === 2)],
  ['still in the hand', /^(He|One of them) killed you before the flash had left your hand$/, f => f.pressed && f.threw === null],
  ['seen before the throw', /^(?:He|One of them) saw you (through the opening|round the corner) before you threw your flash$/, (f, m) => !f.pressed && outside(f) && sees(f, m[1])],
  ['went in too early', /^You went in before your flash went off$/, f => f.threw !== null && !f.own && inside(f)],
  ['seen while it flew', /^(He|One of them) saw you before your flash went off$/, f => f.threw !== null && !f.own && outside(f)],
  ['looked at his own', /^You looked at your own flash and were blind for (\d\.\d) s$/, (f, m, k) => !!f.own && f.own.angle < 53 && near(f.own.white, m[1]) && k!.met! < f.own.t + f.own.back],
  ['half turned from his own', /^You did not turn far enough from your own flash: blind for (\d\.\d) s$/, (f, m, k) => !!f.own && half(f.own) && near(f.own.white, m[1]) && k!.met! < f.own.t + f.own.back],
  ['he saw it coming', /^(?:He|One of them) saw your flash (\d\.\d) s before it went off, and dodged it$/, (f, m, _, p) => !!f.own && f.men.some(x => x.saw !== null && near(f.own!.t - x.saw, m[1]) && x.dodged && x.blind < whole(p) * 0.46)],
  ['out of his sight', /^Your flash went off where (he|one of them) could not see it$/, (f, m) => !!f.own && f.men.some(x => x.blind === 0) && (m[1] === 'he') === (f.men.length === 1)],
  ['came too late', /^You came (\d+\.\d) s after your flash: (he|they|one of them) could see again$/, (f, m, k) => !!f.own && f.men.every(x => x.blind > 0) && k!.met! > f.own.t + k!.blind - 0.02 && near(k!.met! - f.own.t, m[1]) && (m[2] === 'he') === (f.men.length === 1) && (m[2] !== 'they' || f.men.every(x => k!.met! > f.own!.t + x.blind - 0.02))],
  ['one of two', /^You killed one of them, but the other could see again$/, (f, _, k) => f.men.length === 2 && f.men.some(x => x.dead) && k!.blind > 0 && f.died!.t > f.own!.t + k!.blind],
  ['missed him blind', /^(He was|They were) blind, but you missed until (?:he|they) could see again$/, (f, m, k) => wasBlind(f, m[1], k) && during(f, k!).length > 0 && !during(f, k!).some(x => x.hit)],
  ['did not shoot him blind', /^(He was|They were) blind, but you did not shoot before (?:he|they) could see again$/, (f, m, k) => wasBlind(f, m[1], k) && !during(f, k!).length],
  ['did not finish him', /^(He was|They were) blind, but you did not finish (?:him|them) before (?:he|they) could see again$/, (f, m, k) => wasBlind(f, m[1], k) && during(f, k!).some(x => x.hit) && !f.men.some(x => x.dead)],
  ['never went in', /^Time ran out before you went in$/, f => !f.men.some(m => m.line) && f.near > 0.9 && !f.died],
  ['never went near', /^Time ran out before you went near him$/, f => f.h.kind === 'his' && !f.died && f.near > 7.4 && !f.hisThrows],
  ['never killed him', /^Time ran out before you killed (him|them)$/, (f, m) => f.men.some(x => !x.dead) && !f.died && (f.h.kind === 'his' ? f.near < 7.6 : f.men.some(x => x.line) || f.near < 1.7) && (m[1] === 'them') === (f.men.length === 2)],
  ['took cover and waited', /^You took cover from his flash, so he did not come, and time ran out$/, f => hid(f) && !f.died],
  ['took cover and went in', /^You took cover from his flash, then went in, and he was ready$/, f => hid(f) && inside(f)],
  ['took cover and was seen', /^You took cover from his flash, then he saw you (through the opening|round the corner)$/, (f, m) => hid(f) && outside(f) && sees(f, m[1])],
  ['seen before his throw', /^He saw you (through the opening|round the corner) before he threw his flash$/, (f, m) => f.hisThrows === 0 && outside(f) && sees(f, m[1])],
  ['seen while his flew', /^He saw you (through the opening|round the corner) before his flash went off$/, (f, m) => flew(f) && outside(f) && sees(f, m[1])],
  ['ran in before his throw', /^You went in before he threw his flash, and he was ready$/, f => f.hisThrows === 0 && inside(f)],
  ['ran in while his flew', /^You ran into him before his flash went off$/, f => flew(f) && inside(f)],
  ['turned back too soon', /^You turned back after his first flash and looked at the second$/, (f, _, __, p) => f.his.length === 2 && f.his[0].angle > 51 && f.his[0].white < whole(p) * 0.41 && f.his[1].angle < 53 && f.his[1].white > whole(p) * 0.4],
  ['looked at his', /^You looked at his flash: blind for (\d\.\d) s when he (came)$/, (f, m) => f.his.length > 0 && f.his[0].angle < 53 && near(f.his[0].white, m[1]) && f.first!.t < f.his[0].t + f.his[0].back + 0.31 && came(f, m[2])],
  ['looked at his and was shot from behind the wall', /^You looked at his flash: blind for (\d\.\d) s when he (shot)$/, (f, m) => f.his.length > 0 && f.his[0].angle < 53 && near(f.his[0].white, m[1]) && f.first!.t < f.his[0].t + f.his[0].back + 0.31 && came(f, m[2])],
  ['looked at his second', /^You looked at his second flash: blind for (\d\.\d) s when he (came|shot)$/, (f, m) => f.his.length === 2 && f.his[0].white < 0.1 && f.his[1].angle < 53 && near(f.his[1].white, m[1]) && came(f, m[2])],
  ['half turned from his', /^You did not turn far enough from his flash: blind for (\d\.\d) s$/, (f, m) => f.his.length > 0 && half(f.his[0]) && near(f.his[0].white, m[1])],
  ['half turned from his second', /^You did not turn far enough from his second flash: blind for (\d\.\d) s$/, (f, m, _, p) => f.his.length === 2 && f.his[0].white < whole(p) * 0.41 && half(f.his[1]) && near(f.his[1].white, m[1])],
  ['seen with his back turned', /^He saw you (through the opening|round the corner) while you were turned away$/, (f, m) => f.his.length > 0 && !hid(f) && f.first!.off > 51 && f.first!.came === 0 && outside(f) && sees(f, m[1])],
  [WHITE, /^Your screen was still white when he (came|shot)$/, (f, m) => f.his.length > 0 && f.first!.off < 53 && f.first!.white > 0.34 && came(f, m[1])],
  ['still turned away', /^You were still turned away when he (came|shot)$/, (f, m) => f.first!.off > 51 && !f.back && came(f, m[1])],
  ['turned away again', /^You were looking the other way when he (came|shot)$/, (f, m) => f.first!.off > 51 && f.back && came(f, m[1])],
  ['he shot first', /^You saw him( come), but he shot before you did$/, (f, m) => !since(f).length && facing(f) && came(f, m[1])],
  ['he shot first from behind the wall', /^You saw him(), but he shot before you did$/, (f, m) => !since(f).length && facing(f) && came(f, m[1])],
  ['reloading', /^You saw him( come|), but you were reloading$/, (f, m) => !since(f).length && facing(f) && f.died!.reloading && came(f, m[1])],
  ['no bullets', /^You saw him( come|), but your magazine was empty$/, (f, m) => !since(f).length && facing(f) && !f.died!.reloading && f.died!.ammo === 0 && came(f, m[1])],
  ['hit him only', /^You hit him, but he killed you first$/, f => since(f).some(x => x.hit) && !f.men[0].dead],
  ['missed him', /^You saw him( come|), but you missed and he killed you$/, (f, m) => since(f).length > 0 && !since(f).some(x => x.hit) && facing(f) && came(f, m[1])],
]

describe('flash', () => {
  fair(flash)
  feel(flash)

  for (const game of GAMES) {
    const p = PROFILES[game]

    it(`flash ${game}: every cross says in one plain sentence what really happened`, async () => {
      const found = new Map<string, number>(), wrong: string[] = []
      for (const [name, tiers, play] of SLIPS) for (const tier of tiers) for (let i = 0; i < 3; i++) {
        const { s } = await run(game, tier, 700 * tier + i * 23 + 5, play)
        expect(s.fights.length, name).toBe(12); expect([...s.bad], `${name}, tier ${tier}, seed ${i}`).toEqual([])
        for (const f of s.fights) {
          const at = `${name}, tier ${tier}, seed ${i}, fight ${f.h.rep + 1} (${f.h.kind}): ${f.why}`
          if (f.ok) { if (f.why || f.died || f.men.some(m => !m.dead)) wrong.push(`${at}: a tick for a fight that was not won`); continue }
          if (f.why.split(/\s+/).length > 15 || /[.!?]($|\s[A-Z])/.test(f.why)) wrong.push(`${at}: not one short sentence`)
          const hits = CLAIMS.map(([id, re, ok]) => ({ id, ok, m: re.exec(f.why) })).filter(x => x.m), [hit] = hits
          if (hits.length !== 1) { wrong.push(`${at}: ${hits.length} sentences known`); continue }
          if (!hit.ok(f, hit.m!, f.men.find(m => m.a.id === f.died?.by), p)) wrong.push(`${at}: not what happened, ${JSON.stringify({ ...f, h: undefined, men: f.men.map(m => ({ ...m, a: m.a.id })) })}`)
          found.set(hit.id, (found.get(hit.id) ?? 0) + 1)
        }
      }
      expect(wrong).toEqual([])
      expect(CLAIMS.map(c => c[0]).filter(id => !found.has(id) && (id !== WHITE || game === 'cs2')), `sentences that no mistake brought up; found ${JSON.stringify([...found])}`).toEqual([])
    })

    it(`flash ${game}: no way round the skill wins more than two fights in five`, async () => {
      // With that few of a kind four of six come together in one set out of five at most.
      const rows: string[] = [], bad: string[] = []
      for (const [name, way, tiers = [2, 3, 4, 5]] of ROUND) {
        const used = new Set<Fight>()
        let won = 0
        for (const tier of tiers) for (let i = 0; i < 16 / tiers.length; i++) { const { s } = await run(game, tier, 2600 * tier + i * 37, way(used)); won += s.fights.filter(f => used.has(f) && f.ok).length; for (const b of s.bad) bad.push(`${name}, tier ${tier}, seed ${i}: ${b}`) }
        rows.push(`${name}: ${won} of ${used.size}`)
        if (used.size < 20 || won / used.size > 0.4) bad.push(rows[rows.length - 1])
      }
      expect(bad, rows.join('; ')).toEqual([])
    })

    it(`flash ${game}: his flash gets to everyone who has come near, standing or crouched`, () => {
      const rng = new Rng(11), missed: string[] = []
      let n = 0
      for (const family of ['wall end', 'gate', 'bend'] as const) for (let seed = 1; seed <= 12; seed++) {
        const sites: Site[] = chain(family, 4, new Rng(seed * 31), p), w = new World(sites.flatMap(x => x.boxes)), sim = new Sim(p, seed)
        sim.reset(w.boxes, sites[0].start, sites[0].yaw)
        for (const [k, site] of sites.entries()) for (let i = 0; i < 40; i++) {
          const a = rng.range(-Math.PI, Math.PI), r = rng.range(1, 7.5), q = v3(site.gap.x + Math.cos(a) * r, 0, site.gap.z + Math.sin(a) * r)
          if (site.past(q) > -0.8 || !w.fits(q, p.radius, p.height) || !w.los({ ...q, y: p.eye }, { ...site.gap, y: p.eye })) continue
          sim.player.pos = { ...q }; sim.player.prev = { ...q }
          for (const h of site.hides) {
            const him = sim.spawn({ pos: h.at, look: h.look }), from = eyeOf(him, p), f: Flash = { id: 0, who: him.id, pos: { ...from }, prev: { ...from }, vel: aimToss(from, target(sim, him, site.gap, rng), p.flash), bornT: 0, popT: p.flash.fuse.hard, cut: Infinity, bounces: 0 }
            for (let t = 0; t < f.popT; t += TICK) fly(f, w, p.flash, t, TICK)
            sim.remove(him); n++
            if ([p.eye, p.crouchEye].some(y => !w.los({ ...q, y }, f.pos))) missed.push(`${family}, seed ${seed}, wall ${k + 1}, player ${r.toFixed(1)} m from the opening at ${q.x.toFixed(1)}, ${q.z.toFixed(1)}`)
          }
        }
      }
      expect(n).toBeGreaterThan(1000)
      expect(missed.length / n, `${missed.length} of ${n}: ${missed.slice(0, 5).join('; ')}`).toBeLessThan(0.01)
    })

    it(`flash ${game}: the time left is on screen whenever it counts, and the bar tells the truth`, async () => {
      let bars = 0
      for (const tier of TIERS) for (const play of [undefined, flash.rookie, { go: 'waits until it is surely safe' }, { toss: 'keeps it' }] as (Orders | undefined)[]) for (let i = 0; i < 3; i++) {
        const { s } = await run(game, tier, 300 * tier + i * 41, play)
        expect([...s.bad], `tier ${tier}, seed ${i}`).toEqual([])
        expect(s.widest, 'characters on the top clock').toBeLessThanOrEqual(42)
        for (const f of s.fights) {
          expect(f.top[0]).toBe(f.h.kind === 'mine' ? 'You have a flash. Time left' : f.h.his > 1 ? 'He has two flashes. Time left' : 'He has a flash. Time left')
          if (f.bar.length) { bars++; expect(f.bar).toEqual(['He is blind']) }
        }
      }
      expect(bars).toBeGreaterThan(40)
    })

    it(`flash ${game}: the card names the pass mark, the time limit and what is new at a tier`, () => {
      for (const tier of TIERS) {
        const card = flash.limit!(tier, p)!
        expect(card).toContain(`${LIMIT[tier - 1]} s for each fight`); expect(card).toContain('4 of 6 with your flash and 4 of 6 against his')
        expect(/two/i.test(card), `tier ${tier}: ${card}`).toBe(tier > 3)
        expect(/two flashes/.test(card), `tier ${tier}: ${card}`).toBe(tier === 5)
      }
      // At tier 4 there are always two of them.
      expect(flash.limit!(4, p)).toContain('Two hold the way through: kill both.')
    })

    it(`flash ${game}: the tutor is told the throw that works`, async () => {
      const far = new Set<number>(), up = new Set<number>()
      for (let i = 0; i < 8; i++) for (const { h } of (await run(game, 2, 40 + i)).s.fights) for (const { toss } of h.site.posts) { far.add(Math.round(-h.site.past(toss.at))); up.add(Math.round(toss.pitch / DEG)) }
      const range = (a: Set<number>): string => [...new Set([Math.min(...a), Math.max(...a)])].join(' to ')
      expect(flash.about).toMatch(new RegExp(game === 'cs2' ? `from ${range(far)} m before the wall, a soft toss just past that edge, ${range(up)} degrees up` : `in Valorant from ${range(far)} m, ${range(up)} degrees up`))
    })

    it(`flash ${game}: both kinds are needed, and the score says which one was short`, async () => {
      const seen = new Set<string>()
      for (const [tier, o] of [[2, { his: 'keeps looking' }], [3, { toss: 'keeps it' }], [5, { second: 'turns back after the first' }], [2, flash.rookie], [3, {}], [1, {}]] as [number, Orders][]) for (let i = 0; i < 8; i++) {
        const { s, result: r } = await run(game, tier, 5100 * tier + i * 13, o), won = (kind: string): number => s.fights.filter(f => f.h.kind === kind && f.ok).length
        const a = won('mine'), b = won('his'), at = `tier ${tier}, seed ${i}: ${r.score}, ${a} with and ${b} against`
        expect([s.fights.filter(f => f.h.kind === 'mine').length, s.fights.length], at).toEqual([6, 12])
        expect(r.pass, at).toBe(a >= 4 && b >= 4); expect(r.share, at).toBeCloseTo((a + b) / 12)
        const but = a < 4 && b < 4 ? ', 4 of each kind needed' : a < 4 ? `, only ${a} of 6 with your flash (4\u00a0needed)` : b < 4 ? `, only ${b} of 6 against his flash (4\u00a0needed)` : ''
        expect(r.score, at).toBe(`${a + b} of 12${but}`); seen.add(but.replace(/\d+/g, '#'))
        expect(r.facts[0]).toBe(`Won ${a} of 6 fights with the player's flash and ${b} of 6 against the enemy's flash. 4 of each are needed.`)
      }
      expect(seen.size).toBe(4)
    })
    it(`flash ${game} tier 5: turning back after the first of his two flashes fails the set`, async () => {
      let pass = 0
      for (let i = 0; i < 20; i++) if ((await run(game, 5, 5001 + i * 17, { second: 'turns back after the first' })).result.pass) pass++
      expect(pass / 20).toBeLessThanOrEqual(0.2)
    })

    it(`flash ${game}: the facts agree with the fights`, async () => {
      for (const [tier, o] of [[1, {}], [2, flash.rookie], [3, { go: 'waits until it is surely safe' }], [3, { toss: 'keeps it' }], [4, {}], [5, { second: 'turns back after the first' }], [5, { his: 'keeps looking' }]] as [number, Orders][]) for (let i = 0; i < 4; i++) {
        const { s, result: r } = await run(game, tier, 90 * tier + i * 7, o), text = r.facts.join('\n'), mine = s.fights.filter(f => f.h.kind === 'mine'), his = s.fights.filter(f => f.h.kind === 'his')
        expect(r.facts.length, text).toBeLessThanOrEqual(6); expect(s.moments.length).toBeLessThanOrEqual(3)
        const popped = mine.filter(f => f.own), m = /Blinded an enemy: (\d)\. Seen coming and avoided: (\d)\. Out of his sight or at the edge of it: (\d)\./.exec(text)
        expect(!!m, text).toBe(popped.length > 0)
        if (m) { expect(+m[1] + +m[2] + +m[3], text).toBe(popped.length); expect(+m[1], text).toBe(popped.filter(f => f.men.some(x => x.blind > whole(p) * 0.45)).length) }
        const bad = (g: Got | null | undefined): boolean => !!g && g.white > whole(p) * 0.4
        const caught = /enemy's flash blinded the player: (\d) of 6.*?(?:\(in (\d) only the second of two\))?\. In which the player's own flash did: (\d) of 6/.exec(text)!
        expect(+caught[1], text).toBe(his.filter(f => f.his.some(bad)).length); expect(+(caught[2] ?? 0), text).toBe(his.filter(f => bad(f.his[1]) && !bad(f.his[0])).length); expect(+caught[3], text).toBe(mine.filter(f => bad(f.own)).length)
        const early = /over before it went off: (\d), before the player threw it: (\d)/.exec(text), before = mine.filter(f => !f.own && !/^Time ran out/.test(f.why))
        expect(+(early?.[1] ?? 0), text).toBe(before.length); expect(+(early?.[2] ?? 0), text).toBe(before.filter(f => f.threw === null).length)
        expect(/ s ran out in (\d+) of 12/.exec(text)?.[1] ?? '0', text).toBe(String(s.fights.filter(f => /^Time ran out/.test(f.why)).length))
      }
    })

    it(`flash ${game}: whoever does nothing still gets to the end`, async () => {
      for (const tier of TIERS) {
        const { s, result } = await run(game, tier, 40 + tier, () => () => {})
        expect(s.reps, `tier ${tier}`).toEqual(Array(12).fill(false)); expect(result.pass).toBe(false)
        expect(s.whys.every(w => w.length > 0)).toBe(true); expect([...s.bad]).toEqual([])
        expect(s.sim.time, `tier ${tier}: seconds`).toBeLessThan(400)
      }
    })

    it(`flash ${game}: the kinds are mixed, the calls are true and a winner walks on by himself`, async () => {
      const calls = new Set<string>()
      for (let i = 0; i < 25; i++) {
        const tier = (i % 5) + 1, { s } = await run(game, tier, 6000 + i * 29), kinds = s.fights.map(f => f.h.kind)
        expect(kinds.some((k, j) => k === kinds[j + 1] && k === kinds[j + 2]), kinds.join(' ')).toBe(false)
        // Maps change after fights 4 and 8. Nothing else moves a player who is alive.
        expect(s.moved, `seed ${i}`).toBe(0)
        for (const f of s.fights) {
          const { site, post } = f.h, at = `seed ${i}, fight ${f.h.rep + 1}: ${f.call}`
          expect(f.men.length, at).toBe(/^Two/.test(f.call) ? 2 : 1)
          if (!post) { expect(f.call, at).toBe(f.h.his > 1 ? 'He has two flashes' : 'He has a flash'); continue }
          calls.add(post.call); expect(f.call, at).toBe(`${f.men.length > 1 ? 'Two of them,' : 'He is'} ${post.call}`)
          // Metres to the right and past the wall, for someone who comes to it.
          const right = (q: V3): number => (q.x - site.gap.x) * Math.cos(site.yaw) - (q.z - site.gap.z) * Math.sin(site.yaw)
          for (const m of f.men) {
            const u = right(m.at), v = site.past(m.at)
            expect(v, at).toBeGreaterThan(0.4)
            if (/left/.test(post.call)) expect(u, at).toBeLessThan(-2)
            if (/right/.test(post.call)) expect(u, at).toBeGreaterThan(2)
            if (/^far/.test(post.call)) expect(v, at).toBeGreaterThan(6)
            if (/^on the/.test(post.call)) expect(v, at).toBeLessThan(6.8)
          }
        }
      }
      expect(calls.size).toBe(9)
    })

    it(`flash ${game}: there is a throw that works for every fight with the player's flash, also when the aim is off`, async () => {
      // On the drawing board: every wall of every kind has one, against one and against two.
      for (const family of ['wall end', 'gate', 'bend'] as const) for (let seed = 1; seed <= 60; seed++) {
        const sites = chain(family, 4, new Rng(seed), p), w = new World(sites.flatMap(x => x.boxes))
        for (const [k, site] of sites.entries()) for (const two of [false, true]) expect(site.posts.some(q => works(w, q, two, p)), `${family}, seed ${seed}, wall ${k + 1}, two ${two}`).toBe(true)
      }
      // In the sets themselves: the scripted player throws up to 5 degrees off, to every side in turn.
      let thrown = 0, blind = 0
      for (const tier of TIERS) for (let i = 0; i < 8; i++) {
        const { s } = await run(game, tier, 8000 * tier + i * 11, but(x => {
          const t = x.h.post?.toss as (Post['toss'] & { off?: boolean }) | undefined
          if (t && !t.off) { t.off = true; const [y, up] = [[5, 0], [-5, 0], [0, 5], [0, -5], [3.5, 3.5], [-3.5, -3.5]][x.h.rep % 6]; t.yaw += y * DEG; t.pitch += up * DEG }
          return false
        }))
        for (const f of s.fights) if (f.own) { thrown++; if (f.men.every(m => m.blind > whole(p) * 0.45)) blind++ }
      }
      expect(thrown).toBeGreaterThan(200); expect(blind / thrown, `${blind} of ${thrown} blinded everyone there`).toBeGreaterThan(0.95)
    })

    it(`flash ${game}: his flash can be seen coming, and its place is in front of the player`, async () => {
      const angles: number[] = [], white: number[] = []
      let calm = 0
      for (let i = 0; i < 12; i++) {
        const { s } = await run(game, 1 + (i % 5), 400 + i * 19, { his: 'keeps looking' })
        for (const f of s.fights) if (f.h.kind === 'his' && f.his.length) { angles.push(f.his[0].angle); white.push(f.his[0].white) }
        // After a cross there is time to read why before the next one leaves his hand.
        for (const [k, f] of s.fights.entries()) if (k && !s.fights[k - 1].ok && f.hisAt !== null) { calm++; expect(f.hisAt - f.start, `tier ${1 + (i % 5)}, fight ${k + 1}`).toBeGreaterThan(2.1) }
      }
      expect(calm).toBeGreaterThan(15)
      expect(angles.length).toBeGreaterThan(60)
      expect(angles.filter(a => a < 45).length / angles.length).toBeGreaterThan(0.95)
      expect(white.filter(w => w > whole(p)).length / white.length).toBeGreaterThan(0.95)
    })
  }
})

it('flash: a set takes 45 to 85 seconds when it is played well', async () => {
  for (const game of GAMES) for (const tier of TIERS) for (const seed of [77, 78]) {
    const { seconds } = await playHeadless(flash, game, tier, 10 * seed + tier), at = `${game} tier ${tier}, seed ${seed}`
    expect(seconds, at).toBeGreaterThan(45); expect(seconds, at).toBeLessThan(85)
  }
})

it('flash: whoever comes for the player walks round the walls, wherever the player has gone', () => {
  for (const game of GAMES) for (const family of ['wall end', 'gate', 'bend'] as const) for (let m = 0; m < 6; m++) {
    const p = PROFILES[game], rng = new Rng(700 + 31 * m), sites = chain(family, 4, rng, p), w = new World(sites.flatMap(s => s.boxes))
    const solid = w.boxes.filter(q => isSolid(q) && q.min.y < 1 && q.max.y > 0.5)
    /** Somewhere to stand, in view of a place that is on the way. */
    const spot = (): V3 => {
      for (;;) {
        const s = rng.pick(sites), from = rng.pick([s.gap, s.start]), q = v3(from.x + rng.range(-9, 9), 0, from.z + rng.range(-9, 9))
        if (w.fits(q, p.radius, p.height) && w.los({ ...from, y: 0.6 }, { ...q, y: 0.6 })) return q
      }
    }
    for (let i = 0; i < 200; i++) {
      const a = spot(), b = spot()
      let at = a, into = ''
      for (const to of walk(w, a, b, 0.27)) {
        const n = Math.max(1, Math.ceil(dist2d(at, to) / 0.05))
        for (let k = 0; k <= n && !into; k++) {
          const x = at.x + (to.x - at.x) * k / n, z = at.z + (to.z - at.z) * k / n
          if (solid.some(q => x > q.min.x + 0.02 && x < q.max.x - 0.02 && z > q.min.z + 0.02 && z < q.max.z - 0.02)) into = `${x.toFixed(1)}, ${z.toFixed(1)}`
        }
        at = to
      }
      expect(into, `${game} ${family} map ${m}: on the way from ${a.x.toFixed(1)}, ${a.z.toFixed(1)} to ${b.x.toFixed(1)}, ${b.z.toFixed(1)} he is inside a wall or a crate at`).toBe('')
    }
  }
})
