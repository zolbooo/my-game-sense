import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import type { GameId } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import { sight } from '../src/core/body'
import type { Sim } from '../src/core/sim'
import { DEG, dist2d, pitchTo, v3, wrap, yawTo } from '../src/core/vec'
import type { V3 } from '../src/core/vec'
import type { House } from '../src/skills/sound'
import { TURN, doorAimedAt, shootBack, sound } from '../src/skills/sound'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Pilot, SetResult, Stage } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Hundreds of whole sets are simulated here.
vi.setConfig({ testTimeout: 240_000 })

const GAMES = ['cs2', 'val'] as const
const point = (sim: Sim, p: V3): void => { const eye = sim.eye(1), v = sim.viewAngles(); sim.look(wrap(yawTo(eye, p) - v.yaw), pitchTo(eye, p) - v.pitch) }
const play = async (game: GameId, tier: number, seed: number, pilot: (s: Stage) => Pilot): Promise<{ s: HeadlessStage; result: SetResult }> => {
  const s = new HeadlessStage(game, seed)
  s.sim.pilot = pilot(s)
  return { s, result: await sound.run(s, tier) }
}
/** The door he will step out of. */
const doorOf = (h: House, path: readonly { x: number; z: number }[]): number => h.doors.findIndex(d => path.some(w => dist2d(v3(w.x, 0, w.z), d.spot) < 1.3))
const AIMING = /door|steps|reload/

describe('sound', () => {
  fair(sound); feel(sound)

  it('says on the card everything that can cross a round', () => {
    const card = `${sound.brief} ${sound.limit!(1, PROFILES.cs2)}`
    for (const rule of [/^Sound on: listen to the steps/, /Pass: 9 of 12\./, /stay between the crates/i, /crosshair is already on his door/i, /win the fight/i, /10 degrees/, /within 4 s after a fight/]) expect(card).toMatch(rule)
  })

  for (const game of GAMES) {
    it(`${game}: a crosshair anywhere in an opening is on that door`, async () => {
      let tried = 0
      await play(game, 2, 77, s => sim => {
        const h = s.hint.house as House | undefined
        if (!h || tried > 400) return
        h.doors.forEach((d, k) => {
          for (const along of [-0.7, 0, 0.7]) for (const y of [0, 1.6, 3.4]) {
            point(sim, d.wall === 'front' ? v3(d.spot.x + along, y, d.spot.z) : v3(d.spot.x, y, d.spot.z + along))
            expect(doorAimedAt(sim, h), `door ${k}, ${along} m from the middle, ${y} m up`).toBe(k)
            tried++
          }
          point(sim, d.spot); sim.look(12 * DEG, 0)
          expect(doorAimedAt(sim, h)).toBe(-1)
        })
      })
      expect(tried).toBeGreaterThan(400)
    })

    for (const where of ['at the far edge', 'at the floor'] as const) {
      it(`${game}: waiting on his door ${where} is never crossed for the crosshair`, async () => {
        for (const tier of [1, 2]) for (const seed of [11, 12, 13]) {
          const { s } = await play(game, tier, seed, st => {
            const hands = new Hands(st.rng.fork()), mind = { next: 0 }
            return sim => {
              const h = st.hint.house as House | undefined, man = sim.actors.find(a => a.alive)
              if (!h || !man || shootBack(sim, hands, mind, true)) return
              const d = h.doors[doorOf(h, man.path)], off = where === 'at the floor' ? 0 : -0.65 * d.open, y = where === 'at the floor' ? 0 : d.spot.y
              point(sim, d.wall === 'front' ? v3(d.spot.x + off, y, d.spot.z) : v3(d.spot.x, y, d.spot.z + off))
            }
          })
          expect(s.whys.filter(w => /aimed|crosshair/i.test(w)), `tier ${tier}, seed ${seed}`).toEqual([])
        }
      })
    }

    it(`${game}: someone who shows during a fight is not checked, and the first one always is`, async () => {
      let during = 0, crossed = 0
      for (const seed of [21, 22, 23]) for (const watch of ['his door', 'nothing'] as const) {
        const { s, result } = await play(game, 3, seed, st => {
          const best = sound.pilot(sound.best(3, st.game), st, 3), hands = new Hands(st.rng.fork()), mind = { next: 0 }, met = new Set<number>()
          return sim => {
            // He cannot be hurt here, so that the first fight can be made to last.
            sim.player.god = true
            const seen = sim.actors.filter(a => a.alive && sight(sim.world, sim.eye(1), a, sim.profile).any)
            for (const a of seen) met.add(a.id)
            const first = seen[0]
            if (first && sim.actors.some(a => !met.has(a.id))) { point(sim, first.pos); return }
            if (first) shootBack(sim, hands, mind, true)
            else if (watch === 'his door') best(sim)
            else point(sim, v3(0, 60, -1))
          }
        })
        const text = result.facts.join(' ')
        during += Number(/not counting (\d+) who/.exec(text)?.[1] ?? 0)
        if (watch === 'his door') expect(s.whys.filter(w => /first man's door/.test(w))).toEqual([])
        else crossed += s.reps.filter(ok => !ok).length
      }
      expect(during).toBeGreaterThanOrEqual(30)
      // Whoever aims at nothing is crossed in every round, whatever comes later in it.
      expect(crossed).toBe(3 * 12)
      expect(TURN).toBe(0.9)
    })

    it(`${game}: every cross is one short sentence, with the angle when it is about the crosshair`, async () => {
      const all: string[] = []
      for (const tier of [1, 2, 3, 4, 5]) for (const orders of [sound.best(tier, PROFILES[game]), sound.rookie, ...Object.values(sound.lazy)]) all.push(...(await playHeadless(sound, game, tier, 600 + tier, orders)).stage.whys.filter(Boolean))
      expect(all.length).toBeGreaterThan(50)
      for (const w of all) {
        expect(w).toMatch(/^(You|Your|He) [^.]+$/)
        expect(w.split(' ').length, w).toBeLessThanOrEqual(16)
        if (AIMING.test(w) && !/killed you/.test(w)) expect(w).toMatch(/, \d+ degrees (away|from)/)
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
          const s = new HeadlessStage(game, seed), best = sound.pilot(sound.best(2, s.game), s, 2), hands = new Hands(s.rng.fork())
          s.sim.pilot = sim => { const foe = hands.enemies(sim)[0]; if (foe) act(sim, hands, foe); else best(sim) }
          await sound.run(s, 2)
          said.push(...s.whys.filter(w => w.includes('killed you')))
        }
        expect(said.length, name).toBeGreaterThan(5)
        for (const w of said) expect(w, 'the door was right').toMatch(/^You were on his door, but he killed you: /)
        expect(said.filter(w => right.test(w)).length, `${name}: ${[...new Set(said)].join(' | ')}`).toBeGreaterThan(said.length * 0.7)
      }
    })

    it(`${game}: leaving the crates is said`, async () => {
      const { s } = await play(game, 1, 5, () => sim => { if (sim.actors.length) sim.player.pos.x = 4 })
      expect(new Set(s.whys)).toEqual(new Set(['You left the crates before the fight was over']))
    })
  }
})
