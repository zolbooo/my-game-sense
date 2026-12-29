import type { FlashGear } from './profile'
import type { V3 } from './vec'
import { DEG, clamp, dirFrom, dist, len, mad, norm, sub } from './vec'
import type { World } from './world'
import { isSolid } from './world'

/** Who threw it, where it is, when it goes off. */
export interface Flash { id: number; who: number; pos: V3; prev: V3; vel: V3; bornT: number; popT: number; /** Most seconds left after a bounce. */ cut: number; bounces: number }

/** Someone's eyes after a flash. Fully white until `hold`, then clearing until `end`. */
export interface Blind { t: number; hold: number; end: number }

/** One flash and what it did. Seconds are full white plus the time it takes to clear. */
export interface FlashRec { id: number; who: number; bornT: number; popT: number; pos: V3; hit: { who: number; hold: number; clear: number }[] }

const R = 0.05

/** 0 sees normally, 1 sees nothing. */
export const blindness = (b: Blind | null, t: number): number => (!b || t >= b.end ? 0 : t <= b.hold ? 1 : (b.end - t) / (b.end - b.hold))

/** One step. True when it hits something hard enough to hear. */
export function fly(f: Flash, w: World, g: FlashGear, now: number, dt: number): boolean {
  f.prev = { ...f.pos }
  f.vel.y -= g.gravity * dt
  const l = len(f.vel) * dt
  if (l < 1e-6) return false
  const d = norm(f.vel), hit = w.raycast(f.pos, d, l + R, isSolid)
  if (!hit) { f.pos = mad(f.pos, d, l); return false }
  f.pos = mad(f.pos, d, Math.max(0, hit.t - R))
  const n = hit.normal, into = f.vel.x * n.x + f.vel.y * n.y + f.vel.z * n.z
  const hard = Math.abs(into) > 1
  f.vel = mad(f.vel, n, -2 * into)
  f.vel = { x: f.vel.x * g.bounce, y: f.vel.y * g.bounce, z: f.vel.z * g.bounce }
  if (n.y > 0.5 && !hard) f.vel = { x: f.vel.x * 0.9, y: 0, z: f.vel.z * 0.9 }
  if (hard) { f.bounces++; f.popT = Math.min(f.popT, now + f.cut) }
  return hard
}

/** How long a flash at `at` blinds someone looking from `eye`. Null when it does not reach them. */
export function dazzle(at: V3, eye: V3, yaw: number, pitch: number, w: World, g: FlashGear): { hold: number; clear: number } | null {
  const far = dist(eye, at)
  if (!w.los(eye, at)) return null
  const d = norm(sub(at, eye)), v = dirFrom(yaw, pitch)
  const angle = Math.acos(clamp(d.x * v.x + d.y * v.y + d.z * v.z, -1, 1)) / DEG
  const z = g.blind(angle, far)
  return z.hold + z.clear < 0.1 ? null : z
}

/** Where a flash leaves the hand and how fast. It goes a little above the crosshair, as in the games, and keeps the thrower's own speed. */
export function release(eye: V3, yaw: number, pitch: number, soft: boolean, own: V3, w: World, g: FlashGear): { pos: V3; vel: V3 } {
  const dir = dirFrom(yaw, Math.min(89 * DEG, pitch + g.lift(pitch / DEG, soft) * DEG)), sp = soft ? g.speed.soft : g.speed.hard, wall = w.raycast(eye, dir, 0.4, isSolid)
  const pos = mad(eye, dir, Math.max(0, (wall ? wall.t : 0.4) - 0.1))
  return { pos: soft ? { ...pos, y: pos.y - g.low } : pos, vel: { x: dir.x * sp + own.x * g.own, y: dir.y * sp + own.y * g.own, z: dir.z * sp + own.z * g.own } }
}

/** Speed and direction that put a flash thrown at `from` at `to` when it goes off, if nothing is in the way. */
export const aimToss = (from: V3, to: V3, g: FlashGear, t = g.fuse.hard): V3 =>
  ({ x: (to.x - from.x) / t, y: (to.y - from.y) / t + (g.gravity * t) / 2, z: (to.z - from.z) / t })
