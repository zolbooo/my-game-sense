import { expect, it } from 'vitest'
import type { GameId } from '../src/core/profile'
import { playHeadless } from '../src/stage/headless'
import type { Orders, SetDef } from '../src/stage/types'

const rate = async (def: SetDef, game: GameId, tier: number, n: number, orders?: Orders): Promise<{ pass: number; seconds: number; layouts: Set<string> }> => {
  let pass = 0, seconds = 0
  const layouts = new Set<string>()
  for (let i = 0; i < n; i++) { const r = await playHeadless(def, game, tier, 1000 * tier + i * 17 + 1, orders); if (r.result.pass) pass++; seconds += r.seconds; layouts.add(r.result.layout) }
  return { pass: pass / n, seconds: seconds / n, layouts }
}

/** The promise in docs/DESIGN.md: right play passes, lazy play and the rookie do not, and a set is short. */
export function fair(def: SetDef, n = 20): void {
  for (const game of ['cs2', 'val'] as const) {
    for (const tier of [1, 2, 3, 4, 5]) {
      it(`${def.skill} ${game} tier ${tier}: right play passes`, async () => {
        const r = await rate(def, game, tier, n)
        expect(r.pass, 'pass rate of correct play').toBeGreaterThanOrEqual(0.8)
        expect(r.seconds, 'length in seconds').toBeLessThan(100)
        expect(r.layouts.size, 'layout families').toBeGreaterThanOrEqual(2)
      })
    }
    for (const [name, orders] of [...Object.entries(def.lazy), ['the rookie', def.rookie] as const]) {
      it(`${def.skill} ${game}: ${name} fails`, async () => {
        for (const tier of [2, 3, 4, 5]) expect((await rate(def, game, tier, n, orders)).pass, `tier ${tier}`).toBeLessThanOrEqual(0.2)
      })
    }
  }
}
