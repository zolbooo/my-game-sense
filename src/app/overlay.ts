import type { Clock } from '../stage/types'
import { h } from '../ui/dom'
import type { Hud } from './contracts'

const CSS = `
.gs .gs-clock { left: 50%; transform: translateX(-50%); width: max-content; min-width: 15em; white-space: nowrap; text-align: center; font-weight: 600; top: 3.2em; }
/* Above the crosshair and its ring of arrows: what is under it is the enemy. */
.gs .gs-clock.gs-near { min-width: 9em; top: auto; bottom: calc(50% + 138px); font-size: .92em; }
.gs-clock div { height: .45em; margin-bottom: .2em; background: rgba(241, 240, 234, .22); }
.gs-meter { height: .45em; background: rgba(15, 17, 18, .66); }
.gs-clock i, .gs-meter i { display: block; height: 100%; background: var(--chalk); }
.gs-clock.gs-low i { background: #ff8a6a; }
/* During a set under the marks and the clock. A tutorial has more to say, and keeps to the floor at the side: what it points at is in the middle or in the air. */
.gs .gs-tip { left: 50%; transform: translateX(-50%); top: 7.6em; width: max-content; max-width: 90vw; }
/* The tutor's line makes room for it. */
.gs-hud:has(.gs-tip:not(.gs-lesson, [hidden])) .gs-cue { top: 8em; }
.gs .gs-tip.gs-lesson { left: 1.8em; transform: none; top: auto; bottom: 6em; width: max(34vw, 25em); padding: .8em 1.2em; }
.gs-tip p { font-size: 1.2em; }
.gs-tip .gs-last { font-weight: 600; padding-top: .4em; }
.gs-meter { left: 50%; top: calc(50% + 3.4em); width: 11em; margin-left: -5.5em; }
.gs-meter i.gs-fast { background: #ff8a6a; }
.gs-meter s { position: absolute; top: -.3em; width: 2px; height: 1.05em; background: var(--chalk); }`

/** Time limits, tutorial text and the speed bar, for a Hud that does not draw them itself. `el` is the Hud's own element, so they hide with it. */
export function complete(hud: Hud, el: HTMLElement): void {
  if (hud.clock && hud.tip && hud.meter) return
  document.head.append(h('style', {}, CSS))
  if (!hud.clock) {
    const make = (near: boolean): (c: Clock | null) => void => {
      const text = h('span'), bar = h('i'), box = h('div', { class: `gs-clock gs-tape ${near ? 'gs-near' : ''}`, role: 'timer' }, text, h('div', {}, bar))
      box.hidden = true; el.append(box)
      return c => {
        const left = c ? c.left() : 0
        box.hidden = !c || (near && !(c.on ? c.on() : left < c.of))
        if (!c || box.hidden) return
        const f = Math.max(0, Math.min(1, left / c.of))
        text.textContent = left <= 0 ? `${c.label}: too late` : `${c.label} ${left.toFixed(1)} s`
        bar.style.width = `${f * 100}%`
        box.classList.toggle('gs-low', f <= 0.3)
      }
    }
    const top = make(false), near = make(true)
    hud.clock = c => { if (!c) { top(null); near(null) } else if (c.near) near(c); else top(c) }
  }
  if (!hud.tip) {
    const box = h('div', { class: 'gs-tip gs-tape', role: 'status' })
    box.hidden = true; el.append(box)
    hud.tip = (say, last, count, ok, lesson) => {
      box.hidden = say === null; box.classList.toggle('gs-lesson', !!lesson)
      box.replaceChildren(...[count ? h('span', { class: 'gs-of' }, count) : null, say ? h('p', {}, say) : null, last ? h('p', { class: 'gs-last' }, `${ok === false ? '✕' : '✓'} ${last}`) : null].filter(e => e !== null))
    }
  }
  if (!hud.meter) {
    const bar = h('i'), line = h('s'), box = h('div', { class: 'gs-meter' }, bar, line)
    box.hidden = true; el.append(box)
    hud.meter = m => {
      box.hidden = !m
      if (!m) return
      bar.style.width = `${m.now * 100}%`; line.style.left = `${m.accurate * 100}%`
      bar.classList.toggle('gs-fast', m.now > m.accurate)
    }
  }
}
