import { expect, it } from 'vitest'
import { PROFILES } from '../src/core/profile'
import { SETS } from '../src/skills'
import { finalRound } from '../src/skills/clutch'

// People came to play. What does not fit in this many words is too complicated to be graded on.
const WORDS = 70
for (const d of [...Object.values(SETS), finalRound]) it(`${d.title}: the card is short enough to read`, () => {
  for (const game of Object.values(PROFILES)) for (const tier of [1, 2, 3, 4, 5]) {
    const card = `${d.brief} ${d.limit?.(tier, game) ?? ''}`.trim()
    expect(card.split(/\s+/).length, `${game.id} tier ${tier}: ${card}`).toBeLessThanOrEqual(WORDS)
  }
})
