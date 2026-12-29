import type { V3 } from './vec'

/** What a box is made of. Drives colour, footstep sound and nothing else. */
/** `mark` is bright orange: things the player is told to aim at, stand on or look for. Nothing else uses it. */
export type Material = 'wall' | 'crate' | 'floor' | 'metal' | 'wood' | 'trim' | 'smoke' | 'mark'

export interface Box {
  min: V3
  max: V3
  mat: Material
  /** Stops movement. Default true (smoke: false). */
  solid?: boolean
  /** Stops sight. Default true. */
  opaque?: boolean
  /** Stops bullets. Default same as solid. */
  bulletproof?: boolean
  tag?: string
}

export interface RayHit { t: number; point: V3; normal: V3; box: Box }

export const isSolid = (b: Box): boolean => b.solid ?? b.mat !== 'smoke'
export const isOpaque = (b: Box): boolean => b.opaque ?? true
export const isBulletproof = (b: Box): boolean => b.bulletproof ?? isSolid(b)

/** Box from a floor-level centre, width (x), depth (z), height and base height. */
export const box = (cx: number, cz: number, w: number, d: number, h: number, mat: Material = 'wall', y = 0, tag?: string): Box => ({
  min: { x: cx - w / 2, y, z: cz - d / 2 }, max: { x: cx + w / 2, y: y + h, z: cz + d / 2 }, mat, tag,
})

/** Box from two floor corners. */
export const span = (x0: number, z0: number, x1: number, z1: number, h: number, mat: Material = 'wall', y = 0, tag?: string): Box => ({
  min: { x: Math.min(x0, x1), y, z: Math.min(z0, z1) }, max: { x: Math.max(x0, x1), y: y + h, z: Math.max(z0, z1) }, mat, tag,
})

const EPS = 1e-4

/** An axis-aligned box world. The floor is y = 0 everywhere, always solid. */
export class World {
  constructor(public boxes: Box[]) {}

  /** Nearest hit along a unit direction, among boxes that pass `filter`. The floor counts as a hit unless `floor` is false. */
  raycast(o: V3, d: V3, max: number, filter: (b: Box) => boolean = isBulletproof, floor = true): RayHit | null {
    let best: RayHit | null = null
    let bestT = max
    for (const b of this.boxes) {
      if (!filter(b)) continue
      let t0 = 0, t1 = bestT, axis = -1, sgn = 0
      let miss = false
      for (let i = 0; i < 3; i++) {
        const oi = i === 0 ? o.x : i === 1 ? o.y : o.z
        const di = i === 0 ? d.x : i === 1 ? d.y : d.z
        const lo = i === 0 ? b.min.x : i === 1 ? b.min.y : b.min.z
        const hi = i === 0 ? b.max.x : i === 1 ? b.max.y : b.max.z
        if (Math.abs(di) < 1e-12) { if (oi < lo || oi > hi) { miss = true; break } continue }
        let ta = (lo - oi) / di, tb = (hi - oi) / di, s = -1
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1 }
        if (ta > t0) { t0 = ta; axis = i; sgn = s }
        if (tb < t1) t1 = tb
        if (t0 > t1) { miss = true; break }
      }
      if (miss || t0 >= bestT) continue
      bestT = t0
      best = {
        t: t0,
        point: { x: o.x + d.x * t0, y: o.y + d.y * t0, z: o.z + d.z * t0 },
        normal: { x: axis === 0 ? sgn : 0, y: axis === 1 ? sgn : 0, z: axis === 2 ? sgn : 0 },
        box: b,
      }
    }
    if (floor && d.y < -1e-9) {
      const t = -o.y / d.y
      if (t >= 0 && t < bestT) {
        best = { t, point: { x: o.x + d.x * t, y: 0, z: o.z + d.z * t }, normal: { x: 0, y: 1, z: 0 }, box: FLOOR }
      }
    }
    return best
  }

  /** True when nothing opaque lies between two points. */
  los(a: V3, b: V3): boolean {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const l = Math.hypot(dx, dy, dz)
    if (l < 1e-6) return true
    return this.raycast(a, { x: dx / l, y: dy / l, z: dz / l }, l - EPS, isOpaque, false) === null
  }

  /** Material underfoot, for footsteps. */
  surface(p: V3): Material {
    let top = 0, mat: Material = 'floor'
    for (const b of this.boxes) {
      if (!isSolid(b) || p.x < b.min.x || p.x > b.max.x || p.z < b.min.z || p.z > b.max.z) continue
      if (b.max.y <= p.y + 0.05 && b.max.y > top) { top = b.max.y; mat = b.mat }
    }
    return mat
  }

  private hits(p: V3, r: number, h: number): Box | null {
    for (const b of this.boxes) {
      if (!isSolid(b)) continue
      if (p.x + r > b.min.x + EPS && p.x - r < b.max.x - EPS && p.z + r > b.min.z + EPS && p.z - r < b.max.z - EPS &&
        p.y + h > b.min.y + EPS && p.y < b.max.y - EPS) return b
    }
    return null
  }

  /** True when a hull of half-width r and height h fits at p. */
  fits(p: V3, r: number, h: number): boolean { return p.y >= -EPS && this.hits(p, r, h) === null }

  private slide(p: V3, axis: 'x' | 'y' | 'z', delta: number, r: number, h: number): boolean {
    if (delta === 0) return false
    p[axis] += delta
    let blocked = false
    for (let i = 0; i < 8; i++) {
      const b = this.hits(p, r, h)
      if (!b) break
      blocked = true
      if (axis === 'y') p.y = delta > 0 ? b.min.y - h : b.max.y
      else p[axis] = delta > 0 ? b.min[axis] - r : b.max[axis] + r
    }
    if (axis === 'y' && p.y < 0) { p.y = 0; blocked = true }
    return blocked
  }

  /** Move a square hull, sliding along walls and stepping up small ledges. Mutates pos and vel. Returns whether it is on the ground. */
  move(pos: V3, vel: V3, dt: number, r: number, h: number, step = 0.46): boolean {
    const wasGround = this.grounded(pos, r)
    for (const axis of ['x', 'z'] as const) {
      const before = pos[axis]
      if (!this.slide(pos, axis, vel[axis] * dt, r, h)) continue
      if (wasGround && step > 0) {
        const up: V3 = { x: pos.x, y: pos.y, z: pos.z }
        up[axis] = before
        this.slide(up, 'y', step, r, h)
        if (!this.slide(up, axis, vel[axis] * dt, r, h)) {
          this.slide(up, 'y', -step, r, h)
          pos.x = up.x; pos.y = up.y; pos.z = up.z
          continue
        }
      }
      vel[axis] = 0
    }
    if (this.slide(pos, 'y', vel.y * dt, r, h)) vel.y = 0
    return this.grounded(pos, r)
  }

  grounded(p: V3, r: number): boolean {
    if (p.y <= EPS) return true
    return this.hits({ x: p.x, y: p.y - 0.01, z: p.z }, r, 0.02) !== null
  }
}

export const FLOOR: Box = { min: { x: -1e3, y: -1, z: -1e3 }, max: { x: 1e3, y: 0, z: 1e3 }, mat: 'floor', tag: 'floor' }
