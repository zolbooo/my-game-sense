/** How many reasons a result shows. */
const MOST = 2

/** Why the crosses of a set were crosses, for its result: the most frequent sentences first. The same sentence with other numbers in it is the same reason. */
export function reasons(whys: readonly string[]): string[] {
  const all = new Map<string, string[]>()
  for (const w of whys) if (w) { const k = w.replace(/\d+(\.\d+)?/g, '#'); all.set(k, [...(all.get(k) ?? []), w]) }
  return [...all.values()].sort((a, b) => b.length - a.length).slice(0, MOST)
    .map(v => `${v.length > 1 ? `${v.length} times` : 'Once'}${new Set(v).size > 1 ? ', for example' : ''}: ${v.at(-1)}.`)
}
