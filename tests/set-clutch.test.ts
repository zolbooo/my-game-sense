import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import type { GameId } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import { aimError, sight } from '../src/core/body'
import type { Sim } from '../src/core/sim'
import type { V3 } from '../src/core/vec'
import { dist2d, v3 } from '../src/core/vec'
import { SETS } from '../src/skills'
import { clutch, finalRound } from '../src/skills/clutch'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import { NOTICE, noticed } from '../src/stage/looked'
import type { Clock, Orders, PlaceMark } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'
import { KINDS, withHands } from './hands'

// Hundreds of whole sets are simulated here.
vi.setConfig({ testTimeout: 300_000 })

describe('clutch', () => {
  fair(clutch)
  feel(clutch)
  for (const game of ['cs2', 'val'] as const) {
    it(`clutch ${game}: speaks for sound and timing`, async () => {
      const { result } = await playHeadless(clutch, game, 3, 42)
      for (const v of [result.also?.sound, result.also?.timing]) { expect(v).toBeGreaterThan(0.5); expect(v).toBeLessThanOrEqual(1) }
    })
  }
})

/** One round as the player saw it, and how it ended. */
interface Round {
  role: string; marks: PlaceMark[][]; corners: [number, number][]; ok: boolean; why: string; alive: boolean; enemies: number; tip: string
  /** Whether the bomb went off. */
  boom: boolean
  /** Every defuse in the round: what the clock said as it began, and how long it went on. */
  tries: { left: number; sec: number }[]
  /** At the first bullet: whether the player could be seen from the bomb or stood outside the room, and how many defuses had begun. */
  first: { open: boolean; after: number } | null
  /** When the player fired, in seconds on the clock. */
  fired: number[]
}
interface Hint { role: string; rep: number; left: number; t0: number; need: number; bomb: V3; steps: Map<number, { pos: V3 }>; room: { door: [number, number]; corners: [number, number][]; has: (p: [number, number]) => boolean } }

/** Plays one set and writes down every round. `other` may take over: it returns true when it has played this tick. */
async function rounds(game: GameId, tier: number, seed: number, orders: Orders, other?: (s: HeadlessStage) => (sim: Sim) => boolean): Promise<Round[]> {
  const s = new HeadlessStage(game, seed), { sim } = s, out: Round[] = [], pilot = clutch.pilot(orders, s, tier), takes = other?.(s)
  const blank = (): Round => ({ role: '', marks: [], corners: [], ok: false, why: '', alive: false, enemies: 0, tip: '', boom: false, tries: [], first: null, fired: [] })
  const hint = (): Hint => s.hint as unknown as Hint, clock = (): number => hint().left - (sim.time - hint().t0)
  let marks: readonly PlaceMark[] | null = null, now = blank(), since = 0, on = false
  const ends = (): void => { if (on) now.tries[now.tries.length - 1].sec = sim.time - since; on = false }
  const stage = Object.assign(s, {
    clock: (c: Clock | null) => { expect(c, 'no limit but the clock of the bomb').toBeNull() },
    places: (l: readonly PlaceMark[] | null) => { marks = l; if (l) { now.marks.push([...l]); now.corners = hint().room.corners } },
  })
  sim.on(e => {
    // What goes on after a round is over belongs to no round.
    if (hint().rep !== out.length) return
    if (e.type === 'cue' && e.name === 'defuse') { now.tries.push({ left: clock(), sec: 0 }); since = sim.time; on = true }
    if (e.type === 'cue' && e.name === 'defuseStop') ends()
    if (e.type !== 'shot') return
    if (e.who === 0) now.fired.push(clock())
    const { bomb, room } = hint(), p = sim.player
    now.first ??= { open: !room.has([p.pos.x, p.pos.z]) || sight(sim.world, v3(bomb.x, s.game.eye, bomb.z), p, s.game).share > 0.12, after: now.tries.length }
  })
  sim.pilot = x => { if (!takes?.(x)) pilot(x) }
  // It says whether he is hidden, and only during a round.
  s.tip = (say: string | null) => { if (say && hint().rep < out.length) out[out.length - 1].tip = say }
  const bomb = s.bomb.bind(s)
  s.bomb = b => { if (b && hint().rep === out.length) now.boom = b.left < 0.02 && b.defuse === null; bomb(b) }
  s.progress = (_n, _of, ok, why = '') => {
    expect(marks, 'marks are gone when the round is over').toBeNull()
    ends()
    out.push({ ...now, role: hint().role, ok: ok === true, why, alive: sim.player.alive, enemies: sim.actors.filter(a => a.alive).length }); now = blank()
  }
  await clutch.run(stage, tier)
  return out
}
const many = async (game: GameId, tier: number, n: number, orders: Orders, other?: (s: HeadlessStage) => (sim: Sim) => boolean): Promise<Round[]> => {
  const all: Round[] = []
  for (let i = 0; i < n; i++) all.push(...await rounds(game, tier, 7000 * tier + i * 13 + 1, orders, other))
  return all
}

/** Whoever comes into the room to defuse walks straight to where the player hides. */
const finds = (s: HeadlessStage) => (sim: Sim): boolean => {
  const h = s.hint as unknown as Hint, { x, z } = sim.player.pos
  if (h.role === 'hold') for (const a of sim.actors) if (a.alive && a.team === 'enemy' && h.room.has([a.pos.x, a.pos.z])) { a.path = [{ x, z }]; a.leg = 0; a.waitUntil = 0 }
  return false
}

/** Fires one bullet at the first enemy he sees while holding. */
const oneShot = (s: HeadlessStage): ((sim: Sim) => boolean) => {
  const hands = new Hands(s.rng.fork(), { react: 0.05, error: 3 })
  let rep = -1, shot = false
  return sim => {
    const h = s.hint as unknown as Hint
    if (h.rep !== rep) { rep = h.rep; shot = false; hands.reset() }
    const foe = h.role === 'hold' && !shot ? hands.enemies(sim)[0] : undefined
    if (!foe) return false
    // Over his head: near enough to be meant for him.
    if (hands.aim(sim, foe.id, { ...hands.head(sim, foe), y: hands.head(sim, foe).y + 0.5 }) < 4) { hands.tap(sim); shot = true }
    return true
  }
}
/** Waits before he goes, until about three seconds are left to spare. */
const dawdler = (s: HeadlessStage) => (sim: Sim): boolean => {
  const h = s.hint as unknown as Hint
  if (h.role !== 'defuse' || h.left - (sim.time - h.t0) - h.need - (dist2d(sim.player.pos, h.bomb) * 1.2) / s.game.rifle.speed < 3) return false
  sim.input.fwd = 0; sim.input.side = 0
  return true
}
const CORNERS = /^You (started the defuse without looking into (either|the left|the right) corner by the door|did not look into the (left|right) corner, and he shot you from there)$/

describe('clutch says what it counts', () => {
  for (const game of ['cs2', 'val'] as const) {
    const g = PROFILES[game], best = (tier: number): Orders => clutch.best(tier, g), need = game === 'cs2' ? 5 : 7

    it(`${game}: the card gives every number`, () => {
      const card = (tier: number): string => `${clutch.brief} ${clutch.limit!(tier, g)}`
      for (const t of [1, 2, 3, 4, 5]) for (const x of ['cannot see it', 'when the enemy really defuses', 'both marked corners', 'hold E', 'If time allows, let go when you hear steps', `Defuse: ${need} s`, `Under ${need + 4} s left, skip the corners`, '3 of 4 in each role, 3 rounds won']) expect(card(t), `tier ${t}`).toContain(x)
      // The card is the same in both games, and only one of them has a bomb.
      expect(clutch.brief).not.toMatch(/bomb|spike/i)
      expect(card(1)).not.toContain('fake')
      for (const t of [2, 3, 4, 5]) expect(card(t)).toContain('A fake stops within a second')
      expect(card(5)).toContain('No time to defuse: stay out')
    })

    it(`${game}: peeking at the first defuse sound does not pass, not against two either`, async () => {
      let pass = 0
      for (const t of [4, 5]) for (let i = 0; i < 6; i++) if ((await playHeadless(clutch, game, t, 1000 * t + i * 17 + 1, { ...best(t), hold: 'peek at the first defuse sound' })).result.pass) pass++
      expect(pass, 'sets passed, of 12').toBeLessThanOrEqual(2)
    })

    it(`${game}: a fake stops within a second, and a real one does not`, async () => {
      for (const t of [2, 3, 5]) for (const r of await many(game, t, 4, clutch.lazy['never leaves cover'])) {
        // Undisturbed, he taps and then means it.
        if (r.role !== 'hold' || r.first) continue
        r.tries.forEach((x, k) => { if (k < r.tries.length - 1) expect(x.sec).toBeLessThan(1) })
        const last = r.tries.at(-1)!
        if (last.sec >= 1) { expect(last.sec).toBeGreaterThan(need - 0.1); expect(r.why).toBe('You let him finish the defuse without shooting at him') } else expect(r.why).toBe('')
      }
    })

    it(`${game}: a fight before the real defuse is crossed in the open and not where he hides`, async () => {
      const seen = { open: 0, hidden: 0 }, hides = clutch.lazy['never leaves cover']
      const all = [...await many(game, 1, 16, clutch.lazy['stands still']), ...await many(game, 1, 6, best(1)), ...await many(game, 4, 6, hides), ...await many(game, 4, 6, hides, finds)]
      for (const r of all) {
        // Before the first defuse, fake or real.
        if (r.role !== 'hold' || !r.first || r.first.after) continue
        if (r.first.open) { seen.open++; expect(r.why).toMatch(/^You (were not hidden, so the fight began before he really defused|left the room to meet him instead of hiding in it)$/) }
        else if (!r.alive || !r.enemies) { seen.hidden++; expect(r.ok, r.why).toBe(true) }
      }
      expect(seen.open).toBeGreaterThan(10)
      expect(seen.hidden).toBeGreaterThan(10)
    })

    it(`${game}: while he holds, the screen says whether he can be seen, and nothing else`, async () => {
      const name = game === 'cs2' ? 'bomb' : 'spike'
      let hidden = 0, open = 0
      for (const [t, orders] of [[1, clutch.lazy['stands still']], [2, best(2)], [4, clutch.lazy['never leaves cover']]] as const) for (let i = 0; i < 4; i++) {
        const s = new HeadlessStage(game, 7000 * t + i * 13 + 1), { sim } = s, step = sim.step.bind(sim)
        let sign: string | null = null, wrong = 0
        s.tip = say => { sign = say }
        sim.pilot = clutch.pilot(orders, s, t)
        sim.step = () => {
          const h = s.hint as unknown as Hint, p = sim.player
          if (h.role === 'hold' && s.reps.length === h.rep && p.alive && sim.time - h.t0 > 0.1) {
            const out = !h.room.has([p.pos.x, p.pos.z]), seen = sight(sim.world, v3(h.bomb.x, s.game.eye, h.bomb.z), p, s.game).share > 0.12
            const right = out ? 'You are outside the room' : seen ? `You can be seen from the ${name}` : `Hidden from the ${name}`
            // It looks 24 times a second.
            wrong = sign === right ? 0 : wrong + 1
            expect(wrong, `tier ${t}, seed ${i}: "${sign}" for "${right}"`).toBeLessThan(8)
            if (out || seen) open++; else hidden++
          } else wrong = 0
          if (h.role === 'defuse' && s.reps.length === h.rep) expect(sign, 'nothing while defusing').toBeNull()
          step()
        }
        await clutch.run(s, t)
      }
      expect(open).toBeGreaterThan(300); expect(hidden).toBeGreaterThan(300)
    })

    it(`${game}: a bomb that goes off is no cross for whoever held it`, async () => {
      let boom = 0
      for (const t of [1, 2]) for (const i of [7, 14, 15, 24, 25]) for (const r of await rounds(game, t, 31000 + t * 100 + i * 5, best(t))) if (r.role === 'hold' && r.boom && r.alive) { boom++; expect(r.why).toBe('') }
      expect(boom).toBeGreaterThan(0)
    })

    it(`${game}: nobody passes without firing a shot`, async () => {
      let pass = 0
      for (const t of [3, 4, 5]) for (let i = 0; i < 8; i++) {
        const s = new HeadlessStage(game, 1000 * t + i * 17 + 1)
        s.sim.trigger = () => undefined; s.sim.pilot = clutch.pilot(best(t), s, t)
        const r = await clutch.run(s, t), won = Number(/Situations won: (\d+)/.exec(r.facts[0])![1])
        if (r.pass) { pass++; expect(won).toBeGreaterThanOrEqual(3) }
      }
      expect(pass, 'sets passed, of 24').toBeLessThanOrEqual(5)
    })

    it(`${game}: the score names what was missing, whatever the total is`, async () => {
      const seen = new Set<string>()
      for (const [orders, shoots] of [[best(3), false], ...[best(3), clutch.rookie, ...Object.values(clutch.lazy)].map(o => [o, true] as const)] as const) for (const t of [3, 5]) for (let i = 0; i < 4; i++) {
        const s = new HeadlessStage(game, 1000 * t + i * 17 + 1)
        if (!shoots) s.sim.trigger = () => undefined
        s.sim.pilot = clutch.pilot(orders, s, t)
        const r = await clutch.run(s, t), [, held, defused, won] = /holding (\d) of 4, defusing (\d) of 4\..* Situations won: (\d)/.exec(r.facts[0])!.map(Number)
        const but = held < 3 && defused < 3 ? ', 3 in each role needed' : held < 3 ? `, only ${held} of 4 holding (3\u00a0needed)` : defused < 3 ? `, only ${defused} of 4 defusing (3\u00a0needed)` : won < 3 ? `, only ${won} won (3\u00a0needed)` : ''
        expect(r.score).toBe(`${held + defused} of 8${but}`); expect(r.pass).toBe(!but)
        seen.add(but.replace(/only \d/, ''))
      }
      expect(seen.size, 'one role short, the other, both, rounds won, nothing').toBe(5)
    })

    it(`${game}: whoever waits in a corner is there as soon as the corner is on the screen`, async () => {
      let men = 0
      for (const t of [1, 3, 4]) for (let i = 0; i < 6; i++) {
        const s = new HeadlessStage(game, 7000 + t * 100 + i * 7), { sim } = s, step = sim.step.bind(sim), met = new Set<number>()
        sim.pilot = clutch.pilot(best(t), s, t)
        // Looks at what the tick before has left on the screen.
        sim.step = () => {
          const h = s.hint as unknown as Hint
          if (h.role === 'defuse' && sim.player.alive) for (const a of sim.actors) if (a.alive && Math.abs(aimError(sim.eye(1), sim.viewAngles().yaw, 0, a.pos).yaw) < 50 && sight(sim.world, sim.eye(1), a, s.game).any) { met.add(a.id); expect(a.hidden, `tier ${t}, seed ${i}, round ${h.rep + 1}: his place is in view without him`).toBe(false) }
          step()
        }
        await clutch.run(s, t); men += met.size
      }
      expect(men).toBeGreaterThan(20)
    })

    it(`${game}: whoever saw the man in the corner is not told that he did not look there`, async () => {
      let fell = 0
      await withHands(KINDS.ordinary, async () => {
        for (const t of [1, 4]) for (const i of [1, 7, 8, 9, 15]) {
          const s = new HeadlessStage(game, 7000 + t * 100 + i * 7), { sim } = s, step = sim.step.bind(sim), progress = s.progress.bind(s)
          sim.pilot = clutch.pilot(best(t), s, t)
          let rep = -1, look = 0
          const man = (): Actor | undefined => sim.actors.find(a => a.name === 'corner')
          sim.step = () => {
            step()
            const h = s.hint as unknown as Hint, a = man()
            if (h.rep !== rep) { rep = h.rep; look = 0 }
            if (h.role === 'defuse' && a?.alive && !a.hidden && sim.player.alive) look += noticed(sim, a) / 128
          }
          s.progress = (done, total, ok, why = '') => {
            if (!sim.player.alive && look >= 2 * NOTICE && sim.tele.deaths.at(-1)?.killer === man()?.id) { fell++; expect(why, `tier ${t}, seed ${i}, round ${done}`).not.toMatch(/shot you from there/) }
            progress(done, total, ok, why)
          }
          await clutch.run(s, t)
        }
      })
      expect(fell, 'rounds lost to a man he had seen').toBeGreaterThan(3)
    })

    it(`${game}: a bullet before the real defuse is no answer to it`, async () => {
      let early = 0
      for (const t of [1, 2]) for (const r of await many(game, t, 26, clutch.lazy['never leaves cover'], oneShot)) {
        const real = r.tries.find(x => x.sec > need - 0.1)
        if (r.role !== 'hold' || !real || !r.alive) continue
        if (r.fired.some(x => x <= real.left)) continue
        if (r.fired.length) early++
        expect(r.ok, `fired at ${r.fired.join()}, defuse at ${real.left}`).toBe(false)
      }
      expect(early, 'rounds with an early bullet and a whole defuse').toBeGreaterThan(0)
    })

    it(`${game}: the corners count by the clock on screen`, async () => {
      let skipped = 0, crossed = 0
      for (const other of [undefined, dawdler]) for (const t of [1, 2, 3]) for (const r of await many(game, t, 4, clutch.rookie, other)) {
        if (r.role !== 'defuse' || !r.tries.length) continue
        const looked = r.marks.at(-1)?.every(x => x.state === 'seen'), late = r.tries[0].left < need + 4
        if (CORNERS.test(r.why)) { crossed++; expect(Math.max(...r.tries.map(x => x.left)), r.why).toBeGreaterThanOrEqual(need + 4) }
        if (late && !looked) { skipped++; if (r.tries[0].left < need) expect(r.why).toMatch(/^You started \d+\.\d s too late: the defuse takes [\d.]+ s$/) }
      }
      expect(crossed).toBeGreaterThan(0)
      expect(skipped).toBeGreaterThan(0)
    })

    it(`${game}: a tap on E is not a defuse`, async () => {
      let taps = 0
      for (const t of [2, 4]) for (const r of await many(game, t, 8, clutch.lazy['taps and leaves'])) {
        if (r.role !== 'defuse' || !r.alive || !r.tries.length || r.tries.some(x => x.sec > 0.5)) continue
        // Only a fight that was still on at the last moment excuses it. A tap that came too late for a whole defuse is a cross for that.
        if (!r.first && r.tries.every(x => x.left >= need)) { taps++; expect(r.why).toMatch(/^You let go of the defuse /) }
      }
      expect(taps).toBeGreaterThan(5)
    })

    it(`${game}: both corners are marked in every defuse round, and nothing else is`, async () => {
      for (const t of [2, 5]) {
        const all = await many(game, t, 12, best(t))
        for (const r of all) {
          if (r.role === 'hold') { expect(r.marks, 'no marks while holding').toEqual([]); continue }
          for (const m of r.marks) expect(m.map(x => [x.at.x, x.at.z]), 'marks stand on the corners, not on people').toEqual(r.corners)
        }
        // With time to spare he sees both before he defuses.
        const went = all.filter(r => r.role === 'defuse' && r.ok && (r.tries[0]?.left ?? 0) >= need + 4)
        expect(went.length, `tier ${t}`).toBeGreaterThan(t === 2 ? 8 : 4)
        for (const r of went) expect(r.marks.at(-1)!.map(x => x.state)).toEqual(['seen', 'seen'])
      }
      // Killing the one beside the door settles his corner, not the other one.
      const straight = (await many(game, 2, 8, clutch.rookie)).filter(r => r.role === 'defuse' && r.alive && !r.enemies && r.marks.length)
      expect(straight.filter(r => r.marks.at(-1)!.filter(x => x.state === 'seen').length === 1).length).toBeGreaterThan(0)
    })

    it(`${game}: every cross is a short sentence, and a tick for a lost round says so in the same place`, async () => {
      let lost = 0
      for (const orders of [best(4), clutch.rookie, ...Object.values(clutch.lazy)]) for (const t of [3, 5]) for (const r of await many(game, t, 2, orders)) {
        if (!r.ok) {
          expect(r.why).toMatch(/^You( \S+){5,}$/)
          expect(r.why.split(' ').length, r.why).toBeLessThanOrEqual(14)
          if (game === 'val') expect(r.why).not.toContain('bomb')
        }
        if (r.ok && !r.alive) { lost++; expect(r.why).toBe('Right decision, lost the fight') }
        if (r.ok && r.alive) expect(r.why).toMatch(r.role === 'hold' ? /^(Right decision, but he finished the defuse)?$/ : /^(Right decision, but the fight left no time to defuse)?$/)
        expect(r.tip, 'nothing under the clock once the round is over').toBe('')
      }
      expect(lost).toBeGreaterThan(0)
    })
  }
})

describe('the last round', () => {
  const passes = async (game: GameId, orders?: Orders): Promise<number> => {
    let n = 0
    for (let i = 0; i < 20; i++) if ((await playHeadless(finalRound, game, 4, 4000 + i * 17 + 1, orders)).result.pass) n++
    return n / 20
  }
  it('names its checks and clocks on the card, and says after the round what became of all ten', async () => {
    const card = finalRound.limit!(5, PROFILES.cs2)!, names = Object.values(SETS).map(d => d.title)
    for (const x of ['7 of 10 checks (the defuse is one), one for each skill except flashes', 'within 2.5 s']) expect(card).toContain(x)
    // The result names three at most.
    expect(card).not.toContain('listed')
    // The ten checks and flashes are all the skills there are.
    expect(names).toHaveLength(11)
    let early = 0, listed = 0
    for (const game of ['cs2', 'val'] as const) for (const orders of [undefined, finalRound.rookie, ...Object.values(finalRound.lazy)]) for (let i = 0; i < 6; i++) {
      const { result: r } = await playHeadless(finalRound, game, 5, 4000 + i * 17 + 1, orders), say = r.say!, all = say.filter(f => f.startsWith('Not met, ')), missed = all.filter(f => !f.startsWith('Not met, the defuse: '))
      expect(say.length).toBeLessThanOrEqual(5); expect(missed.length).toBeLessThanOrEqual(3); listed += missed.length
      for (const f of missed) { expect(names).toContain(/^Not met, ([^:]+): /.exec(f)![1]); expect(f).toMatch(/needed|not killed/); expect(f).not.toMatch(/\b0 of 0\b|null|undefined|NaN/) }
      // The score, the missed checks by name and the number of the rest make ten.
      const others = Number(/(\d+)(?= (more )?checks)/.exec(say.at(-1)!)?.[1] ?? (/one other check|1 more check/.test(say.at(-1)!) ? 1 : 0))
      expect(Number(/^(\d+) of 10 checks, /.exec(r.score)![1]) + all.length + others, `${r.score} | ${say.join(' | ')}`).toBe(10)
      expect(say[0].startsWith('Defused. ')).toBe(!r.score.includes('not defused')); expect(all.length - missed.length).toBe(r.score.includes('not defused') ? 1 : 0)
      if (/ [0-9] s\.$/.test(say[0])) { early++; expect(say.length, say.join(' | ')).toBeLessThanOrEqual(4) }
    }
    expect(early, 'rounds over within ten seconds').toBeGreaterThan(5); expect(listed).toBeGreaterThan(5)
    // Who never leaves the start lives to hear it go off.
    for (const [game, bomb] of [['cs2', 'bomb'], ['val', 'spike']] as const) {
      const r = await finalRound.run(new HeadlessStage(game, 4001), 1)
      expect(r.score).toBe('0 of 10 checks, not defused'); expect(r.say).toEqual([expect.stringMatching(new RegExp(`^Not met, the defuse: the ${bomb} went off\\. 0 of 4 enemies down, \\d+ s\\.$`)), 'You did not get to the other 9 checks.'])
    }
  })
  it('says at which moment he was too near to the first corner', async () => {
    let near = 0
    for (const game of ['cs2', 'val'] as const) for (let i = 0; i < 3; i++) {
      const s = new HeadlessStage(game, 4000 + i * 17 + 1), plays = finalRound.pilot(finalRound.best(1, PROFILES[game]), s, 1), hands = new Hands(s.rng.fork())
      // Along the wall, up to its very end.
      s.sim.pilot = sim => { plays(sim); const { at } = s.hint as { at?: (u: number, w: number) => V3 }; if (at && sim.player.pos.z < at(0, 34.3).z) hands.go(sim, at(7.2, 34).x, at(7.2, 34).z) }
      for (const l of (await finalRound.run(s, 1)).say!) if (l.includes('Corners')) { near++; expect(l).toMatch(/^Not met, Corners: \d\.\d\d m from the first corner when he could see you, 1\.1 m or more needed\.$/) }
    }
    expect(near).toBeGreaterThan(3)
  })
  it('counts the time to defuse as the clock shows it, on the card and in the result', async () => {
    for (const game of ['cs2', 'val'] as const) {
      const needed = PROFILES[game].defuseTime + 5, late: number[] = []
      expect(finalRound.limit!(1, PROFILES[game])).toContain(`start the defuse with ${needed} s or more left`)
      for (let i = 0; i < 6; i++) {
        const s = new HeadlessStage(game, 4000 + i * 17 + 1), plays = finalRound.pilot(finalRound.best(1, PROFILES[game]), s, 1)
        // Stands on it until it is too late for the check, but not for the defuse.
        s.sim.pilot = sim => { plays(sim); if (((s.hint as { clock?: () => number | null }).clock?.() ?? 99) > needed - 2) sim.input.use = false }
        const said = /^Not met, Past the gap: first defuse started with ([\d.]+) s left, (\d+) needed\.$/.exec((await finalRound.run(s, 1)).say!.find(l => l.includes('Past the gap')) ?? '')
        if (said) { late.push(Number(said[1])); expect(Number(said[2])).toBe(needed) }
      }
      expect(late.length).toBeGreaterThan(3); expect(Math.max(...late)).toBeLessThan(needed)
    }
  })
  it('shows the time to trade while it runs, and only then', async () => {
    let ran = 0
    for (let i = 0; i < 8; i++) {
      const s = new HeadlessStage('cs2', 4000 + i * 17 + 1), { sim } = s
      let c: Clock | null = null
      Object.assign(s, { clock: (x: Clock | null) => { c = x } })
      sim.pilot = finalRound.pilot(finalRound.lazy['waits for quiet'], s, 1)
      const step = sim.step.bind(sim)
      sim.step = () => {
        step()
        const mate = sim.actors.find(a => a.name === 'mate'), foe = sim.actors.find(a => a.name === 'room'), died = mate && sim.tele.actor(mate.id).killedT
        const runs = c !== null && c.on!()
        if (runs) { ran++; expect(c!.left()).toBeGreaterThanOrEqual(0); expect(c!.left()).toBeLessThanOrEqual(2.5) }
        if (died != null && foe?.alive && sim.player.alive && c && sim.time - died < 2.4 && sim.time - died > 0.05) expect(runs).toBe(true)
        if (died == null || !foe?.alive) expect(runs).toBe(false)
      }
      await finalRound.run(s, 1)
      expect(c, 'gone after the round').toBeNull()
    }
    expect(ran).toBeGreaterThan(0)
  })
  for (const game of ['cs2', 'val'] as const) {
    it(`${game} tier 4: right play passes`, async () => expect(await passes(game)).toBeGreaterThanOrEqual(0.8))
    for (const [name, orders] of [...Object.entries(finalRound.lazy), ['the rookie', finalRound.rookie] as const]) {
      it(`${game} tier 4: ${name} fails`, async () => expect(await passes(game, orders)).toBeLessThanOrEqual(0.15))
    }
  }
})
