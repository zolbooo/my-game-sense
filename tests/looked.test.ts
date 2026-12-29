import { expect, it } from 'vitest'
import { eyeOf, makeBody, sight } from '../src/core/body'
import { PROFILES } from '../src/core/profile'
import { Rng } from '../src/core/rng'
import { Sim } from '../src/core/sim'
import { DEG, v3 } from '../src/core/vec'
import { box, span } from '../src/core/world'
import { noticed } from '../src/stage/looked'

for (const id of ['cs2', 'val'] as const) {
  const p = PROFILES[id], sim = new Sim(p)
  const see = (d: number, side: number, y: number): number => { sim.reset([], v3(), side * DEG); sim.look(0, Math.atan2(y - p.eye, d)); return noticed(sim, makeBody(v3(0, 0, -d))) }
  it(`${id}: a place in front of the player counts at any height from the floor ring to the post`, () => {
    for (const d of [1.2, 2, 3, 5, 8, 12]) for (const y of [0, 0.5, 1, p.headY, 2.4, 2.8, 3.3]) for (const side of [-12, -5, 0, 5, 12]) expect(see(d, side, y), `${d} m, aimed at ${y} m, ${side} deg off`).toBe(1)
  })
  it(`${id}: not off to the side, behind, over the walls or through one`, () => {
    for (const side of [30, 60, 120, 180, -40]) expect(see(5, side, p.headY), `${side} deg`).toBe(0)
    expect(see(5, 0, 6)).toBe(0)
    for (const side of [18, 24]) { expect(see(5, side, p.headY)).toBeGreaterThan(0.2); expect(see(5, side, p.headY)).toBeLessThan(0.4) }
    sim.reset([span(-2, -2, 2, -2.3, 3)], v3(), 0); expect(noticed(sim, makeBody(v3(0, 0, -5)))).toBe(0)
  })
  it(`${id}: only the feet or one shoulder showing is not enough`, () => {
    const rng = new Rng(4); let n = 0
    for (let i = 0; i < 400; i++) {
      const at = v3(rng.range(-1, 1), 0, -5); sim.reset([box(rng.range(-1, 1), -3, rng.range(0.3, 1.5), 0.3, 3)], v3(), 0)
      const s = sight(sim.world, eyeOf(sim.player, p), makeBody(at), p)
      if (!s.head && s.share < 0.3) { n++; expect(noticed(sim, makeBody(at))).toBe(0) }
    }
    expect(n).toBeGreaterThan(20)
  })
}
