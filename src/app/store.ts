import { PROFILES } from '../core/profile'
import type { SkillId } from '../shared/skills'
import { SKILLS } from '../shared/skills'
import type { Settings } from './contracts'
import { DEFAULTS } from './contracts'

const KEY = 'gamesense'

/** One diagnostic set: the skill it was played for and everything it measured. */
export interface Probe { skill: SkillId; share: number; also: Partial<Record<SkillId, number>> }
/** One finished set, for "how did the last ones go". */
export interface Past { skill: SkillId; tier: number; pass: boolean; score: string }

export interface Saved {
  settings: Settings
  /** The player has set their sensitivity. */
  tuned: boolean
  /** Save text of the gradebook. */
  book: string | null
  probes: Probe[]
  past: Past[]
  /** Set number of the last teach-back offer. */
  taughtAt: number
  /** Tutorials already offered or played. */
  lessons: string[]
}

export interface Store { load(): Saved; /** False when the browser refused. */ save(s: Saved): boolean }

export const fresh = (): Saved => ({ settings: structuredClone(DEFAULTS), tuned: false, book: null, probes: [], past: [], taughtAt: -99, lessons: [] })

/** Whatever was stored, with anything missing or unusable replaced. */
export function read(text: string | null): Saved {
  const out = fresh()
  try {
    const s = JSON.parse(text ?? '{}') as Partial<Saved>
    Object.assign(out, s)
    out.settings = { ...DEFAULTS, ...s.settings, crosshair: { ...DEFAULTS.crosshair, ...s.settings?.crosshair } }
    for (const k of ['probes', 'past', 'lessons'] as const) if (!Array.isArray(out[k])) out[k] = []
  } catch { return fresh() }
  const num = (v: unknown, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : or), t = out.settings
  t.volume = num(t.volume, DEFAULTS.volume); t.netDelay = num(t.netDelay, DEFAULTS.netDelay)
  out.probes = out.probes.filter(p => p && Object.hasOwn(SKILLS, p.skill) && Number.isFinite(p.share)).map(p => ({ ...p, also: { ...p.also } }))
  out.past = out.past.filter(p => p && Object.hasOwn(SKILLS, p.skill))
  if (!Object.hasOwn(PROFILES, out.settings.game)) out.settings.game = DEFAULTS.game
  if (!(out.settings.sens > 0)) { out.settings.sens = PROFILES[out.settings.game].defaultSens; out.tuned = false }
  return out
}

/** Storage can be full or switched off. Play goes on without it. */
export const local: Store = {
  load() { try { return read(localStorage.getItem(KEY)) } catch { return fresh() } },
  save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); return true } catch { return false } },
}
/** Calls back when another tab has saved. */
export const elsewhere = (then: () => void): void => { addEventListener('storage', e => { if (e.key === KEY) then() }) }
