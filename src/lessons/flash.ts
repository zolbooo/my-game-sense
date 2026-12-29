import type { Actor } from '../core/actor'
import { brainFor } from '../core/actor'
import { headOf } from '../core/body'
import type { Flash } from '../core/flash'
import { dazzle, fly, release } from '../core/flash'
import type { GameProfile } from '../core/profile'
import { TICK } from '../core/sim'
import type { V3 } from '../core/vec'
import { DEG, dirFrom, mad, v3, wrap, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { World, box, span } from '../core/world'
import { duel } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { Lesson, Try } from './lesson'
import { FOREVER, step } from './lesson'

export interface Throw { yaw: number; pitch: number; soft: boolean; /** Seconds he can watch it come. */ watched: number; blind: number }
interface Hint { step: string; n: number; toss: Throw | null; edge: V3; m: number }

const START = v3(0, 0, 2)

/** A yard with one way through to the right (m = 1) or left (m = -1), and a lane along the side behind it. */
const yard = (m: number): Box[] => [
  span(-7, 5, 7, 5.5, 4), span(-7.5, 5.5, -7, -16.5, 4), span(7, 5.5, 7.5, -16.5, 4), span(-7, -16, 7, -16.5, 4),
  span(m * -7, -4, m * 1.2, -4.4, 3), span(m * 4.4, -4, m * 7, -16, 3), box(m * -5.4, -7, 1.2, 1.2, 1.2, 'crate'),
  { ...box(START.x, START.z, 0.7, 0.7, 0.02, 'mark'), solid: false, bulletproof: false },
]

/** Long and open, so that a hard throw does not come back. */
const field = (): Box[] => [span(-7, 5, 7, 5.5, 4), span(-7.5, 5.5, -7, -26.5, 4), span(7, 5.5, 7.5, -26.5, 4), span(-7, -26, 7, -26.5, 4), box(-4, -9, 1.2, 1.2, 1.2, 'crate'), box(4.5, -14, 1.2, 1.2, 2, 'crate')]

/** What one throw does to someone. Null when it hardly blinds him. */
export function tryThrow(w: World, eye: V3, foe: Foe, yaw: number, pitch: number, soft: boolean, p: GameProfile): Throw | null {
  const g = p.flash, dt = TICK * 2, r = release(eye, yaw, pitch, soft, v3(), w, g)
  const f: Flash = { id: 0, who: 0, pos: r.pos, prev: r.pos, vel: r.vel, bornT: 0, popT: soft ? g.fuse.soft : g.fuse.hard, cut: soft ? Infinity : g.afterBounce, bounces: 0 }
  let first = Infinity
  for (let t = 0; t < f.popT; t += dt) {
    fly(f, w, g, t, dt)
    if (first === Infinity && Math.abs(wrap(yawTo(foe.eye, f.pos) - foe.yaw)) < foe.fov * DEG && w.los(foe.eye, f.pos)) first = t
  }
  const z = dazzle(f.pos, foe.eye, foe.yaw, 0, w, g), watched = Math.max(0, f.popT - first), full = g.blind(0, 0)
  if (!z || watched > foe.dodge - 0.05 || z.hold + z.clear < (full.hold + full.clear) * 0.45) return null
  return { yaw, pitch, soft, watched, blind: z.hold + z.clear }
}

export interface Foe { eye: V3; yaw: number; fov: number; dodge: number }

/** The throw from `eye` that works best and still works when the aim is a little off. */
export function findThrow(boxes: Box[], eye: V3, foe: Foe, toward: number, p: GameProfile): Throw | null {
  const w = new World(boxes), all: Throw[] = []
  for (const soft of [true, false]) for (let y = -56; y <= 56; y += 4) for (let up = -8; up <= 40; up += 6) {
    const t = tryThrow(w, eye, foe, toward + y * DEG, up * DEG, soft, p)
    if (t) all.push(t)
  }
  all.sort((a, b) => b.blind - b.watched * 0.5 - (a.blind - a.watched * 0.5))
  let best: Throw | null = null, most = 5
  for (const t of all.slice(0, 60)) {
    let ok = 0
    for (const [dy, du, dx] of [[-2, 0, 0], [2, 0, 0], [0, -2, 0], [0, 2, 0], [-3.5, 0, 0], [3.5, 0, 0], [0, 0, 0.2], [0, 0, -0.2]]) if (tryThrow(w, v3(eye.x + dx, eye.y, eye.z), foe, t.yaw + dy * DEG, t.pitch + du * DEG, t.soft, p)) ok++
    if (ok > most) { best = t; most = ok }
    if (ok === 8) break
  }
  return best
}

export const flash: Lesson = {
  id: 'flash',
  skill: 'flash',
  title: 'Flashes',
  brief: 'Blind them, not yourself. G throws hard, F tosses softly. It leaves your hand where you are looking.',

  async run(s) {
    const { sim, rng, game } = s, g = game.flash, most = g.blind(0, 0), full = most.hold + most.clear
    let m = 1
    const popped = (from: number) => sim.tele.flashes[from]
    const time = (h: { hold: number; clear: number } | undefined): number => (h ? h.hold + h.clear : 0)
    /** Someone holding the way through, and a throw that beats him. */
    const holder = (mark: boolean, level: number): { bot: Actor; toss: Throw | null } => {
      m = rng.sign()
      const edge = v3(m * 1.2, 0, -4.2), brain = brainFor(level, { fov: 60 })
      let boxes = yard(m), pos = v3(), toss: Throw | null = null
      for (let i = 0; i < 6 && !toss; i++) {
        pos = v3(m * rng.range(-3.6, 0.2), 0, -rng.range(8.5, 13))
        toss = findThrow(boxes, v3(START.x, game.eye, START.z), { eye: v3(pos.x, game.eye, pos.z), yaw: yawTo(pos, edge), fov: brain.fov, dodge: brain.dodge }, yawTo(START, v3(m * 2.8, 0, -4)), game)
      }
      if (mark && toss) {
        // On the line of the throw. Often that is over the wall, so the box floats when there is nothing to put it on.
        const eye = v3(START.x, game.eye, START.z), d = dirFrom(toss.yaw, toss.pitch), far = Math.min(12, (new World(boxes).raycast(eye, d, 60)?.t ?? 12) - 0.1), at = mad(eye, d, far), size = 0.035 * far
        boxes = [...boxes, { ...box(at.x, at.z, size, size, size, 'mark', at.y - size / 2), solid: false, bulletproof: false, opaque: false }]
      }
      s.load(boxes, START, 0)
      sim.flashLeft = 1
      const bot = sim.spawn({ pos, look: edge, brain })
      return { bot, toss }
    }
    /** Why the flash did little, or null when he is blind. */
    const verdict = (bot: Actor, watchedAt: number | null): string | null => {
      const f = popped(0), h = f?.hit.find(x => x.who === bot.id)
      if (h && time(h) > full * 0.45) return null
      if (watchedAt !== null) return `He watched it for ${(f.popT - watchedAt).toFixed(1)} s and turned away. Make it come round the corner later.`
      return h ? 'It only caught the edge of his view.' : 'It went off where he could not see it.'
    }
    const watch = (bot: Actor): { at: number | null } => {
      const w = { at: null as number | null }
      const off = sim.on(e => { if (e.type === 'flash' && e.what === 'pop') off() })
      const look = (): void => { if (w.at === null && bot.away) w.at = sim.time - bot.brain.dodge }
      Object.assign(w, { look })
      return w
    }

    try {
      await step(s, 'dark', 2, `Press G to throw a flash ahead of you. It goes off ${g.fuse.hard.toFixed(1)} s after it leaves your hand. Turn your back on it before then.`, async (n): Promise<Try> => {
        s.load(field(), START, 0); sim.flashLeft = 1
        s.hint = { step: 'dark', n, toss: null, edge: v3(), m: 1 } satisfies Hint
        await s.until(() => popped(0) !== undefined, FOREVER)
        const t = time(popped(0).hit.find(x => x.who === 0))
        await s.wait(Math.min(t, 2.5) + 0.3)
        return t > full * 0.35 ? { ok: false, last: `You were looking at it: blind for ${t.toFixed(1)} s.` } : { ok: true, last: t > 0.2 ? `Turned away: ${t.toFixed(1)} s instead of ${full.toFixed(1)}.` : 'Turned away in time. You saw everything.' }
      })

      await step(s, 'round', 2, 'Someone behind the wall is watching the gap.', async (n, tell): Promise<Try> => {
        const { bot, toss } = holder(true, 3), w = watch(bot) as { at: number | null; look: () => void }
        tell(`Someone behind the wall is watching the gap. You are on the orange square. Stay there. ${toss && toss.pitch > 20 * DEG ? 'Look up, aim' : 'Aim'} at the orange box ${toss && Math.abs(wrap(toss.yaw)) > 12 * DEG ? `on your ${toss.yaw > 0 ? 'left' : 'right'} ` : ''}and press ${toss?.soft === false ? 'G to throw hard' : 'F to throw softly'}.`)
        s.hint = { step: 'round', n, toss, edge: v3(m * 1.2, 0, -4.2), m } satisfies Hint
        await s.until(() => { w.look(); return popped(0) !== undefined || !sim.player.alive || !bot.alive }, FOREVER)
        if (!sim.player.alive) { await s.wait(0.7); return { ok: false, last: 'He was ready for you. Flash first.' } }
        if (!popped(0)) return { ok: false, last: 'You killed him without it. Use the flash this time.' }
        const bad = verdict(bot, w.at), h = popped(0).hit.find(x => x.who === bot.id)
        await s.wait(0.5)
        return bad ? { ok: false, last: bad } : { ok: true, last: `He is blind for ${time(h).toFixed(1)} s.` }
      })

      await step(s, 'swing', 3, 'Now use it. Throw, walk up to the corner while it flies, and swing the moment it goes off. Kill him while he sees nothing.', async (n, tell): Promise<Try> => {
        const { bot, toss } = holder(n === 0, 4), w = watch(bot) as { at: number | null; look: () => void }
        tell(`${n === 0 ? `Now use it. Throw at the orange box with ${toss?.soft === false ? 'G' : 'F'},` : 'Again, but now you pick the throw: over the wall, so that he sees it late. Then'} walk up to the corner while it flies, and swing the moment it goes off. Kill him while he sees nothing.`)
        s.hint = { step: 'swing', n, toss, edge: v3(m * 1.2, 0, -4.2), m } satisfies Hint
        const end = await duel(s, [bot], FOREVER, () => { w.look(); return false })
        const f = popped(0), h = f?.hit.find(x => x.who === bot.id), own = time(f?.hit.find(x => x.who === 0))
        if (!f) { return { ok: false, last: end.died ? 'He was ready for you. Flash first.' : 'You won that one without the flash. Use it.' } }
        const bad = verdict(bot, w.at)
        if (bad) return { ok: false, last: bad }
        const seen = sim.tele.actor(bot.id).seenT, killed = sim.tele.actor(bot.id).killedT, late = seen === null ? null : seen - f.popT
        if (end.died) return { ok: false, last: own > 1 ? `You blinded yourself for ${own.toFixed(1)} s too.` : late !== null && late > time(h) * 0.6 ? `You came ${late.toFixed(1)} s after it went off. He could see again.` : 'He was blind, and still won. Aim before you swing.' }
        if (killed !== null && killed - f.popT > time(h)) return { ok: false, last: `You won, but ${(killed - f.popT).toFixed(1)} s after it went off he could see again.` }
        await s.wait(0.3)
        return { ok: true, last: `Killed ${((killed ?? sim.time) - f.popT).toFixed(1)} s after it went off. He was blind for ${time(h).toFixed(1)}.` }
      })

      await step(s, 'his', 3, 'Now he has the flash. When it comes through the gap, turn away, then turn straight back: he swings right behind it.', async (n): Promise<Try> => {
        m = rng.sign()
        s.load(yard(m), START, 0); sim.flashLeft = 0
        const gap = v3(m * 2.8, 0, -3.4), bot = sim.spawn({ pos: v3(m * 0.75, 0, -5.3), look: gap, brain: brainFor(2, { fov: 80, dodge: 99 }) })
        s.hint = { step: 'his', n, toss: null, edge: gap, m } satisfies Hint
        await s.until(() => false, rng.range(1.2, 2.6))
        sim.botFlash(bot, v3(m * rng.range(1.7, 2.4), 1.9, rng.range(-1.8, -0.8)))
        bot.path = [{ x: m * rng.range(2.2, 3.4), z: -5, look: START, strafe: true }]; bot.leg = 0; bot.waitUntil = sim.time + g.fuse.hard + 0.15
        const end = await duel(s, [bot], 12)
        const own = time(popped(0)?.hit.find(x => x.who === 0))
        if (end.won) { await s.wait(0.3); return { ok: true, last: own > full * 0.35 ? `You won with ${own.toFixed(1)} s of white. Turn away sooner.` : 'You turned away and were back in time.' } }
        return { ok: false, last: own > full * 0.35 ? `You looked at it: blind for ${own.toFixed(1)} s when he came.` : 'You could see, but he shot first. Turn back faster.' }
      })
    } finally { s.tip?.(null); sim.flashLeft = 0 }
  },

  pilot(s) {
    const hands = new Hands(s.rng.fork(), { react: 0.2, error: 0.2 })
    let key = '', thrown = false, t0 = 0
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.step === undefined || h.edge === undefined) return
      const k = `${h.step}${h.n}${sim.world.boxes.length}${sim.tele.start}`
      if (k !== key) { key = k; thrown = false; t0 = sim.time; hands.reset(); hands.hold(sim, false); hands.still(sim) }
      const foe = hands.enemies(sim)[0], air = sim.flashes[0], pop = sim.tele.flashes[0]
      const fight = (): void => { const off = hands.aim(sim, foe.id, headOf(foe, sim.profile), true); hands.still(sim); hands.hold(sim, off < 1.4) }
      if (h.step === 'dark') {
        if (!thrown && sim.time - t0 > 0.3) thrown = sim.throwFlash()
        hands.sweep(sim, air ? Math.PI : 0, 0, 600)
        return
      }
      if (h.step === 'his') {
        if (foe && sim.blind < 0.3) { fight(); return }
        hands.hold(sim, false)
        const back = air && sim.world.los(sim.eye(1), air.pos)
        hands.sweep(sim, back ? yawTo(sim.player.pos, h.edge) + Math.PI : yawTo(sim.player.pos, h.edge), 0, 700)
        return
      }
      if (foe && pop) { fight(); return }
      hands.hold(sim, false)
      if (!h.toss) return
      if (!thrown) { if (sim.time - t0 > 0.2) { hands.sweep(sim, h.toss.yaw, h.toss.pitch, 500); if (Math.abs(wrap(h.toss.yaw - sim.player.yaw)) < 0.004 && Math.abs(h.toss.pitch - sim.player.pitch) < 0.004) thrown = sim.throwFlash(h.toss.soft) } return }
      if (!air && !pop) { hands.sweep(sim, h.toss.yaw, h.toss.pitch, 500); return }
      if (h.step === 'round') return
      // Up to the corner while it flies, looking away from where it will go off, then round it.
      const wait = v3(h.edge.x - h.m * 0.5, 0, h.edge.z + 1.1), wide = v3(h.edge.x + h.m * 1.7, 0, h.edge.z + 0.6)
      hands.sweep(sim, pop ? yawTo(sim.player.pos, v3(h.edge.x - h.m * 2, 0, -10)) : Math.PI, 0, 700)
      if (pop) hands.go(sim, wide.x, wide.z); else hands.go(sim, wait.x, wait.z)
    }
  },
}
