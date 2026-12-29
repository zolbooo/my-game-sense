import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Connect, ViteDevServer } from 'vite'
import { createServer as createVite } from 'vite'
import { HOST, ownHost } from './sockets'

/** How a second start knows this game among whatever else answers on a port. */
const NAME = 'game-sense'
/** Ports to try when other programs have the first ones. */
const TRIES = 20

/** The game's files. A page that is open is left alone when one of them changes, or it would load again in the middle of a set. `live` is for whoever works on the game. */
export const pages = (root: string, http: Server, live: boolean): Promise<ViteDevServer> =>
  createVite({ root, appType: 'spa', server: { middlewareMode: true, ...(live ? { hmr: { server: http } } : { hmr: false, ws: false }) } })

/** Answers this computer's own pages only, at one address: the browser keeps the progress for each address on its own. */
export function front(http: Server, files: Connect.Server | Connect.NextHandleFunction): void {
  http.on('request', (req, res) => {
    const port = (http.address() as AddressInfo | null)?.port ?? 0, { host } = req.headers
    res.setHeader('server', NAME)
    // Nobody else's page may show the game in a frame and have the player press keys in it.
    res.setHeader('x-frame-options', 'DENY')
    if (!ownHost(host, port)) res.writeHead(403).end('Forbidden')
    else if (host !== `${HOST}:${port}`) res.writeHead(302, { location: `http://${HOST}:${port}${req.url}` }).end()
    // Vite opens files in an editor at this address, for any web page that asks.
    else if (/^\/+__open-in-editor/i.test(req.url ?? '')) res.writeHead(404).end()
    else files(req, res, () => res.writeHead(404).end())
  })
}

const isGame = (port: number): Promise<boolean> => fetch(`http://${HOST}:${port}/`, { method: 'HEAD', signal: AbortSignal.timeout(2000) }).then(r => r.headers.get('server') === NAME, () => false)

/** The port it got, or `mine: false` and the port where the game runs already. */
export async function listen(http: Server, first: number): Promise<{ port: number; mine: boolean }> {
  for (let port = first; ; port++) {
    try {
      await new Promise<void>((done, fail) => { http.once('error', fail); http.listen(port, HOST, () => { http.off('error', fail); done() }) })
      return { port, mine: true }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || port >= first + TRIES) throw e
      if (await isGame(port)) return { port, mine: false }
    }
  }
}
