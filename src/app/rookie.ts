import type { GameId } from '../core/profile'
import { TICK } from '../core/sim'
import { HeadlessStage } from '../stage/headless'
import type { Orders, SetDef } from '../stage/types'

/** Ms of work before the page gets a turn. */
const SLICE = 5
export const ROOKIE_TIER = 3, GAMES = 3

const turn = (): Promise<void> => new Promise(r => setTimeout(r, 0))

/** Plays without a screen in short slices, so the game on screen keeps its frame rate. */
class SlicedStage extends HeadlessStage {
  private since = performance.now()
  override async until(done: () => boolean, maxSec: number): Promise<boolean> {
    const end = this.sim.time + maxSec - TICK / 2
    while (this.sim.time < end) {
      if (done()) return true
      this.sim.step()
      if (performance.now() - this.since > SLICE) { await turn(); this.since = performance.now() }
    }
    return done()
  }
}

/** The rookie plays the set with these orders. Returns each game's score. */
export async function rookieGames(def: SetDef, game: GameId, orders: Orders, seed: number): Promise<{ pass: boolean; score: string }[]> {
  const out: { pass: boolean; score: string }[] = []
  for (let i = 0; i < GAMES; i++) {
    const s = new SlicedStage(game, seed + i * 101)
    s.sim.pilot = def.pilot(orders, s, ROOKIE_TIER)
    const r = await def.run(s, ROOKIE_TIER)
    out.push({ pass: r.pass, score: r.score })
  }
  return out
}
