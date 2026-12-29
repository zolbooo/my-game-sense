import type { GameProfile } from '../core/profile'
import type { Gradebook, LevelChange } from '../shared/gradebook'
import type { PlannedSet } from '../shared/planner'
import type { SkillId } from '../shared/skills'
import { SKILL_IDS, SKILLS } from '../shared/skills'
import type { Moment, SetDef, SetResult } from '../stage/types'
import type { Past } from './store'

export const REPORT_MAX = 1500

export interface Finished {
  /** It can change in the middle of a session. */
  game?: GameProfile
  def: SetDef
  tier: number
  review: boolean
  result: SetResult
  changes: LevelChange[]
  moments: Moment[]
  /** Earlier sets, oldest first. */
  past: Past[]
  next: PlannedSet[]
  /** Why Claude may not ask or cue right now, or null. */
  ask: string | null
  cue: string | null
}

const clip = (s: string, n: number): string => (s.length <= n ? s : n < 8 ? '' : `${s.slice(0, n - 3).trimEnd()}...`)
const planned = (p: PlannedSet): string => `${p.skill} tier ${p.tier}${p.review ? ' (review)' : ''}${p.by === 'claude' ? ' (yours)' : ''}`
const pct = (v: number): string => `${Math.round(v * 100)}%`

/** What Claude reads after each set. The fixed lines always fit; facts and moments share what is left. */
export function report(f: Finished, book: Gradebook): string {
  const { def, result: r } = f, id = def.skill, st = book.s.skills[id], also = Object.entries(r.also ?? {}) as [SkillId, number][]
  const last = f.past.filter(p => p.skill === id).slice(-3)
  const head = [
    `SET ${book.s.sets} ${f.game ? `${f.game.name}, ` : ''}${id} "${def.title}" tier ${f.tier}${f.review ? ' (review)' : ''}, layout ${r.layout}: ${r.pass ? 'PASS' : 'FAIL'} ${r.score}`,
    ...(also.length ? [`Also measured: ${also.map(([k, v]) => `${k} ${pct(v)}`).join(', ')}`] : []),
  ]
  const tail = [
    ...(f.changes.length ? [`Level changed: ${f.changes.map(c => `${c.skill} ${c.from ?? '?'} to ${c.to}`).join(', ')}`] : []),
    `Level ${st.level ?? '?'}/5. For the next level: ${book.missing(id)}. Misses in a row: ${st.misses}.`,
    ...(last.length ? [`Before this, on ${id}: ${last.map(p => `t${p.tier} ${p.pass ? 'pass' : 'fail'} ${p.score}`).join('; ')}`] : []),
    `Next: ${f.next.slice(0, 4).map(planned).join(', ') || 'not planned'}`,
    `Cue: ${f.cue ?? 'allowed'}`, `Question: ${f.ask ?? 'allowed'}`,
  ]
  let room = REPORT_MAX - [...head, ...tail].join('\n').length - 2
  const facts = r.facts.length ? [clip(`Facts: ${r.facts.join(' ')}`, f.moments.length ? Math.floor(room * 0.55) : room)] : []
  room -= facts.reduce((n, s) => n + s.length + 1, 0)
  const each = f.moments.length ? Math.floor(room / f.moments.length) - 1 : 0
  const moments = f.moments.map(m => clip(`Moment ${m.id} (${m.label}): ${m.truth}`, each)).filter(Boolean)
  return [...head, ...facts, ...moments, ...tail].join('\n')
}

/** The first thing Claude reads: the game, how far the player is, and what each set measures. */
export function brief(book: Gradebook, game: GameProfile, sets: Partial<Record<SkillId, SetDef>>): string {
  const ids = SKILL_IDS.filter(id => sets[id]), none = SKILL_IDS.filter(id => !sets[id])
  const seen = SKILL_IDS.filter(id => book.s.skills[id].misconceptions.length)
  return [
    `Game: ${game.name}, ${game.rifle.name}. Phase: ${book.s.phase}. Sets played: ${book.s.sets}.`,
    book.map(),
    'For the next level:', ...ids.map(id => `- ${id}: ${book.missing(id)}`),
    ...(seen.length ? ['Misconceptions seen:', ...seen.map(id => `- ${id}: ${book.s.skills[id].misconceptions.join('; ')}`)] : []),
    'Sets:', ...ids.map(id => `- ${id} (${SKILLS[id].name}), shown as "${sets[id]!.title}". ${sets[id]!.about} Tiers: ${sets[id]!.tiers.map((t, i) => `${i + 1}: ${t}`).join('; ')}.`),
    ...(none.length ? [`No set yet, so do not plan: ${none.join(', ')}.`] : []),
  ].join('\n')
}
