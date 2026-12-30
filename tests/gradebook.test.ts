import { describe, expect, it } from 'vitest'
import { Rng } from '../src/core/rng'
import type { SetOutcome } from '../src/shared/gradebook'
import { Gradebook } from '../src/shared/gradebook'
import { ASK_GAP, Planner } from '../src/shared/planner'
import { SKILL_IDS } from '../src/shared/skills'

const DAY = 86_400_000
const book = (level = 0): Gradebook => { const g = new Gradebook(); g.s.phase = 'training'; for (const id of SKILL_IDS) g.s.skills[id].level = level; return g }
const o = (over: Partial<SetOutcome> = {}): SetOutcome => ({ skill: 'peek', tier: 1, layout: 'a', pass: true, share: 1, ...over })

describe('gradebook', () => {
  it('needs two layouts for a raise', () => {
    const g = book()
    g.record([o()], 0); g.record([o()], 0); expect(g.level('peek')).toBe(0)
    expect(g.record([o({ layout: 'b' })], 0)).toEqual([{ skill: 'peek', from: 0, to: 1 }])
  })
  it('jumps straight to the tier that was shown twice', () => {
    const g = book()
    g.record([o({ tier: 4 })], 0); g.record([o({ tier: 3, layout: 'b' })], 0); expect(g.level('peek')).toBe(3)
    g.record([o({ tier: 4, layout: 'c' })], 0); expect(g.level('peek')).toBe(4)
  })
  it('does not raise on cued passes alone; another skill in between clears the cue', () => {
    const g = book()
    g.cued('peek'); g.record([o()], 0); g.record([o({ layout: 'b' })], 0); expect(g.level('peek')).toBe(0)
    g.record([o({ skill: 'sound' })], 0); g.record([o({ layout: 'c' })], 0); expect(g.level('peek')).toBe(1)
  })
  it('needs a teach-back for 5, in either order', () => {
    const g = book(4)
    g.record([o({ tier: 5 })], 0); g.record([o({ tier: 5, layout: 'b' })], 0); expect(g.level('peek')).toBe(4)
    expect(g.teachback('peek', true)).toHaveLength(1); expect(g.level('peek')).toBe(5)
    g.teachback('stop', true); g.record([o({ skill: 'stop', tier: 5 })], 0); g.record([o({ skill: 'stop', tier: 5, layout: 'b' })], 0); expect(g.level('stop')).toBe(5)
    expect(() => book(3).teachback('peek', true)).toThrow()
  })
  it('drops a level only when a failed review is failed again', () => {
    const g = book(3), r = o({ tier: 3, pass: false, review: true })
    g.record([r], 0); expect(g.level('peek')).toBe(3); expect(g.due(0)[0]).toBe('peek')
    g.record([r], 0); expect(g.level('peek')).toBe(2)
    const h = book(3); h.record([r], 0); h.record([{ ...r, pass: true }], 0); h.record([r], 0); expect(h.level('peek')).toBe(3)
  })
  it('spaces reviews over days', () => {
    const g = book(3); for (const id of SKILL_IDS) g.s.skills[id].playedAt = 0
    g.record([o({ tier: 3, review: true })], 1000)
    expect(g.due(1000 + DAY * 0.9)).not.toContain('peek'); expect(g.due(1000 + DAY)).toContain('peek')
    g.record([o({ tier: 3, review: true })], 1000 + DAY); expect(g.due(1000 + DAY * 3)).not.toContain('peek'); expect(g.due(1000 + DAY * 4)).toContain('peek')
  })
  it('places at 3 at most and leaves untested skills unknown', () => {
    const g = new Gradebook(); g.place({ peek: 1, stop: 0.3 }); g.endDiagnostic()
    expect(g.level('peek')).toBe(3); expect(g.level('stop')).toBe(1); expect(g.s.skills.sound.level).toBeNull(); expect(g.map()).toContain('?/5')
  })
  it('the first set of a skill that nothing has measured sets its level', () => {
    const first = (over: Partial<SetOutcome>): number | null => {
      const g = book(3); g.s.skills.peek.level = null
      const changes = g.record([o({ tier: 2, ...over })], 0), { level } = g.s.skills.peek
      expect(changes).toEqual([{ skill: 'peek', from: null, to: level }])
      return level
    }
    expect(first({})).toBe(2)
    expect([0.7, 0.5, 0.49, 0].map(share => first({ pass: false, share }))).toEqual([1, 1, 0, 0])
    // The tutor may have planned another tier. One set shows no more than its own tier, and never more than 2.
    expect([first({ tier: 1 }), first({ tier: 1, pass: false, share: 0.6 }), first({ tier: 3 })]).toEqual([1, 0, 2])
  })
  it('after its first set a skill needs two passes again, and a first pass with a cue does not count', () => {
    const g = book(3); g.s.skills.peek.level = g.s.skills.stop.level = null
    g.cued('stop'); g.record([o({ skill: 'stop', tier: 2, pass: false, share: 0.6 })], 0); expect(g.s.skills.stop.level).toBe(1)
    g.cued('peek'); g.record([o({ tier: 2 })], 0); expect(g.s.skills.peek.level).toBeNull(); expect(g.missing('peek')).toBe('one set without a cue, which measures it')
    g.record([o({ skill: 'sound', tier: 3 })], 0); expect(g.missing('peek')).toBe('one set, which measures it')
    g.record([o({ tier: 2 })], 0); expect(g.level('peek')).toBe(2)
    g.record([o({ tier: 3 })], 0); g.record([o({ tier: 3 })], 0); expect(g.level('peek')).toBe(2)
    g.record([o({ tier: 3, layout: 'b' })], 0); expect(g.level('peek')).toBe(3)
  })
  it('an older save with a pass held for a skill without a level loads, and the next set measures it', () => {
    const g = book(3); Object.assign(g.s.skills.flash, { level: null, held: [{ layout: 'a', tier: 1, unprompted: true }], misses: 0 })
    const h = Gradebook.load(g.save()); expect(h.s).toEqual(g.s)
    h.record([o({ skill: 'flash', tier: 2, layout: 'b' })], 0); expect(h.level('flash')).toBe(2)
  })
  it('sends a failed final back to training', () => {
    const g = book(4); g.startFinal()
    for (const id of SKILL_IDS) g.record([o({ skill: id, tier: 4, pass: id !== 'trade' })], 0)
    expect(g.finishFinal(true)).toBe(false); expect(g.s.phase).toBe('training'); expect(g.level('trade')).toBe(3)
  })
  it('goes on with the tutor after the final, and opens the course again when a level is lost', () => {
    const g = book(4), p = new Planner(g, new Rng(1)), r = o({ tier: 4, pass: false, review: true })
    g.s.phase = 'done'
    expect(g.coaching).toBe(true); expect(p.askBlocked()).toBeNull(); expect(p.cueBlocked()).toBeNull()
    g.record([r], 0); expect(g.s.phase).toBe('done')
    g.record([r], 0); expect(g.level('peek')).toBe(3); expect(g.s.phase).toBe('training')
    for (const phase of ['diagnostic', 'final'] as const) { g.s.phase = phase; expect(g.coaching).toBe(false); expect(p.askBlocked()).toMatch(/No questions/); expect(p.cueBlocked()).toMatch(/No cues/) }
  })
  it('survives save and load, and rejects junk', () => {
    const g = book(2); g.record([o({ tier: 3 })], 5); g.note('peek', 'hugging the wall is safer – always')
    expect(Gradebook.load(g.save()).s).toEqual(g.s)
    expect(() => Gradebook.load('hello')).toThrow(); expect(() => Gradebook.load('state:AAAA')).toThrow()
  })
})

describe('planner', () => {
  it('always has a set, mixes skills, and brings everyone to 4 in a reasonable number of sets', () => {
    for (const rate of [0.5, 0.7, 0.9]) {
      let sets = 0
      for (let seed = 0; seed < 40; seed++) {
        const g = book(), rng = new Rng(seed), p = new Planner(g, rng), seen = new Set<string>()
        let n = 0, run = 0, last = '', longest = 0
        while (!g.readyForFinal() && n < 1000) {
          const s = p.next(n * 45_000); n++; seen.add(s.skill)
          run = s.skill === last ? run + 1 : 1; last = s.skill; longest = Math.max(longest, run)
          g.record([o({ skill: s.skill, tier: s.tier, layout: `l${n}`, pass: rng.chance(rate), review: s.review })], n * 45_000)
        }
        expect(seen.size).toBe(SKILL_IDS.length); expect(longest).toBe(2)
        sets += n
      }
      // On average: how long it takes one player is mostly luck.
      expect(sets / 40).toBeLessThan({ 0.5: 560, 0.7: 240, 0.9: 160 }[rate]!)
    }
  })
  it('plays the first set of a skill without a level at tier 2, unless Claude names another', () => {
    const g = book(3), p = new Planner(g, new Rng(1)); g.s.skills.flash.level = null
    expect(p.next(0)).toEqual({ skill: 'flash', tier: 2, review: false, by: 'planner' })
    p.nudge.flash = 1; expect(p.tierFor('flash')).toBe(3); p.nudge.flash = 0
    expect(p.request('flash', 1, 1)[0].tier).toBe(1)
    expect(p.request('flash', undefined, 3)).toEqual(Array(3).fill({ skill: 'flash', tier: 2, review: false, by: 'claude' }))
    expect([p.next(0), p.next(0), p.next(0)].map(s => s.skill)).toEqual(['flash', 'flash', 'flash'])
  })
  it('lets Claude plan within one tier, and limits questions', () => {
    const g = book(2), p = new Planner(g, new Rng(1))
    expect(p.request('sound', 5, 9)).toEqual(Array(3).fill({ skill: 'sound', tier: 4, review: false, by: 'claude' }))
    expect(p.next(0).skill).toBe('sound')
    expect(p.askBlocked()).toBeNull(); p.asked(); expect(p.askBlocked()).toMatch(/Too soon/)
    for (let i = 0; i < ASK_GAP; i++) g.record([o({ pass: false })], 0)
    expect(p.askBlocked()).toBeNull()
  })
})
