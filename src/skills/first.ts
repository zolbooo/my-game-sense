import { brainFor } from '../core/actor'
import type { Actor, Waypoint } from '../core/actor'
import { aimError, chestOf, makeBody, sight } from '../core/body'
import type { GameProfile } from '../core/profile'
import type { Rng } from '../core/rng'
import type { Frame } from '../core/telemetry'
import { median } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, dist, dist2d, mad, mix, v3, wrap, yawTo } from '../core/vec'
import type { Box } from '../core/world'
import { box, span } from '../core/world'
import { duel, fallen } from '../stage/duel'
import { Hands } from '../stage/hands'
import type { SetDef } from '../stage/types'

const REPS = 20
const BAR = 15
/**
 * First bullets that have to hit the head. Without it, firing on the way and correcting would pass on quick follow-ups. Not half of them:
 * at tier 5 of CS2 the rifle's spread alone takes three of sixteen well-aimed ones off the head.
 */
const HEADS = 9
/** While there is something to read about the last fight, the next one comes so many seconds later. */
const READ = 1.5
/** Fights before the place changes. */
const BLOCK = 4
/** Someone closer than this is the case where the usual rule flips. Only tier 5 has them. */
const CLOSE = 6
/** Crosshair speed relative to him, in degrees a second, above which a click counts as made on the move. */
const STILL = 14
/** Distance, largest usual offset from the crosshair, share further to the side than that, share who swing wide, and how sharp they are. */
const TIERS = [
  { near: 8, far: 11, offset: 8, wide: 0, swing: 0, level: 1, head: 0.2 },
  { near: 9, far: 13, offset: 10, wide: 0.1, swing: 0, level: 2, head: 0.4 },
  { near: 10, far: 15, offset: 10, wide: 0.15, swing: 0.15, level: 3, head: 0.5 },
  { near: 12, far: 19, offset: 10, wide: 0.2, swing: 0.3, level: 4, head: 0.55 },
  { near: 11, far: 17, offset: 10, wide: 0.15, swing: 0.2, level: 3, head: 0.6 },
] as const

type Family = 'pillars' | 'doorways' | 'crates'
type Kind = 'plain' | 'close' | 'unaware'
type Miss = 'past' | 'short' | 'high' | 'low'
const WORDS: Record<Miss, string> = { past: 'went past him', short: 'stopped short of him', high: 'went over his head', low: 'went below his head' }
/** A way out of cover: hidden at `from`, in the open at `to`. Someone behind a low crate stands up instead of stepping out. */
interface Exit { from: V3; to: V3; rise: boolean }
interface Hint { rep: number; rest: V3 }

/** Where the player stands: a post with a rail in front and a roof, so that it cannot be left. */
const post = (): Box[] => [
  span(-1.5, -0.95, 1.5, -1.15, 0.95, 'trim'), span(-1.5, -1.15, -1.7, 1.1, 2.1, 'trim'), span(1.5, -1.15, 1.7, 1.1, 2.1, 'trim'),
  span(-1.7, 0.95, 1.7, 1.15, 2.1, 'trim'), span(-1.7, -1.15, 1.7, 1.15, 0.12, 'trim', 2.1),
]

/** Cover in front of the post, and every way out of it. */
function covers(f: Family, rng: Rng, tier: number, g: GameProfile): { boxes: Box[]; exits: Exit[] } {
  const T = TIERS[tier - 1], boxes: Box[] = [], exits: Exit[] = []
  const sides = (x: number, z: number, w: number, behind: number): Exit[] => {
    const mid = x * (1 + behind / -z) // the middle of the shadow it casts, as seen from the post
    return [-1, 1].map(d => ({ from: v3(mid + d * Math.max(0, w / 2 - 0.42), 0, z - behind), to: v3(mid + d * (w / 2 + 0.5), 0, z - behind), rise: false }))
  }
  // Gaps a man fits into, wider where some of them swing wide.
  const gap = T.swing ? 1.9 : 1.3
  if (f === 'doorways') {
    // Three walls, each at its own distance, with openings.
    const half = T.near * 0.55
    for (const third of [-1, 0, 1]) {
      const d = rng.range(T.near + 0.2, T.far - 0.8), scale = d / T.near, end = (third * 2 + 1) * half / 3 * scale
      let x = (third * 2 - 1) * half / 3 * scale + rng.range(-0.5, 0.5)
      while (x < end) {
        const w = rng.range(1, 1.7)
        boxes.push(span(x, -d, x + w, -d - 0.5, 2.8))
        exits.push(...sides(x + w / 2, -d - 0.25, w, 0.75))
        x += w + gap
      }
    }
  } else {
    const reach = (tier === 5 ? 21 : 29) * DEG // tier 5 keeps the sides free for the close ones
    let a = -reach + rng.range(0, 0.1), was = 0
    while (a < reach) {
      const r = rng.range(T.near + 0.3, T.far - 0.5), low = f === 'crates' && rng.chance(0.45), w = low ? 1.2 : rng.range(0.95, 1.3)
      if (was) a += gap / Math.min(r, was) + w / 2 / r
      const x = Math.sin(a) * r, z = -Math.cos(a) * r, y = low ? g.crouchHeadY + g.headR + 0.1 : 2.6
      boxes.push(box(x, z, w, low ? 0.8 : 0.6, y, f === 'crates' ? 'crate' : 'wall'))
      if (low) { const at = v3(x * (1 - 0.85 / z), 0, z - 0.85); exits.push({ from: at, to: at, rise: true }) } else exits.push(...sides(x, z, w, 0.8))
      a += w / 2 / r
      was = r
    }
  }
  if (tier === 5) {
    for (const d of [-1, 1]) {
      const r = rng.range(3.9, 5), a = d * rng.range(33, 38) * DEG, x = Math.sin(a) * r, z = -Math.cos(a) * r
      boxes.push(box(x, z, 1.7, 0.4, 2.6))
      exits.push(...sides(x, z, 1.7, 0.55).filter(t => Math.abs(t.to.x) < Math.abs(x)))
    }
    // The far ones stand wherever the nearer cover leaves a line to them.
    for (const x of [-9, -5.4, -1.8, 1.8, 5.4, 9]) {
      const at = x + rng.range(-0.8, 0.8), z = -rng.range(22.5, 25)
      boxes.push(box(at, z, 1.3, 0.6, 2.6))
      exits.push(...sides(at, z, 1.3, 0.8))
    }
  }
  return { boxes, exits }
}

export const first: SetDef = {
  skill: 'first',
  title: 'Post',
  brief: 'Hold the post. People come out of cover one at a time and shoot at you: kill each one before he kills you.',
  limit: () => `Pass: ${BAR} of ${REPS}, and ${HEADS} first bullets on the head.`,
  about: `20 fights, ${BAR} needed. A fight counts when he dies and the player lives. The set also needs ${HEADS} first bullets on the head, because a miss followed at once by a hit often still wins. Each enemy comes out of cover after a random wait, most of them 2 to 10 degrees from wherever the crosshair is at that moment, and shoots until someone is dead. The gun works as in the game, so a second bullet can still win. He is quick enough that a first bullet on the head wins, and that checking the aim for long usually loses. The first bullet is measured for the facts: "past" means the crosshair had crossed the head, "short" means it had not reached it. Clicks made with the crosshair still moving are listed apart from clicks after it had settled. At tier 5 some come out at 4 to 5 m, where the head is 3 degrees wide and there is no time to settle, and some at 23 m looking away, where the head is 0.6 degrees wide and there is time to settle: they turn round after the first bullet, or by themselves about 2 s after they stop.`,
  tiers: ['8 to 11 m, small turns, slow enemies', '9 to 13 m, mostly within 10 degrees, quicker enemies', '10 to 15 m, some further to the side, some swing wide', '12 to 19 m, sharp enemies, many swing wide', 'as sharp as at tier 3, but some sharper ones at 4 m and some at 23 m looking away'],

  async run(s, tier) {
    const { sim, rng, game } = s, T = TIERS[tier - 1]
    const family = rng.pick(['pillars', 'doorways', 'crates'] as const)
    const kinds: Kind[] = tier === 5 ? rng.shuffle<Kind>([...Array<Kind>(5).fill('close'), ...Array<Kind>(5).fill('unaware'), ...Array<Kind>(10).fill('plain')]) : Array<Kind>(REPS).fill('plain')
    const count = { won: 0, died: 0, none: 0, early: 0, body: 0, moving: 0, wide: 0 }
    const miss: Record<Miss, number> = { past: 0, short: 0, high: 0, low: 0 }
    const clicks: { t: number; head: boolean; still: boolean; won: boolean; kind: Kind }[] = []
    const met: V3[] = []
    let exits: Exit[] = []
    /** What there is to read about the last fight. */
    let why = ''
    /** It decides as much as the marks do, so it is on the screen all the time. */
    const tell = (): void => s.tip?.(`First bullets on the head: ${clicks.filter(c => c.head).length} (${HEADS} needed)`)
    /** Hidden from where the player is now, and in full view once out. */
    const works = (e: Exit): boolean => {
      const eye = sim.eye(1), a = makeBody(e.from)
      a.crouch = e.rise ? 1 : 0
      if ([-0.25, 0, 0.25].some(x => sight(sim.world, v3(eye.x + x, eye.y, eye.z), a, game).any)) return false
      return sight(sim.world, eye, makeBody(e.to), game).share >= (e.rise ? 0.4 : dist2d(eye, e.to) < CLOSE ? 0.65 : 1)
    }
    const build = (): void => {
      const deep = 28
      // Until there are enough ways out of every kind, seen from where the player starts.
      for (let ok = false; !ok;) {
        const c = covers(family, rng, tier, game)
        exits = c.exits
        s.load([...post(), ...c.boxes, span(-17, 2, 17, 2.5, 4), span(-17, -deep, 17, -deep - 0.5, 4), span(-17, 2.5, -17.5, -deep - 0.5, 4), span(17, 2.5, 17.5, -deep - 0.5, 4)], v3(0, 0, 0), 0)
        const far = exits.filter(works).map(e => dist2d(sim.eye(1), e.to)), n = (lo: number, hi: number): number => far.filter(d => d >= lo && d < hi).length
        ok = n(CLOSE, T.far + 2) >= 5 && (tier < 5 || (n(0, CLOSE) >= 2 && n(21, 99) >= 2))
      }
    }
    const choose = (kind: Kind): Exit => {
      const eye = sim.eye(1), roll = rng.next()
      const want = roll < T.wide ? (roll < 0.05 ? rng.range(25, 40) : rng.range(10, 25)) : rng.range(2, T.offset)
      const fit = (e: Exit): number => {
        // Where he shows first and where he ends up. Neither may already be under the crosshair.
        const a = wrap(yawTo(eye, mix(e.from, e.to, 0.4)) - sim.player.yaw) / DEG, b = wrap(yawTo(eye, e.to) - sim.player.yaw) / DEG, far = dist2d(eye, e.to)
        const fits = kind === 'close' ? far < CLOSE : kind === 'unaware' ? far > 21 : far >= CLOSE && far <= T.far + 2
        const same = met.filter(p => dist2d(p, e.to) < 1.4).length, again = same * 3 + (same > 2 ? 30 : 0) + (met.length && dist2d(met[met.length - 1], e.to) < 1.6 ? 40 : 0)
        return Math.abs(Math.abs(a + b) / 2 - want) + (a * b < 0 || Math.min(Math.abs(a), Math.abs(b)) < 1.5 ? 6 : 0) + (fits ? 0 : 90) + again
      }
      const pool = exits.filter(works).map(e => ({ e, f: fit(e) })).sort((a, b) => a.f - b.f)
      return rng.pick(pool.filter(p => p.f < pool[0].f + 1.5)).e
    }
    const errIn = (f: Frame, id: number): { yaw: number; pitch: number } | null => {
      const a = f.actors.find(x => x.id === id)
      if (!a) return null
      const eye = v3(f.player.x, f.player.y + game.eye + (game.crouchEye - game.eye) * f.player.crouch, f.player.z)
      return aimError(eye, f.player.yaw, f.player.pitch, v3(a.x, a.y + game.headY + (game.crouchHeadY - game.headY) * a.crouch, a.z))
    }
    /** How fast the crosshair was moving against his head over the 50 ms before `t`, degrees a second. */
    const pace = (id: number, t: number): number => {
      const f = sim.tele.frames.filter(x => x.t <= t && x.t > t - 0.055), b = f[f.length - 1], a = f[0]
      const x = a && errIn(a, id), y = b && errIn(b, id)
      return x && y && b.t > a.t ? Math.hypot(x.yaw - y.yaw, x.pitch - y.pitch) / (b.t - a.t) : 0
    }

    tell()
    for (let i = 0; i < REPS; i++) {
      if (i % BLOCK === 0) { await fallen(s); build() }
      else if (!sim.player.alive) { sim.actors = []; sim.respawn(v3(0, 0, 0), 0) }
      sim.player.hp = 100
      if (sim.weapon.ammo < game.rifle.mag) { sim.weapon.ammo = game.rifle.mag; sim.weapon.reloadUntil = 0 }
      const hint = s.hint = { rep: i, rest: v3(0, game.eye, -12) } satisfies Hint
      await s.wait(0.7)
      sim.actors = []
      await s.wait(rng.range(0, 1.3) + (why ? READ : 0))
      if (!exits.some(works)) { build(); s.hint = hint } // the player stands where every way out can be seen into
      const kind = kinds[i], e = choose(kind), bot = enter(e, kind)
      met.push(e.to)
      const from = sim.tele.shots.length, rec = sim.tele.actor(bot.id)
      const end = await duel(s, [bot], 600, () => {
        // A long spray climbs over the player's head for good, so he lets go after a few bullets.
        if (bot.burst >= 7) { bot.burst = 0; bot.nextShot = sim.time + game.rifle.recover }
        // The bullet is loud: whoever was looking away turns round.
        if (kind === 'unaware' && sim.tele.shots.length > from && !bot.target) { bot.look = sim.eye(1); bot.path = []; bot.leg = 0 }
        return false
      })
      const shot = sim.tele.shots.find((x, k) => k >= from && rec.seenT !== null && x.t >= rec.seenT) ?? null
      const early = rec.seenT !== null && sim.tele.shots.some(x => x.t < rec.seenT! && x.t > rec.seenT! - 0.6)
      let head = false
      why = ''
      if (early) { count.early++; why = 'You were shooting before he came out' }
      else if (!shot) { count.none++; why = rec.seenT === null ? 'He killed you from somewhere you were not looking' : `He killed you ${(sim.time - 0.7 - rec.seenT).toFixed(1)} s after he came into view, before you fired` }
      else {
        const err = shot.err, range = dist(shot.from, v3(bot.pos.x, shot.from.y, bot.pos.z)), size = Math.atan2(game.headR, range) / DEG
        const zone = shot.hit?.zone ?? null, on = zone === 'head' || (err !== null && err.total <= size), still = pace(bot.id, shot.t) < STILL
        const t = shot.t - rec.seenT!
        head = zone === 'head'
        clicks.push({ t, head, still, won: end.won, kind })
        why = zone ? 'Your first bullet hit his body, not his head, and he killed you' : 'Your aim was right, but the bullet spread and missed'
        if (!shot.steady) { count.moving++; why = 'You were moving when you shot, so it went wide' }
        if (on && !head) count.wide++
        if (!on && err) {
          const start = rec.errAtSeen?.yaw ?? 0
          const how: Miss = Math.abs(err.pitch) > Math.abs(err.yaw) ? (err.pitch > 0 ? 'high' : 'low') : err.yaw * start > 0 ? 'short' : 'past'
          miss[how]++
          if (zone) count.body++
          else why = `Your first bullet ${WORDS[how]}`
          if (end.died && count.died % 2 === 0) {
            s.moment(`Fight ${i + 1}, lost`, `First bullet ${Math.round(t * 1000)} ms after he showed, crosshair ${still ? 'settled' : 'still moving'}, ${Math.abs(how === 'past' || how === 'short' ? err.yaw : err.pitch).toFixed(1)} degrees off: it ${WORDS[how]}. The head is ${(size * 2).toFixed(1)} degrees wide at ${range.toFixed(0)} m. ${zone ? `Hit ${zone}.` : 'Hit nothing.'} His first bullet came ${rec.firstShotAtPlayerT === null ? 'later' : `${Math.round((rec.firstShotAtPlayerT - rec.seenT!) * 1000)} ms after he showed`}.`, bot.id)
          }
        } else if (end.died && t > 0.8) why = `You took ${t.toFixed(1)} s to shoot. He was faster`
      }
      if (end.won) {
        count.won++
        why = head ? '' : early || !shot ? 'Won, but you were shooting before he came out' : shot.steady ? 'Won, but your first bullet missed the head' : 'Won, but you were moving when you shot'
      } else count.died++
      s.progress(i + 1, REPS, end.won, why); tell()
    }

    const missed = miss.past + miss.short + miss.high + miss.low, ons = clicks.filter(c => c.head), offs = clicks.filter(c => !c.head)
    const facts: string[] = [`Won ${count.won} fights, died in ${count.died}. First bullet on the head in ${ons.length}, ${HEADS} needed.`]
    const aimed = clicks.filter(c => c.kind !== 'close'), still = aimed.filter(c => c.still), moving = aimed.filter(c => !c.still)
    const hits = (a: typeof clicks): number => a.filter(c => c.head).length, wins = (a: typeof clicks): number => a.filter(c => c.won).length
    if (missed) facts.push(`${missed} of ${REPS} first bullets were aimed beside the head: ${miss.past} past him, ${miss.short} short of him, ${miss.high} above, ${miss.low} below. ${count.body} of them hit the body.`)
    if (count.wide) facts.push(`${times(count.wide)} the crosshair was on the head, but the bullet went beside it.`)
    if (ons.length >= 6 && offs.length >= 6) facts.push(`First bullet on the head: won ${wins(ons)} of ${ons.length}. First bullet elsewhere: won ${wins(offs)} of ${offs.length}.`)
    if (still.length >= 6 && moving.length >= 6) facts.push(`Clicked with the crosshair still moving: ${hits(moving)} of ${moving.length} on the head. Clicked after it settled: ${hits(still)} of ${still.length}.`)
    else if (moving.length >= 6) facts.push(`${moving.length} of ${aimed.length} first clicks came with the crosshair still moving${tier === 5 ? ', the close ones left out' : ''}.`)
    const won = clicks.filter(c => c.won).map(c => c.t), lost = clicks.filter(c => !c.won).map(c => c.t)
    if (won.length >= 6 && lost.length >= 6) facts.push(`Median time from first sight to the first bullet: ${ms(won)} ms in fights won, ${ms(lost)} ms in fights lost.`)
    else if (clicks.length) facts.push(`Median time from first sight to the first bullet: ${ms(clicks.map(c => c.t))} ms.`)
    if (count.none) facts.push(`${times(count.none)} the player fired nothing.`)
    if (count.early) facts.push(`${times(count.early)} the gun was already firing when he came out.`)
    if (count.moving) facts.push(`${times(count.moving)} the first bullet left while the player moved too fast to be accurate.`)
    if (tier === 5) {
      const of = (k: Kind): string => `${wins(clicks.filter(c => c.kind === k))} of ${kinds.filter(x => x === k).length}`
      facts.push(`Won closer than ${CLOSE} m: ${of('close')}. Far and looking away: ${of('unaware')}. The rest: ${of('plain')}.`)
    }
    const but = count.won >= BAR && ons.length < HEADS ? `, ${ons.length ? `only ${ons.length}` : 'no'} first bullet${ons.length > 1 ? 's' : ''} on the head (${HEADS}\u00a0needed)` : ''
    return { pass: count.won >= BAR && ons.length >= HEADS, score: `${count.won} of ${REPS}${but}`, share: count.won / REPS, layout: family, facts }

    function enter(e: Exit, kind: Kind): Actor {
      const eye = sim.eye(1), dir = Math.sign(e.to.x - e.from.x)
      if (kind === 'unaware') {
        // Walks out looking elsewhere, and turns round by himself in the end.
        return sim.spawn({ pos: e.from, look: v3(e.from.x, 0, e.from.z - 9), brain: brainFor(T.level, { headBias: T.head }), path: [{ x: e.to.x, z: e.to.z, gait: 'walk', strafe: true, wait: 2 }, { x: e.to.x + 0.2 * dir, z: e.to.z, gait: 'walk', strafe: true, look: eye }] })
      }
      const wide = mad(e.to, v3(dir), 1.1), swings = !e.rise && kind === 'plain' && rng.chance(T.swing) && sight(sim.world, eye, makeBody(wide), game).share === 1
      const out = swings ? wide : e.to, on = mix(out, v3(eye.x, 0, eye.z), 0.55)
      // If the player hides from him he comes closer.
      const path: Waypoint[] = [{ x: out.x, z: out.z, strafe: true, look: eye, wait: 2.5 }, { x: on.x, z: on.z, gait: 'walk', strafe: true, look: eye }]
      const bot = sim.spawn({ pos: e.from, look: eye, crouch: e.rise, brain: brainFor(kind === 'close' ? 4 : T.level, { fov: 80, headBias: T.head }), path })
      bot.wantCrouch = false
      return bot
    }
  },

  orders: {
    click: { about: 'When he fires the first bullet.', options: ['when the crosshair has settled on him', 'as soon as it gets near him', 'after a check that it is on him', 'holds the trigger from the moment he sees him'] },
    aim: { about: 'What he aims at.', options: ['head', 'chest'] },
    after: { about: 'What he does when the first bullet did not kill.', options: ['aims again, then fires', 'keeps firing'] },
    close: { about: 'What he does when someone is closer than 6 m.', options: ['fires at head height without settling', 'the same as always'] },
  },
  best: () => ({ click: 'when the crosshair has settled on him', aim: 'head', after: 'aims again, then fires', close: 'fires at head height without settling' }),
  rookie: { click: 'as soon as it gets near him', aim: 'chest', after: 'keeps firing', close: 'the same as always' },
  lazy: {
    'sprays at once': { click: 'holds the trigger from the moment he sees him', aim: 'head', after: 'keeps firing', close: 'fires at head height without settling' },
    'always makes sure': { click: 'after a check that it is on him', aim: 'head', after: 'aims again, then fires', close: 'the same as always' },
    'fires on the way': { click: 'as soon as it gets near him', aim: 'head', after: 'keeps firing', close: 'the same as always' },
  },
  pilot(o, s) {
    const hands = new Hands(s.rng.fork(), { react: 0.23, error: 0.25 })
    let rep = -1, fired = 0, onAt = 0
    return sim => {
      const h = s.hint as unknown as Hint
      if (h.rep === undefined) return
      if (h.rep !== rep) { rep = h.rep; hands.hold(sim, false); hands.reset() }
      const foe = hands.enemies(sim)[0]
      if (!foe) { fired = 0; onAt = 0; hands.hold(sim, false); hands.aim(sim, 'rest', h.rest); return }
      const range = dist(sim.eye(1), foe.pos), quick = range < CLOSE && o.close === 'fires at head height without settling', chest = o.aim === 'chest'
      const off = hands.aim(sim, foe.id, chest ? chestOf(foe, sim.profile) : hands.head(sim, foe), true), size = Math.atan2(chest ? 0.2 : sim.profile.headR, range) / DEG
      if (o.click === 'holds the trigger from the moment he sees him') { hands.hold(sim, true); return }
      if (off > size * 0.75) onAt = 0
      else if (onAt === 0) onAt = sim.time
      if (fired && (quick || o.after === 'keeps firing')) { hands.hold(sim, true); return }
      const settled = onAt > 0 && sim.time - onAt >= (o.click === 'after a check that it is on him' ? 0.55 : 0.03)
      const go = fired ? sim.time - fired > 0.24 && settled : quick ? off < size * 1.5 : o.click === 'as soon as it gets near him' ? off < size + 1.4 : settled
      if (go) { hands.tap(sim); fired = sim.time }
    }
  },
}

const times = (n: number): string => (n === 1 ? 'Once' : `${n} times`)
const ms = (a: number[]): number => Math.round(median(a) * 1000)
