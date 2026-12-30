import type { Actor, Brain, Waypoint } from '../core/actor'
import { brainFor } from '../core/actor'
import type { Body } from '../core/body'
import { eyeOf, headOf, makeBody, sight, speed2d } from '../core/body'
import type { Flash, FlashRec } from '../core/flash'
import { aimToss, dazzle, fly, release } from '../core/flash'
import type { GameId, GameProfile } from '../core/profile'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import { TICK } from '../core/sim'
import type { ShotRec } from '../core/telemetry'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, clamp, dirFrom, dist, dist2d, mad, mix, norm, pitchTo, sub, v3, wrap, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { World, isSolid, span } from '../core/world'
import { duel } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { Orders, Pilot, SetDef, Stage } from '../stage/types'

const REPS = 12, EACH = REPS / 2, NEED = 4
/** Walls one behind the other before the map changes. */
const BLOCK = 4
/** Mine: the player has the flash and he holds the way through. His: he throws one and comes behind it. */
type Kind = 'mine' | 'his'
interface Tier {
  /** Seconds for one fight, the walk to it included. After that he comes to look for the player. */
  limit: number
  /** The one who holds: ms to react, degrees off after a flick, how often he aims at the head, seconds of watching a flash come before he gets out of its way. */
  react: number; error: number; head: number; dodge: number
  /** He holds with his aim already where the player will appear. */
  poised: boolean
  /** In how many of the six there are two of them. */
  two: number
  /** The one who throws: how sharp he is once he comes, and how many seconds after the flash he sets off. In CS2 even someone who turned right away sees white for a moment. */
  level: number; comes: Record<GameId, number>
  /** In how many of the six he throws a second one right behind the first. */
  twice: number
}
const TIERS: Tier[] = [
  { limit: 20, react: 420, error: 0.8, head: 0.3, dodge: 1.05, poised: false, two: 0, level: 1, comes: { cs2: 0.9, val: 0.7 }, twice: 0 },
  { limit: 20, react: 200, error: 0.25, head: 0.95, dodge: 0.85, poised: true, two: 0, level: 2, comes: { cs2: 0.7, val: 0.5 }, twice: 0 },
  { limit: 15, react: 200, error: 0.2, head: 0.95, dodge: 0.72, poised: true, two: 0, level: 3, comes: { cs2: 0.45, val: 0.25 }, twice: 0 },
  { limit: 15, react: 200, error: 0.25, head: 0.95, dodge: 0.66, poised: true, two: 6, level: 4, comes: { cs2: 0.4, val: 0.2 }, twice: 0 },
  { limit: 15, react: 200, error: 0.2, head: 0.95, dodge: 0.62, poised: true, two: 3, level: 4, comes: { cs2: 0.4, val: 0.2 }, twice: 4 },
]
/** Seconds between his two flashes: too short to turn back, see the second one and turn away again. */
const BETWEEN = 0.6
/** He throws once the player is this near to the opening, in metres, and has had it on his screen for a moment. That near there is no wall left to hide behind, and the flash always gets there. */
const NEAR = 7.5
/** After a lost fight he waits so many seconds longer, so that the reason on the screen can be read first. */
const READ = 1.5
/** Someone who knows that a flash is coming keeps his aim on the opening until so many seconds before it goes off. Any earlier, and he would be easy prey for whoever runs in behind a bad throw. */
const DUCK = 0.22
/** Degrees he turns away from it: any further makes no difference in either game, and he has to turn back. */
const TURN = 115
/** Seconds between a win and the next fight. */
const PAUSE = 0.6
/** How white it may still be for someone to see again: the sim's own mark for bots. */
const SEES = 0.35
/** Half of what someone who holds the way through takes in, in degrees. */
const WATCH = 60
/** Seconds until someone hit by the whole of a flash can see again. */
const whole = (p: GameProfile): number => { const z = p.flash.blind(0, 0); return z.hold + z.clear * (1 - SEES) }
/** Less than this share of it is only a glimpse. */
const GLIMPSE = 0.45

const RIGHT: Orders = { toss: 'softly past the edge', own: 'looks away', go: 'as it goes off', his: 'turns away, then straight back', second: 'waits for both' }

// Maps ----------------------------------------------------------------------------------------------------------------

const FAMILIES = ['wall end', 'gate', 'bend'] as const
type Family = (typeof FAMILIES)[number]
/** Height of the walls, and metres from one to the next. */
const H = 3, DEEP = 11
/** Most metres between the place that is called and where he stands. */
const SIDE = 0.6
/** Half the width of a hall, and of a lane in the family with bends. */
const HALL = 7, LANE = 2.7

/** A place on the map to count from. */
interface Frame { x: number; z: number; /** Unit vector to the right of someone who comes to the wall. */ rx: number; rz: number }
/** A throw that works: from where, and the direction. */
export interface Toss { at: V3; yaw: number; pitch: number; soft: boolean }
/** A place to hold the way through from, behind a crate he can look over and duck behind. */
export interface Post {
  at: V3
  /** Beside him, for a second one. */
  mate: V3
  /** Where the call puts him. He stands a little to one side of it. */
  about: V3
  /** Where the team says he is. */
  call: string
  /** The side of the opening that hides him from the player, and the place next to it that he aims at. */
  edge: V3; aim: V3
  /** For scripted players: next to that edge out of his sight, and out in the opening. */
  beside: V3; wide: V3
  toss: Toss
}
export interface Site {
  boxes: Box[]
  /** Middle of the way through the wall. */
  gap: V3
  posts: Post[]
  /** Where the one with the flash waits behind the wall, never quite the same place, his aim next to the edge that hides him, and his way out to the player. */
  hides: { at: V3; look: V3; out: V3[] }[]
  /** How he sees someone who has not come in yet. */
  sees: string
  /** Where the player is put after a death, and which way that faces. */
  start: V3; yaw: number
  /** Metres past the wall. Below 0 on the player's side. */
  past: (p: V3) => number
  /** A place with a view of the opening, for scripted players. */
  stand: V3
  next: Frame
}

/**
 * One soft toss for each post, drawn for someone who holds from the left: metres to the right of the edge, metres before
 * the wall, degrees left of the edge, degrees up. Found by trying a grid of throws on many maps; the test tries them again.
 */
type Row = [number, number, number, number]
const TOSS: Record<GameId, Record<Family, Row[]>> = {
  cs2: { 'wall end': [[-3, -4, -10, 20], [-4, -4, -10, 20], [-1, -5, -10, 30]], gate: [[-4, -4, -10, 20], [-3, -4, -10, 30]], bend: [[-1, -5, 5, 35], [-1, -5, 5, 35]] },
  val: { 'wall end': [[-3, -4, -10, 10], [-4, -4, -10, 10], [-3, -4, -10, 10]], gate: [[-4, -4, -20, 10], [-3, -4, -20, 10]], bend: [[-2.5, -6, 30, 10], [-2.5, -6, 30, 10]] },
}

/** Chest high: he sees over it standing up and is hidden when he ducks. */
const low = (p: GameProfile): number => (p.id === 'cs2' ? 1.26 : 1.46)
/** The crate between him and the opening, an arm's length away. */
const crate = (at: V3, edge: V3, p: GameProfile): Box => {
  const l = dist2d(at, edge), dx = (edge.x - at.x) / l, dz = (edge.z - at.z) / l, r = 0.4, far = r / Math.max(Math.abs(dx), Math.abs(dz)) + 0.38
  return span(at.x + dx * far - r, at.z + dz * far - r, at.x + dx * far + r, at.z + dz * far + r, low(p), 'crate')
}

/** One wall and the way through it, `m` = -1 mirrored. The player comes from v < 0, the others stand at v > 0. */
function site(family: Family, m: 1 | -1, f: Frame, first: boolean, last: boolean, rng: Rng, p: GameProfile): Site {
  /** From metres to the right and metres forward to the map. */
  const P = (u: number, v: number): V3 => v3(f.x + f.rx * m * u + f.rz * v, 0, f.z + f.rz * m * u - f.rx * v)
  const S = (u0: number, v0: number, u1: number, v1: number): Box => { const a = P(u0, v0), b = P(u1, v1); return span(a.x, a.z, b.x, b.z, H) }
  const side = m > 0 ? ['left', 'right'] : ['right', 'left']
  /** `s` = 1 when he stands to the left of the opening and is met round its left edge, -1 on the right. `k`: the side the second one stands on, where he sees no more of the player's side than the first. */
  const post = (u: number, v: number, call: string, eu: number, s: 1 | -1, row: Row, k: number = -s): Post => {
    const [aim, wide] = family === 'bend' ? [[-1.75, 0.35], [-1.9, 0.4]] : [[1.1, 0], [1.6, -0.4]], edge = P(eu, 0.2), l = Math.hypot(eu - u, 0.2 - v), stand = P(eu + s * row[0], row[1]), off = rng.range(-SIDE, SIDE) * (family === 'bend' ? 0.7 : 1)
    /** `d` metres to the side, as seen from the edge. */
    const beside = (d: number): V3 => P(u + ((v - 0.2) * d) / l, v + ((eu - u) * d) / l)
    return {
      at: beside(off), mate: beside(off + k * 1.15), about: P(u, v), call, edge, aim: P(eu + s * aim[0], aim[1]), beside: P(eu - s * 0.7, -1.3), wide: P(eu + s * wide[0], wide[1]),
      toss: { at: stand, yaw: yawTo(stand, P(eu, 0)) + m * s * row[2] * DEG, pitch: row[3] * DEG, soft: true },
    }
  }
  /** Behind the wall next to its edge at `eu`, to the left of the opening with `s` = 1. Nobody can see him there before he is in the opening, and nobody who runs in knows where to aim. */
  const hide = (eu: number, s: 1 | -1, out: V3[]): Site['hides'][number] => { const v = rng.range(1.2, 3.2); return { at: P(clamp(eu - s * (0.9 * v + rng.range(0.1, 1.3)), 0.6 - HALL, 8), v), look: P(eu + s * 0.4, 0), out } }
  const T = TOSS[p.id][family], yaw = yawTo(P(0, 0), P(0, 1)), back = first ? -8 : -9.4
  const done = (x: Omit<Site, 'yaw' | 'past'>): Site => ({ ...x, yaw, past: q => (q.x - f.x) * f.rz - (q.z - f.z) * f.rx, boxes: [...x.boxes, ...x.posts.map(q => crate(q.at, q.edge, p))] })
  if (family === 'bend') {
    // A lane that turns a corner. The next one turns the other way.
    const w = LANE, end = w + DEEP, end0 = P(end, w)
    return done({
      boxes: [S(-w - 0.4, first ? -9 : -DEEP, -w, 2 * w + 0.4), S(-w, 2 * w, end, 2 * w + 0.4), ...(first ? [S(w, -9, w + 0.4, 0), S(-w - 0.4, -9.4, w + 0.4, -9)] : []), ...(last ? [S(w, -0.4, end, 0), S(end, -0.4, end + 0.4, 2 * w + 0.4)] : [])],
      gap: P(0.4, 1.6), stand: P(0, -5.5), start: P(0, back),
      posts: [post(w + 6, 1.1, 'round the corner, halfway down', w, 1, T[0], -1), post(w + 9.5, 4.2, 'round the corner, far down', w, 1, T[1], 1)],
      hides: [hide(w, -1, [P(w - 0.5, 1.4), P(w - 1.6, -0.4)])], sees: 'round the corner',
      next: m > 0 ? { x: end0.x, z: end0.z, rx: -f.rz, rz: f.rx } : { x: end0.x, z: end0.z, rx: f.rz, rz: -f.rx },
    })
  }
  const shell = [S(-HALL - 0.4, first ? -9 : 0, -HALL, DEEP), S(HALL, first ? -9 : 0, HALL + 0.4, DEEP), ...(first ? [S(-HALL - 0.4, -9.4, HALL + 0.4, -9)] : []), ...(last ? [S(-HALL - 0.4, DEEP, HALL + 0.4, DEEP + 0.4)] : [])]
  const on = P(0, DEEP), next = { x: on.x, z: on.z, rx: f.rx, rz: f.rz }
  if (family === 'wall end') {
    const e = rng.range(3.8, 4.3)
    return done({
      boxes: [...shell, S(-HALL, 0, e, 0.4)], next, gap: P((e + HALL) / 2, 0.2), stand: P(e - 1.5, -5.5), start: P(0, back),
      posts: [post(-3.6, 8.2, `far ${side[0]}`, e, 1, T[0]), post(0.6, 9, 'far back, in the middle', e, 1, T[1]), post(-3.8, 4.8, `on the ${side[0]}, close behind the wall`, e, 1, T[2])],
      hides: [hide(e, 1, [P(e + 0.9, 1.1), P(e + 1.3, -0.8)])], sees: 'through the opening',
    })
  }
  const g = rng.range(-1, 1), both = (s: 1 | -1): Post[] => [
    post(-s * 5.6, 8.8, `far ${side[s > 0 ? 0 : 1]}`, g - s * 1.4, s, T[0], s),
    post(-s * 5.6, 5.6, `on the ${side[s > 0 ? 0 : 1]}, halfway back`, g - s * 1.4, s, T[1]),
  ]
  return done({
    boxes: [...shell, S(-HALL, 0, g - 1.4, 0.4), S(g + 1.4, 0, HALL, 0.4)], next, gap: P(g, 0.2), stand: P(g, -5.5), start: P(0, back),
    posts: [...both(1), ...both(-1)],
    hides: [hide(g + 1.4, -1, [P(g + 0.6, 1.2), P(g - 0.3, -0.9)]), hide(g - 1.4, 1, [P(g - 0.6, 1.2), P(g + 0.3, -0.9)])], sees: 'through the opening',
  })
}

/** Seconds someone may watch a throw come for it to count as a good one. The quickest get out of its way after `dodge`. */
const UNSEEN = 0.55
/** What a throw does to someone who looks at the opening: seconds he can watch it come, and seconds until he can see again. */
export function tried(w: World, eye: V3, t: Pick<Toss, 'yaw' | 'pitch' | 'soft'>, at: V3, look: V3, p: GameProfile): { watched: number; blind: number } {
  const g = p.flash, dt = TICK * 2, r = release(eye, t.yaw, t.pitch, t.soft, v3(), w, g), his = eyeOf(makeBody(at), p), yaw = yawTo(at, look)
  const f: Flash = { id: 0, who: 0, pos: r.pos, prev: r.pos, vel: r.vel, bornT: 0, popT: t.soft ? g.fuse.soft : g.fuse.hard, cut: t.soft ? Infinity : g.afterBounce, bounces: 0 }
  let first = Infinity
  for (let now = 0; now < f.popT; now += dt) {
    fly(f, w, g, now, dt)
    if (first === Infinity && Math.abs(wrap(yawTo(his, f.pos) - yaw)) < WATCH * DEG && w.los(his, f.pos)) first = now
  }
  const z = dazzle(f.pos, his, yaw, 0, w, g)
  return { watched: Math.max(0, f.popT - first), blind: z ? z.hold + z.clear * (1 - SEES) : 0 }
}
/** Whether the toss of a post blinds everyone who holds from there, also when the aim is 5 degrees off. */
export const works = (w: World, q: Post, two: boolean, p: GameProfile): boolean =>
  [[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5]].every(([y, up]) => (two ? [q.at, q.mate] : [q.at]).every(at => {
    const o = tried(w, { ...q.toss.at, y: p.eye }, { ...q.toss, yaw: q.toss.yaw + y * DEG, pitch: q.toss.pitch + up * DEG }, at, q.aim, p)
    return o.blind > whole(p) * GLIMPSE && o.watched < UNSEEN
  }))

/** Walls one behind the other, each of them the way to the next. */
export function chain(family: Family, n: number, rng: Rng, p: GameProfile): Site[] {
  const out: Site[] = []
  let f: Frame = { x: 0, z: 0, rx: 1, rz: 0 }, m = rng.sign()
  for (let k = 0; k < n; k++) {
    // Two bends the same way would lead back into the first lane.
    m = family === 'bend' ? (-m as 1 | -1) : rng.sign()
    const s = site(family, m, f, k === 0, k === n - 1, rng, p)
    out.push(s); f = s.next
  }
  return out
}

/** A walk round whatever stands in the way, `r` metres clear of it. It keeps within `m` metres of the two places, and further out only if there is no other way. */
export function walk(w: World, a: V3, b: V3, r: number, m = 3): V3[] {
  const lo = { x: Math.min(a.x, b.x) - m, z: Math.min(a.z, b.z) - m }, hi = { x: Math.max(a.x, b.x) + m, z: Math.max(a.z, b.z) + m }
  const near = w.boxes.filter(q => isSolid(q) && q.min.y < 1 && q.max.y > 0.5 && q.max.x > lo.x && q.min.x < hi.x && q.max.z > lo.z && q.min.z < hi.z)
  const off = (p: V3, q: Box): number => Math.max(q.min.x - p.x, p.x - q.max.x, q.min.z - p.z, p.z - q.max.z)
  // Whoever already stands closer than that to something goes round it at the distance he has.
  const clear = near.map(q => clamp(Math.min(off(a, q), off(b, q)) - 0.01, 0, r))
  const fat = new World(near.map((q, i) => ({ ...q, min: v3(q.min.x - clear[i], 0, q.min.z - clear[i]), max: v3(q.max.x + clear[i], 2, q.max.z + clear[i]) })))
  const within = (p: V3, q: Box): boolean => p.x > q.min.x && p.x < q.max.x && p.z > q.min.z && p.z < q.max.z
  const ok = (q: Box): boolean => !within(a, q) && !within(b, q)
  const open = (p: V3, q: V3): boolean => { const l = dist2d(p, q); return l < 1e-6 || fat.raycast(v3(p.x, 0.6, p.z), v3((q.x - p.x) / l, 0, (q.z - p.z) / l), l, ok, false) === null }
  if (open(a, b)) return [{ ...b }]
  // No corner further out than that: it may lie behind a wall that was not looked at.
  const nodes = [a, b, ...near.flatMap((q, i) => { const e = clear[i] + 0.03; return [v3(q.min.x - e, 0, q.min.z - e), v3(q.min.x - e, 0, q.max.z + e), v3(q.max.x + e, 0, q.min.z - e), v3(q.max.x + e, 0, q.max.z + e)] }).filter(p => p.x > lo.x && p.x < hi.x && p.z > lo.z && p.z < hi.z && !fat.boxes.some(q => within(p, q)))]
  const cost = nodes.map((_, i) => (i ? Infinity : 0)), from = nodes.map(() => -1), left = new Set(nodes.keys())
  while (left.size) {
    let n = -1
    for (const i of left) if (n < 0 || cost[i] < cost[n]) n = i
    left.delete(n)
    if (cost[n] === Infinity || n === 1) break
    for (const i of left) { const c = cost[n] + dist2d(nodes[n], nodes[i]); if (c < cost[i] && open(nodes[n], nodes[i])) { cost[i] = c; from[i] = n } }
  }
  if (from[1] < 0) return m < 40 ? walk(w, a, b, r, m * 2.5) : [{ ...b }]
  const way: V3[] = []
  for (let n = 1; n > 0; n = from[n]) way.unshift({ ...nodes[n] })
  return way
}

// Fights --------------------------------------------------------------------------------------------------------------

/** Someone who holds the way through. */
interface Holder {
  a: Actor
  /** When he first saw the flash, whether he has watched it for long enough to know what it is, and whether he got down behind his crate. */
  saw: number | null; knows: boolean; down: boolean
  /** Seconds from the flash until he can see again. 0: it did nothing to him. */
  blind: number
  /** Not where he was called any more: he left while he could not see. */
  moved: boolean
  /** First line between him and the player after the flash went off. */
  met: number | null
}
/** A flash as the player got it. `white`: seconds from full white to none. `sees`: when he can make things out again. `on`: it went off on his screen. */
interface Pop { t: number; white: number; sees: number; on: boolean; /** He could not have turned any further away. */ least: boolean }
/** What the player hears and sees when a fight starts. Scripted players read nothing else. */
export interface Hint { rep: number; kind: Kind; site: Site; /** Where the call says he is. */ post: Post | null; /** How many flashes he was said to have. */ his: number; since: number }
interface Rep {
  kind: Kind; ok: boolean; why: string
  /** The flash of this fight left the hand. */
  thrown: boolean
  /** What the player's flash did: blinded someone, was seen coming, or neither. Null when none went off before the player died. */
  did: 'blind' | 'seen' | 'nothing' | null
  /** Seconds from the player's flash to the last kill. */
  kill: number | null
  /** What the player got of his own flash, and of the enemy's. */
  own: Pop | null; his: Pop[]
  late: boolean
}
/** Half the width of the screen, in degrees. */
const SCREEN = 52
/** From this share of a whole flash on, it is what cost the fight. A player who turned right away gets less. */
const SPOILT = 0.4

/**
 * Someone whose aim is on the way through already needs no flick when a player comes into it: he shoots as soon as he has
 * reacted. Whoever stands, creeps, is in the air or a few steps away by then gets the first bullet, whoever still runs further off is shot at where the aim was.
 * Only someone who has run past his aim already, because he was still getting up from behind his crate, is followed with it, which takes a moment longer.
 */
function poised(sim: Sim, a: Actor, error: number, rng: Rng): void {
  const t = a.target, now = t ? t.since + t.react : Infinity, p = sim.player
  if (!t || t.flick || sim.time + TICK < now) return
  const eye = eyeOf(a, sim.profile), head = headOf(p, sim.profile), then = mad(head, p.vel, 0.1), off = wrap(yawTo(eye, head) - a.yaw)
  const easy = (sim.speedFrac < 0.4 || !p.ground || dist2d(eye, head) < 5) && sim.world.los(eye, head)
  const past = !easy && Math.abs(off) > 1.2 * DEG && off * wrap(yawTo(eye, then) - yawTo(eye, head)) > 0, at = past ? then : head
  t.flick = {
    y0: a.yaw, p0: a.pitch, t0: now - 0.14, t1: now + (past ? 0.1 + Math.abs(off) / (600 * DEG) : 0.01),
    y1: easy || past ? a.yaw + wrap(yawTo(eye, at) - a.yaw) + rng.gauss(0, error * DEG) : a.yaw, p1: easy || past ? pitchTo(eye, at) + rng.gauss(0, error * 0.7 * DEG) : a.pitch,
  }
}

/** Six of each, never three of a kind in a row. */
function order(rng: Rng): Kind[] {
  for (;;) {
    const k = rng.shuffle([...Array<Kind>(EACH).fill('mine'), ...Array<Kind>(EACH).fill('his')])
    if (!k.some((x, i) => x === k[i + 1] && x === k[i + 2])) return k
  }
}

export const flash: SetDef = {
  skill: 'flash',
  title: 'Wall by wall',
  brief: 'Twelve fights, wall by wall. In six you have a flash and he holds the way through: blind him, go in, kill him. In six he throws one as you come close and comes right behind it: kill him.',
  limit: tier => `${TIERS[tier - 1].limit} s for each fight, walk included. Pass: ${NEED} of ${EACH} with your flash and ${NEED} of ${EACH} against his.${['', '', '', ' Two hold the way through: kill both.', ' Two may hold the way, and he may throw two flashes.'][tier - 1]}`,
  about: `${REPS} fights, ${EACH} of each kind, ${NEED} of each needed. A fight counts when every enemy in it is dead and the player is alive. Nothing else is graded. With the player's flash: the enemy stands behind a chest-high crate where the call says, with his aim beside the edge of the opening that hides him, so from tier 2 up going in without a flash nearly always loses. Once he has watched a flash come for ${TIERS.map(t => t.dodge).join(', ')} s (tiers 1 to 5) he dodges it: just before it goes off he gets down behind the crate and turns away, and right after it he is ready again. So a hard throw straight through the opening does little. One throw works at every wall, because it comes into his view only at the end: from 4 to 5 m before the wall, a soft toss just past that edge, 20 to 35 degrees up (in Valorant from 4 to 6 m, 10 degrees up). Once he is blind he walks to another place nearby and is ready there as soon as he can see. Against his flash: he throws once the player has been within ${NEAR} m of the opening for about a second with the opening on the screen, and ${READ} s later than that after a lost fight. It is in view for about 1.3 s, goes off about 3 m in front of the player, and he comes out behind it. If a wall or a crate kept it from the player's eyes altogether, he stays where he is and is ready for whoever comes in. In CS2 even someone who turned right round sees white for a second. Going in without a flash shows as fights that were over before it went off. A throw he can watch shows as "seen coming", a wrong direction shows as "out of his sight". Waiting until it is safe shows as flashes that blinded him in fights that were lost. In the moments, "first line to the player" means how long after the flash the player came into his view. Not turning away shows as many fights blinded by the enemy's flashes. About 2 s there instead of the whole length means he turned only half way. Turning back too late shows as fights lost against his flash without being blinded.`,
  tiers: ['slow holders, who take long to get out of the way of a flash', 'sharp holders', 'they get out of its way sooner, and he comes faster behind his own', 'two hold the way through, and one flash can catch both', 'two hold it in 3 of 6, and in 4 of 6 he throws two flashes, one right after the other'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1], most = whole(game)
    const shapes = rng.shuffle([...FAMILIES]), kinds = order(rng)
    // In which of the six fights of a kind there are two people, or two flashes.
    const some = (n: number): boolean[] => rng.shuffle(Array.from({ length: EACH }, (_, i) => i < n)), twos = { mine: some(T.two), his: some(T.twice) }
    const double = kinds.map((k, i) => twos[k][kinds.slice(0, i).filter(x => x === k).length])
    const reps: Rep[] = []
    let sites: Site[] = [], moments = 0, last: number | null = null
    const inSight = (b: Body): boolean => sight(sim.world, sim.eye(1), b, game).any
    const go = (a: Actor, to: V3, more: Partial<Waypoint> = {}): void => { a.path = walk(sim.world, a.pos, to, 0.27).map(p => ({ x: p.x, z: p.z, ...more })); a.leg = 0 }
    /** What the player got of a flash that has just gone off. */
    const got = (f: FlashRec): Pop => {
      const z = f.hit.find(x => x.who === 0), eye = sim.eye(1), d = norm(sub(f.pos, eye)), v = dirFrom(sim.player.yaw, sim.player.pitch), best = game.flash.blind(180, dist(eye, f.pos))
      return { t: sim.time, least: !z || z.hold + z.clear < best.hold + best.clear + 0.1, white: z ? z.hold + z.clear : 0, sees: sim.time + (z ? z.hold + z.clear * (1 - SEES) : 0), on: d.x * v.x + d.y * v.y + d.z * v.z > Math.cos(SCREEN * DEG) }
    }

    for (const [i, kind] of kinds.entries()) {
      const k = i % BLOCK, two = double[i]
      if (i && sim.player.alive) await s.wait(PAUSE)
      if (k === 0) {
        sites = chain(shapes[(i / BLOCK) % shapes.length], BLOCK, rng, game)
        s.load(sites.flatMap(x => x.boxes), sites[0].start, sites[0].yaw)
      }
      const here = sites[k], restart = (): void => { sim.actors = []; sim.flashes = []; sim.respawn(here.start, here.yaw) }
      // Someone who is still alive has not found the player in half a minute.
      if (!sim.player.alive || sim.actors.some(a => a.alive)) restart()
      sim.actors = sim.actors.filter(inSight)
      // Whoever comes next is there before he can be seen.
      const hidden = (p: V3): boolean => !inSight(makeBody(p))
      const posts = (): Post[] => here.posts.filter(p => hidden(p.at) && (!two || hidden(p.mate)))
      const free = (): boolean => (kind === 'mine' ? posts() : here.hides.filter(h => hidden(h.at))).length > 0
      if (!(await s.until(free, 6))) restart()
      sim.player.hp = 100
      if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
      sim.flashLeft = kind === 'mine' ? 1 : 0
      const now: Rep = { kind, ok: false, why: '', thrown: false, did: null, kill: null, own: null, his: [], late: false }
      const start = sim.time, late = (): boolean => sim.time > start + T.limit, fired = sim.tele.shots.length
      const settle = (why: string): void => {
        if (reps.includes(now)) return
        now.why = why; now.ok = !why; reps.push(now)
        s.clock?.(null); s.progress(i + 1, REPS, now.ok, why)
      }
      const teach = (truth: string, who: Actor): void => { if (now.why && moments < 3) { moments++; s.moment(`Fight ${i + 1}, ${sim.player.alive ? 'as time ran out' : 'as you were killed'}`, truth, who.id) } }
      const say = (text: string): void => sim.emit({ type: 'cue', name: 'voice', pos: { ...sim.player.pos }, text })
      const clock = (label: () => string): void => s.clock?.({ get label() { return label() }, of: T.limit, left: () => T.limit - (sim.time - start) })
      /** After the time he comes to look for the player, so that nobody stands behind a wall for ever. */
      let steer = 0
      const hunt = (a: Actor): void => { if (a.target || sim.time < steer) return; steer = sim.time + 0.4; a.brain.fov = 90; a.wantCrouch = false; go(a, sim.player.pos) }
      const inside = (): boolean => here.past(sim.player.pos) > -0.9
      const death = (): { t: number; killer: number } => sim.tele.deaths[sim.tele.deaths.length - 1]

      if (kind === 'mine') {
        // Not the same place behind the wall as the last one, and one that a flash can beat.
        const open = posts(), all = rng.shuffle(open.length ? open : here.posts), turn = (p: Post): number => (here.posts.indexOf(p) === last ? 1 : 0)
        const post = all.sort((a, b) => turn(a) - turn(b)).find(p => works(sim.world, p, two, game)) ?? all[0]
        last = here.posts.indexOf(post)
        const brain: Partial<Brain> = { ...brainFor(5), sigma: 0.06, lag: 0.03, react: T.react, error: T.error, headBias: T.head, dodge: 99, fov: WATCH, turn: 540 }
        const men: Holder[] = (two ? [post.at, post.mate] : [post.at]).map(pos => ({ a: sim.spawn({ pos, look: post.aim, brain }), saw: null, knows: false, down: false, blind: 0, moved: false, met: null }))
        s.hint = { rep: i, kind, site: here, post, his: 0, since: start } satisfies Hint
        clock(() => (sim.flashLeft ? 'You have a flash. Time left' : 'Time left'))
        say(`${two ? 'Two of them,' : 'He is'} ${post.call}`)
        const off = sim.on(e => {
          if (e.type !== 'flash' || e.who !== 0) return
          if (e.what === 'throw') now.thrown = true
          const rec = sim.tele.flashes[sim.tele.flashes.length - 1]
          if (e.what !== 'pop' || now.own || rec.bornT < start || !sim.player.alive) return
          now.own = got(rec)
          for (const m of men) { const x = rec.hit.find(y => y.who === m.a.id); m.blind = x && sim.isBlind(m.a) ? x.hold + x.clear * (1 - SEES) : 0 }
          now.did = men.some(m => m.blind > most * GLIMPSE) ? 'blind' : men.some(m => m.down) ? 'seen' : 'nothing'
          const [m] = men, from = sim.time
          if (tier < 3 && m.blind) s.clock?.({ label: 'He is blind', near: true, of: m.blind, left: () => m.blind - (sim.time - from), on: () => m.a.alive && sim.time - from < m.blind })
        })
        let went = false
        try {
          const end = await duel(s, men.map(m => m.a), T.limit + 20, () => {
            const up = sim.flashes.filter(f => f.who === 0), pop = now.own?.t ?? Infinity
            went ||= inside()
            men.forEach((m, j) => {
              const { a } = m
              if (!a.alive) return
              if (T.poised) poised(sim, a, T.error, rng)
              const eye = eyeOf(a, game), inView = (f: Flash): boolean => sim.world.los(eye, f.pos)
              if (m.saw === null && up.some(f => Math.abs(wrap(yawTo(eye, f.pos) - a.yaw)) < WATCH * DEG && inView(f))) m.saw = sim.time
              // He knew early enough that one was coming, even if it has flown past him since.
              if (m.saw !== null && up.length && sim.time >= m.saw + T.dodge) m.knows = true
              if (m.knows && !m.moved) {
                // Down behind the crate, and his back to it as long as the crate does not hide it from him. Nobody turns his back on someone he is shooting at.
                const f = a.target ? undefined : up.find(f => f.popT > sim.time && f.popT < sim.time + DUCK)
                if (f) m.down = true; else if (a.target && up.length) m.down = false
                if (f) { const at = yawTo(eye, f.pos); a.away = inView(f) ? { until: f.popT + 0.02, yaw: wrap(at + (wrap(a.yaw - at) < 0 ? -TURN : TURN) * DEG) } : null }
                a.wantCrouch = !!f || sim.isBlind(a)
              }
              if (sim.time >= pop && m.met === null && sim.player.alive && sight(sim.world, eye, sim.player, game).any) m.met = sim.time
              // Nobody who sees nothing stays where he was seen last, unless he is down behind his crate.
              if (sim.time < pop + 0.3 || m.moved || !m.blind || (m.down && m.blind < most * GLIMPSE)) return
              const to = here.posts.filter(p => p !== post).sort((x, y) => dist2d(x.at, post.at) - dist2d(y.at, post.at))[0]
              m.moved = true; a.wantCrouch = false
              go(a, j ? to.mate : to.at, { gait: 'walk', strafe: true })
            })
            if (late()) {
              now.late = true
              settle(went || men.some(m => m.met !== null || sim.tele.actor(m.a.id).seenT !== null) ? `Time ran out before you killed ${two ? 'them' : 'him'}` : 'Time ran out before you went in')
              for (const m of men) if (m.a.alive) hunt(m.a)
            }
            return false
          })
          const own = now.own as Pop | null, shots = sim.tele.shots.slice(fired)
          if (end.won) { if (own) now.kill = sim.time - own.t; settle('') }
          else if (end.died) settle(whyMine(now, men, men.find(m => m.a.id === death().killer) ?? men[0], death().t, shots, { drawn: sim.flashLeft === 0, inside: inside(), sees: here.sees }, game))
          const at = own && sim.tele.flashes.find(f => f.who === 0 && f.bornT >= start)
          teach(`${two ? 'Two' : 'One'} held the way through, the player had a flash. ${own && at ? `It went off ${dist2d(at.pos, here.gap).toFixed(1)} m from the opening and blinded the player for ${own.white.toFixed(1)} s. ${men.map((m, j) => `${two ? `Holder ${j + 1}` : 'He'} ${m.blind ? `was blind for ${m.blind.toFixed(1)} s` : m.down && m.saw !== null ? `had it in view from ${(own.t - m.saw).toFixed(1)} s before and dodged it` : 'did not see it'}${m.met === null ? '' : `; first line to the player ${(m.met - own.t).toFixed(1)} s after it`}.`).join(' ')}` : now.thrown ? 'It had not gone off yet.' : 'It was not thrown.'} The player fired ${shots.length} times and hit ${shots.filter(x => x.hit).length}.`, men.find(m => m.a.id === (sim.player.alive ? -1 : death().killer))?.a ?? men[0].a)
        } finally { off() }
      } else {
        const list = here.hides.filter(h => hidden(h.at)), hide = rng.pick(list.length ? list : here.hides), has = two ? 2 : 1
        const a = sim.spawn({ pos: hide.at, look: hide.look, brain: { ...brainFor(5), sigma: 0.06, react: T.react, error: T.error, headBias: T.head, dodge: 99, fov: 80, turn: 540 } })
        s.hint = { rep: i, kind, site: here, post: null, his: has, since: start } satisfies Hint
        let left = has, at = Infinity, comes = Infinity, out = false, near = false, back = false
        /** The opening is on the player's screen. */
        const watched = (): boolean => [here.gap, ...here.posts.map(p => p.edge)].some(q => Math.abs(wrap(yawTo(sim.player.pos, q) - sim.player.yaw)) < SCREEN * DEG)
        // The first bullet of the burst that decides the fight, and when he fired last.
        let shot: First = { t: Infinity, off: 0, white: 0, back: false, came: false }, burst = -Infinity
        const popped = (): number => now.his[now.his.length - 1]?.t ?? -Infinity
        clock(() => (left ? `He has ${left > 1 ? 'two flashes' : 'a flash'}. Time left` : 'Time left'))
        say(`He has ${two ? 'two flashes' : 'a flash'}`)
        const beat = rng.range(0.7, 1.5), calm = reps.length && !reps[reps.length - 1].ok ? READ : 0
        const off = sim.on(e => {
          if (e.type === 'shot' && e.who === a.id) {
            if (shot.t === Infinity || (shot.t < popped() && sim.time - burst > 0.5)) shot = { t: sim.time, off: Math.abs(wrap(yawTo(sim.player.pos, a.pos) - sim.player.yaw)) / DEG, white: sim.blind, back, came: out }
            burst = sim.time
          }
          if (e.type !== 'flash' || e.who !== a.id || e.what !== 'pop') return
          // He knows when it goes off and looks away himself.
          a.blind = null
          if (!sim.player.alive) return
          now.his.push(got(sim.tele.flashes[sim.tele.flashes.length - 1]))
          // Whatever he fired before his flash did not decide the fight, unless he is still at it.
          if (sim.time - burst > 0.5) shot.t = Infinity
          back = false
        })
        try {
          const end = await duel(s, [a], T.limit + 20, () => {
            const close = dist2d(sim.player.pos, here.gap) < NEAR, seen = watched()
            near ||= close; back ||= seen && sim.blind < SEES
            // With the back to the opening from the start there would be nothing to turn away from.
            if (left === has) at = close && seen && sim.time >= start + calm ? Math.min(at, sim.time + beat) : Infinity
            if (T.poised && !out) poised(sim, a, T.error, rng)
            if (a.alive && left && sim.time >= at && !a.target) {
              left--; now.thrown = true; at = sim.time + BETWEEN
              sim.botFlash(a, target(sim, a, here.gap, rng))
              // From further inside he sets off sooner, so that he is in the opening after the same time.
              if (!left) comes = sim.time + game.flash.fuse.hard + T.comes[game.id] - (dist2d(hide.at, hide.out[0]) - 2) / game.rifle.speed
            }
            // Whoever took cover from it sees as well as before: he stays where he is and lets the player come.
            if (a.alive && !out && sim.time >= comes && !a.target && now.his.some(x => x.white > 0)) {
              out = true
              Object.assign(a.brain, brainFor(T.level), { dodge: 99, fov: 80, turn: 540 }); a.look = { ...sim.player.pos }
              a.path = hide.out.map(p => ({ x: p.x, z: p.z, strafe: true })); a.leg = 0
            }
            if (late()) { now.late = true; settle(!near ? 'Time ran out before you went near him' : hid(now) ? 'You took cover from his flash, so he did not come, and time ran out' : 'Time ran out before you killed him') }
            if (a.alive && (late() || (out && a.leg >= a.path.length))) hunt(a)
            return false
          })
          if (end.won) settle('')
          else if (end.died) {
            const from = Math.max(sim.tele.actor(a.id).seenT ?? 0, now.his[now.his.length - 1]?.t ?? 0)
            settle(whyHis({ ...now, his: now.his.filter(x => x.t < shot.t) }, two, { shot, shots: sim.tele.shots.slice(fired).filter(x => x.t >= from), inside: inside(), sees: here.sees, lost: end.lost }, game))
          }
          teach(`He had ${two ? 'two flashes' : 'a flash'}. ${now.his.length ? now.his.map((x, j) => `${two ? `Flash ${j + 1}` : 'It'} blinded the player for ${x.white.toFixed(1)} s.`).join(' ') : now.thrown ? 'It had not gone off yet.' : 'He had not thrown it.'}${shot.t < Infinity ? ` He fired first ${now.his.length ? `${Math.abs(shot.t - popped()).toFixed(1)} s ${shot.t < popped() ? 'before the last one went off' : 'after the last one'}, ` : ''}with the player facing ${shot.off.toFixed(0)} degrees away from him.` : ''}`, a)
        } finally { off() }
      }
    }

    const facts: string[] = [], mine = reps.filter(r => r.kind === 'mine'), his = reps.filter(r => r.kind === 'his')
    const a = mine.filter(r => r.ok).length, b = his.filter(r => r.ok).length, did = (d: Rep['did']): number => mine.filter(r => r.did === d).length
    facts.push(`Won ${a} of ${EACH} fights with the player's flash and ${b} of ${EACH} against the enemy's flash. ${NEED} of each are needed.`)
    if (mine.some(r => r.did)) facts.push(`What the player's flashes did. Blinded an enemy: ${did('blind')}. Seen coming and avoided: ${did('seen')}. Out of his sight or at the edge of it: ${did('nothing')}.`)
    const kills = mine.flatMap(r => (r.kill === null || r.did !== 'blind' ? [] : [r.kill]))
    if (kills.length) facts.push(`From a flash that blinded an enemy to the last kill of that fight: ${median(kills).toFixed(1)} s, typically. A whole flash blinds an enemy for ${most.toFixed(1)} s.`)
    const bad = (x: Pop | null | undefined): boolean => !!x && x.white > most * SPOILT
    /** In how many fights a flash caught the player, and for how long that typically was. */
    const caught = (fights: (Pop | null)[][]): string => { const w = fights.filter(y => y.some(bad)).map(y => Math.max(...y.map(z => z?.white ?? 0))); return `${w.length} of ${EACH}${w.length ? `, typically for ${median(w).toFixed(1)} s` : ''}` }
    const second = his.filter(r => bad(r.his[1]) && !bad(r.his[0])).length
    facts.push(`Fights in which the enemy's flash blinded the player: ${caught(his.map(r => r.his))}${second ? ` (in ${second} only the second of two)` : ''}. In which the player's own flash did: ${caught(mine.map(r => [r.own]))}.`)
    const early = mine.filter(r => !r.did && !r.late), slow = reps.filter(r => r.late).length
    if (early.length) facts.push(`Fights with a flash that were over before it went off: ${early.length}, before the player threw it: ${early.filter(r => !r.thrown).length}.`)
    if (slow) facts.push(`The ${T.limit} s ran out in ${slow} of ${REPS} fights.`)
    const but = a < NEED && b < NEED ? `, ${NEED} of each kind needed` : a < NEED ? `, only ${a} of ${EACH} with your flash (${NEED}\u00a0needed)` : b < NEED ? `, only ${b} of ${EACH} against his flash (${NEED}\u00a0needed)` : ''
    return { pass: !but, score: `${a + b} of ${REPS}${but}`, share: (a + b) / REPS, layout: `${shapes[0]} first`, facts }
  },

  orders: {
    toss: { about: 'What he does with his own flash.', options: ['softly past the edge', 'hard, straight through the gap', 'keeps it'] },
    own: { about: 'Where he looks when his own flash goes off.', options: ['looks away', 'watches it'] },
    go: { about: 'When he goes in.', options: ['as it goes off', 'waits until it is surely safe'] },
    his: { about: 'What he does when the other one throws a flash.', options: ['turns away, then straight back', 'keeps looking', 'turns away and stays turned'] },
    second: { about: 'What he does when the other one has two flashes.', options: ['waits for both', 'turns back after the first'] },
  },
  best: () => ({ ...RIGHT }),
  rookie: { toss: 'hard, straight through the gap', own: 'watches it', go: 'as it goes off', his: 'keeps looking', second: 'turns back after the first' },
  lazy: {
    'goes in without it': { ...RIGHT, toss: 'keeps it' },
    'throws it straight through the gap': { ...RIGHT, toss: 'hard, straight through the gap' },
    'waits until it is surely safe': { ...RIGHT, go: 'waits until it is surely safe' },
    'never turns away': { ...RIGHT, his: 'keeps looking' },
    'turns away for too long': { ...RIGHT, his: 'turns away and stays turned' },
  },
  pilot: (o, s) => play(o, s),
}

/** Where his flash goes off: in front of the player, on the side of the opening, high enough to be seen from behind a crate. The first place it really gets to. */
export function target(sim: Sim, a: Actor, gap: V3, rng: Rng): V3 {
  const g = sim.profile.flash, feet = sim.player.pos, eye = { ...feet, y: feet.y + sim.profile.eye }, down = { ...feet, y: feet.y + sim.profile.crouchEye }, from = eyeOf(a, sim.profile), far = dist2d(eye, gap)
  let best = v3(gap.x, 2.4, gap.z)
  for (let i = 0; i < 8; i++) {
    const m = mix(eye, { ...gap, y: eye.y }, clamp(rng.range(2.6, 3.6) + i * 0.4, 0.5, far * 0.7) / far), to = v3(m.x, rng.range(2.3, 2.7), m.z)
    const f: Flash = { id: 0, who: a.id, pos: { ...from }, prev: { ...from }, vel: aimToss(from, to, g), bornT: 0, popT: g.fuse.hard, cut: Infinity, bounces: 0 }
    for (let t = 0; t < f.popT; t += TICK * 2) fly(f, sim.world, g, t, TICK * 2)
    if (i === 0) best = to
    if (dist(f.pos, to) < 0.8 && [eye, down].every(p => sim.world.los(p, f.pos))) return to
  }
  return best
}

// Reasons -------------------------------------------------------------------------------------------------------------

/** Why someone with a flash was killed by `by`, one of those who held the way through. `shots`: the player's in this fight. */
function whyMine(r: Rep, men: Holder[], by: Holder, died: number, shots: ShotRec[], as: { /** The flash was on its way out of the hand. */ drawn: boolean; /** The player stood in the opening or past it. */ inside: boolean; sees: string }, p: GameProfile): string {
  const two = men.length > 1, he = two ? 'one of them' : 'he', He = two ? 'One of them' : 'He', most = whole(p), { own } = r
  if (!r.thrown) return as.drawn ? `${He} killed you before the flash had left your hand` : as.inside ? `You went in without your flash, and ${two ? 'they were' : 'he was'} ready` : `${He} saw you ${as.sees} before you threw your flash`
  if (!own) return as.inside ? 'You went in before your flash went off' : `${He} saw you before your flash went off`
  const met = by.met ?? died, back = own.t + by.blind, enough = most * GLIMPSE
  // It cost the fight unless the player could see for a second or more before he died, or before the other one saw again.
  if (own.white > most * SPOILT && met < own.sees && own.sees > (by.blind < enough ? died : Math.min(died, back)) - 1) return own.on ? `You looked at your own flash and were blind for ${own.white.toFixed(1)} s` : `You did not turn far enough from your own flash: blind for ${own.white.toFixed(1)} s`
  if (by.blind >= enough && men.some(m => !m.a.alive)) return 'You killed one of them, but the other could see again'
  /** Someone whom the flash did not catch. */
  const free = [by, ...men].find(m => m.blind < enough)
  if (free?.down && free.saw !== null) return `${He} saw your flash ${(own.t - free.saw).toFixed(1)} s before it went off, and dodged it`
  if (free && !free.blind) return `Your flash went off where ${he} could not see it`
  const they = two ? 'they' : 'he', then = shots.filter(x => x.t > own.t && x.t < back)
  if (met > back) return `You came ${(met - own.t).toFixed(1)} s after your flash: ${two && men.some(m => met < own.t + m.blind) ? he : they} could see again`
  return `${two ? 'They were' : 'He was'} blind, but you ${!then.length ? 'did not shoot before' : then.some(x => x.hit) ? `did not finish ${two ? 'them' : 'him'} before` : 'missed until'} ${they} could see again`
}

/** The first bullet of the burst that decided the fight: how far the player was turned away from him, in degrees, how white the screen was, whether the player had looked at the opening again, and whether he had set off or shot from where he waited. */
interface First { t: number; off: number; white: number; back: boolean; came: boolean }
/** Not one of his flashes got to the player's eyes. */
const hid = (r: Rep): boolean => r.his.length > 0 && r.his.every(x => !x.white)
/** Why someone was killed by the one who had the flash. `shots`: the player's since he came into view. `lost`: the reason in the words of whyLost. */
function whyHis(r: Rep, two: boolean, as: { shot: First; shots: ShotRec[]; inside: boolean; sees: string; lost: string }, p: GameProfile): string {
  const { shot, shots } = as
  if (!r.his.length) {
    if (!as.inside) return `He saw you ${as.sees} before ${r.thrown ? 'his flash went off' : 'he threw his flash'}`
    return r.thrown ? 'You ran into him before his flash went off' : 'You went in before he threw his flash, and he was ready'
  }
  if (hid(r)) return as.inside ? 'You took cover from his flash, then went in, and he was ready' : `You took cover from his flash, then he saw you ${as.sees}`
  const n = r.his.findIndex(x => shot.t < x.sees + 0.3 && (x.white > whole(p) * SPOILT || (shot.white > SEES && !x.least))), x = r.his[n], which = two && n === 1 ? 'second flash' : 'flash', came = shot.came ? 'came' : 'shot'
  if (x && n === 1 && x.on && !r.his[0].on) return 'You turned back after his first flash and looked at the second'
  if (x) return x.on ? `You looked at his ${which}: blind for ${x.white.toFixed(1)} s when he ${came}` : `You did not turn far enough from his ${which}: blind for ${x.white.toFixed(1)} s`
  // Someone who turned away as he should and was shot from behind the wall stood where he could be seen. Turning back sooner would not have saved him.
  if (shot.off > SCREEN) return shot.came || as.inside ? `You were ${shot.back ? 'looking the other way' : 'still turned away'} when he ${came}` : `He saw you ${as.sees} while you were turned away`
  if (shot.white > SEES) return `Your screen was still white when he ${came}`
  if (shots.some(y => y.hit)) return 'You hit him, but he killed you first'
  return `You saw him${shot.came ? ' come' : ''}, but ${shots.length ? 'you missed and he killed you' : /reloading|empty/.test(as.lost) ? as.lost : 'he shot before you did'}`
}

// Scripted players ----------------------------------------------------------------------------------------------------

/** Plays by the orders, knowing only what the call says and what can be seen. */
function play(o: Record<string, string | number>, s: Stage): Pilot {
  const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
  let rep = -1, way: V3[] = [], goal = '', there = false, pressed = false, sawAt: number | null = null, nextAt = 0, deep = 0, deepAt = 0
  return sim => {
    const h = s.hint as unknown as Hint
    if (h.rep === undefined) return
    const p = sim.player, eye = sim.eye(1), high = sim.profile.headY, { site: here } = h
    if (h.rep !== rep) { rep = h.rep; goal = ''; there = false; pressed = false; sawAt = null; nextAt = 0; deep = 0; deepAt = 0; hands.reset() }
    /** Along the way to a place, and stop there. */
    const to = (name: string, q: V3): boolean => {
      if (goal !== name) { goal = name; way = walk(sim.world, p.pos, q, 0.5) }
      if (way.length > 1) { if (hands.go(sim, way[0].x, way[0].z, 'run', 0.3)) way.shift(); return false }
      if (way.length && !hands.go(sim, way[0].x, way[0].z, 'run', 0.3)) return false
      way = []; hands.counter(sim)
      return speed2d(p) < 0.6
    }
    const face = (name: string, q: V3): number => hands.aim(sim, name, v3(q.x, high, q.z), true)
    // Someone who sees white does not know that anybody is there.
    const foe = sim.blind < SEES ? hands.enemies(sim).find(a => sim.world.los(eye, headOf(a, sim.profile))) : undefined
    if (foe) {
      const head = headOf(foe, sim.profile), off = hands.aim(sim, foe.id, head, true), size = Math.atan2(sim.profile.headR, dist2d(eye, head)) / DEG
      hands.counter(sim); goal = ''
      if (sim.time >= nextAt && off < size * 1.1 && sim.steady) { hands.tap(sim); nextAt = sim.time + 0.17 }
      return
    }
    if (h.kind === 'his') {
      const air = sim.flashes.find(f => f.who !== 0), gone = sim.tele.flashes.filter(f => f.who !== 0 && f.popT > h.since)
      if (air && sawAt === null && sim.world.los(eye, air.pos) && Math.abs(wrap(yawTo(eye, air.pos) - p.yaw)) < 50 * DEG) sawAt = sim.time
      const until = gone.length < (o.second === 'waits for both' ? h.his : 1) ? Infinity : gone[gone.length - 1].popT + (o.his === 'turns away and stays turned' ? 2.2 : 0)
      if (o.his !== 'keeps looking' && sawAt !== null && sim.time > sawAt + 0.24 && sim.time < until) { hands.still(sim); hands.sweep(sim, yawTo(here.gap, eye), 0, 700); return }
      face('gap', here.gap); to('stand', here.stand)
      return
    }
    const post = h.post!, air = sim.flashes.find(f => f.who === 0), gone = sim.tele.flashes.find(f => f.who === 0 && f.bornT > h.since), soft = o.toss === 'softly past the edge'
    if (!air && !gone && o.toss !== 'keeps it') {
      const at = soft ? post.toss.at : here.stand
      if (!there) { face('gap', here.gap); there = to('toss', at); return }
      hands.still(sim)
      const off = hands.aim(sim, 'toss', mad(eye, soft ? dirFrom(post.toss.yaw, post.toss.pitch) : dirFrom(yawTo(eye, here.gap), 2 * DEG), 10), true)
      if (!pressed && off < 1.5 && speed2d(p) < 0.3) pressed = sim.throwFlash(soft)
      return
    }
    if (air) {
      // Up to the edge while it flies.
      if (o.own === 'looks away') hands.sweep(sim, yawTo(air.pos, eye), 0, 700); else hands.aim(sim, 'own', air.pos, true)
      to('beside', post.beside)
      return
    }
    if (gone && o.go !== 'as it goes off' && sim.time < gone.popT + whole(sim.profile) + 0.6) { face('edge', post.edge); to('beside', post.beside); return }
    // Round the edge with the crosshair where he was called, then further in, looking for him where else he could stand.
    const others = [post, ...here.posts.filter(q => q !== post).sort((a, b) => dist2d(a.at, post.at) - dist2d(b.at, post.at))]
    if (deep === 0) { face('post', post.about); if (to('wide', post.wide)) { deep = 1; deepAt = sim.time }; return }
    if (sim.time > deepAt + 0.5) { deep++; deepAt = sim.time }
    face(`look ${deep}`, others[(deep - 1) % others.length].about)
    if (deep > 2) to('gap', here.gap); else hands.still(sim)
  }
}
