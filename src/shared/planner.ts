import type { Rng } from '../core/rng'
import type { Gradebook } from './gradebook'
import { TARGET } from './gradebook'
import type { SkillId } from './skills'
import { SKILLS, SKILL_IDS } from './skills'

export interface PlannedSet { skill: SkillId; tier: number; review: boolean; /** Who chose it. */ by: 'planner' | 'claude' }

/** Sets between two questions, and between two cues. */
export const ASK_GAP = 4
export const CUE_GAP = 2

/** Always has a next set, so play never waits. Claude's choices go to the front of the queue. */
export class Planner {
  queue: PlannedSet[] = []
  focus: SkillId | null = null
  /** Set by the harder and easier keys, per skill. */
  nudge: Partial<Record<SkillId, number>> = {}
  private run = 0
  private sinceReview = 0
  private last: SkillId | null = null
  private askedAt = -99
  private cuedAt = -99

  constructor(private book: Gradebook, private rng: Rng) {}

  /** One above the level. The first set of a skill that nothing has measured yet is at tier 2, to find it. */
  tierFor(id: SkillId): number { return Math.max(1, Math.min(5, (this.book.s.skills[id].level ?? 1) + 1 + (this.nudge[id] ?? 0))) }

  /** Claude's plan. Tier is held within one of what the skill has earned, so nobody is thrown at tier 5 or parked at 1. */
  request(skill: SkillId, tier: number | undefined, sets: number): PlannedSet[] {
    const base = this.tierFor(skill)
    const t = Math.max(1, Math.min(5, Math.max(base - 1, Math.min(base + 1, Math.round(tier ?? base)))))
    this.queue = Array.from({ length: Math.max(1, Math.min(3, Math.round(sets))) }, () => ({ skill, tier: t, review: false, by: 'claude' as const }))
    this.focus = skill
    return this.queue
  }

  next(now: number): PlannedSet {
    if (this.book.s.phase === 'final') {
      const left = this.book.finalLeft()
      return this.took({ skill: left.length ? this.rng.pick(left) : 'clutch', tier: TARGET, review: false, by: 'planner' })
    }
    // Reviews are about one set in four and cut in ahead of any plan, unannounced.
    const due = this.book.due(now).filter(id => id !== this.last && id !== this.focus)
    if (due.length && this.sinceReview >= 3) {
      this.sinceReview = 0
      return this.took({ skill: due[0], tier: Math.max(1, this.book.level(due[0])), review: true, by: 'planner' })
    }
    this.sinceReview++
    const q = this.queue.shift()
    if (q) return this.took(q)
    // Two in a row on one skill, as many as a level needs, or three misses in a row, is enough for now.
    if (!this.focus || this.run >= 2 || this.book.s.skills[this.focus].misses >= 3 || this.book.level(this.focus) >= TARGET) this.focus = this.pickFocus()
    return this.took({ skill: this.focus, tier: this.tierFor(this.focus), review: false, by: 'planner' })
  }

  private took(p: PlannedSet): PlannedSet {
    this.run = p.skill === this.last ? this.run + 1 : 1
    this.last = p.skill
    return p
  }

  /** The set from next() has to wait for another one. It is counted when it comes again. */
  back(p: PlannedSet): void { this.queue.unshift(p); this.run-- }

  /** Lowest level first, switching between Hands and Head so neither gets dull. */
  private pickFocus(): SkillId {
    const was = this.last ? SKILLS[this.last].branch : null
    const open = SKILL_IDS.filter(id => id !== this.last && this.book.level(id) < TARGET)
    const pool = open.length ? open : SKILL_IDS.filter(id => id !== this.last && this.book.level(id) < 5)
    if (!pool.length) return this.rng.pick(SKILL_IDS)
    const cost = (id: SkillId): number => this.book.level(id) + (SKILLS[id].branch === was ? 1.5 : 0) + (this.book.s.skills[id].misses >= 3 ? 2 : 0)
    const best = Math.min(...pool.map(cost))
    return this.rng.pick(pool.filter(id => cost(id) <= best + 0.01))
  }

  /** Null when Claude may ask now, otherwise why not. */
  askBlocked(): string | null {
    if (!this.book.coaching) return 'No questions during the diagnostic or the final assessment.'
    const left = ASK_GAP - (this.book.s.sets - this.askedAt)
    return left > 0 ? `Too soon. ${left} more set${left === 1 ? '' : 's'} before the next question. Use plan_next.` : null
  }
  cueBlocked(): string | null {
    if (!this.book.coaching) return 'No cues during the diagnostic or the final assessment.'
    const left = CUE_GAP - (this.book.s.sets - this.cuedAt)
    return left > 0 ? `Too soon. ${left} more set${left === 1 ? '' : 's'} before the next cue.` : null
  }
  asked(): void { this.askedAt = this.book.s.sets }
  cued(): void { this.cuedAt = this.book.s.sets }
}
