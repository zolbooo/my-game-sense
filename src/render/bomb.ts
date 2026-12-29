import * as THREE from 'three'
import type { GameProfile } from '../core/profile'
import type { BombView } from '../stage/types'
import { ROLE } from './gun'
import { Mesher, loft, palette, tinted } from './mesher'

const RING_FRAG = /* glsl */`
varying vec2 vP; uniform float uDone;
void main() {
  float r = length(vP), a = fract(atan(vP.x, vP.y) / 6.2831853 + 1.0), w = fwidth(r);
  float band = smoothstep(0.86 - w, 0.86 + w, r) * smoothstep(1.0, 1.0 - 2.0 * w, r);
  gl_FragColor = vec4(vec3(0.95, 0.97, 0.96), band * (a < uDone ? 0.95 : 0.25));
}`

/** The planted bomb or spike: a small device, a light that blinks faster as time runs out, and a ring that fills while someone defuses. */
export class Bomb {
  readonly group = new THREE.Group()
  private body = new THREE.Mesh()
  private lamp: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>
  private ring: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private view: BombView | null = null
  private total = 40
  private beat = 0

  constructor() {
    this.body.material = tinted(new THREE.MeshLambertMaterial(), palette('#fff', '#8d8a78', '#6c6a5c', '#2f3436', '#43494c', '#54605f', '#a9b8b0', '#d8dcd6'))
    this.body.castShadow = this.body.receiveShadow = true
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ toneMapped: false }))
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vP; void main() { vP = position.xy / 0.75; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: RING_FRAG, uniforms: { uDone: { value: 0 } }, transparent: true, depthWrite: false,
    }))
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.012; this.ring.renderOrder = 2
    this.group.add(this.body, this.lamp, this.ring)
    this.group.visible = false
  }

  setProfile(p: GameProfile): void {
    const m = new Mesher()
    this.total = p.bombTime
    if (p.id === 'cs2') {
      for (let i = 0; i < 3; i++) m.add(loft([[-0.15, 0.04, 0.03], [-0.145, 0.045, 0.035], [0.145, 0.045, 0.035], [0.15, 0.04, 0.03]], 12, 6), ROLE.cloth, { turn: [Math.PI / 2, 0, 0], at: [(i - 1) * 0.094, 0.036, 0], shade: 0.92 + i * 0.05 })
      for (const z of [-0.09, 0.09]) m.add(new THREE.BoxGeometry(0.29, 0.076, 0.03), ROLE.gear, { at: [0, 0.038, z] })
      m.add(new THREE.BoxGeometry(0.15, 0.03, 0.11), ROLE.steel, { at: [-0.03, 0.085, 0] })
      m.add(new THREE.BoxGeometry(0.09, 0.006, 0.04), ROLE.visor, { at: [-0.045, 0.102, -0.022] })
      for (let i = 0; i < 6; i++) m.add(new THREE.BoxGeometry(0.018, 0.008, 0.014), ROLE.light, { at: [-0.075 + (i % 3) * 0.026, 0.102, 0.014 + Math.floor(i / 3) * 0.02] })
      this.lamp.position.set(0.03, 0.106, -0.022); this.lamp.scale.setScalar(0.013)
    } else {
      m.add(loft([[0, 0.15, 0.15], [0.03, 0.15, 0.15], [0.06, 0.1, 0.1]], 6, 2), ROLE.steel)
      m.add(loft([[0.05, 0.06, 0.06], [0.14, 0.085, 0.085], [0.42, 0.07, 0.07], [0.5, 0.03, 0.03]], 6, 2), ROLE.stock)
      m.add(loft([[0.19, 0.088, 0.088], [0.23, 0.088, 0.088]], 6, 2), ROLE.light)
      m.add(loft([[0.34, 0.081, 0.081], [0.36, 0.08, 0.08]], 6, 2), ROLE.light)
      this.lamp.position.set(0, 0.52, 0); this.lamp.scale.setScalar(0.028)
    }
    this.body.geometry.dispose()
    this.body.geometry = m.build()
  }

  set(b: BombView | null): void { this.view = b; if (!b) this.beat = 0 }

  tick(dt: number, show: boolean): void {
    const b = this.view
    this.group.visible = b !== null && show
    if (!b) return
    this.group.position.set(b.pos.x, b.pos.y, b.pos.z)
    this.beat = (this.beat + dt / (0.14 + 0.86 * Math.max(0, Math.min(1, b.left / this.total)))) % 1
    this.lamp.material.color.setScalar(this.beat < 0.22 ? 1 : 0.22)
    this.ring.visible = b.defuse !== null
    if (b.defuse !== null) this.ring.material.uniforms.uDone.value = b.defuse
  }
}
