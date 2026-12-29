import type { Actor } from '../core/actor'
import type { Rng } from '../core/rng'
import type { Sim } from '../core/sim'
import type { V3 } from '../core/vec'
import { DEG, clamp, dist2d, pitchTo, wrap, yawTo } from '../core/vec'
import { headOf, sight, speed2d } from '../core/body'

export interface HandsOpts {
  /** Seconds to react to something new. */
  react?: number
  /** Aim error after a flick: degrees plus a share of the flick. */
  error?: number
  /** Seconds between corrections. */
  every?: number
}

/**
 * Human-like hands for scripted players. Reacts late, flicks with an error, corrects in steps. Good enough to pass a
 * fair set, never perfect, so a set tuned against it stays playable for a person.
 */
export class Hands {
  private key: unknown = null
  private since = 0
  /** What is left between crosshair and point, easing from r0 to r1. The eye follows the point itself. */
  private flick: { y0: number; p0: number; y1: number; p1: number; t0: number; t1: number; n: number } | null = null
  private was: { yaw: number; t: number } | null = null
  private seen = new Map<number, number>()
  private down = false
  private readonly react: number
  private readonly error: number
  private readonly every: number

  constructor(private rng: Rng, o: HandsOpts = {}) { this.react = o.react ?? 0.24; this.error = o.error ?? 0.3; this.every = o.every ?? 0.13 }

  /** Call when a new rep starts. */
  reset(): void { this.key = null; this.flick = null; this.was = null; this.seen.clear(); this.down = false }

  /**
   * Move the crosshair to a point, tracking it if it moves. A new `key` means a new thing to aim at: it costs a reaction
   * unless `expected`. Returns degrees left between crosshair and point.
   */
  aim(sim: Sim, key: unknown, point: V3, expected = false): number {
    const eye = sim.eye(1), v = sim.viewAngles(), to = yawTo(eye, point), up = pitchTo(eye, point)
    const ry = wrap(v.yaw - to), rp = v.pitch - up, off = Math.hypot(ry * Math.cos(v.pitch), rp) / DEG
    // How fast the point crosses the view. Tracking gets shakier with it.
    const rate = this.was && sim.time > this.was.t ? Math.min(3, Math.abs(wrap(to - this.was.yaw)) / (sim.time - this.was.t)) : 0
    this.was = { yaw: to, t: sim.time }
    if (key !== this.key) { this.key = key; this.since = sim.time + (expected ? 0 : this.react * Math.exp(this.rng.gauss(0, 0.12))); this.flick = null }
    if (sim.time < this.since) return off
    if (!this.flick || sim.time >= this.flick.t1) {
      const n = this.flick ? this.flick.n + 1 : 0
      const sd = ((n === 0 ? this.error : this.error * 0.4) + off * (n === 0 ? 0.07 : 0.1)) * DEG + rate * 0.012
      const time = n === 0 ? 0.07 + 0.045 * Math.log2(off / 0.6 + 1) : this.every
      this.flick = { y0: ry, p0: rp, y1: this.rng.gauss(0, sd), p1: this.rng.gauss(0, sd * 0.6), t0: sim.time, t1: sim.time + time, n }
    }
    const f = this.flick, u = clamp((sim.time - f.t0) / (f.t1 - f.t0), 0, 1), k = 1 - (1 - u) ** 3
    sim.look(wrap(to + f.y0 + (f.y1 - f.y0) * k - v.yaw), up + f.p0 + (f.p1 - f.p0) * k - v.pitch)
    return off
  }

  /** Turn at a steady rate, for looking around without a target. */
  sweep(sim: Sim, yaw: number, pitch = 0, degPerSec = 240): boolean {
    this.key = null; this.flick = null
    const most = degPerSec * DEG * (1 / 128), dy = wrap(yaw - sim.player.yaw), dp = pitch - sim.player.pitch
    sim.look(clamp(dy, -most, most), clamp(dp, -most, most))
    return Math.abs(dy) < 0.5 * DEG
  }

  tap(sim: Sim): void { sim.trigger(true); sim.trigger(false); this.down = false }
  hold(sim: Sim, on: boolean): void { if (on !== this.down) { this.down = on; sim.trigger(on) } }

  /** Walk toward a floor point. True when there. */
  go(sim: Sim, x: number, z: number, gait: 'run' | 'walk' = 'run', near = 0.15): boolean {
    const p = sim.player, dx = x - p.pos.x, dz = z - p.pos.z
    if (Math.hypot(dx, dz) <= near) { this.still(sim); return true }
    this.push(sim, dx, dz, gait === 'walk')
    return false
  }
  /** Press the keys that move toward a world direction. */
  push(sim: Sim, dx: number, dz: number, walk = false): void {
    const l = Math.hypot(dx, dz) || 1, s = Math.sin(sim.player.yaw), c = Math.cos(sim.player.yaw)
    sim.input.fwd = (-s * dx - c * dz) / l; sim.input.side = (c * dx - s * dz) / l; sim.input.walk = walk
  }
  /** Let go of the keys. */
  still(sim: Sim): void { sim.input.fwd = 0; sim.input.side = 0 }
  /** Tap the opposite key until slow, then let go. */
  counter(sim: Sim): void {
    const v = sim.player.vel
    if (speed2d(sim.player) > sim.profile.rifle.speed * 0.12) this.push(sim, -v.x, -v.z); else this.still(sim)
  }

  /** Enemies in view, nearest first, each only after it has been in view for a reaction time. */
  enemies(sim: Sim, react = this.react): Actor[] {
    const eye = sim.eye(1), out: Actor[] = []
    for (const a of sim.actors) {
      if (!a.alive || a.hidden || a.team !== 'enemy') continue
      const ahead = Math.abs(wrap(yawTo(eye, a.pos) - sim.player.yaw)) < 52 * DEG
      if (!ahead || sight(sim.world, eye, a, sim.profile).share < 0.15) { const t = this.seen.get(a.id); if (t !== undefined && sim.time - t > 1.2) this.seen.delete(a.id); continue }
      if (!this.seen.has(a.id)) this.seen.set(a.id, sim.time)
      if (sim.time - this.seen.get(a.id)! >= react) out.push(a)
    }
    return out.sort((a, b) => dist2d(eye, a.pos) - dist2d(eye, b.pos))
  }
  head(sim: Sim, a: Actor): V3 { return headOf(a, sim.profile) }
}
