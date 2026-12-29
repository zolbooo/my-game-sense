import type { Actor, BotSpec, Target, Team } from './actor'
import { makeActor } from './actor'
import type { Body, Zone } from './body'
import { aimError, airMove, at, chestOf, eyeOf, groundMove, headOf, hitBody, makeBody, samplePoints, sight, speed2d } from './body'
import type { Blind, Flash } from './flash'
import { aimToss, blindness, dazzle, fly, release } from './flash'
import type { GameProfile } from './profile'
import { Rng } from './rng'
import type { ActorRec, AimErr, Pose } from './telemetry'
import { Telemetry } from './telemetry'
import type { V3 } from './vec'
import { DEG, clamp, dirFrom, dist, mad, pitchTo, wrap, yawTo } from './vec'
import { Weapon } from './weapon'
import type { Box, Material } from './world'
import { World } from './world'

export const TICK = 1 / 128
const PLAYER = 0
/** Bullets a bot fires at someone close before he lets the recoil settle. */
const SPRAY = 8
/** Seconds a bot tries to get on target before he shoots anyway. */
const TRIES = 0.45
/** How much of someone's movement a bot with perfect control follows. */
const TRACK = 0.75

export interface Input { fwd: number; side: number; walk: boolean; crouch: boolean; jump: boolean; use: boolean }

export type SimEvent =
  | { type: 'step'; who: number; pos: V3; surface: Material; loud: number }
  | { type: 'land'; who: number; pos: V3 }
  | { type: 'shot'; who: number; from: V3; to: V3; hit: Zone | null; surface: Material | null; normal: V3 | null }
  | { type: 'hit'; who: number; by: number; zone: Zone; damage: number; killed: boolean; pos: V3 }
  | { type: 'reload'; who: number }
  | { type: 'dry' }
  | { type: 'flash'; what: 'throw' | 'bounce' | 'pop'; who: number; pos: V3 }
  | { type: 'cue'; name: 'plant' | 'defuse' | 'defuseStop' | 'beep' | 'boom' | 'voice'; pos: V3; text?: string }

export interface Player extends Body { hp: number; alive: boolean; stride: number; /** Takes hits but does not lose hp. */ god: boolean; blind: Blind | null }

/** What the player may do right now. */
export interface Control { look: boolean; move: boolean; fire: boolean }

const pose = (b: Body): Pose => ({ x: b.pos.x, y: b.pos.y, z: b.pos.z, yaw: b.yaw, pitch: b.pitch, crouch: b.crouch })

/**
 * The whole game world with no browser in it. Call step() 128 times a second; call look() and trigger() whenever input arrives.
 * `alpha` is how far between the last two ticks the screen is, so a shot is judged against exactly what was drawn.
 */
export class Sim {
  world = new World([])
  player: Player
  weapon: Weapon
  actors: Actor[] = []
  input: Input = { fwd: 0, side: 0, walk: false, crouch: false, jump: false, use: false }
  control: Control = { look: true, move: true, fire: true }
  time = 0
  alpha = 1
  tele = new Telemetry()
  rng: Rng
  /** Bots stand still and do nothing. The player can still walk, for "go to where you would stand". */
  still = false
  /** Bots may not fire before this time. Set after a freeze so nobody dies while finding the mouse again. */
  holdFire = 0
  /** Extra ms before a bot notices someone who is moving. Stands in for network delay. */
  netDelay = 50
  /** Plays instead of the player: the rookie, or a scripted player in tests. Called before every tick. */
  pilot: ((sim: Sim) => void) | null = null
  /** Flashes in the air, and how many the player has left. */
  flashes: Flash[] = []
  flashLeft = 0
  private toss: { at: number; soft: boolean } | null = null
  private flashSeen = new Map<string, number>()
  private nextId = 1
  private listeners = new Set<(e: SimEvent) => void>()
  private ticks = 0
  private jumped = false

  constructor(public profile: GameProfile, seed = 1) {
    this.rng = new Rng(seed)
    this.weapon = new Weapon(profile)
    this.player = this.newPlayer({ x: 0, y: 0, z: 0 }, 0)
  }

  private newPlayer(pos: V3, yaw: number): Player { return { ...makeBody(pos, yaw), hp: 100, alive: true, stride: 0, god: false, blind: null } }

  on(fn: (e: SimEvent) => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  emit(e: SimEvent): void { for (const fn of this.listeners) fn(e) }

  /** Fresh map: no bots, full magazine, new telemetry. */
  reset(boxes: Box[], pos: V3, yaw: number): void {
    this.world = new World(boxes)
    this.actors = []
    this.flashes = []
    this.respawn(pos, yaw)
    this.newRound()
  }
  respawn(pos: V3, yaw: number): void {
    const god = this.player.god
    this.player = this.newPlayer(pos, yaw)
    this.player.god = god
    const inf = this.weapon.infinite, held = this.weapon.held
    this.weapon = new Weapon(this.profile)
    this.toss = null
    this.weapon.infinite = inf; this.weapon.held = held
  }
  /** New telemetry; bots that are still alive carry on with a clean record. */
  newRound(): void {
    this.tele = new Telemetry(this.time)
    for (const a of this.actors) this.tele.actors.set(a.id, this.blank(a.id))
  }
  private blank(id: number): ActorRec {
    return { id, spawnT: this.time, seenT: null, headT: null, errAtSeen: null, errAtHead: null, distAtSeen: null, sawPlayerT: null,
      firstShotAtHimT: null, firstShotAtPlayerT: null, firstHitT: null, killedT: null, killedBy: null, killZone: null, shotsAtPlayer: 0, hitsOnPlayer: 0 }
  }

  spawn(s: BotSpec): Actor {
    const a = makeActor(this.nextId++, s, this.time)
    this.actors.push(a)
    this.tele.actors.set(a.id, this.blank(a.id))
    return a
  }
  remove(a: Actor): void { this.actors = this.actors.filter(x => x !== a) }

  // Input ------------------------------------------------------------------------------------------------------------

  look(dYaw: number, dPitch: number): void {
    if (!this.control.look || !this.player.alive) return
    this.player.yaw = wrap(this.player.yaw + dYaw)
    this.player.pitch = clamp(this.player.pitch + dPitch, -89 * DEG, 89 * DEG)
  }
  trigger(down: boolean): void {
    this.weapon.held = down
    if (!down || !this.control.fire || !this.player.alive) return
    if (this.weapon.ready(this.time)) this.fire()
    else if (this.weapon.ammo === 0 && !this.weapon.reloading) { this.emit({ type: 'dry' }); this.reload() }
  }
  reload(): void { if (this.control.fire && this.weapon.reload(this.time)) this.emit({ type: 'reload', who: PLAYER }) }

  /** Take out a flash and throw it where the player looks when it leaves the hand. */
  throwFlash(soft = false): boolean {
    if (!this.control.fire || !this.player.alive || this.flashLeft <= 0 || this.toss || this.time < this.weapon.awayUntil) return false
    const g = this.profile.flash
    this.flashLeft--
    this.toss = { at: this.time + g.draw, soft }
    this.weapon.reloadUntil = 0; this.weapon.awayUntil = this.time + g.draw + g.back
    return true
  }
  /** A bot's flash, thrown so that it goes off at `to` unless something is in the way. */
  botFlash(a: Actor, to: V3, after = this.profile.flash.fuse.hard): void {
    const from = eyeOf(a, this.profile)
    this.launch(a.id, from, aimToss(from, to, this.profile.flash, after), after)
  }
  private launch(who: number, pos: V3, vel: V3, fuse: number, cut = Infinity): void {
    const f: Flash = { id: this.nextId++, who, pos: { ...pos }, prev: { ...pos }, vel, bornT: this.time, popT: this.time + fuse, cut, bounces: 0 }
    this.flashes.push(f)
    this.emit({ type: 'flash', what: 'throw', who, pos: { ...pos } })
  }
  /** How blind the player is, 0 to 1. */
  get blind(): number { return blindness(this.player.blind, this.time) }
  /** Whether someone, an enemy or the player, can make nothing out. */
  isBlind(who: { blind: Blind | null }): boolean { return blindness(who.blind, this.time) > 0.35 }

  /** Direction of the middle of the screen, recoil included. */
  viewAngles(): { yaw: number; pitch: number } {
    return { yaw: this.player.yaw - this.weapon.view.yaw * DEG, pitch: this.player.pitch + this.weapon.view.pitch * DEG }
  }
  eye(a = this.alpha): V3 { return eyeOf(this.player, this.profile, a) }
  get speedFrac(): number { return speed2d(this.player) / this.profile.rifle.speed }
  get steady(): boolean { return this.player.ground && this.speedFrac <= this.profile.accurateFrac }

  /** The visible enemy whose head is nearest the crosshair, and by how much. */
  nearestVisible(): { actor: Actor; err: AimErr } | null {
    const eye = this.eye(), v = this.viewAngles()
    let best: { actor: Actor; err: AimErr } | null = null
    for (const a of this.actors) {
      if (!a.alive || a.hidden || a.team !== 'enemy' || !sight(this.world, eye, a, this.profile, this.alpha).any) continue
      const err = aimError(eye, v.yaw, v.pitch, headOf(a, this.profile, this.alpha))
      if (!best || err.total < best.err.total) best = { actor: a, err }
    }
    return best
  }

  private fire(): void {
    const p = this.player, w = this.weapon, frac = this.speedFrac
    const spread = w.spread(frac, p.ground, p.crouch)
    const near = this.nearestVisible()
    const off = w.shoot(this.time, this.rng.int(1, 1e9))
    const r = spread * this.rng.next() * DEG, th = this.rng.range(0, Math.PI * 2)
    const yaw = p.yaw - off.yaw * DEG + r * Math.cos(th), pitch = p.pitch + off.pitch * DEG + r * Math.sin(th)
    const dir = dirFrom(yaw, pitch), from = this.eye()
    const wall = this.world.raycast(from, dir, 300)
    let max = wall ? wall.t : 300
    let hit: { a: Actor; zone: Zone; t: number } | null = null
    for (const a of this.actors) {
      if (!a.alive || a.hidden || a.team !== 'enemy') continue
      const h = hitBody(a, this.profile, from, dir, this.alpha)
      if (h && h.t < max) { max = h.t; hit = { a, zone: h.zone, t: h.t } }
    }
    const to = mad(from, dir, max)
    this.emit({ type: 'shot', who: PLAYER, from, to, hit: hit?.zone ?? null, surface: hit ? null : wall?.box.mat ?? null, normal: hit ? null : wall?.normal ?? null })
    let killed = false
    if (near) { const rec = this.tele.actor(near.actor.id); rec.firstShotAtHimT ??= this.time }
    if (hit) {
      const rec = this.tele.actor(hit.a.id)
      rec.firstHitT ??= this.time
      killed = this.hurt(hit.a, hit.zone, PLAYER, to)
    }
    this.tele.shots.push({
      t: this.time, speedFrac: frac, steady: p.ground && frac <= this.profile.accurateFrac, idx: Math.round(off.idx), spread, yaw: p.yaw, pitch: p.pitch,
      dir, from, point: to, hit: hit ? { actor: hit.a.id, zone: hit.zone, dist: hit.t } : null, killed, err: near?.err ?? null,
    })
  }

  private hurt(a: Actor, zone: Zone, by: number, pos: V3): boolean {
    const dmg = this.profile.rifle.damage[zone]
    a.hp -= dmg
    const killed = a.hp <= 0
    if (killed) this.kill(a, by === PLAYER ? 'player' : 'mate', zone)
    this.emit({ type: 'hit', who: a.id, by, zone, damage: dmg, killed, pos })
    return killed
  }
  kill(a: Actor, by: 'player' | 'mate' | 'script' = 'script', zone: Zone | null = null): void {
    if (!a.alive) return
    a.alive = false; a.hp = 0; a.target = null
    const rec = this.tele.actors.get(a.id)
    if (rec) { rec.killedT = this.time; rec.killedBy = by; rec.killZone = zone }
  }

  // Tick --------------------------------------------------------------------------------------------------------------

  step(): void {
    this.time += TICK
    this.ticks++
    if (this.pilot && this.player.alive) this.pilot(this)
    this.stepPlayer()
    this.weapon.step(this.time, TICK)
    this.stepFlashes()
    if (this.weapon.held && this.control.fire && this.player.alive && this.weapon.ready(this.time)) {
      const a = this.alpha; this.alpha = 1; this.fire(); this.alpha = a
    }
    for (const a of this.actors) { if (this.still) a.prev = { ...a.pos }; else this.stepActor(a) }
    this.watch()
    if (this.ticks % 2 === 0) {
      this.tele.addFrame({ t: this.time, player: pose(this.player), speedFrac: this.speedFrac, actors: this.actors.map(a => ({ ...pose(a), id: a.id, alive: a.alive })) })
    }
  }

  private stepFlashes(): void {
    const g = this.profile.flash, t = this.toss
    if (t && this.time >= t.at) {
      this.toss = null
      if (this.player.alive) {
        const p = this.player, r = release(this.eye(1), p.yaw, p.pitch, t.soft, p.vel, this.world, g)
        this.launch(PLAYER, r.pos, r.vel, t.soft ? g.fuse.soft : g.fuse.hard, t.soft ? Infinity : g.afterBounce)
      }
    }
    if (!this.flashes.length) return
    for (const f of this.flashes) {
      if (fly(f, this.world, g, this.time, TICK)) this.emit({ type: 'flash', what: 'bounce', who: f.who, pos: { ...f.pos } })
      for (const a of this.actors) this.duck(a, f)
      if (this.time >= f.popT) this.pop(f)
    }
    this.flashes = this.flashes.filter(f => this.time < f.popT)
  }

  /** Someone who watches a flash come for long enough turns away from it. That is what a pop flash denies him. */
  private duck(a: Actor, f: Flash): void {
    if (!a.alive || a.away || a.team === (f.who === PLAYER ? 'mate' : this.actors.find(x => x.id === f.who)?.team)) return
    const eye = eyeOf(a, this.profile), to = yawTo(eye, f.pos), key = `${a.id}:${f.id}`
    const seen = Math.abs(wrap(to - a.yaw)) < a.brain.fov * DEG && !this.isBlind(a) && this.world.los(eye, f.pos)
    if (!seen) return
    const since = this.flashSeen.get(key) ?? this.time
    if (since === this.time) this.flashSeen.set(key, since)
    if (this.time - since >= a.brain.dodge) a.away = { until: f.popT + 0.15, yaw: wrap(to + Math.PI) }
  }

  private pop(f: Flash): void {
    const g = this.profile.flash, hit: { who: number; hold: number; clear: number }[] = []
    const daze = (who: number, b: Body & { blind: Blind | null }): void => {
      const z = dazzle(f.pos, eyeOf(b, this.profile), b.yaw, b.pitch, this.world, g)
      if (!z) return
      hit.push({ who, ...z })
      const end = this.time + z.hold + z.clear
      if (!b.blind || end > b.blind.end) b.blind = { t: this.time, hold: Math.max(this.time + z.hold, b.blind?.hold ?? 0), end }
    }
    if (this.player.alive) daze(PLAYER, this.player)
    for (const a of this.actors) if (a.alive && !a.hidden) { daze(a.id, a); if (this.isBlind(a)) a.target = null }
    this.tele.flashes.push({ id: f.id, who: f.who, bornT: f.bornT, popT: this.time, pos: { ...f.pos }, hit })
    this.flashSeen.clear()
    this.emit({ type: 'flash', what: 'pop', who: f.who, pos: { ...f.pos } })
  }

  private stepPlayer(): void {
    const p = this.player, g = this.profile, i = this.input
    p.prev = { ...p.pos }
    if (!p.alive) { p.vel = { x: 0, y: 0, z: 0 }; return }
    const on = this.control.move
    const wantCrouch = on ? i.crouch : p.crouch > 0.5
    const hullNow = g.height + (g.crouchHeight - g.height) * p.crouch
    const nextCrouch = clamp(p.crouch + (wantCrouch ? 1 : -1) * TICK * 7, 0, 1)
    if (nextCrouch > p.crouch || this.world.fits(p.pos, g.radius, g.height + (g.crouchHeight - g.height) * nextCrouch)) p.crouch = nextCrouch
    let wx = 0, wz = 0
    if (on && (i.fwd || i.side)) {
      const s = Math.sin(p.yaw), c = Math.cos(p.yaw)
      wx = -s * i.fwd + c * i.side; wz = -c * i.fwd - s * i.side
      const l = Math.hypot(wx, wz); wx /= l; wz /= l
    }
    const wish = wx || wz ? g.rifle.speed * (p.crouch > 0.5 ? g.crouchFrac : i.walk ? g.walkFrac : 1) : 0
    if (p.ground) {
      groundMove(p, wx, wz, wish, g, TICK)
      if (on && i.jump && !this.jumped) { p.vel.y = g.jump; p.ground = false; this.jumped = true }
    } else airMove(p, wx, wz, g, TICK)
    if (!i.jump) this.jumped = false
    if (!p.ground) p.vel.y -= g.gravity * TICK
    const was = p.ground
    const ground = this.world.move(p.pos, p.vel, TICK, g.radius, hullNow, p.ground ? 0.46 : 0)
    p.ground = ground && p.vel.y <= 0
    if (!was && p.ground) this.emit({ type: 'land', who: PLAYER, pos: { ...p.pos } })
    p.stride = this.footstep(p, p.stride, PLAYER)
  }

  private footstep(b: Body, stride: number, who: number): number {
    const sp = speed2d(b)
    if (!b.ground || sp < 0.2) return Math.max(0, stride - TICK)
    stride += sp * TICK
    if (stride < 1.72) return stride
    const loud = sp > this.profile.rifle.speed * (this.profile.walkFrac + 0.08) ? 1 : 0
    if (loud) {
      this.emit({ type: 'step', who, pos: { ...b.pos }, surface: this.world.surface(b.pos), loud })
      this.heard(who, b.pos)
    }
    return stride - 1.72
  }

  private heard(who: number, pos: V3): void {
    const team: Team = who === PLAYER ? 'mate' : this.actors.find(a => a.id === who)?.team ?? 'mate'
    for (const a of this.actors) {
      if (a.brain.hears && a.alive && a.team !== team && !a.target && dist(a.pos, pos) < this.profile.stepRange) a.look = { ...pos }
    }
  }

  /** Bodies this actor would shoot. */
  private foes(a: Actor): { id: number; b: Body }[] {
    const out: { id: number; b: Body }[] = []
    if (a.team === 'enemy' && this.player.alive && a.brain.targets !== 'mates') out.push({ id: PLAYER, b: this.player })
    if (a.team === 'mate' || a.brain.targets !== 'player') for (const o of this.actors) if (o.team !== a.team && o.alive && !o.hidden) out.push({ id: o.id, b: o })
    return out
  }

  /** Does this bot have a line to this body, inside his field of view? */
  sees(a: Actor, b: Body, share = 0): boolean {
    if (a.blind && this.isBlind(a)) return false
    const eye = eyeOf(a, this.profile)
    if (Math.abs(wrap(yawTo(eye, b.pos) - a.yaw)) > a.brain.fov * DEG) return false
    const s = sight(this.world, eye, b, this.profile)
    return s.any && s.share >= share
  }

  private notice(a: Actor, id: number, b: Body): Target {
    const far = Math.abs(wrap(yawTo(a.pos, b.pos) - a.yaw)) / DEG
    let ms = a.brain.react * Math.exp(this.rng.gauss(0, a.brain.sigma)) + Math.max(0, far - 10) * 4
    // Online, the one who moves is seen a little late. Without this, holding would look stronger here than it is.
    if (speed2d(b) > 1) ms += this.netDelay
    a.burst = 0
    return { id, since: this.time, lost: 0, react: Math.max(200, ms) / 1000, head: this.rng.chance(a.brain.headBias), flick: null, off: 99 }
  }

  private stepActor(a: Actor): void {
    a.prev = { ...a.pos }
    if (!a.alive) return
    const g = this.profile
    a.crouch = clamp(a.crouch + (a.wantCrouch ? 1 : -1) * TICK * 7, 0, 1)
    if (a.away) {
      if (this.time >= a.away.until) a.away = null
      else { a.target = null; a.vel = { x: 0, y: 0, z: 0 }; this.turn(a, a.away.yaw, 0, 620); return }
    }
    // Look for someone to shoot.
    if (!a.hidden && a.brain.fire !== 'never') {
      const cur = a.target ? this.foes(a).find(f => f.id === a.target!.id) : undefined
      if (a.target && (!cur || !this.sees(a, cur.b))) {
        a.target.lost += TICK
        if (!cur || a.target.lost > 0.35) a.target = null
      } else if (a.target) a.target.lost = 0
      if (!a.target) {
        // He has to see more than a sliver before the clock starts.
        const near = this.foes(a).filter(f => this.sees(a, f.b, 0.15)).sort((x, y) => dist(a.pos, x.b.pos) - dist(a.pos, y.b.pos))[0]
        if (near) a.target = this.notice(a, near.id, near.b)
      }
    }
    // Walk.
    const engaged = a.target !== null && a.brain.stopToShoot && this.time - a.target.since > a.target.react * 0.5
    const wp = a.path[a.leg]
    let wx = 0, wz = 0, wish = 0
    if (wp && !a.held && !engaged && this.time >= a.waitUntil) {
      const dx = wp.x - a.pos.x, dz = wp.z - a.pos.z, l = Math.hypot(dx, dz)
      if (l < 0.12) {
        a.leg++
        if (wp.look) a.look = wp.look
        a.waitUntil = this.time + (wp.wait ?? 0)
        if (!a.path[a.leg]) a.vel = { x: 0, y: 0, z: 0 }
      } else {
        a.gait = wp.gait ?? 'run'
        a.wantCrouch = a.gait === 'crouch'
        wx = dx / l; wz = dz / l
        wish = g.rifle.speed * (a.gait === 'run' ? 1 : a.gait === 'walk' ? g.walkFrac : g.crouchFrac)
        if (!a.target && !(wp.strafe && a.look)) this.turn(a, Math.atan2(-dx, -dz), 0, a.brain.turn)
      }
    }
    const arrived = a.leg >= a.path.length || this.time < a.waitUntil || (wp?.strafe ?? false)
    if (!a.target && a.look && (arrived || a.brain.hears)) this.turn(a, yawTo(a.pos, a.look), pitchTo(eyeOf(a, g), { ...a.look, y: a.look.y || g.headY }), a.brain.turn)
    // Path followers steer straight at the next point, so they move at exactly the speed the timing questions quote.
    if (wish > 0) { a.vel.x = wx * wish; a.vel.z = wz * wish } else { const k = Math.exp(-TICK * 14); a.vel.x *= k; a.vel.z *= k; if (speed2d(a) < 0.05) { a.vel.x = 0; a.vel.z = 0 } }
    a.pos.x += a.vel.x * TICK; a.pos.z += a.vel.z * TICK
    a.stride = this.footstep(a, a.stride, a.id)
    if (a.target) this.fight(a)
  }

  private turn(a: Actor, yaw: number, pitch: number, rate: number): void {
    const most = rate * DEG * TICK
    a.yaw = wrap(a.yaw + clamp(wrap(yaw - a.yaw), -most, most))
    a.pitch += clamp(pitch - a.pitch, -most, most)
  }

  /** The part of a body to aim at: the head or the chest, or else the middle of what shows. */
  private showing(eye: V3, b: Body, head: boolean): V3 {
    const g = this.profile, want = head ? headOf(b, g) : chestOf(b, g)
    if (this.world.los(eye, want)) return want
    const all = samplePoints(b, g, eye), open = [...all.body, ...all.head].filter(q => this.world.los(eye, q))
    if (!open.length) return want
    const mid = { x: 0, y: 0, z: 0 }
    for (const q of open) { mid.x += q.x / open.length; mid.y += q.y / open.length; mid.z += q.z / open.length }
    return this.world.los(eye, mid) ? mid : open[0]
  }

  /** Aim like a hand does: one fast flick with an error that grows with its size, then small corrections, always at a slightly old picture. */
  private fight(a: Actor): void {
    const g = this.profile, tg = a.target!, br = a.brain
    const b: Body | undefined = tg.id === PLAYER ? this.player : this.actors.find(o => o.id === tg.id)
    if (!b || this.time - tg.since < tg.react) return
    const eye = eyeOf(a, g), replan = !tg.flick || this.time >= tg.flick.t1
    const spot = replan ? this.showing(eye, b, tg.head) : tg.head ? headOf(b, g) : chestOf(b, g)
    const seen = mad(spot, b.vel, tg.flick ? TRACK * br.control * (br.lag + 0.15) - br.lag : -br.lag)
    const range = dist(eye, spot), size = Math.atan2(tg.head ? g.headR : 0.22, range) / DEG
    if (replan) {
      const first = !tg.flick
      const dy = wrap(yawTo(eye, seen) - a.yaw), dp = pitchTo(eye, seen) - a.pitch
      const off = Math.hypot(dy, dp) / DEG
      const sd = (first ? br.error + off * 0.08 : br.error * 0.4 + off * 0.08) * DEG
      const time = first ? 0.1 + 0.09 * Math.log2(off / size + 1) : 0.15
      const ey = this.rng.gauss(0, sd), ep = this.rng.gauss(0, sd * 0.7)
      tg.flick = { y0: a.yaw, p0: a.pitch, y1: a.yaw + dy + ey, p1: a.pitch + dp + ep, t0: this.time, t1: this.time + time }
      // It feels most of its own error, not all of it.
      tg.off = first ? 99 : off
    }
    const f = tg.flick!, u = clamp((this.time - f.t0) / (f.t1 - f.t0), 0, 1), k = 1 - (1 - u) ** 3
    a.yaw = wrap(f.y0 + (f.y1 - f.y0) * k); a.pitch = f.p0 + (f.p1 - f.p0) * k
    const landed = f.t0 > tg.since + tg.react + 1e-6 || u > 0.92
    if (!landed || this.time < this.holdFire || this.time < a.nextShot || tg.lost > 0.12) return
    // He would like to be on target first. Against someone running past he never is, and shoots anyway.
    if (tg.off < 90 && tg.off > size * 2.5 + 1.2 && this.time - tg.since < tg.react + TRIES) return
    if (speed2d(a) > g.rifle.speed * g.accurateFrac && br.stopToShoot) return
    if (this.time - a.nextShot > g.rifle.recover) a.burst = 0
    const pull = 1 - br.control, rec = g.rifle.pattern(a.burst, a.id * 7919 + a.shots - a.burst)
    const cone = (g.rifle.standSpread + g.rifle.bloom(a.burst) + g.rifle.moveSpread(speed2d(a) / g.rifle.speed)) * this.rng.next() * DEG, th = this.rng.range(0, Math.PI * 2)
    const dir = dirFrom(a.yaw - rec.yaw * pull * DEG + cone * Math.cos(th), a.pitch + rec.pitch * pull * DEG + cone * Math.sin(th))
    a.burst++; a.shots++
    a.nextShot = this.time + 1 / g.rifle.rate
    // Short bursts far away, longer ones close up. Without an end the recoil would carry every later bullet over the head.
    if (a.burst >= (range > 12 ? 4 : SPRAY)) { a.nextShot = this.time + g.rifle.recover * 0.9; a.burst = 0 }
    const wall = this.world.raycast(eye, dir, 300)
    const far = wall ? wall.t : 300
    const h = hitBody(b, g, eye, dir)
    const hit = h && h.t < far ? h : null
    const to = mad(eye, dir, hit ? hit.t : far)
    this.emit({ type: 'shot', who: a.id, from: eye, to, hit: hit?.zone ?? null, surface: hit ? null : wall?.box.mat ?? null, normal: hit ? null : wall?.normal ?? null })
    const trec = this.tele.actors.get(a.id)
    if (tg.id === PLAYER) {
      if (trec) { trec.shotsAtPlayer++; trec.firstShotAtPlayerT ??= this.time }
      if (hit) { if (trec) trec.hitsOnPlayer++; this.hurtPlayer(a, hit.zone, to) }
    } else if (hit) this.hurt(b as Actor, hit.zone, a.id, to)
  }

  private hurtPlayer(a: Actor, zone: Zone, pos: V3): void {
    const p = this.player, dmg = this.profile.rifle.damage[zone]
    if (!p.alive) return
    if (!p.god) p.hp -= dmg
    const killed = p.hp <= 0
    if (killed) {
      p.alive = false; p.hp = 0; this.weapon.held = false
      const near = this.nearestVisible()
      this.tele.deaths.push({ t: this.time, killer: a.id, speedFrac: this.speedFrac, err: near?.err ?? null,
        exposedTo: this.actors.filter(o => o.alive && o.team === 'enemy' && this.sees(o, p)).length })
    }
    this.emit({ type: 'hit', who: PLAYER, by: a.id, zone, damage: dmg, killed, pos })
  }

  /** Record first sight, both ways. Nobody sees through the white of a flash. */
  private watch(): void {
    if (!this.player.alive) return
    const eye = this.eye(1), v = this.viewAngles(), white = this.isBlind(this.player)
    for (const a of this.actors) {
      if (!a.alive || a.hidden || a.team !== 'enemy') continue
      const rec = this.tele.actor(a.id)
      if (rec.sawPlayerT === null && this.sees(a, this.player)) rec.sawPlayerT = this.time
      if (white || rec.headT !== null) continue
      const err = aimError(eye, v.yaw, v.pitch, headOf(a, this.profile))
      if (Math.abs(err.yaw) > 52) continue
      const s = sight(this.world, eye, a, this.profile)
      if (s.any && rec.seenT === null) { rec.seenT = this.time; rec.errAtSeen = err; rec.distAtSeen = dist(eye, headOf(a, this.profile)) }
      if (s.head) { rec.headT = this.time; rec.errAtHead = err }
    }
  }

  /** Current interpolated foot position of an actor, for drawing. */
  posOf(b: Body): V3 { return at(b, this.alpha) }
}
