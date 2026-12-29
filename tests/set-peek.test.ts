import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import { PROFILES } from '../src/core/profile'
import type { Sim } from '../src/core/sim'
import { TICK } from '../src/core/sim'
import { peek } from '../src/skills/peek'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Clock, Orders } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Each check plays up to 80 sets of about a minute.
vi.setConfig({ testTimeout: 300_000 })
describe('peek', () => {
  fair(peek); feel(peek)

  for (const game of ['cs2', 'val'] as const) {
    const best = peek.best(1, PROFILES[game])

    it(`peek ${game}: he saw you first only counts when he was ahead by more than a player can notice`, async () => {
      let late = 0
      for (const [tier, most] of [[1, 3], [2, 2], [3, 1]]) {
        let level = 0, pass = 0
        for (let i = 0; i < 12; i++) {
          const s = new HeadlessStage(game, 1000 * tier + 1 + i * 17), { sim } = s, progress = s.progress.bind(s)
          let last = 0
          // Bots are numbered in the order they come, and the one round the corner comes first.
          s.progress = (done, total, ok, why = '') => {
            const id = Math.min(...sim.actors.map(a => a.id).filter(n => n > last)), { seenT, sawPlayerT } = sim.tele.actor(id)
            last = Math.max(last, ...sim.actors.map(a => a.id))
            if (sim.player.alive && seenT !== null && sawPlayerT !== null) {
              const ticks = Math.round((seenT - sawPlayerT) / TICK)
              if (ticks > 0 && ticks <= most) level++
              if (ticks > most) late++
              expect(/^He saw you (first|before)/.test(why), `tier ${tier}, ${ticks} ticks ahead: ${why}`).toBe(ticks > most)
            }
            progress(done, total, ok, why)
          }
          s.sim.pilot = peek.pilot({ ...best, stand: 1.4 }, s, tier)
          if ((await peek.run(s, tier)).pass) pass++
        }
        expect(level, `tier ${tier}: corners where he was ahead by a hair`).toBeGreaterThan(5)
        if (tier === 1) expect(pass, 'sets passed from 1.4 m, of 12').toBeGreaterThanOrEqual(9)
      }
      expect(late, 'corners where he was ahead by more').toBeGreaterThan(5)
    })

    it(`peek ${game}: a death is put down to what he did, not to the corner`, async () => {
      const ways: Record<string, [(sim: Sim, hands: Hands, foe: Actor) => void, RegExp]> = {
        'never fires': [(sim, hands, foe) => { hands.aim(sim, foe.id, hands.head(sim, foe), true); hands.counter(sim) }, /^You were killed before you fired$/],
        'fires in the air': [(sim, hands, foe) => { if (hands.aim(sim, foe.id, hands.head(sim, foe), true) < 3 && !sim.player.ground && sim.weapon.ready(sim.time)) hands.tap(sim); hands.still(sim); sim.input.jump = sim.player.ground }, /^You fired before you had stopped, and you were killed$/],
        'aims beside him': [(sim, hands, foe) => { hands.counter(sim); if (hands.aim(sim, foe.id, { ...foe.pos, x: foe.pos.x + 1, y: 1.6 }, true) < 1 && sim.steady && sim.weapon.ready(sim.time)) hands.tap(sim) }, /missed$|empty$|reloading$/],
      }
      for (const [name, [act, right]] of Object.entries(ways)) {
        const s = new HeadlessStage(game, 2001), walk = peek.pilot({ ...best, stand: 1.6 }, s, 2), hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 }), said: string[] = [], progress = s.progress.bind(s)
        s.progress = (done, total, ok, why = '') => { if (!s.sim.player.alive) said.push(why); progress(done, total, ok, why) }
        s.sim.pilot = sim => { const foe = hands.enemies(sim)[0]; sim.input.jump = false; if (foe) act(sim, hands, foe); else walk(sim) }
        await peek.run(s, 2)
        expect(said.length, name).toBeGreaterThan(3)
        expect(said.filter(w => right.test(w)).length, `${name}: ${[...new Set(said)].join(' | ')}`).toBeGreaterThan(said.length * 0.7)
      }
    })

    it(`peek ${game}: every limit that runs is on the card`, async () => {
      for (const tier of [1, 2, 3, 4, 5]) {
        const card = peek.limit!(tier, PROFILES[game])!, s = new HeadlessStage(game, 70 + tier), seen = new Map<string, Clock>()
        Object.assign(s, { clock: (c: Clock | null) => { if (c) seen.set(c.label, c) } })
        s.sim.pilot = peek.pilot(best, s, tier)
        await peek.run(s, tier)
        expect(seen.has('Go on to the next room')).toBe(true)
        for (const c of seen.values()) expect(card, `tier ${tier}: ${c.label}`).toContain(` ${c.of} s`)
        expect(card).toContain('70% of run speed')
        expect([...seen.values()].some(c => c.near), `tier ${tier}: a bar for being in sight of two`).toBe(tier > 3)
      }
    })

    it(`peek ${game}: a cross is one short sentence and its numbers agree`, async () => {
      const ways: Orders[] = [best, { ...best, stand: 3 }, { ...best, door: 'ignores it' }, peek.rookie, ...Object.values(peek.lazy)], said = new Set<string>()
      for (const tier of [1, 2, 3, 4, 5]) for (const [i, o] of ways.entries()) (await playHeadless(peek, game, tier, 300 * tier + i, o)).stage.whys.forEach(w => { if (w) said.add(w) })
      expect(said.size).toBeGreaterThan(20)
      for (const w of said) {
        expect(w).not.toMatch(/[.!?](\s|$)/)
        expect(w.split(' ').length, w).toBeLessThanOrEqual(16)
        const far = w.match(/nearer the corner, ([\d.]+) m against his ([\d.]+) m/)
        if (far) expect(Number(far[1]), w).toBeLessThan(Number(far[2]))
        const run = w.match(/only (\d+)% of run speed/)
        if (run) expect(Number(run[1]), w).toBeLessThan(70)
      }
    })
  }
})
