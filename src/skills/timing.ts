import type { Actor } from '../core/actor'
import { brainFor } from '../core/actor'
import { aimError, makeBody, sight, speed2d } from '../core/body'
import type { GameProfile } from '../core/profile'
import type { Rng } from '../core/rng'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, dist2d, v3, wrap, yawTo } from '../core/vec'
import { World } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef } from '../stage/types'
import type { Door, House, Slit, Wall } from './sound'
import { BACK, ON_DOOR, ON_DOOR_LIMIT, TURN, approach, attack, back, buildHouse, doorAimedAt, houseBoxes, inPost, inView, laneAt, laneOf, laneS, lengthOf, onWall, shootBack, sizes, steps } from './sound'

const BAR = 7
/** Seconds the crosshair has to be up before he could be there. */
const LEAD = 0.2
/** Least seconds between two arrivals: time to win the first fight and turn. */
const FIGHT = 1.5
/** From his last step behind the edge of a door to the first sight of him. */
const EDGE = 0.3
/** How far from the crosshair, in degrees, a gap may be for someone to pass it: well inside the screen. */
const VIEW = 46

/** Half width and depth of a house, and where its doors are as seen from the crates, in degrees, left to right. */
const SHAPES = {
  gallery: { w: 17.6, d: 12.2, at: [40, 15, -15, -40] },
  hall: { w: 14.6, d: 12.2, at: [44, 18, -18, -44] },
  corner: { w: 15.2, d: 11, at: [60, 26, -10, -36] },
} as const
type Family = keyof typeof SHAPES
const FAMILIES = ['gallery', 'hall', 'corner'] as const
type Gait = 'walk' | 'run'
/** One way past a gap: where he comes into view, where he leaves it, and the doors ahead of him, nearest first. */
interface Pass { key: string; slit: Slit; spot: V3; yaw: number; dir: 1 | -1; from: number; to: number; ahead: { door: number; len: number; yaw: number }[] }
/** Someone in one situation, in seconds from its start. `at` is when he can first be seen at his door. */
interface Plan { pass: Pass; gait: Gait; enters: number; leaves: number; door: number; at: number }
interface Situation { plans: Plan[]; checks: { door: number; at: number; who: number }[] }
type Kind = 'near' | 'on' | 'near, running' | 'on, running' | 'smoke' | 'in order' | 'later first' | 'runner first'
const PAIRS: readonly Kind[] = ['in order', 'later first', 'runner first']
interface Place { house: House; slits: Slit[]; smoked: number[]; sits: Situation[] }

const routeLength = (h: House, s: number, d: Door): number => lengthOf([laneAt(h, s), ...approach(h, s, d)]) + EDGE

function makePlace(rng: Rng, family: Family, size: number, kinds: Kind[], game: GameProfile, v: Record<Gait, number>, before: V3 | null): Place {
  const on = (deg: number, w: number, d: number): [Wall, number] => {
    const k = Math.tan(Math.abs(deg) * DEG)
    return k * d < w ? ['front', -Math.sign(deg) * k * d] : [deg > 0 ? 'left' : 'right', -w / k]
  }
  for (let tries = 0; tries < 4000; tries++) {
    // Most sizes work at once. For the few that do not, look further and further away.
    // Sized by the walking pace, so the waits are alike in both games.
    const shape = SHAPES[family], k = size * (v.walk / 3.24) * (1 + (rng.range(-1, 1) * Math.min(tries, 900)) / 3000), w = shape.w * k, d = shape.d * k
    const house = buildHouse(rng, family, w, d, shape.at.map(a => on(a + rng.range(-1.5, 1.5), w, d)), game.headY), yaws = house.doors.map(o => yawTo(v3(), o.spot) / DEG)
    // Two people take the nearest door each. Someone alone may walk on, and must not come past a second gap on the way there.
    const spots = kinds.some(k => PAIRS.includes(k)) ? [0, 1, 2, 3, 4] : rng.pick([[0, 2, 4], [1, 4], [0, 3]])
    const slits = spots.flatMap((i): Slit[] => {
      const hi = i ? yaws[i - 1] - 12 : yaws[0] + 24, lo = i < 4 ? yaws[i] + 12 : yaws[3] - 24
      const deg = rng.range(lo, Math.max(lo, hi)), [wall, u] = on(deg, w, d), side = wall !== 'front'
      if (side ? u < 1.4 - d : Math.abs(u) > w - 1.4) return []
      // Seen at a slant a gap has to be wider to show as much.
      return [{ s: laneS(house, wall, u), half: 0.3 + 0.2 * Math.abs(side ? u / w : u / d) }]
    })
    const smoked = kinds.includes('smoke') ? rng.shuffle([0, 1, 2, 3]).slice(0, 2) : []
    const all = passes(house, slits, smoked, game), sits = all.length ? chain(rng, kinds.map(k => situations(k, all, smoked, v)), yaws, before) : null
    if (sits) return { house, slits, smoked, sits }
  }
  throw new Error(`no ${family} for ${kinds.join(', ')}`)
}

/** One situation out of each pool. Every gap is on the screen of someone who still looks at the door of the last fight, and nobody passes where the last one did. */
function chain(rng: Rng, pools: Situation[][], yaws: number[], before: V3 | null): Situation[] | null {
  for (let tries = 0; tries < 6; tries++) {
    const out: Situation[] = [], used = new Map<string, number>()
    let latest = before, view: number | null = null
    for (const pool of pools) {
      const fits = pool.filter(q => (!latest || dist2d(q.plans[0].pass.spot, latest) > 0.9) && q.plans.every(p => (used.get(p.pass.key) ?? 0) < 2 && (view === null || Math.abs(wrap(p.pass.yaw - view * DEG)) < VIEW * DEG)))
      if (!fits.length) break
      const sit = rng.pick(fits)
      out.push(sit)
      for (const p of sit.plans) { latest = p.pass.spot; used.set(p.pass.key, (used.get(p.pass.key) ?? 0) + 1) }
      view = yaws[sit.checks[sit.checks.length - 1].door]
    }
    if (out.length === pools.length) return out
  }
  return null
}

/** Every way past a gap that shows someone for a moment and leads to a door. */
function passes(h: House, slits: Slit[], smoked: number[], game: GameProfile): Pass[] {
  const eye = v3(0, game.eye, 0), world = new World(houseBoxes(h, slits))
  // Nobody may show through a gap while he stands behind a door.
  if (h.doors.some(d => approach(h, d.s, d).slice(1).some(p => sight(world, eye, makeBody(p), game).share > 0.2))) return []
  // The stretch of lane each gap shows. His shoulders show a little before and after his head.
  const shown = slits.map((slit): [number, number, number] => {
    const seen: number[] = []
    for (let s = slit.s - 5; s <= slit.s + 5; s += 0.1) if (world.los(eye, { ...laneAt(h, s), y: game.headY })) seen.push(s)
    return [seen[0] - 0.15, seen[seen.length - 1] + 0.15, seen.length]
  })
  return slits.flatMap((slit, i) => {
    const [a, b, n] = shown[i], yaw = yawTo(eye, onWall(h, slit.s))
    if (n < 6 || n > 23 || (b - a) * 10 > n + 4) return []
    return ([1, -1] as const).flatMap((dir): Pass[] => {
      const [from, to] = dir > 0 ? [a, b] : [b, a]
      // Once he has left the gap he is not seen again before his door.
      const hidden = (s: number): boolean => shown.every(([lo, hi], k) => k === i || hi < Math.min(to, s) - 0.3 || lo > Math.max(to, s) + 0.3)
      const ahead = h.doors.map((d, door) => ({ door, len: routeLength(h, to, d), yaw: yawTo(eye, d.spot) }))
        .filter(o => (h.doors[o.door].s - to) * dir > 0.4 && hidden(h.doors[o.door].s)).sort((p, q) => p.len - q.len)
      return ahead.some(o => !smoked.includes(o.door)) ? [{ key: `${i} ${dir}`, slit, spot: laneAt(h, from), yaw, dir, from, to, ahead }] : []
    })
  })
}

/** All situations of one kind that this house allows, with time enough between two arrivals to turn and aim. */
function situations(kind: Kind, all: Pass[], smoked: number[], v: Record<Gait, number>): Situation[] {
  const plan = (pass: Pass, gait: Gait, enters: number, n: number): Plan => {
    const leaves = enters + Math.abs(pass.to - pass.from) / v[gait]
    return { pass, gait, enters, leaves, door: pass.ahead[n].door, at: leaves + pass.ahead[n].len / v[gait] }
  }
  const out: Situation[] = []
  if (PAIRS.includes(kind)) {
    for (const a of all) for (const b of all) for (const lag of [0.4, 0.8, 1.2, 1.6]) {
      const apart = Math.abs(wrap(a.yaw - b.yaw)) / DEG
      if (a.ahead[0].door === b.ahead[0].door || apart < 18 || apart > 80) continue
      for (const [ga, gb] of kind === 'runner first' ? [['run', 'walk'], ['walk', 'run']] as const : [['walk', 'walk']] as const) {
        const p = plan(a, ga, 0.6, 0), q = plan(b, gb, 0.6 + lag, 0), [one, two] = p.at < q.at ? [p, q] : [q, p]
        if (two.at - one.at < FIGHT || two.at > 8.5 || one.at < one.leaves + 1 || one.at < two.leaves + 0.2) continue
        // Whoever has turned to the door of the first one seen still has the other gap on the screen.
        if (Math.abs(wrap(a.ahead[0].yaw - b.yaw)) > VIEW * DEG) continue
        if (kind === 'in order' ? one !== p : kind === 'later first' ? one !== q : one.gait !== 'run' || one.pass.ahead[0].len < two.pass.ahead[0].len + 0.8) continue
        out.push({ plans: [p, q], checks: [one, two].map(o => ({ door: o.door, at: o.at, who: o === p ? 0 : 1 })) })
      }
    }
    return out
  }
  const gait: Gait = kind.endsWith('running') ? 'run' : 'walk', n = kind.startsWith('near') ? 0 : 1
  for (const pass of all) {
    if (pass.ahead.length < 2 || smoked.includes(pass.ahead[1].door) || smoked.includes(pass.ahead[0].door) !== (kind === 'smoke')) continue
    const p = plan(pass, gait, 0.6, n), t = pass.ahead.map(a => p.leaves + a.len / v[gait])
    // Steps tell which way a runner went, so only his own door has to be right.
    const due = gait === 'run' || kind === 'smoke' || n === 0 ? [n] : [0, 1]
    if (t[due[0]] - p.leaves < 1 || (n === 1 && kind !== 'smoke' && t[1] - t[0] < 1.35) || t[n] - p.leaves > 6) continue
    out.push({ plans: [p], checks: due.map(k => ({ door: pass.ahead[k].door, at: t[k], who: 0 })) })
  }
  return out
}

const TIERS: readonly { families: readonly Family[]; kinds: [Kind, number][]; level: number }[] = [
  { families: ['gallery', 'hall'], kinds: [['near', 4], ['on', 6]], level: 0 },
  { families: FAMILIES, kinds: [['near', 4], ['on', 6]], level: 1 },
  { families: FAMILIES, kinds: [['near', 3], ['on', 2], ['near, running', 1], ['on, running', 4]], level: 1 },
  { families: FAMILIES, kinds: [['in order', 5], ['later first', 5]], level: 1 },
  { families: FAMILIES, kinds: [['smoke', 2], ['later first', 4], ['runner first', 4]], level: 2 },
]
const REPS = 10
/** Situations before the house changes. */
const PER_HOUSE = 2

/** What the crosshair was on when it was not on the right door in time. */
const MISSES = {
  gap: 'still at the gap',
  soon: 'on a door nobody could have reached yet',
  passed: 'on a door he had already run past',
  smoke: 'on a door closed by smoke',
  idle: 'on a door nobody was going to',
  gone: 'on a door where the time had already gone by',
  first: 'still on the door of the first of two',
  late: `on the right door for less than ${LEAD} s`,
  none: 'on no door',
} as const
type Miss = keyof typeof MISSES
/** What the player is told. The seconds are for Claude, but for the one time that is on the card: how long he was on the door. */
const say = (m: Miss, held: number): string => {
  switch (m) {
    case 'gap': return 'You still watched the gap when he could already come out'
    case 'soon': return 'You watched a door he could not have reached yet'
    case 'passed': return 'You watched a door he had already run past'
    case 'smoke': return 'You watched the smoke, but nobody comes through it'
    case 'idle': return 'You watched a door nobody was going to'
    case 'gone': return 'You held one door too long: he could already be at the next'
    case 'first': return "You were still on the first man's door when the second could come out"
    // Rounded down, so it never reads as enough.
    case 'late': return `You were on the door ${(Math.floor(held * 100) / 100).toFixed(2)} s before he could come out, not ${LEAD} s`
    case 'none': return 'Your crosshair was on no door when he could come out'
  }
}
const GROUPS: Record<Kind, string> = {
  near: 'he took the nearest door', on: 'he walked on to the next door', 'near, running': 'he ran', 'on, running': 'he ran', smoke: 'smoke in the nearest door',
  'in order': 'first seen arrived first', 'later first': 'second seen arrived first', 'runner first': 'a runner overtook a nearer walker',
}

interface Hint { rep: number; house: House; slits: Slit[]; smoked: number[] }

export const timing: SetDef = {
  skill: 'timing',
  title: 'Past the gap',
  brief: `Someone passes a gap and comes out of one of the next two doors, at the same pace. Have your crosshair on each door ${LEAD} s before he could be there, and win the fight.`,
  limit: tier => `${tier > 3 ? 'Two people: each takes the nearer one. ' : ''}${tier > 4 ? 'Nobody comes through smoke. ' : ''}${ON_DOOR_LIMIT} Stay between the crates. After a fight: back within ${BACK} s. Pass: ${BAR} of ${REPS}.`,
  about: `${REPS} situations, ${BAR} needed, in five houses. The walls are marked in metres. He keeps the pace he had at the gap; walking is silent, running is heard. For each door he may use, in order, there is a first moment he could be seen there. The crosshair must have been on that door for ${LEAD} s by then (within ${ON_DOOR} degrees of its middle to the side, at any height of the opening), up to and including the door he does use, and the player has to kill everyone and live. Everyone shoots back and the fight runs until someone is dead. When he runs, his steps tell the way, so only his own door is checked. Someone hit at the gap already is a fight, not a wait, and his doors are not checked. "Still at the gap" means the last sighting held the eyes. "Not reachable yet" means a door too far away for the time that had passed. "Time already gone" means he stayed on a door after the walker would have shown there, "the door of the first of two" that he did not turn to where the second one was due. Someone who could be there during a fight with someone else, or within ${TURN} s of it, is not checked. With two people, each uses the nearest open door ahead of him, and the order of arrival is what is tested.`,
  tiers: ['one person walking', 'as tier 1, more house shapes, quicker enemy', 'he may walk or run', 'two people walking: half the time the one seen second arrives first', 'smoke closes the nearest door, or two people: the second seen arrives first, or one runs and overtakes a nearer one who walks'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1], family = rng.pick(T.families)
    const v: Record<Gait, number> = { walk: game.rifle.speed * game.walkFrac, run: game.rifle.speed }
    // Smoke stays where it is, so those situations share a house.
    const all = rng.shuffle(T.kinds.flatMap(([k, n]) => Array.from({ length: n }, () => k))).sort((a, b) => Number(b === 'smoke') - Number(a === 'smoke'))
    const plan = rng.shuffle(Array.from({ length: REPS / PER_HOUSE }, (_, i) => all.slice(i * PER_HOUSE, (i + 1) * PER_HOUSE)))
    const scales = sizes(rng, plan.length, 0.24), misses = new Map<Miss, number>(), byKind = new Map<string, [number, number]>(), leads: number[] = []
    let good = 0, firstOk = 0, firsts = 0, secondOk = 0, seconds = 0, died = 0, left = 0, early = 0, wait = 0, onFirst = 0, onOther = 0, i = 0
    const places: Place[] = []
    for (const [n, kinds] of plan.entries()) places.push(makePlace(rng, family, scales[n], kinds, game, v, places[n - 1]?.sits[PER_HOUSE - 1].plans.at(-1)!.pass.spot ?? null))
    for (const [n, place] of places.entries()) {
      const h = place.house
      for (const [turn, sit] of place.sits.entries()) {
        const kind = plan[n][turn], front = sit.plans.reduce((a, p) => a + p.pass.yaw, 0) / sit.plans.length
        if (turn === 0) s.load(houseBoxes(h, place.slits, place.smoked.map(k => h.doors[k])), v3(), front)
        else {
          await back(s, front)
          // Nobody passes behind the player's back.
          await s.until(() => sit.plans.every(p => Math.abs(wrap(p.pass.yaw - sim.player.yaw)) < (VIEW + 4) * DEG), 5)
        }
        sim.actors = []
        sim.player.hp = 100
        if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
        const t0 = sim.time, now = (): number => sim.time - t0
        s.hint = { rep: i, house: h, slits: place.slits, smoked: place.smoked } satisfies Hint
        const foes = sit.plans.map(p => {
          const d = h.doors[p.door], from = p.pass.from - p.pass.dir * 1.5, way = steps(approach(h, from, d), p.gait)
          way[way.length - 1].look = v3()
          // On his way he looks where he goes.
          return sim.spawn({ pos: laneAt(h, from), look: laneAt(h, p.pass.to), delay: p.enters - 1.5 / v[p.gait], path: [...way, ...attack(h, d, p.gait)], brain: brainFor(T.level, { fov: 35 }) })
        })
        const read: (boolean | 'busy' | null)[] = sit.checks.map(() => null), hit = sit.plans.map(() => false), lastSeen = Math.max(...sit.plans.map(p => p.leaves))
        let on = -1, onAt = 0, strayed = false, fight = false, why = ''
        const check = (k: number): void => {
          const c = sit.checks[k], p = sit.plans[c.who], held = on === c.door ? now() - onAt : 0
          read[k] = held >= LEAD - 1e-6
          if (k) { seconds++; if (read[k]) secondOk++ } else { firsts++; if (read[k]) firstOk++ }
          if (read[k]) { leads.push(held); return }
          const view = sim.viewAngles(), eye = sim.eye(1), pair = sit.plans.length > 1, before = sit.checks.slice(0, k).find(o => o.door === on)
          // When those still about could be at the door he aims at, and how long ago the one who runs went by it.
          const due = sit.plans.flatMap((q, who) => (foes[who].alive ? q.pass.ahead.filter(a => a.door === on).map(a => q.leaves + a.len / v[q.gait] - now()) : []))
          const past = on >= 0 && !pair && p.pass.ahead.some(a => a.door === on) ? now() - p.leaves - Math.abs(h.doors[on].s - p.pass.to) / v[p.gait] : -1
          const m: Miss = on === c.door ? 'late' : before ? pair ? 'first' : 'gone'
            : on < 0 ? sit.plans.some(q => Math.abs(aimError(eye, view.yaw, view.pitch, onWall(h, q.pass.slit.s, game.headY)).yaw) < 8) ? 'gap' : 'none'
              : place.smoked.includes(on) ? 'smoke' : due.length && due.every(t => t >= 0.05) ? 'soon' : past > 0 ? 'passed' : 'idle'
          const by = m === 'soon' ? Math.min(...due) : m === 'passed' ? past : before ? now() - before.at : 0
          why ||= say(m, held)
          misses.set(m, (misses.get(m) ?? 0) + 1)
          const len = p.pass.ahead.find(a => a.door === c.door)!.len
          s.moment(`Situation ${i + 1}, when he could first be at the next door`, `Crosshair ${MISSES[m]}${on >= 0 ? ` (door ${on + 1})` : ''}${by ? `, by ${by.toFixed(1)} s` : ''}. Doors are numbered left to right. He left the gap ${(now() - p.leaves).toFixed(1)} s earlier at a ${p.gait}. Door ${c.door + 1} is ${len.toFixed(0)} m of lane from there, ${(len / v[p.gait]).toFixed(1)} s at that pace.${sit.plans.length > 1 ? ` ${c.who ? 'He was the second one seen.' : 'He was the first one seen.'}` : ''}`, foes[c.who].id)
        }
        // Only while it counts: from the last sight at a gap until the last time someone could be at a door.
        s.clock?.({ label: 'On this door', near: true, of: LEAD, left: () => LEAD - (now() - onAt), on: () => on >= 0 && now() - onAt < LEAD && now() > lastSeen && read[read.length - 1] === null && !fight })
        const end = await duel(s, foes, 600, () => {
          const aim = doorAimedAt(sim, h)
          if (aim !== on) { on = aim; onAt = now() }
          if (!inPost(sim)) strayed = true
          if (now() > lastSeen && now() < sit.checks[0].at) { wait++; if (on === sit.checks[0].door) onFirst++; else if (on >= 0) onOther++ }
          let shown = false, busy = -1
          foes.forEach((f, who) => {
            if (f.hp < 100 && now() < sit.plans[who].at - 0.5) hit[who] = true
            // Being shot at, or stepping into the room, turns him to the player.
            f.brain.fov = hit[who] ? 180 : now() > sit.plans[who].at - 0.5 ? 80 : 35
            const killed = sim.tele.actor(f.id).killedT, seen = inView(sim, f)
            if (seen) shown = true
            if (killed === null ? seen && f.brain.fov > 35 : sim.time - killed < TURN) busy = who
          })
          sit.checks.forEach((c, k) => { if (read[k] === null && !hit[c.who] && foes[c.who].alive && now() >= c.at) { if (busy >= 0 && busy !== c.who) read[k] = 'busy'; else check(k) } })
          fight = shown
          return strayed && !shown
        })
        s.clock?.(null)
        // Whoever is still about has lost him. He leaves unseen.
        if (strayed) sim.actors = sim.actors.filter(a => !a.alive || inView(sim, a))
        if (strayed) why = 'You left the crates before the fight was over'
        else if (!why && end.died) {
          // Only when it is true of whoever hit him.
          const ready = foes.every((f, who) => !sim.tele.actor(f.id).hitsOnPlayer || sit.checks.some((c, k) => c.who === who && read[k] === true) && !sit.checks.some((c, k) => c.who === who && read[k] === 'busy'))
          why = `${ready ? 'You were on his door, but he' : 'He'} killed you: ${end.lost}`
        } else if (!why && !end.won) why = 'You did not kill everyone who came out'
        const ok = why === ''
        if (ok) good++
        if (strayed) left++
        if (end.died) died++
        if (hit.some(Boolean)) early++
        const g = byKind.get(GROUPS[kind]) ?? [0, 0]
        byKind.set(GROUPS[kind], [g[0] + (ok ? 1 : 0), g[1] + 1])
        s.progress(++i, REPS, ok, why)
        await s.wait(0.4)
        await fallen(s)
      }
    }
    const facts: string[] = []
    if (firsts) facts.push(`Crosshair up ${LEAD} s early on the first door that mattered: ${firstOk} of ${firsts}.${seconds ? ` On the next one: ${secondOk} of ${seconds}.` : ''}`)
    if (misses.size) facts.push(`When it was not, it was ${[...misses].sort((a, b) => b[1] - a[1]).map(([m, c]) => `${MISSES[m]} (${c})`).join(', ')}.`)
    facts.push(`Situations won: ${[...byKind].map(([k, [a, b]]) => `${k} ${a} of ${b}`).join('; ')}.`)
    if (died) facts.push(`Died in ${died} of ${REPS} situations.`)
    if (wait) facts.push(`From the last sight at a gap until someone could first come out, the crosshair was on that first door ${Math.round((100 * onFirst) / wait)}% of the time, on other doors ${Math.round((100 * onOther) / wait)}%.`)
    if (leads.length) facts.push(`When it was in time, the crosshair had been on the door for a median ${median(leads).toFixed(1)} s.`)
    if (early) facts.push(`Situations where someone was hit at the gap already: ${early}.`)
    if (left) facts.push(`Situations in which the player left the crates: ${left}.`)
    return { pass: good >= BAR, score: `${good} of ${REPS}`, share: good / REPS, layout: family, facts }
  },

  orders: {
    first: { about: 'Where he puts the crosshair after someone has passed the gap.', options: ['the door that person can reach first', 'the door after that one', 'the gap', 'the middle door the whole time'] },
    then: { about: 'What he does when nobody comes out there.', options: ['the next door once the time is up', 'stay on the first door', 'the next door after one second'] },
    pace: { about: 'How fast he takes them to be going.', options: ['the pace seen at the gap', 'always walking', 'always running'] },
    two: { about: 'Which of two people he covers first.', options: ['whoever can arrive first', 'whoever was seen first', 'whoever is nearer to a door'] },
  },
  best: () => ({ first: 'the door that person can reach first', then: 'the next door once the time is up', pace: 'the pace seen at the gap', two: 'whoever can arrive first' }),
  rookie: { first: 'the door that person can reach first', then: 'stay on the first door', pace: 'always walking', two: 'whoever was seen first' },
  lazy: {
    'holds the first door': { first: 'the door that person can reach first', then: 'stay on the first door', pace: 'the pace seen at the gap', two: 'whoever was seen first' },
    'stares at the gap': { first: 'the gap', then: 'stay on the first door', pace: 'the pace seen at the gap', two: 'whoever was seen first' },
    'holds the middle': { first: 'the middle door the whole time', then: 'stay on the first door', pace: 'the pace seen at the gap', two: 'whoever was seen first' },
    'moves on by habit': { first: 'the door that person can reach first', then: 'the next door after one second', pace: 'always running', two: 'whoever was seen first' },
  },
  pilot(o, s) {
    const rng = s.rng.fork(), hands = new Hands(rng.fork())
    /** Someone he saw at a gap: where and when he lost them, how fast, which way, and how well he judges the distances. */
    interface Track { id: number; since: number; t: number; s: number; dir: number; speed: number; misjudge: number; index: number }
    const mind = { next: 0 }, down = new Set<number>(), passed = new Set<number>()
    let rep = -1, tracks: Track[] = [], since = 0, held = ''
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.rep === undefined) return
      if (h.rep !== rep) { rep = h.rep; tracks = []; mind.next = 0; held = ''; since = 0; down.clear(); passed.clear(); hands.reset() }
      const { house } = h, eye = sim.eye(1), walk = sim.profile.rifle.speed * sim.profile.walkFrac
      const outside = (a: Actor): boolean => Math.abs(a.pos.x) > house.w + 1.5 || a.pos.z < -house.d - 1.5
      const visible = hands.enemies(sim), out = visible.filter(a => !outside(a))
      // A glimpse can be over before he has reacted to it. He still knows what he saw.
      for (const a of hands.enemies(sim, 0.05)) if (outside(a)) {
        let t = tracks.find(q => q.id === a.id)
        if (!t) { t = { id: a.id, since: sim.time, t: 0, s: 0, dir: 0, speed: 0, misjudge: Math.exp(rng.gauss(0, 0.07)), index: tracks.length }; tracks.push(t) }
        const at = laneOf(house, a.pos), sp = speed2d(a)
        if (t.t) t.dir = Math.sign(at - t.s) || t.dir
        t.t = sim.time; t.s = at
        t.speed = o.pace === 'always walking' ? walk : o.pace === 'always running' ? sim.profile.rifle.speed : sp > walk * 1.3 ? sim.profile.rifle.speed : walk
      }
      for (const a of sim.actors) if (!a.alive) down.add(a.id)
      if ((out.length || o.first === 'the gap' || !visible.length) && shootBack(sim, hands, mind, true)) return
      const look = (key: string, p: { x: number; y: number; z: number }): void => { if (key !== held) { held = key; since = sim.time } hands.aim(sim, key, p) }
      const middle = Math.floor((house.doors.length - 1) / 2), open = tracks.filter(t => !down.has(t.id) && sim.time - t.since > 0.24)
      if (o.first === 'the middle door the whole time') { look('middle', house.doors[middle].spot); return }
      if (o.first === 'the gap') {
        const at = open[0] ? yawTo(eye, laneAt(house, open[0].s)) : sim.player.yaw, spots = h.slits.map(q => onWall(house, q.s, sim.profile.headY))
        const p = spots.reduce((a, b) => (Math.abs(wrap(yawTo(eye, b) - at)) < Math.abs(wrap(yawTo(eye, a) - at)) ? b : a))
        look(`gap ${p.x.toFixed(1)} ${p.z.toFixed(1)}`, p); return
      }
      if (!open.length) return
      const options = open.map(t => ({ t, doors: house.doors.map((d, door) => ({ door, d })).filter(q => !h.smoked.includes(q.door) && (q.d.s - t.s) * t.dir > 0.2).map(q => { const len = routeLength(house, t.s, q.d) * t.misjudge; return { door: q.door, len, at: t.t + len / t.speed } }).sort((a, b) => a.len - b.len) })).filter(q => q.doors.length)
      if (!options.length) return
      const who = options.sort((a, b) => o.two === 'whoever was seen first' ? a.t.index - b.t.index : o.two === 'whoever is nearer to a door' ? a.doors[0].len - b.doors[0].len : a.doors[0].at - b.doors[0].at)[0]
      let k = o.first === 'the door after that one' ? Math.min(1, who.doors.length - 1) : 0
      // Two people each take the nearest door, so there is no next one to go to.
      while (tracks.length === 1 && k < who.doors.length - 1 && o.then !== 'stay on the first door') {
        const over = o.then === 'the next door after one second' ? held === `door ${who.doors[k].door}` && sim.time - since > 1 : sim.time > who.doors[k].at + 0.3
        if (!over && !(o.then === 'the next door after one second' && passed.has(who.doors[k].door))) break
        passed.add(who.doors[k].door); k++
      }
      look(`door ${who.doors[k].door}`, house.doors[who.doors[k].door].spot)
    }
  },
}
