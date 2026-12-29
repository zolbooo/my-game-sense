import type { GameProfile } from './profile'
import type { V3 } from './vec'
import { dot, mad, sub, wrap } from './vec'
import type { World } from './world'

/** Anything with a head and feet: the player, bots, team-mates. */
export interface Body {
  pos: V3
  prev: V3
  vel: V3
  yaw: number
  pitch: number
  /** 0 standing, 1 fully crouched. */
  crouch: number
  ground: boolean
}

export type Zone = 'head' | 'body' | 'legs'

export const makeBody = (pos: V3, yaw = 0): Body => ({
  pos: { ...pos }, prev: { ...pos }, vel: { x: 0, y: 0, z: 0 }, yaw, pitch: 0, crouch: 0, ground: true,
})

export const speed2d = (b: Body): number => Math.hypot(b.vel.x, b.vel.z)
export const at = (b: Body, a: number): V3 => ({
  x: b.prev.x + (b.pos.x - b.prev.x) * a, y: b.prev.y + (b.pos.y - b.prev.y) * a, z: b.prev.z + (b.pos.z - b.prev.z) * a,
})
export const eyeOf = (b: Body, p: GameProfile, a = 1): V3 => { const q = at(b, a); q.y += p.eye + (p.crouchEye - p.eye) * b.crouch; return q }
export const headOf = (b: Body, p: GameProfile, a = 1): V3 => { const q = at(b, a); q.y += p.headY + (p.crouchHeadY - p.headY) * b.crouch; return q }
export const chestOf = (b: Body, p: GameProfile, a = 1): V3 => { const q = headOf(b, p, a); q.y -= 0.42; return q }

/** Half-widths of the body the sim uses for sight and for bullets. */
export const SHOULDER = 0.24
export const HIP = 0.17

/** One tick of ground movement toward a wished velocity. */
export function groundMove(b: Body, wx: number, wz: number, wish: number, p: GameProfile, dt: number): void {
  const m = p.move
  if (m.kind === 'linear') {
    const dx = wx * wish - b.vel.x, dz = wz * wish - b.vel.z, l = Math.hypot(dx, dz)
    if (l < 1e-6) return
    const against = b.vel.x * wx + b.vel.z * wz < -0.01
    const k = Math.min(1, (m.rate * (against ? m.counter : 1) * dt) / l)
    b.vel.x += dx * k; b.vel.z += dz * k
    return
  }
  const sp = speed2d(b)
  if (sp > 1e-4) {
    const k = Math.max(sp - Math.max(sp, m.stopSpeed) * m.friction * dt, 0) / sp
    b.vel.x *= k; b.vel.z *= k
  } else { b.vel.x = 0; b.vel.z = 0 }
  push(b, wx, wz, wish, m.accel * dt * p.rifle.speed)
}

export function airMove(b: Body, wx: number, wz: number, p: GameProfile, dt: number): void {
  push(b, wx, wz, 0.76, 12 * dt * p.rifle.speed)
}

function push(b: Body, wx: number, wz: number, wish: number, most: number): void {
  const need = wish - (b.vel.x * wx + b.vel.z * wz)
  if (need <= 0 || (wx === 0 && wz === 0)) return
  const a = Math.min(need, most)
  b.vel.x += wx * a; b.vel.z += wz * a
}

/** Points that count as "part of him is showing", as seen from `eye`: head centre and edges, shoulders, hips, feet. */
export function samplePoints(b: Body, p: GameProfile, eye: V3, a = 1): { head: V3[]; body: V3[] } {
  const h = headOf(b, p, a)
  const dx = h.x - eye.x, dz = h.z - eye.z, l = Math.hypot(dx, dz) || 1
  const rx = -dz / l, rz = dx / l
  const off = (y: number, r: number): V3 => ({ x: h.x + rx * r, y, z: h.z + rz * r })
  const foot = at(b, a).y
  const r = p.headR * 0.9
  const sy = h.y - 0.3, hy = foot + (h.y - foot) * 0.52
  return {
    head: [h, off(h.y, r), off(h.y, -r), { x: h.x, y: h.y + r, z: h.z }],
    body: [off(sy, 0), off(sy, SHOULDER * 0.95), off(sy, -SHOULDER * 0.95), off(hy, HIP * 0.95), off(hy, -HIP * 0.95), off(foot + 0.25, 0)],
  }
}

export interface Sight { any: boolean; head: boolean; /** 0..1 share of sample points in view. */ share: number }
export function sight(world: World, eye: V3, target: Body, p: GameProfile, a = 1): Sight {
  const s = samplePoints(target, p, eye, a)
  let n = 0, head = false
  for (const q of s.head) if (world.los(eye, q)) { n++; head = true }
  for (const q of s.body) if (world.los(eye, q)) n++
  return { any: n > 0, head, share: n / (s.head.length + s.body.length) }
}

/** Ray against a vertical capsule from y0 to y1 at (cx, cz). Returns distance or null. */
function rayCapsule(o: V3, d: V3, cx: number, cz: number, y0: number, y1: number, r: number): number | null {
  const ox = o.x - cx, oz = o.z - cz
  const a = d.x * d.x + d.z * d.z
  let best: number | null = null
  if (a > 1e-9) {
    const b = ox * d.x + oz * d.z, c = ox * ox + oz * oz - r * r
    const disc = b * b - a * c
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a
      const y = o.y + d.y * t
      if (t >= 0 && y >= y0 && y <= y1) best = t
    }
  }
  for (const y of [y0, y1]) { const t = raySphere(o, d, { x: cx, y, z: cz }, r); if (t !== null && (best === null || t < best)) best = t }
  return best
}

export function raySphere(o: V3, d: V3, c: V3, r: number): number | null {
  const m = sub(o, c), b = dot(m, d), q = dot(m, m) - r * r
  if (q > 0 && b > 0) return null
  const disc = b * b - q
  if (disc < 0) return null
  return Math.max(0, -b - Math.sqrt(disc))
}

/** Nearest zone a ray meets on this body. The head wins ties because it is tested as its own sphere. */
export function hitBody(b: Body, p: GameProfile, o: V3, d: V3, a = 1): { t: number; zone: Zone } | null {
  const q = at(b, a), h = headOf(b, p, a)
  const hipY = q.y + (h.y - q.y) * 0.52
  let best: { t: number; zone: Zone } | null = null
  const take = (t: number | null, zone: Zone): void => { if (t !== null && (!best || t < best.t)) best = { t, zone } }
  take(raySphere(o, d, h, p.headR), 'head')
  take(rayCapsule(o, d, q.x, q.z, hipY, h.y - 0.3, SHOULDER - 0.02), 'body')
  take(rayCapsule(o, d, q.x, q.z, q.y + 0.1, hipY, HIP), 'legs')
  return best
}

/** Where the crosshair is relative to a point, in degrees. yaw + means the crosshair is to the right of it, pitch + means above it. */
export function aimError(eye: V3, yaw: number, pitch: number, target: V3): { yaw: number; pitch: number; total: number } {
  const d = sub(target, eye)
  const ty = Math.atan2(-d.x, -d.z), tp = Math.atan2(d.y, Math.hypot(d.x, d.z))
  const ey = (-wrap(yaw - ty) * 180) / Math.PI, ep = ((pitch - tp) * 180) / Math.PI
  return { yaw: ey, pitch: ep, total: Math.hypot(ey * Math.cos(tp), ep) }
}

export const ahead = (b: Body, m: number): V3 => mad(b.pos, { x: -Math.sin(b.yaw), y: 0, z: -Math.cos(b.yaw) }, m)
