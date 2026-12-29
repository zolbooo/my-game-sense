import { expect, it } from 'vitest'
import type { GameId } from '../src/core/profile'
import { sight } from '../src/core/body'
import { dist2d } from '../src/core/vec'
import type { V3 } from '../src/core/vec'
import { HeadlessStage } from '../src/stage/headless'
import type { Orders, SetDef } from '../src/stage/types'

/** What broke the rules in docs/DESIGN.md, "It has to feel like the game", in one run. */
async function watch(def: SetDef, game: GameId, tier: number, seed: number, orders: Orders): Promise<{ broken: Set<string>; places: V3[]; shotAt: number }> {
  const s = new HeadlessStage(game, seed), { sim } = s, broken = new Set<string>(), places: V3[] = [], met = new Set<number>()
  sim.pilot = def.pilot(orders, s, tier)
  let inView: number[] = [], shotAt = 0
  /** Those shot in view, and when. A fall takes half a second. */
  const falling = new Map<number, number>()
  sim.on(e => { if (e.type === 'shot' && e.who !== 0) shotAt++ })
  const step = sim.step.bind(sim)
  sim.step = () => {
    const here = new Set(sim.actors.map(a => a.id))
    if (sim.player.alive && inView.some(id => !here.has(id))) broken.add('a living enemy vanished while in view')
    for (const [id, t] of falling) {
      if (!sim.player.alive || sim.time - t > 0.5) falling.delete(id)
      else if (!here.has(id)) broken.add('someone shot was gone before he had fallen')
    }
    if (sim.player.god) broken.add('the player cannot be hurt')
    if (!sim.control.fire) broken.add('the gun is locked')
    for (const a of sim.actors) {
      if (a.team !== 'enemy') continue
      if (a.hp > 100) broken.add('an enemy has more than 100 health')
      if (sim.weapon.infinite) broken.add('the magazine never runs out')
    }
    step()
    for (const a of sim.actors) if (!a.alive && inView.includes(a.id)) falling.set(a.id, sim.time)
    inView = []
    if (!sim.player.alive) return // after a death the set may start over
    const eye = sim.eye(1)
    for (const a of sim.actors) {
      if (!a.alive || a.hidden || a.team !== 'enemy' || sight(sim.world, eye, a, sim.profile).share < 0.3) continue
      inView.push(a.id)
      if (met.has(a.id)) continue
      met.add(a.id); places.push({ ...a.pos })
      if (a.brain.fire === 'never') broken.add('an enemy in view never shoots')
    }
  }
  await def.run(s, tier)
  s.reps.forEach((ok, i) => { if (!ok && !s.whys[i]) broken.add('a cross without a reason') })
  return { broken, places, shotAt }
}

/** The rules every set keeps, at every tier in both games, whoever is playing. */
export function feel(def: SetDef, n = 3): void {
  for (const game of ['cs2', 'val'] as const) {
    it(`${def.skill} ${game}: feels like the game`, async () => {
      for (const tier of [1, 2, 3, 4, 5]) {
        let shots = 0
        for (let i = 0; i < n; i++) {
          for (const orders of [def.best(tier, new HeadlessStage(game, 1).game), def.rookie]) {
            const r = await watch(def, game, tier, 500 * tier + i * 31, orders)
            expect([...r.broken], `tier ${tier}, seed ${i}`).toEqual([])
            shots += r.shotAt
            const near = (a: V3, b: V3): boolean => dist2d(a, b) < 0.7
            const again = r.places.slice(1).filter((p, k) => near(p, r.places[k])).length
            expect(again, `tier ${tier}: enemies met in the same place twice running, of ${r.places.length}`).toBeLessThanOrEqual(r.places.length * 0.1)
            const most = Math.max(0, ...r.places.map(p => r.places.filter(q => near(p, q)).length))
            if (r.places.length >= 8) expect(most, `tier ${tier}: enemies met in one place, of ${r.places.length}`).toBeLessThanOrEqual(Math.ceil(r.places.length * 0.25))
          }
        }
        expect(shots, `tier ${tier}: enemy bullets over ${n * 2} sets`).toBeGreaterThan(0)
      }
    })
  }
}
