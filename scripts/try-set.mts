// pnpm try <skill> [game] [tier] : how scripted players do on a set, and what the facts look like.
import type { GameId } from '../src/core/profile'
import { playHeadless } from '../src/stage/headless'
import type { SetDef } from '../src/stage/types'
const [skill, game, tier] = process.argv.slice(2)
const def = (await import(`../src/skills/${skill}.ts`))[skill] as SetDef
const N = 20
for (const g of (game && game !== 'all' ? [game] : ['cs2', 'val']) as GameId[]) for (const [name, orders] of [['best', undefined], ['rookie', def.rookie], ...Object.entries(def.lazy)] as const) {
  const row: string[] = []
  for (const t of tier ? [Number(tier)] : [1, 2, 3, 4, 5]) {
    let p = 0, sh = 0, sec = 0, ex: string[] = []
    for (let i = 0; i < N; i++) { const r = await playHeadless(def, g, t, 1000 * t + i * 17 + 1, orders as never); if (r.result.pass) p++; sh += r.result.share; sec += r.seconds; if (i === 0) ex = [r.result.score, ...r.result.facts, ...r.stage.moments.slice(0, 2).map(m => `MOMENT ${m.label} | ${m.truth}`)] }
    row.push(`t${t} ${String(Math.round((100 * p) / N)).padStart(3)}% share ${(sh / N).toFixed(2)} ${Math.round(sec / N)}s`)
    if (tier) row.push('\n    ' + ex.join('\n    '))
  }
  console.log(g, name.padEnd(18), row.join(' | '))
}
