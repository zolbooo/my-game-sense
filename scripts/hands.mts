// npx tsx scripts/hands.mts <set> <cs2|val> [runs] [tiers] : how often the right way to play passes with steady, ordinary and shaky hands.
// WHY=1 adds the most frequent crosses. HANDS=0.5,0.26 tries other hands: degrees off after a flick, seconds to react.
import type { GameId } from '../src/core/profile'
import type { SkillId } from '../src/shared/skills'
import { SETS } from '../src/skills'
import { playHeadless } from '../src/stage/headless'
import { KINDS, withHands } from '../tests/hands'

const [id, game = 'cs2', runs = '10', tiers = '12345'] = process.argv.slice(2), def = SETS[id as SkillId]
if (!def) throw new Error(`no set called ${id}`)
const kinds: Record<string, readonly [number, number]> = process.env.HANDS ? { given: process.env.HANDS.split(',').map(Number) as [number, number] } : KINDS

for (const [name, hand] of Object.entries(kinds)) {
  const row: string[] = [], whys = new Map<string, number>()
  for (const tier of [...tiers].map(Number)) {
    let pass = 0, share = 0
    for (let i = 0; i < Number(runs); i++) {
      const r = await withHands(hand, () => playHeadless(def, game as GameId, tier, 7000 * tier + i * 13 + 5))
      if (r.result.pass) pass++
      share += r.result.share / Number(runs)
      for (const [j, w] of r.stage.whys.entries()) if (w && !r.stage.reps[j]) { const k = w.replace(/\d+(\.\d+)?/g, '#'); whys.set(k, (whys.get(k) ?? 0) + 1) }
    }
    row.push(`t${tier} ${String(Math.round((100 * pass) / Number(runs))).padStart(3)}% (${Math.round(share * 100)})`)
  }
  console.log(`${def.title.padEnd(17)} ${game} ${name.padEnd(8)} ${row.join('  ')}`)
  if (process.env.WHY) for (const [w, n] of [...whys].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`     ${String(n).padStart(4)} ${w}`)
}
