import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { createSdkMcpServer, query } from '@anthropic-ai/claude-agent-sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { ToolCall, ToPage, ToServer } from '../src/shared/protocol'
import type { Listener } from './sockets'
import type { GameTools } from './tools'
import { gameTools } from './tools'

const Settings = z.object({
  model: z.string().min(1).default('claude-opus-5-6'),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low'),
  budget: z.coerce.number().positive().default(3),
})
export type TutorSettings = z.infer<typeof Settings>
/** Throws with a readable message when a variable does not fit. An empty one counts as not set. */
export function settingsFrom(env: NodeJS.ProcessEnv): TutorSettings {
  const r = Settings.safeParse({ model: env.TUTOR_MODEL || undefined, effort: env.TUTOR_EFFORT || undefined, budget: env.TUTOR_BUDGET_USD || undefined })
  if (r.success) return r.data
  throw new Error(r.error.issues.map(i => `TUTOR_${i.path[0] === 'budget' ? 'BUDGET_USD' : String(i.path[0]).toUpperCase()}: ${i.message}`).join('. '))
}

/**
 * Whether whoever started the game wants a tutor. Without a key the Agent SDK would take the Claude Code login it finds on the
 * computer and use it up unasked. TUTOR_LOGIN=1 allows that: only for your own login, on your own computer.
 */
export const asked = (env: NodeJS.ProcessEnv): boolean => !!(env.ANTHROPIC_API_KEY || env.TUTOR_LOGIN)
/** Takes the tutor's place when nobody asked for one. */
export const noTutor = (send: (m: ToPage) => void): Listener => ({
  hear: m => { if (m.t === 'hello') send({ t: 'off', reason: 'To have one, set ANTHROPIC_API_KEY in a file named .env and start the game again.' }) },
  close: () => {},
})

/** Starts the agent. Tests put a scripted one in its place. */
export type Start = (o: { input: AsyncIterable<SDKUserMessage>; tools: GameTools; prompt: string; settings: TutorSettings; home: string }) => Pick<Query, 'close'> & AsyncIterable<SDKMessage>

export const startClaude: Start = ({ input, tools, prompt, settings, home }) => {
  const { CLAUDECODE: _, ...env } = process.env
  return query({
    prompt: input,
    options: {
      model: settings.model, effort: settings.effort, maxBudgetUsd: settings.budget, systemPrompt: prompt,
      // Nothing but the game's tools, and nothing from this computer's Claude settings.
      tools: [], allowedTools: ['mcp__game__*'], settingSources: [], strictMcpConfig: true, persistSession: false, permissionPrompts: 'none',
      mcpServers: { game: createSdkMcpServer({ name: 'game', tools, timeout: 900_000, alwaysLoad: true }) },
      // No usage statistics, and no requests of its own, such as a name for the session, which the player would pay for.
      env: { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, cwd: home,
    },
  })
}

/** Tool calls in one turn. The prompt asks for two; this stops a loop from eating the budget. */
export const CALLS = 5
/** Messages kept while Claude is busy. Older reports say nothing the newer ones do not. */
const WAITING = 12
/** Ms the page has to carry out a call. The rookie's games take the longest. */
const PATIENCE = 120_000
/** Ms without a word from Claude in the middle of a turn before giving up. Only much effort thinks for longer without one. */
const silenceFor = (s: TutorSettings): number => (s.effort === 'low' || s.effort === 'medium' ? 90_000 : 300_000)
/** Failed requests in a row before giving up, about 20 seconds without a network. Left alone, the agent goes on trying for minutes. */
const RETRIES = 6

/** What the page writes when the words come from the player. */
const fromPlayer = (text: string): boolean => /^The player (writes:|pressed )/.test(text)

/** Where a new try can help. The words are the buttons of the game. */
const AGAIN = 'To try again: Esc, End session, then Train.'
/** One or two plain sentences for the player from whatever went wrong. */
export function reason(what: string, s: TutorSettings): string {
  const is = (r: RegExp): boolean => r.test(what)
  if (is(/max_budget|budget_exhausted|maximum budget/i)) return `The budget of $${s.budget} for one session is used up.`
  if (is(/authentication|not logged in|log ?in\b|sign ?in|oauth|api[ _-]?key|credential|\b401\b/i)) return 'Not signed in to Claude. Check ANTHROPIC_API_KEY, in the terminal or in the file .env, and start the game again.'
  if (is(/billing|credit|account_on_hold|verification_required/i)) return 'The Claude account needs attention. Look under Billing at platform.claude.com.'
  if (is(/rate.?limit|usage limit|limit reached|hit your .*limit|\b429\b/i)) return 'The Claude usage limit is reached.'
  if (is(/overloaded|server_error|\b5\d\d\b/i)) return `Claude is not available right now. ${AGAIN}`
  if (is(/model_not_found|\bmodel\b.*(not found|not exist|access)/i)) return `The model "${s.model}" is not available to this account.`
  if (is(/^silent$/)) return `Claude did not answer. ${AGAIN}`
  if (is(/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|connection|network|fetch failed|offline|timed? ?out/i)) return `No connection to Claude. ${AGAIN}`
  return 'It stopped with an error. The terminal shows more.'
}

/** One training session with Claude. Never throws: whatever goes wrong becomes one 'off'. */
export class Tutor {
  private started = false
  private ready = false
  private over = false
  private busy = false
  private waiting: string[] = []
  private wake = (): void => {}
  private agent: ReturnType<Start> | null = null
  private home: string | null = null
  private pending = new Map<string, (ok: boolean, text: string) => void>()
  private ids = 0
  // This turn.
  private calls = 0
  private asked = false
  private said = ''
  private trouble = ''
  private alarm: ReturnType<typeof setTimeout> | undefined

  constructor(private send: (m: ToPage) => void, private prompt: string, private settings: TutorSettings, private start: Start = startClaude, private patience = PATIENCE, private silence = silenceFor(settings)) {}

  hear(m: ToServer): void {
    if (this.over) return
    if (m.t === 'result') { this.pending.get(m.id)?.(m.ok, m.text); return }
    if (m.t === 'hello') {
      if (this.started) return
      this.started = true
      this.waiting.push(`SESSION START\n${m.brief}`)
      void this.run()
    } else if (this.started) {
      this.waiting.push(m.text)
      if (this.waiting.length > WAITING) this.waiting.splice(Math.max(0, this.waiting.findIndex(t => !fromPlayer(t))), 1)
      this.wake()
    }
  }

  close(): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.alarm)
    for (const settle of [...this.pending.values()]) settle(false, 'The player has left.')
    this.wake()
    try { this.agent?.close() } catch { /* already gone */ }
    if (this.home) rmSync(this.home, { recursive: true, force: true })
  }

  private off(what: string): void {
    if (this.over) return
    console.error(`Tutor off: ${what}`)
    this.send({ t: 'off', reason: reason(what, this.settings) })
    this.close()
  }

  /** Claude owes a word now, unless he waits for the page. Without this a turn that hangs would look like thinking for good. */
  private listen(): void {
    clearTimeout(this.alarm)
    if (this.busy && !this.over && !this.pending.size) this.alarm = setTimeout(() => this.off('silent'), this.silence)
  }

  private async run(): Promise<void> {
    try {
      this.home = mkdtempSync(join(tmpdir(), 'game-sense-'))
      this.agent = this.start({ input: this.input(), tools: gameTools(c => this.call(c)), prompt: this.prompt, settings: this.settings, home: this.home })
      for await (const m of this.agent) { if (this.over) return; this.read(m); this.listen() }
      this.off(this.trouble || 'the agent ended by itself')
    } catch (e) { this.off([this.trouble, e instanceof Error ? e.message : String(e)].filter(Boolean).join(': ')) }
  }

  /** One message per turn. What arrives during a turn waits and goes out together, newest last. */
  private async *input(): AsyncGenerator<SDKUserMessage> {
    while (!this.over) {
      if (this.busy || !this.waiting.length) { await new Promise<void>(r => { this.wake = r }); continue }
      const texts = this.waiting.splice(0)
      this.asked = texts.some(fromPlayer)
      this.calls = 0; this.said = ''; this.trouble = ''; this.busy = true
      this.send({ t: 'busy', on: true }); this.listen()
      yield { type: 'user', message: { role: 'user', content: texts.join('\n\n') }, parent_tool_use_id: null }
    }
  }

  private read(m: SDKMessage): void {
    if (m.type === 'system' && m.subtype === 'init') { if (!this.ready) { this.ready = true; this.send({ t: 'ready', model: m.model }) } }
    else if (m.type === 'system' && m.subtype === 'api_retry') { if (m.attempt >= RETRIES) this.off(m.error_status === null ? 'connection failed' : `${m.error} ${m.error_status}`) }
    else if (m.type === 'assistant') {
      if (m.error) this.trouble = m.error
      const text = m.message.content.map(b => (b.type === 'text' ? b.text : '')).join('').trim()
      // A lone full stop is how the prompt lets Claude say nothing.
      if (/[\p{L}\p{N}]/u.test(text)) this.said = text
    } else if (m.type === 'result') {
      this.send({ t: 'usage', usd: m.total_cost_usd })
      // A failed sign-in or a rate limit can come back as a 'success' whose text is the error.
      if (m.is_error || m.subtype !== 'success') { this.off([this.trouble, m.subtype === 'success' ? m.result : `${m.subtype} ${m.errors.join(' ')}`].filter(Boolean).join(': ')); return }
      // The page shows the first text after the player wrote, so nothing older may go out while their message waits.
      if (this.said && (this.asked || !this.waiting.some(fromPlayer))) this.send({ t: 'say', text: this.said })
      this.busy = false
      if (!this.waiting.length) this.send({ t: 'busy', on: false })
      this.wake()
    }
  }

  private call(call: ToolCall): Promise<string> {
    if (this.over) return Promise.reject(new Error('The player has left.'))
    if (++this.calls > CALLS) return Promise.reject(new Error('That is enough for one break. End your turn.'))
    const id = `c${++this.ids}`
    return new Promise((done, fail) => {
      const settle = (ok: boolean, text: string): void => {
        clearTimeout(timer); this.pending.delete(id); this.listen()
        if (ok) done(text); else fail(new Error(text))
      }
      const timer = setTimeout(() => settle(false, 'The game did not answer in time.'), this.patience)
      this.pending.set(id, settle); this.listen()
      this.send({ t: 'call', id, call })
    })
  }
}
