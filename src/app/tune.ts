import type { GameProfile } from '../core/profile'
import type { V3 } from '../core/vec'
import { dist2d, v3 } from '../core/vec'
import { box, span } from '../core/world'
import type { Stage } from '../stage/types'
import type { Settings } from './contracts'

/** Fewer counts than this is a twitch, not a full turn at any sensitivity people play on. */
const TWITCH = 300
const round = (v: number): number => Math.max(0.001, Math.round(v * 1000) / 1000)

/** The sensitivity at which this many counts are one full turn, or null when the swipe was too short to be one. */
export const fromSwipe = (counts: number, p: GameProfile): number | null => (Math.abs(counts) < TWITCH ? null : round(360 / (Math.abs(counts) * p.yawPerCount)))

/** The turn counter and the keys of the check room. */
export class Tuner {
  private counts = 0
  private measuring = false
  private note = ''
  constructor(private s: Settings, private p: GameProfile, private show: (lines: string[]) => void, private changed: () => void) { this.draw() }

  moved(counts: number): void { this.counts += counts; this.draw() }

  /** 'done' to leave, true when the key did something here. */
  key(code: string): boolean | 'done' {
    if (code === 'Enter') return 'done'
    if (code === 'BracketLeft' || code === 'BracketRight') { this.s.sens = round(this.s.sens * (code === 'BracketRight' ? 1.01 : 0.99)); this.note = ''; this.changed() }
    else if (code === 'KeyX') { this.counts = 0; this.note = '' }
    else if (code === 'KeyF') {
      if (this.measuring) {
        const sens = fromSwipe(this.counts, this.p)
        if (sens === null) this.note = 'That was too short to be a full turn. Nothing changed.'
        else { this.s.sens = sens; this.note = 'Set from your swipe. Do the same swipe again: you should end up facing the same way.'; this.changed() }
      } else this.note = ''
      this.measuring = !this.measuring; this.counts = 0
    } else return false
    this.draw()
    return true
  }

  private draw(): void {
    const deg = this.counts * this.p.yawPerCount * this.s.sens
    this.show([`${this.p.name} sensitivity ${this.s.sens}`,
      this.measuring ? 'Swipe as far as you do for one full turn in your game, then press F again' : `Turned ${Math.abs(deg).toFixed(0)}° ${deg < 0 ? 'left' : 'right'}`,
      ...(this.note ? [this.note] : []), 'X: turned back to 0. [ and ]: 1% slower or faster. F: set it from one full-turn swipe. Enter: done'])
  }
}

/** Someone each quarter turn, so a turn can be judged by eye. Two crates mark the one straight ahead. */
export async function checkRoom(s: Stage): Promise<never> {
  const { sim } = s, w = 13, spots = [v3(0, 0, -10), v3(10, 0, 0), v3(0, 0, 10), v3(-10, 0, 0)]
  s.load([span(-w, -w, w, -w - 0.5, 4), span(-w, w, w, w + 0.5, 4), span(-w - 0.5, -w, -w, w, 4), span(w, -w, w + 0.5, w, 4), box(-2, -11, 1, 1, 1, 'crate'), box(2, -11, 1, 1, 1, 'crate')], v3(), 0)
  sim.weapon.infinite = true
  const put = (pos: V3): void => { sim.spawn({ pos, look: v3(), brain: { fire: 'never' } }) }
  spots.forEach(put)
  for (;;) {
    await s.until(() => sim.actors.some(a => !a.alive), 3600)
    await s.wait(0.5)
    sim.actors = sim.actors.filter(a => a.alive)
    spots.filter(p => !sim.actors.some(a => dist2d(a.pos, p) < 0.5)).forEach(put)
  }
}
