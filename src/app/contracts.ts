import type { GameId, GameProfile } from '../core/profile'
import type { Sim, SimEvent } from '../core/sim'
import type { Box } from '../core/world'
import type { LevelChange } from '../shared/gradebook'
import type { ToolCall, ViewFrom } from '../shared/protocol'
import type { BombView, Clock, Moment, PlaceMark } from '../stage/types'

export interface Settings {
  game: GameId
  /** As typed in that game. */
  sens: number
  volume: number
  crosshair: { color: string; size: number; gap: number; thickness: number; dot: boolean }
  /** Ms added before bots notice someone moving. */
  netDelay: number
}
export const DEFAULTS: Settings = { game: 'cs2', sens: 1.2, volume: 0.7, crosshair: { color: '#7dff9a', size: 5, gap: 3, thickness: 2, dot: false }, netDelay: 50 }

/** The picture: src/render/view.ts. */
export interface ViewApi {
  setProfile(p: GameProfile): void
  /** Replace the level geometry. Called for every rep, so it must be cheap: pool or merge, no leaks. */
  setWorld(boxes: Box[]): void
  /** Draw the live game at sim.alpha: first person, bots, gun, tracers, impacts, bomb. */
  draw(sim: Sim, dt: number): void
  /** Draw a remembered instant, from the player's eyes, the bot's eyes, or above. `t` in seconds before the moment (0 = the moment itself). */
  drawMoment(m: Moment, view: ViewFrom, back: number, dt: number): void
  /** Visual effects from the sim: muzzle flash, tracer, hit, death. */
  event(e: SimEvent, sim: Sim): void
  bomb(b: BombView | null): void
  /** Posts and floor rings, see Stage.places. */
  places?(list: readonly PlaceMark[] | null): void
  resize(): void
}

/** src/audio/sound.ts. All sound is synthesised. */
export interface SoundApi {
  /** Call from a click. */
  unlock(): void
  setVolume(v: number): void
  setProfile(p: GameProfile): void
  event(e: SimEvent, sim: Sim): void
  /** Once a frame: listener position, bomb beeps, the ringing ears of a blind player. */
  update(sim: Sim, bomb: BombView | null): void
  /** Mute the world while a menu, a result or a question is up. */
  duck(on: boolean): void
  ui(kind: 'good' | 'bad' | 'level' | 'click'): void
}

export interface Hud {
  /** Where marks on top of the game go, so that they hide with the rest, and the column for messages under the crosshair. */
  readonly el?: HTMLElement
  readonly below?: HTMLElement
  /** Null hides it. `throwing` is true from the key until the rifle is back in the hands. */
  set(h: { ammo: number; mag: number; reloading: boolean; hp: number; flashes?: number; throwing?: boolean } | null): void
  /** `why` is a few words on the last mark, see Stage.progress. Show them with that mark near the crosshair, but below it, long enough to be read. */
  progress(done: number, total: number, marks: (boolean | null)[], why?: string): void
  /** Claude's line before a set. Null clears it. */
  cue(text: string | null): void
  /** Small line about the tutor: thinking, off and why, or nothing. */
  tutor(state: 'off' | 'idle' | 'thinking', note?: string): void
  /** Being hit: angle in radians relative to where the player looks, 0 ahead, positive to the right. */
  hurt(angle: number): void
  hitmarker(kind: 'body' | 'head' | 'kill'): void
  /** One line on how the last duel was lost. */
  recap(text: string | null): void
  crosshair(c: Settings['crosshair'] | null): void
  /** A running time limit, see Stage.clock. Call it every frame while one runs. */
  clock?(c: Clock | null): void
  /** Tutorials (src/lessons), see Stage.tip and Stage.meter. */
  tip?(say: string | null, last?: string, count?: string, ok?: boolean, lesson?: boolean): void
  meter?(speed: { now: number; accurate: number } | null): void
}

export interface ResultView { title: string; score: string; pass: boolean | null; facts: string[]; changes: LevelChange[]; /** The ASCII map, when a level changed. */ map: string | null; next: string; /** The same set can be played once more. */ again?: boolean }

/** Cards and menus: src/ui/ui.ts. Every promise resolves on one action. */
export interface UiApi {
  readonly hud: Hud
  /** The one question of the first screen. `resume` is true when there is saved progress. */
  welcome(o: { resume: boolean; map: string | null }): Promise<'train' | 'range' | 'settings'>
  settings(s: Settings): Promise<Settings>
  /** Card before a set. Resolves on click, with the click still active so pointer lock can be requested. False on Esc, which is called `leave`, or "Menu". `learn` names a tutorial that can be played first. */
  ready(o: { title: string; brief: string; count: string; leave?: string; learn?: string }): Promise<boolean | 'learn'>
  /** Card after a set. Next is one click or Space away. 'chat' when the player pressed Enter to write to the tutor, 'menu' on Esc. */
  result(r: ResultView): Promise<'next' | 'again' | 'chat' | 'menu'>
  /** One question over a frozen moment. Null when skipped. */
  question(o: { text: string }): Promise<string | null>
  /** A line of free text: a message to the tutor, or advice for the rookie. Null when cancelled. */
  write(o: { title: string; placeholder: string }): Promise<string | null>
  /** What Claude wrote back, the skill map, or a save to copy. */
  reply(text: string): Promise<void>
  /** Paused. `load` carries pasted save text. */
  pause(o: { map: string; save: string; detail: string }): Promise<{ do: 'resume' | 'settings' | 'range' | 'leave' } | { do: 'load'; text: string }>
  /** Shown while Tab is held. Null hides it. */
  map(text: string | null): void
  /** A short notice, for example that raw mouse input is not available. */
  toast(text: string): void
}

/** The line to the tutor: src/net/link.ts. Never throws, never blocks play. */
export interface LinkApi {
  /** A function is asked again after a lost connection, so that a new tutor reads how things are then. */
  open(brief: string | (() => string)): void
  close(): void
  tell(text: string): void
  readonly on: boolean
  /** True in a copy that is not on its own computer: no tutor will ever answer, so the page does not speak of one. */
  readonly never?: boolean
  /** The page carries out a tool and answers with text for Claude. Throw an Error to refuse; its message goes to Claude. */
  onCall: (c: ToolCall) => Promise<string>
  onState: (s: 'off' | 'idle' | 'thinking', note?: string) => void
  onSay: (text: string) => void
}
