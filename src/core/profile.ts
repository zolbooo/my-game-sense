import { Rng } from './rng'
import { clamp, lerp } from './vec'

export type GameId = 'cs2' | 'val'

export interface Rifle {
  name: string
  /** Shots per second. */
  rate: number
  mag: number
  reload: number
  damage: { head: number; body: number; legs: number }
  /** Run speed holding this rifle, m/s. */
  speed: number
  /** Standing still, first bullet: cone half-angle in degrees. */
  standSpread: number
  /** Extra half-angle in degrees at a share of run speed. 0 below the accurate-speed threshold. */
  moveSpread: (speedFrac: number) => number
  /** Extra half-angle in degrees while airborne. */
  airSpread: number
  /** Extra half-angle in degrees for the i-th bullet of a spray. */
  bloom: (i: number) => number
  /** Seconds after the last shot until the pattern has fully reset from a long spray. */
  recover: number
  /** How much of the recoil the camera shows. The bullet goes where the pattern says. */
  viewKick: number
  /** Cumulative bullet offset for shot i, degrees. yaw + is right, pitch + is up. */
  pattern: (i: number, spraySeed: number) => { yaw: number; pitch: number }
}

/** The flash of each game. In Valorant every agent's is different; this one follows KAY/O's, which is thrown and bounces. */
export interface FlashGear {
  name: string
  /** Seconds from leaving the hand to going off, for a hard and a soft throw. */
  fuse: { hard: number; soft: number }
  /** A bounce of a hard throw leaves at most this many seconds. */
  afterBounce: number
  /** Throw speeds in m/s. */
  speed: { hard: number; soft: number }
  /** Degrees above the crosshair it leaves at, by how far up or down the thrower looks. */
  lift: (pitchDeg: number, soft: boolean) => number
  /** Metres below the eye a soft throw starts. */
  low: number
  /** Share of the thrower's own speed it takes along. */
  own: number
  gravity: number
  /** Share of speed kept in a bounce. */
  bounce: number
  /** Seconds fully white, then seconds to clear, by degrees between the view and the flash, and by metres. */
  blind: (deg: number, metres: number) => { hold: number; clear: number }
  /** Seconds from the key to the throw, and from the throw to the rifle being ready again. */
  draw: number
  back: number
}

export interface GameProfile {
  id: GameId
  name: string
  /** Degrees turned per mouse count at sensitivity 1. */
  yawPerCount: number
  defaultSens: number
  /** Vertical field of view in degrees. The games fix this (or its 16:9 horizontal equivalent). */
  vfov: number
  eye: number
  crouchEye: number
  height: number
  crouchHeight: number
  /** Hull half-width used for movement. */
  radius: number
  /** Head sphere. */
  headY: number
  crouchHeadY: number
  headR: number
  walkFrac: number
  crouchFrac: number
  /**
   * source: friction plus acceleration, so the opposite key stops you much faster than letting go.
   * linear: a steady change of speed, so the opposite key gains almost nothing.
   */
  move: { kind: 'source'; accel: number; friction: number; stopSpeed: number } | { kind: 'linear'; rate: number; counter: number }
  jump: number
  gravity: number
  /** Below this fraction of rifle run speed, shots are as good as standing still. */
  accurateFrac: number
  /** Metres at which a running footstep can still be heard. */
  stepRange: number
  roundTime: number
  bombTime: number
  plantTime: number
  defuseTime: number
  /** CS2: time with a kit. Valorant: the half checkpoint. */
  defuseShort: number
  bombName: string
  flash: FlashGear
  rifle: Rifle
}

/** Interpolate a table of [x, y] rows. */
const curve = (rows: [number, number][]) => (x: number): number => {
  if (x <= rows[0][0]) return rows[0][1]
  for (let i = 1; i < rows.length; i++) if (x <= rows[i][0]) return lerp(rows[i - 1][1], rows[i][1], (x - rows[i - 1][0]) / (rows[i][0] - rows[i - 1][0]))
  return rows[rows.length - 1][1]
}

/** AK-47, cumulative [yaw right, pitch up] per shot with the view held still. Simulated once from the recoil seed in the game's files, so close but not exact. */
const AK: [number, number][] = [
  [0, 0], [0, 0.2], [0, 1.1], [0.1, 2.8], [0.2, 4.5], [-0.5, 6.1], [-0.9, 7.6], [-1.6, 8.6], [-0.7, 9.4], [1.5, 9.2],
  [2.6, 9.5], [2.0, 10.0], [2.8, 10.1], [4.1, 9.7], [4.3, 10.0], [2.3, 10.2], [1.3, 10.5], [0.5, 10.8], [-0.9, 10.8], [-2.7, 10.4],
  [-1.7, 10.4], [-2.0, 10.5], [-1.6, 10.8], [-1.1, 11.1], [-2.1, 10.9], [-2.4, 11.0], [-1.4, 11.1], [0.4, 10.9], [2.7, 10.1], [3.5, 10.0],
]
const akYaw = curve(AK.map((r, i) => [i, r[0]])), akPitch = curve(AK.map((r, i) => [i, r[1]]))

/** From the Vandal's recoil curves in the game's files, as valorant.gs lists them. */
const vandalPitch = curve([[0, 0], [1, 0.4], [2, 0.9], [7, 7.6], [8.77, 7.455], [10.49, 8.084], [12.8, 7.535], [14.87, 8.163], [17.61, 7.773], [19.82, 8.362], [22.2, 7.931]])
const vandalYaw = curve([[0, 0], [3, 0.15], [12.35, 2.0], [24, 2.0]])
/** The climb is fixed. The side is random per spray, and after six bullets each shot has a 10% chance to start a swing to the other side. */
const vandalPattern = (i: number, spraySeed: number): { yaw: number; pitch: number } => {
  const r = new Rng(spraySeed)
  let side = r.sign() as number, goal = side
  for (let k = 1; k <= i; k++) {
    if (k > 6 && side === goal && r.chance(0.1)) goal = -goal
    side += Math.max(-1 / 3, Math.min(1 / 3, goal - side))
  }
  return { yaw: vandalYaw(i) * side, pitch: vandalPitch(i) }
}

const U = 0.0254 // one Source unit in metres, by player height

export const PROFILES: Record<GameId, GameProfile> = {
  cs2: {
    id: 'cs2', name: 'CS2', yawPerCount: 0.022, defaultSens: 1.2, vfov: 73.74,
    eye: 64 * U, crouchEye: 46 * U, height: 72 * U, crouchHeight: 54 * U, radius: 16 * U,
    headY: 63 * U, crouchHeadY: 45 * U, headR: 5 * U,
    walkFrac: 0.52, crouchFrac: 0.34, move: { kind: 'source', accel: 5.5, friction: 5.2, stopSpeed: 80 * U }, jump: 301.99 * U, gravity: 800 * U,
    accurateFrac: 0.34, stepRange: 1100 * U, roundTime: 115, bombTime: 40, plantTime: 3.2, defuseTime: 10, defuseShort: 5, bombName: 'bomb',
    // Fuse, speeds, lift, gravity, bounce and total blind time are measured from recorded CS2 matches, see docs/DESIGN.md. How the
    // total splits into white and fading is only known from CS:GO.
    flash: {
      name: 'flashbang', fuse: { hard: 1.63, soft: 1.63 }, afterBounce: Infinity, speed: { hard: 675 * U, soft: 202.5 * U },
      lift: p => (10 * (90 - Math.abs(p))) / 90, low: 12 * U, own: 1.25, gravity: 320 * U, bounce: 0.45,
      blind: (d, m) => {
        const [total, white] = d <= 53 ? [5.36, 0.386] : d <= 72 ? [3.75, 0.132] : d <= 101 ? [2.14, 0.041] : [1.07, 0.084], t = total * Math.max(0, 1 - m / (3000 * U))
        return { hold: t * white, clear: t * (1 - white) }
      },
      draw: 1.1, back: 1.31,
    },
    rifle: {
      name: 'AK-47', rate: 10, mag: 30, reload: 2.47, damage: { head: 111, body: 27, legs: 27 }, speed: 215 * U,
      standSpread: 0.4, moveSpread: f => 10 * Math.max(0, Math.min(1, (f - 0.34) / 0.61)) ** (f < 0.56 ? 1 : 0.25), airSpread: 14,
      bloom: curve([[0, 0], [1, 0.15], [4, 0.6], [9, 1.0], [30, 1.1]]), recover: 0.45, viewKick: 0.5,
      pattern: i => ({ yaw: akYaw(i), pitch: akPitch(i) }),
    },
  },
  val: {
    id: 'val', name: 'Valorant', yawPerCount: 0.07, defaultSens: 0.38, vfov: 70.53,
    // Riot does not publish body sizes. These are estimates and the tutor is told not to quote them.
    eye: 1.72, crouchEye: 1.32, height: 1.96, crouchHeight: 1.55, radius: 0.35,
    headY: 1.72, crouchHeadY: 1.32, headR: 0.14,
    walkFrac: 0.6, crouchFrac: 0.33, move: { kind: 'linear', rate: 38.9, counter: 1.07 }, jump: 6.4, gravity: 18,
    accurateFrac: 0.275, stepRange: 32.5, roundTime: 100, bombTime: 45, plantTime: 4, defuseTime: 7, defuseShort: 3.5, bombName: 'spike',
    // KAY/O's timers and blind time are from patch notes 10.06 and 11.08 and the wiki. Speeds, lift and the falloff with angle are not published: estimates.
    flash: {
      name: 'flash', fuse: { hard: 1.6, soft: 1 }, afterBounce: 0.8, speed: { hard: 17, soft: 7 }, lift: (_, soft) => (soft ? 14 : 8), low: 0, own: 1, gravity: 9, bounce: 0.4,
      blind: (d, m) => { const k = (d <= 45 ? 1 : d >= 100 ? 0.05 : lerp(1, 0.05, (d - 45) / 55)) * clamp((80 - m) / 40, 0, 1); return { hold: 2.25 * k, clear: k } },
      draw: 0.8, back: 1.2,
    },
    rifle: {
      name: 'Vandal', rate: 9.75, mag: 25, reload: 2.5, damage: { head: 160, body: 40, legs: 34 }, speed: 5.4,
      standSpread: 0.25, moveSpread: f => (f <= 0.275 ? 0 : f <= 0.62 ? 3 : 6), airSpread: 10,
      bloom: curve([[0, 0], [1, 0.05], [2, 0.1], [5, 0.75], [25, 0.75]]), recover: 0.375, viewKick: 0.8, pattern: vandalPattern,
    },
  },
}

/** Seconds between beeps of the planted bomb with `left` seconds to go. The spike's steps are from its game files; CS2's even quickening is an estimate. */
export const beepGap = (p: GameProfile, left: number): number =>
  p.id === 'cs2' ? Math.max(0.15, 0.1 + 0.9 * (left / p.bombTime)) : left > 20 ? 1 : left > 10 ? 0.5 : left > 5 ? 0.25 : left > 1 ? 0.15 : 0.1

/** Radians per mouse count for a sensitivity as typed in that game. */
export const radPerCount = (p: GameProfile, sens: number): number => (p.yawPerCount * sens * Math.PI) / 180
/** The same hand movement in the other game. */
export const convertSens = (from: GameProfile, to: GameProfile, sens: number): number => (sens * from.yawPerCount) / to.yawPerCount
/** Seconds to run a distance with the rifle out. */
export const runTime = (p: GameProfile, metres: number): number => metres / p.rifle.speed
