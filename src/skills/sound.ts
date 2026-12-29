import type { Actor, Waypoint } from '../core/actor'
import { brainFor } from '../core/actor'
import { aimError, headOf, sight } from '../core/body'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, dist2d, pitchTo, scale, v3, wrap, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef, Stage } from '../stage/types'

// The house: a room with the player in it, and a lane that runs round the outside of its left, front and right walls.
// Doors are short passages with a bend, so the lane itself is never in view. The timing set uses the same house.

export type Wall = 'left' | 'front' | 'right'
const FAMILIES = ['hall', 'corner', 'horseshoe'] as const
type Family = (typeof FAMILIES)[number]

export interface Door {
  wall: Wall
  /** Centre along the wall: x on the front wall, z on the side walls. */
  c: number
  /** Which way along the wall its passage opens to the lane. */
  open: 1 | -1
  /** Where on the lane the passage begins. */
  s: number
  /** Middle of the opening, at head height. */
  spot: V3
}
/** Doors are in lane order, left to right as the player faces the front wall. `s` runs along the lane from 0 at the front middle. */
export interface House { family: string; w: number; d: number; back: number; doors: Door[]; /** Half the length of the lane. */ reach: number; yaw: number }

const LANE = 2.3, PASSAGE = 0.85, HALF = 0.75, ENTRY = 1.75, POST = 1.7
/** Height of the walls. The doors are as high. */
const TOP = 3.4
/** How far behind the edge of the opening he waits: just out of sight. */
const WAIT = 1.25

const spot = (h: House, wall: Wall, u: number, v: number, y = 0): V3 =>
  wall === 'front' ? v3(u, y, -h.d - v) : wall === 'left' ? v3(-h.w - v, y, u) : v3(h.w + v, y, u)
export const laneS = (h: House, wall: Wall, u: number): number =>
  wall === 'front' ? u : (wall === 'left' ? -1 : 1) * (h.w + LANE + u + h.d + LANE)
/** The wall and place along it that a stretch of lane runs behind. */
export const behind = (h: House, s: number): { wall: Wall; u: number } =>
  Math.abs(s) <= h.w + LANE ? { wall: 'front', u: s } : { wall: s < 0 ? 'left' : 'right', u: Math.abs(s) - h.w - 2 * LANE - h.d }
export const laneAt = (h: House, s: number): V3 => { const b = behind(h, s); return spot(h, b.wall, b.u, LANE) }
/** Where on the lane a point is. */
export const laneOf = (h: House, p: V3): number => (Math.abs(p.x) < h.w + LANE - 0.01 ? p.x : laneS(h, p.x < 0 ? 'left' : 'right', p.z))
/** The point on the inside of the wall next to a place on the lane. */
export const onWall = (h: House, s: number, y = 0): V3 => { const b = behind(h, s); return spot(h, b.wall, b.u, 0, y) }
/** Lane points from s0 to s1, corners included, without the first. */
const along = (h: House, s0: number, s1: number): V3[] => {
  const c = h.w + LANE, dir = Math.sign(s1 - s0)
  const turns = [-c, c].filter(k => (k - s0) * dir > 0 && (s1 - k) * dir > 0).sort((a, b) => (a - b) * dir)
  return [...turns, s1].map(s => laneAt(h, s))
}
/** The way from the lane at s0, by way of other lane points, to just behind the edge of a door. */
export const approach = (h: House, s0: number, d: Door, via: number[] = []): V3[] => {
  const stops = [...via, d.s]
  return [...stops.flatMap((s, i) => along(h, i ? stops[i - 1] : s0, s)), spot(h, d.wall, d.c + d.open * ENTRY, PASSAGE), spot(h, d.wall, d.c + d.open * WAIT, PASSAGE)]
}
/** Out of the door and into the room. */
const stepOut = (h: House, d: Door): V3[] => [spot(h, d.wall, d.c + d.open * 0.1, PASSAGE), spot(h, d.wall, d.c, -0.9)]
/** Out of the door and, if nobody shows, on to the crates to look over them. */
export const attack = (h: House, d: Door, gait: Waypoint['gait']): Waypoint[] => {
  const out = stepOut(h, d), at = out[1], l = Math.hypot(at.x, at.z)
  return [...steps(out, gait, { strafe: true }), ...steps([scale(at, 3.6 / l)], 'walk', { strafe: true })]
}
export const lengthOf = (pts: V3[]): number => pts.slice(1).reduce((l, p, i) => l + dist2d(pts[i], p), 0)
export const steps = (pts: V3[], gait: Waypoint['gait'], over: Partial<Waypoint> = {}): Waypoint[] => pts.map(p => ({ x: p.x, z: p.z, gait, ...over }))

/** Build a house from its doors, given as places on the left and front walls and, past the corner, the right one. Half the houses are mirrored. */
export function buildHouse(rng: Rng, family: string, w: number, d: number, at: [Wall, number][], middle: number): House {
  const flip = rng.sign(), h: House = { family, w, d, back: 4.5, doors: [], reach: 0, yaw: 0 }
  h.doors = at.map(([wall0, c0]): Door => {
    const wall = flip > 0 || wall0 === 'front' ? wall0 : wall0 === 'left' ? 'right' : 'left', c = wall === 'front' ? c0 * flip : c0
    // Open toward the middle: from his post the player always looks past the bend, never through it.
    const open = wall !== 'front' ? 1 : Math.abs(c) < 0.8 ? rng.sign() : c > 0 ? -1 : 1
    return { wall, c, open, s: laneS(h, wall, c + open * ENTRY), spot: spot(h, wall, c, 0.2, middle) }
  }).sort((a, b) => a.s - b.s)
  h.reach = laneS(h, 'right', h.back - 1)
  const yaws = h.doors.map(o => yawTo(v3(), o.spot))
  h.yaw = (Math.max(...yaws) + Math.min(...yaws)) / 2
  return h
}

/** Sizes for the houses of one set. Each is about a metre deeper than the one before it, so no door is ever in an old place. */
export const sizes = (rng: Rng, n: number, spread: number): number[] => rng.shuffle(Array.from({ length: n }, (_, i) => 1 + spread * (i / (n - 1) - 0.5)))

export function makeHouse(rng: Rng, family: Family, doors: 3 | 4, middle: number, size: number): House {
  const j = (c: number, r: number): number => c + rng.range(-r, r), wide = doors === 4
  const [w, d] = family === 'hall' ? (wide ? [16, 7] : [12, 8]) : family === 'corner' ? [9, 9] : [8.5, 9]
  const at: [Wall, number][] = family === 'hall' ? (wide ? [['front', j(-13, 0.5)], ['front', j(-3.2, 0.2)], ['front', j(3.2, 0.2)], ['front', j(13, 0.5)]] : [['front', j(-8.5, 0.6)], ['front', j(0, 0.5)], ['front', j(8.5, 0.6)]])
    : family === 'corner' ? [...(wide ? [['left', j(0.6, 0.3)] as [Wall, number]] : []), ['left', j(-6.4, 0.3)], ['front', j(-1.2, 0.4)], ['front', j(6.4, 0.4)]]
      : wide ? [['left', j(-2.8, 0.5)], ['front', j(-3.9, 0.3)], ['front', j(3.9, 0.3)], ['right', j(-2.8, 0.5)]] : [['left', j(-3, 0.8)], ['front', j(0, 0.6)], ['right', j(-3, 0.8)]]
  return buildHouse(rng, family, w * size, d * size, at.map(([wall, c]) => [wall, c * size]), middle)
}

/** A narrow gap in the inside wall, from floor to top: its place, counted like the lane, and half its width. */
export interface Slit { s: number; half: number }
/** Walls, passages and the crates the player stands between. */
export function houseBoxes(h: House, slits: Slit[] = [], smoked: Door[] = []): Box[] {
  const out: Box[] = [], H = TOP, slab = (wall: Wall, u0: number, v0: number, u1: number, v1: number, top = H, mat: Box['mat'] = 'wall'): void => {
    const a = spot(h, wall, u0, v0), b = spot(h, wall, u1, v1)
    out.push(span(a.x, a.z, b.x, b.z, top, mat))
  }
  const holes = slits.map(q => ({ ...behind(h, q.s), half: q.half }))
  for (const wall of ['left', 'front', 'right'] as const) {
    const [from, to] = wall === 'front' ? [-h.w - 0.4, h.w + 0.4] : [-h.d, h.back]
    const cuts = [...h.doors.map(d => ({ wall: d.wall, u: d.c, half: HALF })), ...holes].filter(o => o.wall === wall).sort((a, b) => a.u - b.u)
    let u = from
    for (const c of cuts) { slab(wall, u, 0, c.u - c.half, 0.4); u = c.u + c.half }
    slab(wall, u, 0, to, 0.4)
    slab(wall, wall === 'front' ? -h.w - 3.4 : -h.d - 3, 3, wall === 'front' ? h.w + 3.4 : h.back + 0.4, 3.4)
  }
  for (const d of h.doors) {
    slab(d.wall, d.c - d.open * (HALF + 0.2), 1.35, d.c + d.open * (HALF + 0.6), 1.55)
    slab(d.wall, d.c - d.open * (HALF + 0.2), 0.4, d.c - d.open * HALF, 1.35)
  }
  for (const d of smoked) slab(d.wall, d.c - 1.1, -0.9, d.c + 1.1, 0.7, 2.8, 'smoke')
  out.push(span(-h.w - 3.4, h.back, h.w + 3.4, h.back + 0.4, H))
  for (const [x0, z0, x1, z1] of [[-1, -1, 1, -1], [-1, 1, 1, 1], [-1, -1, -1, 1], [1, -1, 1, 1]]) {
    const g = (a: number, b: number): [number, number] => (a === b ? [a * POST, a * (POST + 0.35)] : [a * (POST + 0.35), b * (POST + 0.35)])
    const [xa, xb] = g(x0, x1), [za, zb] = g(z0, z1)
    out.push(span(xa, za, xb, zb, 1.1, 'crate'))
  }
  return out
}
/**
 * Is he in the player's line of sight? Also keeps his shooting sane: he stops to shoot only once he is clear of the door, or
 * he would fire into its edge, and he lets go after ten bullets, or his spray would stay above the player for good.
 */
export const inView = (sim: Sim, a: Actor): boolean => {
  if (!a.alive) return false
  const s = sight(sim.world, sim.eye(1), a, sim.profile)
  a.brain.stopToShoot = s.share > 0.75
  if (a.burst > 9) { a.burst = 0; a.nextShot = sim.time + sim.profile.rifle.recover }
  return s.any
}
export const inPost = (sim: Sim): boolean => Math.max(Math.abs(sim.player.pos.x), Math.abs(sim.player.pos.z)) < POST + 0.5

const BACK = 4
export const BACK_LIMIT = `Be back between the crates within ${BACK} s after a fight.`
/** Between two fights: back to the crates on foot, or put there after a death or when the time is up. */
export async function back(s: Stage, yaw: number): Promise<void> {
  const { sim } = s, since = sim.time
  if (sim.player.alive) {
    if (inPost(sim)) return
    s.clock?.({ label: 'Get back between the crates', of: BACK, left: () => BACK - (sim.time - since) })
    const there = await s.until(() => inPost(sim), BACK)
    s.clock?.(null)
    if (there) return
  }
  sim.respawn(v3(), yaw)
}

/** Degrees to each side of the middle of a door that count as on it. That covers the whole opening from anywhere between the crates. */
export const ON_DOOR = 10
export const ON_DOOR_LIMIT = `On a door: within ${ON_DOOR} degrees of its middle.`
/** Seconds after a fight in which nobody has to be covered: the player cannot have turned yet. */
export const TURN = 0.9
/** The door the crosshair is on, or -1: anywhere from the floor to the top of the opening. */
export const doorAimedAt = (sim: Sim, h: House): number => {
  const v = sim.viewAngles(), eye = sim.eye(1), up = v.pitch / DEG
  let best = -1, least = ON_DOOR
  h.doors.forEach((d, k) => {
    const side = Math.abs(aimError(eye, v.yaw, v.pitch, d.spot).yaw)
    if (side > least || up < pitchTo(eye, { ...d.spot, y: 0 }) / DEG - 2 || up > pitchTo(eye, { ...d.spot, y: TOP }) / DEG + 2) return
    best = k; least = side
  })
  return best
}

/** Shoot whoever is in view, nearest to the crosshair first, and turn to gunfire from the side. True while there is someone. */
export function shootBack(sim: Sim, hands: Hands, mind: { next: number }, ready: boolean): boolean {
  const v = sim.viewAngles(), eye = sim.eye(1), foe = hands.enemies(sim).sort((a, b) => aimError(eye, v.yaw, v.pitch, headOf(a, sim.profile)).total - aimError(eye, v.yaw, v.pitch, headOf(b, sim.profile)).total)[0]
  if (!foe) {
    const loud = sim.actors.find(a => a.alive && sim.tele.actor(a.id).shotsAtPlayer > 0)
    if (loud) hands.aim(sim, loud.id, headOf(loud, sim.profile))
    return loud !== undefined
  }
  const off = hands.aim(sim, foe.id, hands.head(sim, foe), ready)
  // On his body, however far away he is.
  if (off < Math.atan(0.2 / dist2d(eye, foe.pos)) / DEG && sim.time >= mind.next) { hands.tap(sim); mind.next = sim.time + 0.17 }
  return true
}

/** Doors with a next door close by, and the way to it. */
const hops = (h: House): [number, 1 | -1][] => h.doors.flatMap((d, k) => ([1, -1] as const).filter(dir => h.doors[k + dir] && Math.abs(h.doors[k + dir].s - d.s) < 12).map((dir): [number, 1 | -1] => [k, dir]))

const REPS = 12
const BAR = 9
/** Rounds before the house changes. */
const BLOCK = 3

type Kind = 'one' | 'two' | 'reload' | 'walks on'
/** Two kinds of rep per tier, six of each. */
const TIERS: readonly { doors: 3 | 4; kinds: [Kind, Kind]; pause: [number, number]; back: number; level: number }[] = [
  { doors: 3, kinds: ['one', 'one'], pause: [0.7, 1], back: 0, level: 0 },
  { doors: 4, kinds: ['one', 'one'], pause: [0.5, 0.9], back: 0.35, level: 1 },
  { doors: 4, kinds: ['one', 'two'], pause: [0.5, 0.9], back: 0.35, level: 1 },
  { doors: 4, kinds: ['two', 'reload'], pause: [0.7, 1], back: 0.35, level: 1 },
  { doors: 4, kinds: ['one', 'walks on'], pause: [0.6, 1], back: 0, level: 2 },
]

interface Heard { t: number; what: 'step' | 'reload'; pos: V3 }
interface Hint { rep: number; house: House; heard: Heard[] }
/** Where the crosshair was when it was not on his door, and what the player is told about it, with the angle from the crosshair to him. */
const MISSES = {
  stayed: ['still on the door of the other one', a => `You were still on the first man's door, ${a} from the next one`],
  stopped: ['on the door where his steps had stopped', a => `You aimed where his steps stopped, but he had walked on, ${a} away`],
  reload: ['on the door with the reload', a => `You aimed at the reload, but the runner came out first, ${a} away`],
  first: ['on the door where his steps began', a => `You aimed where his steps began, ${a} from where he came out`],
  passed: ['on a door he had already run past', a => `You aimed at a door he had already run past, ${a} from him`],
  other: ['on some other door', a => `You aimed at a different door, ${a} from where he came out`],
  none: ['on no door', a => `Your crosshair was not on any door when he came out, ${a} from him`],
} as const satisfies Record<string, readonly [string, (angle: string) => string]>
type Miss = keyof typeof MISSES
interface Foe { bot: Actor; door: number; /** Doors nearest to where he was first and last heard, and when he went quiet. */ first: number; last: number; quietAt: number; seen: { miss: Miss | null; /** Degrees from the crosshair to him: to the side, and in all. */ off: number; total: number; lead: number; /** He showed during another fight, so his door does not count. */ excused: boolean } | null }

export const sound: SetDef = {
  skill: 'sound',
  title: 'Behind the walls',
  brief: 'Sound on: listen to the steps behind the walls. Whoever runs there steps out of a door and shoots. A round counts when you stay between the crates, your crosshair is already on his door as he comes out, and you win the fight.',
  limit: () => `${ON_DOOR_LIMIT} ${BACK_LIMIT} Pass: ${BAR} of ${REPS}.`,
  about: `${REPS} rounds, ${BAR} needed, in four houses. The doors are at least 25 degrees apart. A round counts when, for everyone who steps out, the crosshair was on his door at the instant he came into view (within ${ON_DOOR} degrees of its middle to the side, at any height of the opening), and the player killed them all and lived. Someone who shows while the player is still fighting the one before him, or within ${TURN} s of killing that one, is not checked and only has to be killed. Everyone shoots back and the fight runs until someone is dead. Running can be heard, walking cannot. The facts name where the crosshair was instead: at the door where the steps began (stopped listening early), at a door he ran past, still at the door of the first of two, at the reload (took a decoy cue over the steps), or where the steps stopped (tier 5: took silence for standing still). "On no door" means the crosshair waited for the eyes. Someone who reloads cannot come out for about 2.5 s. At tier 5, someone who is not out about a second and a half after the steps stop has walked on, silently, to the next door the way he was running.`,
  tiers: ['one runner, 3 doors', 'one runner, 4 doors, he may turn round', 'as tier 2, and half the rounds have two runners', 'two runners, or one runner while someone else reloads behind another door', 'half the time his steps stop and he walks silently to the next door'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1], family = rng.pick(FAMILIES), v = game.rifle.speed
    const kinds = rng.shuffle(Array.from({ length: REPS }, (_, i) => T.kinds[i % 2])), scales = sizes(rng, REPS / BLOCK, 0.3)
    let good = 0, apart = 0, right = 0, rightWon = 0, wrong = 0, wrongWon = 0, left = 0, died = 0, latest = -1
    const offs: number[] = [], leads: number[] = [], misses = new Map<Miss, number>(), byKind = new Map<Kind, [number, number]>()
    let h = makeHouse(rng, family, T.doors, game.headY, scales[0]), heard: Heard[] = []
    const quiet = sim.on(e => {
      if ((e.type !== 'step' && e.type !== 'reload') || e.who === 0) return
      const pos = e.type === 'step' ? e.pos : sim.actors.find(a => a.id === e.who)?.pos
      if (pos && dist2d(pos, sim.player.pos) < game.stepRange) heard.push({ t: sim.time, what: e.type, pos: { ...pos } })
    })
    try {
      for (let i = 0; i < REPS; i++) {
        const kind = kinds[i], brain = brainFor(T.level, { fov: 80 })
        if (i % BLOCK === 0) {
          if (i) h = makeHouse(rng, family, T.doors, game.headY, scales[i / BLOCK])
          s.load(houseBoxes(h), v3(), h.yaw)
          latest = -1
        } else await back(s, h.yaw)
        sim.actors = []
        sim.player.hp = 100
        if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
        heard = []
        s.hint = { rep: i, house: h, heard } satisfies Hint
        const foes: Foe[] = [], free = h.doors.map((_, k) => k).filter(k => k !== latest)
        /** Someone who runs to a door from one side, waits behind its edge and steps out. */
        const runner = (door: number, dir: 1 | -1, pause: number, turn: boolean): { len: number; go: (delay: number) => void } => {
          const d = h.doors[door], s0 = d.s - dir * (turn ? rng.range(6, 8) : T.level > 1 ? rng.range(8, 11) : rng.range(9, 13))
          const via = turn ? [d.s + dir * rng.range(3, 4)] : [], start = laneAt(h, s0), way = approach(h, s0, d, via), len = lengthOf([start, ...way])
          const to = kind === 'walks on' ? door + dir : door, path = steps(way, 'run')
          Object.assign(path[path.length - 1], { wait: pause, look: v3() })
          if (to !== door) {
            path.push(...steps([spot(h, d.wall, d.c + d.open * ENTRY, PASSAGE), laneAt(h, d.s), ...approach(h, d.s, h.doors[to])], 'walk'))
            path[path.length - 1].look = v3()
          }
          return {
            len, go: delay => {
              const bot = sim.spawn({ pos: start, delay, path: [...path, ...attack(h, h.doors[to], to === door ? 'run' : 'walk')], brain })
              // Put the last footfall at the place where he stops, whatever the length of the run.
              bot.stride = Math.max(0, 1.72 - (len % 1.72)) + 0.05
              const near = h.doors.reduce((b, o, k) => (Math.abs(o.s - s0) < Math.abs(h.doors[b].s - s0) ? k : b), 0)
              foes.push({ bot, door: to, first: near, last: door, quietAt: sim.time + delay + len / v, seen: null })
            },
          }
        }
        const pause = rng.range(...T.pause)
        let bell: { at: number; who: Actor } | null = null
        if (kind === 'two') {
          // Never next to each other, so that the two can be told apart by ear.
          const [a, b] = rng.pick([[0, 2], [0, 3], [1, 3], [2, 0], [3, 0], [3, 1]].filter(([k]) => k !== latest)), way = (x: number, y: number): 1 | -1 => (x < y ? 1 : -1)
          const long = rng.range(0.95, 1.15), one = runner(a, way(a, b), long, false), two = runner(b, way(b, a), pause, false)
          const gap = rng.range(1.7, 2.2) + long - pause, d2 = one.len / v + gap - two.len / v
          one.go(0.2 + Math.max(0, -d2)); two.go(0.2 + Math.max(0, d2))
        } else {
          // A silent walk round a corner of the house would take too long, so he only goes on to a door that is close. Which doors those are must not tell the two kinds apart.
          const [door, dir] = tier === 5 ? rng.pick(hops(h).filter(([k, to]) => (kind === 'walks on' ? k + to : k) !== latest)) : [rng.pick(free), rng.sign()] as const
          const one = runner(door, dir, pause, rng.chance(T.back))
          one.go(0.2)
          if (kind === 'reload') {
            const k = rng.pick(h.doors.map((_, q) => q).filter(q => q !== door)), d = h.doors[k], at = 0.2 + one.len / v - rng.range(0.1, 0.5)
            const who = sim.spawn({ pos: approach(h, d.s, d).pop()!, look: v3(), delay: at + rng.range(2.8, 3.1), path: attack(h, d, 'run'), brain })
            bell = { at: sim.time + at, who }
            foes.push({ bot: who, door: k, first: k, last: k, quietAt: sim.time + at, seen: null })
          }
        }
        let on = -1, onAt = sim.time, strayed = false
        const look = (f: Foe): void => {
          const view = sim.viewAngles(), eye = sim.eye(1), e = aimError(eye, view.yaw, view.pitch, headOf(f.bot, game)), off = Math.abs(e.yaw)
          const excused = foes.some(q => { const killed = sim.tele.actor(q.bot.id).killedT; return q !== f && q.seen && (killed === null ? inView(sim, q.bot) : sim.time - killed < TURN) })
          const between = (a: number, b: number): boolean => (h.doors[on].s - h.doors[a].s) * (h.doors[on].s - h.doors[b].s) < 0
          const miss: Miss | null = excused || on === f.door || (off <= ON_DOOR && Math.abs(e.pitch) <= ON_DOOR) ? null : on < 0 ? 'none'
            : foes.some(q => q !== f && q.seen && q.door === on) ? 'stayed' : on === f.last ? 'stopped'
            : kind === 'reload' && on === foes[1].door ? 'reload' : on === f.first ? 'first' : between(f.first, f.door) ? 'passed' : 'other'
          latest = f.door
          f.seen = { miss, off, total: e.total, excused, lead: miss === null && on === f.door ? sim.time - onAt : 0 }
          if (miss) s.moment(`Round ${i + 1}, as he stepped out`, `Crosshair ${MISSES[miss][0]}, ${Math.round(e.total)} degrees from him. Doors are numbered left to right: he came out of ${f.door + 1}. ${kind === 'reload' && f === foes[1] ? 'He reloaded there' : `His steps began nearest ${f.first + 1} and stopped at ${f.last + 1}`}, ${(sim.time - f.quietAt).toFixed(1)} s earlier.`, f.bot.id)
        }
        const end = await duel(s, foes.map(f => f.bot), 600, () => {
          if (bell && sim.time >= bell.at) { sim.emit({ type: 'reload', who: bell.who.id }); bell = null }
          const now = doorAimedAt(sim, h)
          if (now !== on) { on = now; onAt = sim.time }
          if (!inPost(sim)) strayed = true
          const shown = foes.filter(f => inView(sim, f.bot))
          for (const f of shown) if (!f.seen) look(f)
          return strayed && !shown.length
        })
        // Whoever is still about has lost him. He leaves unseen.
        if (strayed) sim.actors = sim.actors.filter(a => !a.alive || inView(sim, a))
        const bad = foes.find(f => f.seen?.miss)?.seen
        // Only when it is true of whoever hit him.
        const ready = foes.every(f => !sim.tele.actor(f.bot.id).hitsOnPlayer || (f.seen && !f.seen.excused))
        const why = strayed ? 'You left the crates before the fight was over' : bad?.miss ? MISSES[bad.miss][1](`${Math.round(bad.total)} degrees`)
          : end.died ? `${ready ? 'You were on his door, but he' : 'He'} killed you: ${end.lost}` : end.won ? '' : 'You did not kill everyone who came out', ok = why === ''
        if (ok) good++
        if (strayed) left++
        if (end.died) died++
        for (const f of foes) {
          if (!f.seen) continue
          if (f.seen.excused) { apart++; continue }
          offs.push(f.seen.off)
          if (f.seen.miss) { wrong++; if (!f.bot.alive) wrongWon++; misses.set(f.seen.miss, (misses.get(f.seen.miss) ?? 0) + 1) }
          else { right++; if (!f.bot.alive) rightWon++; leads.push(f.seen.lead) }
        }
        const k = byKind.get(kind) ?? [0, 0]
        byKind.set(kind, [k[0] + (ok ? 1 : 0), k[1] + 1])
        s.progress(i + 1, REPS, ok, why)
        await s.wait(0.4)
        await fallen(s)
      }
    } finally { quiet() }
    const facts: string[] = []
    if (right + wrong) facts.push(`Crosshair already on the right door for ${right} of the ${right + wrong} people who stepped out${apart ? `, not counting ${apart} who came during another fight` : ''}.`)
    const NAMES: Record<Kind, string> = { one: 'one runner who stopped at his door', two: 'two runners', reload: 'a runner and a reload', 'walks on': 'steps that stopped, then a silent walk to the next door' }
    if (byKind.size > 1) facts.push(`Rounds won, by what there was to hear: ${[...byKind].map(([k, [a, b]]) => `${NAMES[k]} ${a} of ${b}`).join('; ')}.`)
    if (wrong) facts.push(`For the other ${wrong} it was ${[...misses].sort((a, b) => b[1] - a[1]).map(([m, c]) => `${MISSES[m][0]} (${c})`).join(', ')}.`)
    if (died) facts.push(`Died in ${died} of ${REPS} rounds.`)
    if (right >= 6 && wrong >= 6) facts.push(`Killed with the crosshair on his door as he came out: ${rightWon} of ${right}. With it elsewhere: ${wrongWon} of ${wrong}.`)
    if (offs.length) facts.push(`Median angle from the crosshair to him as he came into view: ${Math.round(median(offs))} degrees.`)
    if (leads.length) facts.push(`When the door was right, the crosshair had been on it for a median ${median(leads).toFixed(1)} s.`)
    if (left) facts.push(`Rounds in which the player left the crates: ${left}.`)
    return { pass: good >= BAR, score: `${good} of ${REPS}`, share: good / REPS, layout: family, facts, also: right >= 8 ? { first: rightWon / right } : {} }
  },

  orders: {
    listen: { about: 'What he puts the crosshair on.', options: ['the door nearest the latest steps', 'the door nearest the first steps', 'one door the whole time', 'the middle, until he sees someone'] },
    quiet: { about: 'What he does when the steps stop and nobody comes out.', options: ['after a second and a half, the next door the way he ran', 'stay on that door', 'the next door at once'] },
    two: { about: 'Which of two runners he takes first.', options: ['the one whose steps stopped first', 'the one he heard last'] },
    reload: { about: 'What he does when he hears a reload.', options: ['finish with the steps first', 'aim at the reload', 'ignore it'] },
  },
  best: () => ({ listen: 'the door nearest the latest steps', quiet: 'after a second and a half, the next door the way he ran', two: 'the one whose steps stopped first', reload: 'finish with the steps first' }),
  rookie: { listen: 'the door nearest the first steps', quiet: 'stay on that door', two: 'the one he heard last', reload: 'aim at the reload' },
  lazy: {
    'holds one door': { listen: 'one door the whole time', quiet: 'stay on that door', two: 'the one he heard last', reload: 'ignore it' },
    'watches the middle': { listen: 'the middle, until he sees someone', quiet: 'stay on that door', two: 'the one he heard last', reload: 'ignore it' },
    'never waits': { listen: 'the door nearest the latest steps', quiet: 'the next door at once', two: 'the one he heard last', reload: 'aim at the reload' },
  },
  pilot(o, s) {
    const rng = s.rng.fork(), hands = new Hands(rng.fork())
    /** One source as he hears it: a bearing that is off by about 10 degrees, and when. */
    interface Track { bias: number; yaw: number; from: number; seen: { t: number; yaw: number }[]; last: number; reload: number | null; door: number; done: boolean }
    let rep = -1, read = 0, tracks: Track[] = [], choice = -1, held = 0
    const mind = { next: 0 }, gone = new Set<number>()
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.rep === undefined) return
      if (h.rep !== rep) { rep = h.rep; read = 0; tracks = []; choice = -1; mind.next = 0; gone.clear(); held = rng.int(0, h.house.doors.length - 1); hands.reset() }
      const { doors } = h.house, eye = sim.eye(1), yaws = doors.map(d => yawTo(eye, d.spot))
      const nearest = (yaw: number): number => yaws.reduce((b, y, k) => (Math.abs(wrap(y - yaw)) < Math.abs(wrap(yaws[b] - yaw)) ? k : b), 0)
      for (; read < h.heard.length; read++) {
        const e = h.heard[read], real = yawTo(eye, e.pos)
        // Straight ahead both ears agree, so he places it better than something off to the side.
        const vague = 0.6 + 0.4 * Math.min(1, Math.abs(wrap(real - sim.player.yaw)) / (40 * DEG)), yaw = real + rng.gauss(0, e.what === 'step' ? 8 : 4) * vague * DEG
        let t = e.what === 'reload' ? undefined : tracks.filter(q => q.reload === null && Math.abs(wrap(q.yaw - yaw)) < 45 * DEG && e.t - q.last < 2.5).sort((a, b) => Math.abs(wrap(a.yaw - yaw)) - Math.abs(wrap(b.yaw - yaw)))[0]
        if (!t) { t = { bias: rng.gauss(0, 6) * DEG, yaw: 0, from: 0, seen: [], last: e.t, reload: e.what === 'reload' ? e.t : null, door: -1, done: false }; t.yaw = t.from = wrap(yaw + t.bias * vague); tracks.push(t) } else t.yaw = wrap(t.yaw + wrap(yaw + t.bias * vague - t.yaw) * 0.65)
        t.last = e.t; t.seen.push({ t: e.t, yaw: t.yaw })
      }
      for (const a of sim.actors) if (!a.alive && !gone.has(a.id)) { gone.add(a.id); const d = nearest(yawTo(eye, a.pos)), t = tracks.filter(q => !q.done).sort((p, q) => Math.abs(p.door - d) - Math.abs(q.door - d))[0]; if (t) for (const q of tracks) if (q === t || q.door === d) q.done = true }
      for (const t of tracks) {
        t.door = nearest(o.listen === 'the door nearest the first steps' ? t.from : t.yaw)
        const still = sim.time - t.last, path = t.seen.slice(-4), way = path.length > 1 ? Math.sign(wrap(path[0].yaw - path[path.length - 1].yaw)) : 0
        const after = o.quiet === 'the next door at once' ? 0.4 : o.quiet === 'stay on that door' ? Infinity : 1.7
        if (t.reload === null && still > after) t.door = Math.max(0, Math.min(doors.length - 1, t.door + way))
      }
      if (shootBack(sim, hands, mind, true)) return
      hands.hold(sim, false)
      const open = tracks.filter(t => !t.done), run = open.filter(t => t.reload === null), bell = open.find(t => t.reload !== null)
      const now = sim.time, silent = (t: Track): boolean => now - t.last > 0.42
      let t: Track | undefined = o.two === 'the one he heard last' ? run.sort((a, b) => b.last - a.last)[0] : run.sort((a, b) => Number(silent(b)) - Number(silent(a)) || (silent(a) ? a.last - b.last : a.seen[0].t - b.seen[0].t))[0]
      if (bell && (o.reload === 'aim at the reload' || (o.reload === 'finish with the steps first' && !t))) t = bell
      if (o.listen === 'one door the whole time') choice = held
      else if (o.listen === 'the middle, until he sees someone') choice = -1
      else if (t) choice = t.door
      if (choice >= 0) hands.aim(sim, `door ${choice}`, doors[choice].spot)
      else hands.sweep(sim, h.house.yaw)
    }
  },
}
