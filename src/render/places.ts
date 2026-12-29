import * as THREE from 'three'
import type { PlaceMark } from '../stage/types'

type State = PlaceMark['state']
/** Told apart by shape as well as colour: a plain post, a thick one, a thin short one. */
const LOOK: Record<State, { color: string; post: number; top: number; ring: number }> = {
  open: { color: '#ffae1f', post: 0.05, top: 3.3, ring: 0.05 },
  sees: { color: '#ff2a2a', post: 0.13, top: 3.3, ring: 0.14 },
  seen: { color: '#35d07f', post: 0.035, top: 3.3, ring: 0.035 },
}
const FROM = 2.3

/**
 * Posts over the places where someone may stand, and a ring on the floor where they would stand. A place still to be checked
 * shows faintly through walls: full strength means it is in the open. Looking at any part of a post counts, so posts stay short.
 */
export class Places {
  readonly group = new THREE.Group()
  private pole = new THREE.CylinderGeometry(1, 1, 1, 10)
  private rings = {} as Record<State, THREE.RingGeometry>
  private paint = {} as Record<State, THREE.MeshBasicMaterial>
  private faint = {} as Record<State, THREE.MeshBasicMaterial>
  private all: { post: THREE.Mesh; ring: THREE.Mesh; ghost: THREE.Mesh }[] = []

  constructor() {
    for (const k of Object.keys(LOOK) as State[]) {
      this.paint[k] = new THREE.MeshBasicMaterial({ color: LOOK[k].color, toneMapped: false, fog: false, side: THREE.DoubleSide })
      this.faint[k] = new THREE.MeshBasicMaterial({ color: LOOK[k].color, toneMapped: false, fog: false, transparent: true, opacity: 0.4, depthWrite: false, depthFunc: THREE.GreaterDepth })
      this.rings[k] = new THREE.RingGeometry(0.45 - LOOK[k].ring, 0.45, 32)
    }
  }

  set(list: readonly PlaceMark[] | null): void {
    const ps = list ?? []
    while (this.all.length < ps.length) {
      const post = new THREE.Mesh(this.pole, this.paint.open), ring = new THREE.Mesh(this.rings.open, this.paint.open), ghost = new THREE.Mesh(this.pole, this.faint.open)
      ghost.renderOrder = 4
      ring.rotation.x = -Math.PI / 2
      this.group.add(post, ring, ghost); this.all.push({ post, ring, ghost })
    }
    this.all.forEach(({ post, ring, ghost }, i) => {
      const p = ps[i]
      post.visible = ring.visible = p !== undefined
      ghost.visible = p !== undefined && p.state !== 'seen'
      if (!p) return
      const l = LOOK[p.state]
      post.material = ring.material = this.paint[p.state]
      ring.geometry = this.rings[p.state]
      post.scale.set(l.post, l.top - FROM, l.post)
      post.position.set(p.at.x, p.at.y + (l.top + FROM) / 2, p.at.z)
      ghost.material = this.faint[p.state]; ghost.scale.copy(post.scale); ghost.position.copy(post.position)
      ring.position.set(p.at.x, p.at.y + 0.02, p.at.z)
    })
  }
}
