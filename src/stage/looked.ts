import type { Body } from '../core/body'
import { aimError, headOf, sight } from '../core/body'
import type { Sim } from '../core/sim'
import { DEG } from '../core/vec'

/** Degrees to the side of the crosshair, and above the lamp or below the feet, within which nobody would miss a person. */
const WIDE = 15, TALL = 10
/** Metres. Close up, a person beside the crosshair is many degrees away and still plain to see. */
const BESIDE = 0.8
/** Farther to the side it takes a longer look. */
const EDGE = 25
/** Seconds of looking that settle a place: near the crosshair, and out to EDGE. */
export const NOTICE = 0.08
const SLOW = 0.3

/**
 * How well the player would notice someone standing at `b`: 1 near the crosshair, less out to EDGE, 0 not at all. Add up
 * seconds times this until NOTICE. It takes enough of them in the open, near the middle of the screen, at any height
 * from the feet to the lamp over the place. An empty place gives nothing to aim at, so this must never ask for head height.
 */
export function noticed(sim: Sim, b: Body): number {
  const p = sim.profile, eye = sim.eye(1), v = sim.viewAngles(), e = aimError(eye, v.yaw, v.pitch, headOf(b, p))
  const d = Math.max(0.01, Math.hypot(b.pos.x - eye.x, b.pos.z - eye.z)), pitch = v.pitch / DEG
  const side = Math.abs(e.yaw), near = side <= Math.max(WIDE, Math.atan2(BESIDE, d) / DEG)
  if (!near && side > EDGE) return 0
  if (pitch > Math.atan2(b.pos.y + 3 - eye.y, d) / DEG + TALL || pitch < Math.atan2(b.pos.y - eye.y, d) / DEG - TALL) return 0
  const s = sight(sim.world, eye, b, p)
  return s.head || s.share >= 0.3 ? near ? 1 : NOTICE / SLOW : 0
}

/** Seconds within which two people saw each other at the same time. Just over one step of the game, which nobody can notice. */
export const SAME = 0.012
