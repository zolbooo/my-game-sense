import { h } from './dom'

let count = 0
const id = (): string => `gs-f${++count}`

export interface NumberField { el: HTMLElement; /** Null while what is typed is not a usable number. */ value: number | null; set(v: number): void; focus(): void }

/** A typed number. Takes a comma as well as a point. */
export function numberField(label: string, start: number, min: number, max: number, change: () => void): NumberField {
  const me = id(), says = `Enter a number from ${min} to ${max}.`
  const input = h('input', { id: me, type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', value: String(start), 'aria-describedby': `${me}-e` })
  const wrong = h('span', { class: 'gs-wrong', id: `${me}-e`, role: 'alert' })
  const read = (): void => {
    const t = input.value.trim().replace(',', '.'), n = Number(t)
    f.value = t !== '' && n >= min && n <= max ? n : null
    input.setAttribute('aria-invalid', String(f.value === null))
    wrong.textContent = f.value === null ? says : ''
  }
  const f: NumberField = {
    el: h('div', { class: 'gs-field' }, h('label', { for: me }, label), input, wrong), value: start,
    set(v) { input.value = String(v); read() },
    focus() { input.focus(); input.select() },
  }
  input.addEventListener('input', () => { read(); change() })
  read()
  return f
}

export function slider(label: string, start: number, min: number, max: number, step: number, unit: string, change: (v: number) => void, note?: string): HTMLElement {
  const me = id(), show = (v: string): string => `${v}${unit}`
  const input = h('input', { id: me, type: 'range', min: String(min), max: String(max), step: String(step), value: String(start), ...(note ? { 'aria-describedby': `${me}-n` } : {}) })
  const out = h('output', { for: me }, show(input.value))
  input.setAttribute('aria-valuetext', show(input.value))
  input.addEventListener('input', () => { out.textContent = show(input.value); input.setAttribute('aria-valuetext', show(input.value)); change(Number(input.value)) })
  return h('div', { class: 'gs-field' }, h('label', { for: me }, label), input, out, note ? h('p', { class: 'gs-note', id: `${me}-n` }, note) : null)
}

/** One of a few. Arrow keys move between them. */
export function choice<T extends string>(label: string, options: readonly (readonly [T, string])[], start: T, change: (v: T) => void, look?: (v: T, name: HTMLElement) => void): HTMLElement {
  const name = id()
  return h('fieldset', { class: 'gs-field gs-choice' }, h('legend', {}, label), h('div', {}, ...options.map(([v, text]) => {
    const input = h('input', { type: 'radio', name, value: v }), said = h('span', {}, text)
    input.checked = v === start
    input.addEventListener('change', () => { if (input.checked) change(v) })
    look?.(v, said)
    return h('label', {}, input, said)
  })))
}

export function toggle(label: string, start: boolean, change: (v: boolean) => void): HTMLElement {
  const me = id(), input = h('input', { id: me, type: 'checkbox' })
  input.checked = start
  input.addEventListener('change', () => change(input.checked))
  return h('div', { class: 'gs-field' }, h('label', { for: me }, label), input)
}
