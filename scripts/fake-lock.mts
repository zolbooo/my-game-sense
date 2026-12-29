import type { Page } from 'playwright-core'

/**
 * Pointer lock that exists only inside the page. Call before page.goto().
 * Real pointer lock moves the cursor of whoever is using the computer, even from headless Chrome: on release it is put
 * back to where it was when the lock began. So automated runs must never take the real one.
 */
export const fakeLock = (p: Page): Promise<void> => p.addInitScript(`(() => {
  let on = null
  const set = v => new Promise(r => setTimeout(() => { on = v; document.dispatchEvent(new Event('pointerlockchange')); r() }, 10))
  Object.defineProperty(Document.prototype, 'pointerLockElement', { configurable: true, get: () => on })
  Element.prototype.requestPointerLock = function () { return set(this) }
  Document.prototype.exitPointerLock = function () { if (on) void set(null) }
})()`).then(() => undefined)

/** Mouse movement in counts, as the page would get it while locked. */
export const turn = (p: Page, x: number, y = 0, steps = 10): Promise<void> => p.evaluate(`(() => {
  let sx = 0, sy = 0
  for (let i = 1; i <= ${steps}; i++) {
    const nx = Math.round(${x} * i / ${steps}), ny = Math.round(${y} * i / ${steps}), o = { bubbles: true, movementX: nx - sx, movementY: ny - sy }
    const t = document.pointerLockElement ?? document.body
    t.dispatchEvent(new PointerEvent('pointermove', o)); t.dispatchEvent(new MouseEvent('mousemove', o)); sx = nx; sy = ny
  }
})()`) as Promise<void>
