import type { Actor } from '../core/actor'
import type { ShotRec } from '../core/telemetry'
import type { Stage } from './types'

export interface DuelEnd {
  won: boolean
  died: boolean
  /** The player's first bullet of this fight. */
  first: ShotRec | null
  /** Bullets that hit the player. */
  taken: number
  /** Why he died, see whyLost(). Empty when he lives. */
  lost: string
}

/**
 * Lets a fight play out: over when every enemy is dead, the player is dead, or `giveUp` says so. After a death there is a
 * short beat, so that it is seen. After a kill that is for fallen() to give. Nobody is taken away while alive and in view.
 */
export async function duel(s: Stage, foes: Actor[], maxSec: number, giveUp: () => boolean = () => false): Promise<DuelEnd> {
  const { sim } = s, from = sim.tele.shots.length
  await s.until(() => !sim.player.alive || foes.every(f => !f.alive) || giveUp(), maxSec)
  const died = !sim.player.alive, won = !died && foes.every(f => !f.alive)
  const taken = foes.reduce((n, f) => n + sim.tele.actor(f.id).hitsOnPlayer, 0)
  const lost = died ? whyLost(s) : ''
  if (died) await s.wait(0.7)
  return { won, died, first: sim.tele.shots[from] ?? null, taken, lost }
}

/** Seconds until a man who was shot lies on the ground, with a moment to see it. */
const FALLEN = 0.8
/** Before bodies are taken away or the place changes: waits until the last one shot has finished falling. A player who died has had his beat in duel(). */
export async function fallen(s: Stage): Promise<void> {
  const { sim } = s, last = Math.max(-FALLEN, ...sim.actors.map(a => sim.tele.actors.get(a.id)?.killedT ?? -FALLEN)), left = last + FALLEN - sim.time
  if (sim.player.alive && left > 0) await s.wait(left)
}

/** Why the player lost to whoever just killed him, in words that end the sentence of a cross. Ask at the moment of the death: a reload goes on after it. */
export function whyLost(s: Stage): string {
  const { tele, weapon } = s.sim, killer = tele.deaths[tele.deaths.length - 1].killer, him = tele.actor(killer), seen = him.seenT
  if (seen === null) return 'you never had him on your screen'
  if (weapon.reloading) return 'you were reloading'
  if (weapon.ammo === 0) return 'your magazine was empty'
  if (him.firstHitT !== null) return 'you hit his body, not his head'
  // Bullets up to the last one that hit somebody else were not for him.
  const other = tele.shots.map(x => x.hit !== null && x.hit.actor !== killer).lastIndexOf(true), shots = tele.shots.slice(other + 1).filter(x => x.t >= seen)
  if (!shots.length) return 'you did not shoot at him'
  if (!shots.some(x => x.steady)) return 'you shot while moving'
  return shots.length === 1 ? 'your shot missed' : `all ${shots.length} shots missed`
}
