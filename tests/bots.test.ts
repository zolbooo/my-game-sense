import { expect, it } from 'vitest'
import { brainFor } from '../src/core/actor'
import { PROFILES } from '../src/core/profile'
import { Sim } from '../src/core/sim'
import { median } from '../src/core/telemetry'
import { DEG, v3, wrap, yawTo } from '../src/core/vec'
import { box, type Box } from '../src/core/world'

const N = 24
/** N duels against one bot 6 m ahead: per duel his bullets, his hits and whether the player died. */
function duels(id: 'cs2' | 'val', level: number, o: { boxes?: Box[]; from?: [number, number]; secs: number; runs?: boolean }): { shots: number; hits: number; dead: boolean }[] {
  return Array.from({ length: N }, (_, n) => {
    const sim = new Sim(PROFILES[id], n + 1), [x, z] = o.from ?? [0, 0]
    sim.reset(o.boxes ?? [], v3(x, 0, z), 0)
    if (!o.runs) sim.player.hp = 1e6
    const a = sim.spawn({ pos: v3(0, 0, -6), look: v3(0, 0, 0), brain: brainFor(level) }); a.yaw = Math.PI
    if (o.runs) sim.input.side = 1
    for (const end = sim.time + o.secs; sim.time < end && sim.player.alive;) sim.step()
    const r = sim.tele.actors.get(a.id)!
    return { shots: r.shotsAtPlayer, hits: r.hitsOnPlayer, dead: !sim.player.alive }
  })
}
for (const id of ['cs2', 'val'] as const) {
  it(`${id}: nobody sprays over the head of someone standing still for good`, () => {
    for (const level of [1, 3, 5]) for (const d of duels(id, level, { secs: 10 })) expect(d.hits, `level ${level}, ${d.shots} bullets`).toBeGreaterThan(d.shots * 0.2)
  })
  it(`${id}: they turn before they shoot`, () => {
    for (const level of [1, 3, 5]) for (const range of [8, 16]) for (const off of [15, 40, 80]) {
      const wide: number[] = []
      for (let n = 0; n < N; n++) {
        const sim = new Sim(PROFILES[id], n + 1), from = wide.length
        sim.reset([], v3(0, 0, 0), 0); sim.player.hp = 1e6
        sim.spawn({ pos: v3(0, 0, -range), yaw: Math.PI + (n % 2 ? off : -off) * DEG, brain: brainFor(level, { fov: 90 }) })
        sim.on(e => { if (e.type === 'shot' && wide.length === from) wide.push(Math.abs(wrap(yawTo(e.from, e.to) - yawTo(e.from, sim.player.pos))) / DEG) })
        while (wide.length === from && sim.time < 4) sim.step()
      }
      const say = `level ${level}, ${range} m, ${off} degrees to turn: the first bullet`
      expect(wide.length, say).toBe(N)
      expect(median(wide), say).toBeLessThan(6)
      expect(Math.max(...wide), say).toBeLessThan(off * 0.7)
    }
  })
  it(`${id}: with only a side of the player showing they shoot at that, not at the wall`, () => {
    for (const level of [1, 3, 5]) {
      const all = duels(id, level, { boxes: [box(-0.75, -1, 1.5, 0.3, 3)], secs: 8 }), saw = all.filter(d => d.shots > 0)
      expect(saw.length).toBeGreaterThan(N / 2)
      expect(saw.filter(d => d.hits === 0).length, `level ${level}`).toBeLessThanOrEqual(1)
    }
  })
  it(`${id}: running past is a risk that grows with how sharp they are`, () => {
    const died = (level: number): number => duels(id, level, { from: [-5, 6], secs: 2, runs: true }).filter(d => d.dead).length / N
    expect(died(1)).toBeLessThan(0.35); expect(died(5)).toBeGreaterThan(0.4)
  })
}
