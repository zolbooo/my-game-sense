import * as THREE from 'three'
import type { Sim } from '../core/sim'
import { lerp } from '../core/vec'

const MOST = 6

/** Flashes in the air, and the white-out when one catches the player. */
export class Flashes {
  readonly group = new THREE.Group()
  /** Drawn over everything, the gun included. */
  readonly cover = new THREE.Scene()
  private cans: THREE.Mesh[] = []
  private sheet: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private white = new THREE.Color('#fffdf6')
  private grey = new THREE.Color('#4a4d52')

  constructor() {
    const g = new THREE.CapsuleGeometry(0.045, 0.09, 4, 12), m = new THREE.MeshStandardMaterial({ color: '#2b2f33', roughness: 0.6, metalness: 0.2 })
    for (let i = 0; i < MOST; i++) { const c = new THREE.Mesh(g, m); c.visible = false; this.cans.push(c); this.group.add(c) }
    this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform vec3 uColor; uniform float uAlpha; void main() { gl_FragColor = vec4(uColor, uAlpha);\n#include <colorspace_fragment>\n }',
      transparent: true, depthTest: false, depthWrite: false, uniforms: { uColor: { value: this.white }, uAlpha: { value: 0 } },
    }))
    this.sheet.frustumCulled = false
    this.cover.add(this.sheet)
  }

  /** Grey instead of white, for people a bright screen bothers. It hides just as much. */
  soft(on: boolean): void { this.sheet.material.uniforms.uColor.value = on ? this.grey : this.white }

  hide(): void { this.group.visible = false; this.sheet.material.uniforms.uAlpha.value = 0 }

  draw(sim: Sim): void {
    this.group.visible = true
    this.cans.forEach((c, i) => {
      const f = sim.flashes[i]
      c.visible = f !== undefined
      if (!f) return
      c.position.set(lerp(f.prev.x, f.pos.x, sim.alpha), lerp(f.prev.y, f.pos.y, sim.alpha), lerp(f.prev.z, f.pos.z, sim.alpha))
      const spin = (sim.time - f.bornT) * 13
      c.rotation.set(spin, f.id, spin * 0.6)
    })
    this.sheet.material.uniforms.uAlpha.value = sim.player.alive ? Math.min(1, sim.blind * 1.02) : 0
  }

  get covering(): boolean { return this.sheet.material.uniforms.uAlpha.value > 0.004 }
}
