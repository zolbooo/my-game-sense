import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import type { GameId } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import type { Sim } from '../src/core/sim'
import { dist2d, pitchTo, v3, wrap, yawTo } from '../src/core/vec'
import type { V3 } from '../src/core/vec'
import { sight } from '../src/core/body'
import type { House } from '../src/skills/sound'
import { shootBack } from '../src/skills/sound'
import { timing } from '../src/skills/timing'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Clock } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Hundreds of whole sets are simulated here.
vi.setConfig({ testTimeout: 240_000 })

const point = (sim: Sim, p: V3): void => { const eye = sim.eye(1), v = sim.viewAngles(); sim.look(wrap(yawTo(eye, p) - v.yaw), pitchTo(eye, p) - v.pitch) }

/**
 * Someone who knows where he goes and when he could first be there: he turns to that door `lead` seconds before that, and aims
 * at the sky until then. A first run of the same set, aiming at the sky all the time, tells when that is in each situation.
 */
async function turnsAt(game: GameId, seed: number, leads: number[]): Promise<string[][]> {
  const run = async (due: Map<number, number> | null, lead: number): Promise<{ whys: string[]; at: Map<number, number> }> => {
    const s = new HeadlessStage(game, seed), hands = new Hands(s.rng.fork()), mind = { next: 0 }, at = new Map<number, number>()
    let rep = -1, from = 0
    s.moment = () => { if (!at.has(rep)) at.set(rep, s.sim.time - from) }
    s.sim.pilot = sim => {
      sim.player.god = true
      const h = s.hint.house as House | undefined, man = sim.actors.find(a => a.alive)
      if (!h || !man) return
      if (s.hint.rep !== rep) { rep = s.hint.rep as number; from = sim.time }
      const left = (due?.get(rep) ?? at.get(rep) ?? Infinity) - (sim.time - from)
      if (left > lead) point(sim, v3(0, 60, -1))
      else if (left > -0.1 || !shootBack(sim, hands, mind, true)) point(sim, h.doors.find(d => man.path.some(w => dist2d(v3(w.x, 0, w.z), d.spot) < 1.3))!.spot)
    }
    await timing.run(s, 1)
    return { whys: s.whys, at }
  }
  const { at } = await run(null, 0), out: string[][] = []
  for (const lead of leads) out.push((await run(at, lead)).whys)
  return out
}

describe('timing', () => {
  fair(timing); feel(timing)

  it('says on the card everything that can cross a round', () => {
    const at = (tier: number): string => `${timing.brief} ${timing.limit!(tier, PROFILES.cs2)}`, card = at(1)
    for (const rule of [/Stay between the crates\./, /on each door 0\.2 s before he could be there/, /Pass: 7 of 10\./, /win the fight/i, /10 degrees/, /After a fight: back within 4 s\./]) expect(card).toMatch(rule)
    expect(card).not.toContain('0.4')
    // Only what there is at that tier.
    for (const t of [1, 2, 3, 4, 5]) { expect(/Two people/.test(at(t)), `tier ${t}`).toBe(t > 3); expect(/smoke/.test(at(t)), `tier ${t}`).toBe(t > 4) }
  })

  for (const game of ['cs2', 'val'] as const) {
    it(`${game}: 0.22 s before he could be there is in time, 0.15 s is late and the cross says so`, async () => {
      // Four of the ten at tier 1 go to the nearest door. The others are crossed at the door they walk past.
      for (const seed of [3, 4, 5]) {
        const [soon, late] = await turnsAt(game, seed, [0.22, 0.15])
        expect(soon.filter(w => !w), `seed ${seed}`).toHaveLength(4)
        expect(soon.filter(w => /before he could come out/.test(w))).toEqual([])
        expect(late.filter(w => !w)).toEqual([])
        const said = late.flatMap(w => /^You were on the door (\d\.\d\d) s before he could come out, not 0\.2 s$/.exec(w)?.[1] ?? [])
        expect(said).toHaveLength(4)
        for (const t of said) expect(Math.abs(Number(t) - 0.15), t).toBeLessThan(0.02)
      }
    })

    it(`${game}: the 0.2 s run on screen while the crosshair is on a door`, async () => {
      const s = new HeadlessStage(game, 9), best = timing.pilot(timing.best(1, s.game), s, 1)
      let clock: Clock | null = null, shown = 0
      Object.assign(s, { clock: (c: Clock | null) => { clock = c } })
      s.sim.pilot = sim => { best(sim); const c = clock as Clock | null; if (c?.near && c.on?.()) { shown++; expect(c.of).toBe(0.2); expect(c.left()).toBeGreaterThan(0); expect(c.left()).toBeLessThanOrEqual(0.2) } }
      await timing.run(s, 1)
      expect(shown).toBeGreaterThan(100)
    })

    it(`${game}: they run only while someone is on his way to a door`, async () => {
      for (const tier of [1, 4]) for (const orders of [timing.best(tier, PROFILES[game]), timing.rookie]) {
        const s = new HeadlessStage(game, 9 + tier), step = s.sim.step.bind(s.sim)
        let clock: Clock | null = null, ups = 0, up = false
        Object.assign(s, { clock: (c: Clock | null) => { clock = c } })
        s.sim.pilot = timing.pilot(orders, s, tier)
        s.sim.step = () => {
          step()
          const c = clock as Clock | null, now = !!c?.on?.(), men = s.sim.actors
          if (now && !up) {
            ups++
            expect(men.every(a => s.sim.tele.actor(a.id).seenT !== null), 'everyone has passed a gap').toBe(true)
            expect(men.some(a => a.alive && sight(s.sim.world, s.sim.eye(1), a, s.game).share > 0.3), 'nobody is in view').toBe(false)
          }
          up = now
        }
        await timing.run(s, tier)
        // Two doors in each situation at most.
        expect(ups, `tier ${tier}`).toBeGreaterThan(5); expect(ups, `tier ${tier}`).toBeLessThan(26)
      }
    })

    it(`${game}: every cross is one short sentence, and only the time on the card is in it`, async () => {
      const all: string[] = []
      for (const tier of [1, 2, 3, 4, 5]) for (const orders of [timing.best(tier, PROFILES[game]), timing.rookie, ...Object.values(timing.lazy)]) all.push(...(await playHeadless(timing, game, tier, 600 + tier, orders)).stage.whys.filter(Boolean))
      expect(all.length).toBeGreaterThan(50)
      for (const w of all) {
        expect(w).toMatch(/^(You|Your|He) .+[^.]$/)
        expect(w).not.toMatch(/\. [A-Z]|NaN|Infinity|-\d/)
        expect(w.split(' ').length, w).toBeLessThanOrEqual(16)
        if (!/killed you/.test(w)) expect(/\d/.test(w), w).toBe(/ s before he could come out, not 0\.2 s$/.test(w))
      }
    })

    it(`${game}: a death says what went wrong`, async () => {
      const ways: Record<string, [(sim: Sim, hands: Hands, foe: Actor) => void, RegExp]> = {
        'does not shoot': [(sim, hands, foe) => { hands.aim(sim, foe.id, hands.head(sim, foe), true) }, /did not shoot at him$/],
        'aims beside him': [(sim, hands, foe) => { point(sim, v3(foe.pos.x + 1.5, 1.6, foe.pos.z + 1.5)); if (sim.weapon.ready(sim.time)) hands.tap(sim) }, /missed$|empty$|reloading$/],
        'aims at the body': [(sim, hands, foe) => { point(sim, v3(foe.pos.x, 1, foe.pos.z)); if (sim.time - (sim.tele.shots.at(-1)?.t ?? 0) > 0.7) hands.tap(sim) }, /you hit his body, not his head$/],
      }
      for (const [name, [act, right]] of Object.entries(ways)) {
        const said: string[] = []
        for (const seed of [31, 32]) {
          const s = new HeadlessStage(game, seed), best = timing.pilot(timing.best(2, s.game), s, 2), hands = new Hands(s.rng.fork())
          s.sim.pilot = sim => { const foe = hands.enemies(sim).find(a => a.brain.fov > 35); if (foe) act(sim, hands, foe); else best(sim) }
          await timing.run(s, 2)
          said.push(...s.whys.filter(w => w.includes('killed you')))
        }
        expect(said.length, name).toBeGreaterThan(5)
        for (const w of said) expect(w, 'the door was right').toMatch(/^You were on his door, but he killed you: /)
        expect(said.filter(w => right.test(w)).length, `${name}: ${[...new Set(said)].join(' | ')}`).toBeGreaterThan(said.length * 0.7)
      }
    })

    it(`${game}: leaving the crates is said`, async () => {
      const s = new HeadlessStage(game, 5)
      s.sim.pilot = sim => { if (sim.actors.length) sim.player.pos.x = 4 }
      await timing.run(s, 1)
      expect(new Set(s.whys)).toEqual(new Set(['You left the crates before the fight was over']))
    })
  }
})
