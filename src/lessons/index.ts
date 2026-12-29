import { flash } from './flash'
import type { Lesson } from './lesson'
import { strafe } from './strafe'

export type { Lesson }
export const LESSONS: Lesson[] = [strafe, flash]
