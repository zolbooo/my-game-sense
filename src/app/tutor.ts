import type { SkillId } from '../shared/skills'
import type { Moment, Orders, OrderSpec, SetDef } from '../stage/types'

const CUE_MAX = 140, ASK_MAX = 200

/** Null when Claude's line may be shown, otherwise what is wrong with it. The answer goes to Claude. */
export function cueFault(text: string): string | null {
  const t = text.trim()
  if (!t) return 'The cue is empty.'
  if (t.length > CUE_MAX) return `Too long: ${t.length} characters, the limit is ${CUE_MAX}.`
  return t.includes('?') ? 'A cue is a statement. Use ask for a question.' : null
}

export function askFault(text: string, moment: string, known: readonly Moment[]): string | null {
  const t = text.trim(), n = t.split('?').length - 1
  if (!known.some(m => m.id === moment)) return `Unknown moment "${moment}". ${known.length ? `These can be asked about: ${known.map(m => m.id).join(', ')}.` : 'There are none yet.'}`
  if (t.length > ASK_MAX) return `Too long: ${t.length} characters, the limit is ${ASK_MAX}.`
  if (n > 1) return 'One question at a time.'
  return t.endsWith('?') ? null : 'End with the question. Nothing comes after it.'
}

const allowed = (s: OrderSpec): string => ('options' in s ? s.options.map(o => `"${o}"`).join(' | ') : `a number from ${s.min} to ${s.max}`)

/** Claude's orders for the rookie, checked. What is missing stays as the rookie does it. Throws with the reason. */
export function fillOrders(def: SetDef, given: Orders): Orders {
  for (const [k, v] of Object.entries(given)) {
    const s = Object.hasOwn(def.orders, k) ? def.orders[k] : undefined
    if (!s) throw new Error(`There is no order "${k}". The orders are: ${Object.keys(def.orders).join(', ')}.`)
    const ok = 'options' in s ? typeof v === 'string' && s.options.includes(v) : typeof v === 'number' && v >= s.min && v <= s.max
    if (!ok) throw new Error(`"${v}" does not fit "${k}". It takes ${allowed(s)}.`)
  }
  return { ...def.rookie, ...given }
}

/** The player's advice, with what the rookie can be told. */
export const adviceText = (def: SetDef, name: string, advice: string): string => [
  `TEACH-BACK. The player watched the rookie fail "${def.title}" (${def.skill}, ${name}) and gave this advice: "${advice}"`,
  'Turn it into orders with coach_rookie. Leave out anything the player did not mention: it then stays at the rookie\'s own value. Do not repair the advice, and do not add what is missing.',
  ...Object.entries(def.orders).map(([k, s]) => `- ${k}: ${s.about} ${allowed(s)}. Rookie: ${JSON.stringify(def.rookie[k])}`),
].join('\n')

export type Command = { do: 'harder' | 'easier' | 'explain' | 'map' | 'save' } | { do: 'load'; text: string }
/** The commands of the socratic-tutor skill, typed instead of pressed. Null when it is a message for Claude. */
export function command(text: string): Command | null {
  const t = text.trim(), l = t.toLowerCase().replace(/[.!]+$/, '')
  if (/^resume from\b/.test(l)) return { do: 'load', text: t }
  const known = { harder: 'harder', easier: 'easier', 'just tell me': 'explain', 'show progress': 'map', 'save state': 'save' } as const
  return Object.hasOwn(known, l) ? { do: known[l as keyof typeof known] } : null
}

export interface Cue { skill: SkillId; text: string }
