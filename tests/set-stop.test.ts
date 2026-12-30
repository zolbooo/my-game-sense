import { describe, expect, it } from 'vitest'
import { headOf, sight } from '../src/core/body'
import { PROFILES, type GameId } from '../src/core/profile'
import { DEG, pitchTo, v3, wrap, yawTo } from '../src/core/vec'
import { stop } from '../src/skills/stop'
import { Hands } from '../src/stage/hands'
import { HeadlessStage } from '../src/stage/headless'
import type { Clock, SetResult } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

type H = { rep: number; dir: 1 | -1; gap: number }
type Act = (sim: HeadlessStage['sim'], h: H, hands: Hands, since: number) => boolean

/** One set by the best player, except where `act` takes over and says so. `seen` runs after every tick with the bar above the crosshair, `mark` at every cross. */
async function cross(game: GameId, tier: number, seed: number, act: Act, seen: (s: HeadlessStage, h: H, near: Clock | null) => void = () => undefined, mark: (s: HeadlessStage, why: string) => void = () => undefined): Promise<{ s: HeadlessStage; r: SetResult; calls: number }> {
  const s = new HeadlessStage(game, seed), { sim } = s, best = stop.pilot(stop.best(tier, s.game), s, tier), hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
  let rep = -1, since = 0, near: Clock | null = null, calls = 0
  Object.assign(s, { clock: (c: Clock | null) => { if (!c) near = null; else if (c.near) near = c } })
  const step = sim.step.bind(sim), progress = s.progress.bind(s)
  s.progress = (...a) => { calls++; if (a[3]) mark(s, a[3]); progress(...a) }
  sim.step = () => { step(); seen(s, s.hint as unknown as H, near) }
  sim.pilot = () => {
    const h = s.hint as unknown as H
    if (h.rep === undefined) return
    if (h.rep !== rep) { rep = h.rep; since = sim.time }
    if (!act(sim, h, hands, sim.time - since)) best(sim)
  }
  return { r: await stop.run(s, tier), s, calls }
}
const behind = (s: HeadlessStage, h: H): boolean => Math.abs(s.sim.player.pos.x) > h.gap / 2 + 1.25
const ticks = (s: HeadlessStage): number => s.reps.filter(Boolean).length

describe('stop', () => {
  fair(stop); feel(stop)

  for (const game of ['cs2', 'val'] as const) {
    it(`stop ${game}: the card says what a tick needs besides the kill`, () => {
      for (const tier of [1, 2, 3, 4, 5]) {
        const card = `${stop.brief} ${stop.limit!(tier, PROFILES[game])}`
        for (const x of ['Run from block to block', 'Stop before you shoot.', 'before he kills you', 'your first bullet has to leave within', 'over in 9 s', 'Pass: 14 of 20.']) expect(card, `tier ${tier}`).toContain(x)
      }
    })

    it(`stop ${game}: the bar never runs behind a block, and a bullet fired there changes nothing`, async () => {
      for (const shoots of [false, true]) {
        let bar = 0, inGap = 0
        const { s } = await cross(game, 2, 9002, (sim, _, hands, t) => {
          if (t > 1) return false
          hands.still(sim); hands.aim(sim, 'in', v3(0, 1.6, -10), true)
          if (shoots && t > 0.3 && sim.tele.shots.at(-1)?.from.x !== sim.player.pos.x) hands.tap(sim)
          return true
        }, (s, h, near) => { if (near && near.left() < near.of) { if (behind(s, h)) bar++; else inGap++ } })
        expect(bar, 'steps with the bar behind a block').toBe(0); expect(inGap).toBeGreaterThan(20)
        expect(ticks(s), 'ticks').toBeGreaterThanOrEqual(16)
      }
    })

    it(`stop ${game}: walking into the gap gets no tick, also after running behind the block`, async () => {
      const { s } = await cross(game, 1, 9001, (sim, h, hands) => {
        const foe = hands.enemies(sim)[0]
        if (!sim.actors.some(a => a.alive)) { hands.push(sim, h.dir, 0); return true }
        if (!foe) { hands.aim(sim, 'in', v3(0, 1.6, -10), true); hands.push(sim, h.dir, 0, true); return true }
        hands.counter(sim)
        if (hands.aim(sim, foe.id, headOf(foe, sim.profile), true) < 0.7 && sim.steady && sim.weapon.ready(sim.time)) hands.tap(sim)
        return true
      })
      expect(ticks(s)).toBe(0); expect(s.whys.filter(w => w.startsWith('You did not run into the gap')).length).toBeGreaterThan(15)
    })

    it(`stop ${game}: one mark for each crossing, also when he stays in the gap after it`, async () => {
      const { s, r, calls } = await cross(game, 1, 9001, (sim, h, hands) => { const stay = !sim.actors.some(a => a.alive) && Math.abs(sim.player.pos.x) < h.gap / 2; if (stay) hands.still(sim); return stay })
      expect(calls).toBe(20); expect(ticks(s)).toBeGreaterThanOrEqual(16); expect(r.facts.join(' ')).not.toContain('No shot')
    })

    it(`stop ${game}: wherever the set puts him, he sees both edges of the gap`, async () => {
      const put = { 'in a new place': 0, 'back after a death': 0, 'back behind the block': 0 }, sides = new Set<number>()
      // At tier 1 he stays in the gap after each kill, at tier 4 he waits there until he is shot.
      for (const tier of [1, 4]) for (const seed of [9001, 9002, 9003]) {
        let was: HeadlessStage['sim']['player'] | null = null
        await cross(game, tier, seed, (sim, h, hands) => {
          const p = sim.player
          if (p !== was) {
            put[h.rep % 4 === 0 ? 'in a new place' : was!.alive ? 'back behind the block' : 'back after a death']++
            was = p; sides.add(Math.sign(p.pos.x))
            // The narrowest usual screen, 4:3 in Valorant, shows 43 degrees to each side.
            for (const x of [-h.gap / 2, h.gap / 2]) expect(Math.abs(wrap(yawTo(p.pos, v3(x, 0, -1.2)) - p.yaw)) / DEG, `crossing ${h.rep + 1}`).toBeLessThan(40)
          }
          const inside = Math.abs(p.pos.x) < h.gap / 2 - 1
          if (tier === 1 && (!inside || sim.actors.some(a => a.alive))) return false
          if (inside) hands.still(sim); else hands.push(sim, h.dir, 0)
          return true
        })
      }
      for (const [how, n] of Object.entries(put)) expect(n, how).toBeGreaterThan(3)
      expect(sides.size, 'sides').toBe(2)
    })

    it(`stop ${game}: one key held from where the set puts him is running, also along the block or the wall`, async () => {
      for (const key of ['fwd', 'side'] as const) {
        let held = 0, bar = 0, won = 0
        for (const seed of [9001, 9002, 9003]) {
          const own = new Set<number>()
          let was: HeadlessStage['sim']['player'] | null = null, end = Infinity, down = false
          const { s } = await cross(game, 3, seed, (sim, h, hands) => {
            if (sim.player !== was) { was = sim.player; own.add(h.rep); end = Infinity }
            down = false
            if (!own.has(h.rep) || !sim.actors.some(a => a.alive)) return false
            const foe = hands.enemies(sim)[0]
            if (foe) end = Math.min(end, sim.time + 0.2)
            down = sim.time < end
            hands.still(sim)
            // The mouse rests until he lets go. His bullet leaves 0.3 s after that, and the limit is 0.5 s.
            if (down) sim.input[key] = key === 'fwd' ? 1 : h.dir
            else if (foe) {
              const eye = sim.eye(1), head = headOf(foe, sim.profile)
              sim.look(wrap(yawTo(eye, head) - sim.player.yaw), pitchTo(eye, head) - sim.player.pitch)
              if (sim.time > end + 0.3 && sim.time - sim.weapon.lastAt > 0.25) hands.tap(sim)
            }
            return true
          }, (_s, _h, near) => { if (down) { held++; if (near && near.left() < near.of) bar++ } })
          for (const i of own) { expect(s.whys[i], `${key}, crossing ${i + 1}`).not.toMatch(/^Too slow/); if (s.reps[i]) won++ }
        }
        expect(bar, `${key}: steps with the bar while the key was down, of ${held}`).toBe(0); expect(won, `${key}: ticks`).toBeGreaterThan(10)
      }
    })

    it(`stop ${game}: a walk is not a run, also along the rail, where it is faster`, async () => {
      for (const tier of [1, 3]) {
        let top = 0
        const { s } = await cross(game, tier, 9001, (sim, h, hands) => {
          const foe = hands.enemies(sim)[0]
          hands.still(sim); sim.input.walk = true
          if (!foe) { hands.aim(sim, 'lane', v3(sim.player.pos.x, 1.6, -20), true); sim.input.fwd = 1; sim.input.side = h.dir }
          else if (hands.aim(sim, foe.id, headOf(foe, sim.profile), true) < 0.7 && sim.steady && sim.time - sim.weapon.lastAt > 0.25) hands.tap(sim)
          top = Math.max(top, sim.speedFrac)
          return true
        })
        // In the open it is 0.52 in CS2 and 0.6 in Valorant.
        if (game === 'cs2') expect(top, 'share of run speed').toBeGreaterThan(0.65)
        expect(ticks(s), `ticks at tier ${tier}`).toBe(0); expect(s.whys.filter(w => w.startsWith('You did not run')).length, `tier ${tier}`).toBeGreaterThan(10)
      }
    })

    it(`stop ${game}: nobody appears in view of someone who stands back from the block`, async () => {
      for (const z of [1.2, 1.9]) {
        const known = new Set<number>()
        let shown = 0
        const { s } = await cross(game, 2, 431, (sim, h, hands, t) => {
          const alive = sim.actors.some(a => a.alive)
          if (alive && t > 1) return false
          hands.aim(sim, 'in', v3(0, 1.6, -10), true)
          if (hands.go(sim, (alive ? -h.dir : Math.sign(sim.player.pos.x)) * (h.gap / 2 + 1.45), z, 'run', 0.12)) hands.still(sim)
          return true
        }, s => { for (const a of s.sim.actors) if (!known.has(a.id)) { known.add(a.id); if (s.sim.player.alive && sight(s.sim.world, s.sim.eye(1), a, s.game).any) shown++ } })
        expect(known.size).toBe(20); expect(shown, `${z} m behind the middle of the gap`).toBe(0)
        expect(ticks(s)).toBeGreaterThanOrEqual(10)
      }
    })

    it(`stop ${game}: a cross says what happened`, async () => {
      /** Shoots at a height, `aside` metres beside him, whenever `ready`; `feet` moves him. */
      const shooter = (feet: (sim: HeadlessStage['sim'], h: H, hands: Hands) => void, ready: (sim: HeadlessStage['sim']) => boolean, y = 1.6, aside = 0): Act => (sim, h, hands) => {
        const foe = hands.enemies(sim)[0]
        sim.input.jump = false
        if (!foe) return false
        feet(sim, h, hands)
        if (hands.aim(sim, foe.id, v3(foe.pos.x + aside, y, foe.pos.z), true) < 0.8 && ready(sim) && sim.time - (sim.tele.shots.at(-1)?.t ?? 0) > 0.25) hands.tap(sim)
        return true
      }
      const stops = (sim: HeadlessStage['sim'], _: H, hands: Hands): void => hands.counter(sim), steady = (sim: HeadlessStage['sim']): boolean => sim.steady
      const ways: Record<string, [Act, RegExp]> = {
        'aims at the body': [shooter(stops, steady, 0.95), /^He killed you: you hit his body, not his head$/],
        'aims beside him': [shooter(stops, steady, 1.6, 1.2), /^He killed you: (all \d+ shots|your shot) missed$/],
        'shoots while walking': [shooter((sim, h, hands) => { hands.push(sim, h.dir, 0, true) }, sim => sim.speedFrac > 0.4), /You shot while still moving/],
        'jumps on the spot': [shooter((sim, _, hands) => { hands.still(sim); sim.input.jump = sim.speedFrac < 0.1 && sim.player.ground }, sim => !sim.player.ground && sim.speedFrac < 0.1), /You shot while in the air/],
        'waits a second': [shooter(stops, sim => sim.steady && sim.time - sim.tele.actor(sim.actors.at(-1)!.id).seenT! > 1), /^(Too slow: you shot|He killed you)/],
      }
      const seen: Record<string, number> = {}
      for (const tier of [1, 2, 3]) for (const [name, [act, most]] of Object.entries(ways)) {
        const { s } = await cross(game, tier, 9000 + tier, act, undefined, (s, why) => {
          const hit = s.sim.tele.actor(s.sim.actors.at(-1)!.id).firstHitT !== null, slow = /you shot ([\d.]+) s after slowing down. The limit is ([\d.]+) s/.exec(why)
          if (why.includes('not his head')) expect(hit, why).toBe(true)
          if (why.includes('missed')) expect(hit, why).toBe(false)
          if (slow) expect(Number(slow[1]), why).toBeGreaterThan(Number(slow[2]))
        })
        const crosses = s.whys.filter(Boolean)
        expect(crosses.filter(w => most.test(w)).length, `tier ${tier}, ${name}: ${[...new Set(crosses)].join(' | ')}`).toBeGreaterThanOrEqual(crosses.length * 0.7)
        seen[name] = (seen[name] ?? 0) + crosses.length
      }
      // The slow enemy of tier 1 may not kill anyone who only aims badly.
      for (const name of Object.keys(ways)) expect(seen[name], name).toBeGreaterThan(5)
    })

    it(`stop ${game}: a crossing that ran out of time says so`, async () => {
      // Fires one bullet beside him, then goes back to where he came from.
      const { s } = await cross(game, 1, 9001, (sim, h, hands, t) => {
        const foe = hands.enemies(sim)[0], shot = (sim.tele.shots.at(-1)?.t ?? -9) > sim.time - t, x = sim.player.pos.x * h.dir
        if (!sim.actors.some(a => a.alive) || !(foe || shot)) return false
        if (shot) { if (x < -h.gap / 2 - 1.5) hands.still(sim); else hands.push(sim, -h.dir, 0); return true }
        hands.counter(sim)
        if (hands.aim(sim, foe.id, v3(foe.pos.x + 1.2, 1.6, foe.pos.z), true) < 0.8 && sim.steady) hands.tap(sim)
        return true
      })
      expect(s.whys.filter(w => w === 'Time ran out: 9 s for a crossing').length, [...new Set(s.whys)].join(' | ')).toBeGreaterThan(5)
      expect(s.whys.some(w => w.startsWith('You got across'))).toBe(false)
    })
  }
})
