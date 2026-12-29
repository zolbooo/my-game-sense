import type { LinkApi } from '../app/contracts'
import type { ToolCall, ToPage, ToServer } from '../shared/protocol'
import { WS_PATH } from '../shared/protocol'
import { SKILL_IDS } from '../shared/skills'

/** Waits before each new try, in ms. The last one is repeated until the server is back. */
const RETRY = [1000, 3000, 8000, 30_000]
/** What the server takes. The brief is the longest text. */
const TEXT_MAX = 8000, BRIEF_MAX = 40_000
/** Reports a new tutor gets to read when the connection was lost. */
const RECENT = 4

/** The server only runs on this computer, so any other address has no tutor. */
function address(): string | null {
  const at = globalThis.location
  return at?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(at.hostname) ? `ws://${at.host}${WS_PATH}` : null
}

type Fields = Record<string, unknown>
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (...v: unknown[]): boolean => v.every(x => typeof x === 'string')

function isCall(c: unknown): c is ToolCall {
  if (!isObject(c) || !(SKILL_IDS as readonly unknown[]).includes(c.skill)) return false
  switch (c.name) {
    case 'plan_next': return Number.isInteger(c.sets) && (c.tier === undefined || Number.isInteger(c.tier))
    case 'cue': return text(c.text)
    case 'ask': return text(c.moment, c.question) && ['mine', 'enemy', 'top'].includes(c.view as string)
    case 'note': return text(c.misconception)
    case 'coach_rookie': return isObject(c.orders) && Object.values(c.orders).every(v => typeof v === 'string' || Number.isFinite(v))
    default: return false
  }
}

/** Null for anything the server would not send. */
export function read(data: unknown): ToPage | null {
  let m: unknown
  try { m = JSON.parse(String(data)) } catch { return null }
  if (!isObject(m)) return null
  const ok = m.t === 'ready' ? text(m.model) : m.t === 'off' ? text(m.reason) : m.t === 'busy' ? typeof m.on === 'boolean' : m.t === 'say' ? text(m.text)
    : m.t === 'call' ? text(m.id) && isCall(m.call) : m.t === 'usage' && Number.isFinite(m.usd)
  return ok ? m as unknown as ToPage : null
}

/** The tutor's end of the line. Whatever happens here, play goes on: every failure ends as 'off' with a note. */
export class Link implements LinkApi {
  onCall: LinkApi['onCall'] = async () => { throw new Error('The game is not ready.') }
  onState: LinkApi['onState'] = () => {}
  onSay: LinkApi['onSay'] = () => {}
  private ws: WebSocket | null = null
  private ready = false
  private brief: (() => string) | null = null
  private recent: string[] = []
  /** Told before the socket was open. */
  private early: string[] = []
  private tries = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private url: string | null = address(), private retry: readonly number[] = RETRY) {}

  get on(): boolean { return this.ready }
  get never(): boolean { return this.url === null }

  open(brief: string | (() => string)): void {
    this.close()
    if (!this.url) return
    this.brief = typeof brief === 'string' ? () => brief : brief
    this.tries = 0
    this.connect()
  }

  close(): void {
    this.drop()
    this.brief = null; this.recent = []; this.early = []
    this.onState('idle')
  }

  tell(what: string): void {
    if (this.brief === null || !what) return
    const t = what.slice(0, TEXT_MAX)
    this.recent = [...this.recent, t].slice(-RECENT)
    if (this.ws?.readyState === 1) this.post({ t: 'tell', text: t })
    else if (this.ws) this.early.push(t)
  }

  private post(m: ToServer, ws = this.ws): void { try { if (ws?.readyState === 1) ws.send(JSON.stringify(m)) } catch { /* closing */ } }
  private drop(): void {
    clearTimeout(this.timer)
    const ws = this.ws
    this.ws = null; this.ready = false
    try { ws?.close() } catch { /* already closed */ }
  }
  private off(note: string): void { this.drop(); this.brief = null; this.recent = []; this.early = []; this.onState('off', note) }

  private connect(): void {
    let ws: WebSocket, opened = false
    try { ws = new WebSocket(this.url!) } catch { this.off('The browser did not allow the connection.'); return }
    this.ws = ws
    ws.onopen = () => {
      if (this.ws !== ws) return
      opened = true
      // After a lost connection a new tutor answers, who has read nothing yet.
      const before = this.tries && this.recent.length ? `\n\nThe connection was lost. The last messages before this one:\n${this.recent.join('\n\n')}` : ''
      this.post({ t: 'hello', brief: this.brief!().slice(0, BRIEF_MAX) + before })
      if (!before) for (const t of this.early) this.post({ t: 'tell', text: t })
      this.early = []
    }
    ws.onmessage = e => { if (this.ws === ws) this.hear(read(e.data), ws) }
    // Some versions of Node only report the error when nobody listens.
    ws.onclose = ws.onerror = () => {
      if (this.ws !== ws) return
      this.ws = null; this.ready = false
      // The page came from this address, so a tutor that never answers there is not going to.
      if (!opened && !this.tries) { this.off('This copy of the game was opened without its server. Start it with "pnpm dev".'); return }
      const last = this.retry.length - 1
      if (this.tries < last) this.onState('thinking', 'Reconnecting to the tutor')
      else if (this.tries === last) this.onState('off', 'The connection to its server was lost. It comes back by itself.')
      this.timer = setTimeout(() => this.connect(), this.retry[Math.min(this.tries++, last)])
    }
  }

  private hear(m: ToPage | null, ws: WebSocket): void {
    switch (m?.t) {
      case 'ready': this.ready = true; break
      case 'off': this.off(m.reason); break
      case 'busy': this.onState(m.on ? 'thinking' : 'idle'); break
      case 'say': this.onSay(m.text); break
      case 'call': void this.carryOut(m.id, m.call, ws); break
    }
  }
  private async carryOut(id: string, call: ToolCall, ws: WebSocket): Promise<void> {
    let ok = true, say: string
    try { say = await this.onCall(call) } catch (e) { ok = false; say = e instanceof Error ? e.message : String(e) }
    this.post({ t: 'result', id, ok, text: say.slice(0, TEXT_MAX) }, ws)
  }
}
