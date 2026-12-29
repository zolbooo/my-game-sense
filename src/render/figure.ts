import * as THREE from 'three'
import type { GameProfile } from '../core/profile'
import { clamp, lerp } from '../core/vec'
import { ROLE, addMag, addRifle } from './gun'
import type { Ring } from './mesher'
import { Mesher, loft, palette, tinted } from './mesher'

export type Side = 'enemy' | 'mate' | 'you'
/** head, cloth, vest, gear, steel, stock, visor, light. Only the enemy is saturated. */
const COLORS: Record<Side, string[]> = {
  enemy: ['#f56a48', '#d4492f', '#93301f', '#40302e', '#34373a', '#46403d', '#2c1a17', '#ff8a63'],
  mate: ['#8fa9bd', '#66819a', '#45596c', '#2e3a45', '#2b2f33', '#3a3f43', '#1c2731', '#c9d9e6'],
  you: ['#eceae2', '#d8d5ca', '#a9a698', '#54554f', '#33363a', '#45413c', '#2d3033', '#ffffff'],
}
const MARK: Record<Side, string> = { enemy: '#e8452a', mate: '#e9f3fb', you: '#f6f4ec' }
const DEAD = new THREE.Color('#77787a')

const B = { head: 0, chest: 1, hips: 2, gun: 3, upR: 4, foreR: 5, upL: 6, foreL: 7, thighR: 8, shinR: 9, bootR: 10, thighL: 11, shinL: 12, bootL: 13 } as const
const BONES = 14
const UPPER = 0.265, FORE = 0.25, SHOULDER_X = 0.158, HIP_X = 0.082, ANKLE = 0.09, GUN = 0.8

/** Proportions that follow from where the sim puts the head. */
const frame = (p: GameProfile): { hip: number; torso: number; leg: number } => {
  const hip = p.headY * 0.52 + 0.03
  return { hip, torso: p.headY - 0.25 - hip, leg: (hip - ANKLE) / 2 + 0.012 }
}

/** Every part is modelled from its own joint, pointing up +y toward the next joint, facing -z. */
export function figureGeometry(p: GameProfile): THREE.BufferGeometry {
  const { torso: L, leg } = frame(p), r = p.headR, m = new Mesher()
  // The head is the hit sphere itself.
  m.add(new THREE.SphereGeometry(r, 28, 20), ROLE.head, { bone: B.head })
  m.add(new THREE.SphereGeometry(r * 1.006, 20, 8, Math.PI * 1.17, Math.PI * 0.66, Math.PI * 0.39, Math.PI * 0.17), ROLE.visor, { bone: B.head })
  const c = { bone: B.chest }
  m.add(loft([[-0.03, 0.128, 0.098], [0.08, 0.13, 0.1], [L * 0.45, 0.152, 0.112], [L * 0.78, 0.172, 0.116], [L * 0.96, 0.162, 0.1], [L + 0.045, 0.105, 0.075], [L + 0.075, 0.056, 0.056], [L + 0.17, 0.05, 0.052]], 18, 2.5), ROLE.cloth, c)
  m.add(loft([[0.1, 0.14, 0.112], [0.12, 0.152, 0.126], [L * 0.55, 0.166, 0.136], [L * 0.86, 0.164, 0.13], [L * 0.99, 0.13, 0.106], [L + 0.012, 0.115, 0.09]], 18, 3), ROLE.vest, c)
  for (const x of [-0.08, 0, 0.08]) m.add(loft([[0.13, 0.03, 0.016], [0.14, 0.034, 0.021], [0.235, 0.034, 0.021], [0.245, 0.03, 0.016]], 8, 5), ROLE.vest, { ...c, shade: 0.72, at: [x, 0, -0.142] })
  m.add(loft([[L * 0.34, 0.1, 0.03], [L * 0.37, 0.115, 0.045], [L * 0.86, 0.11, 0.045], [L * 0.92, 0.09, 0.03]], 12, 4), ROLE.vest, { ...c, shade: 0.78, at: [0, 0, 0.152] })
  for (const s of [-1, 1]) m.add(loft([[-0.045, 0.02, 0.05], [-0.02, 0.045, 0.062], [0.025, 0.046, 0.06], [0.052, 0.022, 0.036]], 12, 2.2), ROLE.cloth, { ...c, at: [s * (SHOULDER_X + 0.012), L - 0.01, 0] })
  m.add(loft([[-0.07, 0.085, 0.082], [-0.035, 0.132, 0.108], [0.03, 0.138, 0.108], [0.075, 0.128, 0.1]], 16, 2.6), ROLE.cloth, { bone: B.hips, shade: 0.88 })
  m.add(loft([[0.028, 0.143, 0.113], [0.034, 0.146, 0.116], [0.07, 0.144, 0.114], [0.076, 0.14, 0.11]], 16, 2.6), ROLE.gear, { bone: B.hips })
  const limb = (bone: number, rings: Ring[], role: number, shade = 1): void => { m.add(loft(rings, 12, 2.2), role, { bone, shade }) }
  for (const [up, fore] of [[B.upR, B.foreR], [B.upL, B.foreL]]) {
    limb(up, [[-0.035, 0.03, 0.03], [0, 0.05, 0.052], [0.1, 0.047, 0.05], [UPPER, 0.038, 0.04], [UPPER + 0.03, 0.02, 0.02]], ROLE.cloth, 0.94)
    limb(fore, [[-0.03, 0.022, 0.022], [0, 0.038, 0.04], [0.08, 0.04, 0.042], [FORE - 0.055, 0.03, 0.031], [FORE - 0.05, 0.02, 0.02]], ROLE.cloth, 0.94)
    limb(fore, [[FORE - 0.075, 0.03, 0.03], [FORE - 0.06, 0.035, 0.036], [FORE - 0.02, 0.033, 0.036], [FORE + 0.025, 0.036, 0.038], [FORE + 0.05, 0.02, 0.022]], ROLE.gear)
  }
  for (const [th, sh, bt] of [[B.thighR, B.shinR, B.bootR], [B.thighL, B.shinL, B.bootL]]) {
    limb(th, [[-0.05, 0.05, 0.055], [0, 0.074, 0.085], [0.12, 0.073, 0.082], [leg - 0.03, 0.054, 0.058], [leg + 0.025, 0.035, 0.036]], ROLE.cloth, 0.86)
    limb(sh, [[-0.04, 0.032, 0.034], [0, 0.052, 0.055], [0.12, 0.053, 0.06, 0.008], [leg - 0.06, 0.042, 0.045], [leg, 0.03, 0.032]], ROLE.cloth, 0.86)
    limb(sh, [[-0.05, 0.03, 0.012, -0.045], [-0.02, 0.046, 0.022, -0.045], [0.04, 0.044, 0.022, -0.048], [0.07, 0.028, 0.01, -0.045]], ROLE.gear)
    m.add(loft([[-ANKLE, 0.041, 0.128, -0.038], [-ANKLE + 0.012, 0.045, 0.132, -0.038], [-0.045, 0.043, 0.112, -0.024], [-0.02, 0.043, 0.07, 0.004], [0.06, 0.044, 0.05, 0.006], [0.075, 0.036, 0.042, 0.006]], 14, 2.8), ROLE.gear, { bone: bt })
  }
  const small = { bone: B.gun, m: new THREE.Matrix4().makeScale(GUN, GUN, GUN) }
  addRifle(m, p.id, false, small); addMag(m, p.id, false, small)
  return m.build(true)
}

/** A chevron over someone's head. Shows through walls and never gets too small to see. */
const markGeometry = (): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0.55, 0, 0, -0.35, 0, 0, 0.1, 0, -1, 1, 0, 1, 0.55, 0, 1, 1, 0], 3))
  g.setIndex([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2])
  return g
}
const MARK_VERT = 'varying vec2 vP; void main() { vP = position.xy; vec4 p = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); p.xy += position.xy * max(0.1, -p.z * 0.0085); gl_Position = projectionMatrix * p; }'

export interface Pose3 { x: number; y: number; z: number; yaw: number; pitch: number; crouch: number }

/** The joint an elbow or knee bends to, left here by `bend`. */
const K = { x: 0, y: 0, z: 0 }
function bend(ax: number, ay: number, az: number, cx: number, cy: number, cz: number, l1: number, l2: number, px: number, py: number, pz: number): void {
  let dx = cx - ax, dy = cy - ay, dz = cz - az
  const d0 = Math.hypot(dx, dy, dz) || 1e-4, d = clamp(d0, Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.002)
  dx /= d0; dy /= d0; dz /= d0
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - x * x)), k = px * dx + py * dy + pz * dz
  px -= dx * k; py -= dy * k; pz -= dz * k
  const l = Math.hypot(px, py, pz) || 1
  K.x = ax + dx * x + (px / l) * h; K.y = ay + dy * x + (py / l) * h; K.z = az + dz * x + (pz / l) * h
}

/** Put a part at a, pointing its +y at b and its back at the hint, stretched if the joints are further apart than modelled. */
function aim(m: THREE.Matrix4, ax: number, ay: number, az: number, bx: number, by: number, bz: number, rest: number, hx: number, hy: number, hz: number): void {
  let yx = bx - ax, yy = by - ay, yz = bz - az
  const l = Math.hypot(yx, yy, yz) || 1e-4
  yx /= l; yy /= l; yz /= l
  const k = hx * yx + hy * yy + hz * yz
  let zx = hx - yx * k, zy = hy - yy * k, zz = hz - yz * k
  const n = Math.hypot(zx, zy, zz) || 1
  zx /= n; zy /= n; zz /= n
  const s = rest > 0 ? l / rest : 1
  m.set(yy * zz - yz * zy, yx * s, zx, ax, yz * zx - yx * zz, yy * s, zy, ay, yx * zy - yy * zx, yz * s, zz, az, 0, 0, 0, 1)
}

const Q0 = new THREE.Quaternion(), Q1 = new THREE.Quaternion(), E = new THREE.Euler(), V = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1)
/** Seconds from the last hit to lying still. */
const FALL = 0.5

/** One body on screen. */
export class Figure {
  id = -1
  used = false
  /** Seconds since death, or -1. */
  dead = -1
  phase = 0
  kick = 0
  /** Which way it falls, world space. Null until chosen. */
  fall: { x: number; z: number } | null = null
  readonly muzzle = new THREE.Vector3()
  readonly mesh: THREE.SkinnedMesh
  readonly mark: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private side: Side = 'enemy'
  private tint = palette()
  private grey = -1
  private m: THREE.Matrix4[]

  constructor(geometry: THREE.BufferGeometry, mark: THREE.BufferGeometry) {
    const bones = Array.from({ length: BONES }, () => new THREE.Bone())
    // The bones are not in the scene. Their matrices are written straight in, relative to the feet.
    this.m = bones.map(b => b.matrixWorld)
    this.mesh = new THREE.SkinnedMesh(geometry, tinted(new THREE.MeshLambertMaterial(), this.tint, 0.08))
    this.mesh.bindMode = THREE.DetachedBindMode
    this.mesh.bind(new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4())), new THREE.Matrix4())
    this.mesh.castShadow = this.mesh.receiveShadow = true
    this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.7)
    this.mark = new THREE.Mesh(mark, new THREE.ShaderMaterial({
      vertexShader: MARK_VERT, fragmentShader: 'uniform vec3 uColor; void main() { gl_FragColor = vec4(uColor, 0.95); }',
      uniforms: { uColor: { value: new THREE.Color() } }, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    }))
    this.mark.renderOrder = 8
    this.mark.frustumCulled = false
  }

  reset(id: number, side: Side): void {
    this.id = id; this.side = side; this.dead = -1; this.phase = 0; this.kick = 0; this.fall = null; this.grey = -1
    ;(this.mark.material.uniforms.uColor.value as THREE.Color).setStyle(MARK[side], THREE.LinearSRGBColorSpace)
  }

  show(on: boolean, mark: boolean): void { this.mesh.visible = on; this.mark.visible = mark }

  /** Colours, greying out as it dies so that a saturated body is always a live one. */
  private paint(): void {
    const g = this.dead < 0 ? 0 : clamp(this.dead / 0.45, 0, 1)
    if (g === this.grey) return
    this.grey = g
    for (let i = 0; i < 8; i++) this.tint[i].set(COLORS[this.side][i]).lerp(DEAD, g * (i === ROLE.cloth || i === ROLE.head ? 0.92 : 0.7))
  }

  /** `vx`, `vz` are world speeds in m/s. */
  pose(q: Pose3, vx: number, vz: number, p: GameProfile): void {
    this.paint()
    const f = frame(p), m = this.m, c = q.crouch
    const sin = Math.sin(q.yaw), cos = Math.cos(q.yaw), sp = Math.hypot(vx, vz)
    const w = this.dead < 0 ? Math.min(1, sp / 1.2) : 0, run = this.dead < 0 ? Math.min(1, sp / p.rifle.speed) : 0
    const mx = sp > 0.05 ? (vx * cos - vz * sin) / sp : 0, mz = sp > 0.05 ? (vx * sin + vz * cos) / sp : 0
    const d = this.dead < 0 ? 0 : clamp(this.dead / FALL, 0, 1) ** 1.7, th = d * 1.53
    let fx = 0, fz = 1
    if (this.fall) { fx = this.fall.x * cos - this.fall.z * sin; fz = this.fall.x * sin + this.fall.z * cos }
    const st = Math.sin(th), ct = Math.cos(th)
    // Pelvis and neck. Alive, the head is exactly where the sim has it and the trunk fills the space below.
    const headY = lerp(p.headY, p.crouchHeadY, c)
    const bob = w * Math.abs(Math.cos(this.phase)) * 0.022
    const px = -fx * 0.06 * d, py = lerp(lerp(f.hip, p.crouchHeadY * 0.52 - 0.06, c) - bob, 0.13, d), pz = lerp(0.015 + 0.13 * c + 0.035 * run * -mz, -fz * 0.06, d)
    let nx = 0, ny = headY - 0.25, nz = 0.015 + 0.02 * c, hx = 0, hy = headY, hz = 0
    if (d > 0) {
      nx = lerp(nx, px + fx * st * f.torso, d); ny = lerp(ny, py + ct * f.torso, d); nz = lerp(nz, pz + fz * st * f.torso, d)
      hx = nx + fx * st * 0.25; hy = Math.max(p.headR, ny + ct * 0.25); hz = nz + fz * st * 0.25
    }
    // "Back" of the trunk, carried along as it topples.
    const twist = Math.sin(this.phase) * 0.12 * run, bx0 = Math.sin(twist), bz0 = Math.cos(twist)
    const a = bx0 * fx + bz0 * fz, bx = bx0 + a * fx * (ct - 1), by = -a * st, bz = bz0 + a * fz * (ct - 1)
    aim(m[B.chest], px, py, pz, nx, ny, nz, f.torso, bx, by, bz)
    aim(m[B.hips], px, py, pz, lerp(px, nx, 0.35 + 0.65 * d), lerp(py, ny, 0.35 + 0.65 * d) + (1 - d) * 0.3, lerp(pz, nz, 0.35 + 0.65 * d), 0, bx, by, bz)
    const ce = m[B.chest].elements, rx = ce[0], ry = ce[1], rz = ce[2]
    E.set((this.dead < 0 ? q.pitch : 0) + fz * th * 0.9, 0, -fx * th * 0.9)
    m[B.head].compose(V.set(hx, hy, hz), Q0.setFromEuler(E), ONE)
    // Rifle: turns about the shoulder with the aim, hangs lower on the run, lands beside the body.
    const lift = q.pitch - 0.3 * clamp((run - 0.7) / 0.3, 0, 1) + this.kick * 0.06, cp = Math.cos(lift), sn = Math.sin(lift)
    const gy0 = 0.015, gz0 = -0.215 + this.kick * 0.035
    let gx = 0.062, gy = headY - 0.2 + gy0 * cp - gz0 * sn, gz = gy0 * sn + gz0 * cp
    Q0.setFromEuler(E.set(lift, 0.05, 0))
    if (d > 0) {
      gx = lerp(gx, fz * 0.42 - fx * 0.1, d); gy = lerp(gy, 0.03, d); gz = lerp(gz, -fx * 0.42 - fz * 0.1, d)
      Q0.slerp(Q1.setFromEuler(E.set(0, 0.7, Math.PI / 2)), d)
    }
    m[B.gun].compose(V.set(gx, gy, gz), Q0, ONE)
    this.muzzle.set(0, 0.052 * GUN, -0.66 * GUN).applyMatrix4(m[B.gun])
    // Arms reach for the rifle, or fall open.
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1, sx = nx + rx * s * SHOULDER_X, sy = ny + ry * s * SHOULDER_X, sz = nz + rz * s * SHOULDER_X
      V.set(s > 0 ? 0.006 : -0.012, s > 0 ? -0.05 : 0.0, s > 0 ? 0.035 : -0.235).applyMatrix4(m[B.gun])
      let tx = V.x, ty = V.y, tz = V.z
      if (d > 0) { tx = lerp(tx, sx + rx * s * 0.3 + fx * 0.22, d); ty = lerp(ty, 0.05, d); tz = lerp(tz, sz + rz * s * 0.3 + fz * 0.22, d) }
      bend(sx, sy, sz, tx, ty, tz, UPPER, FORE, s * 0.22, -1, 0.25)
      aim(m[i === 0 ? B.upR : B.upL], sx, sy, sz, K.x, K.y, K.z, UPPER, 0, 0.2, 1)
      aim(m[i === 0 ? B.foreR : B.foreL], K.x, K.y, K.z, tx, ty, tz, FORE, 0, 1, 0.2)
    }
    // Legs: planted when still, a stride along the direction of travel when moving, one knee down in a crouch.
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1, ph = this.phase + (i === 0 ? 0 : Math.PI), swing = Math.cos(ph) * (0.12 + 0.2 * run) * w, up = Math.max(0, -Math.sin(ph)) * (0.03 + 0.15 * run) * w
      const jx = px + rx * s * HIP_X, jy = py + ry * s * HIP_X - 0.02, jz = pz + rz * s * HIP_X
      const rest = lerp(s * 0.075, i === 0 ? 0.25 : -0.17, c) * (1 - w * 0.8)
      let ax = lerp(s * 0.092, s * 0.07, w) + mx * swing, ay = ANKLE + up + (i === 0 ? 0.045 * c * (1 - w) : 0), az = rest + mz * swing
      if (d > 0) { ax = lerp(ax, px - fx * 0.74 + fz * s * 0.13, d); ay = lerp(ay, 0.07, d); az = lerp(az, pz - fz * 0.74 - fx * s * 0.13, d) }
      bend(jx, jy, jz, ax, ay, az, f.leg, f.leg, 0, d, d - 1)
      aim(m[i === 0 ? B.thighR : B.thighL], jx, jy, jz, K.x, K.y, K.z, f.leg, 0, -d, 1 - d)
      aim(m[i === 0 ? B.shinR : B.shinL], K.x, K.y, K.z, ax, ay, az, f.leg, 0, -d, 1 - d)
      // Heel comes up behind, toe comes up in front.
      const roll = -mz * swing * 1.3 - up * 1.6 - (i === 0 ? 0.55 * c * (1 - w) : 0)
      aim(m[i === 0 ? B.bootR : B.bootL], ax, ay, az, lerp(ax, K.x, d), lerp(ay + 1, K.y, d), lerp(az + roll, K.z, d), 0, 0, -d, 1 - d)
    }
    this.mesh.position.set(q.x, q.y, q.z)
    this.mesh.rotation.y = q.yaw
    this.mesh.updateMatrixWorld()
    this.muzzle.applyMatrix4(this.mesh.matrixWorld)
    this.mark.position.set(q.x, q.y + headY + p.headR + 0.2, q.z)
  }
}

/** Reused bodies, matched to people by id. */
export class Crowd {
  readonly group = new THREE.Group()
  readonly all: Figure[] = []
  private mark = markGeometry()
  private geometry = new THREE.BufferGeometry()

  setGeometry(g: THREE.BufferGeometry): void { this.geometry = g; for (const f of this.all) f.mesh.geometry = g }
  /** Forget who is who. */
  clear(): void { for (const f of this.all) f.id = -1 }
  begin(): void { for (const f of this.all) f.used = false }
  find(id: number): Figure | null { for (const f of this.all) if (f.id === id) return f; return null }
  take(id: number, side: Side): Figure {
    let f = this.find(id)
    if (!f) {
      for (const o of this.all) if (!o.used && o.id === -1) { f = o; break }
      if (!f) { f = new Figure(this.geometry, this.mark); this.all.push(f); this.group.add(f.mesh, f.mark) }
      f.reset(id, side)
    }
    f.used = true
    return f
  }
  end(): void { for (const f of this.all) if (!f.used) { f.id = -1; f.show(false, false) } }
}
