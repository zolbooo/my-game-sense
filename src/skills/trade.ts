import { brainFor } from '../core/actor'
import type { Actor } from '../core/actor'
import { eyeOf, headOf, sight } from '../core/body'
import type { Body } from '../core/body'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, clamp, dist2d, v3, wrap, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef } from '../stage/types'

const REPS = 10
const BAR = 7
/** Sites one behind the other before the map changes, one more on the last map. */
const BLOCK = 3
/** One gun: go in on him. Two guns: the other one watches the body. Two guns that both have to reload: nobody can shoot for a moment. */
type Kind = 'one gun' | 'two guns' | 'reload'
/** Seconds from the team-mate's death to the kill, metres to them at first contact, degrees between the two as the shooter sees them. */
const TIERS = [
  { window: 3, near: 0, far: 8, angle: 0, level: 1, kinds: { 'one gun': 10, 'two guns': 0, reload: 0 } },
  { window: 2.2, near: 2, far: 6, angle: 4, level: 2, kinds: { 'one gun': 10, 'two guns': 0, reload: 0 } },
  { window: 1.8, near: 2, far: 6, angle: 5, level: 3, kinds: { 'one gun': 10, 'two guns': 0, reload: 0 } },
  { window: 1.6, near: 2, far: 6, angle: 6, level: 4, kinds: { 'one gun': 6, 'two guns': 4, reload: 0 } },
  { window: 1.6, near: 2, far: 6, angle: 6, level: 4, kinds: { 'one gun': 3, 'two guns': 4, reload: 3 } },
] as const
/** With two guns the killer comes out to look for the player. Seconds allowed for that. */
const COMES = 5
/** Seconds the player may be in view of the one who watches the body. */
const WATCHED = 0.4
/** Seconds to step back out of view after the team-mate calls two. */
const BACK = 0.6
/** Two who aim at the opening together and wait for the first one through it. */
const READY = { react: 200, error: 0.4, headBias: 0.6, flick: 0.5 }
/** Seconds the player may stand in one line with the team-mate while they are being shot at. Nobody can know the line before the first shot, so there has to be time to see the bar and step aside. */
const LINE = 0.6
const SHOWING = 0.15
/** Seconds the team-mate waits for the player before going in anyway, and in which one entry has to be over. The second is out of reach of any limit on the card. */
const PATIENCE = 10
const LONGEST = 30
/** The last seconds of an entry, which are on the screen. */
const HURRY = 10
/** Metres that count as the player's first step, where he was put at the gate and may still be looking round. */
const STEP = 0.3
/** What a number reads as on screen. Distances and times are judged by this, so that a sentence never says "6 m, the limit is 6 m". */
const tenth = (v: number): number => Math.round(v * 10) / 10
const ROUND = 0.05

interface Site {
  boxes: Box[]
  /** The way in from the site before. */
  gate: V3
  /** Where the team-mate waits, and the way they go in. */
  mate: V3
  path: V3[]
  /** Two places to shoot from. */
  guns: [V3, V3]
  /** Two ways out to the player. */
  out: [V3[], V3[]]
  /** Beside the opening, out of sight of both. */
  hold: V3
  /** The edge everyone comes round. */
  edge: V3
  /** The way on, to the next gate. */
  leave: V3[]
  exit: V3
}
type Family = 'wall end' | 'doorway' | 'passage'

const H = 3
/** Drawn with the team-mate entering toward the left. `m` = -1 mirrors it. It hangs on the way out of the one before. */
function build(family: Family, m: 1 | -1, rng: Rng, prev: Site | null, last: boolean): Site {
  const top = family === 'passage' ? 7.6 : 5, door = { x: family === 'passage' ? 0 : 6, z: top + 0.2 }
  const o = prev ? { x: prev.exit.x - m * door.x, z: prev.exit.z - door.z } : v3()
  const P = (x: number, z: number): V3 => v3(o.x + m * x, 0, o.z + z)
  const S = (x0: number, z0: number, x1: number, z1: number, h = H, mat: Box['mat'] = 'wall'): Box => span(o.x + m * x0, o.z + z0, o.x + m * x1, o.z + z1, h, mat)
  /** A wall along x with a gap in it, or none. */
  const pierced = (x0: number, x1: number, z0: number, z1: number, gap: number | null): Box[] => (gap === null ? [S(x0, z0, x1, z1)] : [S(x0, z0, gap - 0.7, z1), S(gap + 0.7, z0, x1, z1)])
  const gate = P(door.x, prev ? door.z : door.z - 1)
  /** Something next to each of them to step behind. */
  const cover = (x: number, z: number): Box => { const c = P(x + Math.sign(x) * 1.2, z + 0.9); return box(c.x, c.z, 1.3, 0.8, 2.1, 'crate') }
  if (family === 'passage') {
    // A passage that ends in the open, with the guns to the left and right of its mouth.
    const r = rng.range(5.8, 7.2), l = -rng.range(5.8, 7.2), z = rng.range(-5.8, -4.8), q = z + rng.range(-0.3, 0.3), out = 3.4
    return {
      boxes: [
        ...pierced(-9.8, 9.8, -9, -9.4, last ? null : out), S(-9.8, 0.4, -9.4, -9), S(9.4, 0.4, 9.8, -9), S(1.4, 0, 9.4, 0.4), S(-1.4, 0, -9.4, 0.4), S(1.4, 0.4, 1.8, top), S(-1.4, 0.4, -1.8, top),
        ...(prev ? [] : [S(-1.8, top, 1.8, top + 0.4)]), cover(r, z), cover(l, q),
      ],
      gate, guns: [P(r, z), P(l, q)], mate: P(0.7, 3.9), path: [P(0.2, 0.6), P(-0.5, -2.8)], out: [[P(-0.9, -1.4), P(-0.9, 2), P(0, 4)], [P(0.9, -1.4), P(0.9, 2), P(0.3, 4)]], hold: P(0.8, 4.1), edge: P(-1.4, 0),
      leave: [P(0, 0.8), P(0.2, -1.2), P(out, -7.8), P(out, -9.2)], exit: P(out, -9.2),
    }
  }
  const far = rng.range(-10, -8.4), l = rng.range(3.8, 5), r = rng.range(3, 4.4), q = far + rng.range(-0.8, 0.8), out = rng.range(-1, 1), exit = P(out, -11.6)
  const shell = [...pierced(-7.4, 7.4, -11.4, -11.8, last ? null : out), S(-7.4, top, -7, -11.4), S(7, top, 7.4, -11.4), ...pierced(-7.4, 7.4, top, top + 0.4, prev ? door.x : null), cover(r, far), cover(-l, q)]
  const guns: [V3, V3] = [P(r, far), P(-l, q)]
  if (family === 'wall end') return {
    boxes: [...shell, S(0, 0, 7, -0.4)], guns, gate, mate: P(2.2, 1.4), path: [P(-0.6, 1.1), P(-3.2, 0.2)], out: [[P(-0.9, -1.2), P(-1, 0.9), P(2, 1.8)], [P(-3.4, -1.4), P(-3.6, 2.6), P(1, 3)]], hold: P(2.8, 1.2), edge: P(0, 0),
    leave: [P(-1.2, 0.6), P(-1.2, -1), P(out, -10.2), exit], exit,
  }
  return {
    boxes: [...shell, S(1.2, 0, 7, -0.4), S(-1.2, 0, -7, -0.4)], guns, gate, mate: P(2.6, 1.3), path: [P(0.4, 0.7), P(-1.4, -2.4)], out: [[P(-0.7, -2), P(-0.7, 1.4), P(2.4, 1.8)], [P(0.7, -2), P(0.7, 0.8), P(2.4, 1.4)]], hold: P(3.4, 1), edge: P(1.2, 0),
    leave: [P(0, 0.9), P(0, -1.2), P(out, -10.2), exit], exit,
  }
}

/** Of each kind of entry where the answer differs, how many have to be right, so that one habit for all cannot pass. */
const most = (n: number): number => Math.ceil(n * 0.6)
/** Seconds to kill the one who shot the team-mate. */
const timeFor = (kind: Kind, window: number, reload: number): number => (kind === 'two guns' ? COMES : kind === 'reload' ? tenth(Math.max(window, reload)) : window)

interface Heard { t: number; who: number; from: V3 }
interface Hint {
  rep: number
  /** The team-mate waits for the player's first step. */
  waits: boolean
  mate: Actor
  /** From here to the team-mate. */
  way: V3[]
  path: V3[]
  hold: V3
  edge: V3
  /** Enemy shots so far, by ear and by tracer. */
  shots: Heard[]
  /** How many the team-mate called. */
  called: number
  /** When the last reload was heard. */
  reload: number
  /** Who was heard to reload, and where. */
  loads: Heard[]
}

const open = (sim: Sim, a: Actor, b: Body): boolean => a.alive && sight(sim.world, eyeOf(a, sim.profile), b, sim.profile).share >= SHOWING
/** The rest of a way for someone who is already some of the way along it. */
const rest = (from: V3, way: V3[]): V3[] => { let k = 0; while (k + 1 < way.length && dist2d(from, way[k + 1]) < dist2d(way[k], way[k + 1])) k++; return way.slice(k) }

export const trade: SetDef = {
  skill: 'trade',
  title: 'Second in',
  brief: 'Your team-mate goes into each site first. Kill whoever shoots them, stay alive, and go on.',
  limit: (tier, game) => {
    const T = TIERS[tier - 1], two = T.kinds['two guns'], both = T.kinds.reload
    return `Pass: ${BAR} of ${REPS}${two ? `, with ${most(two)} of ${two} where they call two` : ''}${both ? ` and ${most(both)} of ${both} where both reload` : ''}. `
      + `Be ${T.near ? `${T.near} to ${T.far}` : `no more than ${T.far}`} m from them at the first shot${T.angle ? ', not in one line' : ''}. `
      + `Kill who shot them within ${T.window} s${two ? `, or ${COMES} s if they called two` : ''}${both ? `, ${timeFor('reload', T.window, game.rifle.reload).toFixed(1)} s if both reload` : ''}.`
  },
  about: `${REPS} entries, ${BAR} needed. The team-mate waits until the player is near (at the start of a map or after a death: until he moves), at most ${PATIENCE} s, then says "Going in", goes the same way every time and is usually shot. They call how many they see. An entry counts when the player lived, killed the one who killed the team-mate within the time limit, was near enough but not right behind them when the first shot fell, and did not stand in one line with them as the shooter saw it. Killing the shooter while the team-mate still lives counts too. Getting into the fight before the team-mate loses the entry. Every enemy shoots at whoever he sees, and the fight goes on until one side is dead. Hanging back shows as a long distance at first contact and late kills. Sticking to the team-mate shows as short distances and entries in one line. From tier 4 some entries have two guns on two sides. The one who did not get the kill then keeps aiming at the opening. From ${BACK} s after the call, being in view of either for more than ${WATCHED} s before the killer is dead fails the entry (once the killer is known, only the other one counts). After a moment the killer comes out, and has to be dead within ${COMES} s. At tier 5 in some of these both are heard reloading right after the death: neither can shoot for about 2.5 s, and nobody comes out. Waiting beside the opening is wrong there. Of each of these kinds more than half are needed, which the card says. The distance is on screen until the first shot. Distances and times are judged to one decimal, as shown.`,
  tiers: ['3 s to trade, slow enemy', '2.2 s, 2 to 6 m from the team-mate', '1.8 s, sharper enemy', '1.6 s, and in some entries a second enemy watches the body', 'as tier 4, and sometimes both have to reload'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1]
    const family = rng.pick(['wall end', 'doorway', 'passage'] as const)
    const kinds = rng.shuffle((Object.keys(T.kinds) as Kind[]).flatMap(k => Array<Kind>(T.kinds[k]).fill(k)))
    const got: Record<Kind, number> = { 'one gun': 0, 'two guns': 0, reload: 0 }
    let good = 0, lines = 0, late = 0, tooFar = 0, tooNear = 0, died = 0, first = 0, bothGuns = 0, sawIt = 0, deaths = 0, nearOk = 0, nearN = 0, farOk = 0
    const gaps: number[] = [], times: Record<Kind, number[]> = { 'one gun': [], 'two guns': [], reload: [] }
    let sites: { site: Site; mate: Actor }[] = []
    const inSight = (a: Actor): boolean => a.alive && sight(sim.world, sim.eye(1), a, game).any
    const enter = (count: number): void => {
      const plan: Site[] = []
      for (let k = 0; k < count; k++) plan.push(build(family, rng.sign(), rng, plan[k - 1] ?? null, k === count - 1))
      s.load(plan.flatMap(x => x.boxes), plan[0].gate, yawTo(plan[0].gate, plan[0].mate))
      // One waits at every site, slow to shoot, so that the entry is about the second one in.
      sites = plan.map((site, k) => ({ site, mate: sim.spawn({ team: 'mate', name: 'mate', pos: site.mate, look: site.path[0], brain: brainFor(0, { react: 1300, stopToShoot: false }), hidden: k > 1 }) }))
    }
    /** The one farther from everywhere someone has stood so far. */
    const met: V3[] = []
    const place = (guns: V3[]): V3 => {
      const room = (p: V3): number => Math.min(9, ...met.map(q => dist2d(p, q)))
      return rng.shuffle(guns).reduce((a, b) => (room(b) > room(a) ? b : a))
    }
    /** One entry, from the way in to the end of the fight. Null when it says nothing about the player. */
    const entry = async (i: number, kind: Kind, k: number): Promise<string | null> => {
      const { site, mate } = sites[k], next = sites[k + 1]?.site, fresh = k === 0 || !sim.player.alive
      if (!sim.player.alive) {
        sim.actors = sim.actors.filter(a => a.team === 'mate' && a.alive)
        sim.respawn(site.gate, yawTo(site.gate, site.mate))
      }
      sim.player.hp = 100
      if (sites[k + 1]) sites[k + 1].mate.hidden = false
      if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
      const hint: Hint = { rep: sim.time, waits: fresh, mate, way: [...(fresh ? [] : [...rest(sim.player.pos, sites[k - 1].site.leave), site.gate]), site.mate], path: site.path, hold: site.hold, edge: site.edge, shots: [], called: 0, reload: -1, loads: [] }
      s.hint = hint as unknown as Record<string, unknown>
      const spots = kind === 'one gun' ? [place(site.guns)] : site.guns
      met.push(...spots)
      const foes = spots.map(pos => sim.spawn({ pos, look: v3(site.edge.x, 0, site.edge.z), brain: brainFor(T.level, kind === 'one gun' ? {} : READY) }))
      let contact = -1, gap = 0, deathT = -1, killer: Actor | null = null, killerT = -1, early = false, line = 0, watched = 0, over: 'line' | 'view' | null = null, seen = false, last = sim.time
      const limit = timeFor(kind, T.window, game.rifle.reload)
      const away = (): number => tenth(dist2d(sim.player.pos, mate.pos))
      // One bar above the crosshair for two limits: the one that ran out first, or whichever is closer to it. The first cannot grow once the team-mate is down.
      const inLineNow = (): boolean => mate.alive && (over ? over === 'line' : line / LINE > watched / WATCHED)
      const bar = (): void => s.clock?.({
        near: true, on: () => line > 0 && mate.alive || watched > 0,
        get label() { return inLineNow() ? 'In one line' : 'Enemies see you' }, get of() { return inLineNow() ? LINE : WATCHED },
        left: () => (inLineNow() ? LINE - line : WATCHED - watched),
      })
      const say = (text: string): void => sim.emit({ type: 'cue', name: 'voice', pos: { ...mate.pos }, text })
      const off = sim.on(e => {
        if (e.type === 'shot' && foes.some(f => f.id === e.who)) {
          hint.shots.push({ t: sim.time, who: e.who, from: e.from })
          if (contact < 0 && !early) {
            if (foes.find(f => f.id === e.who)!.target?.id === mate.id) {
              contact = sim.time; gap = away(); hint.called = foes.length
              s.clock?.(null)
              if (T.angle) bar()
              say(foes.length > 1 ? 'Two of them' : 'One')
            } else { early = true; s.clock?.(null) }
          }
        }
        if (e.type !== 'hit' || !e.killed) return
        if (e.who === mate.id) {
          deathT = sim.time; killer = sim.actors.find(a => a.id === e.by) ?? null
          s.clock?.(null)
          if (killer) s.clock?.({ label: 'Kill the one who shot them', of: limit, left: () => limit + ROUND - ((killerT < 0 ? sim.time : killerT) - deathT), near: limit <= 2, on: () => true })
          if (killer && kind === 'two guns') bar()
          if (killer) seen = sim.world.los(sim.eye(1), headOf(killer, game))
          // The spray that takes them runs on into someone in the same line.
          if (killer && line > LINE && open(sim, killer, sim.player)) killer.brain.react = 200
        }
        if (killer && e.who === killer.id) { killerT = sim.time; hurried = false; s.clock?.(null) }
        if (e.by === 0 && contact < 0 && foes.some(f => f.id === e.who)) { early = true; s.clock?.(null) }
      })
      const came = sim.time, beat = rng.range(0.5, 1.1), route = rng.int(0, 1), out = new Map<Actor, number>(), empty = new Set<Actor>()
      const comeOut = (f: Actor): void => {
        // Two who can only see a shoulder of each other would shoot at the edge between them for ever.
        if (sim.time > (out.get(f) ?? sim.time) + 6) f.brain.stopToShoot = false
        if (out.has(f)) return
        out.set(f, sim.time)
        Object.assign(f.brain, brainFor(T.level))
        f.path = [...site.out[(route + out.size) % 2], site.gate].map(p => ({ x: p.x, z: p.z })); f.leg = 0
      }
      let goes = Infinity, called = false, went = false, noted = false, left = false, hurried = false, told = '', lost = ''
      const ready = (): boolean => (fresh ? dist2d(sim.player.pos, site.gate) > STEP : dist2d(sim.player.pos, site.gate) < 1.2 || dist2d(sim.player.pos, mate.pos) < 6)
      // The clock has room for about 40 characters.
      s.clock?.({ label: fresh ? 'Team-mate goes when you move, or in' : 'Team-mate goes in, at the latest in', of: PATIENCE, left: () => PATIENCE - (sim.time - came) })
      /** The distance decides at the first shot, so it is on the screen until then, with the limit from the moment they get ready. */
      const tell = (): void => {
        const m = away(), limits = `${m > T.far ? ', too far' : m < T.near ? ', too close' : ''} (${T.near ? `${T.near} to ${T.far}` : `at most ${T.far}`})`
        const now = contact >= 0 || early ? '' : `${m.toFixed(1)} m to your team-mate${goes === Infinity ? '' : limits}`
        if (now !== told) s.tip?.((told = now) || null)
      }
      const step = (): boolean => {
        if (goes === Infinity && (ready() || sim.time - came >= PATIENCE)) { goes = sim.time + beat; s.clock?.(null); if (T.angle) bar() }
        tell()
        // Unless another limit is running.
        const hurry = sim.time - came > LONGEST - HURRY && (contact < 0 || killerT >= 0 || deathT >= 0 && sim.time > deathT + limit)
        if (hurry && !hurried) s.clock?.({ label: 'Time for this site', of: HURRY, left: () => LONGEST - (sim.time - came) })
        hurried = hurry
        if (!called && sim.time >= goes) { called = true; mate.wantCrouch = true; say('Going in') }
        if (!went && sim.time >= goes + 0.45) { went = true; mate.path = site.path.map(p => ({ x: p.x, z: p.z })) }
        // One after the other, so that both are heard.
        if (kind === 'reload' && deathT >= 0) for (const f of foes) if (f.alive && !empty.has(f) && sim.time >= deathT + (f === killer ? 0.05 : 0.25)) {
          empty.add(f); f.nextShot = sim.time + game.rifle.reload; hint.reload = sim.time; hint.loads.push({ t: sim.time, who: f.id, from: { ...f.pos } })
          sim.emit({ type: 'reload', who: f.id })
        }
        // They do not hold for ever: with two, the killer goes to look at once. Whoever is left comes a little after.
        if (deathT >= 0) for (const f of foes) if (sim.time > (killerT >= 0 ? killerT + 0.8 : kind === 'two guns' && f === killer ? deathT + 0.7 : deathT + limit + 0.6)) comeOut(f)
        left = !!next && dist2d(sim.player.pos, next.gate) < 1
        return left || !sim.player.alive || foes.every(f => !f.alive)
      }
      const look = (): void => {
        const dt = sim.time - last
        if (dt < 0.03) return
        last = sim.time
        if (contact >= 0 && mate.alive && T.angle > 0 && foes.some(f => open(sim, f, sim.player) && open(sim, f, mate) && Math.abs(wrap(yawTo(f.pos, sim.player.pos) - yawTo(f.pos, mate.pos))) < T.angle * DEG)) line += dt
        // After the call and a moment to step back, being seen by either is going in on two guns. Once the killer is known, only the other counts.
        const other = kind === 'two guns' && contact >= 0 && sim.time > contact + BACK && killerT < 0 && foes.every(f => f.alive) ? foes.find(f => f !== killer && open(sim, f, sim.player)) : undefined
        if (other) watched += dt
        over ??= line > LINE ? 'line' : watched > WATCHED ? 'view' : null
        if (other && watched > WATCHED && !noted) {
          noted = true
          s.moment(`Entry ${i + 1}, going in after them`, `While both enemies were alive they had a line to the player for ${watched.toFixed(2)} s in all, the last of them from ${dist2d(sim.player.pos, other.pos).toFixed(0)} m. The team-mate had called two enemies, ${Math.round(Math.abs(wrap(yawTo(sim.player.pos, foes[0].pos) - yawTo(sim.player.pos, foes[1].pos))) / DEG)} deg apart from here. ${deathT < 0 ? 'The team-mate was still alive.' : `${(sim.time - deathT).toFixed(1)} s after the death.`}`, other.id)
        }
      }
      try {
        await s.until(() => { look(); return step() }, LONGEST)
        lost = (await duel(s, foes.filter(inSight), 9, () => !foes.some(inSight))).lost
      } finally { off(); s.clock?.(null); s.tip?.(null) }
      const alive = sim.player.alive, k0 = killer as Actor | null, saved = deathT < 0 && contact >= 0 && foes.every(f => !f.alive)
      if (alive && !early && foes.some(f => sim.tele.actor(f.id).killedBy === 'mate')) return null
      const took = k0 && killerT >= 0 && sim.tele.actor(k0.id).killedBy === 'player' ? tenth(killerT - deathT) : null
      const inLine = line > LINE, far = gap > T.far, near = contact >= 0 && gap < T.near, exposed = watched > WATCHED, inTime = saved || (took !== null && took <= limit)
      if (early) first++
      if (!alive) died++
      if (contact >= 0) {
        gaps.push(gap)
        if (far) tooFar++
        if (near) tooNear++
        if (inLine) lines++
        if (gap <= 4) { nearN++; if (inTime && alive) nearOk++ } else if (inTime && alive) farOk++
      }
      if (deathT >= 0) { deaths++; if (seen) sawIt++ }
      if (took !== null) times[kind].push(took)
      if (alive && !early && !inTime && deathT >= 0) late++
      if (exposed) bothGuns++
      // Who fired the last bullet, so that the sentence never blames the wrong one.
      const by = alive ? -1 : sim.tele.deaths.at(-1)!.killer
      const why = early ? 'You got into the fight before your team-mate did'
        : !alive ? (!foes.some(f => f.id === by) ? 'You were killed by an enemy you had left alive behind you'
          : took !== null ? `You killed the first one, but the second one killed you: ${lost}`
          : over === 'view' ? `You came into view while both enemies were alive, and ${!k0 ? 'one of them' : by === k0.id ? 'the one who shot your team-mate' : 'the second one'} killed you`
          : over ? 'You stood in one line with your team-mate and were killed'
          : deathT < 0 ? `You were killed while your team-mate was still in the fight: ${lost}`
          : by === k0?.id ? `He killed you too: ${lost}` : `The second enemy killed you: ${lost}`)
        : far ? `You were ${gap.toFixed(1)} m from your team-mate at the first shot; the limit is ${T.far} m`
        : near ? `You were only ${gap.toFixed(1)} m from your team-mate at the first shot; keep at least ${T.near} m`
        : over === 'line' ? 'You stood in one line with your team-mate, so one spray could hit you both'
        : over ? `The enemies saw you for more than ${WATCHED} s while both were still alive`
        : took === null && !saved ? (deathT < 0 ? (left ? 'You moved on while an enemy was still alive' : `The ${LONGEST} s for this site ran out with an enemy still alive`) : 'You left the one who killed your team-mate alive')
        : !inTime ? `You killed him ${took!.toFixed(1)} s after your team-mate fell; the limit is ${limit.toFixed(1)} s` : ''
      if (why && !noted && deathT >= 0 && k0) {
        s.moment(`Entry ${i + 1}, ${alive ? 'after they were killed' : 'as you were killed'}`, `${gap.toFixed(1)} m from the team-mate when the first shot fell. ${seen ? 'Had' : 'Did not have'} a line to the killer at the death. ${took === null ? `Killer still alive ${(sim.time - deathT).toFixed(1)} s after it` : `Killed him ${took.toFixed(1)} s after it`}, limit ${limit.toFixed(1)} s.${inLine ? ` In one line with the team-mate for ${line.toFixed(2)} s as the shooter saw it.` : ''}`, k0.id)
      }
      return why
    }
    for (let i = 0, k = 0; i < REPS; k++) {
      if (k === sites.length) { k = 0; enter(REPS - i > BLOCK + 1 ? BLOCK : REPS - i) }
      const why = await entry(i, kinds[i], k)
      if (why !== null) {
        if (!why) { good++; got[kinds[i]]++ }
        s.progress(++i, REPS, !why, why)
      }
      if (k === sites.length - 1 && sim.player.alive) { await s.wait(0.5); await fallen(s) }
    }
    const facts: string[] = []
    if (gaps.length) facts.push(`Typical distance to the team-mate when the first shot fell: ${median(gaps).toFixed(1)} m. ${tooFar} times over ${T.far} m${T.near ? `, ${tooNear} times under ${T.near} m` : ''}.${nearN >= 6 && gaps.length - nearN >= 6 ? ` Traded ${nearOk} of ${nearN} from within 4 m, ${farOk} of ${gaps.length - nearN} from farther.` : ''}`)
    // Each kind has its own limit, so a typical time over all of them would say nothing.
    const quick = (['one gun', 'two guns', 'reload'] as const).filter(k => times[k].length).map(k => `${times[k].length} ${{ 'one gun': 'with one gun', 'two guns': 'with two guns', reload: 'with both reloading' }[k]}, typically ${median(times[k]).toFixed(1)} s after the death, limit ${timeFor(k, T.window, game.rifle.reload).toFixed(1)} s`)
    if (quick.length) facts.push(`Entries in which the player killed the killer: ${quick.join('; ')}.`)
    if (late) facts.push(`${late} entries where the killer was not dead in time.`)
    if (deaths) facts.push(`Had a line to the killer at the moment of the death in ${sawIt} of ${deaths}.`)
    if (lines) facts.push(`${lines} times less than ${T.angle} deg from the team-mate as the shooter saw it for more than ${LINE} s, so one spray could hit both.`)
    if (T.kinds['two guns']) facts.push(`Two guns on the team-mate: ${got['two guns']} of ${T.kinds['two guns']} right, ${most(T.kinds['two guns'])} needed. In view for more than ${WATCHED} s while both were alive: ${bothGuns}.${T.kinds.reload ? ` With a reload heard: ${got.reload} of ${T.kinds.reload}, ${most(T.kinds.reload)} needed.` : ''} One gun: ${got['one gun']} of ${T.kinds['one gun']}.`)
    if (died) facts.push(`Killed in ${died} entries.`)
    if (first) facts.push(`${first} times the player was in the fight before the team-mate. Each of those is a lost entry.`)
    const short = (['two guns', 'reload'] as const).find(k => got[k] < most(T.kinds[k]))
    const but = good >= BAR && short ? `, only ${got[short]} of ${T.kinds[short]} with ${short === 'reload' ? 'both reloading' : 'two guns'} (${most(T.kinds[short])} needed)` : ''
    return { pass: good >= BAR && !short, score: `${good} of ${REPS}${but}`, share: good / REPS, layout: family, facts: facts.slice(0, 6) }
  },

  orders: {
    distance: { about: 'Metres he stays behind the team-mate.', min: 0.5, max: 12 },
    go: { about: 'When he goes in.', options: ['at the first shot', 'when the team-mate falls', 'a second after that', 'never'] },
    guns: { about: 'What he does when the team-mate calls two enemies.', options: ['waits beside the opening', 'goes in anyway'] },
    reload: { about: 'What he does when he then hears both of them reload.', options: ['goes in at once', 'keeps waiting'] },
  },
  best: () => ({ distance: 3, go: 'at the first shot', guns: 'waits beside the opening', reload: 'goes in at once' }),
  rookie: { distance: 7, go: 'a second after that', guns: 'goes in anyway', reload: 'keeps waiting' },
  lazy: {
    'baits from far behind': { distance: 10, go: 'when the team-mate falls', guns: 'waits beside the opening', reload: 'goes in at once' },
    'glued to the team-mate': { distance: 0.7, go: 'at the first shot', guns: 'goes in anyway', reload: 'goes in at once' },
    'never goes in': { distance: 3, go: 'never', guns: 'waits beside the opening', reload: 'keeps waiting' },
  },
  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
    let rep: Hint | null = null, trail: V3[] = [], from = v3(), fell = -1, shotAt = 0, past = v3()
    return sim => {
      const h = s.hint as unknown as Hint
      if (!h.mate) return
      if (h !== rep) { rep = h; from = { ...sim.player.pos }; trail = [{ ...sim.player.pos }, ...h.way]; fell = -1; shotAt = 0; hands.reset() }
      if (h.mate.alive) { if (dist2d(trail[trail.length - 1], h.mate.pos) > 0.2) trail.push({ ...h.mate.pos }) } else if (fell < 0) fell = sim.time
      const foe = hands.enemies(sim)[0]
      if (foe) {
        const off = hands.aim(sim, `foe${foe.id}`, hands.head(sim, foe), true)
        hands.counter(sim)
        if (off < 1.1 && sim.steady && sim.time >= shotAt) { hands.tap(sim); shotAt = sim.time + 0.15 }
        return
      }
      const head = sim.profile.headY, known = h.shots.filter(x => sim.time - x.t > 0.2)
      // Whoever fired last and is not down yet, or else whoever was heard to reload.
      const up = (x: Heard): boolean => sim.time - x.t > 0.2 && sim.actors.some(a => a.id === x.who && a.alive)
      const last = h.shots.filter(up).pop() ?? h.loads.filter(up).pop()
      // Past the edge, not at it: someone who goes round it would end up looking at the wall beside him.
      const eye = sim.player.pos, near = dist2d(eye, h.edge)
      if (near > 1.5) past = { x: h.edge.x + (h.edge.x - eye.x) / near * 8, y: head, z: h.edge.z + (h.edge.z - eye.z) / near * 8 }
      const wait = h.called > 1 && known.length > 0 && !(h.reload > 0 && sim.time - h.reload > 0.35 && o.reload === 'goes in at once') && o.guns === 'waits beside the opening'
      const go = !wait && (o.go === 'at the first shot' ? known.length > 0 : fell > 0 && sim.time - fell > (o.go === 'when the team-mate falls' ? 0.24 : 1))
      // Where the shots come from, or the edge while there is nothing to go by or someone may come round it.
      const at = last && !wait ? { ...last.from, y: head } : past
      hands.aim(sim, last && !wait ? `gun${last.who}` : 'edge', at, !last)
      if (wait || (o.go === 'never' && dist2d(sim.player.pos, h.hold) < 3)) { hands.go(sim, h.hold.x, h.hold.z); return }
      if (go) {
        if (last && sim.world.los(sim.eye(1), { ...last.from, y: head })) { hands.counter(sim); return }
        const goal = h.path.find((p, k) => k === h.path.length - 1 || dist2d(sim.player.pos, h.path[k + 1]) > dist2d(p, h.path[k + 1]))!
        hands.go(sim, goal.x, goal.z)
        return
      }
      if (!h.mate.alive || known.length) { hands.still(sim); return }
      if (h.waits && dist2d(from, sim.player.pos) < 0.4) { hands.go(sim, h.mate.pos.x, h.mate.pos.z); return }
      follow(hands, sim, trail, clamp(Number(o.distance), 0.5, 12))
    }
  },
}

/** Walk the way someone went, staying this many metres behind. */
function follow(hands: Hands, sim: Sim, trail: V3[], behind: number): void {
  const p = sim.player.pos
  while (trail.length > 2 && (dist2d(p, trail[1]) < 0.5 || dist2d(p, trail[2]) < dist2d(trail[1], trail[2]))) trail.shift()
  const left = trail.slice(2).reduce((d, q, i) => d + dist2d(q, trail[i + 1]), dist2d(p, trail[1]))
  if (left > behind) hands.go(sim, trail[1].x, trail[1].z, 'run', 0.1); else hands.still(sim)
}
