import * as THREE from 'three'
import type { V3 } from '../core/vec'
import type { Material } from '../core/world'
import { NOISE, NOISE_UNIFORMS } from './glsl'
import { TONE } from './level'

const quad = (): THREE.InstancedBufferGeometry => {
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3))
  g.setIndex([0, 1, 2, 0, 2, 3])
  return g
}
const attr = (g: THREE.InstancedBufferGeometry, name: string, max: number, size: number): THREE.InstancedBufferAttribute => {
  const a = new THREE.InstancedBufferAttribute(new Float32Array(max * size), size).setUsage(THREE.DynamicDrawUsage)
  g.setAttribute(name, a)
  return a
}
const mesh = (g: THREE.InstancedBufferGeometry, m: THREE.ShaderMaterial, order: number): THREE.Mesh => {
  const x = new THREE.Mesh(g, m)
  x.frustumCulled = false; x.renderOrder = order
  return x
}

const LINE_VERT = /* glsl */`
attribute vec4 aA; attribute vec4 aB; attribute vec4 aC; uniform float uPx;
varying vec4 vColor; varying vec2 vAt; varying float vSeed; varying vec3 vTo;
void main() {
  vec3 d = aB.xyz - aA.xyz; float l = max(length(d), 1e-4); d /= l;
  vec3 p = mix(aA.xyz, aB.xyz, position.x), to = cameraPosition - p; float far = length(to);
  // Lines on the floor lie flat. Lines in the air face the camera. Neither gets thinner than a few pixels.
  vec3 side = normalize(cross(d, aB.w > 0.5 ? vec3(0.0, 1.0, 0.0) : to / far) + 1e-6);
  p += side * position.y * max(aA.w, far * uPx * THIN);
  vColor = aC; vAt = vec2(position.x * l, position.y); vSeed = aA.x * 3.1 + aA.z * 1.7; vTo = to;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`
const STREAK_FRAG = /* glsl */`
varying vec4 vColor; varying vec2 vAt; varying float vSeed; varying vec3 vTo;
// The bullet that hits the player ends at the camera, where the line would be a wide sheet.
void main() { gl_FragColor = vec4(vColor.rgb, vColor.a * (1.0 - vAt.y * vAt.y) * smoothstep(0.5, 2.0, length(vTo))); }`
const CHALK_FRAG = /* glsl */`
varying vec4 vColor; varying vec2 vAt; varying float vSeed;
${NOISE}
void main() {
  vec3 q = vec3(vAt.x * 22.0, vAt.y * 1.6, vSeed);
  float edge = 0.72 + 0.34 * (noise3(q * vec3(0.5, 0.0, 1.0)) - 0.5) - abs(vAt.y);
  float grain = 0.55 + 0.45 * smoothstep(0.25, 0.6, noise3(q * vec3(3.3, 4.7, 1.0)));
  gl_FragColor = vec4(vColor.rgb, vColor.a * smoothstep(0.0, 0.28, edge) * grain);
}`

/** Many short lines in one draw. Refill it whenever it changes. */
export class Lines {
  readonly mesh: THREE.Mesh
  private g = quad()
  private a: THREE.InstancedBufferAttribute
  private b: THREE.InstancedBufferAttribute
  private c: THREE.InstancedBufferAttribute
  private n = 0

  constructor(private max: number, chalk: boolean, depthTest: boolean, order: number, px: { value: number }) {
    this.a = attr(this.g, 'aA', max, 4); this.b = attr(this.g, 'aB', max, 4); this.c = attr(this.g, 'aC', max, 4)
    this.mesh = mesh(this.g, new THREE.ShaderMaterial({
      defines: { THIN: chalk ? '2.6' : '0.8' }, vertexShader: LINE_VERT, fragmentShader: chalk ? CHALK_FRAG : STREAK_FRAG, uniforms: { ...NOISE_UNIFORMS, uPx: px }, transparent: true, depthWrite: false, depthTest, side: THREE.DoubleSide,
    }), order)
  }
  begin(): void { this.n = 0 }
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, half: number, flat: boolean, r: number, g: number, b: number, alpha: number): void {
    if (this.n >= this.max) return
    this.a.setXYZW(this.n, ax, ay, az, half); this.b.setXYZW(this.n, bx, by, bz, flat ? 1 : 0); this.c.setXYZW(this.n, r, g, b, alpha)
    this.n++
  }
  end(): void {
    this.g.instanceCount = this.n; this.mesh.visible = this.n > 0
    if (this.n > 0) this.a.needsUpdate = this.b.needsUpdate = this.c.needsUpdate = true
  }
}

const PUFF_VERT = /* glsl */`
attribute vec4 aP; attribute vec4 aC; attribute vec2 aS; varying vec4 vColor; varying vec2 vP; varying vec2 vS;
void main() {
  vP = vec2(position.x * 2.0 - 1.0, position.y); vColor = aC; vS = aS;
  vec4 p = viewMatrix * vec4(aP.xyz, 1.0); p.xy += vP * aP.w;
  vColor.a *= smoothstep(0.2, 0.9, -p.z);
  gl_Position = projectionMatrix * p;
}`
const PUFF_FRAG = /* glsl */`
varying vec4 vColor; varying vec2 vP; varying vec2 vS;
${NOISE}
void main() {
  float r = length(vP), a;
  if (vS.y > 0.5) a = min(1.0, 2.4 * pow(max(0.0, 1.0 - r), 1.6));
  else a = smoothstep(1.0, 0.25, r + (fbm3(vec3(vP * 1.7, vS.x)) - 0.5) * 0.9);
  gl_FragColor = vec4(vColor.rgb, vColor.a * a);
}`
const DECAL_VERT = /* glsl */`
attribute vec4 aP; attribute vec4 aN; varying vec2 vP; varying float vSeed;
void main() {
  vP = vec2(position.x * 2.0 - 1.0, position.y); vSeed = aN.w;
  vec3 u = abs(aN.y) > 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), v = cross(aN.xyz, u);
  gl_Position = projectionMatrix * viewMatrix * vec4(aP.xyz + aN.xyz * 0.004 + (u * vP.x + v * vP.y) * aP.w, 1.0);
}`
const DECAL_FRAG = /* glsl */`
varying vec2 vP; varying float vSeed;
${NOISE}
void main() {
  float a = atan(vP.y, vP.x), r = length(vP) * (1.0 + 0.5 * (noise3(vec3(cos(a) * 2.2, sin(a) * 2.2, vSeed)) - 0.5));
  float hole = smoothstep(0.34, 0.24, r), chip = smoothstep(0.78, 0.5, r);
  gl_FragColor = vec4(mix(vec3(0.72, 0.71, 0.69), vec3(0.1), hole), max(hole * 0.95, chip * 0.6));
}`

const TRACERS = 32, SPARKS = 160, PUFFS = 64, DECALS = 96
interface Tracer { on: boolean; ax: number; ay: number; az: number; dx: number; dy: number; dz: number; len: number; at: number; wide: number }
interface Spark { left: number; life: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; r: number; g: number; b: number }
interface Puff { left: number; life: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; grow: number; r: number; g: number; b: number; alpha: number; seed: number; glow: number }

const rand = (s: number): number => (Math.random() - 0.5) * 2 * s

/** Tracers, impacts, sparks and bullet holes. Everything is preallocated and reused in turn. */
export class Effects {
  readonly group = new THREE.Group()
  private tracers: Tracer[] = Array.from({ length: TRACERS }, () => ({ on: false, ax: 0, ay: 0, az: 0, dx: 0, dy: 0, dz: 0, len: 0, at: 0, wide: 0 }))
  private sparks: Spark[] = Array.from({ length: SPARKS }, () => ({ left: 0, life: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0, g: 0, b: 0 }))
  private puffs: Puff[] = Array.from({ length: PUFFS }, () => ({ left: 0, life: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, grow: 0, r: 0, g: 0, b: 0, alpha: 0, seed: 0, glow: 0 }))
  private nextTracer = 0
  private nextSpark = 0
  private nextPuff = 0
  private nextDecal = 0
  private lines: Lines
  private pg = quad()
  private dg = quad()
  private pp = attr(this.pg, 'aP', PUFFS, 4)
  private pc = attr(this.pg, 'aC', PUFFS, 4)
  private ps = attr(this.pg, 'aS', PUFFS, 2)
  private dp = attr(this.dg, 'aP', DECALS, 4)
  private dn = attr(this.dg, 'aN', DECALS, 4)
  private tone = new Map<Material, THREE.Color>()
  private puffMesh: THREE.Mesh
  private decalMesh: THREE.Mesh

  constructor(px: { value: number }) {
    for (const [k, v] of Object.entries(TONE)) this.tone.set(k as Material, new THREE.Color().setStyle(v, THREE.LinearSRGBColorSpace))
    this.lines = new Lines(TRACERS + SPARKS, false, true, 5, px)
    this.puffMesh = mesh(this.pg, new THREE.ShaderMaterial({ vertexShader: PUFF_VERT, fragmentShader: PUFF_FRAG, uniforms: { ...NOISE_UNIFORMS }, transparent: true, depthWrite: false }), 6)
    this.decalMesh = mesh(this.dg, new THREE.ShaderMaterial({ vertexShader: DECAL_VERT, fragmentShader: DECAL_FRAG, uniforms: { ...NOISE_UNIFORMS }, transparent: true, depthWrite: false, side: THREE.DoubleSide }), 2)
    this.pg.instanceCount = this.dg.instanceCount = 0
    this.group.add(this.lines.mesh, this.puffMesh, this.decalMesh)
  }

  clear(): void {
    for (const t of this.tracers) t.on = false
    for (const s of this.sparks) s.left = 0
    for (const p of this.puffs) p.left = 0
    this.nextDecal = 0; this.dg.instanceCount = 0
  }

  tracer(a: THREE.Vector3, to: V3, wide: number): void {
    const t = this.tracers[this.nextTracer++ % TRACERS], dx = to.x - a.x, dy = to.y - a.y, dz = to.z - a.z, l = Math.hypot(dx, dy, dz) || 1
    t.on = l > 1; t.ax = a.x; t.ay = a.y; t.az = a.z; t.dx = dx / l; t.dy = dy / l; t.dz = dz / l; t.len = l; t.at = 0; t.wide = wide
  }

  private puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, grow: number, life: number, r: number, g: number, b: number, alpha: number, glow = 0): void {
    const p = this.puffs[this.nextPuff++ % PUFFS]
    p.left = p.life = life; p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz; p.size = size; p.grow = grow
    p.r = r; p.g = g; p.b = b; p.alpha = alpha; p.seed = Math.random() * 50; p.glow = glow
  }
  private spark(p: V3, vx: number, vy: number, vz: number, life: number, r: number, g: number, b: number): void {
    const s = this.sparks[this.nextSpark++ % SPARKS]
    s.left = s.life = life; s.x = p.x; s.y = p.y; s.z = p.z; s.vx = vx; s.vy = vy; s.vz = vz; s.r = r; s.g = g; s.b = b
  }

  /** A bullet met a wall: dust in the wall's colour, a few chips, a hole. */
  impact(p: V3, n: V3, mat: Material): void {
    const c = this.tone.get(mat)!
    for (let i = 0; i < 2; i++) this.puff(p.x + n.x * 0.05, p.y + n.y * 0.05, p.z + n.z * 0.05, n.x * 0.9 + rand(0.3), n.y * 0.9 + 0.25, n.z * 0.9 + rand(0.3), 0.045 + i * 0.03, 0.55, 0.32 + i * 0.14, c.r * 1.08, c.g * 1.08, c.b * 1.08, 0.5)
    for (let i = 0; i < 5; i++) this.spark(p, n.x * 2.4 + rand(1.6), n.y * 2.4 + 0.8 + rand(1.2), n.z * 2.4 + rand(1.6), 0.18 + Math.random() * 0.15, c.r * 0.6, c.g * 0.6, c.b * 0.6)
    const k = this.nextDecal++ % DECALS
    this.dp.setXYZW(k, p.x, p.y, p.z, mat === 'metal' ? 0.032 : 0.045); this.dn.setXYZW(k, n.x, n.y, n.z, Math.random() * 40)
    this.dp.needsUpdate = this.dn.needsUpdate = true
    this.dg.instanceCount = Math.min(DECALS, this.nextDecal)
  }

  /** A bullet met a body. `n` points back at the shooter. */
  hit(p: V3, nx: number, ny: number, nz: number, head: boolean): void {
    for (let i = 0; i < (head ? 14 : 7); i++) this.spark(p, nx * 2.6 + rand(2.6), ny * 2.6 + 0.7 + rand(2.2), nz * 2.6 + rand(2.6), 0.14 + Math.random() * 0.16, 1, head ? 0.93 : 0.82, head ? 0.78 : 0.68)
    this.puff(p.x + nx * 0.06, p.y + ny * 0.06, p.z + nz * 0.06, nx * 0.4, 0.2, nz * 0.4, head ? 0.11 : 0.07, 0.6, 0.2, 0.98, 0.92, 0.86, 0.6)
  }

  flash(p: THREE.Vector3): void { this.puff(p.x, p.y, p.z, 0, 0, 0, 0.23, 0.6, 0.07, 1, 0.97, 0.86, 1, 1) }

  /** A flash went off here. */
  pop(p: V3): void {
    this.puff(p.x, p.y, p.z, 0, 0, 0, 0.9, 7, 0.16, 1, 1, 0.97, 1, 1)
    for (let i = 0; i < 18; i++) this.spark(p, rand(7), rand(7), rand(7), 0.2 + Math.random() * 0.2, 1, 0.98, 0.9)
    for (let i = 0; i < 3; i++) this.puff(p.x, p.y, p.z, rand(0.6), 0.3, rand(0.6), 0.15, 0.5, 0.7, 0.86, 0.86, 0.84, 0.4)
  }
  private dazeIn = 0
  dazed(x: number, y: number, z: number, dt: number): void {
    this.dazeIn -= dt
    if (this.dazeIn > 0) return
    this.dazeIn = 0.05
    this.puff(x + rand(0.05), y + 0.02 + rand(0.05), z + rand(0.05), 0, 0.25, 0, 0.17, 0.25, 0.22, 1, 1, 0.94, 0.85, 1)
  }

  tick(dt: number): void {
    const l = this.lines
    l.begin()
    for (const t of this.tracers) {
      if (!t.on) continue
      // Slow enough to read a direction from, over within a tenth of a second or so.
      t.at += dt * 320
      const b = Math.min(t.len, t.at), a = Math.max(0, Math.min(t.len, t.at - 9))
      if (a >= t.len) { t.on = false; continue }
      l.add(t.ax + t.dx * a, t.ay + t.dy * a, t.az + t.dz * a, t.ax + t.dx * b, t.ay + t.dy * b, t.az + t.dz * b, t.wide, false, 1, 0.95, 0.82, 0.62)
    }
    for (const s of this.sparks) {
      if (s.left <= 0) continue
      s.left -= dt; s.vy -= 9.8 * dt
      s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt
      l.add(s.x, s.y, s.z, s.x - s.vx * 0.022, s.y - s.vy * 0.022, s.z - s.vz * 0.022, 0.005, false, s.r, s.g, s.b, Math.min(1, (Math.max(0, s.left) / s.life) * 2))
    }
    l.end()
    let n = 0
    for (const p of this.puffs) {
      if (p.left <= 0) continue
      p.left -= dt
      const k = Math.max(0, p.left / p.life), drag = Math.exp(-dt * 5)
      p.vx *= drag; p.vy *= drag; p.vz *= drag; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.size += p.grow * dt
      this.pp.setXYZW(n, p.x, p.y, p.z, p.size); this.pc.setXYZW(n, p.r, p.g, p.b, p.alpha * k); this.ps.setXY(n, p.seed, p.glow)
      n++
    }
    this.pg.instanceCount = n; this.puffMesh.visible = n > 0
    if (n > 0) this.pp.needsUpdate = this.pc.needsUpdate = this.ps.needsUpdate = true
    this.decalMesh.visible = this.dg.instanceCount > 0
  }
}
