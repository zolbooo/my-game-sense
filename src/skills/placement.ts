import { brainFor } from '../core/actor'
import type { Actor, Waypoint } from '../core/actor'
import { aimError, headOf, sight } from '../core/body'
import type { GameProfile } from '../core/profile'
import type { Rng } from '../core/rng'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, dist, v3 } from '../core/vec'
import type { Box, RayHit } from '../core/world'
import { World, box, isBulletproof, span } from '../core/world'
import { whyLost } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef, Stage } from '../stage/types'

const REPS = 20
const BAR = 15
/** The clock allows for this share of run speed along the route. In fights it only counts the ground covered. Walking is 0.52 in CS2 and 0.6 in Valorant. */
const PACE = 0.68
/** Seconds a body stays. */
const BODY = 1
/** Seconds after first sight at which someone on the move is measured. Nobody can have reacted yet. */
const LATE = 0.2
/** Metres of running a swinging bot does behind cover, so that he is heard before he is seen. */
const RUNUP = 4.6
const WALL = 4.6
/** Metres short of a corner from which it counts as passed. Someone who only shows closer than this is not graded. */
const PASSED = 3.5

/**
 * Degrees allowed above or below the head and to either side of it; how far short of the corner the player is when he
 * shows; how far behind the corner he stands; how many run out, how many of those stop first and creep out, how many
 * stand on something, how many crouch, how many corners are empty; how sharp they are and how often they aim at the head.
 */
const TIERS = [
  { up: 2, side: 99, a: [6, 8], b: [1, 3], swing: 0, creep: 0, raised: 0, low: 0, empty: 2, lift: [0, 0], level: 2, head: 0.3 },
  { up: 1.5, side: 4.8, a: [6, 8.5], b: [1, 3], swing: 10, creep: 0, raised: 0, low: 0, empty: 3, lift: [0, 0], level: 3, head: 0.4 },
  { up: 1.3, side: 3.7, a: [5.5, 9], b: [1, 3.4], swing: 10, creep: 0, raised: 8, low: 3, empty: 3, lift: [0.5, 1], level: 4, head: 0.6 },
  { up: 1.1, side: 3.1, a: [5, 11], b: [1, 3.8], swing: 10, creep: 0, raised: 8, low: 5, empty: 5, lift: [0.5, 1.5], level: 5, head: 0.7 },
  { up: 1.2, side: 3.4, a: [5, 9], b: [1, 3.4], swing: 7, creep: 6, raised: 7, low: 4, empty: 4, lift: [0.5, 1.2], level: 4, head: 0.6 },
] as const

type Family = 'screens' | 'side streets' | 'yard'
type Move = 'holds' | 'swings' | 'creeps' | 'empty'
type Stand = 'level' | 'raised' | 'low'

/** One corner of the route. Cover ends at (x, z); whoever is there stands on side `s` of x, beyond z. */
export interface Corner { s: 1 | -1; x: number; z: number; /** Where the route passes it. */ lane: number; /** Height of the ground he stands on. */ y: number; stand: Stand; /** Metres beyond z of the platform or the crate, or of someone on level ground. */ b: number }
interface Plan extends Corner { move: Move; a: number; /** Height of the floor of the route there. */ floor: number }
/** What can be seen (the route, the corners, platforms and crates) and heard (his steps). */
interface Hint { corners: readonly Corner[]; steps: number[] }

const SPACING: Record<Family, number> = { screens: 7.6, 'side streets': 7.4, yard: 8 }

function route(f: Family, rng: Rng, tier: number): { boxes: Box[]; plan: Plan[] } {
  const T = TIERS[tier - 1], gap = SPACING[f]
  const moves = rng.shuffle<Move>([...Array<Move>(T.swing).fill('swings'), ...Array<Move>(T.creep).fill('creeps'), ...Array<Move>(REPS - T.swing - T.creep).fill('holds')])
  // Crouched ones hold; the platforms go to anyone else.
  const stands: Stand[] = moves.map(() => 'level')
  const deal = (n: number, to: Stand, ok: (m: Move) => boolean): void => {
    for (const i of rng.shuffle(moves.map((_, k) => k)).filter(k => stands[k] === 'level' && ok(moves[k])).slice(0, n)) stands[i] = to
  }
  deal(T.low, 'low', m => m === 'holds')
  deal(T.raised, 'raised', () => true)
  const list = moves.map((move, i) => ({ move, stand: stands[i] }))
  // Spares, for a corner that has to be left out because the player already sees into it. Running past someone costs the next one.
  for (let i = 0; i < 12; i++) list.push({ ...list[i] })
  for (let i = 0; i < T.empty; i++) list.splice(rng.int(1, REPS - 1), 0, { move: 'empty', stand: rng.chance(0.4) ? rng.pick(stands) : 'level' })

  const boxes: Box[] = [], plan: Plan[] = []
  let s = rng.sign(), c = 0, floor = 0, z = -9
  list.forEach((k, i) => {
    // Someone who stops behind the corner needs longer before he shows.
    const step = gap + (list[i + 1]?.move === 'creeps' ? 3 : 0)
    if (rng.chance(0.78)) s = -s as 1 | -1
    if (f !== 'screens') c = Math.max(-1.5, Math.min(1.5, c + rng.pick([-0.5, 0, 0.5])))
    if (f === 'yard' && tier >= 3) floor = Math.max(0, Math.min(0.8, floor + rng.pick([-0.4, 0, 0.4])))
    const x = f === 'screens' ? s : f === 'yard' ? c + s * 1.8 : c + s * 2.1
    const lift = k.stand === 'raised' ? Math.round(rng.range(T.lift[0], T.lift[1]) * 4) / 4 : 0
    const b = k.move === 'swings' || k.move === 'creeps' ? rng.range(1, 1.4) : rng.range(Math.max(k.stand === 'low' ? 1.9 : 1, T.b[0]), T.b[1])
    const lane = x - s * (f === 'screens' ? 1.9 : 2.4)
    plan.push({ s, x, z, lane, y: floor + lift, stand: k.stand, b, move: k.move, floor, a: rng.range(T.a[0], T.a[1]) })
    const near = z + 2.6, end = near - step
    if (floor) boxes.push(span(-9, near, 9, end, floor, 'floor'))
    if (f === 'screens') boxes.push(span(x, z, s * 7.5, z + 0.5, WALL))
    else if (f === 'yard') boxes.push(box(x + s * 2.6, z + 1.2, 5.2, 2.4, WALL, 'metal'))
    else {
      boxes.push(span(x, z, s * 9, near, WALL)) // the building before the street
      if (z - 4.4 > end) boxes.push(span(x, z - 4.4, s * 9, end, WALL)) // and the one after it
      boxes.push(span(c - s * 2.1, near, -s * 9, end, WALL))
    }
    if (lift) boxes.push(span(x - s * 1.25, z - b + 0.65, x + s * 6.2, z - b - 0.65, lift, 'wood', floor))
    if (k.stand === 'low') boxes.push(span(x - s * 0.8, z - b + 1.25, x + s * 2.6, z - b + 0.7, 0.85, 'crate', floor))
    z -= step
  })
  const end = z, half = f === 'screens' ? 7.5 : 9
  boxes.push(span(-half, 3, half, 3.5, WALL), span(-half, end, half, end - 0.5, WALL), span(-half - 0.5, 3.5, -half, end - 0.5, WALL), span(half, 3.5, half + 0.5, end - 0.5, WALL))
  return { boxes, plan }
}

/** The same level, but a short line is only tested against the boxes near it. The route has about 80, and lines of sight are most of the work. */
class LongWorld extends World {
  private parts = new Map<number, World>()
  override raycast(o: V3, d: V3, max: number, filter: (b: Box) => boolean = isBulletproof, floor = true): RayHit | null {
    if (max > 16) return super.raycast(o, d, max, filter, floor)
    const k = Math.round(o.z / 4)
    let part = this.parts.get(k)
    if (!part) this.parts.set(k, part = new World(this.boxes.filter(b => b.min.z < k * 4 + 18.5 && b.max.z > k * 4 - 18.5)))
    return part.raycast(o, d, max, filter, floor)
  }
}

export const placement: SetDef = {
  skill: 'placement',
  title: 'Run-through',
  brief: 'Run to the far end. Someone may be behind each corner: kill him before he kills you. A kill counts if your crosshair was already near his head when he appeared.',
  limit: tier => {
    const T = TIERS[tier - 1]
    return `Near, at 10 m: ${cm(T.up, 10)} cm up or down${T.side < 90 ? `, ${cm(T.side, 10)} cm to the side` : ''}. ${T.raised ? 'Heads are lower behind crates, higher on platforms. ' : ''}Walking is too slow for the clock. Pass: ${BAR} of ${REPS}, and reach the end in time.`
  },
  about: `One continuous route with 20 people behind corners and a few empty corners, 15 needed. Everyone shoots back. A corner counts when the crosshair was close enough to his head as he first showed, before anyone could react, and the player then won the fight. Height and side are judged separately. Someone standing still is measured when his head first shows; someone moving is measured 0.2 s after he first shows, against where his head is by then, so a crosshair on the wall edge ends up behind him. Those who run out are heard first, those who hold are not. A clock on screen counts the running time, moves in fights only with the ground covered, and allows for ${Math.round(PACE * 100)}% of run speed; when it runs out the set ends and fails. Whoever is run past alive can cost the next one his corner, so running past many ends the route with fewer than 20 met. Height misses on platforms and crouched ones with good height on level ground mean the crosshair stays at one height. Side misses on runners only mean it is on the wall edge; on holders only mean it is too far off the edge. A bad crosshair costs roughly 0.1 to 0.2 s, which sharp enemies at the higher tiers use, but many of those fights are still won. After a death the player starts again just before that corner, now empty. At tier 5 some run up, stop, and creep out: then the steps no longer mean a wide gap.`,
  tiers: ['level ground, all standing still, slow to shoot, only height counts (2 degrees)', 'half of them run out; height 1.5, side 4.8 degrees', 'platforms and crouched ones; height 1.3, side 3.7', 'more crouched ones, 5 to 14 m, more empty corners; height 1.1, side 3.1; sharp enemies', 'some run up, stop behind the corner and creep out; height 1.2, side 3.4'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1]
    const family = rng.pick(['screens', 'side streets', 'yard'] as const)
    const { boxes, plan } = route(family, rng, tier)
    s.load(boxes, v3(plan[0].lane * 0.5, 0, 1.5), 0)
    sim.world = new LongWorld(boxes)
    const steps: number[] = []
    s.hint = { corners: plan, steps } satisfies Hint
    const off = sim.on(e => { if (e.type === 'step' && e.who !== 0) steps.push(e.pos.x, e.pos.z, sim.time) })
    const seen: { move: Move; stand: Stand; up: number; side: number; upOk: boolean; sideOk: boolean; placed: boolean; won: boolean; hitAfter: number | null; head: boolean | null }[] = []
    let good = 0, died = 0, unseen = 0, left = 0
    /** Seconds of running on the clock. */
    let budget = allowed(plan.filter(c => c.move !== 'empty')[REPS - 1].z, game)
    let ran = 0, runTime = 0, floorTime = 0, last = sim.time, lastZ = sim.player.pos.z, fight = -9
    let foe: Actor | null = null
    const inSight = (a: Actor): boolean => sight(sim.world, sim.eye(1), a, game).any
    const track = (): void => {
      const dt = sim.time - last, z = sim.player.pos.z
      if (!sim.player.alive || (foe?.alive && foe.target)) fight = sim.time
      if (sim.time - fight > 0.45) { ran += lastZ - z; runTime += dt; if (sim.player.pitch < -9 * DEG) floorTime += dt }
      else budget -= allowed(z, game) - allowed(lastZ, game) // ground covered in a fight has used up its share
      last = sim.time; lastZ = z
      const fresh = (a: Actor): boolean => a.alive || sim.time - (sim.tele.actor(a.id).killedT ?? sim.time) <= BODY
      if (!sim.actors.every(fresh)) sim.actors = sim.actors.filter(fresh)
      // A long spray climbs over the player's head for good, so he lets go after a few bullets.
      if (foe && foe.burst >= 7) { foe.burst = 0; foe.nextShot = sim.time + game.rifle.recover }
    }
    const until = (done: () => boolean): Promise<boolean> => s.until(() => { track(); return done() || runTime >= budget }, 600)
    s.clock?.({ label: 'Running time', left: () => Math.max(0, budget - runTime), of: budget })

    try {
      for (const c of plan) {
        const n = seen.length + unseen + 1
        if (n > REPS || runTime >= budget) break
        if (c.move === 'empty') { await until(() => sim.player.pos.z < c.z + PASSED); continue }
        sim.player.hp = 100
        if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
        const bot = await enter(s, c, until, T)
        if (!bot) { budget += allowed(-SPACING[family] - 1, game) - allowed(0, game); continue } // someone further on stands in for him
        const rec = sim.tele.actor(bot.id), holds = c.move === 'holds', from = sim.tele.shots.length
        foe = bot
        /** The player is through and neither can see the other any more. */
        const passed = (): boolean => sim.player.pos.z < c.z - c.b && !inSight(bot)
        await until(() => !bot.alive || !sim.player.alive || passed() || (rec.seenT !== null && ((holds && rec.headT !== null) || sim.time - rec.seenT >= LATE)))
        if (rec.seenT === null && bot.alive && sim.player.alive && !passed()) break // the clock ran out on the way to him
        let r: (typeof seen)[number] | null = null, why = ''
        if (rec.seenT !== null) {
          const v = sim.viewAngles(), err = holds && rec.errAtHead ? rec.errAtHead : aimError(sim.eye(1), v.yaw, v.pitch, headOf(bot, game))
          // Positive side: the crosshair is out in the open, away from the wall he comes from.
          const up = err.pitch, side = -err.yaw * c.s
          const range = dist(sim.eye(1), headOf(bot, game))
          // On the head is always near enough, however close he is.
          const high = Math.max(T.up, Math.atan2(game.headR, range) / DEG)
          const upOk = Math.abs(up) <= high, sideOk = Math.abs(side) <= T.side, placed = upOk && sideOk
          r = { move: c.move, stand: c.stand, up, side, upOk, sideOk, placed, won: false, hitAfter: null, head: null }
          if (!placed) {
            const most = cm(upOk ? T.side : high, range), by = `${Math.max(most + 1, cm(upOk ? side : up, range))} cm`
            why = `${!upOk ? `Your crosshair was ${by} ${up > 0 ? 'above' : 'below'} his head`
              : holds ? `He appeared ${by} to the ${err.yaw > 0 ? 'left' : 'right'} of your crosshair`
                : side < 0 ? `He got ${by} past your crosshair before you could react`
                  : `Your crosshair was ${by} ahead of him as he came out`}. ${most} cm is allowed`
            if (seen.filter(x => !x.placed).length % 3 === 0) {
              s.moment(`Corner ${n}, as he shows`, `Crosshair ${deg(up)} ${up > 0 ? 'above' : 'below'} his head (${high.toFixed(1)} allowed)${T.side < 90 ? ` and ${deg(side)} ${side > 0 ? 'off to the open side of' : 'on the wall side of'} it (${T.side} allowed)` : ''}. He ${c.move === 'holds' ? 'stood still' : c.move === 'swings' ? 'was running out' : 'was creeping out'}, ${c.stand === 'low' ? 'crouched behind a crate' : c.stand === 'raised' ? 'on a platform' : 'on the ground'}, ${range.toFixed(0)} m away.`, bot.id)
            }
          }
        }
        await until(() => !bot.alive || !sim.player.alive || passed())
        const lost = !sim.player.alive, how = lost ? whyLost(s) : ''
        if (lost) { died++; await s.wait(0.7) } else if (bot.alive) left++
        if (r) {
          const shot = sim.tele.shots[from]
          if (shot) r.head = shot.hit?.actor === bot.id && shot.hit.zone === 'head'
          if (rec.firstHitT !== null) r.hitAfter = rec.firstHitT - rec.seenT!
          r.won = !lost && !bot.alive
          seen.push(r)
          const mine = sim.tele.shots.find(x => x.t >= rec.seenT!)
          why ||= lost ? !mine ? 'He killed you before you fired' : rec.firstHitT === null && mine.t > (rec.firstShotAtPlayerT ?? 0) ? 'Your crosshair was close to his head, but he shot faster' : `He killed you: ${how}`
            : !bot.alive ? '' : passed() ? 'You ran past him without killing him' : 'The clock ran out before you killed him'
        } else { unseen++; why = lost ? 'He shot you from outside your view' : 'You ran past him without seeing him' }
        const ok = r !== null && r.placed && r.won
        if (ok) good++
        s.progress(n, REPS, ok, why)
        foe = null
        if (lost) {
          // Back up just before the corner where it happened, with nobody left there.
          sim.actors = []
          budget += allowed(sim.player.pos.z, game) - allowed(c.z + 2.1, game)
          sim.respawn(v3(c.lane, c.floor, c.z + 2.1), 0)
          last = sim.time; lastZ = sim.player.pos.z
        } else if (bot.alive && passed()) sim.remove(bot)
      }
    } finally { off(); s.clock?.(null) }

    const pace = runTime > 0 ? ran / runTime / game.rifle.speed : 0, met = seen.length + unseen, all = met >= REPS, timeUp = !all && runTime >= budget
    const facts: string[] = []
    const upMiss = seen.filter(x => !x.upOk).length, sideMiss = seen.filter(x => !x.sideOk).length
    if (upMiss || sideMiss) facts.push(`Off by height at ${upMiss} of ${seen.length}${T.side < 90 ? `, off to the side at ${sideMiss}` : ''}.`)
    const wins = (a: typeof seen): string => `${a.filter(x => x.won).length} of ${a.length}`
    const on = seen.filter(x => x.placed), away = seen.filter(x => !x.placed)
    if (on.length >= 6 && away.length >= 6) facts.push(`Won ${wins(on)} fights with the crosshair within the limits, ${wins(away)} without.`)
    else if (died) facts.push(`Died in ${died} of ${seen.length + unseen} fights.`)
    const heights = (['level', 'raised', 'low'] as const).map(k => ({ k, a: seen.filter(x => x.stand === k).map(x => x.up) })).filter(g => g.a.length >= (g.k === 'low' ? 3 : 6))
    if (upMiss && heights.length) facts.push(`Middle height error as he showed: ${heights.map(({ k, a }) => `${where(median(a), 'above', 'below')} his head ${k === 'level' ? 'on the ground' : k === 'raised' ? 'on platforms' : 'crouched'} (${a.length})`).join(', ')}.`)
    if (T.side < 90) {
      const sides = (['holds', 'swings', 'creeps'] as const).map(k => ({ k, a: seen.filter(x => x.move === k).map(x => x.side) })).filter(g => g.a.length >= 6)
      if (sides.length) facts.push(`Middle side error: ${sides.map(({ k, a }) => `${where(median(a), 'out in the open from', 'on the wall side of')} those who ${k === 'holds' ? 'stood still' : k === 'swings' ? 'ran out' : 'stopped and crept out'} (${a.length})`).join(', ')}.`)
    }
    facts.push(`Moved at ${Math.round(pace * 100)}% of run speed between fights; the clock allows for ${Math.round(PACE * 100)}%.`)
    if (runTime > 0 && floorTime / runTime > 0.12) facts.push(`Looked at the floor (9 degrees down or more) for ${Math.round((100 * floorTime) / runTime)}% of the running.`)
    const hitIn = (a: typeof seen): number[] => a.filter(x => x.hitAfter !== null).map(x => x.hitAfter!)
    if (hitIn(on).length >= 6 && hitIn(away).length >= 6) facts.push(`First sight to first hit, middle value: ${ms(hitIn(on))} ms when the crosshair was within the limits, ${ms(hitIn(away))} ms when not.`)
    if (left + unseen) facts.push(`${left + unseen} were run past or never on screen.`)
    if (!all) facts.push(timeUp ? `The clock ran out with ${REPS - met} people not reached.` : `Reached the end in time, but met only ${met} of ${REPS}: when someone is run past, the next one may have no room to appear.`)
    const shots = seen.filter(x => x.head !== null)
    return { pass: good >= BAR && !timeUp, score: `${good} of ${REPS}${timeUp ? ', out of time' : ''}`, share: good / REPS, layout: family, facts, also: shots.length >= 8 ? { first: shots.filter(x => x.head).length / shots.length } : {} }
  },

  orders: {
    height: { about: 'How high he keeps the crosshair while he runs.', options: ['where a head would be at that corner', 'level with his own eyes', 'chest height', 'on the floor ahead'] },
    side: { about: 'Where he keeps it next to a corner.', options: ['close to the edge, further out when he hears running', 'on the edge', 'a step out from the edge', 'down the middle of the route'] },
    pace: { about: 'How he moves between corners.', options: ['run', 'walk'] },
  },
  best: () => ({ height: 'where a head would be at that corner', side: 'close to the edge, further out when he hears running', pace: 'run' }),
  rookie: { height: 'level with his own eyes', side: 'on the edge', pace: 'run' },
  lazy: {
    'looks at the floor': { height: 'on the floor ahead', side: 'close to the edge, further out when he hears running', pace: 'run' },
    'looks down the middle': { height: 'level with his own eyes', side: 'down the middle of the route', pace: 'run' },
    'aims at the chest': { height: 'chest height', side: 'close to the edge, further out when he hears running', pace: 'run' },
    'walks it': { height: 'where a head would be at that corner', side: 'close to the edge, further out when he hears running', pace: 'walk' },
  },
  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
    let k = 0, onAt = 0, next = 0
    return sim => {
      const h = s.hint as unknown as Hint
      if (!h.corners) return
      const g = sim.profile, p = sim.player.pos, eye = sim.eye(1)
      const foe = hands.enemies(sim)[0]
      if (foe && sim.world.los(eye, hands.head(sim, foe))) {
        hands.counter(sim)
        const size = Math.atan2(g.headR, dist(eye, foe.pos)) / DEG
        if (hands.aim(sim, foe.id, hands.head(sim, foe), true) > size) onAt = 0
        else if (!onAt) onAt = sim.time
        if (onAt && sim.time - onAt > 0.03 && sim.steady && sim.time >= next) { hands.tap(sim); next = sim.time + 0.3; onAt = 0 }
        return
      }
      // A corner is behind him once he can see into it, or has met someone there.
      const open = (c: Corner): boolean => p.z < c.z + PASSED || sim.actors.some(a => !a.alive && Math.abs(a.pos.z - c.z + c.b) < 1.5 && Math.abs(a.pos.x - c.x) < 6)
      while (k < h.corners.length - 1 && open(h.corners[k])) k++
      const c = h.corners[k], way = h.corners.find(q => p.z > q.z - q.b - 0.9) ?? c
      hands.push(sim, way.lane - p.x, Math.min(-0.5, (p.z > way.z + 1.5 ? way.z + 1 : way.z - way.b - 1.5) - p.z), o.pace === 'walk')
      const running = h.steps.length > 0 && sim.time - h.steps[h.steps.length - 1] < 0.42 && Math.abs(h.steps[h.steps.length - 2] - c.z) < 4 && o.side === 'close to the edge, further out when he hears running'
      const out = o.side === 'on the edge' ? 0 : o.side === 'a step out from the edge' ? 0.9 : running ? 0.95 : 0.12
      // The line past the edge, carried on to where he would stand.
      const reach = (p.z - c.z + c.b) / Math.max(1, p.z - c.z)
      const spot = v3(p.x + (c.x - p.x) * reach - c.s * out, c.y + (c.stand === 'low' ? g.crouchHeadY : g.headY), c.z - c.b)
      const aim: V3 = o.side === 'down the middle of the route' ? v3(c.lane, spot.y, c.z - 8) : spot
      if (o.height === 'level with his own eyes') aim.y = eye.y
      else if (o.height === 'chest height') aim.y -= 0.42
      else if (o.height === 'on the floor ahead') aim.y = eye.y - dist(v3(eye.x, 0, eye.z), v3(aim.x, 0, aim.z)) * 0.3
      hands.aim(sim, `${k}${running}`, aim)
    }
  },
}

/** Seconds of running from the start to `z`. */
const allowed = (z: number, g: GameProfile): number => (3 - z) / (PACE * g.rifle.speed)

const deg = (a: number): string => `${Math.abs(a).toFixed(1)} degrees`
/** Centimetres that an angle in degrees covers at `range` metres. */
const cm = (a: number, range: number): number => Math.round(Math.tan(Math.abs(a) * DEG) * range * 100)
const where = (a: number, plus: string, minus: string): string => `${deg(a)} ${a > 0 ? plus : minus}`
const ms = (a: number[]): number => Math.round(median(a) * 1000)

/** Put someone behind a corner, out of the player's sight, so that he shows at the planned distance. Null if there is no such place any more. */
async function enter(s: Stage, c: Plan, until: (done: () => boolean) => Promise<boolean>, T: (typeof TIERS)[number]): Promise<Actor | null> {
  const { sim, game } = s, z = c.z - c.b, p = sim.player.pos, eye = v3(c.lane, c.y || game.headY, c.z + 8)
  const holds = c.move === 'holds', creeps = c.move === 'creeps', far = holds ? 4.5 : creeps ? 5 : RUNUP
  if (p.z - c.z < (holds ? 4 : far + 3)) return null
  const out: Waypoint = { x: c.x - c.s * 1, z, strafe: true, look: eye }
  const path: Waypoint[] = holds ? [] : creeps ? [{ x: c.x + c.s * 1.35, z, strafe: true, look: eye, wait: s.rng.range(0.55, 0.8) }, { ...out, gait: 'walk' }] : [out]
  const bot = sim.spawn({ pos: v3(c.x + c.s * far, c.y, z), look: eye, brain: brainFor(T.level, { fov: 85, headBias: T.head }), crouch: c.stand === 'low', path, hidden: true })
  bot.pos.y = bot.prev.y = c.y
  bot.held = true
  if (holds) {
    // He keeps just out of the line past the corner until the player is `a` short of it. Then he stands with a shoulder
    // in it, so he shows there whatever way the player runs. Never right after the last fight: the player gets time to
    // look at the next corner.
    const from = sim.time + 0.55
    await until(() => {
      const short = Math.max(1, p.z - c.z), across = (c.x - p.x) * c.s
      const show = short <= c.a && (across > 0.3 || short < 5) && sim.time >= from
      bot.pos.x = bot.prev.x = c.x + c.s * Math.min(4.5, (show ? 0.2 : 0.27) + (Math.max(0, across) * c.b) / short)
      return show
    })
  } else await until(() => p.z - c.z <= c.a + far + (creeps ? 5 : 0))
  bot.held = false
  bot.hidden = false
  // The player has found a way to look in there already. Nobody appears out of thin air.
  if (!holds && sight(sim.world, sim.eye(1), bot, game).any) { sim.remove(bot); return null }
  return bot
}
