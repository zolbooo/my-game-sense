import type { Rng } from '../core/rng'
import type { Lesson } from '../lessons'
import type { LevelChange } from '../shared/gradebook'
import { Gradebook, TARGET } from '../shared/gradebook'
import type { PlannedSet } from '../shared/planner'
import { Planner } from '../shared/planner'
import type { ToolCall, ViewFrom } from '../shared/protocol'
import { reasons } from '../shared/reasons'
import type { SkillId } from '../shared/skills'
import { SKILL_IDS, SKILLS } from '../shared/skills'
import type { Moment, Orders, SetDef, SetResult } from '../stage/types'
import { Aborted } from '../stage/types'
import type { Hud, LinkApi, ResultView, Settings, SoundApi, UiApi } from './contracts'
import { Course } from './course'
import { range, reading } from './range'
import { brief, report } from './report'
import { GAMES, ROOKIE_TIER, rookieGames } from './rookie'
import type { BrowserStage } from './stage'
import { Enough } from './stage'
import type { Probe, Saved, Store } from './store'
import type { Cue } from './tutor'
import { adviceText, askFault, command, cueFault, fillOrders } from './tutor'
import { checkRoom, Tuner } from './tune'

type Sets = Partial<Record<SkillId, SetDef>>

// Decisions -------------------------------------------------------------------------------------------------------------

/** Together they touch every skill but flashes, which start unmeasured. */
export const DIAGNOSTIC: readonly SkillId[] = ['stop', 'spray', 'clear', 'trade', 'clutch']
export const DIAGNOSTIC_TIER = 3
/** Failed tries in a row that end a set of the diagnostic. It is hard on purpose, and by then it has said what it can. */
const FAILED = 6
/** Sets between two teach-back offers, and before a declined final assessment is offered again. */
const TEACH_GAP = 10, FINAL_GAP = 10
const PAST_KEPT = 60
/** Characters of a message to the tutor. The field takes more, because a whole save can be pasted there. */
const MESSAGE_MAX = 2000
/** Seconds between the end of a set and its result. The last one down still has to fall, and the clicks meant for him must not close the card. */
const BEAT = 0.5

/** Diagnostic sets still to play. */
export const probesLeft = (done: readonly Probe[], sets: Sets): SkillId[] => DIAGNOSTIC.filter(id => sets[id] && !done.some(p => p.skill === id))

/** Everything the diagnostic measured, averaged per skill. */
export function measured(probes: readonly Probe[]): Partial<Record<SkillId, number>> {
  const all = new Map<SkillId, number[]>()
  const add = (id: SkillId, v: number | undefined): void => { if (v !== undefined && Number.isFinite(v)) all.set(id, [...(all.get(id) ?? []), Math.max(0, Math.min(1, v))]) }
  for (const p of probes) { add(p.skill, p.share); for (const id of SKILL_IDS) add(id, p.also[id]) }
  return Object.fromEntries([...all].map(([id, v]) => [id, v.reduce((a, b) => a + b, 0) / v.length]))
}

/** The skill whose teach-back is open, or null. */
export function teachable(book: Gradebook, sets: Sets, taughtAt: number): SkillId | null {
  if (!book.coaching || book.s.sets - taughtAt < TEACH_GAP) return null
  return SKILL_IDS.find(id => sets[id] && book.level(id) >= TARGET && !book.s.skills[id].taught) ?? null
}

/** The skills with most against them: misses, misconceptions, a failed assessment. */
export function weakest(book: Gradebook, sets: Sets, n = 3): SkillId[] {
  const against = (id: SkillId): number => { const s = book.s.skills[id]; return s.misses + s.misconceptions.length + (book.s.final[id] === false ? 1 : 0) }
  return SKILL_IDS.filter(id => sets[id]).sort((a, b) => against(b) - against(a) || book.level(a) - book.level(b)).slice(0, n)
}

/** The planner's next set, passing over skills nobody has built a set for. Null when there are no sets at all. */
export function pickNext(planner: Planner, book: Gradebook, sets: Sets, now: number): PlannedSet | null {
  for (let i = 0; i < 30; i++) { const p = planner.next(now); if (sets[p.skill]) return p }
  const id = SKILL_IDS.filter(k => sets[k]).sort((a, b) => book.level(a) - book.level(b))[0]
  return id ? { skill: id, tier: planner.tierFor(id), review: false, by: 'planner' } : null
}

// Session ---------------------------------------------------------------------------------------------------------------

export interface Mouse { readonly locked: boolean; lock(): Promise<boolean>; release(): void }
/** The Ui has two things the contract leaves out, for the sensitivity check. */
export type Screens = UiApi & {
  readonly hud: Hud & { room(lines: string[] | null): void }
  sensitivity(s: Settings): Promise<{ settings: Settings; room: boolean }>
}
export interface Deps {
  ui: Screens; stage: BrowserStage; sound: SoundApi; link: LinkApi; mouse: Mouse; store: Store
  sets: Sets; finalRound: SetDef | null; lessons: readonly Lesson[]
  rng: Rng; now: () => number
}

type Place = 'home' | 'range' | 'train'
interface Card { title: string; brief: string; count: string }
interface Question { skill: SkillId; moment: Moment; view: ViewFrom; text: string }
interface Shown { def: SetDef; orders: Orders; passed: number; changes: LevelChange[] }

export class Session {
  book: Course
  planner: Planner
  readonly saved: Saved
  /** The set that comes next, already on the last result card. */
  private pending: PlannedSet | null = null
  /** The set the last result named, when the player went straight on from it. */
  private named: PlannedSet | null = null
  /** Cards already read since the page was opened. */
  private readonly known = new Set<string>()
  /** What is being played, for the keys. */
  private playing: SetDef | null = null
  private mode: 'none' | 'set' | 'over' | 'range' | 'lesson' | 'room' | 'show' = 'none'
  private to: Place = 'home'
  private opened = false
  private pausing = false
  private tuner: Tuner | null = null
  private pickLesson: Lesson | null = null
  private finalAt = -99
  /** The player knows that nothing can be saved. */
  private unsaved = false
  // From the tutor, waiting for a break.
  private cue: Cue | null = null
  private question: Question | null = null
  private replies: string[] = []
  private wrote = false
  private advice: SkillId | null = null
  private shows: Shown[] = []

  constructor(private d: Deps) {
    this.saved = d.store.load()
    this.book = this.course(this.saved.book)
    this.planner = new Planner(this.book, d.rng)
    d.link.onCall = c => this.call(c)
    d.link.onState = (s, note) => d.ui.hud.tutor(s, note)
    d.link.onSay = text => { if (this.wrote && text.trim()) { this.wrote = false; this.replies.push(text.trim()) } }
    this.apply()
  }

  private course(text: string | null): Course {
    const has = (id: SkillId): boolean => !!this.d.sets[id]
    try { if (text) return new Course(Gradebook.load(text).s, has) } catch { /* unreadable: start fresh */ }
    return new Course(Gradebook.fresh(), has)
  }
  private save(): void {
    this.saved.book = this.book.save()
    if (this.d.store.save(this.saved) || this.unsaved) return
    this.unsaved = true
    this.d.ui.toast('This browser window cannot keep your progress. Before you close it, use Copy save text in the pause menu.')
  }
  private apply(): void {
    const { stage, sound, ui } = this.d, s = this.saved.settings
    stage.setGame(s.game); stage.sim.netDelay = s.netDelay
    sound.setVolume(s.volume); ui.hud.crosshair(s.crosshair)
  }
  private name(id: SkillId): string { return this.d.sets[id]?.title ?? SKILLS[id].name }

  /** Never ends. Leaving any part comes back here. */
  async run(): Promise<never> {
    if (!this.saved.tuned) await this.tune()
    for (let at: Place = 'home'; ; at = this.to) {
      this.to = 'home'
      try {
        if (at === 'home') this.to = await this.home()
        else if (at === 'range') await this.range()
        else await this.train()
      } catch (e) { if (!(e instanceof Aborted)) throw e }
    }
  }

  private async home(): Promise<Place> {
    const { ui } = this.d
    for (;;) {
      const resume = this.book.s.sets > 0 || this.book.s.phase !== 'diagnostic' || this.saved.probes.length > 0
      const c = await ui.welcome({ resume, map: this.book.s.phase === 'diagnostic' ? null : this.book.map() })
      if (c !== 'settings') return c
      await this.settings()
    }
  }
  private async settings(): Promise<void> {
    const was = this.saved.settings.game
    this.saved.settings = await this.d.ui.settings(this.saved.settings); this.apply(); this.save()
    if (this.saved.settings.game !== was) this.d.link.tell(`The game is now ${this.d.stage.game.name}.`)
  }

  // Getting in and out of play -------------------------------------------------------------------------------------------

  private refused(): void { this.d.ui.toast('The browser did not hand over the mouse. Try again.') }

  /** A card, then the mouse. Esc on the card opens the pause menu. The tutorial on `skill` can be played first. */
  private async ready(card: Card, skill?: SkillId): Promise<void> {
    for (;;) {
      const l = skill && this.lesson(skill), did = await this.d.ui.ready(l ? { ...card, learn: `Tutorial: ${l.teaches ?? l.title}` } : card)
      if (l && did === 'learn') await this.learn(l, true)
      else if (!did) await this.menu()
      else if (await this.d.mouse.lock()) return
      else this.refused()
    }
  }
  /** A card the player may turn down. */
  private async offer(title: string, text: string): Promise<boolean> { this.named = null; return await this.d.ui.ready({ title, brief: text, count: '', leave: 'Not now' }) === true }
  /** Esc on a result opens the pause menu, which comes back to it. */
  private async result(r: ResultView): Promise<'next' | 'again' | 'chat'> {
    for (;;) { const did = await this.d.ui.result(r); if (did !== 'menu') return did; await this.menu() }
  }

  /** Returns when the player wants to go on. Leaving throws. */
  private async menu(): Promise<void> {
    const { ui } = this.d
    for (;;) {
      const now = this.playing, id = now?.skill ?? this.pending?.skill
      const detail = this.mode === 'lesson' ? 'Tutorial. It does not count towards a level.'
        : this.book.s.phase === 'diagnostic' ? 'These sets find your levels. You see them after the last one.'
        : id && this.d.link.never && this.book.s.skills[id].level === 4 ? `${this.name(id)}: level 4, the highest in this copy.`
        : id && this.book.s.skills[id].level === null ? `${this.name(id)}: not measured yet. One set${this.book.s.skills[id].prompted ? ' without a cue' : ''} finds your level.`
        : id ? `${this.name(id)}: level ${this.book.s.skills[id].level}. For the next level: ${this.book.missing(id)}.` : `Sets played: ${this.book.s.sets}.`
      const c = await ui.pause({ map: this.book.map(id ?? null), save: this.book.save(), detail })
      if (c.do === 'resume') return
      if (c.do === 'settings') {
        const was = this.saved.settings.game
        await this.settings()
        if (this.saved.settings.game === was) continue
        // The same again, in the other game. A tutorial from the range goes back there.
        if (this.to !== 'range') this.to = 'train'
      } else if (c.do === 'load') {
        if (!this.load(c.text)) continue
        this.to = 'train'
      } else {
        this.to = c.do === 'range' ? 'range' : 'home'
        if (c.do === 'leave') this.hangUp()
      }
      throw new Aborted()
    }
  }
  private load(text: string): boolean {
    let next: Gradebook
    try { next = Gradebook.load(text) } catch (e) { this.d.ui.toast((e as Error).message); return false }
    this.book = new Course(next.s, id => !!this.d.sets[id])
    this.planner = new Planner(this.book, this.d.rng)
    this.pending = null; this.saved.probes = []; this.saved.past = []; this.saved.taughtAt = this.finalAt = -99
    this.hangUp(); this.save()
    this.d.ui.toast('Save loaded.')
    return true
  }
  /** The next training starts a new conversation. */
  private hangUp(): void {
    if (this.opened) this.d.link.close()
    this.opened = this.wrote = false
    this.cue = this.question = this.advice = null; this.replies = []; this.shows = []
  }

  /** The browser took the mouse back: Esc, or another window. */
  async lost(): Promise<void> {
    const { stage, sound, mouse } = this.d
    if (!stage.live || this.pausing || this.mode === 'show' || this.mode === 'over') return
    if (this.mode === 'range' || this.mode === 'room') { stage.abort(); return }
    this.pausing = true; stage.paused = true; sound.duck(true)
    try {
      for (;;) { await this.menu(); if (await mouse.lock()) break; this.refused() }
      stage.resume(); sound.duck(false)
    } catch (e) {
      if (!(e instanceof Aborted)) throw e
      stage.abort()
    } finally { this.pausing = false }
  }

  /** Runs one thing on the stage with the player at the controls. */
  private async live<T>(mode: Session['mode'], run: () => Promise<T>, o: Parameters<BrowserStage['start']>[0] = {}): Promise<T> {
    const { stage, sound, mouse, ui } = this.d
    this.mode = mode
    stage.start(o); sound.unlock(); sound.duck(false)
    if (mode !== 'show' && !mouse.locked) void this.lost()
    try { return await run() } finally {
      stage.stop(); sound.duck(true); mouse.release()
      this.mode = 'none'; ui.map(null); ui.hud.room(null)
    }
  }

  /** Every key comes here first. True when it was not for the game. */
  key(code: string, down: boolean): boolean {
    const { stage, ui } = this.d
    if (code === 'Tab' && !down) { ui.map(null); return false }
    if (!down) return false
    if (!stage.running) return false
    if (this.mode === 'show') { if (code === 'Space' || code === 'Escape' || code === 'Enter') { stage.abort(); return true } return false }
    if (this.mode === 'room') { const r = this.tuner?.key(code) ?? false; if (r === 'done') stage.abort(); return r !== false }
    if (this.mode === 'range') {
      const l = /^Digit[1-9]$/.test(code) ? this.d.lessons[Number(code[5]) - 1] : undefined
      if (l) { this.pickLesson = l; stage.abort() }
      return !!l || code === 'Tab'
    }
    if (this.mode !== 'set') return code === 'Tab'
    if (code === 'Tab') ui.map(this.book.map(this.playing?.skill))
    else if (code === 'BracketRight') this.nudge(1)
    else if (code === 'BracketLeft') this.nudge(-1)
    else if (code === 'KeyT' && !this.d.link.never) this.explain()
    else return false
    return true
  }
  /** Counts of a mouse move, for the check room. */
  moved(counts: number): void { this.tuner?.moved(counts) }

  private nudge(by: number, id = this.playing?.skill ?? this.pending?.skill): void {
    if (!id) return
    const was = this.planner.nudge[id] ?? 0, n = Math.max(-1, Math.min(1, was + by)), p = this.pending
    this.planner.nudge[id] = n
    // The tier of the set that waits was chosen before this.
    if (!this.playing && this.book.coaching && p?.skill === id && !p.review) this.pending = { ...p, tier: Math.max(1, Math.min(5, p.tier + n - was)) }
    const from = this.book.coaching ? 'from the next set on' : this.book.s.phase === 'final' ? 'after the final assessment' : 'once your levels are set'
    this.d.ui.toast(`${this.name(id)}: ${from}, ${n === 0 ? 'the tier your level asks for' : `one tier ${n > 0 ? 'harder' : 'easier'}`}.`)
  }
  private explain(id = this.playing?.skill ?? this.pending?.skill): void {
    const { link, ui } = this.d
    if (!id) return
    if (!this.book.coaching) { ui.toast('Not during an assessment.'); return }
    if (!link.on) { ui.toast('The tutor is off.'); return }
    this.book.cued(id); this.wrote = true
    link.tell(`The player pressed "just tell me" while playing ${id}. Tell them in at most two short sentences what to change. It is shown at the next break. ${id} now counts as cued.`)
    ui.toast('Asked the tutor. The answer comes at a break.')
  }

  // Sensitivity ----------------------------------------------------------------------------------------------------------

  private async tune(): Promise<void> {
    const { ui, stage, mouse } = this.d
    for (;;) {
      const r = await ui.sensitivity(this.saved.settings)
      this.saved.settings = r.settings; this.apply(); this.save()
      if (!r.room) { this.saved.tuned = true; this.save(); return }
      if (!(await mouse.lock())) { this.refused(); continue }
      try {
        await this.live('room', () => {
          this.tuner = new Tuner(this.saved.settings, stage.game, lines => ui.hud.room(lines), () => this.save())
          return checkRoom(stage)
        })
      } catch (e) { if (!(e instanceof Aborted)) throw e } finally { this.tuner = null }
    }
  }

  // Range and tutorials --------------------------------------------------------------------------------------------------

  private async range(): Promise<void> {
    const { ui, stage, mouse, lessons } = this.d
    const keys = [...lessons.map((l, i) => `${i + 1}: ${l.title} tutorial`), 'Esc: leave'].join('. ')
    for (;;) {
      if (!(await mouse.lock())) { this.refused(); await this.ready({ title: 'Range', brief: 'Bots to shoot, and they shoot back. No levels.', count: '' }) }
      let shown = ''
      const lines = (): void => {
        const now = [`${reading(stage.sim).toFixed(0)} m at the crosshair`, keys]
        if (now.join() !== shown) { shown = now.join(); ui.hud.room(now) }
      }
      try {
        await this.live('range', () => {
          const timer = setInterval(lines, 100)
          lines()
          return range(stage).finally(() => clearInterval(timer))
        })
      } catch (e) {
        const l = this.pickLesson
        this.pickLesson = null
        if (!(e instanceof Aborted) || !l) throw e
        this.to = 'range'
        await this.learn(l)
        this.to = 'home'
      }
    }
  }
  /** The tutorial on a skill, if the player has neither done it nor turned it down. */
  private lesson(id: SkillId): Lesson | undefined { return this.d.lessons.find(l => l.skill === id && !this.saved.lessons.includes(l.id)) }
  /** `straight`: the player has just asked for it on a card, so it starts without one. */
  private async learn(l: Lesson, straight = false): Promise<void> {
    const { stage, mouse, ui } = this.d
    this.mode = 'lesson'
    try {
      if (!(straight && await mouse.lock())) await this.ready({ title: l.title, brief: l.brief, count: 'Take as long as you like. It does not count towards a level.' })
      await this.live('lesson', () => l.run(stage), { lesson: true })
    } catch (e) {
      if (e instanceof Aborted) throw e
      console.error(e)
      ui.toast(`That tutorial stopped with an error: ${(e as Error).message}`)
      return
    } finally { this.mode = 'none' }
    if (!this.saved.lessons.includes(l.id)) this.saved.lessons.push(l.id)
    this.save()
    ui.toast(`${l.title}: done.`)
  }

  // Training -------------------------------------------------------------------------------------------------------------

  private async train(): Promise<void> {
    const { link, stage, sets, ui } = this.d
    if (!SKILL_IDS.some(id => sets[id])) { ui.toast('There are no sets in this build.'); return }
    this.named = null
    if (!this.opened) { this.opened = true; link.open(() => brief(this.book, stage.game, sets)) }
    for (;;) {
      if (this.book.s.phase === 'diagnostic') await this.diagnostic()
      else if (this.book.s.phase === 'final' && !this.book.finalLeft().length) await this.finish()
      else { await this.pause(); await this.round() }
    }
  }

  /** Null when the set itself broke: it does not count, and play goes on. `named`: the player has just pressed on to this set, so it starts without a card if he has read it. */
  private async play(def: SetDef, tier: number, count: string, named = false): Promise<SetResult | null> {
    const { stage, ui, mouse } = this.d, opening = this.book.s.phase === 'diagnostic', cue = this.book.coaching && this.cue?.skill === def.skill ? this.cue.text : null, card = `${stage.game.id} ${def.title} ${tier}`
    stage.cue(cue)
    if (!(named && !cue && this.known.has(card) && await mouse.lock())) await this.ready({
      title: def.title, brief: [def.brief, def.limit?.(tier, stage.game)].filter(Boolean).join(' '),
      count: cue ? `${count}. Tutor: ${cue}` : count,
    }, opening ? def.skill : undefined)
    this.known.add(card)
    if (cue) { this.cue = null; this.book.cued(def.skill) }
    this.playing = def
    try {
      return await this.live('set', async () => {
        const r = await def.run(stage, tier).catch((e: unknown) => this.cutShort(e))
        this.mode = 'over'; stage.sim.holdFire = Infinity
        await stage.wait(BEAT)
        return r
      }, opening ? { enough: FAILED } : {})
    } catch (e) {
      if (e instanceof Aborted) throw e
      console.error(e)
      ui.toast(`That set stopped with an error and does not count: ${(e as Error).message}`)
      return null
    } finally { this.playing = null }
  }

  /** The result of a set that ended after FAILED tries in a row. What it would have measured on the side stays unmeasured. */
  private cutShort(e: unknown): SetResult {
    if (!(e instanceof Enough)) throw e
    // Not "losses": someone can win every fight and still get a cross each time for how he won it.
    this.d.ui.toast(`${FAILED} failed tries in a row are enough to find your level.`)
    return { pass: false, score: `${e.won} of ${e.total}, cut short after ${e.done}`, share: e.won / e.total, layout: 'not known', facts: [`Every set of the diagnostic ends after ${FAILED} failed tries in a row.`, ...reasons(this.d.stage.whys)] }
  }

  /** Files a finished set with the tutor. `next` is what is already decided. */
  private tell(def: SetDef, tier: number, review: boolean, result: SetResult, changes: LevelChange[], from: number): void {
    const { planner, saved } = this
    this.d.link.tell(report({
      game: this.d.stage.game, def, tier, review, result, changes, moments: this.d.stage.moments.filter(m => Number(m.id.slice(1)) > from), past: saved.past,
      next: [...(this.pending ? [this.pending] : []), ...planner.queue], ask: planner.askBlocked(), cue: planner.cueBlocked(),
    }, this.book))
    saved.past = [...saved.past, { skill: def.skill, tier, pass: result.pass, score: result.score }].slice(-PAST_KEPT)
  }
  private newest(): number { return Number(this.d.stage.moments.at(-1)?.id.slice(1) ?? 0) }

  private async diagnostic(): Promise<void> {
    const { sets } = this.d, { saved } = this, broken = new Set<SkillId>()
    const left = (): SkillId[] => probesLeft(saved.probes, sets).filter(id => !broken.has(id))
    for (let id = left()[0]; id; id = left()[0]) {
      const def = sets[id]!, from = this.newest(), n = saved.probes.length + 1
      const say = n === 1 ? `These sets are hard on purpose, to find your level. Losing most fights is normal, and ${FAILED} failed tries in a row end a set.` : 'Your levels come after the last one'
      const r = await this.play(def, DIAGNOSTIC_TIER, `Set ${n} of ${n - 1 + left().length}. ${say}`)
      if (!r) { broken.add(id); continue }
      saved.probes.push({ skill: id, share: r.share, also: r.also ?? {} })
      // Whoever has played the set without its tutorial has turned that down. Start alone does not say so: any click on the card is a Start.
      const l = this.lesson(id)
      if (l) saved.lessons.push(l.id)
      this.tell(def, DIAGNOSTIC_TIER, false, r, [], from)
      this.save()
    }
    this.book.place(measured(saved.probes))
    this.book.endDiagnostic()
    saved.probes = []; this.pending = this.next(); this.save()
    this.d.link.tell(`The diagnostic is over. Levels:\n${this.book.map()}\nNext: ${this.pending.skill} tier ${this.pending.tier}.`)
    if (await this.result({
      title: 'Your levels', score: `${this.book.percent}%`, pass: null, changes: [], map: this.book.map(this.pending.skill), next: this.upNext(),
      facts: [`Each skill goes from 0 to 5.${this.d.link.never ? ' The last level needs the Claude tutor, so here 4 is the highest.' : ''} A question mark means: not measured yet. The first set of that skill finds your level.`, 'A level goes up after two passes one tier above it, on different maps.'],
    }) === 'chat') await this.chat()
  }

  /** train() has made sure that there is at least one set. */
  private next(): PlannedSet { return pickNext(this.planner, this.book, this.d.sets, this.d.now())! }
  /** The set that waits, for the button that starts it. */
  private upNext(): string { const p = this.pending ??= this.next(); return `${this.name(p.skill)}, tier ${p.tier}` }

  private async round(): Promise<void> {
    const { sets, sound } = this.d, p = this.pending ??= this.next(), def = sets[p.skill]!, from = this.newest(), final = this.book.s.phase === 'final'
    await this.primer(p.skill)
    const r = await this.play(def, p.tier, final ? `Final assessment, ${this.book.finalLeft().length} to go` : `Set ${this.book.s.sets + 1}, tier ${p.tier}`, this.named === p)
    this.pending = this.named = null
    if (!r) return
    const changes = this.book.record([{ skill: p.skill, tier: p.tier, layout: r.layout, pass: r.pass, share: r.share, review: p.review }], this.d.now())
    const over = final && !this.book.finalLeft().length
    if (!over) this.pending = this.next()
    this.tell(def, p.tier, p.review, r, changes, from)
    this.save()
    sound.ui(!r.pass ? 'bad' : changes.length ? 'level' : 'good')
    const did = await this.result({
      title: def.title, score: r.score, pass: r.pass, facts: reasons(this.d.stage.whys), changes, map: changes.length ? this.book.map(p.skill) : null,
      next: over ? this.d.finalRound?.title ?? 'the result' : final ? `${this.upNext()}, ${this.book.finalLeft().length} to go` : this.upNext(), again: !final,
    })
    if (did === 'chat') { await this.chat(p.skill); return }
    if (did === 'again') {
      if (this.pending && !this.pending.review) this.planner.back(this.pending)
      this.pending = { skill: p.skill, tier: p.tier, review: false, by: 'planner' }
    }
    this.named = this.pending
  }

  /** The tutorial for a weak skill, offered once, before its set comes up. */
  private async primer(id: SkillId): Promise<void> {
    const l = this.lesson(id)
    if (!l || !this.book.coaching || this.book.level(id) >= 3) return
    this.saved.lessons.push(l.id); this.save()
    if (await this.offer(`${l.title} tutorial`, `${l.brief} It is also on the range.`)) await this.learn(l, true)
  }

  /** What waited for a break, at most one thing that takes thought. */
  private async pause(): Promise<void> {
    const { ui, stage, link, sets } = this.d
    for (let r = this.replies.shift(); r; r = this.replies.shift()) await ui.reply(r)
    const shown = this.shows.shift()
    if (shown) { await this.showRookie(shown); return }
    if (this.advice && this.book.s.sets > this.saved.taughtAt) { this.advice = null; ui.toast('The tutor did not use your advice. It is offered again later.') }
    if (!this.book.coaching) return
    const q = this.question
    if (q) {
      this.question = this.named = null
      stage.replay(q.moment, q.view)
      const a = await ui.question({ text: q.text })
      stage.replay(null)
      link.tell(a === null ? `Skipped the question about ${q.moment.id}.` : `Answer to "${q.text}" (${q.moment.id}, ${q.skill}): ${a}`)
      return
    }
    if (this.book.readyForFinal() && this.book.s.sets - this.finalAt >= FINAL_GAP) {
      this.finalAt = this.book.s.sets
      const long = this.d.finalRound ? ', then one long round' : ''
      if (await this.offer('Final assessment', `Every skill is at ${TARGET} or above. One set per skill in random order${long}. ${link.never ? 'Each' : 'No cues and no questions, and each'} set is played once.`)) {
        this.book.startFinal(); this.pending = null; this.save()
        return
      }
    }
    const id = link.on ? teachable(this.book, sets, this.saved.taughtAt) : null
    if (id) await this.teach(id)
  }

  /** After the last set of the final assessment: the long round, then the verdict. */
  private async finish(): Promise<void> {
    const { finalRound, link, sets, sound } = this.d
    let last: SetResult | null = null
    if (finalRound) {
      const from = this.newest()
      last = await this.play(finalRound, TARGET, 'Final assessment, last round')
      if (last) this.tell(finalRound, TARGET, false, last, [], from)
    }
    const ok = last?.pass ?? true
    const { final } = this.book.s, played = SKILL_IDS.filter(id => sets[id]), passed = played.filter(id => final[id]).length, weak = weakest(this.book, sets)
    const all = this.book.finishFinal(ok)
    this.pending = this.next(); this.save()
    link.tell(`Final assessment: ${passed} of ${played.length} sets passed${finalRound ? `, long round ${ok ? 'passed' : 'failed'}` : ''}. ${all ? 'The course is complete.' : 'Back to training.'} Weakest: ${weak.join(', ')}.\n${this.book.map()}`)
    // Its checks are silent, so this is where the player learns what was missed.
    if (last) {
      sound.ui(ok ? 'good' : 'bad')
      if (await this.result({ title: finalRound!.title, score: last.score, pass: ok, facts: last.say ?? [], changes: [], map: null, next: 'the final result' }) === 'chat') await this.chat()
    }
    sound.ui(all ? 'level' : 'bad')
    const did = await this.result({
      title: 'Final assessment', score: `${passed} of ${played.length}`, pass: all, changes: [], map: this.book.map(), next: this.upNext(),
      facts: [...(finalRound ? [`${finalRound.title}: ${ok ? 'passed' : 'not passed'}.`] : []), 'Weakest skills:', ...weak.map(id => {
        const s = this.book.s.skills[id]
        return `${SKILLS[id].name}: level ${this.book.level(id)}${s.misses ? `, ${s.misses} failed in a row` : ''}${s.misconceptions.length ? `. Noted: ${s.misconceptions.join('; ')}` : ''}`
      })],
    })
    if (did === 'chat') await this.chat()
  }

  // Tutor ----------------------------------------------------------------------------------------------------------------

  /** `about` is the skill whose result was on the screen. */
  private async chat(about?: SkillId): Promise<void> {
    const { ui, link } = this.d
    const text = await ui.write({ title: link.on ? 'Write to the tutor. It is Claude, an AI.' : 'The tutor is off. Commands still work.', placeholder: 'Or: harder, easier, just tell me, show progress, save state, resume from' })
    if (!text) return
    const c = command(text)
    if (c?.do === 'harder' || c?.do === 'easier') this.nudge(c.do === 'harder' ? 1 : -1, about)
    else if (c?.do === 'explain') this.explain(about)
    else if (c?.do === 'map') await ui.reply(this.book.map())
    else if (c?.do === 'save') await ui.reply(this.book.save())
    else if (c?.do === 'load') { if (this.load(c.text)) { this.to = 'train'; throw new Aborted() } }
    else if (!link.on) ui.toast('The tutor is off, so nobody read that.')
    else { this.wrote = true; link.tell(`The player writes: ${text.slice(0, MESSAGE_MAX)}`); ui.toast('Sent. The answer comes at a break.') }
  }

  /** The rookie plays on screen until the cap, or until the player has seen enough. */
  private async watch(def: SetDef, orders: Orders, cap: { reps?: number; sec: number }): Promise<void> {
    const { stage, ui } = this.d
    ui.hud.cue('The rookie is playing. Space: skip')
    try { await this.live('show', () => def.run(stage, ROOKIE_TIER), { pilot: def.pilot(orders, stage, ROOKIE_TIER), cap }) } catch (e) { if (!(e instanceof Aborted)) throw e }
  }
  private async teach(id: SkillId): Promise<void> {
    const def = this.d.sets[id]!
    this.saved.taughtAt = this.book.s.sets; this.save()
    if (!(await this.offer('Coach a rookie', `${SKILLS[id].name} is at level ${this.book.level(id)}. Level 5 also needs this: watch a rookie play ${def.title} for 12 seconds, then give one line of advice. They do exactly what you say.`))) return
    await this.watch(def, def.rookie, { sec: 12 })
    const text = await this.d.ui.write({ title: 'What should the rookie do differently?', placeholder: 'One line of advice' })
    if (!text) return
    this.advice = id
    this.d.link.tell(adviceText(def, SKILLS[id].name, text))
  }
  private async showRookie(s: Shown): Promise<void> {
    await this.watch(s.def, s.orders, { reps: 3, sec: 25 })
    if (s.changes.length) this.d.sound.ui('level')
    const did = await this.result({
      title: 'The rookie, on your advice', score: `${s.passed} of ${GAMES}`, pass: s.passed >= 2, changes: s.changes, map: s.changes.length ? this.book.map(s.def.skill) : null,
      facts: [`They played ${s.def.title} ${GAMES} times at tier ${ROOKIE_TIER}.`, ...Object.entries(s.orders).map(([k, v]) => `${s.def.orders[k].about} ${v}`)], next: this.upNext(),
    })
    if (did === 'chat') await this.chat(s.def.skill)
  }

  /** Claude's tools. A refusal is an Error whose message Claude reads. */
  async call(c: ToolCall): Promise<string> {
    if (!Object.hasOwn(SKILLS, c.skill)) throw new Error(`Unknown skill "${c.skill}".`)
    const { sets, stage } = this.d, def = sets[c.skill], refuse = (why: string | null): void => { if (why) throw new Error(why) }
    switch (c.name) {
      case 'plan_next': {
        if (!def) throw new Error(`There is no set for ${c.skill} yet. Sets exist for: ${SKILL_IDS.filter(id => sets[id]).join(', ')}.`)
        const q = this.planner.request(c.skill, c.tier, c.sets)
        return `Planned: ${q.length} of ${c.skill} at tier ${q[0].tier}${this.pending ? `, after ${this.pending.skill}, which is already on` : ''}. For its next level: ${this.book.missing(c.skill)}.`
      }
      case 'cue':
        refuse(this.planner.cueBlocked()); refuse(cueFault(c.text))
        if (!def) throw new Error(`There is no set for ${c.skill} yet.`)
        this.cue = { skill: c.skill, text: c.text.trim() }; this.planner.cued()
        return `It is shown before the next ${c.skill} set. The next pass on ${c.skill} counts as prompted.`
      case 'ask': {
        refuse(this.planner.askBlocked()); refuse(askFault(c.question, c.moment, stage.moments))
        this.question = { skill: c.skill, moment: stage.moments.find(m => m.id === c.moment)!, view: c.view, text: c.question.trim() }
        this.planner.asked()
        return 'Queued. The answer will come as a message.'
      }
      case 'note':
        this.book.note(c.skill, c.misconception); this.save()
        return 'Noted.'
      case 'coach_rookie': {
        if (!def || this.advice !== c.skill) throw new Error(`No advice from the player on ${c.skill} is waiting. The game offers the teach-back by itself.`)
        const orders = fillOrders(def, c.orders), book = this.book
        this.advice = null
        const games = await rookieGames(def, stage.game.id, orders, this.d.rng.int(1, 1e9)), passed = games.filter(g => g.pass).length, ok = passed >= 2
        if (book !== this.book) throw new Error('The player loaded another save. This one no longer counts.')
        const changes = book.teachback(c.skill, ok)
        this.shows.push({ def, orders, passed, changes }); this.save()
        return `The rookie passed ${passed} of ${GAMES} games at tier ${ROOKIE_TIER} (${games.map(g => g.score).join(', ')}) with ${JSON.stringify(orders)}. ${ok ? 'The teach-back counts.' : 'It does not count. It is offered again later.'} The player sees it at the next break.`
      }
    }
  }
}

