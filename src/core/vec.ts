/** Plain-object vectors. Metres. y is up. Yaw 0 looks along -z, positive yaw turns left. Radians unless a name says deg. */
export interface V3 { x: number; y: number; z: number }

export const v3 = (x = 0, y = 0, z = 0): V3 => ({ x, y, z })
export const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
export const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
export const scale = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s })
export const mad = (a: V3, d: V3, s: number): V3 => ({ x: a.x + d.x * s, y: a.y + d.y * s, z: a.z + d.z * s })
export const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z
export const len = (a: V3): number => Math.hypot(a.x, a.y, a.z)
export const dist = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
export const dist2d = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.z - b.z)
export const norm = (a: V3): V3 => { const l = len(a) || 1; return scale(a, 1 / l) }
export const mix = (a: V3, b: V3, t: number): V3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t })

export const DEG = Math.PI / 180
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
/** Wrap to (-pi, pi]. */
export const wrap = (a: number): number => { a = (a + Math.PI) % (Math.PI * 2); return a < 0 ? a + Math.PI : a - Math.PI }

export const dirFrom = (yaw: number, pitch: number): V3 => {
  const c = Math.cos(pitch)
  return { x: -Math.sin(yaw) * c, y: Math.sin(pitch), z: -Math.cos(yaw) * c }
}
export const yawTo = (from: V3, to: V3): number => Math.atan2(-(to.x - from.x), -(to.z - from.z))
export const pitchTo = (from: V3, to: V3): number => Math.atan2(to.y - from.y, dist2d(from, to))
/** Unsigned angle between two directions, in degrees. */
export const angleDeg = (a: V3, b: V3): number => Math.acos(clamp(dot(norm(a), norm(b)), -1, 1)) / DEG
