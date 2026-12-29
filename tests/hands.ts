import { Hands } from '../src/stage/hands'

/**
 * Whose hands a scripted player has: degrees off after a flick (7% of the flick comes on top, and later corrections are
 * off by 40% of it), and seconds to react. `steady` is close to a professional, `ordinary` someone who plays every week,
 * `shaky` a beginner.
 */
export const KINDS = { steady: [0.3, 0.24], ordinary: [0.8, 0.28], shaky: [1.5, 0.3] } as const

type Loose = { error: number; react: number }
let now: readonly [number, number] | null = null
const { aim, enemies } = Hands.prototype
const put = (h: Hands): void => { if (now) Object.assign(h as unknown as Loose, { error: now[0], react: now[1] }) }
// Every set makes its own Hands, so the change goes in underneath.
Hands.prototype.aim = function (...a) { put(this); return aim.apply(this, a) }
Hands.prototype.enemies = function (sim, react) { put(this); return enemies.call(this, sim, react ?? now?.[1]) }

/** Everyone who plays while `run` lasts has these hands. */
export async function withHands<T>(hand: readonly [number, number], run: () => Promise<T>): Promise<T> {
  now = hand
  try { return await run() } finally { now = null }
}
