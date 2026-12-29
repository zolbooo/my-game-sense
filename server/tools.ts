import type { SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { ToolCall } from '../src/shared/protocol'
import { SKILL_IDS } from '../src/shared/skills'

/** Carries a call out and answers with text for Claude. A refusal is an Error whose message Claude reads. */
export type Run = (c: ToolCall) => Promise<string>
type Answer = Awaited<ReturnType<SdkMcpToolDefinition['handler']>>

const skill = z.enum(SKILL_IDS).describe('Skill id.')

export function gameTools(run: Run) {
  const answer = async (c: ToolCall): Promise<Answer> => {
    try { return { content: [{ type: 'text', text: await run(c) }] } } catch (e) {
      return { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true }
    }
  }
  return [
    tool('plan_next', 'Choose what is played after the set that is already on. Replaces your earlier plan. Without it the planner chooses.', {
      skill,
      tier: z.int().min(1).max(5).optional().describe('Leave out for the tier the level asks for. The game keeps it within one of that.'),
      sets: z.int().min(1).max(3).describe('How many in a row. 1 for a test, 2 or 3 to work on a cause.'),
    }, a => answer({ name: 'plan_next', ...a })),
    tool('cue', 'Show one short statement before the next set of this skill. It makes the next pass count as prompted, so it slows the level down. At most one per two sets.', {
      skill,
      text: z.string().describe('Up to 140 characters, no question mark. One thing to try, or a claim that argues the other side.'),
    }, a => answer({ name: 'cue', ...a })),
    tool('ask', 'Ask one question about one recorded moment, shown frozen at the next break. At most one per four sets. The answer comes later as a message.', {
      skill,
      moment: z.string().describe('Moment id from a report, such as m12.'),
      view: z.enum(['mine', 'enemy', 'top']).describe('Seen from the player\'s eyes, the enemy\'s eyes, or above. A view that shows the answer spoils the question.'),
      question: z.string().describe('One sentence, up to 200 characters, ending with the question mark.'),
    }, a => answer({ name: 'ask', ...a })),
    tool('note', 'Record a wrong belief behind the player\'s mistakes, so that later sessions know it. The player can read it in the pause menu.', {
      skill,
      misconception: z.string().describe('What they seem to believe, in one plain line of up to 160 characters. Not a score.'),
    }, a => answer({ name: 'note', ...a })),
    tool('coach_rookie', 'Only after a TEACH-BACK message. Turn the player\'s advice into orders, exactly as given, gaps and mistakes included. The rookie then plays by them.', {
      skill,
      orders: z.record(z.string(), z.union([z.string(), z.number()])).describe('Order name to value, only from the list in that message. Leave out what the player did not mention.'),
    }, a => answer({ name: 'coach_rookie', ...a })),
  ]
}
export type GameTools = ReturnType<typeof gameTools>
