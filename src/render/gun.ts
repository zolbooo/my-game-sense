import * as THREE from 'three'
import type { GameId, GameProfile } from '../core/profile'
import type { Sim } from '../core/sim'
import { DEG, clamp } from '../core/vec'
import { Mesher, loft, palette, plate, tinted, tube } from './mesher'

/** What a vertex is painted as. Figures and the gun in hand share these. */
export const ROLE = { head: 0, cloth: 1, vest: 2, gear: 3, steel: 4, stock: 5, visor: 6, light: 7 } as const

type Pts = [number, number][]
/** Side silhouettes, [forward, up] in metres from the top of the pistol grip. */
const SHAPES: Record<GameId, { stock: Pts; grip: Pts; receiver: Pts; cover: Pts; guard: Pts; upper: Pts; mag: Pts; muzzle: number; sight: number }> = {
  cs2: {
    stock: [[-0.055, 0.066], [-0.12, 0.056], [-0.31, 0.044], [-0.316, -0.074], [-0.3, -0.078], [-0.13, 0.006], [-0.055, 0.008]],
    grip: [[-0.052, 0.006], [0.004, 0.006], [-0.018, -0.052], [-0.036, -0.1], [-0.07, -0.096], [-0.062, -0.04]],
    receiver: [[-0.062, 0.002], [0.2, 0.002], [0.215, 0.02], [0.215, 0.066], [-0.062, 0.066]],
    cover: [[-0.06, 0.066], [0.16, 0.066], [0.16, 0.088], [0.14, 0.095], [-0.04, 0.095], [-0.06, 0.08]],
    guard: [[0.215, 0.014], [0.24, 0.006], [0.37, 0.012], [0.4, 0.022], [0.4, 0.056], [0.215, 0.06]],
    upper: [[0.215, 0.064], [0.39, 0.064], [0.39, 0.088], [0.37, 0.096], [0.235, 0.096], [0.215, 0.09]],
    mag: [[0.088, 0.01], [0.152, 0.01], [0.166, -0.06], [0.196, -0.128], [0.226, -0.17], [0.168, -0.196], [0.132, -0.146], [0.104, -0.076]],
    muzzle: 0.66, sight: 0.545,
  },
  val: {
    stock: [[-0.05, 0.074], [-0.3, 0.074], [-0.312, 0.06], [-0.312, -0.07], [-0.282, -0.074], [-0.262, -0.012], [-0.16, 0.012], [-0.05, 0.012]],
    grip: [[-0.05, 0.008], [0.01, 0.008], [-0.006, -0.05], [-0.024, -0.104], [-0.066, -0.104], [-0.056, -0.04]],
    receiver: [[-0.062, 0.0], [0.19, 0.0], [0.24, 0.018], [0.24, 0.078], [-0.062, 0.078]],
    cover: [[-0.06, 0.078], [0.3, 0.078], [0.3, 0.09], [0.285, 0.1], [-0.045, 0.1], [-0.06, 0.09]],
    guard: [[0.24, 0.006], [0.45, 0.018], [0.485, 0.036], [0.485, 0.072], [0.24, 0.074]],
    upper: [[0.3, 0.076], [0.47, 0.076], [0.455, 0.098], [0.3, 0.1]],
    mag: [[0.08, 0.01], [0.15, 0.01], [0.164, -0.07], [0.186, -0.166], [0.12, -0.178], [0.094, -0.09]],
    muzzle: 0.63, sight: 0.44,
  },
}

/** Adds a rifle. `fine` adds the small parts that only show in first person. */
export function addRifle(m: Mesher, id: GameId, fine: boolean, o: { bone?: number; m?: THREE.Matrix4 } = {}): void {
  const s = SHAPES[id], b = fine ? 0.004 : 0.002, val = id === 'val'
  const add = (g: THREE.BufferGeometry, role: number, shade = 1, at?: [number, number, number]): void => { m.add(g, role, { ...o, shade, at }) }
  add(plate(s.stock, 0.036, b), ROLE.stock)
  add(plate(s.grip, 0.032, b), ROLE.stock, 0.72)
  add(plate(s.receiver, 0.04, b), ROLE.steel)
  add(plate(s.cover, 0.034, b * 1.6), ROLE.steel, 1.18)
  add(plate(s.guard, 0.044, b), ROLE.stock)
  add(plate(s.upper, 0.036, b), val ? ROLE.steel : ROLE.stock, val ? 0.8 : 0.92)
  add(tube(0.39, s.muzzle - 0.05, 0.052, 0.0085), ROLE.steel, 0.75)
  add(tube(s.muzzle - 0.055, s.muzzle, 0.052, 0.013), ROLE.steel, 0.55)
  if (!fine) return
  add(plate([[s.sight - 0.008, 0.055], [s.sight + 0.016, 0.055], [s.sight + 0.004, 0.104], [s.sight - 0.004, 0.104]], 0.012, 0.002), ROLE.steel, 0.7)
  add(plate([[s.sight - 0.004, 0.1], [s.sight + 0.004, 0.1], [s.sight + 0.002, 0.121], [s.sight - 0.002, 0.121]], 0.004, 0.0008), ROLE.light)
  for (const x of [-0.0085, 0.0085]) add(plate([[s.sight - 0.004, 0.1], [s.sight + 0.004, 0.1], [s.sight + 0.002, 0.122], [s.sight - 0.003, 0.122]], 0.003, 0.0006), ROLE.steel, 0.7, [x, 0, 0])
  add(plate([[0.165, 0.09], [0.21, 0.09], [0.2, 0.112], [0.17, 0.106]], 0.026, 0.002), ROLE.steel, 0.7)
  for (const x of [-0.008, 0.008]) add(plate([[0.17, 0.104], [0.184, 0.106], [0.182, 0.118], [0.172, 0.117]], 0.006, 0.001), ROLE.steel, 0.6, [x, 0, 0])
  if (!val) add(tube(0.39, 0.45, 0.08, 0.008), ROLE.steel, 0.85)
  if (!val) add(plate([[0.42, 0.04], [0.45, 0.04], [0.45, 0.09], [0.43, 0.09]], 0.02, 0.003), ROLE.steel, 0.8)
  // Trigger guard and trigger.
  add(plate([[0.002, 0.004], [0.078, 0.004], [0.078, -0.03], [0.07, -0.036], [0.01, -0.036], [0.004, -0.03], [0.009, -0.03], [0.014, -0.031], [0.068, -0.031], [0.073, -0.027], [0.073, 0.002], [0.002, 0.002]], 0.012, 0.0008), ROLE.steel, 0.8)
  add(plate([[0.034, 0.004], [0.044, 0.004], [0.04, -0.024], [0.033, -0.022]], 0.006, 0.001), ROLE.steel, 1.3)
  // The long lever on the right side, and a line where the receiver was pressed.
  add(plate([[-0.03, 0.05], [0.1, 0.056], [0.1, 0.063], [-0.03, 0.062]], 0.004, 0.001), ROLE.steel, 1.35, [0.0225, 0, 0])
  if (val) {
    for (const x of [-0.0225, 0.0225]) add(plate([[-0.03, 0.028], [0.16, 0.028], [0.18, 0.044], [-0.03, 0.044]], 0.003, 0.0008), ROLE.light, 0.9, [x, 0, 0])
    for (let i = 0; i < 4; i++) add(plate([[0.29 + i * 0.044, 0.034], [0.314 + i * 0.044, 0.034], [0.322 + i * 0.044, 0.056], [0.298 + i * 0.044, 0.056]], 0.047, 0.001), ROLE.gear, 0.6)
  } else {
    for (let i = 0; i < 2; i++) add(plate([[0.25 + i * 0.065, 0.074], [0.295 + i * 0.065, 0.074], [0.295 + i * 0.065, 0.085], [0.25 + i * 0.065, 0.085]], 0.0375, 0.0008), ROLE.gear, 0.5)
  }
}

export function addMag(m: Mesher, id: GameId, fine: boolean, o: { bone?: number; m?: THREE.Matrix4 } = {}): void {
  m.add(plate(SHAPES[id].mag, 0.027, fine ? 0.004 : 0.002), ROLE.steel, { ...o, shade: 0.82 })
  if (fine) m.add(plate(SHAPES[id].mag.map(([f, u]) => [0.14 + (f - 0.14) * 0.62, -0.09 + (u + 0.09) * 0.8]), 0.031, 0.002), ROLE.steel, { ...o, shade: 0.95 })
}

const hand = (m: Mesher, side: 1 | -1, elbow: THREE.Vector3): void => {
  // Palm under the guard (left) or behind the grip (right), fingers wrapped round, sleeve to the elbow.
  const along = (a: THREE.Vector3, b: THREE.Vector3): THREE.Matrix4 => new THREE.Matrix4().compose(a, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()), new THREE.Vector3(1, 1, 1))
  const finger = (pts: [number, number, number][], r: number, shade: number): void => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = new THREE.Vector3(...pts[i]), b = new THREE.Vector3(...pts[i + 1]), l = a.distanceTo(b)
      m.add(new THREE.CapsuleGeometry(r * (1 - i * 0.07), l, 4, 10).translate(0, l / 2, 0), ROLE.gear, { m: along(a, b), shade })
    }
  }
  const wrist = side < 0 ? new THREE.Vector3(-0.02, -0.05, 0.062) : new THREE.Vector3(0.012, -0.052, 0.092)
  if (side < 0) {
    m.add(loft([[-0.05, 0.028, 0.012], [-0.036, 0.036, 0.018], [0, 0.038, 0.02], [0.036, 0.034, 0.017], [0.05, 0.026, 0.01]], 14, 2.8), ROLE.gear, { turn: [Math.PI / 2, 0, 0], at: [0, -0.024, 0] })
    for (let i = 0; i < 4; i++) { const z = 0.03 - i * 0.021; finger([[0.026, -0.024, z], [0.038, 0.004, z - 0.003], [0.026, 0.032, z - 0.004]], 0.0105, 0.95 + (i % 2) * 0.1) }
    finger([[-0.027, -0.022, 0.03], [-0.031, -0.002, 0.008], [-0.03, 0.014, -0.024]], 0.0105, 1.08)
  } else {
    m.add(loft([[-0.045, 0.022, 0.02], [-0.02, 0.027, 0.028], [0.02, 0.027, 0.03], [0.045, 0.02, 0.022]], 14, 2.6), ROLE.gear, { turn: [0.28, 0, 0], at: [0.008, -0.046, 0.062] })
    for (let i = 0; i < 3; i++) { const y = -0.026 - i * 0.021, z = 0.03 + i * 0.008; finger([[0.026, y, z + 0.022], [0.026, y - 0.002, z - 0.018], [0.002, y - 0.003, z - 0.03], [-0.02, y - 0.002, z - 0.014]], 0.0105, 0.95 + (i % 2) * 0.1) }
    finger([[0.026, -0.008, 0.04], [0.026, -0.004, -0.004], [0.012, -0.008, -0.034]], 0.0098, 1.08)
    finger([[-0.006, 0.004, 0.066], [-0.025, 0.002, 0.04], [-0.025, 0.0, 0.004]], 0.0115, 1.1)
  }
  const l = wrist.distanceTo(elbow)
  m.add(loft([[-0.03, 0.026, 0.022], [0.0, 0.029, 0.026], [0.03, 0.032, 0.029]], 14, 2.2), ROLE.gear, { m: along(wrist, elbow), shade: 0.85 })
  m.add(loft([[0.022, 0.034, 0.031], [0.03, 0.039, 0.036], [0.05, 0.038, 0.035], [l * 0.6, 0.048, 0.045], [l, 0.055, 0.052]], 16, 2.1), ROLE.cloth, { m: along(wrist, elbow) })
}

const VIEW_FOV = 52
const ease = (u: number, a: number, b: number): number => { const k = clamp((u - a) / (b - a), 0, 1); return k * k * (3 - 2 * k) }

const FLASH = /* glsl */`
varying vec2 vUv; uniform float uSeed; uniform float uAlpha;
void main() {
  vec2 p = vUv * 2.0 - 1.0; float r = length(p), a = atan(p.y, p.x) + uSeed;
  float star = 0.42 + 0.3 * pow(abs(cos(a * 2.5)), 6.0) + 0.12 * cos(a * 7.0 + uSeed * 3.0);
  float g = smoothstep(star, star * 0.15, r);
  gl_FragColor = vec4(mix(vec3(1.0, 0.72, 0.42), vec3(1.0, 0.97, 0.88), g), g * uAlpha);
}`

/** The gun in the player's hands. Drawn last with its own lens, so it never pokes into walls and never moves the aim. */
export class Viewmodel {
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(VIEW_FOV, 1, 0.01, 5)
  private rig = new THREE.Group()
  private left = new THREE.Group()
  private body = new THREE.Mesh()
  private mag = new THREE.Mesh()
  private bolt = new THREE.Mesh()
  private handL = new THREE.Mesh()
  private tint = palette()
  private light = new THREE.DirectionalLight('#fff6ea', 2.6)
  private flash: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private flashFor = 0
  private tip = new THREE.Vector3()
  private phase = 0
  /** 1 while something is being thrown and the rifle is down. */
  private away = 0
  private stride = 0
  /** Springs: backward kick, muzzle climb, roll, and the drop on landing. Value then speed. */
  private spring = { back: [0, 0], up: [0, 0], roll: [0, 0], drop: [0, 0] }
  private sway = { yaw: 0, pitch: 0, lastYaw: 0, lastPitch: 0, set: false }
  private inv = new THREE.Quaternion()

  constructor() {
    const m = tinted(new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.08 }), this.tint)
    for (const x of [this.body, this.mag, this.bolt, this.handL]) x.material = m
    this.left.add(this.handL)
    this.flash = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.19), new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; vec4 p = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); p.xy += position.xy; gl_Position = projectionMatrix * p; }',
      fragmentShader: FLASH, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uSeed: { value: 0 }, uAlpha: { value: 1 } },
    }))
    this.flash.visible = false
    this.rig.add(this.body, this.mag, this.bolt, this.left, this.flash)
    this.scene.add(this.rig, this.light, new THREE.HemisphereLight('#e6eef5', '#7d776c', 2.2))
  }

  setProfile(id: GameId): void {
    const s = SHAPES[id], hex = id === 'cs2'
      ? ['#fff', '#59605c', '#fff', '#4b5150', '#44494d', '#7a5a41', '#fff', '#d9dcd6']
      : ['#fff', '#565c66', '#fff', '#474c54', '#3f454c', '#4c545d', '#fff', '#b9c2c6']
    hex.forEach((h, i) => this.tint[i].set(h))
    const body = new Mesher(), mag = new Mesher(), bolt = new Mesher(), handL = new Mesher()
    addRifle(body, id, true)
    hand(body, 1, new THREE.Vector3(0.1, -0.17, 0.36))
    addMag(mag, id, true)
    bolt.add(tube(0.095, 0.125, 0.074, 0.0055), ROLE.steel, { shade: 1.4, at: [0.022, 0, 0] })
    bolt.add(new THREE.CapsuleGeometry(0.005, 0.02, 4, 8), ROLE.steel, { shade: 1.4, turn: [0, 0, Math.PI / 2], at: [0.034, 0.074, -0.12] })
    hand(handL, -1, new THREE.Vector3(-0.17, -0.25, 0.27))
    for (const [mesh, b] of [[this.body, body], [this.mag, mag], [this.bolt, bolt], [this.handL, handL]] as const) { mesh.geometry.dispose(); mesh.geometry = b.build() }
    this.tip.set(0, 0.052, -s.muzzle)
    this.flash.position.set(0, 0.052, -s.muzzle - 0.03)
  }

  shot(): void {
    const s = this.spring
    s.back[1] += 0.95; s.up[1] += 0.85; s.roll[1] += (Math.random() - 0.5) * 1.6
    this.flashFor = 0.045
    this.flash.material.uniforms.uSeed.value = Math.random() * 6
  }
  land(): void { this.spring.drop[1] -= 0.5 }

  /** Where the muzzle appears, as a point in the main camera's space. */
  muzzle(out: THREE.Vector3, mainFov: number): THREE.Vector3 {
    this.rig.updateMatrix()
    out.copy(this.tip).applyMatrix4(this.rig.matrix)
    const k = Math.tan((mainFov * DEG) / 2) / Math.tan((VIEW_FOV * DEG) / 2)
    out.x *= k; out.y *= k
    return out
  }

  private springs(dt: number): void {
    const s = this.spring
    // Small fixed steps keep the springs steady when a frame is late.
    for (let left = Math.min(dt, 0.1); left > 1e-5; left -= 0.004) {
      const h = Math.min(left, 0.004)
      for (const k of [s.back, s.up, s.roll, s.drop]) { k[1] += (-k[0] * 420 - k[1] * 30) * h; k[0] += k[1] * h }
    }
  }

  /** Pose for this frame. Without a sim (a frozen moment) the gun just rests. `sun` points at the sun in world space. */
  pose(sim: Sim | null, p: GameProfile, dt: number, view: THREE.Camera, sun: THREE.Vector3): void {
    this.light.position.copy(sun).applyQuaternion(this.inv.copy(view.quaternion).invert())
    this.springs(sim ? dt : 0)
    let run = 0, reload = 0
    if (sim) {
      const v = sim.player.vel, sp = Math.hypot(v.x, v.z)
      run = sim.player.ground ? Math.min(1, sp / p.rifle.speed) : 0
      this.stride += (run - this.stride) * (1 - Math.exp(-dt * 10))
      this.phase = (this.phase + (sp * dt * Math.PI) / 1.72) % (Math.PI * 2)
      const w = this.sway, dy = w.set ? sim.player.yaw - w.lastYaw : 0, dp = w.set ? sim.player.pitch - w.lastPitch : 0
      w.lastYaw = sim.player.yaw; w.lastPitch = sim.player.pitch; w.set = true
      const k = 1 - Math.exp(-dt * 14)
      w.yaw += (clamp(Math.atan2(Math.sin(dy), Math.cos(dy)) / Math.max(dt, 1e-3), -8, 8) * 0.006 - w.yaw) * k
      w.pitch += (clamp(dp / Math.max(dt, 1e-3), -8, 8) * 0.005 - w.pitch) * k
      if (sim.weapon.reloading) reload = clamp(1 - (sim.weapon.reloadUntil - sim.time) / p.rifle.reload, 0.0001, 1)
    }
    const down = sim && sim.time < sim.weapon.awayUntil - 0.25 ? 1 : 0
    this.away += (down - this.away) * (1 - Math.exp(-dt * 13))
    const s = this.spring, b = sim ? this.stride : 0, sway = sim ? this.sway : { yaw: 0, pitch: 0 }
    const bx = Math.sin(this.phase) * 0.0075 * b, by = -Math.abs(Math.cos(this.phase)) * 0.0085 * b
    const tilt = ease(reload, 0, 0.13) - ease(reload, 0.82, 0.97)
    const cr = sim ? sim.player.crouch : 0
    this.rig.position.set(0.168 + bx - tilt * 0.04 - cr * 0.008, -0.2 + by + s.drop[0] - tilt * 0.012 + sway.pitch * 0.3 - this.away * 0.42, -0.43 + s.back[0] * 0.9 + b * 0.012)
    this.rig.rotation.set(0.05 + s.up[0] * 0.8 + tilt * 0.05 - sway.pitch - this.away * 0.5, 0.085 + tilt * 0.03 - sway.yaw + bx * 0.6, s.roll[0] * 0.25 - tilt * 0.36 + bx * 1.2 - cr * 0.05)
    // Reload: hand to the magazine, down and out, new one in, then the bolt.
    const reach = ease(reload, 0.06, 0.18) - ease(reload, 0.58, 0.72), out = ease(reload, 0.2, 0.33) - ease(reload, 0.4, 0.55)
    this.left.position.set(0, 0.006 - reach * 0.08 - out * 0.24, -0.3 + reach * 0.165 + out * 0.05)
    this.left.rotation.set(reach * 0.25, 0, -out * 0.3)
    this.mag.position.set(0, -out * 0.24, out * 0.05)
    this.mag.rotation.set(-out * 0.35, 0, -out * 0.3)
    this.bolt.position.z = (ease(reload, 0.7, 0.76) - ease(reload, 0.79, 0.82)) * 0.075 + Math.max(0, s.back[0]) * 1.4
    // The first step after the page opens can be negative.
    this.flashFor -= Math.max(0, dt)
    this.flash.visible = sim !== null && this.flashFor > 0
    this.flash.material.uniforms.uAlpha.value = clamp(this.flashFor / 0.045, 0, 1) * 0.85
  }
}
