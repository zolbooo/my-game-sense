import type { Settings } from '../app/contracts'

export type Crosshair = Settings['crosshair']

/** Draw in device pixels around cx, cy, the corner where the four middle pixels meet. `k` is device pixels per CSS pixel. */
export function drawCrosshair(g: CanvasRenderingContext2D, cx: number, cy: number, c: Crosshair, k: number): void {
  const px = (v: number): number => Math.round(v * k)
  const t = Math.max(1, px(c.thickness)), len = px(c.size), gap = Math.max(0, px(c.gap)), a = Math.floor(t / 2)
  // An odd line has a middle pixel, so the far arms start one pixel later to keep both gaps equal.
  const far = gap + (t % 2)
  const bars: [number, number, number, number][] = []
  if (len > 0) bars.push([cx - gap - len, cy - a, len, t], [cx + far, cy - a, len, t], [cx - a, cy - gap - len, t, len], [cx - a, cy + far, t, len])
  if (c.dot) bars.push([cx - a, cy - a, t, t])
  // One dark pixel around it, or a pale crosshair is lost on a pale wall.
  g.fillStyle = 'rgba(12,13,14,.6)'
  for (const [x, y, w, h] of bars) g.fillRect(x - 1, y - 1, w + 2, h + 2)
  g.fillStyle = c.color
  for (const [x, y, w, h] of bars) { g.clearRect(x, y, w, h); g.fillRect(x, y, w, h) }
}

/** A small canvas laid exactly over the middle of the screen, whatever the pixel ratio. */
export class CrosshairLayer {
  readonly el = document.createElement('canvas')
  private c: Crosshair | null = null
  private size: { w: number; h: number } | null = null

  constructor(private box: HTMLElement) {
    this.el.className = 'gs-cross'; this.el.setAttribute('aria-hidden', 'true')
    const watch = new ResizeObserver(([e]) => {
      const d = e.devicePixelContentBoxSize?.[0]
      this.size = d ? { w: d.inlineSize, h: d.blockSize } : null
      this.paint()
    })
    try { watch.observe(box, { box: 'device-pixel-content-box' }) } catch { watch.observe(box) }
  }

  set(c: Crosshair | null): void { this.c = c && { ...c }; this.paint() }

  private paint(): void {
    const { el, c } = this
    el.hidden = !c
    if (!c) return
    const k = devicePixelRatio || 1, cw = this.box.clientWidth * k, ch = this.box.clientHeight * k, d = this.size
    // Chrome's device emulation reports this size in CSS pixels, so it is used only when it agrees with the plain sum.
    const fits = d && Math.abs(d.w - cw) < 2 && Math.abs(d.h - ch) < 2, w = fits ? d.w : Math.round(cw), h = fits ? d.h : Math.round(ch)
    const half = Math.ceil((c.size + c.gap + c.thickness + 4) * k)
    el.width = el.height = half * 2
    el.style.width = el.style.height = `${(half * 2) / k}px`
    el.style.left = `${(Math.floor(w / 2) - half) / k}px`; el.style.top = `${(Math.floor(h / 2) - half) / k}px`
    drawCrosshair(el.getContext('2d')!, half, half, c, k)
  }
}
