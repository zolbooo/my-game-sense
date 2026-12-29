import * as THREE from 'three'
import type { ViewApi } from '../app/contracts'
import type { Actor } from '../core/actor'
import type { Body } from '../core/body'
import { eyeOf, makeBody, samplePoints, sight, headOf } from '../core/body'
import type { GameProfile } from '../core/profile'
import { PROFILES } from '../core/profile'
import type { Sim, SimEvent } from '../core/sim'
import type { Frame, Pose } from '../core/telemetry'
import type { V3 } from '../core/vec'
import { DEG, clamp, dist, lerp, wrap } from '../core/vec'
import type { Box } from '../core/world'
import { World, isOpaque, isSolid } from '../core/world'
import type { ViewFrom } from '../shared/protocol'
import type { BombView, Moment, PlaceMark } from '../stage/types'
import { Bomb } from './bomb'
import { Effects, Lines } from './effects'
import type { Figure, Side } from './figure'
import { Crowd, figureGeometry } from './figure'
import { HAZE } from './glsl'
import { Flashes } from './flashes'
import { Places } from './places'
import { Viewmodel } from './gun'
import { Level } from './level'

/** Most pixels worth drawing: about 1440p. More only costs frames. */
const MOST_PIXELS = 2560 * 1440
/** Seen from above, walls are sliced at this height, just over eye level. */
const SLICE = 1.75
const TOP_FOV = 32
/** How far down the view from above may be filled, 1 is the lower edge. The question covers the rest. */
const LOW = 1 / 3
const YOU = 0

const CHALK = { you: [0.98, 0.98, 0.95], enemy: [1, 0.78, 0.7], mate: [0.78, 0.89, 0.98], clear: [0.66, 0.96, 0.7], blocked: [0.97, 0.97, 0.95] } as const
type Chalk = readonly [number, number, number]

const mixPose = (a: Pose, b: Pose, k: number, out: Pose): Pose => {
  out.x = lerp(a.x, b.x, k); out.y = lerp(a.y, b.y, k); out.z = lerp(a.z, b.z, k); out.crouch = lerp(a.crouch, b.crouch, k)
  out.yaw = a.yaw + wrap(b.yaw - a.yaw) * k; out.pitch = lerp(a.pitch, b.pitch, k)
  return out
}
const of = (f: Frame, id: number): (Pose & { alive?: boolean }) | undefined => (id === YOU ? f.player : f.actors.find(a => a.id === id))

/** Draws the game: live from the player's eyes, or a remembered moment from anyone's. */
export class View implements ViewApi {
  private gl: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(74, 1, 0.05, 420)
  private level = new Level()
  private live = new Crowd()
  private past = new Crowd()
  private px = { value: 0.001 }
  private fx = new Effects(this.px)
  private floorChalk = new Lines(900, true, true, 2, this.px)
  private airChalk = new Lines(400, true, false, 7, this.px)
  private vm = new Viewmodel()
  private bombView = new Bomb()
  private flashes = new Flashes()
  private marks = new Places()
  private profile: GameProfile = PROFILES.cs2
  private shapes = new Map<string, THREE.BufferGeometry>()
  private sunDir = new THREE.Vector3()
  private tmp = new THREE.Vector3()
  private boxes: Box[] | null = null
  private boxCount = 0
  private cut = Infinity
  private sim: Sim | null = null
  /** Who was a team-mate and when each bot was first shown. Recorded frames do not say. */
  private known = new Map<number, { mate: boolean; shown: number }>()
  private pastWorld = new World([])
  private body = makeBody({ x: 0, y: 0, z: 0 })
  private at: Pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, crouch: 0 }
  /** Someone cast a shadow in the last picture. */
  private shaded = false

  constructor(private canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false })
    this.gl.toneMapping = THREE.ACESFilmicToneMapping
    this.gl.toneMappingExposure = 1
    this.gl.shadowMap.enabled = true
    this.gl.shadowMap.type = THREE.PCFShadowMap
    this.gl.shadowMap.autoUpdate = false
    this.gl.autoClear = false
    this.gl.info.autoReset = false
    this.scene.fog = new THREE.Fog(HAZE.color, HAZE.near, HAZE.far)
    this.scene.add(this.level.group, this.live.group, this.past.group, this.fx.group, this.floorChalk.mesh, this.airChalk.mesh, this.bombView.group, this.flashes.group, this.marks.group)
    this.camera.rotation.order = 'YXZ'
    this.setProfile(this.profile)
    this.setWorld([])
    this.resize()
    this.warm()
  }

  /** Draws one of everything once, before there is anything to see. Without this the first enemy of a visit, his shadow or the first shot makes the picture stop for a moment, in the middle of a fight. */
  private warm(): void {
    const at = { x: 0, y: 0, z: -4 }, f = this.live.take(YOU, 'enemy')
    f.show(true, true); f.pose({ ...at, yaw: 0, pitch: 0, crouch: 0 }, 0, 0, this.profile)
    this.marks.set([{ at, state: 'open' }]); this.bombView.set({ pos: at, left: 1, defuse: 0 }); this.bombView.tick(0, true)
    this.look({ x: 0, y: 1.7, z: 0 }, 0, 0)
    for (const scene of [this.scene, this.vm.scene, this.flashes.cover]) this.gl.compile(scene, this.camera)
    this.render(0, true)
    this.marks.set(null); this.bombView.set(null); this.live.begin(); this.live.end()
  }

  setProfile(p: GameProfile): void {
    this.profile = p
    let g = this.shapes.get(p.id)
    if (!g) { g = figureGeometry(p); this.shapes.set(p.id, g) }
    this.live.setGeometry(g); this.past.setGeometry(g)
    this.vm.setProfile(p.id)
    this.bombView.setProfile(p)
  }

  setWorld(boxes: Box[]): void {
    this.build(boxes, Infinity)
    this.fx.clear()
  }

  private build(boxes: Box[], cut: number): void {
    this.boxes = boxes; this.boxCount = boxes.length; this.cut = cut
    this.level.set(boxes, cut)
    this.sunDir.copy(this.level.sun.position).sub(this.level.sun.target.position).normalize()
    this.gl.shadowMap.needsUpdate = true
  }

  resize(): void {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight)
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio || 1, Math.sqrt(MOST_PIXELS / (w * h))))
    this.gl.setSize(w, h, false)
    this.camera.aspect = this.vm.camera.aspect = w / h
    this.vm.camera.updateProjectionMatrix()
    this.lens(this.profile.vfov)
  }

  private lens(fov: number): void {
    this.camera.fov = fov
    this.camera.updateProjectionMatrix()
    this.px.value = (2 * Math.tan((fov * DEG) / 2)) / this.gl.domElement.height
  }

  bomb(b: BombView | null): void { this.bombView.set(b) }

  places(list: readonly PlaceMark[] | null): void { this.marks.set(list) }

  /** A grey white-out for people a bright screen bothers. */
  softFlash(on: boolean): void { this.flashes.soft(on) }

  // Live -------------------------------------------------------------------------------------------------------------

  draw(sim: Sim, dt: number): void {
    if (this.sim !== sim) { this.sim = sim; this.known.clear(); this.live.clear() }
    // Coming back from a moment, or a set added a box without saying so.
    const now = sim.world.boxes
    if (this.boxes !== now || this.cut !== Infinity) this.setWorld(now)
    else if (this.boxCount !== now.length) this.build(now, Infinity)
    if (this.camera.fov !== this.profile.vfov) this.lens(this.profile.vfov)
    const eye = sim.eye(sim.alpha), v = sim.viewAngles()
    this.look(eye, v.yaw, v.pitch)
    this.past.group.visible = false; this.live.group.visible = true
    this.floorChalk.mesh.visible = this.airChalk.mesh.visible = false
    this.fx.group.visible = true
    this.live.begin()
    for (const a of sim.actors) this.place(sim, a, eye, dt)
    this.live.end()
    this.fx.tick(dt)
    this.flashes.draw(sim); this.marks.group.visible = true
    this.bombView.tick(dt, true)
    this.vm.pose(sim, this.profile, dt, this.camera, this.sunDir)
    this.render(dt, sim.player.alive)
  }

  private place(sim: Sim, a: Actor, eye: V3, dt: number): void {
    const p = this.profile, k = this.known.get(a.id)
    if (!k) this.known.set(a.id, { mate: a.team === 'mate', shown: a.hidden ? Infinity : -Infinity })
    else if (!a.hidden && k.shown === Infinity) k.shown = sim.time
    const f = this.live.take(a.id, a.team === 'mate' ? 'mate' : 'enemy')
    // An enemy is on screen exactly when the sim says some part of him can be seen. No rifle tip or shadow gives him away earlier.
    const seen = !a.hidden && (!a.alive || a.team === 'mate' || sight(sim.world, eye, a, p, sim.alpha).any)
    f.show(seen, !a.hidden && a.alive && a.team === 'mate')
    f.kick = Math.max(0, f.kick - dt * 9)
    if (a.alive) f.phase = (f.phase + (Math.hypot(a.vel.x, a.vel.z) * dt * Math.PI) / 1.72) % (Math.PI * 2)
    else { f.dead = f.dead < 0 ? 0 : f.dead + dt; f.fall ??= this.room(sim.world, a.pos, Math.sin(a.yaw), Math.cos(a.yaw)) }
    if (!seen) return
    this.at.x = lerp(a.prev.x, a.pos.x, sim.alpha); this.at.y = lerp(a.prev.y, a.pos.y, sim.alpha); this.at.z = lerp(a.prev.z, a.pos.z, sim.alpha)
    this.at.yaw = a.yaw; this.at.pitch = a.pitch; this.at.crouch = a.crouch
    f.pose(this.at, a.vel.x, a.vel.z, p)
    // Light round the head for as long as he sees nothing.
    if (a.alive && a.blind && sim.isBlind(a)) { const h = headOf(a, p); this.fx.dazed(h.x, h.y, h.z, dt) }
  }

  /** The direction nearest the wanted one in which a body can lie down without going through a wall. */
  private room(world: World, pos: V3, dx: number, dz: number): { x: number; z: number } {
    const want = Math.atan2(dx, dz), o = { x: pos.x, y: pos.y + 0.3, z: pos.z }
    let best = want, most = -1
    for (const turn of [0, 0.7, -0.7, 1.4, -1.4, 2.2, -2.2, Math.PI]) {
      const d = { x: Math.sin(want + turn), y: 0, z: Math.cos(want + turn) }
      const ahead = world.raycast(o, d, 1.1, isSolid, false)?.t ?? 1.1, behind = world.raycast(o, { x: -d.x, y: 0, z: -d.z }, 0.9, isSolid, false)?.t ?? 0.9
      const free = Math.min(ahead - 0.2, behind)
      if (free > most + 0.01) { most = free; best = want + turn }
      if (free >= 0.88) break
    }
    return { x: Math.sin(best), z: Math.cos(best) }
  }

  event(e: SimEvent, sim: Sim): void {
    if (e.type === 'flash') { if (e.what === 'pop') this.fx.pop(e.pos); return }
    if (e.type === 'land' && e.who === YOU) this.vm.land()
    else if (e.type === 'shot') {
      const own = e.who === YOU
      if (own) {
        this.vm.shot()
        this.vm.muzzle(this.tmp, this.camera.fov).applyMatrix4(this.camera.matrixWorld)
      } else {
        const f = this.live.find(e.who)
        if (f) f.kick = 1
        if (f?.mesh.visible) { this.tmp.copy(f.muzzle); this.fx.flash(f.muzzle) } else this.tmp.set(e.from.x, e.from.y, e.from.z)
      }
      this.fx.tracer(this.tmp, e.to, own ? 0.006 : 0.011)
      if (e.normal && e.surface && e.surface !== 'smoke') this.fx.impact(e.to, e.normal, e.surface)
    } else if (e.type === 'hit' && e.who !== YOU) {
      const from = e.by === YOU ? sim.player.pos : sim.actors.find(a => a.id === e.by)?.pos ?? sim.player.pos
      const dx = from.x - e.pos.x, dz = from.z - e.pos.z, l = Math.hypot(dx, dz) || 1
      this.fx.hit(e.pos, dx / l, 0.1, dz / l, e.zone === 'head')
      const f = this.live.find(e.who), a = sim.actors.find(x => x.id === e.who)
      if (e.killed && f && a) f.fall = this.room(sim.world, a.pos, -dx / l, -dz / l)
    }
  }

  // Moments ----------------------------------------------------------------------------------------------------------

  drawMoment(m: Moment, view: ViewFrom, back: number, dt: number): void {
    const cut = view === 'top' ? SLICE : Infinity
    if (this.boxes !== m.boxes || this.cut !== cut || this.boxCount !== m.boxes.length) this.build(m.boxes, cut)
    if (this.pastWorld.boxes !== m.boxes) { this.pastWorld = new World(m.boxes); this.past.clear() }
    this.live.group.visible = false; this.past.group.visible = true
    this.fx.group.visible = false
    this.floorChalk.begin(); this.airChalk.begin(); this.past.begin()
    let gun = false
    if (m.frames.length > 0) {
      const t = clamp(m.t - Math.max(0, back), m.frames[0].t, m.frames[m.frames.length - 1].t)
      if (view === 'top') this.above(m, t)
      else {
        const from = view === 'enemy' ? this.watcher(m, t) : null
        gun = from === null
        this.through(m, t, from)
      }
    }
    this.past.end(); this.floorChalk.end(); this.airChalk.end()
    this.bombView.tick(0, false)
    this.flashes.hide(); this.marks.group.visible = false
    this.vm.pose(null, this.profile, dt, this.camera, this.sunDir)
    this.render(dt, gun)
  }

  /** Index of the last frame at or before t. */
  private index(m: Moment, t: number): number {
    let i = m.frames.length - 1
    while (i > 0 && m.frames[i].t > t + 1e-6) i--
    return i
  }

  /** Someone's pose at t, or null if they were not there. */
  private poseAt(m: Moment, t: number, id: number, out: Pose): Pose | null {
    const i = this.index(m, t), a = m.frames[i], b = m.frames[Math.min(i + 1, m.frames.length - 1)], p = of(a, id), q = of(b, id)
    if (!p) return null
    return mixPose(p, q ?? p, b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0, out)
  }

  private sideOf(id: number): Side { return id === YOU ? 'you' : this.known.get(id)?.mate ? 'mate' : 'enemy' }

  /** Everyone in the frame at t who was on the map by then. */
  private people(m: Moment, t: number): number[] {
    return m.frames[this.index(m, t)].actors.filter(a => (this.known.get(a.id)?.shown ?? -Infinity) <= t).map(a => a.id)
  }

  /** The bot whose eyes to use: the one the moment is about, or the nearest enemy still standing. */
  private watcher(m: Moment, t: number): number | null {
    if (m.actor !== null && of(m.frames[this.index(m, t)], m.actor)) return m.actor
    const f = m.frames[this.index(m, t)]
    return f.actors.filter(a => a.alive && this.sideOf(a.id) === 'enemy').sort((a, b) => Math.hypot(a.x - f.player.x, a.z - f.player.z) - Math.hypot(b.x - f.player.x, b.z - f.player.z))[0]?.id ?? null
  }

  private bodyAt(p: Pose): Body {
    const b = this.body
    b.pos.x = b.prev.x = p.x; b.pos.y = b.prev.y = p.y; b.pos.z = b.prev.z = p.z
    b.crouch = p.crouch; b.yaw = p.yaw; b.pitch = p.pitch
    return b
  }

  /** Put a body into the frozen scene. Its stride and its fall are worked out from the recording. */
  private stand(m: Moment, t: number, id: number, eye: V3 | null, mark: boolean): Figure | null {
    const p = this.poseAt(m, t, id, this.at)
    if (!p) return null
    const end = this.index(m, t), f = this.past.take(id, this.sideOf(id))
    let died: number | null = null, walked = 0
    for (let i = 0; i <= end; i++) {
      const q = of(m.frames[i], id), o = i > 0 ? of(m.frames[i - 1], id) : undefined
      if (q && o) walked += Math.hypot(q.x - o.x, q.z - o.z)
      if (q && q.alive === false && died === null) died = i === 0 ? -9 : m.frames[i].t
    }
    f.phase = ((walked * Math.PI) / 1.72) % (Math.PI * 2)
    f.dead = died === null ? -1 : t - died
    if (died !== null) f.fall ??= this.room(this.pastWorld, p, Math.sin(p.yaw), Math.cos(p.yaw))
    const a = m.frames[Math.max(0, end - 2)], b = m.frames[Math.min(m.frames.length - 1, end + 1)], pa = of(a, id), pb = of(b, id), span = b.t - a.t
    const vx = pa && pb && span > 0 ? (pb.x - pa.x) / span : 0, vz = pa && pb && span > 0 ? (pb.z - pa.z) / span : 0
    f.show(died !== null || eye === null || sight(this.pastWorld, eye, this.bodyAt(p), this.profile).any, mark && died === null)
    f.pose(p, vx, vz, this.profile)
    return f
  }

  /** From someone's eyes: the player's when `id` is null. */
  private through(m: Moment, t: number, id: number | null): void {
    const p = this.poseAt(m, t, id ?? YOU, { ...this.at })
    if (!p) return
    if (this.camera.fov !== this.profile.vfov) this.lens(this.profile.vfov)
    const eye = eyeOf(this.bodyAt(p), this.profile)
    this.look(eye, p.yaw, p.pitch)
    for (const a of this.people(m, t)) if (a !== id) this.stand(m, t, a, eye, id === null && this.sideOf(a) === 'mate')
    if (id !== null) this.stand(m, t, YOU, eye, false)
  }

  /** From above, tilted, with sight lines and the last two seconds of walking in chalk. */
  private above(m: Moment, t: number): void {
    const ids = this.people(m, t), last = m.frames[m.frames.length - 1].t
    for (const id of [YOU, ...ids]) {
      this.stand(m, t, id, null, true)
      this.trail(m, t, id)
    }
    this.frameAll(m, last)
    const me = this.poseAt(m, t, YOU, { ...this.at })
    if (!me) return
    const eye = eyeOf(this.bodyAt(me), this.profile), about = m.actor !== null && ids.includes(m.actor) ? [m.actor] : ids.filter(id => this.sideOf(id) === 'enemy')
    for (const id of about) {
      const p = this.poseAt(m, t, id, { ...this.at })
      if (p) this.sightLine(eye, this.bodyAt(p))
    }
  }

  private chalk(l: Lines, a: V3, b: V3, half: number, flat: boolean, c: Chalk, alpha: number): void { l.add(a.x, a.y, a.z, b.x, b.y, b.z, half, flat, c[0], c[1], c[2], alpha) }

  private trail(m: Moment, t: number, id: number): void {
    const c = CHALK[this.sideOf(id)], end = this.index(m, t)
    let from: Pose | null = null
    for (let i = 0; i <= end; i++) {
      const q = of(m.frames[i], id)
      if (!q || (i < end && from && Math.hypot(q.x - from.x, q.z - from.z) < 0.22)) continue
      if (from && Math.hypot(q.x - from.x, q.z - from.z) > 0.01) {
        this.chalk(this.floorChalk, { x: from.x, y: from.y + 0.015, z: from.z }, { x: q.x, y: q.y + 0.015, z: q.z }, 0.05, true, c, 0.35 + 0.6 * clamp(1 - (t - m.frames[i].t) / 2, 0, 1))
      }
      from = q
    }
    const p = this.poseAt(m, t, id, { ...this.at })
    if (!p || of(m.frames[end], id)?.alive === false) return
    // A ring round the feet and an arrow the way they look.
    const y = p.y + 0.02, n = 14, r = 0.42, fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw)
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2
      this.chalk(this.floorChalk, { x: p.x + Math.cos(a) * r, y, z: p.z + Math.sin(a) * r }, { x: p.x + Math.cos(b) * r, y, z: p.z + Math.sin(b) * r }, 0.035, true, c, 0.9)
    }
    const tip = { x: p.x + fx * 1.25, y, z: p.z + fz * 1.25 }
    this.chalk(this.floorChalk, { x: p.x + fx * 0.5, y, z: p.z + fz * 0.5 }, tip, 0.035, true, c, 0.9)
    for (const s of [-1, 1]) this.chalk(this.floorChalk, tip, { x: tip.x - fx * 0.24 + fz * s * 0.17, y, z: tip.z - fz * 0.24 - fx * s * 0.17 }, 0.035, true, c, 0.9)
  }

  /** Solid and greenish when any part of him can be seen. Otherwise solid up to what blocks it, a cross there, dashes beyond. */
  private sightLine(eye: V3, body: Body): void {
    const s = samplePoints(body, this.profile, eye), open = [...s.head, ...s.body].find(q => this.pastWorld.los(eye, q))
    if (open) { this.chalk(this.airChalk, eye, open, 0.045, false, CHALK.clear, 0.95); return }
    const to = s.head[0], l = dist(eye, to) || 1, d = { x: (to.x - eye.x) / l, y: (to.y - eye.y) / l, z: (to.z - eye.z) / l }
    const at = (k: number): V3 => ({ x: eye.x + d.x * k, y: eye.y + d.y * k, z: eye.z + d.z * k })
    const stop = this.pastWorld.raycast(eye, d, l, isOpaque, false)?.t ?? l, x = at(stop), c = CHALK.blocked
    if (stop > 0.05) this.chalk(this.airChalk, eye, x, 0.045, false, c, 0.95)
    for (const k of [-1, 1]) this.chalk(this.airChalk, { x: x.x - d.z * 0.26 * k - d.x * 0.26, y: x.y, z: x.z + d.x * 0.26 * k - d.z * 0.26 }, { x: x.x + d.z * 0.26 * k + d.x * 0.26, y: x.y, z: x.z - d.x * 0.26 * k + d.z * 0.26 }, 0.05, false, c, 1)
    for (let k = stop + 0.45; k < l; k += 0.8) this.chalk(this.airChalk, at(k), at(Math.min(l, k + 0.38)), 0.035, false, c, 0.6)
  }

  /** Tilted camera that holds everyone and their trails for the whole two seconds, so it does not move while scrubbing. */
  private frameAll(m: Moment, last: number): void {
    const me = this.poseAt(m, last, YOU, { ...this.at }), id = this.watcher(m, last), him = id === null ? null : this.poseAt(m, last, id, { ...this.at })
    const yaw = me && him && Math.hypot(him.x - me.x, him.z - me.z) > 0.5 ? Math.atan2(-(him.x - me.x), -(him.z - me.z)) : me?.yaw ?? 0
    this.lens(TOP_FOV)
    const c = this.camera, ty = Math.tan((TOP_FOV * DEG) / 2), tx = ty * c.aspect, pitch = -60 * DEG
    c.rotation.set(pitch, yaw, 0)
    c.updateMatrixWorld()
    const e = c.matrixWorld.elements, step = Math.max(1, Math.floor(m.frames.length / 16))
    // Work in the camera's own axes: every point must sit inside the lens with a margin on each side, and above the question at the bottom.
    let l = Infinity, r = -Infinity, b = Infinity, u = -Infinity
    const edge = (x: number, y: number, z: number): void => {
      const cx = e[0] * x + e[1] * y + e[2] * z, cy = e[4] * x + e[5] * y + e[6] * z, cz = e[8] * x + e[9] * y + e[10] * z
      l = Math.min(l, cx - cz * tx); r = Math.max(r, cx + cz * tx); b = Math.min(b, cy - cz * ty * LOW); u = Math.max(u, cy + cz * ty)
    }
    const people = this.people(m, last)
    // From the end, where the picture stops: somebody may have come only just before.
    for (let i = m.frames.length - 1; i >= 0; i -= step) for (const a of [YOU, ...people]) {
      const q = of(m.frames[i], a)
      if (q) for (const [dx, dy, dz] of [[-1.4, 0, 0], [1.4, 0, 0], [0, 0, -1.4], [0, 0, 1.4], [0, 2.2, 0]]) edge(q.x + dx, q.y + dy, q.z + dz)
    }
    // How far back both pairs of lens edges clear the points; the slack goes evenly to both sides.
    const cz = Math.max((r - l) / (2 * tx), (u - b) / ((1 + LOW) * ty), 9) * 1.12, cx = (l + r) / 2, cy = (b + u - cz * ty * (1 - LOW)) / 2
    c.position.set(e[0] * cx + e[4] * cy + e[8] * cz, e[1] * cx + e[5] * cy + e[9] * cz, e[2] * cx + e[6] * cy + e[10] * cz)
    c.updateMatrixWorld()
  }

  // Shared -----------------------------------------------------------------------------------------------------------

  private look(eye: V3, yaw: number, pitch: number): void {
    this.camera.position.set(eye.x, eye.y, eye.z)
    this.camera.rotation.set(pitch, yaw, 0)
    this.camera.updateMatrixWorld()
  }

  private render(dt: number, gun: boolean): void {
    const g = this.gl
    this.level.tick(dt)
    this.level.from(this.boxes ?? [], this.camera.position)
    // Once more after the last one is gone, or his shadow stays on the floor.
    const any = [this.live, this.past].some(c => c.group.visible && c.all.some(f => f.mesh.visible))
    if (any || this.shaded) g.shadowMap.needsUpdate = true
    this.shaded = any
    g.info.reset()
    g.clear()
    g.render(this.scene, this.camera)
    if (gun) { g.clearDepth(); g.render(this.vm.scene, this.vm.camera) }
    if (this.flashes.covering) g.render(this.flashes.cover, this.camera)
  }
}
