// npx tsx scripts/smoke-app.mts <url> [screenshot folder or ''] [sets, 0: only the cards] : the full app in Chrome, played by the sets' own scripted players.
// Headless Chrome closes after about 30 s, so it runs in short parts. Each one goes on from the saved progress of the last.
import type { BrowserContext, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { Gradebook } from '../src/shared/gradebook'
import { SKILL_IDS } from '../src/shared/skills'
import { TICK_MARK } from '../src/ui/dom'
import { fakeLock } from './fake-lock.mts'

const [url, shots, count = '7'] = process.argv.slice(2), t0 = Date.now(), PART = 23_000
let bad = 0, state: Awaited<ReturnType<BrowserContext['storageState']>> | undefined
const errors: string[] = [], log: string[] = []
const check = (what: string, ok: boolean, more = ''): void => { if (!ok) bad++; console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${ok ? 'ok  ' : 'FAIL'} ${what} ${more}`) }
const done = (): string[] => log.filter(l => l.startsWith('DONE')).map(l => l.slice(5))
/** Runs in the page: presses the main button of every card, and gives each set its best player. */
const player = `(() => {
  const g = __game, log = window.__log = []; let on = null, card = '', since = 0
  setInterval(() => {
    const def = g.session.playing
    if (def && def !== on) { on = def; const tier = g.session.book.level(def.skill) || 1; g.stage.speed = 10; setTimeout(() => { g.stage.sim.pilot = def.pilot(def.best(tier, g.stage.game), g.stage, tier) }, 60) }
    if (!def && on) { log.push('DONE ' + on.title); on = null }
    const main = [...document.querySelectorAll('#ui button')].find(b => b.offsetParent && /^(Save|Train|Start|Next|Continue|Go on)/.test(b.innerText.trim()))
    if (!main || g.stage.live) return
    const now = document.querySelector('#ui').innerText.replace(/\\s+/g, ' ').replace(/^Tutor is off.*?dev". /, '').trim()
    if (now !== card) { card = now; log.push('CARD ' + now.slice(0, 500)); return }
    card = ''; main.click()
  }, 250)
})()`
const open = async (c: BrowserContext): Promise<Page> => {
  const p = await c.newPage()
  await fakeLock(p)
  p.on('pageerror', e => errors.push(String(e)))
  p.on('console', m => { if (m.type() === 'error' && !/\/tutor/.test(m.text())) errors.push(m.text()) })
  return p
}
for (let part = 1; part <= 6 && done().length < Number(count); part++) {
  const b = await chromium.launch({ channel: 'chrome', headless: true })
  const c = await b.newContext({ viewport: { width: 1440, height: 900 }, storageState: state }), p = await open(c)
  const t = Date.now()
  try {
    await p.goto(`${url}?test`); await p.waitForTimeout(800); await p.evaluate(player)
    let seen = 0
    while (Date.now() - t < PART && done().length < Number(count)) {
      await new Promise(r => setTimeout(r, 1000))
      for (const l of (await p.evaluate('__log') as string[]).slice(seen)) { seen++; log.push(l); console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${l}`) }
    }
    if (shots) await p.screenshot({ path: `${shots}/part-${part}.png` })
    state = await c.storageState()
  } catch (e) { check(`part ${part}`, false, String(e).slice(0, 200)) }
  await b.close()
}
if (Number(count)) {
  check('sets follow one another', done().length >= Number(count), done().join(', '))
  check('results are shown', log.some(l => /Passed/.test(l)))
}

/** The cards, in a small window, for someone who is at level 2 everywhere. */
async function cards(): Promise<void> {
  const b = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const c = await b.newContext({ viewport: { width: 1280, height: 720 } }), p = await open(c), q = <T,>(f: string): Promise<T> => p.evaluate(f) as Promise<T>, book = new Gradebook()
    book.s.phase = 'training'; for (const id of SKILL_IDS) book.s.skills[id].level = 2
    await p.addInitScript(`if (!localStorage.getItem('gamesense')) localStorage.setItem('gamesense', ${JSON.stringify(JSON.stringify({ tuned: true, lessons: ['strafe', 'flash'], taughtAt: 99, book: book.save() }))})`)
    const title = (): Promise<string> => q('document.querySelector("#ui h1")?.textContent ?? ""'), pause = (ms: number): Promise<void> => p.waitForTimeout(ms)
    const whole = (): Promise<boolean> => q('[...document.querySelectorAll("#ui .gs-map")].some(e => e.offsetParent) && [...document.querySelectorAll("#ui .gs-map")].every(e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight)')
    await p.goto(`${url}?test`); await pause(800)
    check('the map fits on the first screen', await whole())
    // A set, with a key held since its card, and a pause in the middle.
    await q(`__game.session.pending = { skill: 'stop', tier: 1, review: false, by: 'planner' }`)
    await p.keyboard.press('Space'); await pause(700); await p.keyboard.down('KeyD'); await p.keyboard.press('Space')
    await p.waitForFunction('__game.stage.live && __game.stage.sim.time > 0.05'); await q('(() => { window.__from = { ...__game.stage.sim.player.pos } })()'); await pause(600)
    const went = await q<number>('Math.hypot(__game.stage.sim.player.pos.x - __from.x, __game.stage.sim.player.pos.z - __from.z)'); check('a key held since the card counts', went > 0.5, went.toFixed(2)); await p.keyboard.up('KeyD')
    // All that a set may have on the screen at one time, while the tutor works and a line of theirs is up.
    for (const [width, height] of [[1440, 900], [1280, 720]]) {
      await p.setViewportSize({ width, height })
      const { n, over, moved } = await q<{ n: number; over: string[]; moved: number }>(`(() => {
        const h = __game.ui.hud, line = document.querySelector('.gs-cue'), left = () => 1
        h.progress(1, 20, [true], 'Won, but your first bullet missed the head'); h.recap('You hit his body, not his head. He was 12 m away.'); h.clock({ label: 'Team-mate goes in, at the latest in', of: 2, left }); h.clock({ label: 'Kill the one who shot them', near: true, of: 2, left })
        h.tip('12.4 m to your team-mate, too close (2 to 6)'); h.tutor('thinking', 'Reconnecting to the tutor'); h.cue('One thing to compare. '.repeat(6))
        const all = [...document.querySelectorAll('.gs-hud .gs-tape')].filter(e => e.offsetParent).map(e => [e.className.replace(/gs-tape|gs-/g, '').trim(), e.getBoundingClientRect()])
        const over = all.flatMap(([a, r], i) => all.slice(i + 1).filter(([, s]) => r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom).map(([b]) => a + ' and ' + b)), top = line.getBoundingClientRect().top
        h.tip(null); return { n: all.length, over, moved: line.getBoundingClientRect().top - top }
      })()`)
      check(`no message covers another at ${width}x${height}`, n >= 10 && !over.length, `${n} messages${over.map(x => `, ${x}`).join('')}`)
      check('the line of the tutor stays where it is', moved === 0, `${moved} px`)
    }
    check('words about a tick stand beside a tick', await q<string>('document.querySelector(".gs-why path")?.getAttribute("d")') === TICK_MARK)
    await q('(() => { const h = __game.ui.hud; h.progress(0, 0, []); h.recap(null); h.tutor("off"); h.cue(null) })()')
    const note = (): Promise<boolean> => p.locator('.gs-tutor').isVisible(); check('that there is no tutor stays off the game', !await note())
    await q('document.exitPointerLock()'); await pause(40); await p.keyboard.press('KeyG'); await pause(300); check('a card says so', await note())
    check('a key meant for the game does not leave the set', await title() === 'Paused' && await q('!!__game.session.playing')); check('the map fits in a pause', await whole())
    await pause(1200); await p.keyboard.press('Space'); await p.waitForFunction('!__game.stage.paused')
    await q('(() => { const g = __game, d = g.sets.stop; g.stage.speed = 8; g.stage.sim.pilot = d.pilot(d.best(1, g.stage.game), g.stage, 1); const from = g.stage.sim.time, t = setInterval(() => { if (g.stage.sim.time > from + 3 && g.stage.sim.actors.some(a => a.alive)) { clearInterval(t); g.stage.moment("Test", "Test"); const m = g.stage.moments.at(-1); window.__m = { ...m, frames: m.frames.slice(-100).map((f, i) => i < 99 ? { ...f, actors: [] } : f) } } }, 10) })()')
    await p.waitForFunction('!__game.stage.live && document.querySelector("#ui h1")', undefined, { timeout: 15_000 }); await pause(700)
    const was = await title(); await p.keyboard.press('Escape'); await pause(400); const menu = await title(); await p.keyboard.press('Space'); await pause(400)
    check('Esc on a result opens the menu and comes back', menu === 'Paused' && await title() === was && was !== 'Paused', `${was}, ${menu}, ${await title()}`)
    // Seen from above, everyone is in the picture and clear of the question, also who has only just come.
    await q(`(() => { __game.stage.replay(__m, 'top'); void __game.ui.question({ text: 'Where could he see you from?' }) })()`); await pause(700)
    const feet = await q<number[]>(`(() => { const c = __game.view.camera, m = c.projectionMatrix.clone().multiply(c.matrixWorldInverse), f = __m.frames.at(-1); return [f.player, ...f.actors].map(a => (1 - c.position.clone().set(a.x, a.y, a.z).applyMatrix4(m).y) / 2 * innerHeight) })()`), top = await q<number>('Math.min(...[...document.querySelectorAll("#ui input, #ui textarea, #ui .gs-ask")].filter(e => e.offsetParent).map(e => e.getBoundingClientRect().top))')
    check('from above everyone is in sight', Math.min(...feet) > 0 && Math.max(...feet) < top, `feet at ${feet.map(Math.round).join(', ')}, question from ${Math.round(top)}`)
    await q('__game.stage.replay(null)')
    await q('void __game.ui.reply(__game.session.book.map())'); await pause(300); check('show progress keeps the columns', await whole())
    await q('void __game.ui.reply(__game.session.book.save())'); await pause(300); check('save state gives a text to copy', await q('document.querySelector("#ui textarea")?.value === __game.session.book.save()'))
    // What a beginner may read after the first set of a skill.
    await q(`void __game.ui.result({ title: 'Wall by wall', score: '5 of 12', pass: false, facts: [], changes: [{ skill: 'flash', from: null, to: 0 }], map: null, next: 'Rooms' })`); await pause(300)
    const found = await p.locator('.gs-change').innerText(); check('level 0 is a number, not a verdict', found === 'Flashes: level 0', found)
    // Nobody is left on the floor as a shadow.
    const left = await q<[number, number]>(`(() => {
      const { view, stage } = __game, s = stage.sim, gl = document.querySelector('#view').getContext('webgl2')
      stage.load([], { x: 0, y: 0, z: 0 }, 0); s.actors = []; s.player.pitch = -0.25
      const read = () => { view.draw(s, 0); const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, d = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d); return d }
      const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) n++; return n }
      read(); const empty = read(); s.spawn({ pos: { x: 0.6, y: 0, z: -4 }, look: { x: 0, y: 0, z: 0 } }); const man = read(); s.actors = []; return [diff(empty, man), diff(empty, read())]
    })()`)
    check('who is gone leaves no shadow', left[0] > 100 && left[1] === 0, left.join(' then '))
    // A tab that was opened earlier must not write its old levels over newer ones.
    const old = await open(c); await old.goto(`${url}?test`); await old.waitForTimeout(600)
    await old.keyboard.press('Space'); await old.waitForTimeout(700); await old.keyboard.press('Space'); await old.waitForFunction('__game.stage.live'); await old.evaluate('document.exitPointerLock()'); await old.waitForTimeout(200)
    check('it is in the middle of a set', await old.evaluate('__game.stage.paused && !!__game.session.playing') as boolean)
    await q('(() => { __game.session.book.s.skills.stop.level = 5; __game.session.save() })()'); await old.waitForTimeout(900); await old.evaluate('__game.session.save()')
    check('an older tab keeps what a newer one saved', await q('JSON.parse(localStorage.getItem("gamesense")).book === __game.session.book.save()'))
    if (shots) await p.screenshot({ path: `${shots}/cards.png` })
  } catch (e) { check('the cards', false, String(e).slice(0, 300)) }
  await b.close()
}

/** The first sets of someone new: the tutorial on the first card and the way back, then six failed tries in a row. */
async function opening(): Promise<void> {
  const b = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const c = await b.newContext({ viewport: { width: 1280, height: 720 } }), p = await open(c), q = <T,>(f: string): Promise<T> => p.evaluate(f) as Promise<T>
    const card = async (): Promise<string> => { await p.waitForFunction('!__game.stage.live && document.querySelector("#ui h1")', undefined, { timeout: 15_000 }); await p.waitForTimeout(700); return q('document.querySelector("#ui section").innerText.replace(/\\s+/g, " ")') }
    await p.addInitScript(`localStorage.setItem('gamesense', '{"tuned":true}')`)
    await p.goto(`${url}?test`); await p.waitForTimeout(800); await p.keyboard.press('Space')
    const first = await card(); check('the first card says that it is hard on purpose, and offers the tutorial', /hard on purpose.* StartClick or Space Tutorial: stop, then shootT MenuEsc$/.test(first), first)
    if (shots) await p.screenshot({ path: `${shots}/opening-card.png` })
    await p.keyboard.press('t'); await p.waitForFunction('__game.stage.live'); check('T starts the tutorial at once', await q('__game.session.mode === "lesson"'))
    await q('(() => { const g = __game; g.stage.speed = 10; g.stage.sim.pilot = g.lessons[0].pilot(g.stage) })()')
    const again = await card(); check('after it the same card is back, without the offer', again === first.replace('Tutorial: stop, then shootT ', ''), again)
    await p.keyboard.press('Space'); await p.waitForFunction('__game.stage.live'); check('Space starts the set', await q('__game.session.playing?.title === "Crossing"'))
    if (shots) await p.screenshot({ path: `${shots}/opening-set.png` })
    // Nobody is at the controls, so every crossing runs out of time.
    await q('(() => { __game.stage.speed = 10 })()')
    const next = await card(), note = await p.locator('.gs-toast').innerText(); check('six failed tries in a row end the set, and a note on the next card says why', /Set 2 of 5/.test(next) && /^6 failed tries in a row/.test(note), `${note} / ${next}`)
    // In a small window the box about the tutor comes close to the note.
    await p.setViewportSize({ width: 800, height: 600 })
    const free = await q<number>('(() => { const words = document.createRange(), box = document.querySelector(".gs-tutor"); words.selectNodeContents(document.querySelector(".gs-toast")); return (box.hidden ? innerWidth : box.getBoundingClientRect().left) - words.getBoundingClientRect().right })()')
    check('no word of the note is covered in a small window', free > 0, `${Math.round(free)} px free`)
    if (shots) await p.screenshot({ path: `${shots}/opening-next.png` })
  } catch (e) { check('the opening', false, String(e).slice(0, 300)) }
  await b.close()
}
await cards()
await opening()
check('no page errors', !errors.length, [...new Set(errors)].slice(0, 4).join(' / ').slice(0, 600))
process.exit(bad ? 1 : 0)
