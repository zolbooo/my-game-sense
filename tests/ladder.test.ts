import { expect, it, vi } from 'vitest'
import type { GameId } from '../src/core/profile'
import { SETS } from '../src/skills'
import { playHeadless } from '../src/stage/headless'
import { KINDS, withHands } from './hands'

vi.setConfig({ testTimeout: 120_000 })
const N = 12

// tests/fair.ts plays with steady hands. The lower tiers are for people who do not have them yet: whoever plays the right way has to get through.
for (const def of Object.values(SETS)) for (const game of ['cs2', 'val'] as GameId[]) {
  const rate = async (hand: readonly [number, number], tier: number): Promise<number> => {
    let pass = 0
    for (let i = 0; i < N; i++) if ((await withHands(hand, () => playHeadless(def, game, tier, 3000 * tier + i * 19 + 7))).result.pass) pass++
    return pass / N
  }
  it(`${def.title} ${game}: tiers 1 and 2 can be passed without perfect aim`, async () => {
    expect(await rate(KINDS.ordinary, 1), 'ordinary hands at tier 1').toBeGreaterThanOrEqual(0.8)
    expect(await rate(KINDS.ordinary, 2), 'ordinary hands at tier 2').toBeGreaterThanOrEqual(0.6)
    expect(await rate(KINDS.shaky, 1), 'shaky hands at tier 1').toBeGreaterThanOrEqual(0.5)
  })
}
