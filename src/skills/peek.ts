import type { Actor } from '../core/actor'
import { brainFor } from '../core/actor'
import { headOf, sight } from '../core/body'
import { median } from '../core/telemetry'
import { DEG, clamp, dist2d, mad, norm, sub, v3 } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import { SAME } from '../stage/looked'
import type { SetDef } from '../stage/types'

/** Four corners to a map, then a new map. */
const REPS = 12, BAR = 8, BLOCK = 4
/** Seconds for a corner, and to walk on into the next room. */
const WHOLE = 9, ON = 8
/** Share of run speed that counts as coming round at a run, and seconds two may have the player in sight together. */
const RUN = 0.7, BOTH = 0.2
/** Seconds of a lead in sight that decide a fight. A shorter one is no reason for a death. */
const FELT = 0.05
/** Half the width of a room, and the depth of the closet beside it that a second enemy looks out of at tier 5. */
const HALF = 6.5, CLOSET = 3

/** What a corner holds: one who holds the angle, one who comes round himself, two of them, or one plus another who watches the back of the room through a side door. */
type Kind = 'hold' | 'swing' | 'two' | 'door'
/** `near`: metres from the corner to him. `lead`: seconds he may have the player in sight first; less than a player can notice. */
const TIERS: { level: number; deals: Partial<Record<Kind, number>>; near: [number, number]; lead: number }[] = [
  { level: 1, deals: { hold: 12 }, near: [2.5, 3.5], lead: 0.028 },
  { level: 2, deals: { hold: 12 }, near: [2.5, 4.2], lead: 0.02 },
  { level: 3, deals: { hold: 7, swing: 5 }, near: [2.5, 4.5], lead: SAME },
  { level: 4, deals: { hold: 3, swing: 3, two: 6 }, near: [2.5, 4], lead: SAME },
  { level: 4, deals: { hold: 4, door: 8 }, near: [3, 4.5], lead: SAME },
]

/** One room and the corner at its far end. `m`: the side the opening is on. The wall in front of the opening ends at x = `edge`. */
interface Room { m: 1 | -1; kind: Kind; back: number; wall: number; thick: number; edge: number; wide: number }
/** What a look round the room tells, and when a step was last heard. */
interface Hint { rep: number; room: Room; from: { x: number; z: number }; heard: number }
interface Rep { kind: Kind; won: boolean; lead: number | null; at: number; his: number; speed: number; ran: boolean; both: number; open: number | null; steady: boolean; hit: boolean; /** Seconds in sight of the one behind the side door. */ side: number; /** He was seen late only because the player faced elsewhere. */ away: boolean }

const ms = (t: number): string => `${Math.round(Math.abs(t) * 1000)} ms`

export const peek: SetDef = {
  skill: 'peek',
  title: 'Corners',
  brief: 'Someone is behind every corner. Go round it at a run, see him before he sees you, stop, and kill him.',
  limit: tier => `${TIERS[tier - 1].deals.swing ? 'Some come round it themselves. ' : ''}Run round each corner at ${RUN * 100}% of run speed or more. A corner may take ${WHOLE} s, and the walk to the next room ${ON} s.${tier === 4 ? ` Two enemies may see you together for at most ${BOTH} s.` : tier === 5 ? ` Someone behind a side door may see you for at most ${BOTH} s, unless you kill him.` : ''} Pass: ${BAR} of ${REPS}.`,
  about: `${REPS} corners on the way through a row of rooms, ${BAR} needed. A corner counts when everyone round it is dead, the player is alive, the player had the first of them in sight no later than he had the player (${TIERS.map(t => Math.round(t.lead * 1000)).join(', ')} ms are forgiven at tiers 1 to 5), the player was at ${RUN * 100}% of run speed or more when they came into view (not asked when he is the one who swings out), the first bullet left at accurate speed, and two enemies never had them in sight together for more than ${BOTH} s, nor did someone behind a side door who was left alive. Who sees whom first is geometry: the one further from the corner does. Standing close to the wall shows as "he had the player in sight first" with a short distance to the corner. The lead is only 20 to 130 ms at a run, so it decides close duels and not all of them. Creeping out shows as a low speed. From far back a slow slice can be right in a real game; this set asks for the run. Enemies take their place at a run when the player enters the room, so their steps give side and depth. At tier 5 two of three rooms have a side door with someone behind it who looks onto the back half: there the back is the wrong place, and 4 to 5 m from the corner is far enough because the one round it stands 2.5 to 3.5 m from it.`,
  tiers: ['he holds the corner from 2.5 to 3.5 m, slow to react', 'from 2.5 to 4 m, quicker', 'quicker, and in 5 of 12 he comes round himself', 'half the corners have two, one after the other as you go round', 'two of three rooms have a side door with someone watching the back of the room'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1]
    const family = rng.pick(['corners', 'doorways', 'thick walls'] as const)
    const deal = rng.shuffle(Object.entries(T.deals).flatMap(([k, n]) => Array<Kind>(n).fill(k as Kind)))
    let rooms: Room[] = []
    const build = (first: number): void => {
      const boxes: Box[] = []
      const kinds = deal.slice(first, first + BLOCK)
      let m = rng.sign(), z = 0
      rooms = kinds.map(kind => {
        const thick = family === 'thick walls' ? rng.range(1, 1.6) : 0.3, back = z, wall = back - (kind === 'door' ? rng.range(8.1, 8.3) : rng.range(8.2, 9.4))
        z = wall - thick; m = -m as 1 | -1
        return { m, kind, back, wall, thick, edge: m * rng.range(1.6, 2.8), wide: family === 'doorways' ? rng.range(2.6, 3) : 9 }
      })
      const end = z - 9
      for (const r of rooms) {
        const jamb = r.edge + r.m * r.wide
        boxes.push(span(-r.m * HALF, r.wall, r.edge, r.wall - r.thick, 3.4))
        if (Math.abs(jamb) < HALF) boxes.push(span(jamb, r.wall, r.m * HALF, r.wall - r.thick, 3.4))
        // The side wall by the opening, with a closet behind it when someone looks out of it.
        const w = r.m * HALF, o = r.m * (HALF + 0.3), far = r.wall - r.thick
        if (r.kind !== 'door') { boxes.push(span(w, r.back, o, far, 3.4)); continue }
        // Through this gap he sees the back of the room from about 5.5 m off the corner, and nothing nearer to it.
        const d0 = r.wall + 5.2, d1 = r.wall + 3.6, out = r.m * (HALF + CLOSET), top = r.wall + 6.4, low = r.wall + 1.4
        boxes.push(span(w, r.back, o, d0, 3.4), span(w, d1, o, far, 3.4), span(o, top, out, top + 0.3, 3.4), span(o, low, out, low - 0.3, 3.4), span(out, top, out + r.m * 0.3, low, 3.4))
      }
      for (const r of rooms) boxes.push(span(-r.m * HALF, r.back, -r.m * (HALF + 0.3), r.wall - r.thick, 3.4))
      boxes.push(span(-HALF - 0.3, 0, HALF + 0.3, 0.3, 3.4), span(-HALF - 0.3, end, HALF + 0.3, end - 0.3, 3.4), span(-HALF, rooms[rooms.length - 1].wall, -HALF - 0.3, end, 3.4), span(HALF, rooms[rooms.length - 1].wall, HALF + 0.3, end, 3.4))
      // Something to look at on the side the player comes in from, too low to hide anyone.
      if (family === 'corners') for (const r of rooms) boxes.push(box(-r.m * (HALF - 0.6), r.wall + 0.6, 1.2, 1.2, 0.9, 'crate'))
      s.load(boxes, v3(-rooms[0].m * 4.5, 0, -0.8), 0)
    }
    const inSight = (a: Actor): boolean => sight(sim.world, sim.eye(1), a, game).any

    const reps: Rep[] = []
    let stuck = false, good = 0, early = 0, downs = 0, crowded = 0
    const off = sim.on(e => { if (e.type === 'step' && e.who !== 0) s.hint.heard = sim.time })
    try {
      for (const [i, kind] of deal.entries()) {
        const clear = (): Promise<boolean> => s.until(() => !sim.player.alive || !sim.actors.some(a => a.alive && inSight(a)), 60)
        if (i % BLOCK === 0) { await clear(); await fallen(s); build(i) }
        /** duel() has given the last death its beat. One on the way here needs its own. */
        const down = !sim.player.alive
        const r = rooms[i % BLOCK], m = r.m, before = rooms[i % BLOCK - 1], far = r.wall - r.thick
        // Where this room is entered: the middle of the last opening.
        const from = before ? { x: before.edge + before.m * Math.min(before.wide, HALF - Math.abs(before.edge)) / 2, z: r.back - 0.5 } : { x: -m * 4.5, z: -0.8 }
        s.hint = { rep: i, room: r, from, heard: -9 } satisfies Hint
        const put = (): void => { sim.actors = []; sim.respawn(v3(from.x, 0, from.z), 0) }
        if (sim.player.alive && !stuck) {
          const since = sim.time
          if (i % BLOCK) s.clock?.({ label: 'Go on to the next room', of: ON, left: () => ON - (sim.time - since) })
          stuck = !(await s.until(() => sim.player.pos.z < r.back - 0.4 || !sim.player.alive, ON))
        }
        if (stuck) await clear()
        if (!sim.player.alive && !down) { s.clock?.(null); await s.wait(0.7) }
        if (stuck || !sim.player.alive) put()
        sim.player.hp = 100
        if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
        sim.actors = sim.actors.filter(inSight) // dead or alive, nobody goes while he can be seen

        const post = (depth: number, k: number): Actor => {
          const x = r.edge + m * k * depth, z = far - depth, look = v3(r.edge + m * (0.3 - k * depth * 0.4), 0, r.wall + depth * 0.6), swing = kind === 'swing'
          return sim.spawn({
            pos: v3(clamp(x - m * 4, -HALF + 0.5, HALF - 0.5), 0, z), look, brain: brainFor(T.level, { fov: 70 }), delay: swing ? rng.range(0.9, 1.7) : 0.05,
            path: swing ? [{ x: r.edge - m * 1.6, z, look }, { x: r.edge + m * 2.2, z, look, strafe: true }] : [{ x, z, look }],
          })
        }
        const first = post(kind === 'door' ? rng.range(2.5, 3.5) : rng.range(...T.near), kind === 'two' ? rng.range(-0.08, 0.04) : rng.range(-0.3, 0)), bots = [first]
        if (kind === 'two') bots.push(post(rng.range(5, 6.5), rng.range(-0.58, -0.5)))
        const watcher = kind === 'door' ? sim.spawn({ pos: v3(m * (HALF + 1.5), 0, r.wall + 2.9), look: v3(m * 2, 0, r.wall + 7), brain: brainFor(5, { fov: 70 }) }) : null
        const rec = sim.tele.actor(first.id), start = sim.time, fired = sim.tele.shots.length
        let last = sim.time, fastAt = -9, open = 0, met = false, told = false, line: number | null = null
        const now: Rep = { kind, won: false, lead: null, at: 0, his: 0, speed: 0, ran: false, both: 0, open: null, steady: false, hit: false, side: 0, away: false }
        const fromCorner = (z: number, x: number): number => Math.hypot(x - r.edge, z - (z > r.wall ? r.wall : z < far ? far : z))
        s.clock?.({ label: 'Corner', of: WHOLE, left: () => WHOLE - (sim.time - start) })
        if (tier > 3) s.clock?.({ label: watcher ? 'Seen from the side door' : 'Seen by two', near: true, of: BOTH, left: () => BOTH - (watcher ? now.side : now.both), on: () => (watcher ? watcher.alive && now.side > 0 : now.both > 0) })
        const end = await duel(s, bots, 90, () => {
          const dt = sim.time - last; last = sim.time
          if (sim.speedFrac >= RUN) fastAt = sim.time
          const eyes = sim.actors.filter(b => b.alive && sim.sees(b, sim.player)), two = eyes.length > 1
          if (watcher && eyes.includes(watcher)) now.side += dt
          if (two) {
            if (now.both <= BOTH && now.both + dt > BOTH && crowded++ < 2) s.moment(`Corner ${i + 1}, in sight of two`, `Two enemies had a line to the player for ${BOTH} s. Player ${fromCorner(sim.player.pos.z, sim.player.pos.x).toFixed(1)} m from the corner.${watcher ? ' One of them stood behind the side door.' : ''}`, watcher?.id ?? bots[1].id)
            now.both += dt
          }
          if (eyes.length && now.open === null) open += dt
          if (sim.tele.shots.length > fired) now.open ??= open
          // From here the player could have seen him, whichever way the player faces.
          if (line === null && sim.player.alive && first.alive && inSight(first)) line = sim.time
          if (rec.sawPlayerT !== null && line !== null && line <= rec.sawPlayerT + T.lead) now.away = true
          if (!met && (rec.seenT !== null || rec.sawPlayerT !== null)) {
            met = true
            now.at = fromCorner(sim.player.pos.z, sim.player.pos.x); now.his = fromCorner(first.pos.z, first.pos.x); now.speed = sim.speedFrac; now.ran = sim.time - fastAt <= 0.25
          }
          if (!told && rec.seenT === null && rec.sawPlayerT !== null && sim.time - rec.sawPlayerT > T.lead) {
            told = true
            if (early++ < 3) s.moment(`Corner ${i + 1}, when he could see you`, `${now.away ? 'They had a line to each other at the same time, but the player was facing elsewhere.' : 'He had a line to the player and the player had none to him.'} When that began: player ${now.at.toFixed(1)} m from the corner, he ${now.his.toFixed(1)} m, player at ${Math.round(now.speed * 100)}% of run speed.`, first.id)
          }
          return sim.time > start + WHOLE && !bots.some(b => b.alive && inSight(b))
        })
        s.clock?.(null)
        const late = sim.time > start + WHOLE
        now.won = end.won
        if (end.first) { now.open ??= open; now.steady = end.first.steady; now.hit = end.first.hit !== null }
        // Never seen counts as seen first; dropped before he ever had a line counts as well.
        if (met) now.lead = (rec.sawPlayerT ?? sim.time) - (rec.seenT ?? sim.time)
        const later = now.lead !== null && now.lead < -T.lead, crowd = kind === 'two' && now.both > BOTH
        const killer = end.died ? sim.tele.deaths[sim.tele.deaths.length - 1].killer : null
        // The one nearer the corner is seen first. When the distances do not show that, or the player was facing elsewhere, they are left out.
        const near = now.at < now.his - 0.1 && !now.away
        const his = killer === null ? null : sim.tele.actor(killer), ahead = his === null ? 0 : (his.sawPlayerT ?? sim.time) - (his.seenT ?? sim.time)
        let why = ''
        if (killer !== null && killer === watcher?.id) why = 'The one behind the side door killed you'
        else if (killer !== null) {
          const felt = ahead <= -FELT, mine = killer === first.id
          why = felt && mine && now.away ? 'He saw you first and killed you, because you were not looking his way'
            : !end.first ? 'You were killed before you fired'
            : !end.first.steady ? 'You fired before you had stopped, and you were killed'
            : felt && mine ? `He saw you first and killed you${near ? ': you were nearer the corner than he was' : ''}`
            : crowd ? 'Two of them could see you together, and you were killed'
            : felt ? 'Another enemy saw you before you saw him, and killed you'
            : `${ahead < FELT ? 'He' : 'You saw him first, but he'} killed you: ${end.lost}`
        }
        else if (later) why = now.away ? 'He saw you first, because you were not looking his way' : near ? `He saw you first: you were nearer the corner, ${now.at.toFixed(1)} m against his ${now.his.toFixed(1)} m` : 'He saw you before you saw him'
        else if (!met && !end.won) why = `You did not get to the enemy round the corner within ${WHOLE} s`
        else if (!end.won || late) why = `You took more than ${WHOLE} s over this corner`
        else if (crowd) why = `Two of them could see you together for more than ${BOTH} s`
        else if (watcher?.alive && now.side > BOTH) why = `The one behind the side door could see you for more than ${BOTH} s`
        else if (kind !== 'swing' && !now.ran) why = `You came round the corner at only ${Math.floor(now.speed * 100)}% of run speed`
        else if (end.first && !end.first.steady) why = 'You fired your first bullet before you had stopped'
        const ok = why === ''
        if (killer !== null && downs++ < 3) {
          const k = sim.tele.actor(killer)
          s.moment(`Corner ${i + 1}, as you went down`, `${k.seenT === null ? 'The player never had him in view.' : `He had the player in view ${ms(k.sawPlayerT! - k.seenT)} ${k.sawPlayerT! < k.seenT ? 'before' : 'after'} the player had him.`} ${end.first ? `First shot after ${ms(now.open ?? 0)} in sight, at ${Math.round(end.first.speedFrac * 100)}% of run speed.` : 'No shot fired.'} In sight of two at once for ${ms(now.both)}.${watcher ? ' There was a side door with someone behind it.' : ''}`, killer)
        }
        if (ok) good++
        stuck = !end.won
        reps.push(now)
        s.progress(i + 1, REPS, ok, why)
      }
    } finally { off() }

    const facts: string[] = [], met = reps.filter(r => r.lead !== null), won = reps.filter(r => r.won), share = (a: Rep[]): string => `${a.filter(r => r.won).length} of ${a.length}`
    const late = met.filter(r => r.lead! < -T.lead), lost = late.filter(r => !r.away), away = late.filter(r => r.away), had = met.filter(r => r.lead! >= -T.lead)
    const where = (a: Rep[]): string => `player ${median(a.map(r => r.at)).toFixed(1)} m from the corner, he ${median(a.map(r => r.his)).toFixed(1)} m`
    facts.push(`Won ${won.length} of ${REPS} duels.${met.length < REPS ? ` At ${REPS - met.length} corners the one round it never came into view.` : ''}`)
    if (met.length) facts.push(`He had the player in sight first at ${late.length} of ${met.length} corners.${lost.length ? ` At ${lost.length} he had the line first (medians: ${where(lost)}, ${ms(median(lost.map(r => r.lead!)))} earlier).` : ''}${away.length ? ` At ${away.length} the line was open to both at once and the player was facing elsewhere (median ${ms(median(away.map(r => r.lead!)))}).` : ''}${had.length ? ` At the other ${had.length}: ${where(had)}, he had the player in sight ${ms(Math.max(0, median(had.map(r => r.lead!))))} later.` : ''}`)
    if (late.length >= 6 && had.length >= 6) facts.push(`Duels won when seen first: ${share(late)}. When seeing first: ${share(had)}.`)
    const mine = met.filter(r => r.kind !== 'swing')
    if (mine.length) facts.push(`Median speed when they came into view of each other, where he was holding: ${Math.round(median(mine.map(r => r.speed)) * 100)}% of run speed; at ${mine.filter(r => !r.ran).length} of ${mine.length} corners the player was not running.`)
    const opens = reps.filter(r => r.open !== null)
    if (opens.length) facts.push(`Median time in enemy sight before the first shot: ${ms(median(opens.map(r => r.open!)))}. ${opens.filter(r => !r.steady).length} of ${opens.length} first shots left while moving. ${opens.filter(r => r.hit).length} hit.`)
    const two = reps.filter(r => r.kind === 'two'), doors = reps.filter(r => r.kind === 'door'), caught = doors.filter(r => r.side > BOTH)
    if (two.length) facts.push(`In sight of two at once for more than ${BOTH} s at ${two.filter(r => r.both > BOTH).length} of ${two.length} corners with two; won ${share(two)}.`)
    if (doors.length) facts.push(`${doors.length} rooms had a side door with someone behind it. He had the player in sight for more than ${BOTH} s in ${caught.length}. Won ${share(doors)} of those rooms and ${share(reps.filter(r => r.kind === 'hold'))} without one.`)
    return { pass: good >= BAR, score: `${good} of ${REPS}`, share: good / REPS, layout: family, facts, also: opens.length >= 8 ? { stop: opens.filter(r => r.steady).length / opens.length } : {} }
  },

  orders: {
    stand: { about: 'Metres from the corner at which he goes round it, or waits.', min: 0.5, max: 8 },
    cross: { about: 'How he goes round.', options: ['run', 'walk', 'waits for the enemy to come'] },
    shoot: { about: 'What he does with his feet when he sees someone.', options: ['stops, then shoots', 'shoots on the run'] },
    door: { about: 'What he does when the room has a side door that looks onto its back half.', options: ['stays out of its line', 'ignores it'] },
  },
  best: () => ({ stand: 7.5, cross: 'run', shoot: 'stops, then shoots', door: 'stays out of its line' }),
  rookie: { stand: 1, cross: 'walk', shoot: 'stops, then shoots', door: 'ignores it' },
  lazy: {
    'hugs the corner': { stand: 0.8, cross: 'run', shoot: 'stops, then shoots', door: 'stays out of its line' },
    'creeps out': { stand: 7.5, cross: 'walk', shoot: 'stops, then shoots', door: 'stays out of its line' },
    'waits for him': { stand: 7.5, cross: 'waits for the enemy to come', shoot: 'stops, then shoots', door: 'stays out of its line' },
    'runs and guns': { stand: 7.5, cross: 'run', shoot: 'shoots on the run', door: 'stays out of its line' },
  },
  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
    let rep = -1, set = false, past = false, nextAt = 0, from = 0, side = 1
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.rep === undefined) return
      const { room: r } = h, m = r.m, p = sim.player, eye = sim.eye(1)
      if (h.rep !== rep) { rep = h.rep; set = false; past = false; side = 1; nextAt = 0; from = 0; hands.reset() }
      const foe = hands.enemies(sim).find(a => sim.world.los(eye, headOf(a, sim.profile)))
      if (foe) {
        const head = headOf(foe, sim.profile), off = hands.aim(sim, foe.id, head, true), run = o.shoot === 'shoots on the run'
        if (Math.abs(p.pos.x) > HALF - 1) side = p.pos.x * m > 0 ? -1 : 1
        if (run) hands.push(sim, m * side, 0); else hands.counter(sim)
        const size = Math.atan2(sim.profile.headR, dist2d(eye, head)) / DEG
        if (sim.time >= nextAt && off < size * 1.1 && (run || sim.steady)) { hands.tap(sim); nextAt = sim.time + 0.17 }
        return
      }
      if (p.pos.z > r.back - 0.4) { hands.aim(sim, 'ahead', v3(h.from.x, sim.profile.headY, r.back - 6), true); hands.go(sim, h.from.x, r.back - 0.8); return }
      if (from === 0) from = sim.time
      // Crosshair just past the edge, at head height.
      const edge = v3(r.edge + m * 0.1, sim.profile.headY, m * (p.pos.x - r.edge) > 0 ? r.wall - r.thick : r.wall)
      hands.aim(sim, 'edge', mad(edge, norm(sub(edge, { ...eye, y: edge.y })), 3), true)
      const deep = Math.min(Number(o.stand), r.back - r.wall - 0.9, r.kind === 'door' && o.door === 'stays out of its line' ? 4.3 : 9)
      if (!set) { set = hands.go(sim, r.edge - m * (0.8 + 0.12 * deep), r.wall + deep, 'run', 0.25); return }
      // Steps that go on for longer than taking a post does mean that he is coming.
      const coming = sim.time - h.heard < 0.6 && sim.time - from > 1
      if (o.cross === 'waits for the enemy to come' || coming) { hands.still(sim); return }
      const walk = o.cross === 'walk'
      past ||= m * p.pos.x > HALF - 0.7 || m * (p.pos.x - r.edge) > r.wide + 1
      if (past) hands.go(sim, r.edge + m * Math.min(r.wide / 2, 1.6), r.wall - r.thick - 0.5, walk ? 'walk' : 'run')
      else hands.push(sim, m, 0, walk)
    }
  },
}
