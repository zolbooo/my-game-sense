import type { GameProfile } from '../core/profile'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import type { Frame } from '../core/telemetry'
import type { V3 } from '../core/vec'
import type { Box } from '../core/world'
import type { SkillId } from '../shared/skills'

/** Thrown out of every stage promise when the player leaves a set. Do not catch it. */
export class Aborted extends Error { constructor() { super('set aborted'); this.name = 'Aborted' } }

/** A point in a set worth looking at again. Frozen world plus the two seconds before it. */
export interface Moment {
  id: string
  /** What happened, as the player saw it. */
  label: string
  /** Measured facts, for Claude only. */
  truth: string
  t: number
  boxes: Box[]
  frames: Frame[]
  /** The bot this is about, for the enemy's view. */
  actor: number | null
}

/** The planted bomb or spike, for drawing and sound. */
export interface BombView { pos: V3; /** Seconds until it goes off. */ left: number; /** 0..1, or null when nobody is on it. */ defuse: number | null }

/**
 * What a set may use. The browser and the headless test runner both implement it, so a set must not touch the DOM,
 * Date, Math.random or timers. Use `rng` for chance and `sim.time` for time.
 */
export interface Stage {
  readonly sim: Sim
  readonly game: GameProfile
  readonly rng: Rng
  /** Set by the set, read by its pilot: what a player would know from looking and listening. Cleared by load(). */
  hint: Record<string, unknown>
  /** New map, no bots, player placed, telemetry cleared. Fast enough to call for every rep. */
  load(boxes: Box[], pos: V3, yaw: number): void
  /** Run live until `done` is true or time runs out. True if `done` came first. */
  until(done: () => boolean, maxSec: number): Promise<boolean>
  wait(sec: number): Promise<void>
  /** Rep counter on the HUD. `ok` is the last rep's result. `why` is required for a cross: one plain sentence on what the player did wrong, shown at once. It must make sense to someone who has not read how the set is scored. With a tick it says what this rep lacks of the other things a pass needs, and only then is there one. It throws when the set ends early: do not catch that. */
  progress(done: number, total: number, ok: boolean | null, why?: string): void
  /** Remember this instant. Keep it to the few that say most; the last 6 are kept. */
  moment(label: string, truth: string, actor?: number | null): void
  bomb(b: BombView | null): void
  /**
   * Every time limit the player can fail on must be on screen while it runs, and in `SetDef.limit` before the set.
   * `left` is asked every frame, so it may stand still. `near` puts a small bar above the crosshair, for limits under about 2 s;
   * it shows only once it has started to run down. One of each kind can run together. Null takes both away.
   */
  clock?(c: Clock | null): void
  /**
   * Every place the player has to check, whenever one changes: a post and a floor ring in the state's colour. Null takes them away.
   * What counts as looked at is `noticed` in src/stage/looked.ts.
   */
  places?(list: readonly PlaceMark[] | null): void
  /** In a lesson: one instruction, and what the last try did. In a set: one line under the clock for what decides right now and is not a time, such as a distance or a count. Null clears it. */
  tip?(say: string | null, last?: string, count?: string): void
  /** Lessons only. The speed bar under the crosshair: current share of run speed, and where shots become accurate. */
  meter?(on: boolean): void
}

/** `near` clocks show only while `on` is true. Without `on`: from when they start to run down. */
export interface Clock { label: string; /** Seconds left. */ left: () => number; /** Seconds in all. */ of: number; near?: boolean; on?: () => boolean }

/** open: not looked at yet. sees: not looked at, and someone standing there would see the player now. seen: looked at, or whoever stood there is dead. */
export interface PlaceMark { at: V3; state: 'open' | 'sees' | 'seen' }

export interface SetResult {
  pass: boolean
  /** Shown to the player: "16 of 20". */
  score: string
  /** 0..1, how much of the set was done right. The diagnostic places levels with it. */
  share: number
  /** Names the layout family, not the seed. Two passes on one layout count once. */
  layout: string
  /** Measurements for Claude, most telling first. Plain facts with units. No advice, no praise, no blame. The player reads why he got his crosses instead. */
  facts: string[]
  /** For the player, from a set that gives no crosses: what went wrong, in five lines at most. */
  say?: string[]
  /** Other skills this set happened to measure, each 0..1. */
  also?: Partial<Record<SkillId, number>>
}

/** Steers sim.player: sets sim.input, calls sim.look and sim.trigger. Called before each tick. */
export type Pilot = (sim: Sim) => void

export type OrderSpec = { about: string } & ({ options: readonly string[] } | { min: number; max: number })
export type Orders = Record<string, string | number>

export interface SetDef {
  skill: SkillId
  /** Shown before the set. Neutral: it must not say what is being measured. */
  title: string
  /** One sentence on what to do. Rules of the set, never technique. */
  brief: string
  /** The time limits of the set, in plain words, shown before it starts. One that hardly ever decides may be left to its clock. Null when there is none at that tier. */
  limit?(tier: number, game: GameProfile): string | null
  /** For Claude: what it measures and what a pass takes, and what the usual failures look like in the facts. */
  about: string
  /** What changes from tier to tier, one line each, tiers 1 to 5. */
  tiers: readonly [string, string, string, string, string]
  run(s: Stage, tier: number): Promise<SetResult>
  /** What the rookie can be told. Each choice changes what he does, and wrong ones really cost him. */
  orders: Record<string, OrderSpec>
  /** Orders that play this set correctly. */
  best(tier: number, game: GameProfile): Orders
  /** A common beginner's orders, wrong in one or two ways. Must usually fail. */
  rookie: Orders
  /** Ways to game the measure without the skill. Each must usually fail from tier 2 up. */
  lazy: Record<string, Orders>
  pilot(o: Orders, s: Stage, tier: number): Pilot
}
