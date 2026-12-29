import type { SimEvent } from '../core/sim'

/** Seconds a call stays up. */
const STAYS = 2.6

/** What a team-mate or the round calls out, as a line of text at the end of a column. The sound alone is only a radio click. */
export class Caption {
  private el = document.createElement('div')
  private from = 0
  constructor(parent: HTMLElement) {
    this.el.dataset.caption = ''; this.el.hidden = true
    this.el.style.cssText = 'margin-top:auto;padding:6px 14px;background:rgba(21,23,26,.8);color:#f4f1e8;font-size:1.19em;font-weight:600;line-height:1.35;text-align:center'
    parent.append(this.el)
  }
  event(e: SimEvent, now: number): void {
    if (e.type !== 'cue' || e.name !== 'voice' || !e.text) return
    this.el.textContent = `“${e.text}”`; this.el.hidden = false; this.from = now
  }
  /** Every frame, with the time in the game, so that a pause holds the line. */
  draw(now: number | null): void { if (now === null || now < this.from || now > this.from + STAYS) this.el.hidden = true }
}
