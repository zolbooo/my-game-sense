import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow-condensed/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import './ui.css'
import type { ResultView, Settings, UiApi } from '../app/contracts'
import type { LevelChange } from '../shared/gradebook'
import { LEVELS, SKILLS } from '../shared/skills'
import { action, chart, CROSS_MARK, draw, h, TICK_MARK } from './dom'
import { HudLayer } from './hud'
import { feel, form, measure } from './settings'

/** After Esc, Chrome refuses the mouse for about 1.3 s. */
const RELOCK = 1350
/** A click or key meant for the game must not close a screen that has only just come up. */
const ARM = 500

interface Spec {
  body: Node[]
  /** What each key does, by its name in lower case. */
  keys?: Record<string, () => void>
  /** A click anywhere that is not on a control. */
  click?: () => void
  focus?: () => void
  arm?: number
  stop?: () => void
}
interface Open { el: HTMLElement; keys: Record<string, () => void>; armed: boolean; stop(): void }
type PauseChoice = Awaited<ReturnType<UiApi['pause']>>

const paras = (text: string): HTMLElement[] => text.split(/\n{2,}/).map(t => h('p', {}, t))
/** Level 0 comes without its word: "unaware" would be a verdict on someone who has just lost his first set of a skill. */
const moved = (c: LevelChange): string => `${SKILLS[c.skill].name}: level ${c.from === null ? '' : `${c.from} to `}${c.to}${c.to ? `, ${LEVELS[c.to]}` : ''}`

/** The first half is the notice Riot asks for, word for word. */
const LEGAL = "Game Sense isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc. Counter-Strike is a trademark of Valve, which doesn't endorse the game either. "

export class Ui implements UiApi {
  readonly hud: HudLayer
  /** False in a copy that never has a tutor. */
  tutor = true
  private box = h('div', { class: 'gs' })
  private sheet = h('div', { class: 'gs-sheet', role: 'dialog', 'aria-label': 'Skill map' })
  private note = h('p', { class: 'gs-toast gs-tape', role: 'status' })
  private open: Open | null = null
  private noteTimer = 0
  private freedAt = -1e9
  /** Keys pressed since the screen opened. A key still held from the game is not meant for it. */
  private pressed = new Set<string>()

  constructor(root: HTMLElement) {
    this.hud = new HudLayer(this.box)
    this.sheet.hidden = this.note.hidden = true
    this.box.append(this.hud.el, this.sheet, this.note)
    root.append(this.box)
    window.addEventListener('keydown', e => this.key(e), true)
    document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) this.freedAt = performance.now() })
  }

  /** Closes whatever is open. */
  private clear(): void {
    const o = this.open
    if (!o) return
    this.open = null
    o.stop(); o.el.remove()
    delete this.box.dataset.open
  }

  private show<T>(name: string, make: (done: (v: T) => void) => Spec): Promise<T> {
    this.clear(); this.map(null)
    return new Promise(resolve => {
      const el = h('section', { class: `gs-screen gs-${name}`, role: 'dialog', 'aria-modal': 'true', tabindex: '-1' })
      const s = make(v => { if (this.open !== me) return; this.clear(); resolve(v) })
      el.append(...s.body)
      const title = el.querySelector('h1')
      if (title) { title.id = 'gs-title'; el.setAttribute('aria-labelledby', title.id) }
      if (s.click) {
        el.classList.add('gs-any')
        el.addEventListener('click', e => { if (!(e.target as Element).closest('button, input, textarea, label, pre') && !getSelection()?.toString()) s.click!() })
      }
      const arm = (): void => { me.armed = true; el.inert = false; (s.focus ?? (() => el.focus({ preventScroll: true })))() }
      const timer = window.setTimeout(arm, s.arm ?? 0)
      const me: Open = { el, keys: s.keys ?? {}, armed: false, stop() { clearTimeout(timer); s.stop?.() } }
      el.inert = true
      this.open = me; this.pressed.clear(); this.box.dataset.open = name
      this.box.insertBefore(el, this.sheet)
      if (!s.arm) { clearTimeout(timer); arm() }
    })
  }

  private key(e: KeyboardEvent): void {
    const o = this.open
    if (!o) return
    if (e.repeat && !this.pressed.has(e.code)) { e.preventDefault(); e.stopPropagation(); return }
    this.pressed.add(e.code)
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
    const at = e.target instanceof Element ? e.target : null, name = e.key === ' ' ? 'space' : e.key.toLowerCase()
    const field = at?.closest('input, textarea')
    // What is typed into a field is not a command for the game either.
    if (field) e.stopPropagation()
    if (field && name !== 'escape' && (name !== 'enter' || e.shiftKey || field.matches('.gs-code'))) return
    // A button in focus answers to Space and Enter by itself.
    if (at?.closest('button, a') && (name === 'space' || name === 'enter')) { e.stopPropagation(); return }
    const run = o.keys[name] ?? o.keys[e.code.replace(/^Key/, '').toLowerCase()]
    if (!run) return
    e.preventDefault(); e.stopPropagation()
    if (o.armed && !e.repeat) run()
  }

  welcome(o: { resume: boolean; map: string | null }): Promise<'train' | 'range' | 'settings'> {
    return this.show('welcome', done => ({
      body: [
        h('div', { class: 'gs-main-col' },
          h('h1', {}, 'Game Sense'), h('p', { class: 'gs-lead' }, 'Warm up on the range, or train?'),
          h('div', { class: 'gs-doors' },
            h('div', {}, action('Train', 'Space', () => done('train'), true), h('p', {}, o.resume ? 'Short sets, one after another. Carries on from your saved levels.' : 'Short sets of fights, each with one goal. The first five find your levels.')),
            h('div', {}, action('Range', 'R', () => done('range')), h('p', {}, 'Bots to shoot, without levels. There, 1 starts the tutorial on counter-strafing and 2 the one on flashes.'))),
          h('div', { class: 'gs-row' }, action('Settings', 'S', () => done('settings')), !this.tutor && h('a', { class: 'gs-act', href: 'https://github.com/zolbooo/my-game-sense' }, 'Run it on your own computer, with a Claude tutor'))),
        ...(o.map ? [chart(o.map)] : []),
        h('p', { class: 'gs-legal' }, LEGAL, import.meta.env.PROD && h('a', { href: 'licenses.txt' }, 'Licences of the parts used here')),
      ],
      keys: { space: () => done('train'), enter: () => done('train'), r: () => done('range'), s: () => done('settings') },
    }))
  }

  /** Something this device or browser lacks. Without `go` there is no way on. */
  notice(title: string, text: string, go?: string): Promise<void> {
    return this.show<void>('notice', done => ({
      body: [h('div', { class: 'gs-main-col' }, h('h1', {}, title), h('p', { class: 'gs-lead' }, text), !!go && h('div', { class: 'gs-row' }, action(go, '', () => done())))],
    }))
  }

  /** First visit, before anything else. `room` is true when the player wants to check the numbers by turning. */
  sensitivity(from: Settings): Promise<{ settings: Settings; room: boolean }> {
    return this.show('sens', done => {
      const s = structuredClone(from), m = measure(s), f = feel(s, () => m.tell(f.turn()), true)
      const go = (room: boolean) => (): void => { if (f.ok()) done({ settings: s, room }) }
      m.tell(f.turn())
      return {
        body: [h('div', { class: 'gs-main-col' },
          h('h1', {}, 'Game Sense'), h('p', { class: 'gs-lead' }, 'A shooter that trains aim and game sense for CS2 and Valorant. You need a mouse and a keyboard.'),
          h('h2', {}, 'Set your sensitivity'), h('p', {}, 'Type the numbers you play with. They come from the game’s settings and from your mouse software.'),
          h('div', { class: 'gs-form' }, ...f.nodes), m.el,
          h('div', { class: 'gs-row' }, action('Save', 'Enter', go(false), true), action('Check it in a room', '', go(true))),
          h('p', { class: 'gs-note' }, 'DPI is only used for the distance. If you do not know your sensitivity, the room can set it from one swipe of the mouse.'))],
        keys: { enter: go(false) },
        focus: () => f.first.focus(),
      }
    })
  }

  settings(from: Settings): Promise<Settings> {
    return this.show('settings', done => {
      const s = structuredClone(from), f = form(s), save = (): void => { if (f.feel.ok()) done(s) }
      return {
        body: [h('h1', {}, 'Settings'), h('div', { class: 'gs-two' }, f.left, f.right),
          h('div', { class: 'gs-row' }, action('Save', 'Enter', save, true), action('Cancel', 'Esc', () => done(from)))],
        keys: { enter: save, escape: () => done(from) },
      }
    })
  }

  ready(o: { title: string; brief: string; count: string; leave?: string; learn?: string }): Promise<boolean | 'learn'> {
    return this.show<boolean | 'learn'>('ready', done => {
      const go = (): void => done(true), leave = (): void => done(false), learn = (): void => done('learn')
      return {
        body: [h('div', { class: 'gs-main-col' }, h('h1', {}, o.title), h('p', { class: 'gs-lead' }, o.brief), o.count && h('p', { class: 'gs-soft' }, o.count),
          h('div', { class: 'gs-row' }, action('Start', 'Click or Space', go, true), !!o.learn && action(o.learn, 'T', learn), action(o.leave ?? 'Menu', 'Esc', leave)))],
        keys: { space: go, enter: go, escape: leave, ...(o.learn ? { t: learn } : {}) }, click: go, arm: ARM,
      }
    })
  }

  result(r: ResultView): Promise<'next' | 'again' | 'chat' | 'menu'> {
    return this.show('result', done => {
      const score = h('p', { class: 'gs-score' }, r.score)
      score.style.setProperty('--n', String(Math.max(4, r.score.length)))
      const next = (): void => done('next'), again = (): void => done('again'), chat = (): void => done('chat'), menu = (): void => done('menu')
      return {
        body: [
          h('div', { class: 'gs-two' },
            h('div', {}, h('h1', {}, r.title), score,
              r.pass !== null && h('p', { class: 'gs-lead gs-verdict' }, draw(12, { d: r.pass ? TICK_MARK : CROSS_MARK }), r.pass ? 'Passed' : 'Not passed'),
              ...r.changes.map(c => h('p', { class: 'gs-change' }, moved(c)))),
            h('div', {}, r.facts.length > 0 && h('ul', { class: 'gs-facts' }, ...r.facts.map(f => h('li', {}, f))), r.map && chart(r.map))),
          h('div', { class: 'gs-row' }, action(`Next: ${r.next}`, 'Click or Space', next, true), !!r.again && action('Again', 'R', again), this.tutor && action('Write to the tutor', 'Enter', chat), action('Menu', 'Esc', menu)),
        ],
        keys: { space: next, enter: this.tutor ? chat : next, escape: menu, ...(r.again ? { r: again } : {}) }, click: next, arm: ARM,
      }
    })
  }

  question(o: { text: string }): Promise<string | null> { return this.ask('question', o.text, 'Your answer', 'Skip', '1') }
  write(o: { title: string; placeholder: string }): Promise<string | null> { return this.ask('write', o.title, o.placeholder, 'Cancel', '3') }

  private ask(name: string, title: string, hint: string, leave: string, rows: string): Promise<string | null> {
    return this.show<string | null>(name, done => {
      const field = h('textarea', { rows, maxlength: '20000', placeholder: hint, 'aria-label': hint, autocomplete: 'off', spellcheck: 'false' })
      const send = (): void => { const t = field.value.trim(); if (t) done(t); else field.focus() }
      return {
        body: [h('div', { class: 'gs-main-col' }, h('h1', {}, title), field, h('div', { class: 'gs-row' }, action('Send', 'Enter', send, true), action(leave, 'Esc', () => done(null))))],
        keys: { enter: send, escape: () => done(null) },
        focus: () => field.focus(),
      }
    })
  }

  reply(text: string): Promise<void> {
    // A map keeps its columns, and a save, which begins with the map, can be copied.
    const save = /^state:/m.test(text), map = !save && text.startsWith('Topic:')
    return this.show<void>('reply', done => {
      const field = this.saveText(text, 'Save text')
      field.readOnly = true
      return {
        body: [h('div', { class: 'gs-main-col' }, h('h1', {}, save ? 'Your save' : map ? 'Your levels' : 'Tutor'),
          save ? field : map ? chart(text) : h('div', { class: 'gs-said', tabindex: '0' }, ...paras(text)),
          h('div', { class: 'gs-row' }, action('Back to play', 'Space', done, true), save && action('Copy', '', () => this.copy(text, () => field.select()))))],
        keys: { space: done, enter: done, escape: done }, arm: ARM / 2,
      }
    })
  }

  private saveText(value: string, name: string): HTMLTextAreaElement {
    const t = h('textarea', { class: 'gs-code', rows: '8', spellcheck: 'false', autocomplete: 'off', 'aria-label': name })
    t.value = value
    return t
  }
  private copy(save: string, blocked: () => void): void {
    // Only pages on https or on this computer have a clipboard.
    if (!navigator.clipboard) { blocked(); return }
    navigator.clipboard.writeText(save).then(() => this.toast('Save text copied.'), blocked)
  }

  pause(o: { map: string; save: string; detail: string }): Promise<PauseChoice> {
    return this.show<PauseChoice>('pause', done => {
      const label = h('span'), why = h('p', { class: 'gs-note', role: 'status' }), side = h('div', {}, chart(o.map))
      const left = (): number => this.freedAt + RELOCK - performance.now()
      let asked = false
      const tick = (): void => {
        const ms = left()
        label.textContent = ms > 0 ? `${asked ? 'Resuming' : 'Resume'} in ${(ms / 1000).toFixed(1)} s` : 'Resume'
        why.textContent = ms > 0 ? 'After Esc the browser keeps the mouse for a moment.' : ''
        if (ms <= 0 && asked) done({ do: 'resume' })
      }
      const timer = window.setInterval(tick, 100), resume = (): void => { asked = true; tick() }
      const text = (value: string, name: string, ...more: Node[]): HTMLTextAreaElement => {
        const t = this.saveText(value, name)
        side.replaceChildren(h('p', {}, name), t, ...more)
        t.focus()
        return t
      }
      const copy = (): void => this.copy(o.save, () => { text(o.save, 'The browser blocked the clipboard. Copy this text yourself.').select() })
      const paste = (): void => {
        const wrong = h('p', { class: 'gs-wrong', role: 'alert' })
        const load = (): void => { if (/state:\S/.test(t.value)) done({ do: 'load', text: t.value }); else { wrong.textContent = 'There is no save in that text. It should have a line that starts with "state:".'; t.focus() } }
        const t = text('', 'Paste your save text here. It replaces the levels you have now.', wrong, h('div', { class: 'gs-row' }, action('Load', '', load, true), action('Back', '', () => side.replaceChildren(chart(o.map)))))
      }
      tick()
      return {
        body: [h('div', { class: 'gs-two' },
          h('div', {}, h('h1', {}, 'Paused'), h('p', { class: 'gs-lead' }, o.detail),
            h('div', { class: 'gs-list' }, action(label, 'Space', resume, true), why, action('Settings', 'S', () => done({ do: 'settings' })), action('Range', 'G', () => done({ do: 'range' })), action('End session', '', () => done({ do: 'leave' })),
              action('Copy save text', '', copy), action('Paste save text', '', paste))),
          side),
        h('p', { class: 'gs-note' }, `W A S D move, Shift walk, Ctrl or C crouch, Space jump, R reload, E use. Hold Tab for the map. ${this.tutor ? 'T asks the tutor to just tell you. ' : ''}G throws a flash, F tosses one. [ and ] make sets easier or harder.`)],
        keys: { space: resume, enter: resume, s: () => done({ do: 'settings' }), g: () => done({ do: 'range' }) }, arm: ARM / 2,
        stop: () => clearInterval(timer),
      }
    })
  }

  map(text: string | null): void {
    this.sheet.hidden = text === null
    this.sheet.replaceChildren(...(text === null ? [] : [chart(text)]))
  }

  toast(text: string): void {
    clearTimeout(this.noteTimer)
    this.note.textContent = text; this.note.hidden = !text
    this.noteTimer = window.setTimeout(() => { this.note.hidden = true }, Math.max(3500, text.length * 70))
  }
}
