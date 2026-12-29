import { Sound } from './audio/sound'
import { Input } from './app/input'
import { complete } from './app/overlay'
import { Session } from './app/session'
import { BrowserStage } from './app/stage'
import { elsewhere, local } from './app/store'
import { Rng } from './core/rng'
import { LESSONS } from './lessons'
import { Link } from './net/link'
import { View } from './render/view'
import { SETS } from './skills'
import * as clutch from './skills/clutch'
import type { SetDef } from './stage/types'
import { Ui } from './ui/ui'

const canvas = document.getElementById('view') as HTMLCanvasElement
const ui = new Ui(document.getElementById('ui')!), view = see(), sound = new Sound(), link = new Link()
ui.tutor = !link.never
const seed = crypto.getRandomValues(new Uint32Array(1))[0]
complete(ui.hud, ui.hud.el)
view.softFlash(matchMedia('(prefers-reduced-motion: reduce)').matches)

const stage = new BrowserStage(view, sound, ui.hud, local.load().settings.game, seed)
// The session needs the mouse and the mouse reports to the session, so the hooks look it up when they are called.
const mouse: Input = new Input(canvas, stage, {
  sens: () => session.saved.settings.sens,
  key: (code, down) => session.key(code, down),
  moved: counts => session.moved(counts),
  lost: () => { void session.lost() },
  toast: text => ui.toast(text),
})
const session = new Session({
  ui, stage, sound, link, mouse, store: local, sets: SETS, lessons: LESSONS, rng: new Rng(seed ^ 0x9e3779b9), now: Date.now,
  finalRound: (clutch as { finalRound?: SetDef }).finalRound ?? null,
})

addEventListener('resize', () => view.resize())
// This tab would write its older levels over the ones just saved.
elsewhere(() => { if (!stage.running) location.reload() })
let last = performance.now()
function frame(now: number): void {
  requestAnimationFrame(frame)
  const dt = (now - last) / 1000
  last = now
  mouse.steer()
  void stage.frame(dt)
}
requestAnimationFrame(frame)
/** Fingers cannot play this. A tablet may have a mouse, so there is a way on wherever the browser can hold one. */
const holds = 'requestPointerLock' in canvas
void (holds && matchMedia('(any-pointer: fine)').matches ? Promise.resolve()
  : ui.notice('You need a mouse and a keyboard', 'Game Sense is a shooter that trains aim and game sense for CS2 and Valorant. It cannot be played by touch: open this page on a computer.', holds ? 'I have both' : undefined)).then(() => session.run())
// Ctrl is crouch and W is forward, and together they close the tab on Windows and Linux.
addEventListener('beforeunload', e => { if (stage.running) e.preventDefault() })

/** Without WebGL there is nothing to play. Say so instead of leaving the page blank. */
function see(): View {
  try { return new View(canvas) } catch (e) {
    void ui.notice('No 3D graphics', 'The game needs WebGL 2, and this browser did not start it. Turn on hardware acceleration in the browser settings, or try another browser.')
    throw e
  }
}

if (import.meta.env.DEV || new URLSearchParams(location.search).has('test')) {
  Object.assign(window, { __game: { get sim() { return stage.sim }, stage, session, ui, view, link, sets: SETS, lessons: LESSONS } })
}
