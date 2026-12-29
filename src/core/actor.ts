import type { Body } from './body'
import type { Blind } from './flash'
import { makeBody } from './body'
import type { V3 } from './vec'

export type Team = 'enemy' | 'mate'
export type Gait = 'run' | 'walk' | 'crouch'

export interface Waypoint {
  x: number
  z: number
  gait?: Gait
  /** Seconds to stand here after arriving. */
  wait?: number
  /** Where to look after arriving, and while walking the next leg if `strafe` is set on it. */
  look?: V3
  /** Keep facing `look` of the previous waypoint instead of facing the way he walks. */
  strafe?: boolean
}

export interface Brain {
  /** When it may shoot. */
  fire: 'never' | 'sight'
  /** Median ms from a clear sight of a target to starting to aim at it. Log-normal, never under 200. */
  react: number
  sigma: number
  /** Aim error after a flick: this many degrees plus 8% of the flick. */
  error: number
  /** How long its first turn onto a target takes: 1 is the usual time, less is quicker. */
  flick: number
  /** Seconds its picture of the target is old. Strafing beats it because of this. */
  lag: number
  /** Share of the recoil it pulls down. */
  control: number
  /** Chance that it aims at the head rather than the chest. */
  headBias: number
  /** Half-angle in degrees in which it notices anything. */
  fov: number
  /** Turning speed when not fighting, degrees per second. */
  turn: number
  /** Stop walking the path once it has a target. */
  stopToShoot: boolean
  /** Turn toward steps and shots it can hear. */
  hears: boolean
  /** Seconds a flash must fly in his view before he turns away from it. */
  dodge: number
  /** Shoot at the player only, at team-mates only, or at anyone. */
  targets: 'player' | 'mates' | 'all'
}

const MEDIAN = [700, 650, 540, 450, 370, 310]
/** Bots by level, 0 to 5. Level 5 is about as sharp as a good human holding an angle. */
export const brainFor = (level: number, over: Partial<Brain> = {}): Brain => {
  const l = Math.max(0, Math.min(5, Math.round(level)))
  return {
    fire: 'sight', react: MEDIAN[l], sigma: 0.18, error: 1.1 - l * 0.15, flick: 1, lag: 0.13 - l * 0.014, control: 0.6 + l * 0.06, headBias: 0.12 + l * 0.09,
    fov: 50, turn: 360, stopToShoot: true, hears: false, dodge: 0.75 - l * 0.06, targets: 'all', ...over,
  }
}
export const BRAIN: Brain = brainFor(3)

export interface BotSpec {
  pos: V3
  yaw?: number
  /** Overrides yaw: face this point. */
  look?: V3
  team?: Team
  hp?: number
  crouch?: boolean
  brain?: Partial<Brain>
  path?: Waypoint[]
  /** Seconds before it starts its path. */
  delay?: number
  name?: string
  /** Not drawn and not hit until `actor.hidden = false`. */
  hidden?: boolean
}

export interface Target {
  id: number
  since: number
  lost: number
  /** Seconds from first sight to starting the flick. */
  react: number
  head: boolean
  /** Current aim movement: from, to, start and end time. Null before the flick. */
  flick: { y0: number; p0: number; y1: number; p1: number; t0: number; t1: number } | null
}

export interface Actor extends Body {
  id: number
  name: string
  team: Team
  hp: number
  alive: boolean
  hidden: boolean
  brain: Brain
  path: Waypoint[]
  leg: number
  waitUntil: number
  look: V3 | null
  wantCrouch: boolean
  /** Moves at this gait right now. */
  gait: Gait
  /** Metres since the last footstep. */
  stride: number
  target: Target | null
  nextShot: number
  /** Bullets in the current burst. */
  burst: number
  shots: number
  held: boolean
  blind: Blind | null
  /** Turned away from a flash until then, facing this way. */
  away: { until: number; yaw: number } | null
}

export const makeActor = (id: number, s: BotSpec, now: number): Actor => {
  const b = makeBody(s.pos, s.look ? Math.atan2(-(s.look.x - s.pos.x), -(s.look.z - s.pos.z)) : s.yaw ?? 0)
  b.crouch = s.crouch ? 1 : 0
  return {
    ...b, id, name: s.name ?? `bot${id}`, team: s.team ?? 'enemy', hp: s.hp ?? 100, alive: true, hidden: s.hidden ?? false,
    brain: { ...BRAIN, ...s.brain }, path: s.path ?? [], leg: 0, waitUntil: now + (s.delay ?? 0), look: s.look ?? null,
    wantCrouch: s.crouch ?? false, gait: 'run', stride: 0, target: null, nextShot: 0, burst: 0, shots: 0, held: false, blind: null, away: null,
  }
}
