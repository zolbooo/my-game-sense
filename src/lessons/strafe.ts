import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { v3 } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import { Hands } from '../stage/hands'
import type { Stage } from '../stage/types'
import type { Lesson, Try } from './lesson'
import { FOREVER, step } from './lesson'

interface Hint { step: string; plate: V3 | null; n: number }

/** Seconds from leaving the run key until shots are accurate that count as a counter-strafe. */
const QUICK = { cs2: 0.14, val: 0.13 } as const

const room = (): Box[] => [span(-9, -13, 9, -13.5, 4), span(-9, 4, 9, 4.5, 4), span(-9.5, 4.5, -9, -13.5, 4), span(9, 4.5, 9.5, -13.5, 4), span(-9, -2.2, 9, -2.4, 0.8, 'trim')]

interface Stopped { ms: number; /** Ms with neither key counting before the opposite one. */ gap: number; opposite: boolean; /** Went past zero and sped up the other way. */ over: boolean }

/** Waits for one sideways run and stop, and times it. */
async function stopOnce(s: Stage): Promise<Stopped> {
  const { sim, game } = s
  for (;;) {
    let dir = 0
    await s.until(() => { dir = Math.sign(sim.input.side); return dir !== 0 && sim.speedFrac >= 0.9 }, FOREVER)
    await s.until(() => Math.sign(sim.input.side) !== dir, FOREVER)
    const from = sim.time
    let opposite = 0
    const slow = await s.until(() => {
      if (!opposite && Math.sign(sim.input.side) === -dir) opposite = sim.time
      return sim.speedFrac <= game.accurateFrac || Math.sign(sim.input.side) === dir
    }, 2)
    if (!slow || sim.speedFrac > game.accurateFrac) continue
    const ms = (sim.time - from) * 1000
    const over = await s.until(() => sim.speedFrac > game.accurateFrac + 0.08, 0.16)
    return { ms, gap: opposite ? (opposite - from) * 1000 : 0, opposite: opposite > 0, over }
  }
}

export const strafe: Lesson = {
  id: 'strafe',
  skill: 'stop',
  title: 'Counter-strafe',
  teaches: 'stop, then shoot',
  brief: 'Learn to stop dead and shoot straight. The bar under your crosshair is your speed; shots are accurate left of the line.',

  async run(s) {
    const { sim, rng, game } = s, cs = game.id === 'cs2'
    s.load(room(), v3(0, 0, 0), 0)
    s.meter?.(true)
    const loose: number[] = [], tight: number[] = []
    try {
      await step(s, 'let go', 3, 'The bar under your crosshair is your speed. Run sideways with A or D until it is full. Then let go of the key and press nothing.', async () => {
        const r = await stopOnce(s)
        if (r.opposite) return { ok: false, last: 'You pressed the other key. Only let go this time.' }
        loose.push(r.ms)
        // Nobody has measured this for Valorant, so no number is claimed there.
        return { ok: true, last: cs ? `Your shots were off for ${Math.round(r.ms)} ms while you slid.` : 'That slide is when your shots go wide.' }
      })
      const slid = Math.round(median(loose))
      await step(s, 'opposite', cs ? 5 : 2, cs
        ? 'Run again. This time let go and tap the opposite key at once: D then a short A, or A then a short D.'
        : 'Run again and tap the opposite key as you let go. In Valorant it saves very little, so the point is to stop at all before you shoot.', async (): Promise<Try> => {
        const r = await stopOnce(s), ms = Math.round(r.ms)
        if (!r.opposite) return { ok: false, last: `${ms} ms. You only let go. Tap the opposite key.` }
        if (r.over) return { ok: false, last: `${ms} ms, then you ran off the other way. Tap it, do not hold it.` }
        if (r.ms > QUICK[game.id] * 1000) return { ok: false, last: r.gap > 40 ? `${ms} ms. ${Math.round(r.gap)} ms went by before the opposite key.` : `${ms} ms. Try for ${QUICK[game.id] * 1000}.` }
        tight.push(r.ms)
        return { ok: true, last: cs ? `${ms} ms. Letting go took ${slid}.` : 'Much the same as letting go. Either is fine, as long as you stop.' }
      })
      const plates: V3[] = []
      const shots = cs ? 6 : 8
      await step(s, 'shoot', shots, 'Now add the shot. Run, stop, and hit the orange plate with one bullet the moment the bar drops behind the line.', async n => {
        let at = v3()
        do at = v3(rng.range(-5, 5), rng.range(1.3, 1.8), -12.9); while (plates.length && Math.abs(at.x - plates[plates.length - 1].x) < 2)
        plates.push(at)
        const plate = { ...box(at.x, at.z, 0.5, 0.1, 0.5, 'mark', at.y - 0.25), tag: 'plate' }
        s.load([...room(), plate], { ...sim.player.pos }, sim.player.yaw)
        s.hint = { step: 'shoot', plate: at, n: plates.length } satisfies Hint
        // Being fast shortly before the bullet is the whole exercise.
        let fastAt = -9
        const from = sim.tele.shots.length
        await s.until(() => { if (sim.speedFrac >= 0.8) fastAt = sim.time; return sim.tele.shots.length > from }, FOREVER)
        const shot = sim.tele.shots[from], hit = Math.abs(shot.point.x - at.x) < 0.27 && Math.abs(shot.point.y - at.y) < 0.27 && shot.point.z < at.z + 0.1
        const pct = Math.round(shot.speedFrac * 100), after = Math.round((shot.t - fastAt) * 1000)
        if (shot.t - fastAt > 0.6) return { ok: false, last: 'Run first. The shot has to come out of a run.' }
        if (!shot.steady) return { ok: false, last: `You were still at ${pct}% speed. ${hit ? 'It hit by luck.' : 'It went wide.'} Wait for the bar.` }
        if (!hit) return { ok: false, last: `You had stopped, ${after} ms after running, but the aim was off.` }
        return { ok: true, last: `Hit, ${after} ms after running.${n === shots - 1 ? '' : ' Next plate.'}` }
      })
    } finally { s.meter?.(false); s.tip?.(null) }
  },

  pilot(s) {
    const hands = new Hands(s.rng.fork(), { react: 0.15, error: 0.15 })
    let dir = 1, phase = 0, at = 0, plate = -1
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.step === undefined) return
      if (h.step === 'shoot' && h.plate) {
        if (h.n !== plate) { plate = h.n; phase = 0; at = sim.time; hands.reset() }
        const off = hands.aim(sim, 'plate', h.plate, true)
        if (phase === 0) { if (sim.player.pos.x * dir > 4) dir = -dir; hands.push(sim, dir, 0); if (sim.time - at > 0.7) phase = 1 }
        else if (phase === 1) { hands.counter(sim); if (sim.steady && off < 0.5) { hands.tap(sim); phase = 2 } }
        else hands.still(sim)
        return
      }
      sim.look(-sim.player.yaw, -sim.player.pitch)
      if (phase === 0) { if (sim.player.pos.x * dir > 3) dir = -dir; sim.input.side = dir; if (sim.speedFrac > 0.95) { phase = 1; at = sim.time } }
      else if (phase === 1) { sim.input.side = h.step === 'opposite' && sim.speedFrac > sim.profile.accurateFrac * 0.9 ? -dir : 0; if (sim.speedFrac < 0.1) { phase = 2; at = sim.time } }
      else { sim.input.side = 0; if (sim.time - at > 0.5) phase = 0 }
    }
  },
}
