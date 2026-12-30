import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import { aimError, sight } from '../src/core/body'
import type { GameId } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import { TICK } from '../src/core/sim'
import { DEG, dist2d, v3, yawTo } from '../src/core/vec'
import type { V3 } from '../src/core/vec'
import type { Box } from '../src/core/world'
import { clear } from '../src/skills/clear'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Clock, Orders, Pilot, PlaceMark } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Hundreds of whole sets are simulated here.
vi.setConfig({ testTimeout: 300_000 })

const GAMES = ['cs2', 'val'] as const
interface Room { places: { at: V3; from: V3 }[]; gate: V3; middle: V3; leave: V3[] }

/** Keeps what the player would have on the screen. */
class Screen extends HeadlessStage {
  marks: readonly PlaceMark[] | null = null
  top: Clock | null = null
  near: Clock | null = null
  materials = new Set<string>()
  onMarks: (now: readonly PlaceMark[], before: readonly PlaceMark[] | null, rep: number) => void = () => {}
  private before: { rep: number; list: readonly PlaceMark[] } | null = null
  get room(): Room { return this.hint.room as Room }
  override load(boxes: Box[], pos: V3, yaw: number): void { boxes.forEach(b => this.materials.add(b.mat)); super.load(boxes, pos, yaw); this.clock(null); this.places(null) }
  clock(c: Clock | null): void { if (!c) this.top = this.near = null; else if (c.near) this.near = c; else this.top = c }
  places(list: readonly PlaceMark[] | null): void {
    this.marks = list
    if (!list) return
    const rep = this.hint.rep as number
    this.onMarks(list, this.before?.rep === rep ? this.before.list : null, rep); this.before = { rep, list }
  }
}
const play = async (s: Screen, tier: number, pilot: Orders | Pilot = clear.best(tier, s.game)): Promise<Screen> => {
  s.sim.pilot = typeof pilot === 'function' ? pilot : clear.pilot(pilot, s, tier)
  await clear.run(s, tier)
  return s
}
/** Runs down the middle without stopping for a post, and turns to the next one a moment after the last turns green. */
const runner = (s: Screen, delay: number, error: number): Pilot => {
  const hands = new Hands(s.rng.fork(), { error })
  let rep = -1, leg = 0, next = -1, turnAt = 0, shotAt = 0, way: V3[] = []
  return sim => {
    const { room } = s
    if (s.hint.rep !== rep) { rep = s.hint.rep as number; leg = 0; next = -1; way = [...s.hint.way as V3[], room.middle, room.leave[0]]; hands.reset() }
    const foe = hands.enemies(sim)[0]
    if (foe) {
      const off = hands.aim(sim, `foe${foe.id}`, hands.head(sim, foe), true)
      hands.counter(sim)
      if (off < 1.1 && sim.steady && sim.time >= shotAt) { hands.tap(sim); shotAt = sim.time + 0.15 }
      return
    }
    const left = room.places.map((_, k) => k).filter(k => s.marks![k].state !== 'seen')
    if (!left.length) { hands.still(sim); return }
    if (next >= 0 && s.marks![next].state === 'seen' && !turnAt) turnAt = sim.time + delay
    if (next < 0 || (turnAt && sim.time >= turnAt)) { next = left[0]; turnAt = 0 }
    hands.aim(sim, next, { ...room.places[next].at, y: sim.profile.headY }, true)
    const to = way[leg] ?? room.places[left[0]].from
    if (hands.go(sim, to.x, to.z, 'run', 0.35) && leg < way.length) leg++
  }
}
/** Clears with care, but runs through every third room and leaves whoever is in it. With `back`, he then walks back in to him and stands there. */
const leaver = (s: Screen, tier: number, first: number, back = false): Pilot => {
  const careful = clear.pilot(clear.best(tier, s.game), s, tier), hands = new Hands(s.rng.fork())
  let rep = -1, leg = 0
  return sim => {
    if (s.hint.rep !== rep) { rep = s.hint.rep as number; leg = 0 }
    if (back && rep % 3 === (first + 1) % 3 && s.marks!.length > s.room.places.length) {
      const at = s.hint.back as V3
      hands.go(sim, at.x, at.z, 'run', 0.3); return
    }
    if (rep % 3 !== first) return careful(sim)
    const way = [...s.hint.way as V3[], ...s.room.leave], to = way[Math.min(leg, way.length - 1)]
    hands.aim(sim, leg, { ...to, y: sim.profile.headY }, true)
    if (hands.go(sim, to.x, to.z, 'run', 0.4)) leg++
  }
}
const everyone = (tier: number, game: GameId): Orders[] => [clear.best(tier, PROFILES[game]), clear.rookie, ...Object.values(clear.lazy)]

describe('clear', () => {
  fair(clear)
  feel(clear)
  for (const game of GAMES) {
    it(`clear ${game} tier 5: checking every place although someone is heard reloading fails`, async () => {
      let pass = 0
      for (let i = 0; i < 20; i++) if ((await playHeadless(clear, game, 5, 5000 + i * 17, { ...clear.best(5, PROFILES[game]), reload: 'keeps clearing in order' })).result.pass) pass++
      expect(pass).toBeLessThanOrEqual(4)
    })
    it(`clear ${game} tier 5: the score names the kind of room that was short, whatever the total is`, async () => {
      const seen = new Set<string>()
      for (const o of [...everyone(5, game), { ...clear.best(5, PROFILES[game]), reload: 'keeps clearing in order' }]) for (let i = 0; i < 4; i++) {
        const { result: r } = await playHeadless(clear, game, 5, 5000 + i * 17, o), [, loud, quiet] = /in (\d) of them\. Quiet rooms: (\d) of 6/.exec(r.facts.join(' '))!.map(Number)
        const but = loud < 4 && quiet < 4 ? ', 4 of each kind needed' : loud < 4 ? `, only ${loud} of 6 with a reload (4\u00a0needed)` : quiet < 4 ? `, only ${quiet} of 6 without a reload (4\u00a0needed)` : ''
        expect(r.score).toBe(`${loud + quiet} of 12${but}`); expect(r.pass).toBe(!but)
        seen.add(but.replace(/only \d/, ''))
      }
      expect(seen.size, 'one kind short, the other, both, none').toBe(4)
    })
    it(`clear ${game}: speaks for placement and peek`, async () => {
      const { result } = await playHeadless(clear, game, 3, 42)
      for (const v of [result.also?.placement, result.also?.peek]) { expect(v).toBeGreaterThan(0.5); expect(v).toBeLessThanOrEqual(1) }
    })

    it(`clear ${game}: the card explains the colours and names the limits`, () => {
      for (const word of ['Orange', 'Red', 'Green', 'near the middle of your screen', 'next room']) expect(clear.brief).toContain(word)
      for (const tier of [1, 2, 3, 4, 5]) {
        const text = clear.limit!(tier, PROFILES[game])!
        // Tier 5 needs some of each kind of room, and has no words left for when the clock starts.
        expect(text).toMatch(tier < 5 ? /The clock starts when you walk in, or after \d+ s\./ : /Each room has a clock\./)
        expect(text).toContain(tier < 5 ? 'Pass: 8 of 12.' : 'Pass: 4 of 6 with a reload and 4 of 6 without.')
        expect(text).toMatch(/At most 0\.\d+ s a room in view of two red places/)
        expect(/someone reloads, kill him within \d\.\d\d s/.test(text)).toBe(tier === 5)
      }
    })

    it(`clear ${game}: every place is marked, red and green are true, and the clocks agree`, async () => {
      for (const tier of [2, 4, 5]) for (const orders of everyone(tier, game)) {
        const s = new Screen(game, 900 + tier), reps = new Set<number>()
        let reds = 0
        s.onMarks = (now, before, rep) => {
          reps.add(rep)
          // The room's own places come first, then whoever is still alive in the rooms before.
          const n = s.room.places.length, all = now
          for (const m of all.slice(n)) { expect(m.state).not.toBe('seen'); expect(s.sim.actors.some(a => a.alive && dist2d(a.pos, m.at) < 0.1), 'a left-over mark has someone alive in it').toBe(true) }
          now = all.slice(0, n)
          expect(now.length).toBe(n)
          now.forEach((m, k) => {
            if (before?.[k].state === 'seen') expect(m.state, 'a green place stays green').toBe('seen')
            const alive = s.sim.actors.some(a => a.alive && !a.hidden && dist2d(a.pos, m.at) < 0.1)
            if (alive) expect(m.state, 'a place with someone alive in it').not.toBe('seen')
          })
          const red = now.filter(m => m.state === 'sees').length
          if (s.near) { expect(s.near.label).toBe('Two places see you'); expect(s.near.on!()).toBe(red >= 2); if (red >= 2) reds++ }
          if (s.top && !/reload/.test(s.top.label)) expect(s.top.label).toBe(`Looked at ${now.filter(m => m.state === 'seen').length} of ${now.length}. Room`)
        }
        await play(s, tier, orders)
        expect(reps.size).toBe(12)
        if (orders === clear.rookie) expect(reds).toBeGreaterThan(0)
        expect(s.marks, 'marks after the set').toBeNull()
        expect(s.top ?? s.near, 'clocks after the set').toBeNull()
        expect([...s.materials].filter(m => m === 'mark'), 'lamps or posts built into the world').toEqual([])
      }
    })

    it(`clear ${game}: whoever shoots at the player stands on a red place`, async () => {
      let shots = 0, plain = 0
      for (let i = 0; i < 6; i++) {
        const s = new Screen(game, 300 + i), due: { at: V3; t: number }[] = []
        s.sim.on(e => {
          if (e.type !== 'shot' || e.who === 0) return
          const a = s.sim.actors.find(x => x.id === e.who)!
          // The marks follow within one check.
          if (s.marks?.some(m => dist2d(m.at, a.pos) < 0.5) && s.sim.player.alive) { shots++; if (!s.marks.some(m => m.state === 'sees' && dist2d(m.at, a.pos) < 0.5)) due.push({ at: { ...a.pos }, t: s.sim.time }) }
        })
        s.onMarks = now => { for (const d of due.splice(0)) if (s.sim.time - d.t > 0.05 || !now.some(m => m.state !== 'open' && dist2d(m.at, d.at) < 0.5)) plain++ }
        await play(s, 3, clear.lazy['runs into the middle'])
      }
      expect(shots).toBeGreaterThan(30)
      expect(plain).toBe(0)
    })

    it(`clear ${game}: a place behind the player can see him, and looking at it counts at any height`, async () => {
      // The browser check stands on the same spots.
      for (let i = 0; i < 12; i++) {
        const s = new Screen(game, 70 + i), tier = 1 + (i % 5), states: string[] = []
        let k = -1, since = 0, phase = 0
        await play(s, tier, sim => {
          if (s.hint.rep !== 0 || !s.marks || phase > 2 || sim.time < 0.1) return
          if (k < 0) { k = s.room.places.findIndex(p => !sim.actors.some(a => dist2d(a.pos, p.at) < 0.5)); sim.actors = []; since = sim.time }
          const { at, from } = s.room.places[k], p = sim.player
          p.pos = { x: from.x, y: 0, z: from.z }; p.prev = { ...p.pos }
          p.yaw = yawTo(from, at) + (phase === 0 ? Math.PI : 0); p.pitch = phase === 0 ? 0 : [0.2, -10 * DEG, 0][i % 3]
          if (sim.time - since > 0.2) { states.push(s.marks[k].state); phase += phase ? 2 : 1; since = sim.time }
        })
        expect(states, `tier ${tier}, seed ${70 + i}`).toEqual(['sees', 'seen'])
      }
    })

    it(`clear ${game}: someone who only stands there sees the clock start and hears why he failed`, async () => {
      const s = new Screen(game, 77); let started = -1, whole = 0
      await play(s, 2, sim => { if (s.hint.rep !== 0 || !s.top) return; whole ||= s.top.of; if (started < 0 && s.top.left() < whole) started = sim.time })
      const said = Number(/or after (\d+) s/.exec(clear.limit!(2, PROFILES[game])!)![1])
      expect(started).toBeGreaterThan(said - 0.1); expect(started).toBeLessThan(said + 0.1)
      expect(s.reps.every(ok => !ok)).toBe(true)
      expect(s.whys[0]).toMatch(/^(Time ran out with .*not looked at|He killed you)/)
    })

    it(`clear ${game}: whoever comes looking for the player shoots at him`, async () => {
      for (const tier of [1, 2, 4]) for (const side of [1, -1]) for (let i = 0; i < 3; i++) {
        const s = new Screen(game, 31035 + tier * 100 + i * 37), hands = new Hands(s.rng.fork(), { error: 0.3 }), fired = new Set<number>(), shown = new Map<number, number>(), step = s.sim.step.bind(s.sim)
        let rep = -1, since = 0, longest = 0
        s.sim.on(e => { if (e.type === 'shot') fired.add(e.who) })
        s.sim.step = () => {
          step()
          const { sim } = s, eye = sim.eye(1), { yaw } = sim.viewAngles()
          if (sim.player.alive) for (const a of sim.actors) if (a.alive && !a.hidden && !fired.has(a.id) && Math.abs(aimError(eye, yaw, 0, a.pos).yaw) < 50 && sight(sim.world, eye, a, s.game).share > 0.3) shown.set(a.id, (shown.get(a.id) ?? 0) + TICK)
        }
        // Steps aside, turns to the way in and waits.
        await play(s, tier, sim => {
          if (s.hint.rep !== rep) { longest = Math.max(longest, sim.time - since); rep = s.hint.rep as number; since = sim.time }
          if (sim.time - since < 1) { sim.input.side = side; return }
          const to = (s.hint.room as { via: V3[] }).via[0] ?? s.room.places[0].from
          hands.still(sim); hands.aim(sim, 'in', v3(to.x, 1.6, to.z - 1), true)
        })
        expect(Math.max(0, ...shown.values()), `tier ${tier}, seed ${i}: seconds on the screen without a shot`).toBeLessThan(3)
        expect(longest, 'seconds for a room').toBeLessThan(45)
      }
    })

    it(`clear ${game}: a death says what went wrong`, async () => {
      const ways: Record<string, [(s: Screen, hands: Hands, foe: Actor) => void, RegExp]> = {
        'does not shoot': [(s, hands, foe) => { hands.still(s.sim); hands.aim(s.sim, foe.id, hands.head(s.sim, foe), true) }, /did not shoot at him$|never had him on your screen$/],
        'aims beside him': [({ sim }, hands, foe) => { hands.still(sim); if (hands.aim(sim, foe.id, { ...hands.head(sim, foe), x: foe.pos.x + 1.5 }, true) < 1 && sim.steady && sim.weapon.ready(sim.time)) hands.tap(sim) }, /missed$|empty$|reloading$/],
        'aims at the body': [({ sim }, hands, foe) => { hands.still(sim); if (hands.aim(sim, foe.id, v3(foe.pos.x, 1, foe.pos.z), true) < 1 && sim.steady && sim.time - (sim.tele.shots.at(-1)?.t ?? 0) > 0.5) hands.tap(sim) }, /you hit his body, not his head$/],
      }
      for (const [name, [act, right]] of Object.entries(ways)) {
        const said: string[] = []
        for (let i = 0; i < 3; i++) {
          const s = new Screen(game, 220 + i), walk = clear.pilot(clear.best(2, s.game), s, 2), hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
          await play(s, 2, sim => { const foe = hands.enemies(sim)[0]; if (foe) act(s, hands, foe); else walk(sim) })
          said.push(...s.whys.filter(w => w.startsWith('He killed you:')))
        }
        expect(said.length, name).toBeGreaterThan(3)
        expect(said.filter(w => right.test(w)).length, `${name}: ${[...new Set(said)].join(' | ')}`).toBeGreaterThan(said.length * 0.7)
      }
    })

    it(`clear ${game}: every cross is one short sentence and its numbers do not contradict each other`, async () => {
      const said = new Set<string>()
      for (const tier of [1, 2, 3, 4, 5]) for (const orders of everyone(tier, game)) for (let i = 0; i < (tier % 2 ? 1 : 2); i++) {
        const s = await play(new Screen(game, 40 * tier + i), tier, orders)
        s.reps.forEach((ok, k) => { if (!ok) said.add(s.whys[k]) })
      }
      expect(said.size).toBeGreaterThan(20)
      for (const why of said) {
        const [what, limit, more] = why.split(/\. (?=The limit)/)
        expect(more).toBeUndefined()
        expect(what.split(' ').length, why).toBeLessThanOrEqual(14)
        expect(why).not.toMatch(/lamp|spot|unchecked/)
        const time = / (\d+\.\d+) s/.exec(what), most = / (\d+\.\d+) s$/.exec(limit ?? '')
        expect(!!time, why).toBe(!!most)
        if (time && most) expect(Number(time[1]), why).toBeGreaterThan(Number(most[1]))
      }
    })

    it(`clear ${game}: someone left alive keeps his mark in the next rooms, and is named when he kills`, async () => {
      let rooms = 0, byStray = 0
      for (const tier of [2, 4, 5]) for (let i = 0; i < 12; i++) {
        const s = new Screen(game, 60000 + tier * 100 + i), own = new Map<number, number>()
        let rep = -1, killer: number | null = null, strays = false
        const met = (): void => {
          if (s.hint.rep !== rep) { rep = s.hint.rep as number; killer = null; strays = false }
          for (const a of s.sim.actors) if (!own.has(a.id) && s.room.places.some(p => dist2d(p.at, a.pos) < 0.1)) own.set(a.id, rep)
        }
        s.onMarks = list => {
          met()
          for (const a of s.sim.actors) if (a.alive && !a.hidden) expect(list.some(m => m.state !== 'seen' && dist2d(m.at, a.pos) < 0.2), 'everyone alive has a mark').toBe(true)
          if (list.length > s.room.places.length) strays = true
        }
        s.sim.on(e => { if (e.type === 'hit' && e.who === 0 && e.killed) killer = e.by })
        const progress = s.progress.bind(s)
        s.progress = (done, total, ok, why) => {
          if (strays) rooms++
          const stray = killer !== null && own.get(killer) !== rep
          if (stray) byStray++
          expect(/^Someone you left alive in (the last|an earlier) room killed you$/.test(why ?? ''), why).toBe(stray)
          if (/finished reloading/.test(why ?? '')) expect(own.get(killer!)).toBe(rep)
          progress(done, total, ok, why)
        }
        await play(s, tier, leaver(s, tier, i % 2, i % 4 > 1))
      }
      expect(rooms).toBeGreaterThan(5)
      expect(byStray).toBeGreaterThan(0)
    })

    it(`clear ${game}: the reload clock says what to do and runs on after he can shoot again, and a dead man's post is green`, async () => {
      const { reload } = PROFILES[game].rifle
      let ready = 0, dead = 0
      for (let i = 0; i < 6; i++) for (const orders of [clear.best(5, PROFILES[game]), clear.rookie]) {
        const s = new Screen(game, 700 + i), pilot = clear.pilot(orders, s, 5)
        const progress = s.progress.bind(s)
        s.progress = (done, total, ok, why) => {
          for (const a of s.sim.actors) if (!a.alive) for (const m of s.marks!) if (dist2d(m.at, a.pos) < 0.1) { dead++; expect(m.state).toBe('seen') }
          progress(done, total, ok, why)
        }
        await play(s, 5, sim => {
          if (s.top && /reload/.test(s.top.label)) {
            expect(s.top.label).toBe('Kill the one reloading')
            if (s.top.of - s.top.left() > reload + 0.02) ready++
          }
          pilot(sim)
        })
      }
      expect(ready).toBeGreaterThan(0)
      expect(dead).toBeGreaterThan(20)
    })

    it(`clear ${game}: running down the middle and turning on as soon as a post is green fails in every layout`, async () => {
      for (const tier of [2, 3, 4, 5]) {
        const by: Record<string, { pass: number; of: number }> = {}
        for (let i = 0; i < 30; i++) {
          const s = new Screen(game, 8000 * tier + i)
          s.sim.pilot = runner(s, i % 2 ? 0.1 : 0.15, 4)
          const r = await clear.run(s, tier), b = by[r.layout] ??= { pass: 0, of: 0 }
          b.of++; if (r.pass) b.pass++
        }
        expect(Object.keys(by).length).toBe(3)
        for (const [layout, b] of Object.entries(by)) expect(b.pass / b.of, `tier ${tier}, ${layout}, of ${b.of}`).toBeLessThanOrEqual(0.2)
      }
    })
  }
})
