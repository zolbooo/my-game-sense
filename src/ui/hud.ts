import type { Hud } from '../app/contracts'
import type { Crosshair } from './crosshair'
import { CrosshairLayer } from './crosshair'
import { calm, CROSS_MARK, draw, h, TICK_MARK } from './dom'

const arms = (from: number, to: number): string => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([x, y]) => `M${x * from} ${y * from}L${x * to} ${y * to}`).join('')
const caps = (at: number, r: number): string => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([x, y]) => `M${x * at - y * r} ${y * at + x * r}L${x * at + y * r} ${y * at - x * r}`).join('')
/** The three hits differ in shape, not only in colour. */
const HITS = { body: arms(5, 9.5), head: arms(5, 14), kill: arms(5, 14) + caps(14, 4.5) }
const R = 92, WIDE = 0.34
const ARC = `M${-Math.sin(WIDE) * R} ${-Math.cos(WIDE) * R}A${R} ${R} 0 0 1 ${Math.sin(WIDE) * R} ${-Math.cos(WIDE) * R}L${Math.sin(WIDE * 0.8) * (R - 11)} ${-Math.cos(WIDE * 0.8) * (R - 11)}A${R - 11} ${R - 11} 0 0 0 ${-Math.sin(WIDE * 0.8) * (R - 11)} ${-Math.cos(WIDE * 0.8) * (R - 11)}Z`

export class HudLayer implements Hud {
  readonly el: HTMLElement
  readonly below: HTMLElement
  private cross: CrosshairLayer
  private ammo = h('span', { class: 'gs-num' })
  private mag = h('span', { class: 'gs-of' })
  private hp = h('span', { class: 'gs-num' })
  private gun = h('div', { class: 'gs-gun gs-tape' }, this.ammo, this.mag)
  private flash = h('div', { class: 'gs-flash gs-tape' })
  private life = h('div', { class: 'gs-life gs-tape' }, h('span', { class: 'gs-of' }, 'Health'), this.hp)
  private reps = h('div', { class: 'gs-reps gs-tape', role: 'img' })
  private cueLine = h('p', { class: 'gs-cue gs-tape', role: 'status' })
  private tutorLine = h('p', { class: 'gs-tutor gs-tape', role: 'status' })
  private recapLine = h('p', { class: 'gs-recap gs-tape', role: 'status' })
  private whyLine = h('p', { class: 'gs-why gs-tape', role: 'status' })
  private roomLines = h('div', { class: 'gs-room gs-tape' })
  private hits = h('div', { class: 'gs-hit' })
  private hurts = h('div', { class: 'gs-hurts' })
  private was = ''

  constructor(box: HTMLElement) {
    this.cross = new CrosshairLayer(box)
    this.below = h('div', { class: 'gs-below' }, this.recapLine, this.whyLine)
    this.el = h('div', { class: 'gs-hud' }, this.reps, this.cueLine, this.tutorLine, this.below, this.roomLines, this.flash, this.gun, this.life, this.hurts, this.hits, this.cross.el)
    for (const e of [this.reps, this.cueLine, this.tutorLine, this.recapLine, this.whyLine, this.roomLines, this.flash, this.gun, this.life]) e.hidden = true
  }

  set(s: Parameters<Hud['set']>[0]): void {
    // Called every frame, so only touch the page when a number changed.
    const now = s ? `${s.ammo}/${s.mag}/${s.reloading}/${Math.ceil(s.hp)}/${s.flashes}/${s.throwing}` : ''
    if (now === this.was) return
    this.was = now
    this.gun.hidden = this.life.hidden = !s
    this.flash.hidden = !s?.flashes
    if (!s) return
    const busy = s.throwing ? 'Throwing' : s.reloading ? 'Reloading' : ''
    this.ammo.textContent = busy || String(s.ammo)
    this.ammo.classList.toggle('gs-word', !!busy)
    this.mag.textContent = busy ? '' : `of ${s.mag}`
    if (s.flashes) this.flash.replaceChildren(h('b', {}, `${s.flashes} ${s.flashes > 1 ? 'flashes' : 'flash'}`), h('span', { class: 'gs-of' }, 'G hard, F soft'))
    this.hp.textContent = String(Math.max(0, Math.ceil(s.hp)))
  }

  progress(done: number, total: number, marks: (boolean | null)[], why?: string): void {
    this.reps.hidden = total <= 0
    this.reps.setAttribute('aria-label', `${done} of ${total}, ${marks.filter(m => m === true).length} counted`)
    this.reps.replaceChildren(...Array.from({ length: Math.max(0, total) }, (_, i) => {
      const m = i < done ? marks[i] ?? null : undefined
      return h('i', { class: m === undefined ? (i === done ? 'gs-now' : 'gs-todo') : m === null ? 'gs-done' : m ? 'gs-ok' : 'gs-no' }, typeof m === 'boolean' && draw(12, { d: m ? TICK_MARK : CROSS_MARK }))
    }))
    this.because(marks[done - 1] === false ? CROSS_MARK : TICK_MARK, done > 0 ? why : undefined)
  }

  private because(mark: string, why?: string): void {
    const e = this.whyLine
    for (const a of e.getAnimations()) a.cancel()
    e.hidden = !why
    if (!why) return
    e.replaceChildren(draw(12, { d: mark }), why)
    // Long enough to read it: a quarter of a second a word.
    const ms = Math.min(5000, Math.max(2000, 700 + 250 * why.split(/\s+/).length))
    e.animate([{ opacity: 1 }, { opacity: 1, offset: 1 - 200 / ms }, { opacity: 0 }], ms).onfinish = () => { e.hidden = true }
  }

  /** Readout of the sensitivity room: what the last turn measured, and the keys. Null outside it. */
  room(lines: string[] | null): void {
    this.roomLines.hidden = !lines
    this.roomLines.replaceChildren(...(lines ?? []).map(t => h('p', {}, t)))
  }

  cue(text: string | null): void { this.line(this.cueLine, text) }
  recap(text: string | null): void { this.line(this.recapLine, text) }
  tutor(state: 'off' | 'idle' | 'thinking', note = ''): void {
    this.tutorLine.classList.toggle('gs-off', state === 'off')
    this.line(this.tutorLine, state === 'thinking' ? note || 'Tutor is thinking' : state === 'off' ? `Tutor is off${note ? `. ${note}` : ''}` : note)
  }
  private line(e: HTMLElement, text: string | null): void { e.hidden = !text; e.textContent = text ?? '' }

  hurt(angle: number): void {
    const s = draw(2 * R + 8, { d: ARC })
    s.style.transform = `rotate(${angle}rad)`
    this.hurts.append(s)
    if (this.hurts.childElementCount > 4) this.hurts.firstElementChild!.remove()
    s.animate([{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], 1000).onfinish = () => s.remove()
  }

  hitmarker(kind: 'body' | 'head' | 'kill'): void {
    const s = draw(44, { d: HITS[kind], class: 'gs-under' }, { d: HITS[kind], class: kind === 'body' ? '' : 'gs-mark' })
    this.hits.replaceChildren(s)
    const move = kind === 'body' || calm() ? {} : { transform: 'scale(1.25)' }
    s.animate([{ opacity: 1, ...move }, { opacity: 1, transform: 'none', offset: 0.35 }, { opacity: 0, transform: 'none' }], kind === 'kill' ? 420 : 260).onfinish = () => s.remove()
  }

  crosshair(c: Crosshair | null): void { this.cross.set(c) }
}
