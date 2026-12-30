import type { SkillId } from '../shared/skills'
import type { Pilot, Stage } from '../stage/types'

/** A guided practice. Nothing here moves a level: it shows how, and the sets measure it afterwards. */
export interface Lesson {
  id: string
  skill: SkillId
  title: string
  /** What it teaches, for the button on a card, when someone new does not know the word in the title. */
  teaches?: string
  brief: string
  run(s: Stage): Promise<void>
  /** Does every step properly. For tests. */
  pilot(s: Stage): Pilot
}

export interface Try { ok: boolean; /** What happened, in a few words. */ last: string }

/** One instruction, tried until it has worked `need` times. The player may take as long as they like. */
export async function step(s: Stage, name: string, need: number, say: string, once: (n: number, tell: (say: string) => void) => Promise<Try>): Promise<void> {
  let done = 0, last = ''
  while (done < need) {
    s.hint = { ...s.hint, step: name }
    const show = (): void => s.tip?.(say, last, need > 1 ? `${done} of ${need}` : '')
    show()
    const t = await once(done, t => { say = t; show() })
    last = t.last
    if (t.ok) done++
    s.progress(done, need, t.ok, t.last)
    show()
    await s.wait(0.15)
  }
  s.tip?.(say, last, need > 1 ? `${need} of ${need}` : '')
  await s.wait(1.1)
}

/** Long enough for anyone. Leaving a lesson ends the wait. */
export const FOREVER = 3600
