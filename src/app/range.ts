import { brainFor } from '../core/actor'
import type { Actor } from '../core/actor'
import { hitBody } from '../core/body'
import type { Sim } from '../core/sim'
import type { V3 } from '../core/vec'
import { clamp, dirFrom, v3 } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import type { Stage } from '../stage/types'

const PEOPLE = 4, W = 14, NEAR = 5, FAR = 30
/** Seconds a body lies there. */
const LIE = 1.5
/** Seconds nobody shoots after the player arrives. */
const GRACE = 2.5

const room = (): Box[] => [
  span(-W, 4, W, 4.5, 4), span(-W, -FAR - 4, W, -FAR - 4.5, 4), span(-W - 0.5, 4.5, -W, -FAR - 4.5, 4), span(W, 4.5, W + 0.5, -FAR - 4.5, 4),
  box(5, -4, 1.6, 1.2, 1.2, 'crate'), box(-5, -9, 1.2, 1.2, 1.2, 'crate'), box(6, -13, 3, 0.6, 2.6), box(-8, -17, 3.5, 0.6, 2.6),
  box(0, -22, 4, 0.6, 2.6, 'metal'), box(9, -24, 3, 0.6, 2.6), box(-4, -28, 3, 0.6, 2.6, 'wood'),
]

/** Metres to whatever the crosshair is on. */
export function reading(sim: Sim): number {
  const eye = sim.eye(1), v = sim.viewAngles(), d = dirFrom(v.yaw, v.pitch)
  return sim.actors.reduce((best, a) => Math.min(best, (a.alive && hitBody(a, sim.profile, eye, d)?.t) || Infinity), sim.world.raycast(eye, d, 300)?.t ?? 300)
}

/** Free play: no levels, no end. People come back somewhere the player is not looking. They shoot back, slowly and not well. */
export async function range(s: Stage): Promise<never> {
  const { sim, rng } = s
  s.load(room(), v3(), 0)
  sim.weapon.infinite = true
  const put = (): void => {
    let pos: V3 = v3()
    for (let n = 0; n < 20; n++) {
      pos = v3(rng.range(-W + 1.5, W - 1.5), 0, -rng.range(NEAR, FAR))
      if (sim.world.fits(pos, 0.4, 1.9) && !sim.world.los(sim.eye(1), v3(pos.x, 1, pos.z))) break
    }
    const free = (x: number): boolean => sim.world.fits(v3(x, 0, pos.z), 0.4, 1.9)
    // As far along his line as nothing is in the way.
    const reach = (d: number): number => { let x = pos.x; while (Math.abs(x + d - pos.x) < 3.5 && Math.abs(x + d) < W - 1 && free(x + d)) x += d; return x }
    const ends = [reach(-0.25), reach(0.25)]
    const walks = rng.chance(0.6)
    // Walkers watch where they are going, so not everyone fires at once. Running steps turn heads.
    sim.spawn({
      pos, look: walks ? undefined : v3(), yaw: Math.PI / 2, crouch: !walks && rng.chance(0.3), delay: rng.range(0.3, 2),
      brain: brainFor(0, { fov: 60, react: rng.range(900, 1500), error: 2, headBias: 0, hears: true }),
      path: walks ? Array.from({ length: 200 }, (_, i) => ({ x: ends[i % 2], z: pos.z, gait: 'walk' as const, wait: rng.range(0, 1.5) })) : [],
    })
  }
  const killed = (a: Actor): number => sim.tele.actor(a.id).killedT ?? sim.time
  const gone = (a: Actor): boolean => !a.alive && sim.time - killed(a) > LIE
  const arrive = (): void => { sim.flashLeft = 2; sim.holdFire = sim.time + GRACE }
  arrive()
  for (;;) {
    while (sim.actors.length < PEOPLE) put()
    await s.until(() => !sim.player.alive || sim.actors.some(gone), 600)
    if (!sim.player.alive) {
      await s.wait(1.2)
      sim.actors = []; sim.respawn(v3(rng.range(-8, 8), 0, 2), 0); arrive()
    } else {
      const n = sim.actors.length
      sim.actors = sim.actors.filter(a => !gone(a))
      sim.player.hp = clamp(sim.player.hp + 40 * (n - sim.actors.length), 0, 100)
    }
  }
}
