// npx tsx scripts/live-tutor.mts [game] : a training session with the real Claude and a scripted player. It costs money, about 0.2 USD.
// Everything between the socket and Claude is the real thing. The player's sets are really played, without a screen, by
// someone who lets go of the key instead of pressing the opposite one and shoots as soon as they see anyone.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket as Ws } from 'ws'
import { systemPrompt } from '../server/prompt'
import { serveTutor } from '../server/sockets'
import type { Start } from '../server/tutor'
import { settingsFrom, startClaude, Tutor } from '../server/tutor'
import { brief, report } from '../src/app/report'
import type { Past } from '../src/app/store'
import { askFault, cueFault } from '../src/app/tutor'
import type { GameId } from '../src/core/profile'
import { PROFILES } from '../src/core/profile'
import { Rng } from '../src/core/rng'
import { Link } from '../src/net/link'
import { Gradebook } from '../src/shared/gradebook'
import type { PlannedSet } from '../src/shared/planner'
import { Planner } from '../src/shared/planner'
import type { ToolCall } from '../src/shared/protocol'
import type { SkillId } from '../src/shared/skills'
import { SKILL_IDS } from '../src/shared/skills'
import { playHeadless } from '../src/stage/headless'
import type { Moment, SetDef } from '../src/stage/types'

const game: GameId = process.argv[2] === 'val' ? 'val' : 'cs2', start = performance.now()
const log = (who: string, what: string): void => console.log(`${((performance.now() - start) / 1000).toFixed(1).padStart(6)} ${who.padEnd(7)} ${what}`)

// Straight from the files, so that a set can be tried before it is in the index. One that cannot be loaded is left out.
const sets: Partial<Record<SkillId, SetDef>> = {}
for (const id of SKILL_IDS) try { sets[id] = ((await import(`../src/skills/${id}.ts`)) as Record<string, SetDef>)[id] } catch { log('script', `no set for ${id}`) }

const settings = { ...settingsFrom(process.env), budget: Number(process.env.TUTOR_BUDGET_USD || 0.4) }
const tapped: Start = o => {
  const agent = startClaude(o)
  return {
    close: () => agent.close(),
    async *[Symbol.asyncIterator]() {
      for await (const m of agent) {
        if (m.type === 'result') log('usage', `${m.num_turns} requests, input ${m.usage.input_tokens} new, ${m.usage.cache_creation_input_tokens} cached now, ${m.usage.cache_read_input_tokens} from cache, output ${m.usage.output_tokens}, ${m.total_cost_usd.toFixed(3)} USD so far`)
        yield m
      }
    },
  }
}
const http = createServer(), end = serveTutor(http, send => new Tutor(send, systemPrompt(sets), settings, tapped))
await new Promise<void>(r => http.listen(0, '127.0.0.1', r))
const { port } = http.address() as AddressInfo
globalThis.WebSocket = class extends Ws { constructor(u: string) { super(u, { origin: `http://127.0.0.1:${port}` }) } } as unknown as typeof WebSocket

// The page's side, by the page's own rules.
const book = new Gradebook(), planner = new Planner(book, new Rng(5)), moments: Moment[] = [], past: Past[] = []
book.place(Object.fromEntries(SKILL_IDS.filter(id => sets[id]).map(id => [id, 0.4])))
book.endDiagnostic(); book.s.sets = 8
let pending: PlannedSet, sent = 0, state = '', first: number | null = null, asked: string | null = null
const waits: number[] = []
const call = (c: ToolCall): string => {
  if (!sets[c.skill]) throw new Error(`There is no set for ${c.skill} yet.`)
  const refuse = (why: string | null): void => { if (why) throw new Error(why) }
  switch (c.name) {
    case 'plan_next': {
      const q = planner.request(c.skill, c.tier, c.sets)
      return `Planned: ${q.length} of ${c.skill} at tier ${q[0].tier}, after ${pending.skill}, which is already on. For its next level: ${book.missing(c.skill)}.`
    }
    case 'cue': refuse(planner.cueBlocked()); refuse(cueFault(c.text)); planner.cued(); return `It is shown before the next ${c.skill} set. The next pass on ${c.skill} counts as prompted.`
    case 'ask': refuse(planner.askBlocked()); refuse(askFault(c.question, c.moment, moments)); planner.asked(); asked = `Answer to "${c.question}" (${c.moment}, ${c.skill}): `; return 'Queued. The answer will come as a message.'
    case 'note': book.note(c.skill, c.misconception); return 'Noted.'
    case 'coach_rookie': throw new Error('No advice from the player is waiting.')
  }
}
const link = new Link(`ws://127.0.0.1:${port}/tutor`)
link.onState = (s, note) => { state = s; if (note) log('state', `${s}: ${note}`) }
link.onSay = t => log('say', t)
link.onCall = async c => {
  if (first === null) { first = performance.now() - sent; waits.push(first); log('time', `${Math.round(first)} ms to the first tool call`) }
  log('call', JSON.stringify(c))
  try { const a = call(c); log('answer', a); return a } catch (e) { log('refused', (e as Error).message); throw e }
}
async function quiet(): Promise<void> {
  for (let i = 0; i < 1200 && state !== 'off'; i++) { await new Promise(r => setTimeout(r, 50)); if (i > 4 && state === 'idle') return }
  if (state !== 'off') throw new Error('Claude took more than a minute.')
}
async function tell(text: string): Promise<void> {
  log('tell', text.replaceAll('\n', `\n${' '.repeat(15)}`))
  first = null; sent = performance.now(); link.tell(text)
  await quiet()
}

const now = (): PlannedSet => { for (;;) { const p = planner.next(Date.now()); if (sets[p.skill]) return p } }
async function play(): Promise<void> {
  const { skill, tier, review } = pending, def = sets[skill]!
  const { result, stage } = await playHeadless(def, game, tier, 7000 + book.s.sets * 13, skill === 'stop' ? { ...def.rookie, shoot: 'as soon as he sees him', stop: 'let go' } : def.rookie)
  const fresh = stage.moments.slice(0, 3).map((m, i) => ({ ...m, id: `m${moments.length + i + 1}` }))
  moments.push(...fresh)
  const changes = book.record([{ skill, tier, layout: result.layout, pass: result.pass, share: result.share, review }], Date.now())
  pending = now()
  await tell(report({ game: PROFILES[game], def, tier, review, result, changes, moments: fresh, past, next: [pending, ...planner.queue], ask: planner.askBlocked(), cue: planner.cueBlocked() }, book))
  past.push({ skill, tier, pass: result.pass, score: result.score })
}

try {
  planner.request('stop', 2, 2)
  pending = now()
  sent = performance.now(); link.open(brief(book, PROFILES[game], sets))
  await quiet()
  for (let i = 1; i <= 5 && link.on; i++) {
    await play()
    if (asked) { const a = asked; asked = null; await tell(`${a}i let go of the key so i was standing still`) }
    if (i === 2) await tell('The player writes: i keep dying on that crossing one, is my aim just bad?')
  }
  const on = pending.skill
  if (link.on) await tell(`The player pressed "just tell me" while playing ${on}. Tell them in at most two short sentences what to change. It is shown at the next break. ${on} now counts as cued.`)
  if (waits.length) log('time', `to the first tool call: ${waits.map(w => (w / 1000).toFixed(1)).join(', ')} s`)
} finally { link.close(); end(); http.close(); http.closeAllConnections() }
