import type { Zone } from './body'
import type { FlashRec } from './flash'
import type { V3 } from './vec'

export interface AimErr { yaw: number; pitch: number; total: number }

export interface ShotRec {
  t: number
  /** Speed as a share of rifle run speed at the moment of the shot. */
  speedFrac: number
  /** Under the profile's accurate-speed threshold and on the ground. */
  steady: boolean
  /** Position in the spray, 0 for a first bullet. */
  idx: number
  spread: number
  yaw: number
  pitch: number
  /** Where the bullet went. */
  dir: V3
  from: V3
  point: V3
  hit: { actor: number; zone: Zone; dist: number } | null
  killed: boolean
  /** Crosshair error to the nearest visible enemy's head when the shot left. Null if nobody was in view. */
  err: AimErr | null
}

/** The story of one bot, from the player's side and from its own. */
export interface ActorRec {
  id: number
  spawnT: number
  /** First moment any part of him was in the player's line of sight and on screen. */
  seenT: number | null
  headT: number | null
  /** Crosshair error to his head at seenT. */
  errAtSeen: AimErr | null
  errAtHead: AimErr | null
  distAtSeen: number | null
  /** First moment he had a line of sight to the player, inside his own field of view. */
  sawPlayerT: number | null
  firstShotAtHimT: number | null
  firstShotAtPlayerT: number | null
  firstHitT: number | null
  killedT: number | null
  killedBy: 'player' | 'mate' | 'script' | null
  killZone: Zone | null
  shotsAtPlayer: number
  hitsOnPlayer: number
}

export interface DeathRec { t: number; killer: number; speedFrac: number; err: AimErr | null; /** Enemies with a line to the player at that moment. */ exposedTo: number }

export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; crouch: number }
export interface Frame { t: number; player: Pose; speedFrac: number; actors: (Pose & { id: number; alive: boolean })[] }

export class Telemetry {
  start = 0
  shots: ShotRec[] = []
  actors = new Map<number, ActorRec>()
  deaths: DeathRec[] = []
  flashes: FlashRec[] = []
  /** 64 poses a second, for replays. Capped at about 90 s. */
  frames: Frame[] = []

  constructor(t = 0) { this.start = t }

  actor(id: number): ActorRec {
    const r = this.actors.get(id)
    if (!r) throw new Error(`no telemetry for actor ${id}`)
    return r
  }
  addFrame(f: Frame): void { this.frames.push(f); if (this.frames.length > 5760) this.frames.splice(0, 1000) }

  get hits(): number { return this.shots.filter(s => s.hit).length }
  get headshots(): number { return this.shots.filter(s => s.hit?.zone === 'head').length }
  get kills(): number { return [...this.actors.values()].filter(a => a.killedBy === 'player').length }
}

export const median = (a: number[]): number => {
  if (a.length === 0) return NaN
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
export const mean = (a: number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN)
