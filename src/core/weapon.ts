import type { GameProfile } from './profile'

/** One rifle's firing state. The sim decides when to fire; this decides where the bullet goes and when the gun is ready. */
export class Weapon {
  ammo: number
  /** Position in the spray pattern. Falls back to 0 after the trigger is released. */
  idx = 0
  /** Shots fired since the pattern last fully reset. */
  run = 0
  nextAt = 0
  lastAt = -99
  reloadUntil = 0
  seed = 1
  /** Out of the hands until then: something is being thrown. */
  awayUntil = 0
  held = false
  /** Camera offset from recoil in degrees, eased. */
  view = { yaw: 0, pitch: 0 }
  infinite = false
  private fall = 0

  constructor(private p: GameProfile) { this.ammo = p.rifle.mag }

  get reloading(): boolean { return this.reloadUntil > 0 }

  ready(t: number): boolean { return t >= this.nextAt && t >= this.awayUntil && !this.reloading && this.ammo > 0 }

  /** Cone half-angle in degrees for the next bullet. */
  spread(speedFrac: number, ground: boolean, crouch: number): number {
    const r = this.p.rifle
    return r.standSpread * (1 - 0.2 * crouch) + r.moveSpread(speedFrac) + (ground ? 0 : r.airSpread) + r.bloom(this.idx)
  }

  /** Take a shot at time t. Returns the pattern offset in degrees for this bullet. */
  shoot(t: number, seed: number): { yaw: number; pitch: number; idx: number } {
    if (this.idx < 0.05) { this.idx = 0; this.run = 0; this.seed = seed }
    const idx = this.idx
    const off = this.p.rifle.pattern(idx, this.seed)
    this.idx += 1; this.run += 1
    if (!this.infinite) this.ammo--
    this.lastAt = t
    this.nextAt = t + 1 / this.p.rifle.rate
    this.fall = 0
    return { ...off, idx }
  }

  reload(t: number): boolean {
    if (this.reloading || t < this.awayUntil || this.ammo >= this.p.rifle.mag) return false
    this.reloadUntil = t + this.p.rifle.reload
    return true
  }

  step(t: number, dt: number): void {
    if (this.reloading && t >= this.reloadUntil) { this.reloadUntil = 0; this.ammo = this.p.rifle.mag; this.idx = 0 }
    if (this.idx > 0 && t - this.lastAt > 1.15 / this.p.rifle.rate) {
      if (this.fall === 0) this.fall = this.idx / this.p.rifle.recover
      this.idx = Math.max(0, this.idx - this.fall * dt)
    }
    const off = this.idx > 0 ? this.p.rifle.pattern(this.idx, this.seed) : { yaw: 0, pitch: 0 }
    const k = 1 - Math.exp(-dt * 22)
    this.view.yaw += (off.yaw * this.p.rifle.viewKick - this.view.yaw) * k
    this.view.pitch += (off.pitch * this.p.rifle.viewKick - this.view.pitch) * k
  }
}
