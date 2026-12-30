import type { Actor } from '../core/actor'
import { brainFor } from '../core/actor'
import { headOf, makeBody, sight } from '../core/body'
import type { ShotRec } from '../core/telemetry'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, dist2d, v3 } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef } from '../stage/types'

const REPS = 20
const BAR = 14
/** Crossings before the place changes. */
const BLOCK = 4
/** Seconds to get behind a block again after a crossing, and for a whole crossing. */
const BACK = 4, WHOLE = 9
/** Share of run speed that counts as running: one key held along the block or the wall behind him leaves 0.63. With the walk key down nobody runs, although a walk along the rail reaches 0.7 in CS2. */
const RUN = 0.62
/** Distance to the enemy, how sharp he is, and seconds allowed from leaving run speed to the first bullet. */
const TIERS = [
  { near: 8, far: 11, level: 0, cap: 9 },
  { near: 10, far: 13, level: 1, cap: 0.6 },
  { near: 11, far: 15, level: 2, cap: 0.5 },
  { near: 13, far: 17, level: 3, cap: 0.45 },
  { near: 12, far: 18, level: 4, cap: 0.45 },
] as const

interface Hint { rep: number; dir: 1 | -1; gap: number; rest: V3 }

export const stop: SetDef = {
  skill: 'stop',
  title: 'Crossing',
  brief: 'Run from block to block. Someone holds the lane between them: kill him on your way across, before he kills you. Stop before you shoot.',
  limit: tier => `Once you slow down, your first bullet has to leave within ${Math.min(2, TIERS[tier - 1].cap)} s. The bar above the crosshair shows the time left. Each crossing has to be over in ${WHOLE} s: that clock is at the top. Pass: ${BAR} of ${REPS}.`,
  about: `20 crossings, ${BAR} needed. A crossing counts when the player ran into the gap, the first bullet from there left below the accurate-speed threshold soon enough after slowing down, and the enemy died with the player alive. The enemy shoots back at every tier. Shooting on the run shows as "left while still moving". Stopping dead long before shooting shows as a long time from slowing to the shot. In CS2 the opposite key reaches accurate speed in about 75 ms and letting go takes about 205 ms. In Valorant the opposite key gains very little, so the lesson there is to stop at all.`,
  tiers: ['10 m, slow enemy', '12 m, first bullet within 0.6 s of slowing down', '13 m, 0.5 s, quicker enemy', '15 m, 0.45 s, quick enemy', 'up to 18 m, 0.45 s, sharp enemy, some crouched'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1], cap = Math.min(2, T.cap)
    const family = rng.pick(['yard', 'alley', 'warehouse'] as const)
    let good = 0, moving = 0, late = 0, walked = 0, none = 0, died = 0, movingHits = 0, steadyHits = 0, steadyShots = 0
    const speeds: number[] = [], times: number[] = [], spots: V3[] = []
    let gap = 6, side: 1 | -1 = rng.sign(), depth = 12
    /** Behind his block, turned half way to the gap: straight ahead he would see nothing but the block. */
    const start = (): [V3, number] => [v3(side * (gap / 2 + 1.7), 0, 0), side * 45 * DEG]
    const build = (): void => {
      gap = family === 'alley' ? rng.range(4.8, 5.6) : rng.range(6, 7.2)
      depth = T.far + 3
      const w = gap / 2 + 3.2, boxes: Box[] = [
        span(-w, -1.2, -gap / 2, -1.7, 3), span(gap / 2, -1.2, w, -1.7, 3), span(-gap / 2, -1.35, gap / 2, -1.5, 0.85, 'trim'),
        span(-w, 2.4, w, 2.9, 3.4), span(-w - 0.5, 2.9, -w, -depth - 0.5, 3.4), span(w, 2.9, w + 0.5, -depth - 0.5, 3.4), span(-w, -depth, w, -depth - 0.5, 3.4),
      ]
      // Things to stand beside. They stop low enough or far enough to the side to leave the lane open.
      for (const d of [-1, 1]) {
        const x = d * rng.range(gap / 2 + 0.2, w - 0.8), z = -rng.range(T.near * 0.5, T.near - 1)
        boxes.push(family === 'yard' ? box(x, z, 1.1, 1.1, 1.1, 'crate') : family === 'alley' ? box(x, z, 0.7, 2.4, 2.4, 'wood') : box(x, z, 1.6, 0.9, 2.2, 'metal'))
      }
      s.load(boxes, ...start())
    }
    const inSight = (a: Actor): boolean => sight(sim.world, sim.eye(1), a, game).any
    /** Of a handful of random places out of the player's sight, the one farthest from everywhere someone has stood in this set. */
    const place = (): V3 => {
      const room = (p: V3): number => Math.min(9, ...spots.map((q, i) => dist2d(p, q) * (i === spots.length - 1 ? 0.6 : 1)))
      const tries = Array.from({ length: 12 }, () => v3(rng.range(-gap / 2 + 0.4, gap / 2 - 0.4), 0, -rng.range(T.near, T.far)))
      const unseen = tries.filter(p => !sight(sim.world, sim.eye(1), makeBody(p), game).any)
      const best = (unseen.length ? unseen : tries).reduce((x, y) => (room(y) > room(x) ? y : x))
      spots.push(best)
      return best
    }
    const hidden = (): boolean => Math.abs(sim.player.pos.x) > gap / 2 + 1.25 && sim.player.pos.z > -1.2
    for (let i = 0; i < REPS; i++) {
      if (i % BLOCK === 0) { await fallen(s); build() }
      else if (!sim.player.alive) { sim.actors = []; sim.respawn(...start()) }
      sim.player.hp = 100
      // The next one arrives once the player is behind a block again.
      const back = sim.time
      if (i > 0) s.clock?.({ label: 'Get behind a block', of: BACK, left: () => (hidden() ? BACK : BACK - (sim.time - back)) })
      if (!(await s.until(hidden, BACK))) sim.respawn(...start())
      side = sim.player.pos.x > 0 ? 1 : -1
      sim.actors = sim.actors.filter(a => a.alive)
      if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
      const dir = -side as 1 | -1
      const bot = sim.spawn({ pos: place(), look: v3(side * gap / 2, 0, 0), crouch: tier === 5 && rng.chance(0.3), brain: brainFor(T.level, { fov: 80 }) })
      s.hint = { rep: i, dir, gap, rest: v3(0, game.headY, -(T.near + T.far) / 2) } satisfies Hint
      let fastAt = -9
      const runs = (): boolean => sim.speedFrac >= RUN && !sim.input.walk
      const from = sim.tele.shots.length, begin = sim.time
      /** The first bullet from the gap. One fired behind a block says nothing. */
      const first = (): ShotRec | undefined => sim.tele.shots.find((x, k) => k >= from && Math.abs(x.from.x) <= gap / 2 + 1.25)
      s.clock?.({ label: 'Cross', of: WHOLE, left: () => WHOLE - (sim.time - begin) })
      s.clock?.({ label: 'Shoot', near: true, of: cap, left: () => (fastAt < 0 || runs() || first() ? cap : cap - (sim.time - fastAt)) })
      const end = await duel(s, [bot], WHOLE, () => {
        if (!first()) fastAt = hidden() ? -9 : runs() ? sim.time : fastAt
        return dir * sim.player.pos.x > gap / 2 + 1.25 && !inSight(bot)
      })
      const shot = first(), after = shot ? shot.t - fastAt : 9, timeUp = sim.time - begin >= WHOLE - 0.1
      if (shot) {
        speeds.push(shot.speedFrac)
        if (shot.steady) { steadyShots++; if (shot.hit) steadyHits++; if (after < 3) times.push(after) } else { moving++; if (shot.hit) movingHits++ }
      }
      let why = ''
      const air = !!shot && !shot.steady && shot.speedFrac <= game.accurateFrac, how = `You shot while ${air ? 'in the air' : 'still moving'}`
      if (end.died) { died++; why = !shot ? 'He killed you before you fired' : shot.steady ? `He killed you: ${end.lost}` : `He killed you. ${how}` }
      else if (!shot) { none++; why = timeUp ? `Time ran out: ${WHOLE} s for a crossing` : 'You crossed without shooting at him' }
      else if (!shot.steady) why = `${how}. ${air ? 'Land' : 'Stop'} first, then shoot`
      else if (fastAt < 0) { walked++; why = 'You did not run into the gap before you shot. Run, stop, shoot' }
      // Rounded up, or a time just over the limit would read like the limit.
      else if (after > cap) { late++; why = `Too slow: you shot ${(Math.ceil(after * 100) / 100).toFixed(2)} s after slowing down. The limit is ${cap.toFixed(2)} s` }
      else if (!end.won) why = timeUp ? `Time ran out: ${WHOLE} s for a crossing` : 'You got across, but did not kill him'
      const ok = why === ''
      if (ok) good++
      else if (shot && (i % 3 === 0 || moving === 1)) {
        s.moment(`Crossing ${i + 1}`, `${why}. First bullet at ${Math.round(shot.speedFrac * 100)}% of run speed (accurate below ${Math.round(game.accurateFrac * 100)}%), ${Math.round(after * 1000)} ms after leaving run speed. ${shot.hit ? `Hit ${shot.hit.zone}.` : 'Missed.'} He hit the player ${end.taken} times.`, bot.id)
      }
      s.clock?.(null)
      s.progress(i + 1, REPS, ok, why)
      // Someone who was run past fights on until he is out of sight.
      if (bot.alive && sim.player.alive) { await s.until(() => !bot.alive || !sim.player.alive || !inSight(bot), 9); if (sim.player.alive) sim.remove(bot) }
    }
    const facts: string[] = []
    if (died) facts.push(`Died in ${died} of ${REPS} crossings.`)
    if (moving) facts.push(`${moving} first bullets left while still moving; ${movingHits} of those hit.`)
    if (steadyShots) facts.push(`${steadyShots} first bullets left at accurate speed; ${steadyHits} of those hit.`)
    if (late) facts.push(`${late} came later than ${cap} s after slowing down.`)
    if (walked) facts.push(`The player did not run into the gap in ${walked} of ${REPS} crossings.`)
    if (none) facts.push(`No shot in ${none} of ${REPS} crossings.`)
    if (speeds.length) facts.push(`Median speed at the first bullet: ${Math.round(median(speeds) * 100)}% of run speed. Accurate below ${Math.round(game.accurateFrac * 100)}%.`)
    if (times.length) facts.push(`Median time from leaving run speed to the first bullet: ${Math.round(median(times) * 1000)} ms.`)
    return { pass: good >= BAR, score: `${good} of ${REPS}`, share: good / REPS, layout: family, facts, also: steadyShots >= 8 ? { first: steadyHits / steadyShots } : {} }
  },

  orders: {
    stop: { about: 'How he slows down before the shot.', options: ['opposite key', 'let go', 'does not stop'] },
    shoot: { about: 'When he pulls the trigger.', options: ['as soon as he is slow', 'as soon as he sees him', 'after a pause'] },
    move: { about: 'How he crosses.', options: ['run', 'walk'] },
  },
  best: () => ({ stop: 'opposite key', shoot: 'as soon as he is slow', move: 'run' }),
  rookie: { stop: 'let go', shoot: 'as soon as he sees him', move: 'run' },
  lazy: {
    'never stops': { stop: 'does not stop', shoot: 'as soon as he sees him', move: 'run' },
    'walks across': { stop: 'opposite key', shoot: 'as soon as he is slow', move: 'walk' },
    'stops and waits': { stop: 'opposite key', shoot: 'after a pause', move: 'run' },
  },
  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.2, error: 0.22 })
    let rep = -1, stopAt = 0, firedAt = 0
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.rep === undefined) return
      if (h.rep !== rep) { rep = h.rep; stopAt = 0; firedAt = 0; hands.hold(sim, false); hands.reset() }
      const foe = hands.enemies(sim)[0]
      const off = foe ? hands.aim(sim, foe.id, headOf(foe, sim.profile), true) : hands.aim(sim, 'rest', h.rest, true)
      if (!foe) { hands.hold(sim, false); hands.push(sim, h.dir, 0, o.move === 'walk'); return }
      if (stopAt === 0 && (o.shoot !== 'as soon as he sees him' || firedAt)) stopAt = sim.time
      if (stopAt === 0 || o.stop === 'does not stop') hands.push(sim, h.dir, 0, o.move === 'walk')
      else if (o.stop === 'opposite key') hands.counter(sim)
      else hands.still(sim)
      const eager = o.shoot === 'as soon as he sees him', wait = o.shoot === 'after a pause' ? 0.7 : 0
      const ready = eager ? off < 2 : stopAt > 0 && sim.time >= stopAt + wait && off < 0.7 && sim.steady
      // Short bursts until he is down.
      if (firedAt && sim.time - firedAt > 0.32) { hands.hold(sim, false); if (sim.time - firedAt > 0.62) firedAt = 0 }
      else if (!firedAt && ready) { firedAt = sim.time; hands.hold(sim, true) }
    }
  },
}
