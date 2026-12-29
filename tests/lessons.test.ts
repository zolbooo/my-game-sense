import { describe, expect, it } from 'vitest'
import { Sim } from '../src/core/sim'
import { blindness, dazzle } from '../src/core/flash'
import { PROFILES } from '../src/core/profile'
import { v3 } from '../src/core/vec'
import { World, span } from '../src/core/world'
import { LESSONS } from '../src/lessons'
import { Gradebook } from '../src/shared/gradebook'
import { HeadlessStage } from '../src/stage/headless'

describe('lessons', () => {
  for (const l of LESSONS) for (const game of ['cs2', 'val'] as const) for (const seed of [1, 2, 3]) {
    it(`${l.title} ${game}, seed ${seed}: can be finished`, async () => {
      const s = new HeadlessStage(game, seed)
      s.sim.pilot = l.pilot(s)
      await l.run(s)
      expect(s.sim.time, 'seconds').toBeLessThan(180)
      const wrong = s.reps.filter(r => !r).length
      expect(wrong, `failed tries of ${s.reps.length}: ${[...new Set(s.whys)].join(' / ')}`).toBeLessThanOrEqual(s.reps.length * 0.5)
    })
  }
})

it('the counter-strafing tutorial says what its bar is, because it can start without its card', async () => {
  const s = new HeadlessStage('cs2', 1), [l] = LESSONS
  s.sim.pilot = l.pilot(s); await l.run(s)
  expect(s.tips[0]).toContain('The bar under your crosshair is your speed.')
})

describe('flash', () => {
  const g = PROFILES.cs2.flash, open = new World([]), eye = v3(0, 1.6, 0), at = v3(0, 1.6, -4)
  it('is worst looking at it, less looking away, nothing through a wall', () => {
    const facing = dazzle(at, eye, 0, 0, open, g)!, away = dazzle(at, eye, Math.PI, 0, open, g)!
    expect(facing.hold).toBeGreaterThan(away.hold * 2)
    expect(dazzle(at, eye, 0, 0, new World([span(-2, -2, 2, -2.5, 3)]), g)).toBeNull()
    expect(dazzle(at, eye, Math.PI, 0, open, PROFILES.val.flash)!.hold).toBeLessThan(0.2)
  })
  it('clears over time', () => { const b = { t: 0, hold: 1, end: 3 }; expect([0.5, 1, 2, 3].map(t => blindness(b, t))).toEqual([1, 1, 0.5, 0]) })
  it('leaves the hand after the draw, goes off on time, and keeps the rifle away meanwhile', () => {
    const s = new Sim(PROFILES.cs2); s.reset([], v3(), 0); s.flashLeft = 1
    const seen: [string, number][] = []; s.on(e => { if (e.type === 'flash' && e.what !== 'bounce') seen.push([e.what, s.time]) })
    expect(s.throwFlash()).toBe(true); expect(s.throwFlash()).toBe(false)
    s.trigger(true); s.trigger(false); expect(s.tele.shots).toHaveLength(0)
    for (let i = 0; i < 128 * 4; i++) s.step()
    expect(seen.map(x => x[0])).toEqual(['throw', 'pop']); expect(seen[1][1] - seen[0][1]).toBeCloseTo(g.fuse.hard, 1)
    s.trigger(true); expect(s.tele.shots).toHaveLength(1)
  })
  it('a blind enemy does not shoot, and one who watches it come turns away', () => {
    const run = (fuse: number): { shots: number; blind: number } => {
      const s = new Sim(PROFILES.cs2, 3); s.reset([span(-6, -5, 6, -5.5, 3)], v3(0, 0, 0), 0)
      const a = s.spawn({ pos: v3(0, 0, -12), look: v3(0, 0, -6) }), b = s.spawn({ pos: v3(0, 0, -6.5), look: v3(0, 0, -12), team: 'mate', brain: { fire: 'never' } })
      s.botFlash(b, v3(0, 1.8, -8), fuse); s.remove(b)
      for (let i = 0; i < 128 * (fuse + 0.1); i++) s.step()
      return { shots: s.tele.flashes.length, blind: a.blind ? a.blind.end - a.blind.t : 0 }
    }
    expect(run(0.3).blind).toBeGreaterThan(run(1.5).blind * 2)
  })
})

it('a save from before a skill was added keeps its progress', () => {
  const g = new Gradebook(); g.s.phase = 'training'; g.s.skills.stop.level = 3; g.s.sets = 12
  const old = JSON.parse(JSON.stringify(g.s)) as { skills: Record<string, unknown> }; delete old.skills.flash
  const back = Gradebook.load(`state:${btoa(JSON.stringify(old))}`)
  expect([back.level('stop'), back.s.sets, back.s.skills.flash.level]).toEqual([3, 12, null])
})
