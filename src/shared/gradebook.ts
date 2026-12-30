import type { SkillId } from './skills'
import { LEVELS, SKILLS, SKILL_IDS } from './skills'

export interface Pass { layout: string; tier: number; unprompted: boolean }

export interface SkillState {
  /** Null until something has measured it. */
  level: number | null
  /** Passes held toward the next level. */
  held: Pass[]
  /** Teach-back done at level 4 or above. */
  taught: boolean
  /** A cue or explanation on this skill, with no other skill played since. */
  prompted: boolean
  /** Failed sets in a row. */
  misses: number
  /** Set number when last played. */
  playedAt: number
  /** A review was failed once and waits for a second look. */
  doubt: boolean
  /** Next review across sessions: time in ms, and position in DAYS. */
  dueAt: number
  step: number
  misconceptions: string[]
}

export type Phase = 'diagnostic' | 'training' | 'final' | 'done'
export interface GradeState {
  v: 1
  phase: Phase
  /** Sets played, all time. */
  sets: number
  skills: Record<SkillId, SkillState>
  final: Partial<Record<SkillId, boolean>>
}

/** What a finished set says about one skill. `share` of it went right, 0 to 1. */
export interface SetOutcome { skill: SkillId; tier: number; layout: string; pass: boolean; share: number; review?: boolean }
export interface LevelChange { skill: SkillId; from: number | null; to: number }

export const TARGET = 4
const DAYS = [1, 3, 7, 16, 35]
const DAY = 86_400_000

const blank = (): SkillState => ({ level: null, held: [], taught: false, prompted: false, misses: 0, playedAt: 0, doubt: false, dueAt: 0, step: 0, misconceptions: [] })

/** The strict part of the tutor. Only played sets move a level, and only by these rules. */
export class Gradebook {
  constructor(public s: GradeState = Gradebook.fresh()) {}

  static fresh(): GradeState {
    return { v: 1, phase: 'diagnostic', sets: 0, final: {}, skills: Object.fromEntries(SKILL_IDS.map(id => [id, blank()])) as Record<SkillId, SkillState> }
  }
  level(id: SkillId): number { return this.s.skills[id].level ?? 0 }
  /** The tutor may speak: at any time but in the diagnostic and the final assessment. */
  get coaching(): boolean { return this.s.phase === 'training' || this.s.phase === 'done' }

  /** The diagnostic measured this skill somewhere between 0 and 1 (1 = all of a tier 3 set). Never places above 3. */
  place(measured: Partial<Record<SkillId, number>>): void {
    if (this.s.phase !== 'diagnostic') throw new Error('The diagnostic is over.')
    for (const id of SKILL_IDS) {
      const m = measured[id]
      if (m === undefined || !Number.isFinite(m)) continue
      const st = this.s.skills[id], now = Math.max(0, Math.min(3, Math.round(m * 3)))
      st.level = st.level === null ? now : Math.round((st.level + now) / 2)
    }
  }
  endDiagnostic(): void { if (this.s.phase === 'diagnostic') this.s.phase = 'training' }

  /** Claude said something about this skill. Its next pass counts as prompted. */
  cued(id: SkillId): void { this.s.skills[id].prompted = true }
  note(id: SkillId, text: string): void {
    const st = this.s.skills[id], t = text.replace(/\s+/g, ' ').trim().slice(0, 160)
    if (t && !st.misconceptions.includes(t)) st.misconceptions = [...st.misconceptions.slice(-4), t]
  }

  /** Record a finished set. A set may speak for more than one skill; the first outcome is the one it was played for. */
  record(outcomes: SetOutcome[], now: number): LevelChange[] {
    if (this.s.phase === 'diagnostic') throw new Error('Use place() during the diagnostic.')
    this.s.sets++
    const changes: LevelChange[] = []
    for (const o of outcomes) {
      const st = this.s.skills[o.skill], from = st.level
      if (this.s.phase === 'final') {
        this.s.final[o.skill] = o.pass
        if (!o.pass) st.level = Math.max(0, (from ?? 0) - 1)
      } else {
        // The first set of a skill that nothing has measured yet finds its level, but a pass with a cue is no proof.
        if (st.level === null && !(o.pass && st.prompted)) st.level = o.pass ? Math.min(2, o.tier) : o.tier > 1 && o.share >= 0.5 ? 1 : 0
        if (o.pass) this.passed(o, st, now)
        else this.failed(o, st)
      }
      st.playedAt = this.s.sets
      if (st.level !== from && st.level !== null) changes.push({ skill: o.skill, from, to: st.level })
    }
    // Playing something else is what makes the next pass on a cued skill count as recall.
    const main = outcomes[0]?.skill
    for (const id of SKILL_IDS) if (id !== main) this.s.skills[id].prompted = false
    // The course was complete, and is not any more.
    if (this.s.phase === 'done' && changes.some(c => c.to < TARGET)) this.s.phase = 'training'
    return changes
  }

  private passed(o: SetOutcome, st: SkillState, now: number): void {
    const lvl = st.level ?? 0
    st.misses = 0; st.doubt = false
    if (o.review || o.tier >= lvl) {
      if (now >= st.dueAt && st.dueAt > 0) st.step = Math.min(DAYS.length - 1, st.step + 1)
      st.dueAt = now + DAYS[st.step] * DAY
    }
    if (o.tier <= lvl) return
    const same = st.held.find(h => h.layout === o.layout && h.tier === o.tier)
    if (same) same.unprompted ||= !st.prompted
    else st.held.push({ layout: o.layout, tier: o.tier, unprompted: !st.prompted })
    // The highest tier that two different layouts support, one of them unprompted.
    for (let t = 5; t > lvl; t--) {
      const at = st.held.filter(h => h.tier >= t)
      if (new Set(at.map(h => h.layout)).size < 2 || !at.some(h => h.unprompted)) continue
      if (t === 5 && !st.taught) continue
      st.level = t
      st.held = st.held.filter(h => h.tier > t)
      return
    }
  }

  private failed(o: SetOutcome, st: SkillState): void {
    st.misses++
    if (!o.review) { st.held.pop(); return }
    if (!st.doubt) { st.doubt = true; return }
    st.doubt = false; st.held = []; st.step = 0; st.dueAt = 0
    st.level = Math.max(0, (st.level ?? 0) - 1)
  }

  /** The rookie survived on the player's advice. */
  teachback(id: SkillId, ok: boolean): LevelChange[] {
    const st = this.s.skills[id]
    if (this.level(id) < TARGET) throw new Error(`Teach-back opens at level ${TARGET}. ${SKILLS[id].name} is at ${this.level(id)}.`)
    if (!ok) return []
    st.taught = true
    const at = st.held.filter(h => h.tier >= 5)
    if (this.level(id) === 4 && new Set(at.map(h => h.layout)).size >= 2 && at.some(h => h.unprompted)) { st.level = 5; st.held = []; return [{ skill: id, from: 4, to: 5 }] }
    return []
  }

  /** What is still missing for the next level, for the tutor and for the pause menu. */
  missing(id: SkillId): string {
    const st = this.s.skills[id], next = this.level(id) + 1
    if (st.level === null) return `one set${st.prompted ? ' without a cue' : ''}, which measures it`
    if (next > 5) return 'nothing, it is at 5'
    const at = st.held.filter(h => h.tier >= next), layouts = new Set(at.map(h => h.layout)).size, out: string[] = []
    if (layouts < 2) out.push(`${2 - layouts} more pass${layouts === 1 ? '' : 'es'} at tier ${next}`)
    if (at.length > 0 && !at.some(h => h.unprompted)) out.push('one without a cue first')
    if (next === 5 && !st.taught) out.push('a teach-back')
    return out.join(', ')
  }

  /** Skills due for review, most overdue first. */
  due(now: number): SkillId[] {
    const over = (id: SkillId): number => {
      const st = this.s.skills[id]
      if (st.level === null || st.level === 0) return -1
      if (st.doubt) return 1000
      if (st.dueAt > 0 && now >= st.dueAt) return 100 + (now - st.dueAt) / DAY
      return this.s.sets - st.playedAt - 10
    }
    return SKILL_IDS.filter(id => over(id) >= 0).sort((a, b) => over(b) - over(a))
  }

  readyForFinal(): boolean { return this.s.phase === 'training' && SKILL_IDS.every(id => this.level(id) >= TARGET) }
  startFinal(): void {
    if (!this.readyForFinal()) throw new Error(`Not yet. Below ${TARGET}: ${SKILL_IDS.filter(id => this.level(id) < TARGET).map(id => SKILLS[id].name).join(', ')}.`)
    this.s.phase = 'final'; this.s.final = {}
  }
  finalLeft(): SkillId[] { return SKILL_IDS.filter(id => this.s.final[id] === undefined) }
  /** After every skill has been assessed and the long round is over. */
  finishFinal(roundOk: boolean): boolean {
    if (this.s.phase !== 'final' || this.finalLeft().length) throw new Error(`Not assessed yet: ${this.finalLeft().join(', ')}.`)
    const ok = roundOk && SKILL_IDS.every(id => this.s.final[id])
    this.s.phase = ok ? 'done' : 'training'
    return ok
  }

  get percent(): number { return Math.round((SKILL_IDS.reduce((n, id) => n + this.level(id), 0) / (SKILL_IDS.length * 5)) * 100) }

  /** The map in the format the socratic-tutor skill prescribes. */
  map(focus: SkillId | null = null): string {
    const bar = (n: number, of: number): string => { const k = Math.round((n / of) * 10); return '█'.repeat(k) + '░'.repeat(10 - k) }
    const rule = '-'.repeat(65)
    const rows = SKILL_IDS.map(id => {
      const l = this.s.skills[id].level
      const note = id === focus ? '<- current focus' : l !== null && l >= 4 ? `* ${LEVELS[l]}` : ''
      return `${SKILLS[id].name.padEnd(22)}[${bar(l ?? 0, 5)}]  ${l ?? '?'}/5  ${note}`.trimEnd()
    })
    return [`${'Topic: aim and game sense'.padEnd(40)}overall: ${bar(this.percent, 100)} ${this.percent}%`, rule, ...rows, rule].join('\n')
  }

  save(): string {
    const notes = SKILL_IDS.filter(id => this.s.skills[id].misconceptions.length).map(id => `${id}: ${this.s.skills[id].misconceptions.join('; ')}`)
    const bytes = new TextEncoder().encode(JSON.stringify(this.s))
    return [this.map(), ...(notes.length ? ['Misconceptions seen', ...notes] : []), `state:${btoa(String.fromCharCode(...bytes))}`].join('\n')
  }
  static load(text: string): Gradebook {
    const m = /state:([A-Za-z0-9+/=]+)/.exec(text)
    if (!m) throw new Error('No saved state in that text. It should contain a line starting with "state:".')
    let s: GradeState
    try { s = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1]), ch => ch.charCodeAt(0)))) as GradeState } catch { throw new Error('That saved state is damaged.') }
    // A skill added since that save starts unmeasured. Everything else is kept.
    if (s?.skills) for (const id of SKILL_IDS) s.skills[id] ??= blank()
    if (!Gradebook.valid(s)) throw new Error('That saved state is not from this version.')
    return new Gradebook(s)
  }
  static valid(s: GradeState): boolean {
    return s?.v === 1 && ['diagnostic', 'training', 'final', 'done'].includes(s.phase) && Number.isInteger(s.sets) && typeof s.final === 'object' && s.final !== null &&
      SKILL_IDS.every(id => {
        const k = s.skills?.[id]
        return !!k && (k.level === null || (Number.isInteger(k.level) && k.level >= 0 && k.level <= 5)) && Array.isArray(k.held) && Array.isArray(k.misconceptions) && Number.isFinite(k.dueAt) && Number.isInteger(k.step)
      })
  }
}
