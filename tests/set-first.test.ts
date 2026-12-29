import { describe, vi } from 'vitest'
import { first } from '../src/skills/first'
import { fair } from './fair'
import { feel } from './feel'
// One case plays 80 sets of about 50 seconds, which can take longer than the default 5 seconds.
vi.setConfig({ testTimeout: 120_000 })
describe('first', () => { fair(first); feel(first) })
