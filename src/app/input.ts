import type { Input as Keys } from '../core/sim'
import { radPerCount } from '../core/profile'
import type { BrowserStage } from './stage'

/** After Esc, Chrome refuses the mouse for about 1250 ms. */
const COOLDOWN = 1250, RETRY = 250

/** What the held keys ask for. Opposite keys cancel out. */
export function held(keys: ReadonlySet<string>): Keys {
  const k = (...codes: string[]): boolean => codes.some(c => keys.has(c))
  return {
    fwd: +k('KeyW') - +k('KeyS'), side: +k('KeyD') - +k('KeyA'), walk: k('ShiftLeft', 'ShiftRight'),
    crouch: k('ControlLeft', 'KeyC'), jump: k('Space'), use: k('KeyE'),
  }
}

/** What to do about a refused pointer lock. Browsers word the message differently, but the names are the same. */
export const refusal = (name: string): 'no raw input' | 'wait' | 'give up' =>
  name === 'NotSupportedError' ? 'no raw input' : name === 'WrongDocumentError' ? 'give up' : 'wait'

export interface InputHooks {
  sens(): number
  /** Return true when the key was used for something other than playing. */
  key(code: string, down: boolean): boolean
  /** Counts of every move, after it has turned the player. */
  moved?(counts: number): void
  lost(): void
  toast(text: string): void
}

/** Keyboard and mouse while playing. Look and shots reach the sim when the event arrives, not at the next tick. */
export class Input {
  private keys = new Set<string>()
  private raw = true
  private told = false
  private skip = false
  private asking = false
  /** Letting go of the mouse takes the browser a moment. Asking again before that would be undone by it. */
  private leaving: Promise<void> | null = null

  constructor(private canvas: HTMLElement, private stage: BrowserStage, private on: InputHooks) {
    addEventListener('keydown', e => this.press(e))
    addEventListener('keyup', e => { this.keys.delete(e.code); this.steer(); on.key(e.code, false) })
    addEventListener('blur', () => { this.keys.clear(); this.rest(); on.key('Tab', false) })
    addEventListener('contextmenu', e => e.preventDefault())
    // Only pointermove: mousemove repeats the same counts.
    document.addEventListener('pointermove', e => this.move(e))
    document.addEventListener('mousedown', e => { if (this.locked && this.mine && e.button === 0) stage.sim.trigger(true) })
    document.addEventListener('mouseup', e => { if (e.button === 0 && this.mine) stage.sim.trigger(false) })
    document.addEventListener('pointerlockchange', () => { if (!this.locked) { this.rest(); on.key('Tab', false); on.lost() } })
  }

  get locked(): boolean { return !this.leaving && document.pointerLockElement === this.canvas }
  /** The player is in control, not a pilot. */
  private get mine(): boolean { return this.stage.running && !this.stage.sim.pilot }

  private press(e: KeyboardEvent): void {
    if (e.repeat) { if (this.locked) e.preventDefault(); return }
    if (this.on.key(e.code, true)) { e.preventDefault(); return }
    // Also while a card is up: who holds W when the set starts wants to run. macOS keeps the release of a key pressed with Cmd to itself.
    if (!e.metaKey) this.keys.add(e.code)
    if (!this.locked) return
    e.preventDefault()
    this.steer()
    if (!this.mine) return
    if (e.code === 'KeyR') this.stage.sim.reload()
    if (e.code === 'KeyG' || e.code === 'KeyF') this.stage.sim.throwFlash(e.code === 'KeyF')
  }
  /** Once a frame, and at once when a key changes. */
  steer(): void { if (this.mine) this.stage.sim.input = held(this.keys) }
  private move(e: PointerEvent): void {
    if (!this.locked) return
    // The first move after locking can carry the distance from where the cursor was.
    if (this.skip) { this.skip = false; return }
    if (!this.mine) return
    const r = radPerCount(this.stage.game, this.on.sens())
    this.stage.sim.look(-e.movementX * r, -e.movementY * r)
    this.on.moved?.(e.movementX)
  }
  private rest(): void {
    if (this.stage.sim.pilot) return
    this.stage.sim.input = held(new Set()); this.stage.sim.trigger(false)
  }

  /** Call from a click or a key press. Keeps asking for a little longer than the browser refuses after Esc. */
  async lock(): Promise<boolean> {
    if (this.leaving) await this.leaving
    if (this.locked) return true
    if (this.asking) return false
    this.asking = true
    try {
      const end = performance.now() + COOLDOWN + 2 * RETRY
      while (performance.now() < end) {
        try {
          await this.request()
          this.skip = true
          if (!this.raw && !this.told) { this.told = true; this.on.toast('This browser gives no raw mouse input. If your system speeds up the mouse, the game does too.') }
          return true
        } catch (e) {
          const why = refusal((e as DOMException).name)
          if (why === 'give up') return false
          if (why === 'no raw input' && this.raw) this.raw = false
          else await new Promise(r => setTimeout(r, RETRY))
        }
      }
      return false
    } finally { this.asking = false }
  }
  /** Older browsers return nothing and answer with an event. They do not know the wish for raw input either. */
  private request(): Promise<void> {
    const p = this.canvas.requestPointerLock(this.raw ? { unadjustedMovement: true } : undefined) as Promise<void> | undefined
    if (!p) this.raw = false
    return p ?? new Promise((ok, no) => {
      const stop = new AbortController(), once = { signal: stop.signal }
      document.addEventListener('pointerlockchange', () => { stop.abort(); ok() }, once)
      document.addEventListener('pointerlockerror', () => { stop.abort(); no(new DOMException('', 'NotAllowedError')) }, once)
    })
  }
  release(): void {
    if (!this.locked) return
    this.leaving = new Promise(r => document.addEventListener('pointerlockchange', () => { this.leaving = null; r() }, { once: true }))
    document.exitPointerLock()
  }
}
