/** Seeded random (mulberry32). Everything in the sim and the tutor draws from one of these so runs can be repeated. */
export class Rng {
  private s: number
  constructor(seed: number) { this.s = seed >>> 0 }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  range(lo: number, hi: number): number { return lo + (hi - lo) * this.next() }
  /** Integer in [lo, hi], both ends included. */
  int(lo: number, hi: number): number { return Math.floor(this.range(lo, hi + 1)) }
  chance(p: number): boolean { return this.next() < p }
  sign(): 1 | -1 { return this.next() < 0.5 ? -1 : 1 }
  pick<T>(a: readonly T[]): T { return a[Math.floor(this.next() * a.length)] }
  gauss(mean = 0, sd = 1): number {
    const u = 1 - this.next(), v = this.next()
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  }
  shuffle<T>(a: readonly T[]): T[] {
    const out = a.slice()
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(this.next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]] }
    return out
  }
  fork(): Rng { return new Rng(Math.floor(this.next() * 4294967296)) }
}
