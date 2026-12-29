import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../src/core/actor'
import type { GameId } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import type { Sim } from '../src/core/sim'
import type { V3 } from '../src/core/vec'
import { v3 } from '../src/core/vec'
import { trade } from '../src/skills/trade'
import { Hands } from '../src/stage/hands'
import { HeadlessStage, playHeadless } from '../src/stage/headless'
import type { Clock, Orders, Pilot, SetResult } from '../src/stage/types'
import { fair } from './fair'
import { feel } from './feel'

// Hundreds of whole sets are simulated here.
vi.setConfig({ testTimeout: 600_000 })

/** What the screen shows, as the overlay draws it: one clock at the top, one bar above the crosshair. */
class Screen extends HeadlessStage {
  top: Clock | null = null
  bar: Clock | null = null
  /** Everything shown in the entry that is running, and in each one that is over. */
  now: string[] = []
  entries: string[][] = []
  clock(c: Clock | null): void { if (!c) this.top = this.bar = null; else if (c.near) this.bar = c; else this.top = c; this.look() }
  /** The most characters the top clock had to hold, with its seconds. */
  widest = 0
  /** Seconds from the first sight of the one-line bar to its end, for each time it ran out. */
  notice: number[] = []
  /** Who killed the team-mate and who killed the player, for each entry that is over. */
  killers: { mate: number; player: number }[] = []
  private down = { mate: -1, player: -1 }
  private lined = -1
  private entry: unknown = null
  constructor(game: GameId, seed: number) {
    super(game, seed)
    this.sim.on(e => {
      if (e.type !== 'hit' || !e.killed) return
      if (e.who === 0) this.down.player = e.by
      else if (e.who === (this.hint.mate as Actor | undefined)?.id) this.down.mate = e.by
    })
  }
  override tip(say: string | null): void { super.tip(say); if (say) this.now.push(say) }
  look(): void {
    // An entry that the team-mate won alone is played again and not counted.
    if (this.hint !== this.entry) { this.entry = this.hint; this.now = []; this.lined = -1; this.down = { mate: -1, player: -1 } }
    for (const c of [this.top, this.bar]) {
      if (!c) continue
      const left = c.left()
      if (c.near && !(c.on ? c.on() : left < c.of)) continue
      const text = left <= 0 ? `${c.label}: too late` : c.label
      if (!c.near && left > 0) this.widest = Math.max(this.widest, `${text} ${left.toFixed(1)} s`.length)
      if (text === 'In one line' && this.lined < 0) this.lined = this.sim.time
      if (text === 'In one line: too late' && this.now.at(-1) !== text) this.notice.push(this.sim.time - this.lined)
      if (this.now.at(-1) !== text) this.now.push(text)
    }
  }
  override progress(done: number, total: number, ok: boolean | null, why?: string): void { super.progress(done, total, ok, why); this.entries.push(this.now); this.killers.push(this.down); this.now = [] }
}
/** One set with the screen recorded. `idle`: seconds the player stands still at the start of every entry. */
async function seen(game: GameId, tier: number, seed: number, orders: Orders = {}, idle = 0, play?: (s: Screen) => Pilot): Promise<{ s: Screen; result: SetResult }> {
  const s = new Screen(game, seed), pilot = play ? play(s) : trade.pilot({ ...trade.best(tier, s.game), ...orders }, s, tier)
  let entry: unknown = null, since = 0
  s.sim.pilot = sim => {
    s.look()
    if (s.hint !== entry) { entry = s.hint; since = sim.time }
    if (sim.time - since < idle) { sim.input.fwd = sim.input.side = 0; return }
    pilot(sim)
  }
  return { s, result: await trade.run(s, tier) }
}

/** Walks in ahead of the team-mate. */
const leads = (s: Screen): Pilot => {
  const hands = new Hands(s.rng.fork())
  let entry: unknown = null, way: V3[] = []
  return sim => {
    const h = s.hint as { way?: V3[]; path?: V3[] }
    if (!h.way || !h.path) return
    if (h !== entry) { entry = h; way = [...h.way, ...h.path] }
    if (way.length && hands.go(sim, way[0].x, way[0].z, 'run', 0.3)) way.shift()
  }
}

describe('trade', () => {
  fair(trade)
  feel(trade)
  for (const game of ['cs2', 'val'] as const) {
    const plays = async (tier: number, o: Orders): Promise<SetResult[]> => {
      const out: SetResult[] = []
      for (let i = 0; i < 20; i++) out.push((await playHeadless(trade, game, tier, 1000 * tier + i * 17 + 1, { ...trade.best(tier, PROFILES[game]), ...o })).result)
      return out
    }
    /** One habit for all kinds of entry fails, and the score says so whenever the total alone would have been enough. */
    const habit = async (tier: number, o: Orders, kind: string): Promise<void> => {
      const all = await plays(tier, o)
      expect(all.filter(r => r.pass).length / all.length).toBeLessThanOrEqual(0.2)
      const enough = all.filter(r => !r.pass && r.share >= 0.7)
      expect(enough.length).toBeGreaterThan(0)
      for (const r of enough) expect(r.score).toMatch(new RegExp(`^\\d+ of 10, only \\d of \\d with ${kind} \\(\\d needed\\)$`))
      for (const r of all) if (r.pass || r.share < 0.7) expect(r.score).toMatch(/^\d+ of 10$/)
    }
    it(`trade ${game} tier 4: following straight in on two guns fails`, async () => habit(4, { guns: 'goes in anyway' }, 'two guns'))
    it(`trade ${game} tier 5: following straight in on two guns fails`, async () => habit(5, { guns: 'goes in anyway' }, 'two guns'))
    it(`trade ${game} tier 5: waiting although one of the two reloads fails`, async () => habit(5, { reload: 'keeps waiting' }, 'both reloading'))

    it(`trade ${game}: the card says what passes and names the limits`, () => {
      const card = (tier: number): string => trade.limit!(tier, PROFILES[game])!
      for (const tier of [1, 2, 3, 4, 5]) for (const rule of ['7 of 10', ['no more than 8 m', '2 to 6 m', '2 to 6 m', '2 to 6 m', '2 to 6 m'][tier - 1], `within ${[3, 2.2, 1.8, 1.6, 1.6][tier - 1]} s`]) expect(card(tier), `tier ${tier}`).toContain(rule)
      for (const tier of [1, 2, 3]) expect(card(tier), `tier ${tier}`).not.toMatch(/call|reload/)
      expect(card(4)).toContain('3 of 4 where they call two')
      expect(card(5)).toContain('3 of 4 where they call two and 2 of 3 where both reload')
      for (const tier of [4, 5]) expect(card(tier)).toContain('5 s if they called two')
      expect(card(5)).toContain('2.5 s if both reload')
    })

    it(`trade ${game}: the team-mate waits for a player who takes a breath`, async () => {
      let passed = 0
      for (let i = 0; i < 5; i++) {
        const { s, result } = await seen(game, 2, 2100 + i * 17, {}, 2)
        if (result.pass) passed++
        expect(s.whys.filter(w => w.includes('at the first shot')), `seed ${i}`).toEqual([])
        for (const e of s.entries) expect(e[0]).toMatch(/^Team-mate goes (when you move, or in|in, at the latest in)$/)
      }
      expect(passed).toBeGreaterThanOrEqual(4)
    })
    it(`trade ${game}: the team-mate does not wait for ever`, async () => {
      const { s } = await seen(game, 2, 7, {}, Infinity)
      expect(s.reps).toEqual(Array(10).fill(false))
    })

    it(`trade ${game}: whatever costs an entry was on screen first, and the reason is one sentence that agrees with it`, async () => {
      let distance = 0, late = 0, widest = 0
      const blamed = { killer: 0, second: 0 }
      const bars = new Set<string>()
      const ways: [number, Orders][] = [[1, { distance: 12 }], [2, { distance: 6 }], [2, { go: 'a second after that' }], [3, { distance: 1.8 }], [4, { distance: 1.5 }], [4, { guns: 'goes in anyway', distance: 1.8 }], [4, { guns: 'goes in anyway' }], [5, { guns: 'goes in anyway' }], [5, trade.rookie], [5, { reload: 'keeps waiting' }]]
      for (const [tier, o] of ways) for (let i = 0; i < 4; i++) {
        const { s } = await seen(game, tier, 900 * tier + i * 31, o)
        widest = Math.max(widest, s.widest)
        s.whys.forEach((why, k) => {
          const shown = s.entries[k], at = `tier ${tier}, seed ${i}, entry ${k + 1}: ${why} [${shown.join(' | ')}]`
          for (const b of ['In one line', 'Enemies see you']) if (shown.some(t => t.startsWith(b))) bars.add(b)
          if (!why) { expect(shown.some(t => t.endsWith(': too late')), at).toBe(false); return }
          expect(why.split(/\s+/).length, at).toBeLessThanOrEqual(20)
          expect(why.replace(/(killed you|killed you too|in the fight): /, '$1 '), at).not.toMatch(/[.!?:](\s|$)/)
          const m = /(\d+\.\d) m from your team-mate at the first shot; (the limit is|keep at least) (\d+) m$/.exec(why)
          if (m) {
            distance++
            if (m[2] === 'keep at least') expect(+m[1], at).toBeLessThan(+m[3]); else expect(+m[1], at).toBeGreaterThan(+m[3])
            const last = shown.filter(t => / m to your team-mate/.test(t)).at(-1)!
            // The set reads the distance at the shot itself, the screen up to a tick before.
            expect(Math.abs(parseFloat(last) - +m[1]), at).toBeLessThan(0.15)
            const now = parseFloat(last), T = tier === 1 ? [0, 8] : [2, 6]
            expect(last, at).toContain(` team-mate${now > T[1] ? ', too far' : now < T[0] ? ', too close' : ''} (${T[0] ? '2 to 6' : 'at most 8'})`)
          }
          const t = /^You killed him (\d+\.\d) s after your team-mate fell; the limit is (\d+\.\d) s$/.exec(why)
          if (t) { late++; expect(+t[1], at).toBeGreaterThan(+t[2]); expect(shown, at).toContain('Kill the one who shot them: too late') }
          if (why.includes('in one line')) expect(shown, at).toContain('In one line: too late')
          if (/^You came into view|^The enemies saw you/.test(why)) expect(shown, at).toContain('Enemies see you: too late')
          const { mate, player } = s.killers[k]
          if (/the one who shot your team-mate killed you|^He killed you too: /.test(why)) { blamed.killer++; expect(player, at).toBe(mate) }
          if (/the second (one|enemy) killed you/i.test(why)) { blamed.second++; expect(mate, at).toBeGreaterThan(0); expect(player, at).toBeGreaterThan(0); expect(player, at).not.toBe(mate) }
        })
      }
      expect(distance).toBeGreaterThan(0); expect(late).toBeGreaterThan(0)
      expect(blamed.killer).toBeGreaterThan(0); expect(blamed.second).toBeGreaterThan(0)
      expect(widest, 'characters on the top clock').toBeLessThanOrEqual(42)
      expect([...bars].sort()).toEqual(['Enemies see you', 'In one line'])
    })

    it(`trade ${game}: there is time to see the bar and step out of the line`, async () => {
      // A team-mate who does not fall, with someone at his back who does nothing about it.
      const notice: number[] = []
      for (let i = 0; i < 3; i++) notice.push(...(await seen(game, 2, 900 + i * 31, {}, 0, st => {
        const follows = trade.pilot({ ...trade.best(2, st.game), distance: 0.7, go: 'a second after that' }, st, 2)
        return sim => { for (const a of sim.actors) if (a.team === 'mate' && a.alive) a.hp = 1000; follows(sim) }
      })).s.notice)
      expect(notice.length).toBeGreaterThan(3); expect(Math.min(...notice)).toBeGreaterThan(0.5)
    })

    it(`trade ${game}: a death says what went wrong`, async () => {
      const ways: Record<string, [(sim: Sim, hands: Hands, foe: Actor) => void, RegExp]> = {
        'does not shoot': [(sim, hands, foe) => { hands.still(sim); hands.aim(sim, foe.id, hands.head(sim, foe), true) }, /: you did not shoot at him$/],
        'aims beside him': [(sim, hands, foe) => { hands.still(sim); if (hands.aim(sim, foe.id, { ...hands.head(sim, foe), y: 3 }, true) < 1 && sim.steady && sim.weapon.ready(sim.time)) hands.tap(sim) }, /: (your shot|all \d+ shots) missed$/],
        'aims at the body': [(sim, hands, foe) => { hands.still(sim); if (hands.aim(sim, foe.id, v3(foe.pos.x, 1.1, foe.pos.z), true) < 1 && sim.steady && sim.time - (sim.tele.shots.at(-1)?.t ?? 0) > 0.8) hands.tap(sim) }, /: you hit his body, not his head$/],
      }
      for (const [name, [act, right]] of Object.entries(ways)) {
        const said: string[] = []
        for (let i = 0; i < 3; i++) {
          const { s } = await seen(game, 2, 600 + i, {}, 0, st => {
            const best = trade.pilot(trade.best(2, st.game), st, 2), hands = new Hands(st.rng.fork())
            return sim => { const foe = hands.enemies(sim)[0]; if (foe) act(sim, hands, foe); else best(sim) }
          })
          said.push(...s.whys.filter(w => /^He killed you too|still in the fight/.test(w)))
        }
        expect(said.length, name).toBeGreaterThan(5)
        expect(said.filter(w => right.test(w)).length, `${name}: ${[...new Set(said)].join(' | ')}`).toBeGreaterThan(said.length * 0.7)
      }
    })

    it(`trade ${game}: the clock shows a limit only while it matters, and "they" are never the enemies`, async () => {
      let long = 0, seenAt = 0
      const { s } = await seen(game, 2, 7, {}, 0, st => {
        let from = 0, entry: unknown = null
        return sim => {
          // He stays where he is and cannot be hurt, so that an entry lasts as long as it may.
          sim.player.god = true
          if (st.hint !== entry) { entry = st.hint; from = sim.time }
          if (st.top?.label === 'Time for this site') { seenAt++; expect(sim.time - from, 'seconds into the entry').toBeGreaterThan(19.9); expect(st.top.left()).toBeLessThanOrEqual(10) }
        }
      })
      for (const e of s.entries) { if (e.includes('Time for this site')) long++; for (const t of e) expect(t).not.toMatch(/^They (see|go)|Entry| in in/) }
      expect(long).toBeGreaterThan(0); expect(seenAt).toBeGreaterThan(100)
      // Nobody sees it who plays on.
      const quick = await seen(game, 2, 7)
      expect(quick.s.entries.flat()).not.toContain('Time for this site')
      expect(quick.s.entries.every(e => e.some(t => /^\d+\.\d m to your team-mate(, too (far|close))? \(2 to 6\)$/.test(t))), 'the distance and its limits').toBe(true)
    })

    it(`trade ${game}: the results agree with the card and the crosses`, async () => {
      const limits: Record<string, string> = { 'one gun': '1.6', 'two guns': '5.0', 'both reloading': '2.5' }, found = new Set<string>()
      for (let i = 0; i < 4; i++) {
        const { result } = await seen(game, 5, 35000 + i * 26)
        for (const m of result.facts.join(' ').matchAll(/\d+ with (one gun|two guns|both reloading), typically (\d+\.\d) s after the death, limit (\d+\.\d) s/g)) { found.add(m[1]); expect(m[3], m[0]).toBe(limits[m[1]]) }
        expect(result.facts.join(' ')).not.toMatch(/typically[^,;.]*after the death\./)
      }
      expect([...found].sort()).toEqual(['both reloading', 'one gun', 'two guns'])
      const { s, result } = await seen(game, 5, 77, {}, 0, leads), early = s.whys.filter(w => w === 'You got into the fight before your team-mate did').length
      expect(early).toBeGreaterThan(0)
      expect(result.facts).toContain(`${early} times the player was in the fight before the team-mate. Each of those is a lost entry.`)
    })
  }
})
