import type { Settings } from '../app/contracts'
import type { GameId, GameProfile } from '../core/profile'
import { convertSens, PROFILES } from '../core/profile'
import type { Crosshair } from './crosshair'
import { drawCrosshair } from './crosshair'
import { h } from './dom'
import type { NumberField } from './form'
import { choice, numberField, slider, toggle } from './form'

const KEY = 'gamesense.dpi'
/** Mouse DPI never changes how the game plays, it only turns counts into centimetres, so it stays here and out of Settings. */
export const dpi = {
  get(): number { try { const n = Number(localStorage.getItem(KEY)); return n >= 50 && n <= 64000 ? n : 800 } catch { return 800 } },
  set(n: number): void { try { localStorage.setItem(KEY, String(n)) } catch { /* Storage is blocked: it is asked again next time. */ } },
}

const round = (v: number): number => Math.max(0.001, Math.round(v * 1000) / 1000)
const other = (g: GameId): GameProfile => PROFILES[g === 'cs2' ? 'val' : 'cs2']
/** Centimetres of mouse movement for one full turn. */
const fullTurn = (p: GameProfile, sens: number, dots: number): number => (360 / (p.yawPerCount * sens * dots)) * 2.54
const cm = (v: number): string => `${v.toFixed(v < 100 ? 1 : 0)} cm`

export interface Feel { nodes: HTMLElement[]; first: NumberField; /** False, with the bad field focused, when something typed is not a number. */ ok(): boolean; /** Centimetres for a full turn, or null. */ turn(): number | null }

/** Game, sensitivity and DPI. Writes into `s`; `change` runs after every edit. `first`: nothing is saved yet, so a number that was typed belongs to whichever game is picked after it. */
export function feel(s: Settings, change: () => void, first = false): Feel {
  let typed = false
  const edit = (): void => { if (sens.value !== null) s.sens = sens.value; change() }
  const sens = numberField('Sensitivity', s.sens, 0.001, 100, () => { typed = first; edit() }), dots = numberField('Mouse DPI', dpi.get(), 50, 64000, edit)
  const game = choice('Game', Object.values(PROFILES).map(p => [p.id, p.name] as const), s.game, g => {
    if (!typed) s.sens = round(convertSens(PROFILES[s.game], PROFILES[g], s.sens))
    s.game = g
    if (!typed) sens.set(s.sens)
    change()
  })
  return {
    nodes: [game, sens.el, dots.el], first: sens,
    ok() {
      const bad = [sens, dots].find(f => f.value === null)
      if (bad) bad.focus()
      else dpi.set(dots.value!)
      return !bad
    },
    turn: () => (sens.value === null || dots.value === null ? null : fullTurn(PROFILES[s.game], sens.value, dots.value)),
  }
}

/** The hand movement as a measured length, and the number for the other game. Redraw with `tell`. */
export function measure(s: Settings): { el: HTMLElement; tell(turn: number | null): void } {
  const size = h('span', { class: 'gs-size' }), line = h('div', { class: 'gs-dim' }, h('i'), size, h('i')), text = h('p')
  return {
    el: h('div', { class: 'gs-measure', role: 'status' }, line, text),
    tell(turn) {
      line.hidden = turn === null
      if (turn === null) { text.textContent = 'Fill in both numbers to see the distance.'; return }
      size.textContent = cm(turn)
      line.style.width = `${Math.max(34, Math.min(100, turn))}%`
      const o = other(s.game)
      text.textContent = `of mouse movement for one full turn. The same feel in ${o.name} is ${round(convertSens(PROFILES[s.game], o, s.sens))}.`
    },
  }
}

const COLORS = [['#7dff9a', 'Green'], ['#f1f0ea', 'White'], ['#6fe3ff', 'Cyan'], ['#ffe45c', 'Yellow'], ['#ff8ad8', 'Pink']] as const
/** Wall colours of the game, light to dark, to judge the crosshair against. */
const WALLS = ['#c9c8c2', '#85868a', '#2b2d31']

function preview(): { el: HTMLElement; tell(c: Crosshair): void } {
  const el = h('canvas', { class: 'gs-preview', role: 'img', 'aria-label': 'Crosshair preview on a light, a grey and a dark wall' })
  let c: Crosshair | null = null
  const paint = (): void => {
    const k = devicePixelRatio || 1, w = Math.round(el.clientWidth * k), t = Math.round(el.clientHeight * k)
    if (!c || !w || !t) return
    el.width = w; el.height = t
    // Each crosshair is drawn on its own, because drawing one clears what is under it.
    const own = document.createElement('canvas'), g = el.getContext('2d')!
    own.width = Math.ceil(w / WALLS.length); own.height = t
    drawCrosshair(own.getContext('2d')!, own.width >> 1, t >> 1, c, k)
    WALLS.forEach((wall, i) => { const x = i * own.width; g.fillStyle = wall; g.fillRect(x, 0, own.width, t); g.drawImage(own, x, 0) })
  }
  new ResizeObserver(paint).observe(el)
  return { el, tell(next) { c = next; paint() } }
}

/** The whole settings form. Writes into `s`. */
export function form(s: Settings): { left: HTMLElement; right: HTMLElement; feel: Feel } {
  const m = measure(s), p = preview(), c = s.crosshair
  const f = feel(s, () => m.tell(f.turn()))
  const set = <K extends keyof Crosshair>(k: K) => (v: Crosshair[K]): void => { c[k] = v; p.tell(c) }
  m.tell(f.turn()); p.tell(c)
  const colors: (readonly [string, string])[] = COLORS.some(([v]) => v === c.color) ? [...COLORS] : [...COLORS, [c.color, 'Your own']]
  return {
    feel: f,
    left: h('div', { class: 'gs-form' }, ...f.nodes, m.el,
      slider('Volume', Math.round(s.volume * 100), 0, 100, 5, '%', v => { s.volume = v / 100 }),
      slider('Net delay', s.netDelay, 0, 150, 10, ' ms', v => { s.netDelay = v }, 'Bots notice you this much later while you move, as people do online.')),
    right: h('div', { class: 'gs-form' }, h('h2', {}, 'Crosshair'), p.el,
      choice('Colour', colors, c.color, set('color'), (v, name) => { const dab = h('i'); dab.style.background = v; name.prepend(dab) }),
      slider('Length', c.size, 0, 20, 1, ' px', set('size')), slider('Gap', c.gap, 0, 15, 1, ' px', set('gap')), slider('Thickness', c.thickness, 1, 6, 1, ' px', set('thickness')),
      toggle('Centre dot', c.dot, set('dot'))),
  }
}
