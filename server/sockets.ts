import type { IncomingHttpHeaders, Server } from 'node:http'
import type { WebSocket } from 'ws'
import { WebSocketServer } from 'ws'
import { z } from 'zod'
import type { ToPage, ToServer } from '../src/shared/protocol'
import { WS_PATH } from '../src/shared/protocol'

export const HOST = '127.0.0.1'
const SESSIONS = 2, MAX_BYTES = 96 * 1024

const Message = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), brief: z.string().min(1) }),
  z.object({ t: z.literal('tell'), text: z.string().min(1).max(8000) }),
  z.object({ t: z.literal('result'), id: z.string().max(20), ok: z.boolean(), text: z.string().max(8000) }),
])
/** Null for anything the page would not send. */
export function parse(data: string): ToServer | null {
  try { return Message.parse(JSON.parse(data)) } catch { return null }
}

/** The names this server goes by. Another name that points here belongs to someone else's page. */
export const ownHost = (host: string | undefined, port: number): boolean => host === `${HOST}:${port}` || host === `localhost:${port}`
/** Browsers always send the origin of the page that opens a socket, and pages cannot change it. */
export const trusted = (h: IncomingHttpHeaders, port: number): boolean => ownHost(h.host, port) && h.origin === `http://${h.host}`

export interface Listener { hear(m: ToServer): void; close(): void }

/** One listener per socket. Returns a function that closes them all. */
export function serveTutor(http: Server, make: (send: (m: ToPage) => void) => Listener): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BYTES }), open = new Map<WebSocket, Listener>()
  const post = (ws: WebSocket, m: ToPage): void => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)) }

  http.on('upgrade', (req, socket, head) => {
    // With LIVE, Vite listens here too and takes its own sockets. Without it nobody else would ever answer them.
    if (http.listenerCount('upgrade') > 1 && req.headers['sec-websocket-protocol']?.startsWith('vite-')) return
    const at = http.address(), port = at && typeof at === 'object' ? at.port : 0
    if (req.url?.split('?')[0] !== WS_PATH || !trusted(req.headers, port)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.on('error', () => ws.terminate())
      if (open.size >= SESSIONS) { post(ws, { t: 'off', reason: `The game is already open in ${SESSIONS} other tabs.` }); ws.close(); return }
      const listener = make(m => post(ws, m))
      open.set(ws, listener)
      ws.on('message', (data, binary) => {
        const m = binary ? null : parse(String(data))
        if (m) listener.hear(m); else ws.close(1008, 'Unknown message')
      })
      ws.on('close', () => { open.delete(ws); listener.close() })
    })
  })
  return () => {
    for (const [ws, l] of open) { l.close(); ws.terminate() }
    open.clear(); wss.close()
  }
}
