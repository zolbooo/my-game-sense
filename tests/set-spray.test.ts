import { describe, expect, it, vi } from 'vitest'
import { sight } from '../src/core/body'
import { PROFILES } from '../src/core/profile'
import { spray } from '../src/skills/spray'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Clock } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Each check plays up to 80 sets of about a minute.
vi.setConfig({ testTimeout: 300_000 })
describe('spray', () => {
  fair(spray, 40); feel(spray)

  for (const game of ['cs2', 'val'] as const) {
    it(`spray ${game}: the bullets left are on screen once someone is in view, and not before`, async () => {
      for (const tier of [1, 2, 5]) {
        const card = spray.limit!(tier, PROFILES[game])!, s = new HeadlessStage(game, 40 + tier), { sim } = s
        const fights: { limit: number | null; left: number; shots: number }[] = []
        const inView = (): boolean => sim.actors.some(a => sight(sim.world, sim.eye(1), a, s.game).any)
        Object.assign(s, {
          clock: (c: Clock | null) => {
            if (!c) return
            expect(card).toContain(` ${c.of} s`)
            if (c.label === 'Fight') { fights.push({ limit: null, left: 0, shots: 0 }); return }
            const f = fights[fights.length - 1], left = c.label === 'Too many bullets, time' ? -1 : Number(c.label.match(/^(\d+) bullets? left, time$/)![1])
            if (f.limit === null) { expect(inView(), 'someone is in view when the number appears').toBe(true); f.limit = left; f.shots = sim.tele.shots.length }
            expect(left).toBe(Math.max(-1, f.limit - (sim.tele.shots.length - f.shots)))
            f.left = left
          },
        })
        // Long fire at everyone goes past the limits.
        sim.pilot = spray.pilot(spray.lazy['always holds the trigger'], s, tier)
        await spray.run(s, tier)
        expect(fights.length).toBe(s.reps.length)
        let over = 0
        s.whys.forEach((w, i) => {
          const m = w.match(/^You used (\d+) .* where the limit is (\d+)$/)
          if (!m) return
          over++
          expect(fights[i].limit, w).toBe(Number(m[2]))
          // One bullet too many may also be the one that ends the fight, and the number with it.
          expect(fights[i].left, w).toBeLessThanOrEqual(Number(m[1]) > Number(m[2]) + 1 ? -1 : 0)
        })
        expect(over, `tier ${tier}: fights over the limit`).toBeGreaterThan(0)
        const { near, far } = { cs2: { near: 9, far: 3 }, val: { near: 7, far: tier > 1 ? 5 : 3 } }[game]
        for (const n of [near, far]) expect(card).toMatch(new RegExp(`\\b${n}\\b`))
        for (const f of fights) if (f.limit !== null) expect([near, near * 2, far]).toContain(f.limit)
      }
    })

    it(`spray ${game}: a map lasts for several fights, also for someone who runs on`, async () => {
      for (const tier of [2, 3, 4, 5]) for (const runs of [false, true]) for (let k = 0; k < 3; k++) {
        const s = new HeadlessStage(game, 700 + k * 37 + tier), fights: number[] = [], load = s.load.bind(s), progress = s.progress.bind(s)
        s.load = (...a) => { fights.push(0); load(...a) }
        s.progress = (...a) => { fights[fights.length - 1]++; progress(...a) }
        const best = spray.pilot(spray.best(tier, s.game), s, tier)
        s.sim.pilot = sim => { best(sim); if (runs && !sim.actors.some(a => a.alive)) { sim.input.fwd = 1; sim.input.walk = false } }
        await spray.run(s, tier)
        expect(Math.min(...fights.slice(0, -1)), `tier ${tier}, seed ${k}: fights on each map ${fights.join(', ')}`).toBeGreaterThanOrEqual(3)
        expect(fights.length, `tier ${tier}, seed ${k}: maps`).toBeLessThanOrEqual(5)
      }
    })

    it(`spray ${game}: a cross is one short sentence and its numbers agree`, async () => {
      const said = new Set<string>()
      for (const tier of [1, 2, 3, 4, 5]) for (const [i, o] of [spray.best(tier, PROFILES[game]), spray.rookie, ...Object.values(spray.lazy)].entries()) for (let k = 0; k < 3; k++) (await playHeadless(spray, game, tier, 300 * tier + i + k * 40, o)).stage.whys.forEach(w => { if (w) said.add(w) })
      expect(said.size).toBeGreaterThan(20)
      const far = game === 'cs2' ? [3] : [3, 5]
      for (const w of said) {
        expect(w).not.toMatch(/[.!?](\s|$)/)
        expect(w.split(' ').length, w).toBeLessThanOrEqual(15)
        const m = w.match(/^You used (\d+) bullets on .* at (\d+) m, where the limit is (\d+)$/)
        if (!m) continue
        expect(Number(m[1]), w).toBeGreaterThan(Number(m[3]))
        expect(Number(m[2]) > 18, w).toBe(far.includes(Number(m[3])))
      }
    })
  }
})
