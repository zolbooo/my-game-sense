import { expect, it } from 'vitest'
import { PROFILES } from '../src/core/profile'
import { SETS } from '../src/skills'
import { finalRound } from '../src/skills/clutch'
import { playHeadless } from '../src/stage/headless'

// People came to play. What does not fit in this many words is too complicated to be graded on.
const WORDS = 70
for (const d of [...Object.values(SETS), finalRound]) it(`${d.title}: the card is short enough to read`, () => {
  for (const game of Object.values(PROFILES)) for (const tier of [1, 2, 3, 4, 5]) {
    const card = `${d.brief} ${d.limit?.(tier, game) ?? ''}`.trim()
    expect(card.split(/\s+/).length, `${game.id} tier ${tier}: ${card}`).toBeLessThanOrEqual(WORDS)
  }
})

// The tutor looks for these words in the report.
for (const d of Object.values(SETS)) {
  const left = new Set([...d.about.matchAll(/shows as "([^"]+)"|"([^"]+)" means/g)].map(m => (m[1] ?? m[2]).toLowerCase()))
  if (left.size) it(`${d.title}: the report has the words that the description quotes`, async () => {
    for (const seed of [1, 2]) for (const game of ['cs2', 'val'] as const) for (const tier of [2, 4, 5]) for (const o of [d.rookie, ...Object.values(d.lazy)]) {
      if (!left.size) return
      const facts = (await playHeadless(d, game, tier, 100 * tier + seed, o)).result.facts.join(' ').toLowerCase()
      for (const q of left) if (facts.includes(q)) left.delete(q)
    }
    expect([...left]).toEqual([])
  }, 60_000)
}
