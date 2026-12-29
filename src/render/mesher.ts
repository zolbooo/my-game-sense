import * as THREE from 'three'

/** One cross-section of a loft: height, half-width, half-depth, and the centre it sits on. */
export type Ring = [y: number, rx: number, rz: number, cz?: number, cx?: number]

/** A smooth closed shape through a stack of rounded-square rings along +y. `square` 2 is an ellipse, higher is boxier. */
export function loft(rings: Ring[], seg = 14, square = 2.4): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [], e = 2 / square
  const pw = (v: number): number => Math.sign(v) * Math.abs(v) ** e
  for (const [y, rx, rz, cz = 0, cx = 0] of rings) {
    for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2; pos.push(cx + rx * pw(Math.cos(a)), y, cz + rz * pw(Math.sin(a))) }
  }
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < seg; i++) {
      const a = r * seg + i, b = r * seg + ((i + 1) % seg)
      idx.push(a, a + seg, b, b, a + seg, b + seg)
    }
  }
  for (const [r, flip] of [[0, false], [rings.length - 1, true]] as const) {
    const [y, , , cz = 0, cx = 0] = rings[r], c = pos.length / 3
    pos.push(cx, y, cz)
    for (let i = 0; i < seg; i++) { const a = r * seg + i, b = r * seg + ((i + 1) % seg); if (flip) idx.push(c, b, a); else idx.push(c, a, b) }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** A side silhouette cut out of a plate: points are [forward, up], forward ends up as -z. */
export function plate(points: [number, number][], width: number, bevel = 0.003): THREE.BufferGeometry {
  const s = new THREE.Shape(points.map(p => new THREE.Vector2(p[0], p[1])))
  const g = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: 6 })
  g.translate(0, 0, -(width - bevel * 2) / 2)
  g.rotateY(Math.PI / 2)
  return g
}

/** A tube along the forward axis from f0 to f1 at height y. */
export function tube(f0: number, f1: number, y: number, r: number, seg = 14): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, f1 - f0, seg)
  g.rotateX(Math.PI / 2)
  g.translate(0, y, -(f0 + f1) / 2)
  return g
}

/** Collects parts into one geometry. Each vertex carries a colour role, a shade, and optionally the one bone it follows. */
export class Mesher {
  private pos: number[] = []
  private nor: number[] = []
  private role: number[] = []
  private bone: number[] = []
  private idx: number[] = []

  add(g: THREE.BufferGeometry, role: number, o: { bone?: number; shade?: number; at?: [number, number, number]; turn?: [number, number, number]; m?: THREE.Matrix4 } = {}): this {
    if (o.turn) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...o.turn)))
    if (o.at) g.translate(...o.at)
    if (o.m) g.applyMatrix4(o.m)
    const base = this.pos.length / 3, p = g.getAttribute('position'), n = g.getAttribute('normal'), ix = g.getIndex()
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i)); this.nor.push(n.getX(i), n.getY(i), n.getZ(i))
      this.role.push(role, o.shade ?? 1); this.bone.push(o.bone ?? 0, 0, 0, 0)
    }
    const c = ix ? ix.count : p.count
    for (let i = 0; i < c; i++) this.idx.push(base + (ix ? ix.getX(i) : i))
    g.dispose()
    return this
  }

  build(skinned = false): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('aRole', new THREE.Float32BufferAttribute(this.role, 2))
    if (skinned) {
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.bone, 4))
      const w = new Float32Array(this.bone.length)
      for (let i = 0; i < w.length; i += 4) w[i] = 1
      g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4))
    }
    g.setIndex(this.idx)
    return g
  }
}

export const ROLES = 8

/** Makes a lit material take its colour from the vertex's role. Change the colours in `tint` at any time. */
export function tinted<M extends THREE.Material>(m: M, tint: THREE.Color[], glow = 0): M {
  m.onBeforeCompile = s => {
    s.uniforms.uTint = { value: tint }
    s.uniforms.uGlow = { value: glow }
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nattribute vec2 aRole; uniform vec3 uTint[${ROLES}]; varying vec3 vTint;`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTint = uTint[int(aRole.x + 0.5)] * aRole.y;')
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vTint; uniform float uGlow;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= vTint; totalEmissiveRadiance += vTint * uGlow;')
  }
  return m
}

export const palette = (...hex: string[]): THREE.Color[] => Array.from({ length: ROLES }, (_, i) => new THREE.Color(hex[i] ?? '#ff00ff'))
