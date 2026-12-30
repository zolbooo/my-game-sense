import type { Actor, Waypoint } from '../core/actor'
import { brainFor } from '../core/actor'
import { aimError, eyeOf, headOf, makeBody, sight, speed2d } from '../core/body'
import type { GameProfile } from '../core/profile'
import { beepGap, runTime } from '../core/profile'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { dist2d, v3, wrap, yawTo } from '../core/vec'
import type { Box, Material } from '../core/world'
import { World, span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import { NOTICE, noticed } from '../stage/looked'
import type { Pilot, SetDef, Stage } from '../stage/types'

// The planted bomb ----------------------------------------------------------------------------------------------------

/** Everyone has a kit in CS2. In Valorant a defuse takes the full time, and the half is kept. */
const needOf = (g: GameProfile): number => (g.id === 'cs2' ? g.defuseShort : g.defuseTime)

class Planted {
  /** Seconds of defusing done. */
  done = 0
  on: 'player' | 'bot' | null = null
  since = 0
  over: 'boom' | 'defused' | null = null
  /** Every time the player started, with what the clock said. */
  tries: { left: number; need: number; dur: number }[] = []
  private t: number
  private beepAt = 0
  private jam = 0
  private shots: number

  constructor(private s: Stage, readonly pos: V3, public left: number, readonly full = needOf(s.game)) {
    this.t = s.sim.time; this.shots = s.sim.tele.shots.length
  }
  /** Seconds of defusing still to do. */
  get need(): number { return this.full - this.done }

  start(who: 'player' | 'bot'): void {
    if (this.on || this.over) return
    this.on = who; this.since = this.s.sim.time
    if (who === 'player') this.tries.push({ left: this.left, need: this.need, dur: 0 })
    this.s.sim.emit({ type: 'cue', name: 'defuse', pos: this.pos })
  }
  stop(): void {
    if (!this.on) return
    this.on = null
    const half = this.s.game.defuseShort
    this.done = this.s.game.id === 'val' && this.done >= half ? half : 0
    this.s.sim.emit({ type: 'cue', name: 'defuseStop', pos: this.pos })
  }
  /** Call every tick. `playerMay`: the player is the one who defuses in this situation. */
  tick(playerMay: boolean): void {
    const { sim, game } = this.s, dt = sim.time - this.t
    this.t = sim.time
    if (dt <= 0 || this.over) return
    if (playerMay) {
      const p = sim.player
      if (sim.tele.shots.length > this.shots) { this.shots = sim.tele.shots.length; this.jam = sim.time + 0.3 }
      const can = p.alive && sim.input.use && p.ground && sim.speedFrac < 0.3 && dist2d(p.pos, this.pos) < 1.6 && sim.time >= this.jam
      if (can) this.start('player'); else if (this.on === 'player') this.stop()
    }
    this.left -= dt
    if (this.on) {
      this.done += dt
      if (this.on === 'player') this.tries[this.tries.length - 1].dur += dt
      if (this.done >= this.full) this.over = 'defused'
    }
    if (this.left <= 0 && !this.over) { this.over = 'boom'; sim.emit({ type: 'cue', name: 'boom', pos: this.pos }) }
    if (sim.time >= this.beepAt && !this.over) { this.beepAt = sim.time + beepGap(game, this.left); sim.emit({ type: 'cue', name: 'beep', pos: this.pos }) }
    this.s.bomb(this.over ? null : { pos: this.pos, left: this.left, defuse: this.on ? this.done / this.full : null })
  }
}
const say = (s: Stage, text: string): void => s.sim.emit({ type: 'cue', name: 'voice', pos: { ...s.sim.player.pos }, text })

// Maps ----------------------------------------------------------------------------------------------------------------

type P = readonly [number, number]
type Rect = readonly [number, number, number, number]
type Place = (u: number, v: number) => P
const CELL = 0.5, HULL = 0.42, TALL = 3.2
const at3 = (p: P, y = 0): V3 => v3(p[0], y, p[1])
const flat = (p: V3): P => [p.x, p.z]
const far = (a: P, b: P): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const length = (ps: P[]): number => ps.slice(1).reduce((a, p, i) => a + far(p, ps[i]), 0)
const toWay = (ps: P[]): Waypoint[] => ps.map(p => ({ x: p[0], z: p[1] }))

/** Floor areas on a half-metre grid. Walls grow around them, and routes are found on them. */
class Plan {
  readonly boxes: Box[]
  /** Middles of the cells a person fits in. */
  readonly cells: P[] = []
  private readonly fat: World
  private readonly index = new Map<number, number>()

  constructor(floors: Rect[], inside: Box[]) {
    const floor = new Set<number>(), wall = new Set<number>()
    for (const [a, b, c, d] of floors) for (let i = Math.min(a, c) / CELL; i < Math.max(a, c) / CELL; i++) for (let k = Math.min(b, d) / CELL; k < Math.max(b, d) / CELL; k++) floor.add(this.key(i, k))
    for (const f of floor) for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) if (!floor.has(f + di * 1000 + dk)) wall.add(f + di * 1000 + dk)
    // As few boxes as possible: each takes the block that covers most wall and no floor, solid ground outside included. Every ray is tested against all of them.
    const boxes: Box[] = [], left = new Set(wall), used = new Set<number>()
    const xs = floors.flatMap(f => [f[0], f[2]]), zs = floors.flatMap(f => [f[1], f[3]]), lo = this.key(Math.min(...xs) / CELL - 1, Math.min(...zs) / CELL - 1), hi = this.key(Math.max(...xs) / CELL, Math.max(...zs) / CELL)
    const open = (c: number): boolean => !floor.has(c) && !used.has(c) && c >= lo && c <= hi && c % 1000 >= lo % 1000 && c % 1000 <= hi % 1000
    while (left.size) {
      let best = { n: 0, f: 0, w: 0, h: 0 }
      for (const f of left) for (const down of [false, true]) {
        const [along, across] = down ? [1000, 1] : [1, 1000]
        let w = 0, h = 1, n = 0
        while (open(f + w * along)) if (left.has(f + w++ * along)) n++
        for (let ok = true; ok; ok ? h++ : 0) { let more = 0; for (let j = 0; j < w && ok; j++) { const c = f + h * across + j * along; ok = open(c); if (left.has(c)) more++ } if (ok) n += more }
        if (n > best.n) best = down ? { n, f, w: h, h: w } : { n, f, w, h }
      }
      for (let i = 0; i < best.h; i++) for (let j = 0; j < best.w; j++) { left.delete(best.f + i * 1000 + j); used.add(best.f + i * 1000 + j) }
      const x = (Math.floor(best.f / 1000) - 200) * CELL, z = ((best.f % 1000) - 500) * CELL
      boxes.push(span(x, z, x + best.h * CELL, z + best.w * CELL, TALL))
    }
    this.boxes = [...boxes, ...inside]
    this.fat = new World(this.boxes.map(b => ({ ...b, min: v3(b.min.x - HULL, b.min.y, b.min.z - HULL), max: v3(b.max.x + HULL, b.max.y, b.max.z + HULL) })))
    for (const f of floor) {
      const p: P = [(Math.floor(f / 1000) - 200 + 0.5) * CELL, ((f % 1000) - 500 + 0.5) * CELL]
      if (this.free(p)) { this.index.set(f, this.cells.length); this.cells.push(p) }
    }
  }
  private key(i: number, k: number): number { return (i + 200) * 1000 + k + 500 }
  free(p: P): boolean { return !this.fat.boxes.some(b => p[0] > b.min.x && p[0] < b.max.x && p[1] > b.min.z && p[1] < b.max.z) }
  /** A person can walk straight from a to b. */
  private straight(a: P, b: P): boolean {
    const l = far(a, b)
    return l < 1e-6 || this.fat.raycast(at3(a, 0.5), v3((b[0] - a[0]) / l, 0, (b[1] - a[1]) / l), l, () => true, false) === null
  }
  nearest(p: P, ok: (c: P) => boolean = () => true): P | null {
    let best: P | null = null, most = Infinity
    for (const c of this.cells) { const d = far(c, p); if (d < most && ok(c)) { best = c; most = d } }
    return best
  }
  /** A short walk from a to b, both ends included. */
  road(a: P, b: P): P[] {
    if (this.straight(a, b)) return [a, b]
    const id = (p: P): number => this.index.get(this.key(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL)))!
    const from = id(this.nearest(a)!), to = id(this.nearest(b)!), cost = new Map([[from, 0]]), prev = new Map<number, number>(), queue: number[][] = [[from]]
    // Steps cost 2 and diagonals 3, so buckets by cost are enough.
    for (let c = 0; c < queue.length && !prev.has(to) && from !== to; c++) for (const n of queue[c] ?? []) {
      if (cost.get(n)! < c) continue
      const [x, z] = this.cells[n]
      for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) {
        const o = this.index.get(this.key(Math.floor(x / CELL) + i, Math.floor(z / CELL) + k)), next = c + (i && k ? 3 : 2)
        if (o === undefined || o === n || (cost.get(o) ?? Infinity) <= next) continue
        cost.set(o, next); prev.set(o, n); (queue[next] ??= []).push(o)
      }
    }
    const back: P[] = [b]
    for (let n: number | undefined = to; n !== undefined; n = prev.get(n)) back.push(this.cells[n])
    const way = [...back, a].reverse(), out: P[] = [a]
    for (let i = 0; i < way.length - 1;) {
      let k = way.length - 1
      while (k > i + 1 && !this.straight(way[i], way[k])) k--
      out.push(way[k]); i = k
    }
    return out
  }
}

interface Shape {
  name: string
  /** The room itself. */
  floor: Rect[]
  /** Middle of the door that leads in from the front wall, at v = 0. */
  entry: number
  /** Ways in for the others: the opening, the hall behind it, and where they start, round the bend. */
  doors: { hall: Rect[]; at: P; start: P }[]
  inside: { r: Rect; h: number; mat: Material }[]
  bombs: Rect[]
}
const wall = (...r: Rect): Shape['inside'][number] => ({ r, h: TALL, mat: 'wall' })
/** Metres: u across, v away from the front wall. */
const SHAPES: Shape[] = [
  {
    name: 'court', entry: -4.25, floor: [[-8, 0, 8, 13]],
    doors: [
      { hall: [[-8.5, 8, -8, 10.5], [-11, 8, -8.5, 15.5]], at: [-8, 9.25], start: [-9.75, 14.5] },
      { hall: [[8, 3, 8.5, 5.5], [8.5, 3, 11, 10]], at: [8, 4.25], start: [9.75, 9] },
    ],
    inside: [wall(-3.5, 9, 0.5, 9.5), wall(-3.5, 9.5, -3, 11.5), wall(0, 9.5, 0.5, 11.5), wall(1, 3.5, 5, 4), wall(1, 1.5, 1.5, 3.5), wall(4.5, 1.5, 5, 3.5)],
    bombs: [[-5, 4, 6.5, 8.5]],
  },
  {
    name: 'lane', entry: 2.25, floor: [[-5, 0, 5, 18]],
    doors: [
      { hall: [[-5.5, 5, -5, 7.5], [-8, 0.5, -5.5, 7.5]], at: [-5, 6.25], start: [-6.75, 1.5] },
      { hall: [[5, 12, 5.5, 14.5], [5.5, 7, 8, 14.5]], at: [5, 13.25], start: [6.75, 8] },
    ],
    inside: [
      wall(2.5, 5.5, 5, 6), wall(2.5, 8.5, 5, 9), wall(2.5, 6, 3, 7), wall(-5, 11.5, -2.5, 12), wall(-5, 14.5, -2.5, 15), wall(-3, 13.5, -2.5, 14.5), wall(0.5, 6.2, 1, 9), wall(-1, 11.5, -0.5, 14.3),
    ],
    bombs: [[-3.5, 3.5, 2, 14.5]],
  },
  {
    name: 'bend', entry: -5.25, floor: [[-8, 0, 2, 9], [-2, 9, 8, 16]],
    doors: [
      { hall: [[8, 10.5, 8.5, 13], [8.5, 5.5, 11, 13]], at: [8, 11.75], start: [9.75, 6.5] },
      { hall: [[-1.5, 16, 1, 16.5], [-1.5, 16.5, 6.5, 19]], at: [-0.25, 16], start: [5.5, 17.75] },
    ],
    inside: [wall(-1, 3, 2, 3.5), wall(-1, 0, -0.5, 1.5), wall(4, 13, 8, 13.5), wall(4, 13.5, 4.5, 14.8), wall(-4.5, 4.5, -4, 7.5)],
    bombs: [[-7, 3, 1, 8.5], [-1.5, 9, 6, 13]],
  },
]

interface Room { name: string; door: P; /** Just outside the front door. */ step: P; sides: { at: P; start: P }[]; cells: P[]; bombs: P[]; /** Close corners on either side of the front door. */ corners: [P, P]; has: (p: P) => boolean }
const turn = (f: Place, [a, b, c, d]: Rect): Rect => { const p = f(a, b), q = f(c, d); return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])] }
const floors = (h: Shape, f: Place): Rect[] => [...h.floor, ...h.doors.flatMap(d => d.hall)].map(r => turn(f, r))
const blocks = (h: Shape, f: Place): Box[] => h.inside.map(b => { const [x0, z0, x1, z1] = turn(f, b.r); return span(x0, z0, x1, z1, b.h, b.mat) })
const roomOf = (h: Shape, f: Place, plan: Plan): Room => {
  const within = (rs: Rect[]) => (p: P): boolean => rs.some(r => p[0] > r[0] && p[0] < r[2] && p[1] > r[1] && p[1] < r[3])
  const has = within(h.floor.map(r => turn(f, r))), zone = within(h.bombs.map(r => turn(f, r))), cells = plan.cells.filter(has)
  return {
    name: h.name, door: f(h.entry, 0.2), step: f(h.entry, -1), sides: h.doors.map(d => ({ at: f(...d.at), start: f(...d.start) })), cells, has,
    bombs: cells.filter(c => zone(c) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => plan.free([c[0] + x * 0.8, c[1] + z * 0.8]))),
    corners: [f(h.entry - 2.1, 1.3), f(h.entry + 2.1, 1.3)],
  }
}

/** Two rooms with a corridor between their front doors. */
interface Pair { plan: Plan; rooms: [Room, Room]; name: string }
function pairOf(a: Shape, b: Shape, m: 1 | -1): Pair {
  // The two doors never face each other.
  const k = Math.sign(a.entry) === Math.sign(b.entry) ? -1 : 1
  const fa: Place = (u, v) => [m * u, 2 + v], fb: Place = (u, v) => [m * k * u, -2 - v]
  const gap = (f: Place, e: number): Rect => turn(f, [e - 1.25, -0.5, e + 1.25, 0]), x = [fa(a.entry, 0)[0], fb(b.entry, 0)[0]]
  const plan = new Plan([...floors(a, fa), ...floors(b, fb), gap(fa, a.entry), gap(fb, b.entry), [Math.min(...x) - 2.25, -1.5, Math.max(...x) + 2.25, 1.5]], [...blocks(a, fa), ...blocks(b, fb)])
  return { plan, rooms: [roomOf(a, fa, plan), roomOf(b, fb, plan)], name: `${a.name} and ${b.name}` }
}

/** A cell out of sight of the bomb and of every way to it, close to a place that sees the bomb. */
function cover(plan: Plan, world: World, room: Room, bomb: V3, from: P): { post: P; seen: number } {
  const lanes = [room.step, ...room.sides.map(d => d.start)].flatMap(p => {
    const way = plan.road(p, flat(bomb)), out: V3[] = [at3(flat(bomb), 1.3)]
    for (let i = 1; i < way.length; i++) for (let k = 0, n = Math.ceil(far(way[i], way[i - 1]) / 1.8); k < n; k++) {
      const q: P = [way[i][0] + ((way[i - 1][0] - way[i][0]) * k) / n, way[i][1] + ((way[i - 1][1] - way[i][1]) * k) / n]
      if (room.has(q)) out.push(at3(q, 1.3))
    }
    return out
  })
  const open = room.cells.filter((_, i) => i % 5 === 0).filter(c => world.los(at3(c, 1.3), at3(flat(bomb), 1.3)))
  let post = from, seen = Infinity, best = Infinity
  for (const [i, c] of room.cells.entries()) {
    if (i % 2 || far(c, from) > 11) continue
    const near = open.reduce((a, o) => Math.min(a, far(o, c)), 9), base = far(c, from) * 0.25 + near * 0.7
    if (base >= best) continue
    let n = 0
    for (const q of lanes) if (world.los(at3(c, 1.3), q) && base + ++n * 1.2 >= best) break
    if (base + n * 1.2 < best) { best = base + n * 1.2; post = c; seen = n }
  }
  return { post, seen }
}

// Playing one situation -----------------------------------------------------------------------------------------------

/** Situations in a set, half in each role, right decisions needed in each half, and rounds that have to be won: right decisions alone never fire a shot. */
const REPS = 8, EACH = 3, WINS = 3, BLOCK = 4
type HoldKind = 'real' | 'fake' | 'late'
type GoKind = 'slack' | 'tight' | 'save'
interface Tier { /** 'any' is real or late. */ hold: (HoldKind | 'any')[]; go: GoKind[]; level: number; two: boolean; slack: number; tight: number }
const TIERS: Tier[] = [
  { hold: ['real', 'real', 'real', 'real'], go: ['slack', 'slack', 'slack', 'slack'], level: 0, two: false, slack: 6, tight: 2 },
  { hold: ['fake', 'fake', 'fake', 'real'], go: ['slack', 'slack', 'slack', 'tight'], level: 1, two: false, slack: 5.5, tight: 1.8 },
  { hold: ['fake', 'fake', 'fake', 'any'], go: ['slack', 'slack', 'slack', 'tight'], level: 2, two: false, slack: 5.5, tight: 1.6 },
  { hold: ['fake', 'fake', 'fake', 'any'], go: ['slack', 'slack', 'slack', 'tight'], level: 2, two: true, slack: 6, tight: 1.5 },
  { hold: ['fake', 'fake', 'fake', 'any'], go: ['slack', 'slack', 'tight', 'save'], level: 3, two: true, slack: 6, tight: 1.5 },
]
/** Seconds to spare from which there is time for the corners. The rounds have over 5 or about 2. */
const ROOMY = 4
/** Seconds on the clock from which the corners have to be looked at before a defuse. The player reads it off the clock. */
const roomy = (g: GameProfile): number => needOf(g) + ROOMY
/** Every fake is shorter than this many seconds, as the card says. */
const FAKE = 1
/** Degrees from his head within which a bullet is meant for him. */
const MEANT = 10
/** Share of the player that has to show before he counts as in view. */
const SHOWING = 0.12
/** Seconds between looks at who sees whom. */
const LOOK = 1 / 24

/** What the player sees, hears and was told. The pilot reads nothing else. */
interface Heard {
  rep: number
  role: 'hold' | 'defuse'
  /** Seconds on the clock when the situation began, and when that was. */
  left: number
  t0: number
  need: number
  bomb: V3
  /** The defuse sound: since when, or null. */
  defuse: number | null
  /** Last loud step of each person heard, when, and the one before it. */
  steps: Map<number, { pos: V3; t: number; was: V3 }>
  plan: Plan
  /** The room with the bomb, and the one the player started in. */
  room: Room
  home: Room
}
interface Book {
  /** Holding. */
  met: number; tapped: number; taps: number; late: number; lateOut: number; answers: number[]; silent: number; both: number[]
  /** Defusing. */
  spare: number[]; overdue: number; roomy: number; unseen: number; letGo: number; exposed: number[]; saves: number; saved: number; none: number
  sound: boolean[]; timing: boolean[]; won: number
  /** Where people have stood, so that the next one stands elsewhere. */
  spots: P[]
}
interface Rep { why: string; won: boolean; men: Actor[] }

const shows = (sim: Sim, from: V3): boolean => sight(sim.world, from, sim.player, sim.profile).share > SHOWING
const facing = (sim: Sim, p: V3): number => { const v = sim.viewAngles(); return Math.abs(aimError(sim.eye(1), v.yaw, v.pitch, p).yaw) }
const inView = (sim: Sim, a: Actor): boolean => sight(sim.world, sim.eye(1), a, sim.profile).share > SHOWING
const listen = (sim: Sim, h: Heard): (() => void) => sim.on(e => {
  if (e.type === 'step' && e.who !== 0) h.steps.set(e.who, { pos: e.pos, t: sim.time, was: h.steps.get(e.who)?.pos ?? e.pos })
  if (e.type === 'cue' && e.name === 'defuse') h.defuse = sim.time
  if (e.type === 'cue' && e.name === 'defuseStop') h.defuse = null
})
/** Calls back for every bullet between the player and one of `men`: true if the player shot at him, false if he shot. */
const bullets = (sim: Sim, men: () => Actor[], fn: (his: Actor, mine: boolean) => void): (() => void) => sim.on(e => {
  if (e.type !== 'shot') return
  const near = e.who === 0 ? sim.nearestVisible() : null, a = e.who === 0 ? (near && near.err.total < MEANT ? near.actor : undefined) : men().find(m => m.id === e.who)
  if (a) fn(a, e.who === 0)
})
/** Of a handful of random places, the one farthest from everywhere someone has stood. The last one counts most. */
const fresh = (rng: Rng, spots: P[], from: P[]): P => {
  const room = (p: P): number => Math.min(5, ...spots.map((q, i) => far(p, q) * (i > spots.length - 3 ? 0.5 : 1)))
  const best = Array.from({ length: 10 }, () => rng.pick(from)).reduce((x, y) => (room(y) > room(x) ? y : x))
  spots.push(best)
  return best
}
/** Bots who are busy defusing look at their hands. They still notice someone, later. */
const busy = (level: number): Actor['brain'] => { const b = brainFor(level, { fov: 75 }); return { ...b, react: b.react * 1.2 } }
/** Bots who tapped and now wait for whoever comes. */
const ready = (level: number): Actor['brain'] => { const b = brainFor(level, { fov: 75 }); return { ...b, react: Math.max(230, b.react * 0.6), error: b.error * 0.7, headBias: b.headBias + 0.2 } }

/**
 * Holding is right when no fight starts before the real defuse while the player is where the bomb can be seen, or outside
 * the room, and when he shoots at the defuser during the real one. Being found where he hides is a duel like any other.
 */
async function hold(s: Stage, plan: Plan, room: Room, kind: HoldKind, T: Tier, i: number, b: Book): Promise<Rep> {
  const { sim, rng, game } = s, p = sim.player, start = flat(p.pos)
  // The player starts in the open, so that he has to move to hide.
  const open = room.bombs.filter(c => far(c, start) > 1.5 && sim.world.los(at3(c, 1.3), at3(start, 1.3)))
  const at = fresh(rng, b.spots, open.length > 5 ? open : room.bombs), bomb = at3(at), need = needOf(game)
  const unseen = (q: P): boolean => !shows(sim, v3(q[0], game.eye, q[1]))
  const ways = rng.shuffle([...room.sides, { at: room.door, start: room.step }].filter(d => unseen(d.start)))
  if (!ways.length) ways.push(room.sides[0])
  const from = ways[0].start, path = plan.road(from, at), l = path.length - 1, reach = far(path[l - 1], at)
  // He kneels on his own side of the bomb.
  path[l] = [at[0] + ((path[l - 1][0] - at[0]) / reach) * 0.6, at[1] + ((path[l - 1][1] - at[1]) / reach) * 0.6]
  // Too late for a real one, he only fakes. A fake is a fake: it stops within a second in every round.
  const taps = kind === 'late' ? 3 : kind === 'fake' ? (T.level >= 2 && rng.chance(0.3) ? 2 : 1) : 0
  const tap = Array.from({ length: taps }, () => ({ on: rng.range(0.45, 0.85) * FAKE, watch: kind === 'late' ? rng.range(1, 1.5) : rng.range(1.3, 2) }))
  // Time to find cover before he is in the room.
  const run = runTime(game, length(path)), delay = Math.max(0.3, rng.range(2.5, 3.1) - runTime(game, far(from, ways[0].at)))
  const left = delay + run + (kind === 'late' ? need - rng.range(1.6, 2.6) : tap.reduce((a, t) => a + t.on + t.watch, 0) + need + rng.range(1.2, 2.8))
  const D = sim.spawn({ pos: at3(from), look: at3(path[1]), path: toWay(path.slice(1)), delay, hidden: true, brain: brainFor(T.level, { fov: 60 }), name: 'defuser' })
  let C: Actor | null = null
  const views = room.cells.filter(c => { const d = far(c, at); return d > 3.5 && d < 8 && far(c, start) > 3 && sim.world.los(at3(c, 1.3), at3(at, 1.3)) })
  if (T.two && ways.length > 1 && views.length) {
    // He covers the bomb from a distance, off to one side.
    const watch = fresh(rng, b.spots, views)
    C = sim.spawn({ pos: at3(ways[1].start), look: at3(room.door), delay: delay + rng.range(0.2, 0.9), path: toWay(plan.road(ways[1].start, watch).slice(1)), hidden: true, brain: brainFor(T.level, { fov: 60 }), name: 'cover' })
    C.path[C.path.length - 1].look = at3(at, game.eye)
  }
  const men = C ? [D, C] : [D], plant = new Planted(s, bomb, left)
  const h: Heard = { rep: i, role: 'hold', left, t0: sim.time, need, bomb, defuse: null, steps: new Map(), plan, room, home: room }
  s.hint = h as unknown as Record<string, unknown>
  say(s, `Planted here, ${Math.round(left)} seconds. Hold it. ${C ? 'Two' : 'One'} coming.`)

  // The defuser's plan: tap and watch, then the real one. With too little time he only taps, and waits for someone to bite.
  const steps: { do: 'tap' | 'watch' | 'real'; sec: number }[] = tap.flatMap(t => [{ do: 'tap' as const, sec: t.on }, { do: 'watch' as const, sec: t.watch }])
  if (kind !== 'late') steps.push({ do: 'real', sec: 99 })
  let step = -1, until = 0, realAt = null as number | null, fight = false, calm = 0, t = sim.time, slept = 0, both = 0, most = 0
  // He only knows where the player is from steps he heard.
  let early = '', lost = false, noise = at3(room.door), shotAt = -9, answered = null as number | null, found = -9, hid = false
  const next = (): void => {
    const now = steps[++step] ?? { do: 'watch' as const, sec: 99 }
    until = sim.time + now.sec
    if (now.do === 'watch') { plant.stop(); D.brain = ready(T.level); D.wantCrouch = false; D.look = { ...noise, y: game.eye } }
    else { plant.start('bot'); D.brain = busy(T.level); D.wantCrouch = true; D.look = v3(bomb.x, 0.4, bomb.z); if (now.do === 'real') realAt ??= sim.time }
  }
  const outside = (): boolean => !room.has(flat(p.pos)), inOpen = (): boolean => outside() || shows(sim, v3(bomb.x, game.eye, bomb.z))
  /** Whether he is hidden, on the screen. It stays through the defuse, or it would tell a real one from a fake. */
  let sign = ''
  const tell = (now: string): void => { if (now !== sign) s.tip?.((sign = now) || null) }
  const off = listen(sim, h), off2 = sim.on(e => { if (e.type === 'step' && e.who === 0) noise = e.pos })
  const off3 = bullets(sim, () => men, (a, mine) => {
    if (mine && a === D) { shotAt = sim.time; if (realAt !== null) answered ??= sim.time - realAt }
    if (early || realAt !== null || !D.alive) return
    // Found where he hid: the rest of that fight is a duel, wherever it takes him.
    if (sim.time - found < 2 || !inOpen()) { found = sim.time; return }
    early = step >= 0 && hid ? 'You came out on a fake defuse: a fake stops within a second'
      : outside() ? 'You left the room to meet him instead of hiding in it'
        : 'You were not hidden, so the fight began before he really defused'
    s.moment(`Holding ${i + 1}, as the fight began`, `${plant.left.toFixed(1)} s on the clock, a defuse takes ${need} s. ${step < 0 ? 'He had not reached it yet.' : plant.on ? `The defuse sound was ${(sim.time - plant.since).toFixed(1)} s old.` : 'He had let go and was waiting for someone.'} ${mine ? 'The player shot first.' : 'The enemy shot first.'}`, a.id)
  })
  const tick = (): boolean => {
    const dt = sim.time - t; t = sim.time
    if (dt <= 0) return false
    plant.tick(false)
    // They start round a bend, out of sight.
    for (const a of men) if (a.hidden && t >= a.waitUntil) a.hidden = false
    if (plant.over === 'boom') return true
    lost ||= plant.over === 'defused'
    const tg = D.target
    if (D.alive && !lost) {
      const drops = tg ? sim.time - tg.since > tg.react * 0.5 : step >= 0 && plant.on !== null && sim.time - shotAt < 0.3
      if (!fight && drops && step >= 0) { fight = true; plant.stop(); D.wantCrouch = false; D.look = { ...noise, y: game.eye } }
      if (fight) {
        // Nobody to shoot for a while: back to it if there is still time.
        calm = tg ? 0 : calm + dt
        if (calm > 1.4) { fight = false; calm = 0; step = steps.length - (plant.left > plant.need && kind !== 'late' ? 2 : 0); next() }
      } else if (step < 0 ? D.leg >= D.path.length && speed2d(D) < 0.5 : sim.time >= until) next()
    } else if (!D.alive && plant.on) plant.stop()
    slept += dt
    if (slept >= LOOK && p.alive) {
      tell(outside() ? 'You are outside the room' : inOpen() ? `You can be seen from the ${game.bombName}` : `Hidden from the ${game.bombName}`)
      if (!hid && step >= 0) hid = !inOpen()
      both = C?.alive && D.alive && sim.sees(D, p, SHOWING) && sim.sees(C, p, SHOWING) ? both + slept : 0
      most = Math.max(most, both)
      slept = 0
    }
    // With his partner down, the second one goes for the bomb himself.
    if (C?.alive && !D.alive && C.brain.stopToShoot && !C.target && C.leg >= C.path.length && far(flat(C.pos), at) > 1) { C.path = toWay(plan.road(flat(C.pos), at).slice(1)); C.leg = 0; C.look = { ...noise, y: game.eye } }
    return lost
  }
  let end
  try { end = await duel(s, men, left + 1, tick) } finally { off(); off2(); off3(); tell('') }
  if (plant.over === 'boom') for (const m of men) sim.kill(m)
  if (plant.on) plant.stop()
  if (lost) { D.brain = ready(T.level); D.wantCrouch = false }
  s.bomb(null)
  const killer = men.find(m => end.died && m.id === sim.tele.deaths.at(-1)?.killer)
  // Whoever dies in a fight that did not start too early made the right decision and lost the fight.
  const why = early || (realAt === null || answered !== null || end.died || plant.over === 'boom' ? '' : lost ? 'You let him finish the defuse without shooting at him' : 'You did not shoot at him during his real defuse')
  if (why && !early) s.moment(`Holding ${i + 1}, ${lost ? 'as it was defused' : 'at the end'}`, `${why}. ${shotAt > 0 ? 'The only shots at him came before it.' : 'No shot at him at all.'}`, (killer ?? D).id)
  if (early && !hid) b.met++
  if (kind === 'late') { b.late++; if (early) b.lateOut++ } else { b.taps += taps ? 1 : 0; if (early && hid) b.tapped++; if (early || realAt !== null) b.sound.push(!early && answered !== null && answered < 4) }
  if (answered !== null) b.answers.push(answered); else if (realAt !== null) b.silent++
  if (C) b.both.push(most)
  b.timing.push(!early)
  return { why, won: !end.died && !lost, men }
}

/** Defusing is right when it starts while it can still finish, and after a look into both corners if the clock leaves time for that. */
async function defuse(s: Stage, plan: Plan, room: Room, home: Room, kind: GoKind, T: Tier, i: number, b: Book): Promise<Rep> {
  const { sim, rng, game } = s, p = sim.player, at = fresh(rng, b.spots, room.bombs), bomb = at3(at), need = needOf(game), name = game.bombName
  const run = runTime(game, length(plan.road(flat(p.pos), at)) - 1)
  const left = run + need + (kind === 'slack' ? T.slack + rng.range(-0.4, 0.6) : kind === 'tight' ? T.tight + rng.range(0, 0.3) : -rng.range(1.8, 2.8))
  const apart = (c: P): boolean => !shows(sim, v3(c[0], game.eye, c[1]))
  const both = T.two && kind === 'slack', near = both || (kind === 'slack' && rng.chance(0.65))
  const pocket = room.cells.filter(c => room.corners.some(k => far(k, c) < 0.9))
  const N = near ? sim.spawn({ pos: at3(fresh(rng, b.spots, pocket)), look: at3(room.door, 1.2), brain: brainFor(T.level, { fov: 55, hears: T.level > 1, turn: 240 }), hidden: true, name: 'corner' }) : null
  /** The corner he stands in. */
  const his = N ? (far(flat(N.pos), room.corners[0]) < far(flat(N.pos), room.corners[1]) ? 0 : 1) : -1
  const inside = at3(room.door, 1.3)
  const back = room.cells.filter(c => far(c, room.door) > 6 && !sim.world.los(at3(c, 1.3), at3(at, 1.3)) && !sim.world.los(at3(c, 1.3), inside) && apart(c))
  const F = (!near || both) && back.length ? sim.spawn({ pos: at3(fresh(rng, b.spots, back)), look: bomb, brain: brainFor(T.level, { fov: 70 }), hidden: true, name: 'far' }) : null
  const men = [N, F].filter((a): a is Actor => a !== null)
  const plant = new Planted(s, bomb, left)
  const h: Heard = { rep: i, role: 'defuse', left, t0: sim.time, need, bomb, defuse: null, steps: new Map(), plan, room, home }
  s.hint = h as unknown as Record<string, unknown>
  // With no time left on the clock he comes for the player instead of waiting.
  let bit = false, comeAt = kind === 'save' ? sim.time + rng.range(0.8, 1.6) : Infinity
  const off = sim.on(e => { if (e.type === 'cue' && e.name === 'defuse' && !bit) { bit = true; comeAt = Math.min(comeAt, sim.time + (kind === 'tight' ? rng.range(1.5, 4) : rng.range(0.4, 1.8))) } }), off2 = listen(sim, h)
  let shotAt = -9
  const off3 = bullets(sim, () => men, () => { shotAt = sim.time })
  say(s, `Planted in the other room, ${Math.floor(left)} seconds. ${men.length === 2 ? 'Two' : 'One'} left.`)

  const looked = [0, 0], came = new Set<number>(), stands = room.corners.map(c => makeBody(at3(c)))
  const side = (k: number): string => (wrap(yawTo(at3(room.step), at3(room.corners[k])) - yawTo(at3(room.step), at3(room.door))) > 0 ? 'left' : 'right')
  let t = sim.time, slept = 0, tried = 0, close = false, unseen = '', exposed = 0
  /** Whether a fight kept him off the defuse at the last moment it could have started. Null until then. */
  let kept = null as boolean | null
  /** On the defuse at the last tick, and whether he let go of it with nobody in view, no bullet and no step to hear. A tap is not a defuse. */
  let on = false, gave = false
  const tick = (): boolean => {
    const dt = sim.time - t; t = sim.time
    if (dt <= 0) return false
    plant.tick(true)
    // They are in place from the start, and matter once the player nears the door or can see where they stand.
    close ||= room.has(flat(p.pos)) || far(flat(p.pos), room.step) < 7
    for (const a of men) if (a.hidden && (close || kind === 'save' || sight(sim.world, sim.eye(1), a, game).any)) a.hidden = false
    // Both come for the sound, the one in the corner a little later.
    for (const a of men) {
      if (!a.alive || a.target || a.leg < a.path.length || sim.time < comeAt + (both && a === N ? 1.5 : 0) || came.has(a.id)) continue
      came.add(a.id)
      const from = flat(a.pos), goal = kind === 'save' ? flat(p.pos) : plan.nearest(from, c => far(c, at) > 3 && sim.world.los(at3(c, 1.3), at3(at, 1.1))) ?? at
      a.path = toWay(plan.road(from, goal).slice(1)); a.path[a.path.length - 1].look = bomb; a.leg = 0; a.waitUntil = sim.time
    }
    if (!p.alive) return true
    const fights = sim.time - shotAt < 1 || men.some(m => m.alive && inView(sim, m))
    if (plant.on) gave = false
    else if (on) gave = !fights && ![...h.steps.values()].some(x => sim.time - x.t < 1.5)
    on = plant.on !== null
    slept += dt
    const starts = plant.tries.length > tried
    tried = plant.tries.length
    if (slept >= LOOK || starts) {
      // He stands near the corner, not in it, and can be plain to see while the corner itself is not.
      stands.forEach((c, k) => { looked[k] += slept * Math.max(noticed(sim, c), N && k === his && !N.hidden && !came.has(N.id) ? noticed(sim, N) : 0) })
      if (N && !N.alive && !came.has(N.id)) looked[his] = NOTICE
      // Marked in every round, time to spare or not: only the clock says which one it is.
      if (close) s.places?.(stands.map((c, k) => ({ at: c.pos, state: looked[k] >= NOTICE ? 'seen' : sight(sim.world, eyeOf(c, game), p, game).share >= SHOWING ? 'sees' : 'open' })))
      if (plant.on && men.some(m => m.alive && sim.sees(m, p, SHOWING))) exposed += slept
      slept = 0
    }
    if (starts && !unseen && plant.tries[tried - 1].left >= roomy(game)) {
      const open = [0, 1].filter(k => looked[k] < NOTICE)
      if (open.length) {
        unseen = `You started the defuse without looking into ${open.length > 1 ? 'either corner' : `the ${side(open[0])} corner`} by the door`
        s.moment(`Defusing ${i + 1}, on the ${name}`, `${unseen}. ${N?.alive ? 'Someone was in one of them.' : 'They were empty.'} ${plant.left.toFixed(1)} s on the clock, ${(plant.left - plant.need).toFixed(1)} s to spare.`, N?.id ?? null)
      }
    }
    if (plant.over) return true
    if (kept === null && !plant.on && plant.left < plant.need) kept = fights
    return men.every(m => !m.alive) && (plant.on ? sim.time - plant.since > 0.3 && plant.left > plant.need : plant.left < plant.need)
  }
  try { await s.until(tick, left + 1) } finally { off(); off2(); off3(); s.places?.(null) }
  if (plant.over === 'boom') for (const m of men) if (room.has(flat(m.pos))) sim.kill(m)

  const alive = p.alive, tries = plant.tries, out = !room.has(flat(p.pos)), last = tries.at(-1), real = tries.find(x => x.left >= x.need)
  const killer = alive ? undefined : men.find(m => m.id === sim.tele.deaths.at(-1)?.killer), aside = killer ? Math.round(facing(sim, headOf(killer, game))) : 0
  const won = alive && (kind === 'save' ? out : plant.over === 'defused' || (plant.on === 'player' && plant.left > plant.need))
  s.bomb(null)
  if (!alive) await s.wait(0.7)
  let why = ''
  if (kind === 'save') { if (!out) why = `You went in without enough time: run and defuse take ${(run + need).toFixed(1)} s` }
  else if (unseen) why = unseen
  else if (killer && killer === N && !came.has(N.id) && looked[his] < NOTICE && plant.left >= roomy(game)) why = `You did not look into the ${side(his)} corner, and he shot you from there`
  else if (won) why = ''
  else if (real && gave) why = 'You let go of the defuse with nobody there, and never went back'
  else if (real) { if (alive && !kept) why = 'You let go of the defuse and did not start again in time' }
  else if (last) why = `You started ${Math.max(0.1, last.need - last.left).toFixed(1)} s too late: the defuse takes ${last.need} s`
  else if (alive) why = `You did not start in time: the defuse takes ${need} s`
  else if (plant.left < need + runTime(game, Math.max(0, dist2d(p.pos, bomb) - 1)) - 0.3) why = 'You waited too long: there was no time left to defuse'
  if (kind === 'save') { b.saves++; if (!why) b.saved++; b.timing.push(out) }
  else {
    const first = tries[0]
    if (first) { b.spare.push(first.left - first.need); if (!real) b.overdue++ } else b.none++
    if (first || alive) b.timing.push(real !== undefined)
    if (kind === 'slack') { b.roomy++; if (looked.some(x => x < NOTICE)) b.unseen++ }
    if (first) b.exposed.push(exposed)
    if (alive && real && !won) b.letGo++
  }
  if (why && !unseen) {
    const clock = `${left.toFixed(1)} s on the clock at the start, the run takes ${run.toFixed(1)} s and the defuse ${need} s.`
    s.moment(`Defusing ${i + 1}, ${alive ? 'at the end' : 'as you died'}`, `${why}. ${clock} ${killer ? `Killed by the one ${killer === N ? 'in the corner by the door' : 'farther back'}, crosshair ${aside} deg off him.` : `${dist2d(p.pos, bomb).toFixed(0)} m from the ${name}.`}`, (killer ?? men[0])?.id ?? null)
  }
  return { why, won, men }
}

export const clutch: SetDef = {
  skill: 'clutch',
  title: 'Last one alive',
  brief: 'Planted in your room: hide there, where you cannot see it. Shoot when the enemy really defuses. In the other room: check both marked corners, then defuse (hold E). If time allows, let go when you hear steps.',
  limit: (tier, game) => [
    `Defuse: ${needOf(game)} s.`,
    tier > 1 ? 'A fake stops within a second.' : '',
    `Under ${roomy(game)} s left, skip the corners.`,
    tier > 4 ? 'No time to defuse: stay out.' : '',
    `Pass: ${EACH} of ${REPS / 2} in each role, ${WINS} rounds won.`,
  ].filter(Boolean).join(' '),
  about: `${REPS} situations in two rooms, half holding and half defusing. A pass is ${EACH} right decisions of ${REPS / 2} in each role, and ${WINS} of the ${REPS} rounds won. Ticks are for decisions, not for who won: a tick after a lost fight says so on screen. Holding has two rules. No fight may start before the real defuse while the player stands where the bomb can be seen or outside the room; being found where he hides is a normal duel. And he has to shoot at the defuser during the real defuse. A fake lasts under ${FAKE} s and the enemy waits for the player after it. Sometimes no real defuse comes because there is no time left for one. Defusing has two rules. It has to start while it can still finish, and letting go with nobody there and not going back is wrong; a fight that prevents the finish is not. And if it starts with ${ROOMY} s or more to spare, both marked corners by the door have to be looked at before. At tier 5 one defuse is impossible and right is to stay out. From tier 4 there are two enemies, but only one at a defuse with little or no time to spare. Only reported in the facts, not graded: being visible to both at once, and time on the defuse in an enemy's sight. In CS2 letting go loses all progress; in Valorant the half is kept.`,
  tiers: [
    'one enemy, real defuses only, about 6 s to spare',
    'one enemy who fakes defuses, one defuse with about 2 s to spare',
    'one quicker enemy, who sometimes comes too late and only fakes',
    'two enemies, one defuses while the other covers him',
    'two sharper enemies, one defuse with about 2 s to spare and one with no time left at all',
  ],

  async run(s, tier) {
    const T = TIERS[tier - 1], { sim, rng, game } = s, kinds = rng.shuffle(SHAPES), m = rng.sign()
    const holds = rng.shuffle(T.hold).map((k): HoldKind => (k === 'any' ? rng.pick(['real', 'late']) : k)), goes = rng.shuffle(T.go), holdFirst = rng.chance(0.5)
    const b: Book = { met: 0, tapped: 0, taps: 0, late: 0, lateOut: 0, answers: [], silent: 0, both: [], spare: [], overdue: 0, roomy: 0, unseen: 0, letGo: 0, exposed: [], saves: 0, saved: 0, none: 0, sound: [], timing: [], won: 0, spots: [] }
    let map = pairOf(kinds[0], kinds[1], m), held = 0, defused = 0
    const name = map.name
    try {
      for (let i = 0; i < REPS; i++) {
        const holding = (i % 2 === 0) === holdFirst
        if (i % BLOCK === 0) {
          if (i) map = pairOf(kinds[2], kinds[rng.int(0, 1)], rng.sign())
          const r = rng.pick(map.rooms), c = rng.pick(r.bombs)
          s.load(map.plan.boxes, at3(c), yawTo(at3(c), at3(r.door)))
        }
        const p = sim.player
        const mine = map.rooms.find(r => r.has(flat(p.pos))) ?? map.rooms.reduce((x, y) => (far(x.door, flat(p.pos)) < far(y.door, flat(p.pos)) ? x : y))
        if (!p.alive) { const c = rng.pick(mine.bombs); sim.respawn(at3(c), yawTo(at3(c), at3(mine.door))) }
        // Bodies go, and the magazine is full again.
        sim.actors = []; sim.player.hp = 100; sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0
        const rep = holding ? await hold(s, map.plan, mine, holds[i >> 1], T, i, b) : await defuse(s, map.plan, map.rooms.find(r => r !== mine)!, mine, goes[i >> 1], T, i, b)
        if (!rep.why) { if (holding) held++; else defused++ }
        if (rep.won) b.won++
        s.progress(i + 1, REPS, !rep.why, rep.why)
        // A tick for a lost round looks like a mistake without a word about it.
        const lost = !rep.why && !rep.won
        if (lost) s.tip?.(sim.player.alive ? holding ? 'Right decision, but he finished the defuse' : `Right decision, but the ${game.bombName} went off` : 'Right decision, lost the fight')
        // Whoever is left fights on until one of them is down or out of sight, and does not stand and wait for it.
        const stood = sim.time, seen = (): Actor[] => rep.men.filter(a => a.alive && inView(sim, a))
        await s.until(() => {
          const on = sim.player.alive ? seen() : []
          for (const a of on) if (a.brain.stopToShoot && sim.time - stood > 2) { a.brain = { ...a.brain, stopToShoot: false }; a.wantCrouch = false; a.path = toWay(map.plan.road(flat(a.pos), flat(sim.player.pos)).slice(1)); a.leg = 0; a.waitUntil = 0 }
          return !on.length
        }, 20)
        sim.actors = sim.actors.filter(a => !a.alive)
        if (lost) await s.wait(1.6); else if (sim.player.alive) await s.wait(0.4)
        await fallen(s)
        if (lost) s.tip?.(null)
      }
    } finally { s.bomb(null); s.places?.(null) }
    const good = held + defused, half = REPS / 2, facts = [`Right decisions: holding ${held} of ${half}, defusing ${defused} of ${half}. A pass needs ${EACH} in each. Situations won: ${b.won} of ${REPS}, ${WINS} needed.`]
    // The card asks for some in each role and for rounds won, so the total alone says nothing.
    const but = held < EACH && defused < EACH ? `, ${EACH} in each role needed` : held < EACH ? `, only ${held} of ${half} holding (${EACH}\u00a0needed)` : defused < EACH ? `, only ${defused} of ${half} defusing (${EACH}\u00a0needed)` : b.won < WINS ? `, only ${b.won} won (${WINS}\u00a0needed)` : ''
    if (b.met) facts.push(`Holding: in ${b.met} of ${half} the fight began in the open, in sight of the ${game.bombName} or outside the room, before the real defuse.`)
    if (b.tapped) facts.push(`Holding: came out on a fake defuse in ${b.tapped} of ${b.taps}. A fake lasted under ${FAKE} s, and he was waiting after it.`)
    if (b.late) facts.push(`Holding: in ${b.late} there was no time for a real defuse, only fakes; came out in ${b.lateOut} of them.`)
    if (b.answers.length) facts.push(`First shot at the defuser came ${median(b.answers).toFixed(1)} s after the real defuse began (median of ${b.answers.length}).`)
    if (b.silent) facts.push(`No shot at him in ${b.silent} real ${b.silent === 1 ? 'defuse' : 'defuses'}.`)
    if (b.both.length) facts.push(`Holding: visible to both enemies at once for ${Math.max(...b.both).toFixed(1)} s at most, over 0.5 s in ${b.both.filter(x => x > 0.5).length} of ${b.both.length} situations. Not graded.`)
    if (b.spare.length) facts.push(`Defusing: started with ${median(b.spare).toFixed(1)} s to spare (median of ${b.spare.length})${b.overdue ? `; ${b.overdue} too late to finish` : ''}.`)
    if (b.none) facts.push(`Defusing: ${b.none} ended without a defuse being started.`)
    if (b.letGo) facts.push(`Defusing: let go of ${b.letGo} and did not finish.`)
    if (b.unseen) facts.push(`Defusing: with time to spare, a corner by the door was not looked at in ${b.unseen} of ${b.roomy}.`)
    if (b.exposed.some(x => x > 0.8)) facts.push(`Defusing: on the ${game.bombName} in an enemy's sight for up to ${Math.max(...b.exposed).toFixed(1)} s. Not graded.`)
    if (b.saves) facts.push(`No time left to defuse in ${b.saves}; stayed out in ${b.saved}.`)
    const part = (a: boolean[]): number => a.filter(Boolean).length / a.length
    return {
      pass: !but, score: `${good} of ${REPS}${but}`, share: good / REPS, layout: name, facts,
      also: { ...(b.sound.length ? { sound: part(b.sound) } : {}), ...(b.timing.length ? { timing: part(b.timing) } : {}) },
    }
  },

  orders: {
    hold: { about: 'When the bomb or spike is planted and they have to come to it.', options: ['stay in cover until the defuse has gone on for a second', 'peek at the first defuse sound', 'go and find them', 'never leave cover', 'stand still and shoot whoever comes'] },
    side: { about: 'Where he peeks from when there are two.', options: ['where only one of them can see him', 'the nearest place'] },
    defuse: { about: 'How he goes for the defuse.', options: ['corners by the door first, then the bomb', 'straight to the bomb', 'wait outside', 'tap it once and leave'] },
    clock: { about: 'Whether he works out if there is still time to defuse.', options: ['counts the seconds', 'does not count'] },
  },
  best: () => ({ hold: 'stay in cover until the defuse has gone on for a second', side: 'where only one of them can see him', defuse: 'corners by the door first, then the bomb', clock: 'counts the seconds' }),
  rookie: { hold: 'peek at the first defuse sound', side: 'the nearest place', defuse: 'straight to the bomb', clock: 'counts the seconds' },
  lazy: {
    'never leaves cover': { hold: 'never leave cover', side: 'the nearest place', defuse: 'corners by the door first, then the bomb', clock: 'counts the seconds' },
    'stands still': { hold: 'stand still and shoot whoever comes', side: 'the nearest place', defuse: 'corners by the door first, then the bomb', clock: 'counts the seconds' },
    'hunts': { hold: 'go and find them', side: 'the nearest place', defuse: 'straight to the bomb', clock: 'does not count' },
    'waits outside': { hold: 'stay in cover until the defuse has gone on for a second', side: 'where only one of them can see him', defuse: 'wait outside', clock: 'counts the seconds' },
    'taps and leaves': { hold: 'stay in cover until the defuse has gone on for a second', side: 'where only one of them can see him', defuse: 'tap it once and leave', clock: 'counts the seconds' },
  },

  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 }), g = s.game, counts = o.clock === 'counts the seconds'
    let rep = -1, goal: P | null = null, way: P[] = [], post: P | null = null, peeks = false, checked: [number, number] = [0, 0], tapAt = 0, quiet = -9, gone: boolean | null = null, spare = 0, touched = 0, ticks = 0, foe: Actor | undefined
    const walk = (sim: Sim, h: Heard, to: P, near = 0.2, gait: 'run' | 'walk' = 'run'): boolean => {
      const me = flat(sim.player.pos)
      if (!goal || far(goal, to) > 0.3) { goal = to; way = h.plan.road(me, to).slice(1) }
      if (way.length > 1 && far(way[0], me) < 0.35) way.shift()
      return hands.go(sim, way[0][0], way[0][1], gait, way.length > 1 ? 0.1 : near) && way.length === 1
    }
    const head = (p: P): V3 => at3(p, g.headY)
    /** The whole head is out, not a sliver of it. */
    const open = (sim: Sim, p: V3): boolean => {
      const e = sim.eye(1), l = dist2d(e, p) || 1, x = ((p.z - e.z) / l) * g.headR * 1.5, z = ((p.x - e.x) / l) * g.headR * 1.5
      return sim.world.los(e, v3(p.x + x, p.y, p.z - z)) && sim.world.los(e, v3(p.x - x, p.y, p.z + z))
    }
    /** Shoots whoever is in view. True while there is someone. */
    const shoot = (sim: Sim): boolean => {
      if (ticks++ % 4 === 0 || !foe?.alive) foe = hands.enemies(sim).find(a => open(sim, hands.head(sim, a)))
      if (!foe) return false
      const off = hands.aim(sim, foe.id, hands.head(sim, foe)), d = dist2d(sim.player.pos, foe.pos)
      hands.counter(sim); sim.input.use = false; quiet = sim.time; goal = null
      if (sim.steady && off < (d < 7 ? 1.8 : 1.1) && sim.time >= tapAt) { hands.tap(sim); tapAt = sim.time + (d < 7 ? 0.11 : 0.17) }
      return true
    }
    const holds: Pilot = sim => {
      const h = s.hint as unknown as Heard
      if (shoot(sim)) return
      if (sim.time - h.t0 < 0.3) return
      if (o.hold === 'stand still and shoot whoever comes') {
        const last = [...h.steps.values()].at(-1)
        hands.still(sim); hands.aim(sim, 'watch', head(last ? flat(last.pos) : h.room.door), true)
        return
      }
      post ??= cover(h.plan, sim.world, h.room, h.bomb, flat(sim.player.pos)).post
      const heard = [...h.steps.values()].at(-1), low = v3(h.bomb.x, g.crouchHeadY + 0.1, h.bomb.z)
      if (o.hold === 'go and find them') {
        hands.aim(sim, 'hunt', heard ? head(flat(heard.pos)) : head(h.room.door), true)
        walk(sim, h, heard ? flat(heard.pos) : h.room.door, 1)
        return
      }
      const on = h.defuse === null ? 0 : sim.time - h.defuse, after = o.hold === 'peek at the first defuse sound' ? 0.24 : 1
      if (o.hold !== 'never leave cover' && !peeks && on >= after) {
        // Whoever was last heard away from the bomb is watching from there.
        const other = o.side === 'the nearest place' ? undefined : [...h.steps].filter(([id, x]) => dist2d(x.pos, h.bomb) > 3 && sim.actors.some(a => a.id === id && a.alive)).at(-1)?.[1]
        const around = [[0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]].map(([x, z]) => v3(low.x + x, low.y, low.z + z))
        // He stopped somewhere within a step of the last one heard, going the same way.
        const there = other ? [0, 0.5, 1].map(k => v3(other.pos.x + (other.pos.x - other.was.x) * k, 1.4, other.pos.z + (other.pos.z - other.was.z) * k)) : []
        const hides = (c: P): boolean => there.every(q => [[0, 0], [0.35, 0.35], [-0.35, 0.35], [0.35, -0.35], [-0.35, -0.35]].every(([x, z]) => !sim.world.los(v3(c[0] + x, 1.3, c[1] + z), q)))
        const sees = (c: P): boolean => around.every(q => sim.world.los(v3(c[0], g.eye, c[1]), q)), me = flat(sim.player.pos)
        peeks = true; post = h.plan.nearest(me, c => sees(c) && hides(c)) ?? h.plan.nearest(me, sees) ?? post
      }
      hands.aim(sim, 'bomb', low, true)
      walk(sim, h, post)
    }
    const goes: Pilot = sim => {
      const h = s.hint as unknown as Heard, p = sim.player, me = flat(p.pos), bomb = flat(h.bomb)
      if (o.defuse === 'wait outside') { if (!shoot(sim)) hands.still(sim); return }
      if (sim.time - h.t0 < 0.3) return
      const left = h.left - (sim.time - h.t0), on = far(me, bomb) < 1.2
      if (!way.length) way = h.plan.road(me, bomb).slice(1)
      spare = left - h.need - runTime(g, on ? 0 : Math.max(0, length([me, ...way]) - 1))
      gone ??= counts && spare < -0.3
      if (gone) {
        const last = [...h.steps.values()].at(-1)
        if (!shoot(sim)) { hands.still(sim); hands.aim(sim, 'door', head(last && h.home.has(flat(last.pos)) ? flat(last.pos) : h.home.door), true) }
        return
      }
      // No time to let go: stay on it.
      const stay = counts && on && spare < 0.6
      if (!stay && shoot(sim)) return
      if (sim.time - quiet < 0.25 && !stay) { hands.still(sim); return }
      const heard = o.defuse === 'straight to the bomb' ? undefined : [...h.steps.values()].filter(x => sim.time - x.t < 1.2 && sim.time - x.t > 0.24).at(-1)
      const eye = sim.eye(1), check = o.defuse !== 'straight to the bomb' && (!counts || spare > 1.6) && checked.some(n => n < 36)
      if (check) {
        // The corner that opens first, then the other one.
        const k = checked[0] >= 36 ? 1 : checked[1] >= 36 ? 0 : far(h.room.corners[0], me) > far(h.room.corners[1], me) ? 0 : 1
        const c = head(h.room.corners[k])
        if (hands.aim(sim, `corner${k}`, c, true) < 8 && sim.world.los(eye, c)) checked[k]++
      } else if (heard) hands.aim(sim, 'steps', head(flat(heard.pos)))
      else hands.aim(sim, 'door', on ? head(h.room.door) : v3(h.bomb.x, g.headY, h.bomb.z), true)
      if (o.defuse === 'tap it once and leave' && (touched || (on && !check))) {
        if (!touched) hands.counter(sim); else if (sim.time - touched >= 0.15) { sim.input.use = false; walk(sim, h, h.room.step); return }
        sim.input.use = sim.speedFrac < 0.3
        if (h.defuse !== null) touched ||= sim.time
        return
      }
      // Someone is coming and there is time: let go and meet him.
      if (on) { hands.counter(sim); sim.input.use = sim.speedFrac < 0.3 && !(heard && spare > 1.5); return }
      sim.input.use = false
      walk(sim, h, bomb, 0.5, check && far(me, h.room.door) < 2 ? 'walk' : 'run')
    }
    return sim => {
      const h = s.hint as unknown as Heard
      if (h.rep === undefined) return
      if (h.rep !== rep) {
        rep = h.rep; goal = null; way = []; post = null; peeks = false; checked = [0, 0]; tapAt = 0; quiet = -9; gone = null; touched = 0
        hands.reset(); hands.still(sim); sim.input.use = false
      }
      if (h.role === 'hold') holds(sim); else goes(sim)
    }
  },
}
// The last round of the course ----------------------------------------------------------------------------------------

/** Seconds before the plant, enemy level, and how well the crosshair has to sit when a head comes into view. */
const FINAL = [
  { plantAt: 34, level: 0, near: 12 }, { plantAt: 32, level: 0, near: 10 }, { plantAt: 30, level: 0, near: 8 }, { plantAt: 28, level: 1, near: 7 }, { plantAt: 24, level: 2, near: 6 },
]
const FINAL_BAR = 7, TRADE = 2.5, SPARE = 5, OFF_CORNER = 1.1, BURST = 5, FAR = 15, NEAR_STEPS = 25
/** The set behind each check, by the name the player knows. */
const TITLES: Record<string, string> = { placement: 'Run-through', first: 'Post', stop: 'Crossing', spray: 'Long way', peek: 'Corners', clear: 'Rooms', sound: 'Behind the walls', timing: 'Past the gap', trade: 'Second in' }
const CAREFUL = 'corner first, then defuses, and lets go when he hears steps'

/** The way to the site: u across from its door, w back toward the start, from the far end of the last hall. */
const HALL = 7
const APPROACH: Rect[] = [[6.75, 34, 9.25, 52], [-2.25, 24, 9.25, 34], [-2.25, 10, 0.75, 24], [-6.25, 0, 9.25, 10], [-1.25, -HALL, 1.25, 0]]
/** A crate in the first room, and in the second one another and the wall the team-mate waits behind. */
const BLOCKS: [Rect, number, Material][] = [[[3.6, 30, 4.8, 31.2], 1.1, 'crate'], [[3.4, 1.6, 4.6, 2.8], 1.1, 'crate'], [[-3.6, 4.8, -3.1, 10], TALL, 'wall']]

interface Route { bomb: V3; need: number; at: (u: number, w: number) => V3; way: P[]; corners: V3[]; /** Steps heard in the last while: where and when. */ step: { pos: V3; t: number } | null; mate: 'none' | 'waiting' | 'going' | 'dead'; /** Seconds on the bomb's clock, null before the plant. */ clock: () => number | null }

export const finalRound: SetDef = {
  skill: 'clutch',
  title: 'The whole round',
  brief: 'One life. Get to the site, past whoever is on the way, and defuse (hold E). A team-mate waits in the second room and goes in first.',
  limit: (_, game) => `Pass: defuse it alive and meet ${FINAL_BAR} of 10 checks (the defuse is one), one for each skill except flashes. Two have a clock: kill whoever shot your team-mate within ${TRADE} s, and start the defuse with ${game.defuseTime + SPARE} s or more left.`,
  about: `One unbroken round against 4 bots one after another: one behind the first corner, one crossing the end of a long lane, one who kills the team-mate, one who comes back when the defuse starts. A pass is the defuse, alive, plus ${FINAL_BAR} of 10 silent checks, one for each skill but flash: placement (median crosshair error when a head came into view), first (first bullets that hit), stop (shots at accurate speed), spray (no burst over ${BURST} bullets beyond ${FAR} m, and the long duel won), peek (${OFF_CORNER} m or more off the first corner when the enemy behind it could first see the player), clear (corners by the site door looked at before the defuse), sound (crosshair within ${NEAR_STEPS} deg of the last enemy as he came through the door, his steps were audible for over a second), timing (on the bomb with ${SPARE} s or more to spare), trade (killer of the team-mate dead within ${TRADE} s, or the team-mate alive), clutch (defused and alive). Time on the bomb in the last enemy's view is only reported.`,
  tiers: ['plant after 34 s, slow enemies', 'plant after 32 s, slow enemies', 'plant after 30 s, slow enemies', 'plant after 28 s, sharper enemies', 'plant after 24 s, sharper still'],

  async run(s, tier) {
    const T = FINAL[tier - 1], { sim, rng, game } = s, shape = rng.pick(SHAPES), m = rng.sign()
    const deep: Place = (u, v) => [m * u, v], back: Place = (u, w) => deep(shape.entry + u, -HALL - w), at = (u: number, w: number): V3 => at3(back(u, w))
    const plan = new Plan([...floors(shape, deep), ...APPROACH.map(r => turn(back, r))], [...blocks(shape, deep), ...BLOCKS.map(([r, h, mat]) => span(...turn(back, r), h, mat))])
    const room = roomOf(shape, deep, plan), site = rng.pick(room.bombs)
    s.load(plan.boxes, at(8, 50), yawTo(at(8, 50), at(8, 34)))
    const bomb = at3(site), corners = room.corners.map(c => at3(c, game.headY))
    const brain = brainFor(T.level, { fov: 60 })
    const one = sim.spawn({ pos: at(rng.range(0.2, 1.4), rng.range(27.2, 28.6)), look: at(8, 34), brain: brainFor(Math.max(0, T.level - 1), { fov: 60 }), name: 'first' })
    const two = sim.spawn({ pos: at(4.4, 1.6), look: at(-0.6, 1.6), brain, hidden: true, name: 'lane' })
    const three = sim.spawn({ pos: at(rng.range(7.2, 8.4), rng.range(6.6, 8.8)), look: at(-0.8, 6.5), brain, name: 'room' })
    const sides = rng.shuffle(room.sides)
    const four = sim.spawn({ pos: at3(sides[0].start), look: at3(sides[0].at), brain, hidden: true, name: 'last' })
    const mate = sim.spawn({ pos: at(-4.8, 7.4), look: at(-4.8, 3), team: 'mate', hp: 50, brain: brainFor(0, { fov: 40 }), name: 'mate' })
    const foes = [one, two, three, four]
    let plant: Planted | null = null
    const t0 = sim.time
    const h: Route = { bomb, need: game.defuseTime, at, way: plan.road(room.door, site), corners, step: null, mate: 'none', clock: () => plant && plant.left }
    s.hint = h as unknown as Record<string, unknown>
    const off = sim.on(e => {
      if (e.type === 'step' && e.who !== 0 && e.who !== mate.id) h.step = { pos: e.pos, t: sim.time }
      if (e.type === 'cue' && e.name === 'defuse' && comeAt === Infinity && !came) comeAt = sim.time + rng.range(0.5, 1.2)
    })
    say(s, `They are on their way to plant. ${game.id === 'cs2' ? 'You have no kit.' : 'Nothing is defused yet.'}`)
    let t = t0, comeAt = Infinity, came = false, cornerGap: number | null = null, mateDied: number | null = null, onInView = 0, lastDown = 0, mateAt = Infinity, laneAt = Infinity, sound: number | null = null
    const looked = corners.map(() => 0), edgeAt = at(6.8, 34)
    let clearedFirst: boolean | null = null
    const tick = (): boolean => {
      const dt = sim.time - t; t = sim.time
      if (dt <= 0) return false
      if (!plant && (t - t0 >= T.plantAt || sim.player.pos.z > at(0, -1).z)) {
        plant = new Planted(s, bomb, game.bombTime, game.defuseTime)
        sim.emit({ type: 'cue', name: 'plant', pos: bomb }); say(s, `Planted. ${game.bombTime} seconds.`)
      }
      plant?.tick(true)
      if (!sim.player.alive) return true
      const p = sim.player.pos, w = at(0, 0).z - p.z, u = (p.x - at(0, 0).x) * m
      if (cornerGap === null && sim.sees(one, sim.player, 0.12)) cornerGap = dist2d(p, edgeAt)
      if (laneAt === Infinity && w < 27 && u < 3.2) { laneAt = t + rng.range(6.5, 8.5); say(s, 'One of them left me. He will cross the end of your lane in about seven seconds.') }
      if (two.hidden && t >= laneAt && !inView(sim, two)) { two.hidden = false; two.path = [{ x: at(-0.6, 1.6).x, z: at(-0.6, 1.6).z, look: at(-0.6, 24) }]; two.waitUntil = t }
      if (h.mate === 'none' && w < 23 && !two.alive) { h.mate = 'waiting'; mateAt = t + 6; say(s, 'I am hurt, on the left at the end of the lane. Going in six seconds, come close.') }
      if (h.mate === 'waiting' && t >= mateAt && w < 13.4) { h.mate = 'going'; mate.path = toWay([back(-4.8, 3.6), back(3, 4.4)]); mate.waitUntil = t }
      if (!mate.alive && mateDied === null) { mateDied = t; h.mate = 'dead' }
      if (w < 0) corners.forEach((c, i) => { if (facing(sim, c) < 30 && sim.world.los(sim.eye(1), c)) looked[i] += dt })
      if (plant?.on && clearedFirst === null) clearedFirst = looked.every(x => x > 0.08)
      if (t >= comeAt) {
        comeAt = Infinity; came = true
        const side = sides.find(d => !shows(sim, at3(d.start, game.eye))) ?? sides[0]
        four.pos = at3(side.start); four.prev = { ...four.pos }; four.hidden = false
        four.path = toWay(plan.road(side.start, site).slice(1)); four.waitUntil = t
      }
      // Where the crosshair is as he comes through the door, or when the fight starts if that is sooner.
      if (came && sound === null && (four.leg > 0 || !four.alive || sim.tele.actor(four.id).firstShotAtHimT !== null)) sound = facing(sim, headOf(four, game))
      if (plant?.on && four.alive && sim.sees(four, sim.player, 0.12)) onInView += dt
      const down = foes.filter(a => !a.alive).length
      if (down !== lastDown) { lastDown = down; s.progress(down, foes.length, null) }
      return plant?.over != null
    }
    s.clock?.({
      label: 'Kill the one who shot them', near: true, of: TRADE, left: () => (mateDied === null ? TRADE : TRADE - (sim.time - mateDied)),
      on: () => sim.player.alive && mateDied !== null && three.alive && sim.time - mateDied <= TRADE,
    })
    try { await s.until(tick, T.plantAt + game.bombTime + 1) } finally { off(); s.bomb(null); s.clock?.(null) }

    const planted = plant as Planted | null, gap = cornerGap as number | null, shots = sim.tele.shots, recs = foes.map(a => sim.tele.actor(a.id))
    const won = sim.player.alive && planted?.over === 'defused'
    const errs = recs.flatMap(r => (r.errAtHead ? [r.errAtHead.total] : []))
    const firsts = recs.flatMap(r => { const f = r.firstShotAtHimT === null ? undefined : shots.find(x => x.t === r.firstShotAtHimT); return f ? [f.hit !== null] : [] })
    const steady = shots.filter(x => x.steady).length
    const farShots = shots.filter(x => dist2d(x.point, x.from) > FAR)
    const long = farShots.reduce((a, x) => Math.max(a, x.idx + 1), 0)
    // Nothing to trade when the team-mate came through it.
    const traded = h.mate === 'none' || h.mate === 'waiting' || recs[2].killedT === null ? null : Math.max(0, recs[2].killedT - (mateDied ?? Infinity))
    const first = planted?.tries[0], spare = first ? first.left - first.need : null
    const share = (a: boolean[]): number => (a.length ? a.filter(Boolean).length / a.length : 0)
    const checks: Record<string, boolean> = {
      placement: errs.length >= 2 && median(errs) <= T.near,
      first: firsts.length >= 2 && share(firsts) >= 0.5,
      stop: shots.length >= 4 && steady / shots.length >= 0.8,
      spray: recs[1].killedBy === 'player' && long <= BURST,
      peek: gap !== null && gap >= OFF_CORNER,
      clear: clearedFirst === true,
      sound: sound !== null && sound <= NEAR_STEPS,
      timing: spare !== null && spare >= SPARE,
      trade: traded !== null && traded <= TRADE,
      clutch: won,
    }
    // What each check measured and what it needed. Null: the round was over before it came to that.
    const went = h.mate === 'going' || h.mate === 'dead'
    const got: Record<string, string | null> = {
      placement: errs.length < 2 ? null : `crosshair ${median(errs).toFixed(1)} degrees from the head as it came into view, ${T.near} or less needed`,
      first: firsts.length < 2 ? null : `${firsts.filter(Boolean).length} of ${firsts.length} first bullets hit, half needed`,
      stop: shots.length < 4 ? null : `${steady} of ${shots.length} shots at accurate speed, 80% needed`,
      spray: recs[1].killedBy === 'player' ? `a burst of ${long} bullets beyond ${FAR} m, ${BURST} or fewer needed` : two.hidden ? null : 'the enemy at the end of the long lane was not killed by you',
      peek: gap === null ? null : `${gap.toFixed(2)} m from the first corner when he could see you, ${OFF_CORNER} m or more needed`,
      clear: clearedFirst === null ? null : `${looked.filter(x => x > 0.08).length} of 2 corners by the site door looked at, both needed before the defuse`,
      sound: sound === null ? null : `crosshair ${Math.round(sound)} degrees off the last enemy as he came in, ${NEAR_STEPS} or less needed`,
      timing: !first ? null : `first defuse started with ${Math.floor(first.left * 10) / 10} s left, ${first.need + SPARE} needed`,
      trade: traded !== null ? `the enemy who shot the team-mate died ${traded.toFixed(1)} s later, ${TRADE} or less needed` : went ? 'the enemy in the second room was not killed' : null,
    }
    const met = Object.values(checks).filter(Boolean).length
    const killer = sim.tele.deaths.at(-1), who = foes.find(a => a.id === killer?.killer)
    if (who) s.moment('As you died', `Killed by enemy ${foes.indexOf(who) + 1} of 4 after ${(t - t0).toFixed(0)} s. Crosshair ${killer!.err ? `${Math.round(killer!.err.total)} deg off his head` : 'on nobody, he was out of view or behind'}. Speed ${Math.round(killer!.speedFrac * 100)}%.`, who.id)
    else if (planted?.over === 'boom') s.moment(`As the ${game.bombName} went off`, `${lastDown} of 4 enemies down. ${spare === null ? 'No defuse was started.' : `First defuse started with ${spare.toFixed(1)} s to spare.`}`)
    const missed = Object.keys(got).filter(c => !checks[c]), told = missed.filter(c => got[c] !== null).slice(0, 3), others = missed.length - told.length
    const lines = [
      `${won ? 'Defused.' : `Not met, the defuse: ${sim.player.alive ? `the ${game.bombName} went off` : 'you died first'}.`} ${lastDown} of 4 enemies down, ${Math.round(t - t0)} s.`,
      ...told.map(c => `Not met, ${TITLES[c]}: ${got[c]}.`),
      ...(others ? [told.length === 3 ? `${others} more ${others === 1 ? 'check was' : 'checks were'} not met or not reached.` : `You did not get to ${others === 1 ? 'one other check' : `the other ${others} checks`}.`] : []),
    ]
    const facts = [...lines, `Checks met: ${Object.keys(checks).filter(c => checks[c]).join(', ') || 'none'}. Not met: ${Object.keys(checks).filter(c => !checks[c]).join(', ') || 'none'}.`]
    if (errs.length) facts.push(`Crosshair was ${median(errs).toFixed(1)} deg from the head when it came into view (median of ${errs.length}).`)
    if (shots.length) facts.push(`${steady} of ${shots.length} shots at accurate speed. ${firsts.filter(Boolean).length} of ${firsts.length} first bullets hit.${long ? ` Longest burst beyond ${FAR} m: ${long}.` : ''}`)
    if (mateDied !== null) facts.push(traded === null ? 'The enemy who killed the team-mate was not killed.' : `The enemy who killed the team-mate died ${traded.toFixed(1)} s later.`)
    if (spare !== null) facts.push(`First defuse started with ${spare.toFixed(1)} s to spare. ${sound === null ? '' : `Crosshair ${Math.round(sound)} deg off the last enemy as he came through the door.`} In his view while on the ${game.bombName} for ${onInView.toFixed(1)} s.`)
    return {
      pass: won && met >= FINAL_BAR, score: `${met} of 10 checks, ${won ? 'defused' : 'not defused'}`, share: met / 10, layout: shape.name, facts, say: lines,
      also: Object.fromEntries(Object.entries(checks).filter(([c]) => c !== 'clutch').map(([c, v]) => [c, v ? 1 : 0])),
    }
  },

  orders: {
    aim: { about: 'Where his crosshair is while he moves.', options: ['at head height on the next corner', 'on the floor in front of him'] },
    fire: { about: 'How he shoots.', options: ['stops, then short bursts', 'sprays while moving'] },
    mate: { about: 'What he does when the team-mate goes in.', options: ['goes in right after him', 'waits until it is quiet'] },
    bomb: { about: 'What he does at the site.', options: [CAREFUL, 'straight to the bomb and stays on it'] },
  },
  best: () => ({ aim: 'at head height on the next corner', fire: 'stops, then short bursts', mate: 'goes in right after him', bomb: CAREFUL }),
  rookie: { aim: 'on the floor in front of him', fire: 'stops, then short bursts', mate: 'goes in right after him', bomb: 'straight to the bomb and stays on it' },
  lazy: {
    'sprays through': { aim: 'at head height on the next corner', fire: 'sprays while moving', mate: 'goes in right after him', bomb: 'straight to the bomb and stays on it' },
    'waits for quiet': { aim: 'on the floor in front of him', fire: 'stops, then short bursts', mate: 'waits until it is quiet', bomb: 'straight to the bomb and stays on it' },
  },

  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 }), g = s.game
    let leg = 0, tapAt = 0, burst = 0, looked = 0, side = 0, quiet = 0, heardAt = -9, laneSince = 0
    return sim => {
      const h = s.hint as unknown as Route
      if (!h.at) return
      const p = sim.player, foe = hands.enemies(sim)[0], sprays = o.fire === 'sprays while moving'
      if (foe) {
        const off = hands.aim(sim, foe.id, hands.head(sim, foe)), d = dist2d(p.pos, foe.pos), stay = o.bomb !== CAREFUL && dist2d(p.pos, h.bomb) < 1.2
        if (stay && sim.input.use) return
        quiet = sim.time; sim.input.use = false
        if (sprays) { hands.hold(sim, off < 6); hands.push(sim, foe.pos.x - p.pos.x, foe.pos.z - p.pos.z); return }
        hands.counter(sim)
        if (sim.steady && off < (d < 7 ? 1.4 : d < 14 ? 0.8 : 0.5) && sim.time >= tapAt) {
          hands.tap(sim); burst++
          tapAt = sim.time + (burst % 3 === 0 && d > 10 ? 0.4 : d < 7 ? 0.11 : 0.17)
        }
        return
      }
      hands.hold(sim, false)
      if (sim.time - quiet < 0.25 && !sprays) { hands.still(sim); return }
      const up = (v: V3): V3 => v3(v.x, g.headY, v.z)
      // Where he goes and the corner his crosshair waits on.
      const legs: { to: P; look: V3 }[] = [
        { to: flat(h.at(8, 33.4)), look: h.at(1.5, 29.5) }, { to: flat(h.at(3, 28)), look: h.at(0.8, 24) }, { to: flat(h.at(-0.5, 25)), look: h.at(0.6, 20) },
        { to: flat(h.at(-0.7, 12.4)), look: h.at(-0.6, 1) }, { to: flat(h.at(0.2, 8.6)), look: h.at(8, 7) }, { to: flat(h.at(0, 1)), look: h.at(0, -8) },
        ...h.way.map((to, i) => ({ to, look: i === 0 ? h.corners[side] : v3(h.bomb.x, 0, h.bomb.z + 4) })),
      ]
      const now = legs[Math.min(leg, legs.length - 1)], site = leg >= 6, careful = o.bomb === CAREFUL
      if (h.step && h.step.t !== heardAt && site && dist2d(h.step.pos, h.bomb) < 22) heardAt = h.step.t
      const steps = careful && site && h.step !== null && sim.time - heardAt < 1.6
      if (o.aim === 'on the floor in front of him' && !site) { const d = now.to; hands.aim(sim, `floor${leg}`, v3(p.pos.x + (d[0] - p.pos.x) * 0.5, 0, p.pos.z + (d[1] - p.pos.z) * 0.5), true) }
      else if (steps) hands.aim(sim, 'steps', up(h.step!.pos))
      else {
        const off = hands.aim(sim, `leg${leg}${side}`, up(now.look), true)
        if (leg === 6 && careful && off < 6 && sim.world.los(sim.eye(1), h.corners[side]) && ++looked >= 14 && side === 0) { side = 1; looked = 0 }
      }
      if (leg === 3) {
        // Told that one is coming: he holds the lane until that is settled.
        laneSince ||= sim.time
        if (quiet < laneSince && sim.time - laneSince < 11) { hands.go(sim, ...flat(h.at(-0.5, 24.6))); return }
      }
      if (leg === 4) {
        // At the end of the lane: the team-mate goes first.
        if (h.mate === 'waiting' || h.mate === 'none') { hands.go(sim, ...flat(h.at(-0.7, 11.4))); return }
        if (o.mate === 'waits until it is quiet' && sim.time - quiet < 8 + (quiet === 0 ? sim.time : 0)) { hands.still(sim); return }
      }
      if (leg >= legs.length - 1 && dist2d(p.pos, h.bomb) < 1.1) {
        hands.counter(sim); sim.input.use = h.clock() !== null && !steps && sim.speedFrac < 0.3
        return
      }
      sim.input.use = false
      if (steps) { hands.counter(sim); return }
      if (hands.go(sim, now.to[0], now.to[1], 'run', leg === legs.length - 1 ? 0.3 : 0.5) && leg < legs.length - 1 && !(leg === 6 && careful && (side === 0 || looked < 14))) leg++
    }
  },
}
