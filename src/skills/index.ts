import type { SkillId } from '../shared/skills'
import type { SetDef } from '../stage/types'
import { clear } from './clear'
import { clutch } from './clutch'
import { first } from './first'
import { flash } from './flash'
import { peek } from './peek'
import { placement } from './placement'
import { sound } from './sound'
import { spray } from './spray'
import { stop } from './stop'
import { timing } from './timing'
import { trade } from './trade'

/** The set that trains and measures each skill. */
export const SETS: Partial<Record<SkillId, SetDef>> = { first, stop, placement, peek, spray, flash, clear, sound, timing, trade, clutch }
