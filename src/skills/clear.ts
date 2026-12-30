import { brainFor } from '../core/actor'
import type { Actor } from '../core/actor'
import { aimError, eyeOf, headOf, makeBody, sight } from '../core/body'
import type { Body } from '../core/body'
import type { GameProfile } from '../core/profile'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, dist2d, v3, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import { NOTICE, noticed } from '../stage/looked'
import type { SetDef } from '../stage/types'

const REPS = 12
const BAR = 8
/** Rooms one behind the other before the building changes. */
const BLOCK = 3
/** Of each kind of room at tier 5, so that one habit for both cannot pass. */
const EACH = 4
/** Places per room, seconds open to two or more unchecked places, seconds per place on top of the running, enemies and how sharp they are. */
const TIERS = [
  { places: 3, open: 0.9, each: 2, enemies: [0, 1, 1], level: 1 },
  { places: 4, open: 0.4, each: 0.6, enemies: [0, 1, 1], level: 2 },
  { places: 4, open: 0.4, each: 0.6, enemies: [0, 1, 1], level: 3 },
  { places: 5, open: 0.4, each: 0.6, enemies: [0, 1, 1, 2], level: 4 },
  { places: 5, open: 0.4, each: 0.6, enemies: [0, 1, 1, 2], level: 4 },
] as const
/** Seconds after a heard reload starts in which he has to be dead: the reload itself and a moment to get the gun up. */
const AFTER_RELOAD = 0.6
const windowOf = (game: GameProfile): number => Math.round((game.rifle.reload + AFTER_RELOAD) * 100) / 100
/** Share of the player that has to show before a place counts as able to see them. Bots use the same. */
const SHOWING = 0.15
/** Degrees between crosshair and head height at a place for it to count as already aimed at. */
const PLACED = 8
/** Metres. An unchecked place nearer than this should be looked at before a farther one. */
const CLOSE = 5
/** Seconds until the clock starts for someone who does not walk in. */
const START = 6
/** Seconds after the time is up until whoever is left comes to look for the player, and until the set stops waiting for the room. */
const COMES = 2
const PATIENCE = 6
/** Degrees to each side that are on the screen. */
const SCREEN = 52

interface Place { at: V3; /** Where to stand to open it with the others still shut. */ from: V3 }
interface Room {
  boxes: Box[]
  places: Place[]
  /** The way in. The clock starts here. */
  gate: V3
  /** From the gate to where the first place opens. */
  via: V3[]
  /** Inside, where everything is open at once. */
  middle: V3
  /** Where the people in it look: the way in. */
  look: (at: V3) => V3
  /** The way out, to the next gate. */
  leave: V3[]
  /** Where the next room starts, and which side it leaves by. */
  exit: V3
  m: 1 | -1
  /** Length of the way that opens one place at a time. */
  metres: number
}
type Family = 'one corner' | 'doorway' | 'side rooms'

const H = 2.8

/** A room is drawn for a player who comes in on the right. `m` = -1 mirrors it. It hangs on the way out of the one before. */
function build(family: Family, m: 1 | -1, rng: Rng, count: number, prev: Room | null, last: boolean): Room {
  const top = 5.6, bend = 1.3
  const door = family === 'one corner' ? { x: 4, z: 5.2 } : family === 'doorway' ? { x: 3.4, z: 4.6 } : { x: 0, z: top - bend / 2 }
  const o = prev ? { x: prev.exit.x - m * door.x, z: prev.exit.z - door.z } : v3()
  const P = (x: number, z: number): V3 => v3(o.x + m * x, 0, o.z + z)
  const S = (x0: number, z0: number, x1: number, z1: number, h = H, mat: Box['mat'] = 'wall'): Box => span(o.x + m * x0, o.z + z0, o.x + m * x1, o.z + z1, h, mat)
  /** A wall along x with a gap in it, or none. */
  const pierced = (x0: number, x1: number, z0: number, z1: number, gap: number | null): Box[] => (gap === null ? [S(x0, z0, x1, z1)] : [S(x0, z0, gap - 0.7, z1), S(gap + 0.7, z0, x1, z1)])
  const j = (r: number): number => rng.range(-r, r)
  let boxes: Box[], places: Place[], via: V3[], middle: V3, leave: V3[], exit: V3, look = (_: V3): V3 => P(0, 0)
  if (family === 'one corner') {
    // Places spread like a fan around one wall end. Walking round it at a distance opens them one by one.
    const fan = (deg: number, r: number, back: number): Place => {
      const a = (deg + j(4)) * DEG, stand = (180 - deg + 10) * DEG
      return { at: P(Math.cos(a) * r, -Math.sin(a) * r), from: P(Math.cos(stand) * back, Math.sin(stand) * back) }
    }
    places = [fan(130, 5.4, 3), fan(100, 7.4, 3), fan(71, 6.2, 3), fan(41, 5.6, 3), { at: P(3.7 + j(0.3), -1.1), from: P(-2.7, -0.5) }]
    boxes = [S(0, 0, 7, -0.3), S(-5.4, 5.4, -5, -9), S(7, 5.4, 7.4, -9), S(2.4, 5, 2.7, 2.1), ...pierced(-5, 7, 5, 5.4, prev ? door.x : null), ...pierced(-5.4, 7.4, -9, -9.4, last ? null : 5.2)]
    via = [P(3.4, 1.2), P(2.2, 1.1)]; middle = P(-1.4, -1.6); exit = P(5.2, -9.2); leave = [P(-1.6, 0), exit]
  } else if (family === 'doorway') {
    const w = rng.range(4.1, 4.7), d = rng.range(7.2, 8.2)
    places = [
      { at: P(-w + 0.8, -d + 0.8), from: P(1.7, 1.9) }, { at: P(w - 0.8, -d + 0.8), from: P(-0.2, 1.9) },
      { at: P(-w + 0.8, -1.3), from: P(0.75, -0.15) }, { at: P(w - 0.8, -1.3), from: P(-0.8, -0.5) },
      { at: P(0.1, -5.7), from: P(-2.2, -4.3) },
    ]
    boxes = [
      S(-5.4, 0, -1.25, -0.6), S(1.25, 0, 5.4, -0.6), ...pierced(-5.4, 5.4, 4.4, 4.8, prev ? door.x : null), S(-5.4, 4.4, -5, 0), S(5, 4.4, 5.4, 0), S(2.4, 4.4, 2.6, 2),
      S(-w - 0.4, -0.6, -w, -d), S(w, -0.6, w + 0.4, -d), ...pierced(-w - 0.4, w + 0.4, -d, -d - 0.4, last ? null : 1.9), S(-0.65, -4, 0.65, -5, 2.2, 'crate'),
    ]
    via = [P(3.2, 1.4), P(2.5, 1.3)]; middle = P(0, -2.2); exit = P(1.9, -d - 0.2); leave = [P(1.9, -2.8), exit]
  } else {
    // A passage with bays facing each other. From one wall the bay across opens early and the one beside you stays shut.
    // Down the middle both open together, and the next two before those are checked. With four places there is less to
    // check, so the bays are shorter and closer: running past them turning from post to post must not be enough.
    const [gap, more, half, off, back] = count === 4 ? [1.6, 0.15, 0.6, 0.1, 2.3] : [2.1, 0.4, 0.75, 0.2, 2.7]
    const a = -1.6 + j(0.25), b = a + j(off), c = a - gap - rng.range(0, more), e = c + j(off), end = Math.min(c, e) - 3
    places = [
      { at: P(-2.3, a), from: P(1.05, a + back) }, { at: P(2.3, b), from: P(-1.05, b + back) },
      { at: P(2.3, e), from: P(-1.05, e + back) }, { at: P(-2.3, c), from: P(1.05, c + back) },
      { at: P(-3.3, end + 0.75), from: P(1.05, end + 1.9) },
    ]
    // The passage before it joins from the side, round a bend.
    const open = prev ? -prev.m * m : 0
    const side = (X: 1 | -1, bays: number[]): Box[] => {
      const out: Box[] = [], x = X * 1.5
      let z = open === X ? top - bend : top
      for (const q of bays) { out.push(S(x, z, x + X * 2, q + half), S(x + X * 1.5, q + half, x + X * 2, q - half)); z = q - half }
      out.push(S(x, z, x + X * 2, end + (X < 0 ? 1.5 : last ? -0.4 : bend)))
      return out
    }
    boxes = [...side(-1, [a, c]), ...side(1, [b, e]), S(-1.5, top, 1.5, top + 0.4), S(-4.4, end, 1.5, end - 0.4), S(-4.4, end, -4, end + 1.9), S(-4, end + 1.5, -3.5, end + 1.9)]
    via = []; middle = P(0, c + 0.6); exit = P(3, end + bend / 2); leave = [P(0.8, end + bend / 2), exit]; look = at => v3(o.x, 0, at.z + 1.2)
  }
  // With four places, the ones that open together stay. The rest are easy to run past, turning from post to post.
  const drop = rng.shuffle(count !== 4 || family === 'one corner' ? [0, 1, 2, 3, 4] : family === 'doorway' ? [4] : [1, 2, 4]).slice(0, 5 - count)
  places = places.filter((_, i) => !drop.includes(i))
  const gate = P(door.x, prev ? door.z : door.z - 1), way = [gate, ...via, ...places.map(p => p.from)]
  const metres = way.slice(1).reduce((d, p, i) => d + dist2d(p, way[i]), 0)
  return { boxes, places, gate, via, middle, look, leave, exit, m, metres }
}

/** One place as the set tracks it. `body` is whoever is there, or stands in for him, so an empty place is judged like a full one. */
interface Track { body: Body; bot: Actor | null; opened: number; placed: boolean; /** Seconds the place had a line to the player while unchecked. */ shown: number; looked: number; done: number }

interface Hint { rep: number; /** The floor plan. The posts show through the walls. */ room: Room; /** From here to where the first place opens. */ way: V3[]; /** The middle of the room he comes from, clear of its walls. */ back: V3; /** Where a reload was heard. */ heard: V3 | null }

/** Whether someone standing there has a line to enough of the player to start on them. */
const showsTo = (sim: Sim, b: Body): boolean => sight(sim.world, eyeOf(b, sim.profile), sim.player, sim.profile).share >= SHOWING
/** Whether a place is red. Someone who is already on the player goes on shooting at a sliver of them. */
const seesPlayer = (sim: Sim, t: Track): boolean => {
  const on = t.bot?.target
  return showsTo(sim, t.body) || (!!on && on.id === 0 && on.lost <= 0.12)
}
const share = (n: number, of: number): number => (of ? n / of : 0)
/** A time over its limit, in print. Rounding must not make the two look the same. */
const over = (t: number, limit: number): string => Math.max(t, limit + 0.01).toFixed(2)
const cent = (t: number): number => Math.round(t * 100) / 100

export const clear: SetDef = {
  skill: 'clear',
  title: 'Rooms',
  brief: 'Posts mark where someone may stand. Bring each near the middle of your screen and shoot whoever is there. Orange: to do. Red: he could see you. Green: done. All green: next room.',
  limit: (tier, game) => `${tier < 5 ? `The clock starts when you walk in, or after ${START} s.` : 'Each room has a clock.'} At most ${TIERS[tier - 1].open} s a room in view of two red places. ${tier < 5 ? `Pass: ${BAR} of ${REPS}.` : `If someone reloads, kill him within ${windowOf(game).toFixed(2)} s. Pass: ${EACH} of ${REPS / 2} with a reload and ${EACH} of ${REPS / 2} without.`}`,
  about: `${REPS} rooms, ${BLOCK} to a building, ${BAR} needed. A room counts when every place was looked at (near the middle of the screen, at any height) or the enemy there killed, the player lived, was open to two or more unchecked places for less than the limit in total, and the room was done in time. The time is what running the shortest careful way takes, plus some seconds per place. It starts at the way in, or after ${START} s, and stands still while an enemy is on the screen. ${COMES} s after it runs out, whoever is left comes to look for the player. Walking into the middle shows as a long time open to several places. Creeping shows as rooms over the time limit. Turning to a place only after it opened shows as few places already under the crosshair. Every enemy shoots back. The player is told of red places: those are the unchecked ones with a line to the player, and a place with a living enemy stays unchecked until he is dead, looked at or not. Someone left alive stays where he is, marked, and can kill the player in a later room. At tier 5, in half of the rooms the one enemy is heard reloading as the player comes in: he is alone and cannot shoot until he is done, and the room counts only when he is killed by ${AFTER_RELOAD} s after that. Being open to other places does not matter there. ${EACH} of ${REPS / 2} are needed of each kind.`,
  tiers: [
    '3 places, 0.9 s open to several, running time plus 2 s a place, slow enemies', '4 places, 0.4 s, 0.6 s a place', '4 places, 0.4 s, 0.6 s a place, sharper enemies',
    '5 places, 0.4 s, 0.6 s a place, up to two enemies', 'as tier 4, but in half of the rooms the only enemy is heard reloading and has to be reached before he is done',
  ],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1]
    const family = rng.pick(['one corner', 'doorway', 'side rooms'] as const)
    const loud = rng.shuffle(Array.from({ length: REPS }, (_, i) => tier === 5 && i < REPS / 2))
    const lastPlace = rng.shuffle([true, true, true, true, false, false])
    const window = windowOf(game)
    let good = 0, goodLoud = 0, slow = 0, wide = 0, died = 0, diedWide = 0, strays = 0, lateLoud = 0, skipped = 0, most = 0, closeOpen = 0, farFirst = 0, told = 0, toldDeath = 0
    const opens: number[] = [], times: number[] = [], limits: number[] = [], aimed: number[] = [], turned: number[] = []
    let opened = 0, single = 0, rooms: { room: Room; tracks: Track[] }[] = []
    const inSight = (a: Actor): boolean => a.alive && !a.hidden && sight(sim.world, sim.eye(1), a, game).any
    const onScreen = (a: Actor): boolean => Math.abs(aimError(sim.eye(1), sim.viewAngles().yaw, 0, a.pos).yaw) <= SCREEN && inSight(a)
    /** A new building with everyone already in it. */
    const enter = (first: number): void => {
      const plan: Room[] = []
      for (let k = 0; k < BLOCK; k++) plan.push(build(family, rng.sign(), rng, T.places, plan[k - 1] ?? null, k === BLOCK - 1))
      s.load(plan.flatMap(r => r.boxes), plan[0].gate, plan[0].via[0] ? yawTo(plan[0].gate, plan[0].via[0]) : 0)
      rooms = plan.map((room, k) => {
        const n = room.places.length
        // Whoever reloads is mostly in the last place, where checking everything on the way takes too long.
        const at = loud[first + k] ? [lastPlace.pop() ? n - 1 : rng.int(0, n - 2)] : rng.shuffle(room.places.map((_, q) => q)).slice(0, rng.pick(T.enemies))
        return { room, tracks: room.places.map((p, q): Track => {
          const bot = at.includes(q) ? sim.spawn({ pos: p.at, look: room.look(p.at), brain: brainFor(T.level), hidden: k > 0 }) : null
          return { body: bot ?? makeBody(p.at), bot, opened: -1, placed: false, shown: 0, looked: 0, done: -1 }
        }) }
      })
    }
    for (let i = 0; i < REPS; i++) {
      const k = i % BLOCK, fresh = k === 0 || !sim.player.alive
      if (k === 0) enter(i)
      const { room, tracks } = rooms[k], foes = tracks.flatMap(t => t.bot ?? []), next = rooms[k + 1]?.room, n = room.places.length
      if (!sim.player.alive) {
        const here = new Set(rooms.slice(k).flatMap(r => r.tracks.map(t => t.bot)))
        sim.actors = sim.actors.filter(a => here.has(a))
        sim.respawn(room.gate, yawTo(room.gate, room.via[0] ?? room.places[0].from))
      }
      sim.player.hp = 100
      for (const f of foes) f.hidden = false
      if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
      const hint: Hint = { rep: i, room, way: [...(fresh ? [] : [...rooms[k - 1].room.leave, room.gate]), ...room.via], back: fresh ? room.gate : rooms[k - 1].room.middle, heard: null }
      s.hint = hint as unknown as Record<string, unknown>
      const foe = loud[i] ? foes[0] : null
      const limit = cent(room.metres / game.rifle.speed + n * T.each), came = sim.time
      let began = -1, last = sim.time, fought = 0, open = 0, now = 0, max = 0, reload = -1, noted = false
      if (!foe) {
        s.clock?.({ get label() { return `Looked at ${tracks.filter(t => t.done >= 0).length} of ${n}. Room` }, of: limit, left: () => (began < 0 ? limit : limit - (sim.time - began - fought)) })
        s.clock?.({ label: 'Two places see you', of: T.open, near: true, on: () => now >= 2, left: () => T.open - open })
      }
      /** Whoever was left alive in the rooms before. They count for nothing here, but they still shoot. */
      const behind = rooms.slice(0, k).flatMap(r => r.tracks).filter(t => t.bot?.alive && sim.actors.includes(t.bot))
      let red: Track[] = [], shown = sim.time
      /** After a death the marks stay as they were. */
      const isRed = (t: Track): boolean => (sim.player.alive ? seesPlayer(sim, t) : red.includes(t))
      const mark = (showing: Track[]): void => {
        const here = showing.filter(t => t.done < 0), strays = behind.filter(t => t.bot!.alive)
        now = here.length; shown = sim.time
        red = [...here, ...strays.filter(isRed)]
        s.places?.([...tracks, ...strays].map(t => ({ at: { ...t.body.pos }, state: t.done >= 0 ? 'seen' : red.includes(t) ? 'sees' : 'open' })))
      }
      /** The marks once the room is decided. */
      const settle = (): void => {
        for (const t of tracks) if (t.done < 0 && t.bot && !t.bot.alive) t.done = sim.time
        mark(tracks.filter(t => t.done < 0 && isRed(t)))
      }
      const look = (): void => {
        const dt = sim.time - last
        if (dt < 0.03) return
        last = sim.time
        const eye = sim.eye(1), v = sim.viewAngles()
        const showing: Track[] = []
        if (sim.actors.some(onScreen)) fought += dt
        for (const t of tracks) {
          if (t.done >= 0) continue
          if (t.bot && !t.bot.alive) { t.done = sim.time; continue }
          if (seesPlayer(sim, t)) { showing.push(t); t.shown += dt }
          if (t.opened < 0 && sim.world.los(eye, headOf(t.body, game))) { t.opened = sim.time; t.placed = aimError(eye, v.yaw, v.pitch, headOf(t.body, game)).total <= PLACED }
          t.looked += dt * noticed(sim, t.body)
          if (!t.bot && t.looked >= NOTICE) t.done = sim.time
        }
        mark(showing)
        max = Math.max(max, showing.length)
        for (const t of tracks) {
          if (t.done !== sim.time || foe) continue
          const mine = dist2d(eye, t.body.pos), near = Math.min(...showing.filter(o => o !== t && o.done < 0 && o.shown >= 0.2).map(o => dist2d(eye, o.body.pos)))
          if (Math.min(mine, near) > CLOSE || near === Infinity) continue
          closeOpen++
          if (near < mine - 1) farFirst++
        }
        if (showing.length < 2) return
        open += dt
        if (open > T.open && !noted && !foe && told < 3) {
          noted = true; told++
          s.moment(`Room ${i + 1}, on the way in`, `${showing.length} unchecked places had a line to the player at once (${showing.map(t => `${dist2d(eye, t.body.pos).toFixed(1)} m`).join(', ')} away). Open to two or more for ${open.toFixed(2)} s so far, limit ${T.open} s. Speed ${Math.round(sim.speedFrac * 100)}% of run.`, showing.find(t => t.bot)?.bot?.id ?? null)
        }
      }
      /** Back along the careful way in. Each stretch of it is open floor. */
      const comeOut = (): void => tracks.forEach((t, q) => {
        if (!t.bot?.alive) return
        t.bot.brain.fov = 180 // he looks for the player, so nobody can stand beside him unseen
        // Two who can only see a shoulder of each other would shoot at the edge between them for ever.
        if (fought > 4) t.bot.brain.stopToShoot = false
        if (!t.bot.path.length) t.bot.path = [...room.places.slice(0, q + 1).reverse().map(p => p.from), ...[...room.via].reverse(), room.gate].map(p => ({ x: p.x, z: p.z }))
      })
      let left = false
      mark([])
      await s.until(() => {
        if (began < 0 && (sim.time - came >= START || (dist2d(sim.player.pos, room.gate) < 1.2 && sim.speedFrac > 0.1))) began = sim.time
        if (foe && began >= 0 && reload < 0) {
          // An empty gun: he turns and aims, and cannot fire until he is done.
          reload = sim.time; hint.heard = { ...foe.pos }; foe.nextShot = sim.time + game.rifle.reload
          s.clock?.({ label: 'Kill the one reloading', of: window, left: () => window - (sim.time - reload) })
          sim.emit({ type: 'cue', name: 'voice', pos: { ...sim.player.pos }, text: 'One left in there, reloading' })
          sim.emit({ type: 'reload', who: foe.id })
        }
        if (began >= 0 && sim.time - began > (foe ? window : limit) + COMES + Math.min(fought, 4)) comeOut()
        look()
        left = !!next && dist2d(sim.player.pos, next.gate) < 1
        return !sim.player.alive || left || (foe ? !foe.alive : tracks.every(t => t.done >= 0)) || (began >= 0 && sim.time - began - fought > (foe ? window : limit) + PATIENCE)
      }, 60)
      const spent = began < 0 ? 0 : sim.time - began - fought
      const finish = async (): Promise<string> => {
        const { lost } = await duel(s, sim.actors.filter(inSight), 30, () => { if (sim.time - shown >= 0.03) settle(); return !sim.actors.some(inSight) })
        settle()
        return lost
      }
      // What follows is a fight, and no limit runs in it.
      s.clock?.(null)
      settle()
      const lost = await finish()
      const alive = sim.player.alive, rest = tracks.filter(t => t.done < 0 && (!t.bot || t.bot.alive))
      const standing = rest.filter(t => t.bot && t.looked >= NOTICE).length, unseen = rest.length - standing, undone = rest.length
      const what = [unseen ? `${unseen} ${unseen === 1 ? 'place' : 'places'} not looked at` : '', standing ? `${standing} ${standing === 1 ? 'enemy' : 'enemies'} still alive` : ''].filter(Boolean).join(' and ')
      const killer = alive ? null : sim.tele.deaths[sim.tele.deaths.length - 1], stray = !!killer && !tracks.some(t => t.bot?.id === killer.killer)
      const byStray = `Someone you left alive in ${rooms[k - 1]?.tracks.some(t => t.bot?.id === killer?.killer) ? 'the last' : 'an earlier'} room killed you`
      if (!alive) { died++; if (max >= 2) diedWide++ }
      if (stray) strays++
      let why = ''
      if (foe) {
        const took = foe.alive ? Infinity : sim.tele.actor(foe.id).killedT! - reload, inTime = alive && took <= window
        if (!inTime) {
          why = !alive ? (stray ? byStray : 'He finished reloading before you got him, and killed you')
            : foe.alive ? (left ? 'You left the room while the one reloading was still alive' : 'Time ran out while the one reloading was still alive')
              : `You killed him ${over(took, window)} s after he began to reload. The limit is ${window.toFixed(2)} s`
          if (++lateLoud <= 2) s.moment(`Room ${i + 1}, after the reload`, `The enemy started reloading ${(sim.time - reload).toFixed(1)} s before this and was ready after ${game.rifle.reload} s. ${stray ? 'Someone left alive in an earlier room killed the player.' : alive ? 'He was not dead in time.' : 'He killed the player.'} He was the only one in this room.`, killer?.killer ?? foe.id)
        }
      } else {
        const late = spent > limit
        opens.push(open); most = Math.max(most, max)
        if (open > T.open) wide++
        if (alive) { times.push(spent); limits.push(limit); if (undone) skipped++; if (late) slow++ }
        for (const t of tracks) {
          if (t.opened < 0) continue
          opened++
          if (!tracks.some(q => q !== t && q.opened >= 0 && Math.abs(q.opened - t.opened) < 0.2)) single++
          const took = t.done < 0 ? Infinity : t.done - t.opened
          if (t.placed) aimed.push(took); else turned.push(took)
        }
        if (!alive) {
          why = stray ? byStray : red.length >= 2 ? `He killed you while ${red.length} red places could see you` : `He killed you: ${lost}`
          if (toldDeath++ < 2) s.moment(`Room ${i + 1}, as you were killed`, `${stray ? 'The killer was left alive in an earlier room. ' : ''}${now} unchecked places had a line to the player, at most ${max} in this room. Crosshair ${Math.round(killer?.err?.total ?? 90)} deg from the nearest visible enemy's head.`, killer?.killer ?? null)
        } else if (undone) why = `${left ? 'You left the room' : spent > limit ? 'Time ran out' : 'The room ended'} with ${what}`
        else if (open > T.open) why = `Two or more red places could see you for ${over(open, T.open)} s in all. The limit is ${T.open.toFixed(2)} s`
        else if (late) why = `You took ${over(spent, limit)} s for the room. The limit was ${limit.toFixed(2)} s`
      }
      const ok = why === ''
      if (ok) { good++; if (foe) goodLoud++ }
      s.progress(i + 1, REPS, ok, why)
      if (!next && alive) { await s.wait(0.5); await finish(); await fallen(s) }
    }
    s.places?.(null)
    const quiet = opens.length, goodQuiet = good - goodLoud, facts: string[] = []
    const after = (a: number[]): string => (median(a) === Infinity ? 'mostly not at all' : `typically ${median(a).toFixed(2)} s after it opened`)
    facts.push(`Open to 2 or more red places for ${median(opens).toFixed(2)} s in a typical room, limit ${T.open.toFixed(2)} s. Over the limit in ${wide} of ${quiet}. Most at once: ${most}.`)
    if (times.length) facts.push(`Typical time for a room without the fights: ${median(times).toFixed(1)} s, typical limit ${median(limits).toFixed(1)} s. ${slow} not done in time.${skipped ? ` ${skipped} left with places not checked.` : ''}`)
    facts.push(`Crosshair already on the place as it opened: ${aimed.length} of ${opened}.${aimed.length >= 6 && turned.length >= 6 ? ` Then it was checked ${after(aimed)}, otherwise ${after(turned)}.` : ''}`)
    if (died) facts.push(`The player was killed in ${died} of ${REPS} rooms, in ${diedWide} of them after 2 or more red places had been open at once.${strays ? ` In ${strays} the killer was someone left alive in an earlier room.` : ''}`)
    if (closeOpen >= 3) facts.push(`${closeOpen} times a place within ${CLOSE} m was open together with another one. The farther one was checked first ${farFirst} times.`)
    if (tier === 5) facts.push(`An enemy was heard reloading in ${REPS - quiet} rooms. Killed within ${window.toFixed(2)} s in ${goodLoud} of them. Quiet rooms: ${goodQuiet} of ${quiet}.`)
    // The card of tier 5 asks for some of each kind, so the total says nothing there.
    const but = tier < 5 || (goodLoud >= EACH && goodQuiet >= EACH) ? '' : goodLoud < EACH && goodQuiet < EACH ? `, ${EACH} of each kind needed`
      : `, only ${goodLoud < EACH ? `${goodLoud} of ${REPS - quiet} with` : `${goodQuiet} of ${quiet} without`} a reload (${EACH}\u00a0needed)`
    // Whoever stands still opens a few places, all one at a time. That says nothing about peeking.
    const also = { placement: share(aimed.length, opened), ...(opened >= REPS && { peek: share(single, opened) }) }
    return { pass: good >= BAR && !but, score: `${good} of ${REPS}${but}`, share: good / REPS, layout: family, facts, also }
  },

  orders: {
    entry: { about: 'Where he walks to look into a room.', options: ['opens one place at a time', 'straight into the middle'] },
    pace: { about: 'How fast he moves between places.', options: ['run, stop when a place opens', 'walk and wait at each place', 'run without stopping'] },
    crosshair: { about: 'Where he aims before a place opens.', options: ['under the next post', 'straight ahead'] },
    reload: { about: 'What he does when he hears the only one in the room reload.', options: ['runs straight at him', 'keeps clearing in order'] },
  },
  best: () => ({ entry: 'opens one place at a time', pace: 'run, stop when a place opens', crosshair: 'under the next post', reload: 'runs straight at him' }),
  rookie: { entry: 'straight into the middle', pace: 'run, stop when a place opens', crosshair: 'straight ahead', reload: 'keeps clearing in order' },
  lazy: {
    'runs into the middle': { entry: 'straight into the middle', pace: 'run without stopping', crosshair: 'under the next post', reload: 'runs straight at him' },
    'creeps': { entry: 'opens one place at a time', pace: 'walk and wait at each place', crosshair: 'under the next post', reload: 'runs straight at him' },
  },
  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.24, error: 0.3 })
    let rep = -1, done: number[] = [], leg = 0, checkedAt = -1, heardAt = -1, pauseTo = 0, inside = false, shotAt = 0, stuck = 0, round: V3 | null = null
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.rep === undefined) return
      if (h.rep !== rep) { rep = h.rep; done = []; leg = 0; checkedAt = -1; heardAt = -1; pauseTo = 0; inside = false; shotAt = 0; stuck = 0; round = null; hands.reset() }
      const eye = sim.eye(1), gait = o.pace === 'walk and wait at each place' ? 'walk' : 'run', places = h.room.places
      const head = (k: number): V3 => ({ ...places[k].at, y: sim.profile.headY })
      const seen = (k: number): boolean => sim.world.los(eye, head(k))
      const foe = hands.enemies(sim)[0]
      if (foe) {
        const off = hands.aim(sim, `foe${foe.id}`, hands.head(sim, foe), true)
        hands.counter(sim)
        if (off < 1.1 && sim.steady && sim.time >= shotAt) { hands.tap(sim); shotAt = sim.time + 0.15 }
        return
      }
      if (h.heard && heardAt < 0) heardAt = sim.time + 0.3
      const rush = h.heard && heardAt > 0 && sim.time >= heardAt && o.reload === 'runs straight at him' ? places.findIndex(p => dist2d(p.at, h.heard!) < 0.5) : -1
      const left = places.map((_, k) => k).filter(k => !done.includes(k))
      if (!left.length) { hands.still(sim); return }
      // Walking in, whatever shows first is next.
      const near = o.entry === 'straight into the middle' ? left.filter(seen).sort((a, b) => dist2d(eye, places[a].at) - dist2d(eye, places[b].at))[0] : undefined
      const next = rush >= 0 ? rush : near ?? left[0], sees = seen(next)
      const mid = h.room.middle
      if (leg >= h.way.length && (o.entry !== 'straight into the middle' || dist2d(eye, mid) < 0.4)) inside = true
      const goal = leg < h.way.length ? h.way[leg] : inside || rush >= 0 ? places[next].from : mid
      const ahead = o.crosshair === 'under the next post' || rush >= 0
      let off = 99
      if (ahead) off = hands.aim(sim, next, head(next), true)
      else if (sees) off = hands.aim(sim, next, head(next))
      else hands.sweep(sim, yawTo(eye, dist2d(eye, goal) > 0.5 ? goal : places[next].from), 0, 360)
      // An empty place takes a look before it counts as empty.
      if (sees && off < 4) { if (checkedAt < 0) checkedAt = sim.time; else if (sim.time - checkedAt > 0.2) { done.push(next); checkedAt = -1; if (gait === 'walk') pauseTo = sim.time + 0.7 } } else checkedAt = -1
      if ((inside && o.pace !== 'run without stopping' && sees && rush < 0) || sim.time < pauseTo) { hands.counter(sim); return }
      // Caught on the end of a wall: go round by the middle.
      stuck = sim.speedFrac < 0.05 ? stuck + 1 : 0
      if (stuck > 30) { round = leg < h.way.length ? h.back : mid; stuck = 0 }
      if (round) { if (hands.go(sim, round.x, round.z, gait, 0.3)) round = null; return }
      if (hands.go(sim, goal.x, goal.z, gait, leg < h.way.length ? 0.45 : 0.12) && leg < h.way.length) leg++
    }
  },
}
