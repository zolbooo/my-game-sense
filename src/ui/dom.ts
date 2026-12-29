type Child = Node | string | null | false
type Props = Partial<{ href: string; class: string; id: string; type: string; value: string; placeholder: string; name: string; min: string; max: string; step: string; for: string; rows: string; maxlength: string; inputmode: string; autocomplete: string; spellcheck: string; role: string; tabindex: string; onclick: () => void; oninput: () => void }> & { [aria: `aria-${string}`]: string }

/** Build an element. Strings become text nodes, so nothing from Claude or from a pasted save is ever read as markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'function') e.addEventListener(k.slice(2), v)
    else if (v !== undefined) e.setAttribute(k, v)
  }
  for (const c of children) if (c) e.append(c)
  return e
}

/** A choice on a screen. `key` is the key that does the same. */
export const action = (text: Child, key: string, run: () => void, main = false): HTMLButtonElement =>
  h('button', { type: 'button', class: main ? 'gs-main' : 'gs-act', onclick: run }, text, key && h('kbd', {}, key))

const BAR = /([\u2588\u2591])\1*/g
/** The skill map. The font has no block characters, and a borrowed one would push the columns apart, so the bars are drawn one column per character. */
export function chart(text: string): HTMLPreElement {
  const e = h('pre', { class: 'gs-map', tabindex: '0', 'aria-label': 'Skill map' })
  let from = 0
  for (const m of text.matchAll(BAR)) {
    const b = h('i', { class: m[1] === '\u2588' ? 'gs-full' : 'gs-empty', 'aria-hidden': 'true' })
    b.style.width = `${m[0].length}ch`
    e.append(text.slice(from, m.index), b)
    from = m.index + m[0].length
  }
  e.append(text.slice(from))
  return e
}

/** A line drawing from path data, in a box centred on 0,0. */
export function draw(size: number, ...paths: { d: string; class?: string }[]): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg')
  s.setAttribute('viewBox', `${-size / 2} ${-size / 2} ${size} ${size}`); s.setAttribute('aria-hidden', 'true')
  for (const p of paths) {
    const e = document.createElementNS(ns, 'path')
    e.setAttribute('d', p.d); if (p.class) e.setAttribute('class', p.class)
    s.append(e)
  }
  return s
}

export const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
export const TICK_MARK = 'M-4 .5L-1.2 3.5L4.5 -4', CROSS_MARK = 'M-3.6 -3.6L3.6 3.6M3.6 -3.6L-3.6 3.6'
