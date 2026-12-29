import { describe, expect, it } from 'vitest'
import { brainFor } from '../src/core/actor'
import { aimError, eyeOf, headOf } from '../src/core/body'
import { beepGap, PROFILES, convertSens, radPerCount } from '../src/core/profile'
import { Sim } from '../src/core/sim'
import { DEG, pitchTo, yawTo } from '../src/core/vec'
import { World, box, span } from '../src/core/world'

const run = (s: Sim, sec: number): void => { for (let i = 0; i < Math.round(sec * 128); i++) s.step() }
const aimAt = (s: Sim, id = 0): void => { const e = s.eye(1), h = headOf(s.actors[id], s.profile); s.player.yaw = yawTo(e, h); s.player.pitch = pitchTo(e, h) }

describe('world', () => {
  it('blocks sight through walls and not past them', () => {
    const w = new World([box(0, -5, 2, 0.2, 3)])
    expect(w.los({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 1.6, z: -10 })).toBe(false)
    expect(w.los({ x: 0, y: 1.6, z: 0 }, { x: 5, y: 1.6, z: -10 })).toBe(true)
    expect(w.los({ x: 0, y: 3.5, z: 0 }, { x: 0, y: 3.5, z: -10 })).toBe(true)
  })
  it('stops the player at a wall, lets him slide along it, and steps onto low ledges', () => {
    const s = new Sim(PROFILES.cs2); s.reset([span(-20, -3, 20, -4, 3)], { x: 0, y: 0, z: 0 }, 0)
    s.input.fwd = 1; s.input.side = 1; run(s, 2)
    expect(s.player.pos.z).toBeCloseTo(-3 + s.profile.radius, 2); expect(s.player.pos.x).toBeGreaterThan(3)
    s.reset([span(-2, -3, 2, -6, 0.4)], { x: 0, y: 0, z: 0 }, 0); s.input.side = 0; run(s, 0.9)
    expect(s.player.pos.y).toBeCloseTo(0.4, 2)
  })
})

describe('player', () => {
  for (const id of ['cs2', 'val'] as const) {
    it(`${id}: reaches run speed; the opposite key stops much faster in CS2 and barely in Valorant`, () => {
      const stopTime = (counter: boolean): number => {
        const s = new Sim(PROFILES[id]); s.reset([], { x: 0, y: 0, z: 0 }, 0)
        s.input.side = 1; run(s, 1.5)
        expect(s.speedFrac).toBeGreaterThan(0.97); expect(s.speedFrac).toBeLessThan(1.02)
        s.input.side = counter ? -1 : 0
        let t = 0; while (!s.steady && t < 2) { s.step(); t += 1 / 128 }
        return t
      }
      const gain = stopTime(false) - stopTime(true)
      expect(stopTime(true)).toBeLessThan(0.115)
      if (id === 'cs2') { expect(stopTime(true)).toBeCloseTo(0.074, 1); expect(gain).toBeGreaterThan(0.1) } else expect(gain).toBeLessThan(0.015)
    })
  }
  it('turns the same angle per count as the real games', () => {
    expect(radPerCount(PROFILES.cs2, 1) / DEG).toBeCloseTo(0.022, 6)
    expect(convertSens(PROFILES.cs2, PROFILES.val, 3.18)).toBeCloseTo(1, 2)
  })
  it('hears the spike beep faster with 20, 10, 5 and 1 s left', () => {
    expect([45, 21, 20, 11, 10, 6, 5, 2, 1, 0.1].map(t => beepGap(PROFILES.val, t))).toEqual([1, 1, 0.5, 0.5, 0.25, 0.25, 0.15, 0.15, 0.1, 0.1])
  })
  it('kills with one headshot when still, and rarely hits on the run', () => {
    const s = new Sim(PROFILES.cs2, 3); s.reset([], { x: 0, y: 0, z: 0 }, 0)
    s.spawn({ pos: { x: 0, y: 0, z: -12 }, brain: { fire: 'never' } })
    aimAt(s); s.trigger(true); s.trigger(false)
    expect(s.tele.shots[0].hit?.zone).toBe('head'); expect(s.tele.kills).toBe(1)
    let hits = 0
    for (let i = 0; i < 60; i++) {
      const r = new Sim(PROFILES.cs2, 100 + i); r.reset([], { x: 0, y: 0, z: 0 }, 0)
      r.spawn({ pos: { x: 0, y: 0, z: -15 }, brain: { fire: 'never' } })
      r.input.side = 1; run(r, 1); aimAt(r); r.trigger(true); r.trigger(false)
      if (r.tele.shots[0].hit) hits++
    }
    expect(hits).toBeLessThan(25)
  })
  it('climbs when spraying and recovers after', () => {
    const s = new Sim(PROFILES.cs2); s.reset([], { x: 0, y: 0, z: 0 }, 0)
    s.trigger(true); run(s, 1); s.trigger(false)
    expect(s.weapon.view.pitch).toBeGreaterThan(2); run(s, 1); expect(s.weapon.view.pitch).toBeLessThan(0.05); expect(s.weapon.idx).toBe(0)
  })
})

describe('bots', () => {
  it('kill a player who stands in the open, later at low level than at high', () => {
    const timeToDie = (level: number): number => {
      let sum = 0
      for (let i = 0; i < 20; i++) {
        const s = new Sim(PROFILES.cs2, i + 1); s.reset([], { x: 0, y: 0, z: 0 }, 0)
        s.spawn({ pos: { x: 0, y: 0, z: -15 }, look: { x: 0, y: 0, z: 0 }, brain: brainFor(level) })
        while (s.player.alive && s.time < 10) s.step()
        sum += s.time
      }
      return sum / 20
    }
    expect(timeToDie(5)).toBeLessThan(timeToDie(1)); expect(timeToDie(1)).toBeLessThan(4)
  })
  it('do not see or shoot through walls or smoke', () => {
    for (const mat of ['wall', 'smoke'] as const) {
      const s = new Sim(PROFILES.val); s.reset([box(0, -5, 8, 0.5, 3, mat)], { x: 0, y: 0, z: 0 }, 0)
      const a = s.spawn({ pos: { x: 0, y: 0, z: -10 }, look: { x: 0, y: 0, z: 0 } }); run(s, 3)
      expect(s.player.hp).toBe(100); expect(s.tele.actor(a.id).sawPlayerT).toBeNull(); expect(s.tele.actor(a.id).seenT).toBeNull()
    }
  })
  it('are not seen by a player who is blind', () => {
    const s = new Sim(PROFILES.cs2); s.player.god = true
    const a = s.spawn({ pos: { x: 0, y: 0, z: -8 }, look: { x: 0, y: 0, z: 0 } }), rec = s.tele.actor(a.id)
    s.player.blind = { t: 0, hold: 1, end: 3 }
    run(s, 0.9); expect(rec.sawPlayerT).not.toBeNull(); expect(rec.seenT).toBeNull(); expect(rec.headT).toBeNull()
    run(s, 2.2); expect(rec.seenT).toBeGreaterThan(1); expect(rec.seenT).toBeLessThan(3)
  })
  it('walk a path at run speed and make steps; walking is silent', () => {
    for (const gait of ['run', 'walk'] as const) {
      const s = new Sim(PROFILES.cs2); s.reset([], { x: 50, y: 0, z: 50 }, 0)
      let steps = 0; s.on(e => { if (e.type === 'step') steps++ })
      const a = s.spawn({ pos: { x: 0, y: 0, z: 0 }, path: [{ x: 10, z: 0, gait }], brain: { fire: 'never' } })
      while (a.leg === 0 && s.time < 10) s.step()
      expect(s.time).toBeCloseTo(9.9 / (s.profile.rifle.speed * (gait === 'run' ? 1 : s.profile.walkFrac)), 1)
      if (gait === 'run') expect(steps).toBeGreaterThan(3); else expect(steps).toBe(0)
    }
  })
  it('the one further from the corner sees the other first', () => {
    // A corner at the origin, wall filling x<0,z<0. Player 1 m from it, bot 8 m from it, bot steps out.
    const s = new Sim(PROFILES.cs2); s.reset([span(-20, 0, 0, -0.3, 3)], { x: -0.6, y: 0, z: 1 }, -Math.PI / 8)
    const a = s.spawn({ pos: { x: -2.5, y: 0, z: -8 }, look: { x: 0, y: 0, z: 0 }, brain: { fire: 'never', fov: 90 }, path: [{ x: 8, z: -8, strafe: true, gait: 'walk' }] })
    run(s, 3.6)
    const r = s.tele.actor(a.id)
    expect(r.seenT).not.toBeNull(); expect(r.sawPlayerT).not.toBeNull(); expect(r.sawPlayerT!).toBeLessThan(r.seenT!)
  })
  it('measures crosshair error with the right signs', () => {
    const s = new Sim(PROFILES.cs2); s.reset([], { x: 0, y: 0, z: 0 }, 0)
    s.spawn({ pos: { x: 0, y: 0, z: -10 } }); aimAt(s)
    const e = aimError(eyeOf(s.player, s.profile), s.player.yaw - 3 * DEG, s.player.pitch + 2 * DEG, headOf(s.actors[0], s.profile))
    expect(e.yaw).toBeCloseTo(3, 3); expect(e.pitch).toBeCloseTo(2, 3)
  })
})
