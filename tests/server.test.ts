import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket as Ws } from 'ws'
import { front, listen, pages } from '../server/pages'
import { systemPrompt } from '../server/prompt'
import { parse, serveTutor, trusted } from '../server/sockets'
import type { GameTools } from '../server/tools'
import type { Start, TutorSettings } from '../server/tutor'
import { asked, CALLS, noTutor, reason, settingsFrom, Tutor } from '../server/tutor'
import type { ToPage } from '../src/shared/protocol'
import { WS_PATH } from '../src/shared/protocol'
import { Link, read } from '../src/net/link'
import { SETS } from '../src/skills'

const settings: TutorSettings = { model: 'test', effort: 'low', budget: 3 }
const tick = (ms = 0): Promise<void> => new Promise(r => setTimeout(r, ms))
async function until(done: () => boolean): Promise<void> { for (let i = 0; i < 400; i++) { if (done()) return; await tick(5) } throw new Error('never happened') }

const init = { type: 'system', subtype: 'init', model: 'test' } as SDKMessage
const said = (text: string, error?: string): SDKMessage => ({ type: 'assistant', message: { content: [{ type: 'text', text }] }, error }) as unknown as SDKMessage
const result = (o: object = {}): SDKMessage => ({ type: 'result', subtype: 'success', is_error: false, result: '', total_cost_usd: 0.01, errors: [], ...o }) as unknown as SDKMessage

type Turn = (text: string, use: (name: string, args: object) => Promise<{ text: string; isError: boolean }>) => AsyncIterable<SDKMessage>
/** Stands in for the Agent SDK: one turn per user message, no network. */
function fake(turn: Turn): { start: Start; heard: string[]; closed: () => boolean; home: () => string } {
  const heard: string[] = []
  let closed = false, home = ''
  const use = (tools: GameTools) => async (name: string, args: object): Promise<{ text: string; isError: boolean }> => {
    const t = tools.find(x => x.name === name) as unknown as { handler: (a: object, extra: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }
    const r = await t.handler(args, {})
    return { text: r.content[0].text, isError: !!r.isError }
  }
  async function* run(input: AsyncIterable<SDKUserMessage>, tools: GameTools): AsyncGenerator<SDKMessage> {
    for await (const m of input) { heard.push(m.message.content as string); yield init; yield* turn(m.message.content as string, use(tools)) }
  }
  const start: Start = o => { home = o.home; return Object.assign(run(o.input, o.tools), { close: () => { closed = true } }) }
  return { start, heard, closed: () => closed, home: () => home }
}
function rig(turn: Turn, patience?: number, silence?: number): ReturnType<typeof fake> & { tutor: Tutor; out: ToPage[]; of: <T extends ToPage['t']>(t: T) => Extract<ToPage, { t: T }>[] } {
  const f = fake(turn), out: ToPage[] = [], tutor = new Tutor(m => out.push(m), 'prompt', settings, f.start, patience, silence)
  return { ...f, tutor, out, of: <T extends ToPage['t']>(t: T) => out.filter((m): m is Extract<ToPage, { t: T }> => m.t === t) }
}
const quiet = console.error
afterEach(() => { console.error = quiet })

describe('tutor', () => {
  it('sends what came during a turn as one message, newest last', async () => {
    let go = (): void => {}
    const r = rig(async function* () { await new Promise<void>(d => { go = d }); yield result() })
    r.tutor.hear({ t: 'hello', brief: 'the brief' })
    await until(() => r.heard.length === 1)
    for (const text of ['set 1', 'set 2', 'set 3']) r.tutor.hear({ t: 'tell', text })
    await tick(20)
    expect(r.heard).toEqual(['SESSION START\nthe brief'])
    go(); await until(() => r.heard.length === 2)
    expect(r.heard[1]).toBe('set 1\n\nset 2\n\nset 3')
    expect(r.of('busy')).toEqual([{ t: 'busy', on: true }, { t: 'busy', on: true }])
    go(); await until(() => r.out.at(-1)?.t === 'busy' && r.of('busy').length === 3)
    expect(r.of('ready')).toHaveLength(1)
    expect(r.of('busy').at(-1)!.on).toBe(false)
    r.tutor.close()
  })

  it('keeps the player\'s words when reports pile up', async () => {
    let go = (): void => {}
    const r = rig(async function* () { await new Promise<void>(d => { go = d }); yield result() })
    r.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => r.heard.length === 1)
    r.tutor.hear({ t: 'tell', text: 'The player writes: help' })
    for (let i = 0; i < 40; i++) r.tutor.hear({ t: 'tell', text: `set ${i}` })
    go(); await until(() => r.heard.length === 2)
    const got = r.heard[1].split('\n\n')
    expect([got[0], got.at(-1), got.length]).toEqual(['The player writes: help', 'set 39', 12])
    r.tutor.close()
  })

  it('carries a tool call to the page and the answer back, refusals too', async () => {
    const answers: { text: string; isError: boolean }[] = []
    const r = rig(async function* (_, use) {
      answers.push(await use('plan_next', { skill: 'stop', sets: 2 }), await use('cue', { skill: 'stop', text: 'Again.' }))
      yield result()
    })
    r.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => r.of('call').length === 1)
    expect(r.of('call')[0].call).toEqual({ name: 'plan_next', skill: 'stop', sets: 2 })
    r.tutor.hear({ t: 'result', id: 'c999', ok: true, text: 'not this one' })
    r.tutor.hear({ t: 'result', id: r.of('call')[0].id, ok: true, text: 'Planned.' })
    await until(() => r.of('call').length === 2)
    r.tutor.hear({ t: 'result', id: r.of('call')[1].id, ok: false, text: 'Too soon. 1 more set before the next cue.' })
    await until(() => answers.length === 2)
    expect(answers).toEqual([{ text: 'Planned.', isError: false }, { text: 'Too soon. 1 more set before the next cue.', isError: true }])
    r.tutor.close()
  })

  it('stops a loop of calls and a page that never answers', async () => {
    const answers: string[] = []
    const r = rig(async function* (_, use) {
      for (let i = 0; i <= CALLS; i++) answers.push((await use('note', { skill: 'stop', misconception: 'x' })).text)
      yield result()
    }, 10)
    r.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => answers.length === CALLS + 1)
    expect(r.of('call')).toHaveLength(CALLS)
    expect(answers[0]).toBe('The game did not answer in time.')
    expect(answers.at(-1)).toContain('enough')
    r.tutor.close()
  })

  it('ends a call that was open when the page went away', async () => {
    let answer: { text: string; isError: boolean } | null = null
    const r = rig(async function* (_, use) { answer = await use('plan_next', { skill: 'stop', sets: 1 }); yield result() })
    r.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => r.of('call').length === 1)
    const before = r.out.length
    r.tutor.close()
    await until(() => answer !== null)
    expect(answer).toEqual({ text: 'The player has left.', isError: true })
    expect(r.closed()).toBe(true)
    expect(existsSync(r.home())).toBe(false)
    expect(r.out.slice(before)).toEqual([])
  })

  it('says so when Claude falls silent, but not while he works or the page does', async () => {
    console.error = () => {}
    const never = new Promise<void>(() => {})
    const r = rig(async function* () { yield said('One moment.'); await never }, undefined, 40)
    r.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => r.of('off').length > 0)
    expect(r.of('off')[0].reason).toMatch(/did not answer.*End session/)
    expect(r.closed()).toBe(true)
    // Longer than the limit in all, but never without a word for that long. A call waits for the page, not for Claude.
    const busy = rig(async function* (_, use) { for (let i = 0; i < 4; i++) { await tick(20); yield said('.') } await use('note', { skill: 'stop', misconception: 'x' }); yield result() }, undefined, 40)
    busy.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => busy.of('call').length === 1); await tick(80)
    busy.tutor.hear({ t: 'result', id: busy.of('call')[0].id, ok: true, text: 'Noted.' })
    await until(() => busy.of('usage').length === 1)
    // Between two turns nobody owes an answer.
    await tick(80)
    expect(busy.of('off')).toEqual([])
    busy.tutor.close()
  })

  it('does not pass off older text as the answer to the player', async () => {
    let go = (): void => {}
    const r = rig(async function* (text) { await new Promise<void>(d => { go = d }); yield said(text.startsWith('The player') ? 'the answer' : text === 'set 5' ? '.' : 'older'); yield result() })
    r.tutor.hear({ t: 'hello', brief: 'b' })
    await until(() => r.heard.length === 1)
    r.tutor.hear({ t: 'tell', text: 'The player writes: why?' })
    go(); await until(() => r.heard.length === 2)
    r.tutor.hear({ t: 'tell', text: 'set 5' })
    go(); await until(() => r.heard.length === 3)
    go(); await until(() => r.of('usage').length === 3)
    expect(r.of('say').map(m => m.text)).toEqual(['the answer'])
    r.tutor.close()
  })

  const ends: [string, Turn, string][] = [
    ['a failed sign-in that calls itself a success', async function* () { yield said('Invalid API key', 'authentication_failed'); yield result({ is_error: true, result: 'Invalid API key' }) }, 'Not signed in'],
    ['a usage limit', async function* () { yield result({ is_error: true, result: 'You\'ve hit your session limit' }) }, 'usage limit'],
    ['the budget', async function* () { yield result({ subtype: 'error_max_budget_usd', is_error: true, errors: ['Reached maximum budget ($3)'] }) }, 'budget of $3'],
    ['no network', async function* () { yield result(); throw new Error('API Error: Connection error (ENOTFOUND)') }, 'No connection'],
    ['a request that keeps failing', async function* () { for (let attempt = 1; attempt < 9; attempt++) yield { type: 'system', subtype: 'api_retry', attempt, error: 'unknown', error_status: null } as unknown as SDKMessage }, 'No connection'],
    ['an unknown error', async function* () { throw new Error('boom'); yield result() }, 'stopped with an error'],
  ]
  it.each(ends)('turns %s into one off', async (_, turn, words) => {
    console.error = () => {}
    const r = rig(turn)
    r.tutor.hear({ t: 'hello', brief: 'b' }); r.tutor.hear({ t: 'tell', text: 'x' })
    await until(() => r.of('off').length > 0)
    await tick(20)
    expect(r.of('off')).toHaveLength(1)
    expect(r.of('off')[0].reason).toContain(words)
    expect(r.closed()).toBe(true)
    r.tutor.hear({ t: 'tell', text: 'nobody is there' }); r.tutor.close()
    expect(r.out.at(-1)!.t).toBe('off')
  })

  it('reads its settings and names a bad one', () => {
    expect(settingsFrom({})).toEqual({ model: 'claude-opus-5-6', effort: 'low', budget: 3 })
    expect(settingsFrom({ TUTOR_BUDGET_USD: '0.5', TUTOR_MODEL: 'm', TUTOR_EFFORT: '' })).toEqual({ model: 'm', effort: 'low', budget: 0.5 })
    expect(() => settingsFrom({ TUTOR_EFFORT: 'huge' })).toThrow('TUTOR_EFFORT')
    expect(() => settingsFrom({ TUTOR_BUDGET_USD: 'free' })).toThrow('TUTOR_BUDGET_USD')
  })
  it('is there only when it was asked for: a login that happens to be on the computer is left alone', () => {
    expect(asked({})).toBe(false); expect(asked({ ANTHROPIC_API_KEY: '' })).toBe(false)
    expect(asked({ ANTHROPIC_API_KEY: 'key' })).toBe(true); expect(asked({ TUTOR_LOGIN: '1' })).toBe(true)
    const out: ToPage[] = [], nobody = noTutor(m => out.push(m))
    nobody.hear({ t: 'tell', text: 'set 1' }); expect(out).toEqual([])
    nobody.hear({ t: 'hello', brief: 'x' }); expect(out).toEqual([{ t: 'off', reason: expect.stringContaining('.env') as string }])
  })
  it('has a reason without internals for anything', () => {
    for (const w of ['', 'rate_limit', 'overloaded', 'model_not_found', 'billing_error', 'weird {"json":1}']) expect(reason(w, settings)).toMatch(/^[A-Z][^{}]*\.$/)
  })
})

describe('prompt', () => {
  it('holds the method, the rules and every set, and stays short', () => {
    const p = systemPrompt(SETS)
    expect(p).toContain('# Socratic Tutor'); expect(p).not.toContain('description:')
    expect(p.indexOf('# Rules of this game')).toBeGreaterThan(p.indexOf('# Socratic Tutor'))
    for (const s of Object.values(SETS)) expect(p).toContain(`"${s.title}"`)
    // 18,600 characters were 6,300 tokens when this was written.
    expect(p.length).toBeLessThan(20_000)
    expect(p.slice(p.indexOf('# Rules'))).not.toMatch(/[—–]/)
  })
  it('says about a skill what its set rewards', () => {
    const p = systemPrompt(SETS), of = (id: string): string => p.slice(p.indexOf(`## ${id} (`)).split('\n\n')[0]
    // Whoever peeks at the first sound fails tiers 4 and 5, see tests/set-clutch.test.ts. Fakes are far too short to leave the half.
    expect(of('clutch')).toContain('With two of them still wait until the defuse is real'); expect(of('clutch')).not.toMatch(/sooner|half of it stays/)
    // In Second in nobody goes back behind cover. The time runs out.
    expect(of('trade')).toContain('within about two seconds'); expect(of('trade')).toContain('(from far back you come too late)'); expect(of('trade')).not.toContain('cover')
  })
})

describe('pages', () => {
  const open: Server[] = []
  afterEach(() => { for (const s of open.splice(0)) { s.close(); s.closeAllConnections() } })
  const make = (): Server => { const s = createServer(); open.push(s); return s }
  /** What a browser gets that typed this host. */
  const visit = (port: number, host: string, path = '/'): Promise<{ status: number; to?: string; frame?: unknown; text: string }> => new Promise((done, fail) => {
    request({ host: '127.0.0.1', port, path, headers: { host } }, r => { let text = ''; r.on('data', d => { text += d }).on('end', () => done({ status: r.statusCode!, to: r.headers.location, frame: r.headers['x-frame-options'], text })) }).on('error', fail).end()
  })
  const plain = (text: string): Parameters<typeof front>[1] => ((_: unknown, s: { end(t: string): void }) => s.end(text)) as Parameters<typeof front>[1]

  it('has one address: localhost is sent on, any other name is refused', async () => {
    const http = make(); front(http, plain('the game'))
    const { port, mine } = await listen(http, 41_830)
    expect(mine).toBe(true)
    expect(await visit(port, `127.0.0.1:${port}`)).toMatchObject({ status: 200, text: 'the game', frame: 'DENY' })
    expect(await visit(port, `localhost:${port}`, '/?test')).toMatchObject({ status: 302, to: `http://127.0.0.1:${port}/?test` })
    expect((await visit(port, `evil.example:${port}`)).status).toBe(403)
    // Any web page could have it open files in the player's editor.
    for (const path of ['/__open-in-editor?file=a.ts', '//__OPEN-in-editor']) expect((await visit(port, `127.0.0.1:${port}`, path)).status).toBe(404)
  })
  it('a second start finds the game that runs, and passes over other programs', async () => {
    const other = make().on('request', (_, s) => s.end('<title>Game Sense</title>, but another program'))
    await new Promise<void>(r => other.listen(41_850, '127.0.0.1', r))
    const first = make(); front(first, plain('the game'))
    expect(await listen(first, 41_850)).toEqual({ port: 41_851, mine: true })
    expect(await listen(make(), 41_850)).toEqual({ port: 41_851, mine: false })
  })
  it('a changed file is for the next page, an open one hears nothing of it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'game-sense-pages-')), http = make(), code = (n: number): void => writeFileSync(join(root, 'a.ts'), `export const v: number = ${n}`)
    code(1)
    const vite = await pages(root, http, false)
    try {
      front(http, vite.middlewares)
      const { port } = await listen(http, 41_870), get = (): Promise<{ text: string }> => visit(port, `127.0.0.1:${port}`, '/a.ts')
      expect((await get()).text).toContain('v = 1')
      const token = /wsToken = "([^"]+)"/.exec((await visit(port, `127.0.0.1:${port}`, '/@vite/client')).text)![1]
      const socket = new Ws(`ws://127.0.0.1:${port}/?token=${token}`, 'vite-hmr'), refused = new Promise<boolean>(r => { socket.on('open', () => r(false)); socket.on('error', () => r(true)) })
      expect(await refused).toBe(true)
      await tick(300); code(2)
      let now = ''
      for (let i = 0; i < 40 && !now.includes('v = 2'); i++) { await tick(50); now = (await get()).text }
      expect(now).toContain('v = 2')
    } finally { await vite.close(); rmSync(root, { recursive: true, force: true }) }
  })
})

describe('socket', () => {
  const servers: (() => void)[] = []
  afterEach(() => { for (const f of servers.splice(0)) f() })
  async function serve(turn: Turn, at = 0): Promise<{ port: number; f: ReturnType<typeof fake>; tutors: Tutor[] }> {
    const http = createServer(), f = fake(turn), tutors: Tutor[] = []
    const end = serveTutor(http, send => { const t = new Tutor(send, 'p', settings, f.start); tutors.push(t); return t })
    servers.push(() => { end(); http.close(); http.closeAllConnections() })
    await new Promise<void>(r => http.listen(at, '127.0.0.1', r))
    return { port: (http.address() as AddressInfo).port, f, tutors }
  }
  const dial = (port: number, headers: Record<string, string>, path = WS_PATH): Promise<Ws | null> => new Promise(done => {
    const ws = new Ws(`ws://127.0.0.1:${port}${path}`, { headers })
    ws.on('open', () => done(ws)); ws.on('error', () => done(null))
  })
  const calm: Turn = async function* () { yield result() }

  it('takes only pages from its own address', async () => {
    const own = { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' }
    expect(trusted(own, 5173)).toBe(true)
    expect(trusted({ host: 'localhost:5173', origin: 'http://localhost:5173' }, 5173)).toBe(true)
    for (const bad of [{ ...own, origin: 'https://evil.example' }, { ...own, origin: undefined }, { ...own, origin: 'null' }, { host: 'evil.example:5173', origin: 'http://evil.example:5173' }, { ...own, origin: 'http://localhost:5174' }, { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174' }]) expect(trusted(bad, 5173)).toBe(false)
    const { port } = await serve(calm), origin = `http://127.0.0.1:${port}`
    expect(await dial(port, { origin: 'https://evil.example' })).toBeNull()
    expect(await dial(port, {})).toBeNull()
    expect(await dial(port, { origin }, '/other')).toBeNull()
    // Vite's own sockets are Vite's business only when it listens. Without an answer they would pile up.
    let refused = false
    new Ws(`ws://127.0.0.1:${port}/`, 'vite-hmr', { origin: 'https://evil.example' }).on('error', () => { refused = true })
    await until(() => refused)
    const ws = await dial(port, { origin })
    expect(ws).not.toBeNull()
    ws!.close()
  })

  it('serves two pages and tells the third why not', async () => {
    const { port, tutors } = await serve(calm), origin = `http://127.0.0.1:${port}`
    const a = await dial(port, { origin }), b = await dial(port, { origin })
    const third = new Ws(`ws://127.0.0.1:${port}${WS_PATH}`, { origin }), said = await new Promise<string>(r => third.on('message', d => r(String(d))))
    expect(JSON.parse(said)).toMatchObject({ t: 'off' })
    expect(tutors).toHaveLength(2)
    a!.close(); b!.close()
  })

  it('hangs up on messages the page would not send', async () => {
    expect(parse('{"t":"tell","text":"x"}')).toEqual({ t: 'tell', text: 'x' })
    for (const bad of ['', 'null', '[]', '{"t":"tell"}', '{"t":"run","cmd":"ls"}', '{"t":"result","id":1,"ok":true,"text":""}']) expect(parse(bad)).toBeNull()
    const { port } = await serve(calm), ws = await dial(port, { origin: `http://127.0.0.1:${port}` })
    const code = new Promise<number>(r => ws!.on('close', r))
    ws!.send('{"t":"run"}')
    expect(await code).toBe(1008)
  })

  describe('link', () => {
    const real = globalThis.WebSocket
    afterEach(() => { globalThis.WebSocket = real })
    /** Node's own WebSocket sends no origin, a browser does. An error without a listener is only quiet in a browser. */
    const asPage = (port: number): void => { globalThis.WebSocket = class extends Ws { constructor(u: string) { super(u, { origin: `http://127.0.0.1:${port}` }); this.on('error', () => {}) } } as unknown as typeof WebSocket }
    function watch(l: Link): string[] { const seen: string[] = []; l.onState = (s, note) => seen.push(note ? `${s}: ${note}` : s); return seen }

    it('carries a whole turn: brief, call, refusal, answer', async () => {
      const got: string[] = []
      const { port, f } = await serve(async function* (text, use) {
        if (!text.startsWith('SESSION')) { got.push((await use('plan_next', { skill: 'stop', sets: 1 })).text, (await use('cue', { skill: 'stop', text: 'x' })).text); yield said('Press the opposite key.') }
        yield result()
      })
      asPage(port)
      const l = new Link(`ws://127.0.0.1:${port}${WS_PATH}`), seen = watch(l), heard: string[] = []
      l.onSay = t => heard.push(t)
      l.onCall = async c => { if (c.name === 'cue') throw new Error('Too soon.'); return `Planned ${c.skill}.` }
      l.open('brief'); l.tell('The player writes: how?')
      await until(() => heard.length === 1)
      expect(l.on).toBe(true)
      expect(got).toEqual(['Planned stop.', 'Too soon.'])
      expect(f.heard.join('|')).toContain('SESSION START\nbrief')
      await until(() => seen.at(-1) === 'idle')
      expect(seen).toContain('thinking')
      l.close()
      expect(l.on).toBe(false)
    })

    it('ends the tutor when the page leaves during a call', async () => {
      const { port, f } = await serve(async function* (_, use) { await use('note', { skill: 'stop', misconception: 'x' }); yield result() })
      asPage(port)
      const l = new Link(`ws://127.0.0.1:${port}${WS_PATH}`)
      let called = false
      l.onCall = () => { called = true; return new Promise(() => {}) }
      l.open('brief')
      await until(() => called)
      l.close()
      await until(() => f.closed())
    })

    it('tells the player when the server is gone for longer, and goes on trying until it is back', async () => {
      const { port, f } = await serve(calm)
      asPage(port)
      const l = new Link(`ws://127.0.0.1:${port}${WS_PATH}`, [5, 5, 5, 10]), seen = watch(l)
      l.open('brief')
      await until(() => l.on)
      l.tell('set 1'); await until(() => f.heard.some(t => t === 'set 1'))
      servers.splice(0).forEach(end => end())
      await until(() => seen.at(-1)!.startsWith('off'))
      expect(seen.at(-1)).toMatch(/lost.*by itself/)
      expect(seen.filter(s => s.includes('Reconnecting'))).toHaveLength(3)
      l.tell('set 2')
      await tick(60)
      // Said once, not at every try.
      expect(seen.filter(s => s.startsWith('off'))).toHaveLength(1); expect(l.on).toBe(false)
      const back = await serve(calm, port)
      await until(() => l.on && seen.at(-1) === 'idle')
      expect(back.f.heard[0]).toMatch(/^SESSION START\nbrief[\s\S]*set 2$/)
      l.close(); await tick(30)
      expect(back.tutors).toHaveLength(1)
    })

    it('gives a new tutor after a lost connection how things are now, and the last messages', async () => {
      const { port, f, tutors } = await serve(calm)
      asPage(port)
      const l = new Link(`ws://127.0.0.1:${port}${WS_PATH}`, [5, 5, 5, 10])
      let sets = 0
      l.open(() => `Sets played: ${sets}`)
      await until(() => l.on)
      sets = 20
      l.tell('set 20'); await until(() => f.heard.includes('set 20'))
      ;(l as unknown as { ws: Ws }).ws.terminate()
      await until(() => tutors.length === 2 && f.heard.length === 3)
      expect(f.heard[0]).toBe('SESSION START\nSets played: 0')
      expect(f.heard[2]).toMatch(/^SESSION START\nSets played: 20\n[\s\S]*set 20$/)
      l.close()
    })

    it('is off at once without a server', async () => {
      const file = new Link(null), a = watch(file)
      file.open('brief'); file.tell('x')
      // Off this computer there never is a tutor, so nothing is said about one.
      expect(a).toEqual(['idle']); expect(file.never).toBe(true)
      expect(new Link().on).toBe(false)
      const { port } = await serve(calm)
      servers.splice(0).forEach(end => end())
      const gone = new Link(`ws://127.0.0.1:${port}${WS_PATH}`), b = watch(gone)
      expect(gone.never).toBe(false); gone.open('brief')
      await until(() => b.at(-1)!.startsWith('off'))
      expect(b.some(s => s.includes('Reconnecting'))).toBe(false)
    })

    it('drops messages the server would not send', () => {
      const call = (c: object): string => JSON.stringify({ t: 'call', id: 'c1', call: c })
      expect(read(call({ name: 'plan_next', skill: 'stop', sets: 1 }))).not.toBeNull()
      expect(read(call({ name: 'coach_rookie', skill: 'stop', orders: { stop: 'let go', n: 2 } }))).not.toBeNull()
      for (const bad of ['', '{}', '{"t":"off"}', call({ name: 'plan_next', skill: 'x', sets: 1 }), call({ name: 'run', skill: 'stop' }), call({ name: 'ask', skill: 'stop', moment: 'm1', view: 'behind', question: '?' }), call({ name: 'coach_rookie', skill: 'stop', orders: { a: {} } })]) expect(read(bad)).toBeNull()
    })
  })
})
