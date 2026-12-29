import * as THREE from 'three'
import type { V3 } from '../core/vec'
import { clamp } from '../core/vec'
import type { Box, Material } from '../core/world'
import { isOpaque } from '../core/world'
import { HAZE, NOISE, NOISE_UNIFORMS } from './glsl'

const MATS: Material[] = ['wall', 'crate', 'floor', 'metal', 'wood', 'trim', 'smoke', 'mark']
export const TONE: Record<Material, string> = {
  wall: '#cbc6ba', crate: '#b3a183', floor: '#949b9d', metal: '#8e9ca6', wood: '#a48e77', trim: '#717d83', smoke: '#c3c8ca', mark: '#ff6a14',
}
/** Marks are drawn solid even when the sim looks through them. */
const shown = (b: Box): boolean => b.mat === 'mark' || isOpaque(b)
/** Boxes that take part in the contact shading. Beyond this many, the rest only miss that soft shade. */
const NEAR = 64
/** Smoke fades out over this many metres outside its box. Inside the box it is always solid, like the sim says. */
const FRINGE = 0.36
/** Toward the sun. High, so shadows stay short. */
const SUN = new THREE.Vector3(0.42, 1, 0.34).normalize()
const SUN_X = new THREE.Vector3(0, 1, 0).cross(SUN).normalize(), SUN_Y = SUN.clone().cross(SUN_X)

const SURFACE = /* glsl */`
uniform vec3 uTone[8]; uniform vec3 uMid[${NEAR}]; uniform vec3 uHalf[${NEAR}]; uniform int uCount; uniform sampler2D uDigits;
varying vec3 vPos; flat varying vec3 vN; flat varying vec3 vLo; flat varying vec3 vHi; flat varying vec2 vMat;
${NOISE}
// Paint on every whole number, width w. How much of the stretch from a to b it covers, from the exact sum of its parts.
vec2 covered(vec2 a, vec2 b, float w) { return ((floor(b) - floor(a)) * w + min(fract(b), w) - min(fract(a), w)) / (b - a); }
// Painted lines in both directions. Each pixel shows its share of paint, so far lines fade and never flicker.
float lines(vec2 uv, vec2 fw, float period, float width) {
  float w = width / period; vec2 at = uv / period + 0.5 * w, reach = max(fw / period * 0.75, 1e-4);
  vec2 bare = 1.0 - covered(at - reach, at + reach, w);
  return 1.0 - bare.x * bare.y;
}
float number(vec2 q, float size, float value, vec2 dx, vec2 dy) {
  q /= vec2(size * 0.58, size); dx /= vec2(size * 0.58, size); dy /= vec2(size * 0.58, size);
  float n = value > 9.5 ? 2.0 : 1.0;
  if (q.x < 0.0 || q.x >= n || q.y < 0.0 || q.y >= 1.0 || value > 99.5) return 0.0;
  float d = n > 1.5 && q.x < 1.0 ? floor(value / 10.0 + 0.001) : mod(value + 0.001, 10.0);
  return textureGrad(uDigits, vec2((floor(d) + fract(q.x)) / 10.0, q.y), dx * vec2(0.1, 1.0), dy * vec2(0.1, 1.0)).r;
}
vec3 surface() {
  int m = int(vMat.x + 0.5);
  vec3 tone = uTone[m]; vec3 an = abs(vN);
  bool flatTop = an.y > 0.5;
  vec2 uv = flatTop ? vec2(vPos.x, -vPos.z) : an.x > 0.5 ? vec2(-vN.x * vPos.z, vPos.y) : vec2(vN.z * vPos.x, vPos.y);
  vec2 dx = dFdx(uv), dy = dFdy(uv), fw = abs(dx) + abs(dy);
  if (vMat.y > 0.5 && vN.y > 0.5) return tone * 0.32;
  if (m == 7) return tone;
  vec3 e3 = min(vPos - vLo, vHi - vPos) + an * 1e3;
  float edge = min(e3.x, min(e3.y, e3.z)), px = max(fw.x, fw.y);
  float far = smoothstep(0.6, 0.06, px);
  // Wear, wide and faint, so large faces are not flat.
  tone *= 0.955 + 0.09 * mix(0.5, noise3(vPos * 0.9) * 0.6 + noise3(vPos * 5.3) * 0.4, far);
  vec2 cell = floor(uv);
  tone *= 1.0 + (mod(cell.x + cell.y, 2.0) - 0.5) * 0.045 * far;
  if (m == 4) { // wood: planks
    float k = floor(uv.y / 0.2);
    tone *= 0.93 + 0.14 * mix(0.5, grain(vec3(k, floor(vLo.x * 7.0), 3.0)), far);
    tone *= 1.0 - 0.3 * lines(vec2(0.1, uv.y), vec2(1e-4, fw.y), 0.2, 0.012);
    tone *= 0.97 + 0.06 * mix(0.5, noise3(vec3(uv * vec2(3.0, 60.0), k)), smoothstep(0.02, 0.003, px));
  } else if (m == 3) { // metal: ribs
    float rib = abs(fract(uv.x / 0.3) - 0.5) * 2.0;
    tone *= mix(1.0, 0.92 + 0.14 * smoothstep(0.25, 0.45, rib), smoothstep(0.15, 0.03, px));
  } else if (m == 1) { // crate: a frame
    tone *= mix(1.0, 0.84, smoothstep(0.075 + px, 0.075 - px, edge)) * (1.0 - 0.28 * smoothstep(0.012 + px, 0.006, abs(edge - 0.081)));
  }
  float thin = lines(uv, fw, 1.0, m == 2 ? 0.016 : 0.013), strong = lines(uv, fw, 5.0, 0.032);
  vec3 paint = mix(tone, vec3(0.86, 0.88, 0.88), 0.75);
  float mark = 0.0;
  if (m == 2 && vN.y > 0.5) { // floor: metres from the origin line, every 5 m
    vec2 at = vec2(uv.x - floor(uv.x / 5.0) * 5.0, uv.y - floor(uv.y / 5.0) * 5.0);
    mark = number(at - vec2(0.1, 0.1), 0.34, abs(floor(uv.y / 5.0) * 5.0), dx, dy);
  } else if (!flatTop && m != 5) { // height above the floor, every 2 m along
    vec2 at = vec2(uv.x - floor(uv.x / 2.0) * 2.0, fract(uv.y));
    float v = floor(uv.y);
    if (v > 0.5) mark = number(at - vec2(0.07, 0.06), 0.21, v, dx, dy);
  }
  float amount = m == 5 ? 0.16 : 0.42;
  tone = mix(tone, paint, max(max(thin * amount, strong * (m == 5 ? 0.25 : 0.66)), mark * 0.85));
  // A lighter worn edge separates a box from what is behind it.
  if (m != 2) tone = mix(tone, vec3(0.8), 0.3 * smoothstep(0.016 + px, 0.004, edge) * smoothstep(0.12, 0.02, px));
  return tone;
}
// How much sky a point sees past the boxes near it: a tight contact shade and a wide one.
float contact() {
  vec3 a = vPos + vN * 0.22, b = vPos + vN * 0.95; float da = min(a.y, 0.22), db = min(b.y, 0.95);
  if (distance(vPos, cameraPosition) < 70.0) for (int i = 0; i < uCount; i++) {
    da = min(da, length(max(abs(a - uMid[i]) - uHalf[i], 0.0)));
    db = min(db, length(max(abs(b - uMid[i]) - uHalf[i], 0.0)));
  }
  return mix(0.52, 1.0, smoothstep(0.0, 1.0, da / 0.22)) * mix(0.78, 1.0, smoothstep(0.0, 1.0, db / 0.95));
}
`

const SMOKE_VERT = /* glsl */`
varying vec3 vPos; flat varying vec3 vLo; flat varying vec3 vHi;
void main() {
  vec4 w = instanceMatrix * vec4(position, 1.0); vPos = w.xyz;
  vec3 h = vec3(instanceMatrix[0][0], instanceMatrix[1][1], instanceMatrix[2][2]) * 0.5 - ${FRINGE};
  vLo = instanceMatrix[3].xyz - h; vHi = instanceMatrix[3].xyz + h;
  gl_Position = projectionMatrix * viewMatrix * w;
}`
const SMOKE_FRAG = /* glsl */`
uniform mat4 projectionMatrix; uniform float uTime; uniform vec3 uTone; uniform vec3 uHaze;
varying vec3 vPos; flat varying vec3 vLo; flat varying vec3 vHi;
${NOISE}
float box(vec3 p) { vec3 q = max(vLo - p, p - vHi); return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
void main() {
  vec3 ro = cameraPosition, rd = normalize(vPos - ro), inv = 1.0 / rd;
  vec3 a = (vLo - ro) * inv, b = (vHi - ro) * inv, lo = min(a, b), hi = max(a, b);
  float near = max(max(lo.x, lo.y), max(lo.z, 0.0)), far = min(hi.x, min(hi.y, hi.z));
  float alpha = 1.0, t = near;
  a = (vLo - ${FRINGE} - ro) * inv; b = (vHi + ${FRINGE} - ro) * inv; lo = min(a, b); hi = max(a, b);
  float t0 = max(max(lo.x, lo.y), max(lo.z, 0.0)), t1 = min(hi.x, min(hi.y, hi.z));
  vec3 drift = vec3(uTime * 0.05, -uTime * 0.09, uTime * 0.03);
  if (far <= near) {
    // The ray passes the box: fade with how close it comes, broken up by noise.
    float best = 9.0;
    for (int i = 0; i < 9; i++) { float s = mix(t0, t1, float(i) / 8.0), d = box(ro + rd * s); if (d < best) { best = d; t = s; } }
    float h = (t1 - t0) / 8.0;
    for (int i = 0; i < 4; i++) {
      h *= 0.5; float d = box(ro + rd * max(t - h, t0)), e = box(ro + rd * min(t + h, t1));
      if (d < best && d <= e) { best = d; t = max(t - h, t0); } else if (e < best) { best = e; t = min(t + h, t1); }
    }
    vec3 q = (ro + rd * t) * 1.9 + drift * 2.0;
    float reach = 0.05 + ${FRINGE} * smoothstep(0.3, 0.72, noise3(q) * 0.62 + noise3(q * 2.9) * 0.38);
    alpha = smoothstep(reach, reach * 0.25, best);
    if (alpha < 0.03) discard;
  }
  // Billows: light each point by whether the smoke thins out toward the sun, a little way in and then deeper.
  float lit = 0.0;
  for (int i = 0; i < 3; i++) {
    vec3 p = (ro + rd * (t0 + 0.3 + float(i) * 0.45)) * (0.8 + float(i) * 0.5) + drift;
    lit += (fbm3(p) - fbm3(p + vec3(0.24, 0.5, 0.18))) * (1.0 - float(i) * 0.28);
  }
  vec3 p = ro + rd * (t0 + 0.4);
  float high = clamp((p.y - vLo.y) / max(vHi.y - vLo.y, 0.1), 0.0, 1.0);
  vec3 c = uTone * (0.84 + 0.15 * high + clamp(lit * 0.42, -0.2, 0.16)) * mix(vec3(0.95, 0.985, 1.02), vec3(1.0), high);
  gl_FragColor = vec4(mix(c, uHaze, smoothstep(${HAZE.near.toFixed(1)}, ${HAZE.far.toFixed(1)}, t)), alpha);
  vec4 clip = projectionMatrix * viewMatrix * vec4(ro + rd * max(t, 0.06), 1.0);
  gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
}`

const SKY_FRAG = /* glsl */`
varying vec3 vDir; uniform vec3 uHaze; uniform float uTime;
${NOISE}
void main() {
  vec3 d = normalize(vDir);
  float up = max(d.y, 0.0);
  vec3 c = mix(uHaze, vec3(0.655, 0.725, 0.775), smoothstep(0.02, 0.75, up));
  if (d.y > 0.01) {
    vec2 q = d.xz / (d.y + 0.16);
    float n = fbm3(vec3(q * 0.9, uTime * 0.008)), m = fbm3(vec3(q * 2.3 + 4.0, 2.0 + uTime * 0.012));
    c = mix(c, vec3(0.905, 0.925, 0.935), smoothstep(0.36, 0.72, n * 0.7 + m * 0.3) * smoothstep(0.03, 0.3, d.y) * 0.75);
  }
  // Grey blocks on the horizon, far outside the range. They give turning something to be read against.
  float a = atan(d.x, d.z) / 6.2831853 + 0.5;
  for (int i = 0; i < 2; i++) {
    float n = i == 0 ? 73.0 : 41.0, k = floor(a * n), h = grain(vec3(k, float(i) * 9.0, 5.0));
    float inset = abs(fract(a * n) - 0.5) * 2.0, w = 0.35 + 0.6 * grain(vec3(k, 3.0, float(i)));
    float top = (h > 0.42 ? 0.012 + 0.05 * h * (i == 0 ? 0.65 : 1.0) : 0.0), px = fwidth(d.y);
    c = mix(c, uHaze * (i == 0 ? 0.955 : 0.925), smoothstep(top + px, top, d.y) * step(inset, w) * step(0.001, top));
  }
  gl_FragColor = vec4(c, 1.0);
}`

/** Digits 0 to 9 in one row, white on black. */
function digits(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 256
  const x = c.getContext('2d')!, t = new THREE.CanvasTexture(c)
  const paint = (): void => {
    x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height)
    x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle'
    x.font = '600 210px "Barlow Condensed", "DIN Condensed", "Arial Narrow", sans-serif'
    for (let i = 0; i < 10; i++) x.fillText(String(i), i * 128 + 64, 138, 100)
    t.needsUpdate = true
  }
  paint()
  void document.fonts.load('600 210px "Barlow Condensed"', '0123456789').then(f => { if (f.length) paint() })
  t.anisotropy = 8
  return t
}

/** The range: every box in one instanced draw, plus smoke, sky and light. */
export class Level {
  readonly group = new THREE.Group()
  readonly sun = new THREE.DirectionalLight('#fff4e4', 2.1)
  private solid: THREE.InstancedMesh
  private glass: THREE.InstancedMesh
  private smoke: THREE.InstancedMesh
  private sky: THREE.Mesh
  private time = { value: 0 }
  private count = { value: 0 }
  private mid = new Float32Array(NEAR * 3)
  private half = new Float32Array(NEAR * 3)

  constructor() {
    const haze = { value: new THREE.Color().setStyle(HAZE.color, THREE.LinearSRGBColorSpace) }
    const uniforms = {
      ...NOISE_UNIFORMS, uTone: { value: MATS.map(m => new THREE.Color(TONE[m])) }, uMid: { value: this.mid }, uHalf: { value: this.half }, uCount: this.count, uDigits: { value: digits() },
    }
    const surface = (o: THREE.MeshLambertMaterialParameters): THREE.MeshLambertMaterial => {
      const m = new THREE.MeshLambertMaterial(o)
      m.onBeforeCompile = s => {
        Object.assign(s.uniforms, uniforms)
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aMat; varying vec3 vPos; flat varying vec3 vN; flat varying vec3 vLo; flat varying vec3 vHi; flat varying vec2 vMat;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vec3 size = vec3(instanceMatrix[0][0], instanceMatrix[1][1], instanceMatrix[2][2]) * 0.5;
            vPos = (instanceMatrix * vec4(position, 1.0)).xyz; vN = normal; vMat = aMat; vLo = instanceMatrix[3].xyz - size; vHi = instanceMatrix[3].xyz + size;`)
        s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${SURFACE}`)
          .replace('#include <color_fragment>', 'diffuseColor.rgb = surface();')
          .replace('#include <aomap_fragment>', 'float shade = contact(); reflectedLight.indirectDiffuse *= shade; reflectedLight.directDiffuse *= mix(1.0, shade, 0.4);')
      }
      return m
    }
    this.solid = this.pool(surface({}), 128)
    this.solid.castShadow = this.solid.receiveShadow = true
    this.glass = this.pool(surface({ transparent: true, opacity: 0.22, depthWrite: false }), 16)
    this.glass.receiveShadow = true
    this.glass.renderOrder = 1
    this.smoke = this.pool(new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, transparent: true, side: THREE.BackSide,
      uniforms: { ...NOISE_UNIFORMS, uTime: this.time, uTone: { value: new THREE.Color().setStyle(TONE.smoke, THREE.LinearSRGBColorSpace) }, uHaze: haze },
    }), 16)
    this.smoke.renderOrder = 3
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); }',
      fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, depthTest: false, uniforms: { ...NOISE_UNIFORMS, uHaze: haze, uTime: this.time },
    }))
    this.sky.frustumCulled = false
    this.sky.renderOrder = -1
    const s = this.sun.shadow
    this.sun.castShadow = true
    s.mapSize.set(2048, 2048); s.radius = 2.2; s.bias = -0.0004; s.normalBias = 0.025; s.camera.near = 1; s.camera.far = 220
    this.group.add(this.sky, this.solid, this.glass, this.smoke, this.sun, this.sun.target, new THREE.HemisphereLight('#e3edf6', '#a09a90', 2.35))
  }

  private pool(m: THREE.Material, size: number): THREE.InstancedMesh {
    const g = new THREE.BoxGeometry(1, 1, 1)
    g.setAttribute('aMat', new THREE.InstancedBufferAttribute(new Float32Array(size * 2), 2).setUsage(THREE.DynamicDrawUsage))
    const mesh = new THREE.InstancedMesh(g, m, size)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    ;(mesh.instanceMatrix.array as Float32Array).fill(0)
    mesh.frustumCulled = false
    mesh.count = 0
    return mesh
  }

  private grow(mesh: THREE.InstancedMesh, need: number): THREE.InstancedMesh {
    if (need <= mesh.instanceMatrix.count) return mesh
    const next = this.pool(mesh.material as THREE.Material, Math.max(need, mesh.instanceMatrix.count * 2))
    next.castShadow = mesh.castShadow; next.receiveShadow = mesh.receiveShadow; next.renderOrder = mesh.renderOrder
    this.group.remove(mesh); this.group.add(next)
    mesh.geometry.dispose(); mesh.dispose()
    return next
  }

  private put(mesh: THREE.InstancedMesh, i: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: number, cut: boolean): void {
    const m = mesh.instanceMatrix.array as Float32Array, k = i * 16
    m[k] = x1 - x0; m[k + 5] = y1 - y0; m[k + 10] = z1 - z0; m[k + 12] = (x0 + x1) / 2; m[k + 13] = (y0 + y1) / 2; m[k + 14] = (z0 + z1) / 2; m[k + 15] = 1
    const a = mesh.geometry.getAttribute('aMat') as THREE.BufferAttribute
    a.setXY(i, mat, cut ? 1 : 0)
  }

  /** Let a box shade what stands next to it. Returns how many do so far. */
  private shade(n: number, b: Box, top: number): number {
    if (n >= NEAR) return n
    const k = n * 3
    this.mid[k] = (b.min.x + b.max.x) / 2; this.mid[k + 1] = (b.min.y + top) / 2; this.mid[k + 2] = (b.min.z + b.max.z) / 2
    this.half[k] = (b.max.x - b.min.x) / 2; this.half[k + 1] = (top - b.min.y) / 2; this.half[k + 2] = (b.max.z - b.min.z) / 2
    return n + 1
  }

  /** Show these boxes. Everything above `cut` metres is sliced off, for looking in from above. */
  set(boxes: Box[], cut = Infinity): void {
    let solid = 1, glass = 0, smoke = 0
    for (const b of boxes) { if (b.mat === 'smoke') smoke++; else if (shown(b)) solid++; else glass++ }
    this.solid = this.grow(this.solid, solid); this.glass = this.grow(this.glass, glass); this.smoke = this.grow(this.smoke, smoke)
    this.put(this.solid, 0, -260, -1, -260, 260, 0, 260, 2, false)
    solid = 1; glass = 0; smoke = 0
    let near = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const b of boxes) {
      if (b.min.y >= cut) continue
      const mat = MATS.indexOf(b.mat), top = Math.min(b.max.y, cut), sliced = b.max.y > cut
      if (b.mat === 'smoke') {
        near = this.shade(near, b, top)
        this.put(this.smoke, smoke++, b.min.x - FRINGE, b.min.y - FRINGE, b.min.z - FRINGE, b.max.x + FRINGE, top + FRINGE, b.max.z + FRINGE, mat, false)
        continue
      }
      // Faces of two materials in one plane would flicker, so each material sits a hair further in than the last.
      const e = mat * 0.0011
      this.put(shown(b) ? this.solid : this.glass, shown(b) ? solid++ : glass++, b.min.x + e, b.min.y, b.min.z + e, b.max.x - e, top - e, b.max.z - e, mat, sliced)
      if (!shown(b)) continue
      near = this.shade(near, b, top)
      for (let i = 0; i < 8; i++) {
        const x = i & 1 ? b.max.x : b.min.x, y = i & 2 ? top : b.min.y, z = i & 4 ? b.max.z : b.min.z
        const u = x * SUN_X.x + y * SUN_X.y + z * SUN_X.z, v = x * SUN_Y.x + y * SUN_Y.y + z * SUN_Y.z
        x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v)
      }
    }
    this.count.value = near
    for (const [m, n] of [[this.solid, solid], [this.glass, glass], [this.smoke, smoke]] as const) {
      m.count = n; m.visible = n > 0
      m.instanceMatrix.needsUpdate = true
      m.geometry.getAttribute('aMat').needsUpdate = true
    }
    // Fit the shadow map to the arena, not to the whole floor.
    const any = solid > 1, w = any ? clamp((x1 - x0) / 2 + 0.5, 6, 60) : 6, h = any ? clamp((y1 - y0) / 2 + 0.5, 6, 60) : 6
    const cx = any ? (x0 + x1) / 2 : 0, cy = any ? (y0 + y1) / 2 : 0, c = this.sun.shadow.camera
    this.sun.target.position.copy(SUN_X).multiplyScalar(cx).addScaledVector(SUN_Y, cy)
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN, 110)
    c.left = -w; c.right = w; c.top = h; c.bottom = -h
    c.updateProjectionMatrix()
  }

  /** Inside smoke nothing else can be seen, so nothing else is drawn. */
  from(boxes: Box[], eye: V3): void {
    let clear = true
    for (const b of boxes) if (b.mat === 'smoke' && eye.x > b.min.x && eye.x < b.max.x && eye.y > b.min.y && eye.y < b.max.y && eye.z > b.min.z && eye.z < b.max.z) clear = false
    this.solid.visible = this.sky.visible = clear
    this.glass.visible = clear && this.glass.count > 0
  }

  tick(dt: number): void { this.time.value = (this.time.value + dt) % 3600 }
}
