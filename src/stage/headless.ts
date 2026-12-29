import type { GameId } from '../core/profile'
import { PROFILES } from '../core/profile'
import { Rng } from '../core/rng'
import { Sim, TICK } from '../core/sim'
import type { V3 } from '../core/vec'
import type { Box } from '../core/world'
import type { BombView, Moment, Orders, SetDef, SetResult, Stage } from './types'

/** Runs sets as fast as the machine allows, with a pilot in the player's seat. No browser. */
export class HeadlessStage implements Stage {
  readonly sim: Sim
  readonly game
  readonly rng: Rng
  hint: Record<string, unknown> = {}
  moments: Moment[] = []
  reps: boolean[] = []
  whys: string[] = []
  bombView: BombView | null = null

  constructor(game: GameId, seed: number) {
    this.game = PROFILES[game]
    this.rng = new Rng(seed)
    this.sim = new Sim(this.game, this.rng.int(1, 1e9))
  }
  load(boxes: Box[], pos: V3, yaw: number): void { this.hint = {}; this.bombView = null; this.sim.reset(boxes, pos, yaw) }
  async until(done: () => boolean, maxSec: number): Promise<boolean> {
    const end = this.sim.time + maxSec - TICK / 2
    while (this.sim.time < end) { if (done()) return true; this.sim.step() }
    return done()
  }
  async wait(sec: number): Promise<void> { await this.until(() => false, sec) }
  progress(_done: number, _total: number, ok: boolean | null, why = ''): void { if (ok !== null) { this.reps.push(ok); this.whys.push(why) } }
  moment(label: string, truth: string, actor: number | null = null): void {
    this.moments = [...this.moments.slice(-5), makeMoment(this.sim, label, truth, actor, this.moments.length)]
  }
  bomb(b: BombView | null): void { this.bombView = b }
  tips: string[] = []
  tip(say: string | null, last = '', count = ''): void { if (say) this.tips.push([count, say, last].filter(Boolean).join(' | ')) }
}

export const makeMoment = (sim: Sim, label: string, truth: string, actor: number | null, n: number): Moment => ({
  id: `m${n + 1}`, label, truth, t: sim.time, actor, boxes: sim.world.boxes, frames: sim.tele.frames.filter(f => f.t > sim.time - 2),
})

export async function playHeadless(def: SetDef, game: GameId, tier: number, seed: number, orders?: Orders): Promise<{ result: SetResult; stage: HeadlessStage; seconds: number }> {
  const stage = new HeadlessStage(game, seed)
  stage.sim.pilot = def.pilot(orders ?? def.best(tier, stage.game), stage, tier)
  const result = await def.run(stage, tier)
  return { result, stage, seconds: stage.sim.time }
}
