import type { Actor, Waypoint } from '../core/actor'
import { brainFor } from '../core/actor'
import { chestOf, headOf, makeBody, sight } from '../core/body'
import type { GameId } from '../core/profile'
import { mean, median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, clamp, dirFrom, dist, dist2d, mad, pitchTo, v3, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef } from '../stage/types'

type Range = 'close' | 'middle' | 'far'
const RANGES: Range[] = ['close', 'middle', 'far']
/** One stretch of map holds five fights: a close one, a middle one and three far ones. */
const REPS = 20, BLOCK = 5, FARS = (REPS / BLOCK) * 3
/** Fights needed, and how many of the far ones. */
const BAR = 15, FAR_BAR = 7
/** Seconds for a fight. */
const WHOLE = 12
const CLOSE = 10, FAR = 18
/** Metres the player may still come closer before a far enemy is out. He is placed that much past FAR, so that he steps out past it. */
const SPARE = 2.5
const rangeOf = (d: number): Range => (d < CLOSE ? 'close' : d < FAR ? 'middle' : 'far')
/** Bullets allowed for each enemy, past FAR metres, and for two of them there. */
const ROUNDS: Record<GameId, { near: number; far: number; two: number }> = { cs2: { near: 9, far: 3, two: 6 }, val: { near: 7, far: 3, two: 5 } }
/** Degrees a far enemy is off after his first flick. Sharper than this, he decides the fight and not the way the player fires. */
const FAR_ERROR = 1.5
/** Metres per range, how sharp he is, and whether the close ones keep stepping from side to side. */
const TIERS: { close: [number, number]; middle: [number, number]; far: [number, number]; level: number; strafe: boolean }[] = [
  { close: [6, 8], middle: [11, 13], far: [21, 23], level: 0, strafe: false },
  { close: [6, 9], middle: [14, 17], far: [26, 28], level: 1, strafe: false },
  { close: [6, 9], middle: [14, 17], far: [25, 27.5], level: 1, strafe: true },
  { close: [6, 9], middle: [14, 17.5], far: [24.5, 27], level: 2, strafe: true },
  { close: [6, 9], middle: [10.5, 12.5], far: [24.5, 27], level: 2, strafe: true },
]
/** Length of a stretch in metres: room for BLOCK fights, also for someone who runs on between them. */
const LONG = 78

interface Bullet { range: Range; idx: number; t: number; hit: boolean; steady: boolean; /** Degrees above and to the right of his chest. */ up: number; side: number }
const GROUPS: [string, (i: number) => boolean][] = [['1 to 3', i => i < 3], ['4 to 7', i => i >= 3 && i < 7], ['8 and later', i => i >= 7]]
const pct = (b: Bullet[]): string => `${b.filter(x => x.hit).length} of ${b.length} hit (${Math.round((100 * b.filter(x => x.hit).length) / b.length)}%)`
/** Length of the longest unbroken run of fire. */
const longest = (b: Bullet[]): number => {
  let most = 0, n = 0
  b.forEach((x, i) => { n = i > 0 && x.t - b[i - 1].t < 0.16 ? n + 1 : 1; most = Math.max(most, n) })
  return most
}

export const spray: SetDef = {
  skill: 'spray',
  title: 'Long way',
  brief: 'Move up the map and kill everyone who steps out, near and far, before they kill you.',
  limit: (tier, game) => `At most ${ROUNDS[game.id].near} bullets for each enemy${tier > 1 && game.id === 'val' ? `. Past ${FAR} m they come in twos: ${ROUNDS.val.two} for both` : `, ${ROUNDS[game.id].far} past ${FAR} m`}. Each fight may take ${WHOLE} s. Pass: ${BAR} of ${REPS}, with ${FAR_BAR} of the ${FARS} far ones.`,
  about: `${REPS} fights while moving up a map, ${BAR} needed, and at least ${FAR_BAR} of the ${FARS} far ones: 4 close (6 to 9 m), 4 middle (11 to 17 m), ${FARS} far (21 to 28 m). A fight counts when everyone in it is dead, the player is alive, and no more bullets were used than allowed, counted from when the first of them comes into view: ${ROUNDS.cs2.near} per enemy, ${ROUNDS.cs2.far} past ${FAR} m (Valorant ${ROUNDS.val.near} and ${ROUNDS.val.far}, or ${ROUNDS.val.two} for two). From tier 2 the close ones come in pairs and from tier 3 one of the two steps from side to side: pausing between bursts there gets the player killed. Unbroken fire at the far ones shows as "more bullets than allowed", as long runs of fire far away and as a low hit share for bullets 4 to 7 and 8 and later. At tier 5 the middle ones are pairs too, and there unbroken fire beats bursts, in CS2 by a lot. Bullets landing high mean the climb was not pulled down. Single shots to the head win at every range, as in the game: a player who passes that way has few bullets past the third, and their recoil control has not been measured. In CS2 the AK path is the same every time. In Valorant the climb is fixed but after about 6 bullets the side changes at random, so long fire falls apart sooner; three hits kill there, so the far ones come in pairs from tier 2 and stand 3 m nearer than in CS2.`,
  tiers: ['one at a time, up to 23 m, slow to react', 'the close ones come in pairs, far ones up to 28 m', 'one of each close pair steps from side to side', 'quicker', 'the middle ones come in pairs as well'],

  async run(s, tier) {
    const { sim, rng, game } = s, base = TIERS[tier - 1]
    // Two at once and one hit less per kill leave less room for a miss in Valorant, so far is nearer there.
    const T = game.id === 'val' && tier > 1 ? { ...base, far: [base.far[0] - 3, base.far[1] - 3] as [number, number] } : base
    const family = rng.pick(['street', 'yard', 'pillars'] as const)
    const half = { street: 4.6, yard: 8.5, pillars: 6.2 }[family]
    // Every stretch has each range once, and far three times: there the way of firing decides most.
    const deal = Array.from({ length: REPS / BLOCK }, () => rng.shuffle<Range>([...RANGES, 'far', 'far'])).flat()
    let covers: Box[] = [], spots: V3[] = [], from = 0, built = -BLOCK
    /** A new stretch, from fight `i` on. */
    const build = (i: number): void => {
      covers = []; spots = []; from = 0; built = i
      let side = rng.sign()
      for (let z = -4.5; z > -LONG + 3; z -= rng.range(2.2, 3.2)) {
        side = rng.chance(0.75) ? -side as 1 | -1 : side
        if (family === 'street') { const w = rng.range(1.5, 2.3); covers.push(box(side * (half - w / 2), z, w, 0.5, 2.8, 'wall')) }
        else if (family === 'yard') { const w = rng.range(1.3, 2); covers.push(box(side * rng.range(1.5 + w / 2, half - 1.2 - w / 2), z, w, rng.range(0.8, 1.6), 2.4, rng.chance(0.5) ? 'crate' : 'metal')) }
        else covers.push(box(side * rng.range(2.2, 3.9), z, 1.2, 1.2, 3.4, 'trim'))
      }
      const wall = (x0: number, z0: number, x1: number, z1: number): Box => span(x0, z0, x1, z1, 3.6)
      s.load([...covers, wall(-half, 1.5, half, 2), wall(-half, -LONG, half, -LONG - 0.5), wall(-half - 0.5, 2, -half, -LONG - 0.5), wall(half, 2, half + 0.5, -LONG - 0.5)], v3(0, 0, 0), 0)
    }
    const inSight = (a: Actor): boolean => sight(sim.world, sim.eye(1), a, game).any
    interface Way { from: V3; to: V3; out: 1 | -1; d: number }
    /** Somewhere hidden to step out from, at the wanted range: away from everywhere used on this stretch, or a few metres from `mate`. Null when the player stands where nothing is in view. */
    const place = (range: Range, wide: boolean, mate?: Way): Way | null => {
      const eye = sim.eye(1), on = { ...eye, z: eye.z - 1.5 }, [lo, hi] = T[range], ways: Way[] = []
      const shown = (p: V3, from: V3): number => sight(sim.world, from, makeBody(p), game).share
      const fits = (p: V3): boolean => sim.world.fits(p, 0.3, game.height)
      for (const c of covers) for (const out of [-1, 1] as const) {
        const x = (c.min.x + c.max.x) / 2, w = (c.max.x - c.min.x) / 2, z = c.min.z - 0.5
        const from = v3(clamp(x + (x - eye.x) * 0.06, c.min.x + 0.3, c.max.x - 0.3), 0, z), to = v3(x + out * (w + rng.range(0.6, 1.3)), 0, z)
        const more = v3(to.x + out * 1.3, 0, z)
        if (z > eye.z - 4 || Math.abs(to.x - eye.x) > 0.65 * (eye.z - z) || !fits(from) || !fits(to) || shown(from, eye) > 0 || shown(to, eye) < 0.9 || shown(to, on) < 0.9 || (wide && (!fits(more) || shown(more, eye) < 0.9))) continue
        const d = dist2d(eye, to)
        // The bullet limit hangs on this line, so nobody steps out on the wrong side of it.
        if (range === 'far' ? d < FAR + SPARE : d >= FAR) continue
        ways.push({ from, to, out, d })
      }
      const off = (y: Way): number => Math.max(0, lo - y.d, y.d - hi)
      const fresh = (y: Way): number => Math.min(6, ...spots.map(q => dist2d(q, y.to))) + rng.range(0, 1.5)
      // Two at once stand apart, but near enough to turn from one to the other.
      const cost = (y: Way): number => (mate ? off(y) + Math.abs(dist2d(mate.to, y.to) - 3) + (dist2d(mate.to, y.to) < 2 ? 9 : 0) : off(y) * 10 - fresh(y) + (spots.some(q => dist2d(q, y.to) < 1.5) ? 20 : 0))
      if (!ways.length) return null
      const best = ways.map(y => ({ y, c: cost(y) })).reduce((a, b) => (b.c < a.c ? b : a)).y
      spots.push(best.to)
      return best
    }

    const all: Bullet[] = [], runs: Record<Range, number[]> = { close: [], middle: [], far: [] }
    const dealt: Record<Range, number> = { close: 0, middle: 0, far: 0 }, won = { ...dealt }
    let good = 0, died = 0, over = 0, slow = 0, pairs = 0, pairsWon = 0, here: Bullet[] = []
    const told = new Set<Range>()
    const off = sim.on(e => {
      if (e.type !== 'shot' || e.who !== 0) return
      const near = sim.nearestVisible()
      if (!near) return
      const chest = chestOf(near.actor, game, sim.alpha)
      here.push({
        range: rangeOf(dist2d(e.from, near.actor.pos)), idx: Math.round(sim.weapon.idx - 1), t: sim.time, hit: e.hit !== null, steady: sim.steady,
        up: (pitchTo(e.from, e.to) - pitchTo(e.from, chest)) / DEG, side: (yawTo(e.from, chest) - yawTo(e.from, e.to)) / DEG,
      })
    })
    try {
      for (const [i, range] of deal.entries()) {
        if (i - built >= BLOCK || sim.player.pos.z < -LONG + T.far[1] + 4) { await fallen(s); build(i) }
        else if (!sim.player.alive) { sim.actors = []; sim.respawn({ ...sim.player.pos }, 0) }
        s.hint = { rep: i }
        // The next one comes once the player has moved on, or tires of waiting.
        const on = rng.range(3.5, 6)
        await s.until(() => sim.player.pos.z < from - on, 2.2)
        sim.player.hp = 100
        sim.actors = []
        if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
        here = []
        // Three hits are enough for a Vandal, so one far enemy says little about long fire. Two do.
        const pair = range === 'close' ? tier > 1 : range === 'far' ? tier > 1 && game.id === 'val' : tier === 5, strafe = T.strafe && range === 'close'
        const both = (): Way[] => { const w = place(range, strafe), mate = w && pair ? place(range, false, w) : null; return w && !pair ? [w] : w && mate ? [w, mate] : [] }
        let ways = both()
        for (let k = 0; !ways.length; k++) { if (k < 8) await s.wait(0.25); else build(i); ways = both() }
        const start = sim.time, look = { ...sim.player.pos }
        const bots = ways.map((y, k) => {
          const { x, z } = y.to, steps = strafe && k === 0, path: Waypoint[] = [{ x, z, look, wait: steps ? 0 : 2.5 }]
          // Step, stop and shoot, step back.
          if (steps) for (let n = 0; n < 30; n++) path.push({ x: x + y.out * (n % 2 ? rng.range(0.9, 1.3) : rng.range(0, 0.3)), z, look, strafe: true, wait: rng.range(0.2, 0.4) })
          // With nobody to shoot at he walks into the open middle, so two people behind cover never wait for each other.
          const mid = Math.sign(x) * 0.7
          if ([0.2, 0.4, 0.6, 0.8, 1].every(u => sim.world.fits(v3(x + (mid - x) * u, 0, z), 0.3, game.height))) path.push({ x: mid, z, look, strafe: true, gait: 'walk' })
          return sim.spawn({ pos: y.from, look, path, delay: k * { close: 0.8, middle: 0.6, far: 1.1 }[range], brain: brainFor(T.level - (range === 'middle' && !pair ? 0 : range === 'middle' ? 2 : 1), { fov: 80, stopToShoot: false, ...(range === 'far' ? { error: FAR_ERROR } : {}) }) })
        })
        const mind = (): void => {
          for (const [k, b] of bots.entries()) {
            // He comes all the way out before he plants his feet, or he would shoot from a gap too thin to shoot back into.
            if (b.leg > 0 && !(strafe && k === 0)) b.brain.stopToShoot = true
            // Someone who runs past him is heard.
            if (sim.time > start + 4) b.brain.hears = true
          }
        }
        const cap = ROUNDS[game.id]
        const before = sim.tele.shots.length, clock = (label: string): void => s.clock?.({ label, of: WHOLE, left: () => WHOLE - (sim.time - start) })
        // Bullets count from the moment someone is in view, and from then on the ones left are on screen. Not sooner: the number would tell how far away he will step out.
        // The metres and the limit are those of that moment too.
        let fired: number | null = null, shown = Infinity, m = Math.round(ways[0].d), allowed = 0
        const count = (): void => {
          if (fired === null) {
            const eye = sim.eye(1), d = Math.min(...bots.filter(inSight).map(b => dist2d(eye, b.pos)))
            if (d < Infinity) {
              fired = sim.tele.shots.length
              if (d >= FAR) { m = Math.max(FAR + 1, Math.ceil(d)); allowed = pair ? cap.two : cap.far } else { m = Math.floor(d); allowed = cap.near * bots.length }
            }
          }
          if (fired === null) return
          const left = Math.max(-1, allowed - (sim.tele.shots.length - fired))
          if (left !== shown) { shown = left; clock(left < 0 ? 'Too many bullets, time' : `${left} bullet${left === 1 ? '' : 's'} left, time`) }
        }
        clock('Fight')
        const end = await duel(s, bots, 90, () => { mind(); count(); return sim.time > start + WHOLE && !bots.some(b => b.alive && inSight(b)) })
        s.clock?.(null)
        const late = sim.time > start + WHOLE
        const shots = sim.tele.shots.slice(before), used = fired === null ? 0 : sim.tele.shots.length - fired
        dealt[range]++
        if (bots.length > 1) pairs++
        let why = ''
        if (end.died) { died++; why = shots.length ? `You fired ${shots.length} bullet${shots.length > 1 ? 's' : ''}, ${shots.filter(b => b.hit !== null).length} hit, and you were killed` : 'You were killed before you fired' }
        else if (!end.won || late) { slow++; why = `You took more than ${WHOLE} s over this fight` }
        else if (used > allowed) { over++; why = `You used ${used} bullets on ${bots.length > 1 ? 'two enemies' : 'an enemy'} at ${m} m, where the limit is ${allowed}` }
        const ok = why === ''
        if (ok) { good++; won[range]++; if (bots.length > 1) pairsWon++ }
        if (here.length) runs[range].push(longest(here))
        all.push(...here)
        if (!ok && here.length && !told.has(range)) {
          told.add(range)
          s.moment(`Fight ${i + 1}, ${m} m${bots.length > 1 ? ', two of them' : ''}`, `${why}. Longest unbroken run ${longest(here)}. ${GROUPS.map(([n, f]) => [n, here.filter(b => f(b.idx))] as const).filter(g => g[1].length).map(([n, g]) => `Bullets ${n}: ${pct(g)}`).join('. ')}. ${end.taken} bullets hit the player.`, bots.find(b => b.alive)?.id ?? bots[0].id)
        }
        s.progress(i + 1, REPS, ok, why)
        sim.actors = sim.actors.filter(a => !a.alive)
        from = sim.player.pos.z
      }
    } finally { off() }

    const facts: string[] = []
    facts.push(`Won: ${RANGES.map(r => `${won[r]} of ${dealt[r]} ${r} (${Math.round(T[r][0])} to ${Math.round(T[r][1])} m)`).join(', ')}.`)
    if (died + over + slow) facts.push(`Not won: ${[[died, 'the player was killed'], [over, 'more bullets than allowed'], [slow, 'out of time']].filter(x => x[0]).map(([n, w]) => `${w} in ${n}`).join(', ')}.`)
    const near = all.filter(b => b.range === 'close'), past = all.filter(b => b.range !== 'close')
    for (const [name, set] of [[`Past ${CLOSE} m`, past], ['Close', near]] as const) {
      const groups = GROUPS.map(([n, f]) => [n, set.filter(b => f(b.idx))] as const).filter(g => g[1].length >= 6)
      if (groups.length) facts.push(`${name}, by place in the run of fire: ${groups.map(([n, g]) => `bullets ${n}: ${pct(g)}`).join('; ')}.`)
    }
    if (all.length) facts.push(`Median longest unbroken run of fire: ${RANGES.filter(r => runs[r].length).map(r => `${median(runs[r])} ${r}`).join(', ')}.`)
    const late = all.filter(b => b.idx >= 3), moving = all.filter(b => !b.steady), up = mean(late.map(b => b.up))
    if (late.length >= 6) facts.push(`Bullets 4 and later landed ${Math.abs(up).toFixed(1)} degrees ${up >= 0 ? 'above' : 'below'} his chest on average and ${median(late.map(b => Math.abs(b.side))).toFixed(1)} to the side.`)
    if (moving.length >= 6) facts.push(`${moving.length} of ${all.length} bullets left while moving; ${pct(moving)}.`)
    if (pairs) facts.push(`Two enemies in one fight: won ${pairsWon} of ${pairs}.`)
    const firsts = all.filter(b => b.idx === 0)
    return { pass: good >= BAR && won.far >= FAR_BAR, score: `${good} of ${REPS}, ${won.far} of ${dealt.far} far`, share: good / REPS, layout: family, facts: facts.slice(0, 7), also: firsts.length >= 8 ? { first: firsts.filter(b => b.hit).length / firsts.length } : {} }
  },

  orders: {
    close: { about: `How he fires at someone closer than ${CLOSE} m.`, options: ['hold the trigger', 'bursts of three', 'single shots'] },
    middle: { about: `How he fires from ${CLOSE} to ${FAR} m.`, options: ['hold the trigger', 'bursts of three', 'single shots'] },
    far: { about: `How he fires past ${FAR} m.`, options: ['hold the trigger', 'bursts of three', 'single shots'] },
    recoil: { about: 'What he does about the climb.', options: ['pull down', 'leave it'] },
    aim: { about: 'Where he puts the first bullet.', options: ['head', 'chest'] },
  },
  best: tier => ({ close: 'hold the trigger', middle: tier === 5 ? 'hold the trigger' : 'bursts of three', far: 'single shots', recoil: 'pull down', aim: 'head' }),
  rookie: { close: 'hold the trigger', middle: 'hold the trigger', far: 'hold the trigger', recoil: 'leave it', aim: 'chest' },
  lazy: {
    'always holds the trigger': { close: 'hold the trigger', middle: 'hold the trigger', far: 'hold the trigger', recoil: 'pull down', aim: 'head' },
    'always bursts': { close: 'bursts of three', middle: 'bursts of three', far: 'bursts of three', recoil: 'pull down', aim: 'head' },
    'single shots at the body': { close: 'single shots', middle: 'single shots', far: 'single shots', recoil: 'pull down', aim: 'chest' },
  },
  pilot(o, s) {
    const rng = s.rng.fork(), hands = new Hands(rng.fork(), { react: 0.24, error: 0.3 })
    let target = -1, count = 0, last = -1, pauseTill = 0, idx = 0, gain = 1, across = 1, seenSide = 0, drift = { up: 0, side: 0 }
    const pace = v3()
    return sim => {
      const seen = hands.enemies(sim), a = seen.find(x => x.id === target) ?? seen[0]
      const w = sim.weapon, r = sim.profile.rifle, val = sim.profile.id === 'val'
      if (!a) { target = -1; count = 0; last = w.lastAt; pace.x = 0; pace.z = 0; hands.hold(sim, false); hands.sweep(sim, 0, 0, 160); if (sim.time - w.lastAt < 0.7) hands.counter(sim); else hands.push(sim, -clamp(sim.player.pos.x, -1, 1), -3); return }
      hands.counter(sim)
      if (w.ammo === 0) { sim.reload(); hands.hold(sim, false); count = 0; return }
      target = a.id
      if (w.lastAt !== last) { last = w.lastAt; count++; drift.up += rng.gauss(0, 0.2); drift.side += rng.gauss(0, 0.2) }
      // A new run of fire: this time the pull is a little more or less than the climb.
      if (w.idx < 0.1) { gain = rng.gauss(0.92, 0.15); across = rng.gauss(0.7, 0.3); seenSide = 0; drift = { up: 0, side: 0 } }
      // The hand trails the gun by about half a bullet. The Valorant side is not known in advance, only followed.
      idx += (w.idx - idx) * 0.13
      const p = r.pattern(idx, w.seed)
      seenSide += (p.yaw - seenSide) * 0.035
      const pull = o.recoil === 'pull down' ? { up: p.pitch * gain, side: (val ? seenSide : p.yaw) * across } : { up: 0, side: 0 }
      const eye = sim.eye(1), mode = o[rangeOf(dist2d(eye, a.pos))], tap = mode === 'single shots'
      // The eye follows a steady walk well and is late by about a tenth of a second on every change of pace.
      pace.x += (a.vel.x - pace.x) * 0.07; pace.z += (a.vel.z - pace.z) * 0.07
      const spot = mad(mad(o.aim === 'chest' ? chestOf(a, sim.profile) : mad(headOf(a, sim.profile), v3(0, 1, 0), tap ? 0 : -0.2), a.vel, -0.1), pace, 0.1), d = dist(eye, spot)
      const yaw = yawTo(eye, spot) + (pull.side + drift.side - w.view.yaw) * DEG, pitch = pitchTo(eye, spot) + (drift.up - pull.up + w.view.pitch) * DEG
      const left = hands.aim(sim, a.id, mad(eye, dirFrom(yaw, pitch), d), true)
      const on = sim.steady && sim.world.los(eye, spot) && left < (tap ? Math.atan2(sim.profile.headR, d) / DEG : clamp(Math.atan2(0.2, d) / DEG, 0.45, 1.6))
      if (mode === 'hold the trigger') { if (on || count > 0) hands.hold(sim, true); return }
      const most = tap ? 1 : 3
      if (count >= most) { hands.hold(sim, false); count = 0; pauseTill = sim.time + (tap ? 0.36 : r.recover + 0.08) }
      if (sim.time < pauseTill) return
      if (tap) { if (on && w.ready(sim.time)) hands.tap(sim) } else if (on || count > 0) hands.hold(sim, true)
    }
  },
}
