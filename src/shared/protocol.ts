import type { SkillId } from './skills'

/** Page to server. */
export type ToServer =
  /** Opens a tutor session. `brief` is the first thing Claude reads: game, phase, map, what is missing where. */
  | { t: 'hello'; brief: string }
  /** Something for Claude to read: a finished set, an answer, a typed message. */
  | { t: 'tell'; text: string }
  /** Outcome of a tool call. */
  | { t: 'result'; id: string; ok: boolean; text: string }

/** Server to page. */
export type ToPage =
  | { t: 'ready'; model: string }
  /** The tutor cannot run. Play goes on without it. `reason` is shown to the player as is. */
  | { t: 'off'; reason: string }
  | { t: 'busy'; on: boolean }
  /** Text Claude wrote outside its tools. Shown only when the player has written to it. */
  | { t: 'say'; text: string }
  | { t: 'call'; id: string; call: ToolCall }
  | { t: 'usage'; usd: number }

export type ViewFrom = 'mine' | 'enemy' | 'top'

/** Claude's tools. The page carries them out, because the page holds the gradebook, the planner and the game. */
export type ToolCall =
  | { name: 'plan_next'; skill: SkillId; tier?: number; sets: number }
  | { name: 'cue'; skill: SkillId; text: string }
  | { name: 'ask'; skill: SkillId; moment: string; view: ViewFrom; question: string }
  | { name: 'note'; skill: SkillId; misconception: string }
  | { name: 'coach_rookie'; skill: SkillId; orders: Record<string, string | number> }

export const WS_PATH = '/tutor'
