import type { Sim } from '../core/sim'
import type { V3 } from '../core/vec'
import { DEG, dist2d, wrap, yawTo } from '../core/vec'
import type { PlaceMark } from '../stage/types'

/** Degrees from the crosshair beyond which a place is off the screen, or too close to its edge to be noticed. */
const OFF = 42
/** Degrees between two arrows. Closer together they run into each other. */
const APART = 20

/** Where arrows go: red to every place that can see the player from outside the screen, and one orange one to the nearest place still to check when none is on the screen. */
export function pointers(list: readonly PlaceMark[], from: V3, yaw: number): { state: PlaceMark['state']; a: number }[] {
  const all = list.map(p => ({ state: p.state, a: wrap(yaw - yawTo(from, p.at)), far: dist2d(from, p.at) })), off = all.filter(p => Math.abs(p.a) > OFF * DEG)
  // Where to go next only when nothing on the screen says so.
  const next = all.some(p => p.state !== 'seen' && Math.abs(p.a) <= OFF * DEG) ? [] : off.filter(p => p.state === 'open').sort((x, y) => x.far - y.far).slice(0, 1)
  const out: typeof all = []
  for (const p of [...off.filter(p => p.state === 'sees'), ...next]) if (out.every(o => Math.abs(wrap(o.a - p.a)) >= APART * DEG)) out.push(p)
  return out
}

/** Arrows round the crosshair. */
export class Arrows {
  private box = document.createElement('div')
  private pool: HTMLElement[] = []
  constructor(parent: HTMLElement) {
    this.box.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none'
    this.box.dataset.arrows = ''
    parent.append(this.box)
  }
  draw(list: readonly PlaceMark[] | null, sim: Sim): void {
    const at = pointers(list ?? [], sim.player.pos, sim.viewAngles().yaw)
    while (this.pool.length < at.length) {
      const e = document.createElement('i')
      e.style.cssText = 'position:absolute;left:-18px;top:-12px;width:36px;height:24px;clip-path:polygon(50% 0,100% 100%,50% 72%,0 100%);filter:drop-shadow(0 0 2px #000)'
      this.box.append(e); this.pool.push(e)
    }
    this.pool.forEach((e, i) => { e.hidden = i >= at.length; e.style.display = e.hidden ? 'none' : ''; if (!e.hidden) { e.style.background = at[i].state === 'sees' ? '#ff2a2a' : '#ffae1f'; e.style.transform = `rotate(${at[i].a}rad) translateY(-120px) scale(${at[i].state === 'sees' ? 1 : 0.65})` } })
  }
}
