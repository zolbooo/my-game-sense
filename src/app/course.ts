import type { GradeState } from '../shared/gradebook'
import { Gradebook, TARGET } from '../shared/gradebook'
import type { SkillId } from '../shared/skills'
import { SKILL_IDS } from '../shared/skills'

/** A gradebook for the skills that have a set. The others are never planned and do not hold up the final assessment. */
export class Course extends Gradebook {
  constructor(s: GradeState, private has: (id: SkillId) => boolean) {
    super(s)
    // A set that is newer than the save has to be learned first. In a running assessment that is one below the target that was not assessed yet.
    const low = SKILL_IDS.filter(id => this.level(id) < TARGET)
    if (s.phase === 'done' ? low.length : s.phase === 'final' && low.some(id => s.final[id] === undefined)) s.phase = 'training'
  }

  override level(id: SkillId): number { return this.has(id) ? super.level(id) : TARGET }
  override finalLeft(): SkillId[] { return super.finalLeft().filter(this.has) }
  override finishFinal(roundOk: boolean): boolean {
    for (const id of SKILL_IDS) if (!this.has(id)) this.s.final[id] = true
    return super.finishFinal(roundOk)
  }
  override get percent(): number {
    const ids = SKILL_IDS.filter(this.has)
    return ids.length ? Math.round((ids.reduce((n, id) => n + this.level(id), 0) / (ids.length * 5)) * 100) : 0
  }
}
