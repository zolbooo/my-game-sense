import { describe, expect, it, vi } from 'vitest'
import { PROFILES } from '../src/core/profile'
import { first } from '../src/skills/first'
import { HeadlessStage } from '../src/stage/headless'
import type { Pilot } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'
// One case plays 80 sets of about 50 seconds, which can take longer than the default 5 seconds.
vi.setConfig({ testTimeout: 120_000 })
describe('first', () => { fair(first); feel(first) })

describe('the first bullet on the head', () => {
  for (const game of ['cs2', 'val'] as const) {
    /** One set: what stood on the screen after each fight, and how long until the next enemy came. */
    const read = async (tier: number, seed: number, pilot: (s: HeadlessStage) => Pilot): Promise<{ pass: boolean; score: string; fights: { ok: boolean; why: string; heads: number; pause: number }[] }> => {
      const s = new HeadlessStage(game, seed), { sim } = s, spawn = sim.spawn.bind(sim), came: number[] = [], over: number[] = []
      sim.spawn = o => { came.push(sim.time); return spawn(o) }
      const progress = s.progress.bind(s)
      s.progress = (...a) => { over.push(sim.time); progress(...a) }
      sim.pilot = pilot(s)
      const r = await first.run(s, tier), heads = s.tips.map(t => Number(/^First bullets on the head: (\d+) \(10 needed\)$/.exec(t)![1]))
      expect(heads).toHaveLength(21); expect(heads[0]).toBe(0)
      return { ...r, fights: s.reps.map((ok, i) => ({ ok, why: s.whys[i], heads: heads[i + 1], pause: (came[i + 1] ?? Infinity) - over[i] })) }
    }
    it(`${game}: the card, every fight and the result say how it stands`, async () => {
      const card = `${first.brief} ${first.limit!(1, PROFILES[game])}`, seen = new Set<string>()
      expect(card).toMatch(/Pass: 15 of 20, and 10 first bullets on the head\.$/); expect(card.match(/first bullet/g)).toHaveLength(1)
      for (const tier of [1, 3, 5]) for (const o of [first.best(tier, PROFILES[game]), first.rookie, ...Object.values(first.lazy)]) for (let i = 0; i < 3; i++) {
        const r = await read(tier, 900 * tier + i, s => first.pilot(o, s, tier)), won = r.fights.filter(f => f.ok).length, n = r.fights.at(-1)!.heads, at = `tier ${tier}, seed ${i}: ${r.score}`
        r.fights.forEach((f, k) => {
          const head = f.heads > (r.fights[k - 1]?.heads ?? 0)
          if (f.ok) expect(f.why, at).toBe(head ? '' : 'Won, but your first bullet missed the head')
          // Eight words are read in two seconds.
          if (f.why) expect(f.pause, at).toBeGreaterThan(2)
        })
        expect(r.pass, at).toBe(won >= 15 && n >= 10)
        expect(r.score).toBe(`${won} of 20${won >= 15 && n < 10 ? `, ${n ? `only ${n}` : 'no'} first bullet${n > 1 ? 's' : ''} on the head (10\u00a0needed)` : ''}`)
        seen.add(r.pass ? 'passed' : won >= 15 ? 'heads missing' : 'fights missing')
      }
      expect(seen.size).toBe(3)
    })
    it(`${game}: a bullet from before he came out is not a first bullet`, async () => {
      const r = await read(1, 7, s => {
        const plays = first.pilot(first.best(1, PROFILES[game]), s, 1)
        let shy = 0
        return sim => { plays(sim); const foe = sim.actors.find(a => a.alive); if (foe && foe.id !== shy) { shy = foe.id; sim.trigger(true); sim.trigger(false) } }
      }), won = r.fights.filter(f => f.ok)
      expect(won.length).toBeGreaterThan(9); expect(r.pass).toBe(false); expect(r.fights.at(-1)!.heads).toBe(0)
      for (const f of won) expect(f.why).toBe('Won, but you were shooting before he came out')
    })
  }
})
