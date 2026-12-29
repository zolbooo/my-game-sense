// The game's page and its tutor, for this computer only.
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SETS } from '../src/skills'
import { front, listen, pages } from './pages'
import { systemPrompt } from './prompt'
import { HOST, serveTutor } from './sockets'
import { asked, noTutor, settingsFrom, Tutor } from './tutor'

// Variables come from the terminal or from this file, which git leaves out. The terminal wins.
const root = fileURLToPath(new URL('..', import.meta.url)), file = join(root, '.env')
if (existsSync(file)) process.loadEnvFile(file)

const settings = settingsFrom(process.env), prompt = systemPrompt(SETS)
const first = Number(process.env.PORT || 5173)
if (!Number.isInteger(first) || first < 1 || first > 65_500) throw new Error(`PORT: ${process.env.PORT} is not a port this server can use.`)

const http = createServer()
const closeTutors = serveTutor(http, send => (asked(process.env) ? new Tutor(send, prompt, settings) : noTutor(send)))
const vite = await pages(root, http, !!process.env.LIVE)
front(http, vite.middlewares)
const { port, mine } = await listen(http, first)
console.log(`Game Sense${mine ? '' : ' is running already'}: http://${HOST}:${port}/`)
if (mine && port !== first) console.log(`Another program uses port ${first}. Your levels are kept for each address on its own, so they are not the same here.`)

let ending = false
async function stop(): Promise<void> {
  if (ending) process.exit(1)
  ending = true
  closeTutors()
  http.close(); http.closeAllConnections()
  await vite.close()
  process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
if (!mine) await stop()
