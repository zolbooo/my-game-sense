import { describe, expect, it } from 'vitest'
import type { Actor } from '../src/core/actor'
import type { GameId } from '../src/core/profile'
import type { Sim } from '../src/core/sim'
import { v3 } from '../src/core/vec'
import { placement } from '../src/skills/placement'
import { Hands } from '../src/stage/hands'
import { HeadlessStage } from '../src/stage/headless'
import type { Clock, Orders, SetResult } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

interface Mark { why: string; died: boolean; shotT: number | null; hisT: number | null; hit: boolean; left: number }
type C = { z: number; b: number; lane: number }

/** One set by the best player, or by one with other `orders`, who does `act` instead as long as he sees somebody. */
async function through(game: GameId, tier: number, seed: number, act: ((sim: Sim, foe: Actor, hands: Hands, on: () => void) => void) | null, orders?: Orders): Promise<{ r: SetResult; marks: Mark[]; left: number }> {
  const s = new HeadlessStage(game, seed), { sim } = s, best = placement.pilot(orders ?? placement.best(tier, s.game), s, tier), hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.5 }), marks: Mark[] = []
  let clock: Clock | null = null
  Object.assign(s, { clock: (c: Clock | null) => { clock = c ?? clock } })
  const left = (): number => clock!.left(), progress = s.progress.bind(s)
  s.progress = (a, b, ok, why = '') => {
    const rec = sim.tele.actor(sim.actors.at(-1)!.id), seen = rec.seenT ?? Infinity
    marks.push({ why, died: !sim.player.alive, shotT: sim.tele.shots.find(x => x.t >= seen)?.t ?? null, hisT: rec.firstShotAtPlayerT, hit: rec.firstHitT !== null, left: left() })
    progress(a, b, ok, why)
  }
  const on = (): void => {
    const all = (s.hint as unknown as { corners: C[] }).corners, p = sim.player.pos, way = all.find(q => p.z > q.z - q.b - 0.9) ?? all[all.length - 1]
    hands.push(sim, way.lane - p.x, Math.min(-0.5, (p.z > way.z + 1.5 ? way.z + 1 : way.z - way.b - 1.5) - p.z))
  }
  sim.pilot = () => { const foe = act && hands.enemies(sim)[0]; if (foe) act(sim, foe, hands, on); else best(sim) }
  const r = await placement.run(s, tier)
  return { r, marks, left: left() }
}
const shoot = (sim: Sim, hands: Hands, foe: Actor, dx: number, y: number): void => {
  hands.counter(sim)
  if (hands.aim(sim, foe.id, v3(foe.pos.x + dx, foe.pos.y + y, foe.pos.z), true) < 1 && sim.steady && sim.time - (sim.tele.shots.at(-1)?.t ?? 0) > 0.25) hands.tap(sim)
}

describe('placement', () => {
  fair(placement); feel(placement)

  for (const game of ['cs2', 'val'] as const) {
    it(`placement ${game}: a death says what went wrong, and never that he was faster when the player shot first`, async () => {
      const ways: Record<string, [Parameters<typeof through>[3], RegExp]> = {
        'aims at the chest': [(sim, foe, hands) => shoot(sim, hands, foe, 0, 1.05), /^He killed you: you hit his body, not his head$/],
        'aims beside him': [(sim, foe, hands) => shoot(sim, hands, foe, 0.4, 1.6), /missed$|^Your crosshair was close/],
        'never fires': [(sim, foe, hands, on) => { hands.aim(sim, foe.id, hands.head(sim, foe), true); on() }, /^He killed you before you fired$/],
      }
      for (const [name, [act, most]] of Object.entries(ways)) for (const tier of [1, 3]) {
        const dead = (await through(game, tier, 9000 + tier, act)).marks.filter(m => m.died)
        expect(dead.filter(m => most.test(m.why)).length, `${name}: ${[...new Set(dead.map(m => m.why))].join(' | ')}`).toBeGreaterThan(dead.length * 0.6)
        for (const m of dead) {
          if (/he shot faster/.test(m.why)) expect(m.shotT!, m.why).toBeGreaterThan(m.hisT!)
          if (/before you fired/.test(m.why)) expect(m.shotT, m.why).toBe(null)
          if (/you hit him/.test(m.why)) expect(m.hit, m.why).toBe(true)
          if (/missed/.test(m.why)) expect(m.hit, m.why).toBe(false)
        }
      }
    })

    it(`placement ${game}: "out of time" and "ran past" only when that is so`, async () => {
      const past = (sim: Sim, foe: Actor, hands: Hands, on: () => void): void => { hands.aim(sim, foe.id, hands.head(sim, foe), true); on() }
      let early = 0, late = 0
      for (const walks of [false, true]) for (let i = 0; i < 6; i++) {
        const { r, marks, left } = await through(game, 1 + (i % 3), 9001 + i * 77, walks ? null : past, walks ? placement.lazy['walks it'] : undefined), out = r.score.includes('out of time')
        if (left > 0.5) early++; else late++
        expect(out, `${r.score}, ${left.toFixed(1)} s left`).toBe(out && left < 0.1)
        expect(r.facts.some(f => f.startsWith('The clock ran out'))).toBe(out)
        for (const m of marks) if (/^You ran past him without killing/.test(m.why)) expect(m.left, m.why).toBeGreaterThan(0)
      }
      expect(early).toBeGreaterThan(3); expect(late).toBeGreaterThan(0)
    })

    it(`placement ${game}: a cross is short, with a number over its limit`, async () => {
      const said = new Set<string>()
      for (const tier of [1, 2, 3, 4, 5]) for (const [i, o] of [placement.rookie, ...Object.values(placement.lazy)].entries()) {
        const s = new HeadlessStage(game, 300 * tier + i)
        s.sim.pilot = placement.pilot(o, s, tier)
        await placement.run(s, tier)
        for (const w of s.whys) if (w) said.add(w)
      }
      expect(said.size).toBeGreaterThan(40)
      for (const w of said) {
        expect(w.split(' ').length, w).toBeLessThanOrEqual(16)
        const n = w.match(/\d+(?= cm)/g)
        if (n) { expect(n.length, w).toBe(2); expect(Number(n[0]), w).toBeGreaterThan(Number(n[1])) }
      }
    })

    it(`placement ${game}: the card names crates and platforms only where there are any`, () => {
      const card = (tier: number): string => `${placement.brief} ${placement.limit!(tier, new HeadlessStage(game, 1).game)}`
      for (const tier of [1, 2, 3, 4, 5]) { expect(/crate|platform/.test(card(tier)), `tier ${tier}`).toBe(tier > 2); expect(card(tier)).toContain('Pass: 15 of 20, and reach the end in time.'); expect(card(tier)).not.toMatch(/\d s\b/) }
    })
  }
})
