import type { Mesh } from 'three'
import { PerspectiveCamera, Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Hud, LinkApi, ResultView, Settings, SoundApi, ViewApi } from '../src/app/contracts'
import { Course } from '../src/app/course'
import { held, Input, refusal } from '../src/app/input'
import { brief, report, REPORT_MAX } from '../src/app/report'
import type { Deps, Screens } from '../src/app/session'
import { DIAGNOSTIC, DIAGNOSTIC_TIER, measured, pickNext, probesLeft, Session, teachable, weakest } from '../src/app/session'
import { BrowserStage, Enough, recap } from '../src/app/stage'
import type { Saved } from '../src/app/store'
import { fresh, read } from '../src/app/store'
import { askFault, command, cueFault, fillOrders } from '../src/app/tutor'
import { fromSwipe, Tuner } from '../src/app/tune'
import { PROFILES } from '../src/core/profile'
import { Rng } from '../src/core/rng'
import { Sim } from '../src/core/sim'
import { v3 } from '../src/core/vec'
import { strafe } from '../src/lessons/strafe'
import { Viewmodel } from '../src/render/gun'
import { Gradebook } from '../src/shared/gradebook'
import { Planner } from '../src/shared/planner'
import { reasons } from '../src/shared/reasons'
import type { SkillId } from '../src/shared/skills'
import { SKILL_IDS } from '../src/shared/skills'
import { SETS } from '../src/skills'
import { stop } from '../src/skills/stop'
import { HeadlessStage } from '../src/stage/headless'
import type { Moment, SetDef, Stage } from '../src/stage/types'
import { Aborted } from '../src/stage/types'
import { pointers } from '../src/ui/arrows'

const nothing = (): void => {}
const view: ViewApi = { setProfile: nothing, setWorld: nothing, draw: nothing, drawMoment: nothing, event: nothing, bomb: nothing, resize: nothing }
const sound: SoundApi = { unlock: nothing, setVolume: nothing, setProfile: nothing, event: nothing, update: nothing, duck: nothing, ui: nothing }
const hud = (log: string[] = []): Hud & { room(l: string[] | null): void } => ({
  set: nothing, progress: nothing, cue: t => { if (t) log.push(`cue ${t}`) }, tutor: nothing, hurt: nothing, hitmarker: nothing, recap: t => { if (t) log.push(`recap ${t}`) }, crosshair: nothing, room: nothing,
})
const newStage = (seed = 1, log?: string[], v: ViewApi = view): BrowserStage => new BrowserStage(v, sound, hud(log), 'cs2', seed)
const turn = (): Promise<void> => new Promise(r => setTimeout(r, 0))

/** A set that lasts half a second and passes when told to. */
const quick = (skill: SkillId, pass: () => boolean = () => true, also: Partial<Record<SkillId, number>> = {}): SetDef => {
  let n = 0
  return {
    ...stop, skill, title: `T-${skill}`, brief: 'Do it.', limit: undefined,
    async run(s) { s.load([], v3(), 0); await s.wait(0.3); s.moment('Rep 1', 'He was 3 m away.'); await s.wait(0.2); const ok = pass(); return { pass: ok, score: ok ? '9 of 10' : '1 of 10', share: ok ? 0.9 : 0.1, layout: `L${n++ % 3}`, facts: ['One fact.'], also } },
  }
}
const all = (pass?: (id: SkillId) => boolean): Partial<Record<SkillId, SetDef>> => Object.fromEntries(SKILL_IDS.map(id => [id, quick(id, () => pass?.(id) ?? true)]))

interface Rig { s: Session; log: string[]; told: string[]; stage: BrowserStage; link: LinkApi; saved: Saved; on: Partial<Screens>; results: ResultView[]; until(done: () => boolean, frames?: number): Promise<void> }
/** The whole session with nobody at the screen: every card is clicked through at once unless `on` says otherwise. */
function rig(o: { sets?: Deps['sets']; saved?: Partial<Saved>; finalRound?: SetDef; on?: Partial<Screens>; linkOn?: boolean; never?: boolean; saves?: boolean; lessons?: Deps['lessons'] } = {}): Rig {
  const log: string[] = [], told: string[] = [], results: ResultView[] = [], on = o.on ?? {}, saved: Saved = { ...fresh(), tuned: true, lessons: ['strafe', 'flash'], ...o.saved }
  const h = hud(log), stage = new BrowserStage(view, sound, h, 'cs2', 7)
  const base: Screens = {
    hud: h, welcome: async () => 'train', settings: async (s: Settings) => s, sensitivity: async settings => ({ settings, room: false }),
    ready: async () => true, result: async () => 'next', question: async () => null, write: async () => null, reply: async () => {},
    pause: async () => ({ do: 'resume' }), map: nothing, toast: t => log.push(`toast ${t}`),
  }
  const ui = new Proxy(base, { get: (t, k: keyof Screens) => {
    if (k === 'hud') return h
    const f = (on[k] ?? t[k]) as (...a: unknown[]) => unknown
    return (...a: unknown[]) => {
      if (k === 'ready') log.push(`ready ${(a[0] as { title: string }).title} | ${(a[0] as { count: string }).count}`)
      if (k === 'result') { results.push(a[0] as ResultView); log.push(`result ${(a[0] as ResultView).title}`) }
      if (k === 'reply') log.push(`reply ${a[0] as string}`)
      if (k === 'pause') log.push(`pause ${(a[0] as { detail: string }).detail}`)
      if (k === 'write') log.push(`write ${(a[0] as { title: string }).title}`)
      return f(...a)
    }
  } })
  const link: LinkApi = { on: o.linkOn ?? true, never: o.never, open: b => told.push(typeof b === 'string' ? b : b()), close: () => told.push('closed'), tell: t => told.push(t), onCall: async () => '', onState: nothing, onSay: nothing }
  let now = 0
  const s = new Session({ ui, stage, sound, link, mouse: { locked: true, lock: async () => true, release: nothing }, store: { load: () => saved, save: () => o.saves ?? true }, sets: o.sets ?? all(), finalRound: o.finalRound ?? null, lessons: o.lessons ?? [], rng: new Rng(3), now: () => (now += 1000) })
  void s.run()
  return { s, log, told, stage, link, saved, on, results, async until(done, frames = 4000) { for (let i = 0; i < frames; i++) { if (done()) return; await stage.frame(0.1); await turn() } throw new Error(`never happened. ${log.slice(-6).join(' / ')}`) } }
}
const at = (level: number, over: Partial<Record<SkillId, number>> = {}): string => {
  const b = new Gradebook(); b.s.phase = 'training'
  for (const id of SKILL_IDS) b.s.skills[id].level = over[id] ?? level
  return b.save()
}

describe('stage', () => {
  it('plays a set exactly as the headless one does, at any frame rate', async () => {
    const h = new HeadlessStage('cs2', 5)
    h.sim.pilot = stop.pilot(stop.best(2, h.game), h, 2)
    const want = await stop.run(h, 2)
    const jagged = new Rng(9)
    for (const dt of [() => 1 / 144, () => 1 / 60, () => 0.1, () => (jagged.chance(0.1) ? 0.1 : 1 / 60)]) {
      const s = newStage(5)
      s.start(); s.sim.pilot = stop.pilot(stop.best(2, s.game), s, 2)
      let got: unknown = null
      void stop.run(s, 2).then(r => { got = r; s.stop() })
      while (!got) await s.frame(dt())
      expect(got).toEqual(want)
      expect(s.moments.map(m => m.truth)).toEqual(h.moments.map(m => m.truth))
    }
  })
  it('takes the dead away in the same frame the set does, even in a stutter', async () => {
    let drawn = -1
    const s = newStage(1, [], { ...view, draw: sim => { drawn = sim.actors.length } })
    s.start()
    void (async () => { s.load([], v3(), 0); for (;;) { const a = s.sim.spawn({ pos: v3(0, 0, -5) }); await s.wait(0.02); s.sim.kill(a); await s.wait(0.02); s.sim.remove(a); await s.wait(0.02); await s.until(() => s.sim.time > 0.09, 1); await s.wait(9) } })().catch(nothing)
    await s.frame(0.1)
    expect(drawn).toBe(0)
  })
  it('holds still while paused, and nobody shoots just after', async () => {
    const s = newStage()
    s.start(); void s.wait(5).catch(nothing)
    await s.frame(0.1); s.paused = true
    const t = s.sim.time
    await s.frame(0.1); expect(s.sim.time).toBe(t)
    s.resume(); expect(s.sim.holdFire).toBeCloseTo(t + 0.3)
    await s.frame(0.1); expect(s.sim.time).toBeGreaterThan(t)
  })
  it('lets the last one fall after a set, and holds the picture only in a pause', async () => {
    let dt = -1
    const s = newStage(1, [], { ...view, draw: (_, d) => { dt = d } })
    s.start(); void s.wait(5).catch(nothing); s.paused = true
    await s.frame(0.02); expect(dt).toBe(0)
    s.abort(); s.stop(); await s.frame(0.02); expect(dt).toBe(0.02)
  })
  it('who leaves while blind can read the card that follows', () => {
    const s = newStage()
    s.start(); s.sim.player.blind = { t: 0, hold: 9, end: 10 }; expect(s.sim.blind).toBe(1)
    s.paused = true; expect(s.sim.blind).toBe(1); s.abort(); s.stop(); expect(s.sim.blind).toBe(0)
  })
  it('never catches up by more than 0.1 s', async () => {
    const s = newStage()
    s.start(); void s.wait(5).catch(nothing); await s.frame(3)
    expect(s.sim.time).toBeLessThanOrEqual(0.1)
  })
  it('leaving rejects with Aborted, also for whatever is asked next', async () => {
    const s = newStage()
    s.start(); const w = s.wait(5); s.abort()
    await expect(w).rejects.toBeInstanceOf(Aborted); await expect(s.wait(1)).rejects.toBeInstanceOf(Aborted)
  })
  it('every set of the opening can end at the sixth failed try in a row', async () => {
    for (const id of DIAGNOSTIC) {
      const s = newStage(11)
      let end: unknown = null
      // Nobody is at the controls.
      s.start({ enough: 6 }); void SETS[id]!.run(s, DIAGNOSTIC_TIER).then(r => { end = r }, e => { end = e })
      while (!end) await s.frame(0.1)
      expect(end, id).toBeInstanceOf(Enough); expect(end, id).toMatchObject({ won: 0, done: 6 })
    }
  })
  it('an error in a set reaches the set', async () => {
    const s = newStage()
    s.start(); let n = 0
    const w = s.until(() => { if (n++ > 2) throw new Error('boom'); return false }, 5)
    w.catch(nothing); await s.frame(0.1)
    await expect(w).rejects.toThrow('boom')
  })
  it('keeps six moments with ids that never repeat', () => {
    const s = newStage()
    for (let i = 0; i < 9; i++) s.moment('a', 'b')
    expect(s.moments.map(m => m.id)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8', 'm9'])
  })
  it('keeps the line up while the rookie plays, and takes a cue away after 8 s', async () => {
    const left = async (o: Parameters<BrowserStage['start']>[0]): Promise<boolean> => {
      let up = true
      const s = new BrowserStage(view, sound, { ...hud(), cue: t => { up = t !== null } }, 'cs2', 1)
      s.start(o); void s.wait(20).catch(nothing)
      for (let i = 0; i < 90; i++) await s.frame(0.1)
      return up
    }
    expect(await left({ cap: { sec: 12 } })).toBe(true); expect(await left({})).toBe(false)
  })
  it('keeps why each rep was a cross, and takes the line about a death away with the next rep', () => {
    const log: (string | null)[] = [], s = new BrowserStage(view, sound, { ...hud(), recap: t => { log.push(t) } }, 'cs2', 1)
    s.start(); s.load([], v3(), 0)
    s.progress(1, 4, false, 'Too slow'); s.progress(1, 4, true, 'Won, but too slow'); s.progress(2, 4, false, 'Too far')
    expect([...s.whys]).toEqual(['', 'Too far'])
    const him = s.sim.spawn({ pos: v3(0, 0, -5) })
    log.length = 0
    s.sim.emit({ type: 'hit', by: him.id, who: 0, zone: 'head', killed: true, pos: v3(), dmg: 100 } as never)
    expect(log[0]).toContain('not shoot at him'); s.progress(3, 4, false, 'He killed you'); expect(log).toHaveLength(1)
    s.progress(4, 4, true); expect(log.at(-1)).toBeNull()
    s.start(); expect(s.whys).toEqual([])
  })
  it('says how a duel was lost', () => {
    const rec = { sawPlayerT: 10, seenT: 10.4, firstShotAtHimT: 11 } as Parameters<typeof recap>[0], shot = { t: 11, speedFrac: 0.62 } as Parameters<typeof recap>[1]
    expect(recap(rec, shot, 10.9)).toBe('He could see you 0.40 s before you could see him. Your first shot came 0.60 s after you saw him, at 62% of run speed. He hit you 0.90 s after he saw you.')
    expect(recap({ ...rec, seenT: null }, undefined, 10.9)).toContain('not looking')
    expect(recap({ ...rec, seenT: null }, undefined, 10.9, true)).toBe('You were blind when he killed you. You did not shoot at him. He hit you 0.90 s after he saw you.')
  })
})

describe('on the screen', () => {
  it('no muzzle flash before the first shot, not even when time starts by going back', () => {
    const gun = new Viewmodel(), { flash } = gun as unknown as { flash: Mesh }, sim = new Sim(PROFILES.cs2), pose = (dt: number): boolean => { gun.pose(sim, PROFILES.cs2, dt, new PerspectiveCamera(), new Vector3(0, 1, 0)); return flash.visible }
    expect(pose(-0.02)).toBe(false); expect(pose(0.01)).toBe(false)
    gun.shot(); expect(pose(0.01)).toBe(true); expect(pose(0.05)).toBe(false)
  })
  it('groups the reasons for the crosses, whatever numbers are in them', () => {
    expect(reasons(['', 'You shot while running', 'You were 7.2 m away', '', 'You were 8 m away', 'You were 6.5 m away', 'He killed you', 'You shot while running'])).toEqual(['3 times, for example: You were 6.5 m away.', '2 times: You shot while running.'])
    expect(reasons(['He killed you'])).toEqual(['Once: He killed you.']); expect(reasons(['', ''])).toEqual([])
  })
  it('points at the nearest place still to check, and never puts two arrows on top of each other', () => {
    // Degrees to the right of where the player looks, and metres.
    const spot = (state: 'open' | 'sees' | 'seen', deg: number, far: number) => ({ state, at: v3(Math.sin(deg * Math.PI / 180) * far, 0, -Math.cos(deg * Math.PI / 180) * far) })
    const deg = (list: ReturnType<typeof spot>[]): string[] => pointers(list, v3(), 0).map(p => `${p.state} ${Math.round(p.a * 180 / Math.PI)}`)
    expect(deg([spot('open', 60, 9), spot('open', 75, 4), spot('open', -90, 6), spot('seen', 180, 2)])).toEqual(['open 75'])
    expect(deg([spot('open', 60, 9), spot('open', 10, 9)])).toEqual([])
    expect(deg([spot('sees', 60, 9), spot('sees', 70, 4), spot('sees', 85, 4), spot('sees', -170, 4), spot('sees', 175, 4), spot('open', 95, 1)])).toEqual(['sees 60', 'sees 85', 'sees -170'])
  })
})

describe('input', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('opposite keys cancel', () => {
    expect(held(new Set(['KeyA', 'KeyD', 'KeyW']))).toMatchObject({ side: 0, fwd: 1 })
    expect(held(new Set(['KeyD', 'ShiftLeft', 'KeyC']))).toMatchObject({ side: 1, walk: true, crouch: true, jump: false })
  })
  it('a key held since before the set counts from its first frame, and one released in a pause does not come back', () => {
    const page = new EventTarget(), canvas = {} as HTMLElement, doc = Object.assign(new EventTarget(), { pointerLockElement: null as HTMLElement | null })
    vi.stubGlobal('addEventListener', page.addEventListener.bind(page)); vi.stubGlobal('document', doc)
    const send = (at: EventTarget, type: string, more = {}): void => { at.dispatchEvent(Object.assign(new Event(type), more)) }
    const lock = (on: boolean): void => { doc.pointerLockElement = on ? canvas : null; send(doc, 'pointerlockchange') }
    const s = newStage(), input = new Input(canvas, s, { sens: () => 1, key: () => false, lost: () => { s.paused = true }, toast: nothing })
    const now = (): number[] => { input.steer(); return [s.sim.input.fwd, s.sim.input.side] }
    send(page, 'keydown', { code: 'KeyW' }); expect(s.sim.input.fwd).toBe(0)
    lock(true); s.start(); expect(now()).toEqual([1, 0])
    lock(false); expect(s.sim.input.fwd).toBe(0)
    send(page, 'keyup', { code: 'KeyW' }); send(page, 'keydown', { code: 'KeyD' }); expect(now()).toEqual([0, 0])
    lock(true); s.resume(); expect(now()).toEqual([0, 1])
    // Another window may keep the release to itself.
    send(page, 'blur'); expect(now()).toEqual([0, 0])
    send(page, 'keydown', { code: 'KeyC', metaKey: true }); input.steer(); expect(s.sim.input.crouch).toBe(false)
  })
  it('reads a refused lock by name', () => { expect([refusal('NotSupportedError'), refusal('SecurityError'), refusal('NotAllowedError'), refusal('WrongDocumentError')]).toEqual(['no raw input', 'wait', 'wait', 'give up']) })
  it('sets the sensitivity from a full turn', () => {
    expect(fromSwipe(-6000, PROFILES.cs2)).toBe(2.727); expect(fromSwipe(299, PROFILES.cs2)).toBeNull()
    const s = fresh().settings, lines: string[][] = [], t = new Tuner(s, PROFILES.cs2, l => lines.push(l), nothing)
    t.key('KeyF'); t.moved(6000); t.key('KeyF')
    expect(s.sens).toBe(2.727); t.moved(6000)
    expect(lines.at(-1)![1]).toBe('Turned 360° right')
    expect(t.key('KeyQ')).toBe(false); expect(t.key('Enter')).toBe('done')
  })
})

describe('store', () => {
  it('survives anything in storage', () => {
    for (const t of [null, '', '{', 'null', '[]', '{"settings":{"game":"x","sens":-1},"past":3}']) { const s = read(t); expect(s.settings.game).toBe('cs2'); expect(s.settings.sens).toBeGreaterThan(0); expect(s.past).toEqual([]) }
    // Values that would leave the page blank or stop it later: a volume in words, a game by the name of a built-in, empty entries.
    expect(read('{"settings":{"volume":"high","game":"toString"}}').settings).toMatchObject({ volume: 0.7, game: 'cs2' })
    expect(read('{"probes":[null,{"skill":"stop","share":0.5},{"skill":"x","share":1}],"past":[null]}')).toMatchObject({ probes: [{ skill: 'stop', share: 0.5, also: {} }], past: [] })
    expect(read('{"settings":{"sens":2,"crosshair":{"dot":true}},"tuned":true}').settings).toMatchObject({ sens: 2, volume: 0.7, crosshair: { dot: true, size: 5 } })
  })
})

describe('tutor calls', () => {
  const m = [{ id: 'm3' } as Moment]
  it('checks cues and questions', () => {
    expect(cueFault('Stop before you shoot.')).toBeNull(); expect(cueFault('x'.repeat(141))).toContain('140'); expect(cueFault('Why?')).toContain('ask')
    expect(askFault('Where was he?', 'm3', m)).toBeNull(); expect(askFault('Where was he?', 'm9', m)).toContain('m3')
    expect(askFault('Where? Why?', 'm3', m)).toContain('One'); expect(askFault('Where? Think.', 'm3', m)).toContain('End'); expect(askFault(`${'x'.repeat(200)}?`, 'm3', m)).toContain('200')
  })
  it('checks the rookie\'s orders and fills in the rest', () => {
    expect(fillOrders(stop, { stop: 'opposite key' })).toEqual({ ...stop.rookie, stop: 'opposite key' })
    expect(() => fillOrders(stop, { stop: 'teleport' })).toThrow('opposite key'); expect(() => fillOrders(stop, { toString: 'x' })).toThrow('no order')
    const n = { ...stop, orders: { far: { about: '', min: 1, max: 5 } }, rookie: { far: 1 } }
    expect(fillOrders(n, { far: 5 })).toEqual({ far: 5 }); expect(() => fillOrders(n, { far: 6 })).toThrow('1 to 5'); expect(() => fillOrders(n, { far: NaN })).toThrow()
  })
  it('knows the typed commands', () => {
    expect(command('Harder!')).toEqual({ do: 'harder' }); expect(command('resume from: state:abc')).toMatchObject({ do: 'load' }); expect(command('why is it harder')).toBeNull(); expect(command('constructor')).toBeNull()
  })
})

describe('report', () => {
  const book = new Gradebook(); book.s.phase = 'training'
  const base = { game: PROFILES.val, def: stop, tier: 2, review: false, changes: [], past: [{ skill: 'stop' as const, tier: 2, pass: false, score: '9 of 20' }], next: [{ skill: 'peek' as const, tier: 1, review: false, by: 'planner' as const }], ask: 'Too soon.', cue: null,
    result: { pass: true, score: '15 of 20', share: 0.75, layout: 'yard', facts: ['Died twice.'], also: { first: 0.5 } }, moments: [{ id: 'm1', label: 'Crossing 3', truth: 'Shot at 60%.' } as Moment] }
  it('has everything Claude needs', () => {
    const t = report(base, book)
    expect(t.split('\n')[0]).toContain('Valorant')
    for (const s of ['stop', 'tier 2', 'yard', 'PASS', '15 of 20', 'Died twice.', 'first 50%', 'm1', 'Crossing 3', 'Shot at 60%.', 'Level ?/5', 'one set, which measures it', 'Misses in a row: 0', '9 of 20', 'peek tier 1', 'Cue: allowed', 'Question: Too soon.']) expect(t).toContain(s)
  })
  it('stays short whatever happens, and keeps the fixed lines', () => {
    const t = report({ ...base, result: { ...base.result, facts: Array(20).fill('A long fact about what happened in this set.') as string[] }, moments: Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, label: 'L'.repeat(60), truth: 'T'.repeat(900) }) as Moment) }, book)
    expect(t.length).toBeLessThanOrEqual(REPORT_MAX); expect(t).toContain('Question: Too soon.'); expect(t).toContain('m5')
  })
  it('opens with the map, the phase and the sets', () => {
    book.note('stop', 'thinks running shots are fine')
    const t = brief(book, PROFILES.val, { stop })
    for (const s of ['Valorant', 'Phase: training', 'overall', 'thinks running', 'Crossing', stop.about]) expect(t).toContain(s)
    expect(t).toMatch(/do not plan: placement/)
  })
})

describe('decisions', () => {
  it('places levels from shares and from what else a set measured', () => {
    expect(measured([{ skill: 'stop', share: 0.9, also: { first: 0.4 } }, { skill: 'spray', share: 0.2, also: { first: 0.8, stop: NaN } }])).toEqual({ stop: 0.9, spray: 0.2, first: expect.closeTo(0.6) as number })
    expect(probesLeft([{ skill: 'stop', share: 1, also: {} }], { stop, clear: stop, clutch: stop })).toEqual(['clear', 'clutch'])
  })
  it('plans around skills without a set', () => {
    const sets = { stop: quick('stop') }, b = new Course(Gradebook.load(at(1)).s, id => id in sets), p = new Planner(b, new Rng(1))
    for (let i = 0; i < 20; i++) expect(pickNext(p, b, sets, i)!.skill).toBe('stop')
    expect(pickNext(p, b, {}, 0)).toBeNull()
  })
  it('a skill without a set does not hold up the final assessment', () => {
    const b = new Course(Gradebook.load(at(0, { stop: 4 })).s, id => id === 'stop')
    expect(b.readyForFinal()).toBe(true); b.startFinal(); expect(b.finalLeft()).toEqual(['stop'])
    b.record([{ skill: 'stop', tier: 4, layout: 'a', pass: true, share: 1 }], 0); expect(b.finishFinal(true)).toBe(true)
  })
  it('an older save goes back to training for a set that has been added since', () => {
    const phase = (was: 'final' | 'done', over: Partial<Record<SkillId, number>>, final: Partial<Record<SkillId, boolean>>, has = (_: SkillId): boolean => true): string => new Course({ ...Gradebook.load(at(4, over)).s, phase: was, final }, has).s.phase
    const rest = Object.fromEntries(SKILL_IDS.filter(id => id !== 'flash').map(id => [id, true]))
    expect(phase('done', {}, rest)).toBe('done'); expect(phase('done', { flash: 0 }, rest)).toBe('training')
    expect(phase('final', { flash: 0 }, { stop: true })).toBe('training')
    // A set that was failed in the assessment itself has lost its level, and the assessment goes on.
    expect(phase('final', { stop: 3 }, { stop: false })).toBe('final')
    expect(phase('done', { flash: 0 }, rest, id => id !== 'flash')).toBe('done')
  })
  it('offers a teach-back at level 4, not twice in ten sets', () => {
    const b = Gradebook.load(at(2, { peek: 4 })); b.s.sets = 20
    expect(teachable(b, all(), -99)).toBe('peek'); expect(teachable(b, all(), 11)).toBeNull(); b.s.skills.peek.taught = true; expect(teachable(b, all(), -99)).toBeNull()
  })
  it('finds the weakest', () => { const b = Gradebook.load(at(4)); b.s.skills.clear.misses = 2; b.note('sound', 'x'); b.s.final.trade = false; expect(weakest(b, all()).sort()).toEqual(['clear', 'sound', 'trade']) })
})

describe('session', () => {
  it('first time: five sets with one card each, then the map, then training', async () => {
    const r = rig()
    await r.until(() => r.s.book.s.sets >= 2)
    const seen = r.log.filter(l => /^(ready|result)/.test(l)).map(l => l.split(' | ')[0])
    expect(seen.slice(0, 6)).toEqual(['ready T-stop', 'ready T-spray', 'ready T-clear', 'ready T-trade', 'ready T-clutch', 'result Your levels'])
    expect(r.results[0].map).toContain('overall'); expect(r.results[0].facts[0]).toContain('A question mark means: not measured yet. The first set of that skill finds your level.')
    expect(r.s.book.s.skills.stop.level).toBeGreaterThanOrEqual(3); expect(r.s.book.s.phase).toBe('training')
    expect(r.told.length).toBeGreaterThan(6)
  })
  it('carries on in the middle of a diagnostic', async () => {
    const r = rig({ saved: { probes: [{ skill: 'stop', share: 1, also: {} }, { skill: 'spray', share: 0, also: {} }] } })
    await r.until(() => r.s.book.s.phase === 'training')
    expect(r.log[0]).toContain('T-clear'); expect(r.log[0]).toContain('Set 3 of 5'); expect(r.s.book.s.skills.stop.level).toBe(3); expect(r.s.book.s.skills.spray.level).toBe(0)
  })
  it('only the first card of the opening says that it is hard on purpose', async () => {
    const r = rig(); await r.until(() => r.results.length >= 1)
    const [first, ...rest] = r.log.filter(l => l.startsWith('ready')).slice(0, 5)
    expect(first).toBe('ready T-stop | Set 1 of 5. These sets are hard on purpose, to find your level. Losing most fights is normal, and 6 failed tries in a row end a set.')
    expect(rest.map(l => l.split(' | ')[1])).toEqual([2, 3, 4, 5].map(n => `Set ${n} of 5. Your levels come after the last one`))
  })
  it('the first card offers the tutorial that its set needs, until it was done or the set was played without it', async () => {
    const play = async (first: boolean | 'learn', out?: 'leave' | 'settings'): Promise<{ ran: number; cards: string[] }> => {
      let ran = 0
      const cards: string[] = [], l = { ...strafe, id: 'x', run: async (s: Stage) => { ran++; s.load([], v3(), 0); await s.wait(0.2) } }
      const r = rig({ sets: { stop: quick('stop', () => false) }, lessons: [l], on: { pause: async () => ({ do: out! }), settings: async s => ({ ...s, game: 'val' }), ready: async o => { cards.push(o.title + (o.learn ? ` + ${o.learn}` : '')); return cards.length === 1 ? first : true } } })
      if (out) { await r.until(() => ran === (first === 'learn' ? 1 : 0) && r.stage.running); await r.s.lost() }
      await r.until(() => r.results.length >= 3)
      return { ran, cards }
    }
    // The button says what it teaches, because someone new does not know what a counter-strafe is.
    const offer = 'T-stop + Tutorial: stop, then shoot'
    // It starts at once and comes back to the same card. The last card is the first one after the opening, at a lower tier.
    expect(await play('learn')).toEqual({ ran: 1, cards: [offer, 'T-stop', 'T-stop'] })
    expect(await play(true)).toEqual({ ran: 0, cards: [offer, 'T-stop'] })
    // Leaving the tutorial half way is neither. The same goes for the set: a click beside the button starts it, and so does someone who has the wrong game.
    expect(await play('learn', 'leave')).toEqual({ ran: 1, cards: [offer, offer, 'T-stop'] })
    for (const out of ['leave', 'settings'] as const) expect(await play(true, out), out).toEqual({ ran: 0, cards: [offer, offer, 'T-stop'] })
  })
  it('a set of the opening ends after six failed tries in a row and counts with what was won, a later one does not', async () => {
    const played: Partial<Record<SkillId, number>> = {}
    const tries = (skill: SkillId, won: (n: number) => boolean): SetDef => ({ ...quick(skill), async run(s) {
      let good = 0
      s.load([], v3(), 0)
      for (let i = 1; i <= 20; i++) { await s.wait(0.1); played[skill] = i; if (won(i)) good++; s.progress(i, 20, won(i), won(i) ? '' : `You were ${i} m away`) }
      return { pass: false, score: `${good} of 20`, share: good / 20, layout: 'a', facts: ['Played to the end.'], also: { peek: 1, [skill === 'stop' ? 'first' : 'sound']: 1 } }
    } })
    // Two won and then nothing more, never six failed in a row, and six in a row that are also the last.
    const sets = { stop: tries('stop', n => n <= 2), spray: tries('spray', n => n % 6 === 0), clear: tries('clear', n => n <= 14) }, r = rig({ sets })
    await r.until(() => r.results.length >= 1)
    expect(played).toEqual({ stop: 8, spray: 20, clear: 20 })
    // Two of the whole twenty. Out of the eight that were played it would be level 1.
    const { skills } = r.s.book.s
    expect([skills.stop.level, skills.spray.level, skills.clear.level]).toEqual([0, 0, 2])
    expect([skills.first.level, skills.peek.level, skills.sound.level]).toEqual([null, 3, 3])
    const [cut, full] = r.told.filter(t => t.startsWith('SET'))
    expect(cut).toMatch(/FAIL 2 of 20, cut short after 8\n/); expect(cut).toContain('ends after 6 failed tries in a row. 6 times, for example: You were 8 m away.'); expect(cut).not.toContain('Also measured')
    expect(full).toContain('Played to the end.'); expect(r.saved.past[0].score).toBe('2 of 20, cut short after 8')
    expect(r.log.slice(1, 3)).toEqual(['toast 6 failed tries in a row are enough to find your level.', 'ready T-spray | Set 2 of 3. Your levels come after the last one'])
    const after = rig({ sets: { stop: sets.stop }, saved: { book: at(1) } })
    await after.until(() => after.results.length >= 1)
    expect(played.stop).toBe(20); expect(after.results[0].score).toBe('2 of 20'); expect(after.log.some(l => l.startsWith('toast'))).toBe(false)
  })
  it('one press from a result to the next set: a card comes only for what has not been read', async () => {
    const no = (): boolean => false, r = rig({ sets: { stop: quick('stop', no), spray: quick('spray', no) }, saved: { book: at(2) } })
    await r.until(() => r.results.length >= 12)
    const cards = r.log.filter(l => l.startsWith('ready')), tiers = new Set(r.saved.past.map(p => `${p.skill} ${p.tier}`))
    expect(cards.length).toBe(tiers.size); expect(tiers.size).toBeLessThan(8)
    expect(r.results[0].next).toMatch(/^T-(stop|spray), tier \d$/)
  })
  it('a set that was read still gets its card when nothing has named it', async () => {
    let homes = 0
    const r = rig({ sets: { stop: quick('stop', () => false) }, saved: { book: at(2) }, on: { pause: async () => ({ do: 'leave' }), welcome: async () => { homes++; return 'train' } } })
    await r.until(() => r.results.length >= 2); await r.until(() => r.stage.running)
    const cards = (): number => r.log.filter(l => l.startsWith('ready')).length, before = cards()
    await r.s.lost(); await r.until(() => homes === 2 && r.stage.running)
    expect(cards()).toBe(before + 1)
  })
  it('the result says why, not what was measured, and waits until the last one is down', async () => {
    let over = 0, shown = 0
    const sad: SetDef = { ...quick('stop'), async run(s) { s.load([], v3(), 0); await s.wait(0.2); for (let i = 1; i <= 4; i++) s.progress(i, 4, i === 2, i === 2 ? '' : `You were ${i} m away`); over = s.sim.time; return { pass: false, score: '1 of 4', share: 0.25, layout: 'a', facts: ['Median distance 2.5 m.'] } } }
    const r = rig({ sets: { stop: sad }, saved: { book: at(2) }, on: { result: async () => { shown ||= r.stage.sim.time; return 'next' } } })
    await r.until(() => r.results.length >= 1)
    expect(r.results[0].facts).toEqual(['3 times, for example: You were 4 m away.']); expect(r.told.some(t => t.includes('Median distance 2.5 m.'))).toBe(true)
    expect(shown - over).toBeGreaterThan(0.45)
  })
  it('how much of a failed first set went right decides its level, and only a pass gets the tune for a new level', async () => {
    const b = Gradebook.load(at(3)); b.s.skills.flash.level = null
    const half: SetDef = { ...quick('flash'), async run(s) { s.load([], v3(), 0); await s.wait(0.2); return { pass: false, score: '7 of 12', share: 7 / 12, layout: 'a', facts: [] } } }
    const played = vi.spyOn(sound, 'ui'), r = rig({ sets: { ...all(), flash: half }, saved: { book: b.save() } })
    await r.until(() => r.results.length >= 1)
    expect(r.log.find(l => l.startsWith('ready'))).toBe('ready T-flash | Set 1, tier 2')
    expect(r.results[0].changes).toEqual([{ skill: 'flash', from: null, to: 1 }]); expect(played.mock.calls).toEqual([['bad']])
    played.mockRestore()
  })
  it('works with a single set', async () => { const r = rig({ sets: { stop: quick('stop') } }); await r.until(() => r.s.book.s.sets >= 4); expect(r.s.book.level('stop')).toBeGreaterThan(0) })
  it('a set that breaks does not end the session', async () => {
    const sets = all(); sets.spray = { ...sets.spray!, run: async () => { throw new Error('boom') } }
    const r = rig({ sets }); await r.until(() => r.s.book.s.sets >= 3)
    expect(r.log.some(l => l.startsWith('toast') && l.includes('boom'))).toBe(true)
  })
  it('plans, cues and asks only when allowed, and never waits', async () => {
    const asked: string[] = [], r = rig({ saved: { book: at(2) }, on: { question: async o => { asked.push(o.text); return 'Behind the crate' } } })
    await r.until(() => r.s.book.s.sets >= 1)
    r.log.length = 0
    expect(await r.link.onCall({ name: 'plan_next', skill: 'sound', tier: 5, sets: 2 })).toContain('2 of sound at tier 4')
    expect(await r.link.onCall({ name: 'cue', skill: 'sound', text: 'Listen for the last step.' })).toContain('next sound set')
    await expect(r.link.onCall({ name: 'cue', skill: 'sound', text: 'Again.' })).rejects.toThrow('Too soon')
    const id = r.stage.moments.at(-1)!.id
    await expect(r.link.onCall({ name: 'ask', skill: 'sound', moment: 'm999', view: 'top', question: 'Where?' })).rejects.toThrow('Unknown moment')
    expect(await r.link.onCall({ name: 'ask', skill: 'sound', moment: id, view: 'top', question: 'Where was he?' })).toBe('Queued. The answer will come as a message.')
    await expect(r.link.onCall({ name: 'ask', skill: 'sound', moment: id, view: 'top', question: 'Where?' })).rejects.toThrow('Too soon')
    await r.until(() => r.told.some(t => t.includes('Behind the crate')))
    expect(asked).toEqual(['Where was he?'])
    await r.until(() => r.log.some(l => l.startsWith('ready T-sound') && l.endsWith('Tutor: Listen for the last step.')))
    expect(r.log).toContain('cue Listen for the last step.')
  })
  it('refuses a plan for a skill without a set, and orders without advice', async () => {
    const r = rig({ sets: { stop }, saved: { book: at(4) } })
    await expect(r.s.call({ name: 'plan_next', skill: 'sound', sets: 1 })).rejects.toThrow('no set for sound')
    await expect(r.s.call({ name: 'coach_rookie', skill: 'stop', orders: {} })).rejects.toThrow('No advice')
    await expect(r.s.call({ name: 'note', skill: 'nope' as SkillId, misconception: 'x' })).rejects.toThrow('Unknown skill')
  })
  it('Esc on a result opens the menu, and the result comes back', async () => {
    let n = 0
    const r = rig({ saved: { book: at(2) }, on: { result: async () => (n++ ? 'next' : 'menu') } })
    await r.until(() => r.results.length >= 3)
    expect(r.log.filter(l => l.startsWith('pause'))).toHaveLength(1); expect(r.results[1]).toEqual(r.results[0]); expect(r.s.book.s.sets).toBe(2)
  })
  it('what is written on a result is about the set just played', async () => {
    const say = ['harder', 'just tell me'], r = rig({ sets: { stop: quick('stop', () => false), spray: quick('spray', () => false) }, saved: { book: at(2) }, on: { result: async () => (say.length ? 'chat' : 'next'), write: async () => say.shift()! } })
    r.s.planner.queue = (['stop', 'spray', 'stop'] as const).map(skill => ({ skill, tier: 3, review: false, by: 'planner' as const }))
    await r.until(() => r.results.length >= 2); await r.until(() => r.told.some(t => t.includes('just tell me')))
    expect(r.saved.past.map(p => p.skill)).toEqual(['stop', 'spray'])
    expect(r.log.find(l => l.includes('one tier harder'))).toContain('T-stop:'); expect(r.s.planner.nudge).toEqual({ stop: 1 })
    expect(r.told.find(t => t.includes('just tell me'))).toContain('while playing spray')
  })
  it('harder on the result of a set that comes again starts it one tier up', async () => {
    const tiers = async (queue: Planner['queue']): Promise<number[]> => {
      let said = false
      const r = rig({ sets: { stop: quick('stop', () => false) }, saved: { book: at(2) }, on: { result: async () => { if (said) return 'next'; said = true; return 'chat' }, write: async () => 'harder' } })
      r.s.planner.queue = queue
      await r.until(() => r.saved.past.length >= 2)
      return r.saved.past.map(p => p.tier)
    }
    expect(await tiers([])).toEqual([3, 4])
    // One step from what was planned, also when Claude had chosen the tier.
    expect(await tiers([{ skill: 'stop', tier: 3, review: false, by: 'planner' }, { skill: 'stop', tier: 2, review: false, by: 'claude' }])).toEqual([3, 3])
  })
  it('during the placement, harder counts from after it', async () => {
    const r = rig(); await r.until(() => r.stage.running)
    r.s.key('BracketRight', true); expect(r.log.at(-1)).toMatch(/once your levels are set, one tier harder/)
  })
  it('tells the tutor when the game changes', async () => {
    let homes = 0
    const r = rig({ saved: { book: at(2) }, on: { pause: async () => ({ do: homes ? 'resume' : 'settings' }), settings: async s => { homes++; return { ...s, game: 'val' } } } })
    await r.until(() => r.stage.running); await r.s.lost(); await r.until(() => r.results.length >= 1)
    expect(r.told).toContain('The game is now Valorant.'); expect(r.told.at(-1)!.split('\n')[0]).toContain('Valorant')
  })
  it('after the final assessment the tutor still answers', async () => {
    const b = Gradebook.load(at(4)); b.s.phase = 'done'
    const r = rig({ saved: { book: b.save() } })
    await r.until(() => r.results.length >= 1)
    expect(await r.link.onCall({ name: 'cue', skill: 'sound', text: 'Listen for the last step.' })).toContain('next sound set')
    await r.until(() => r.stage.running); r.s.key('KeyT', true); expect(r.told.at(-1)).toContain('just tell me')
  })
  it('a tutorial starts from its offer, and one that breaks does not end the session', async () => {
    let ran = 0
    const l = { id: 'x', skill: 'stop' as const, title: 'Learn', brief: 'Do it.', pilot: () => nothing, run: async () => { ran++; throw new Error('boom') } }
    const r = rig({ sets: { stop: quick('stop') }, lessons: [l], saved: { book: at(1) } })
    await r.until(() => r.results.length >= 1)
    expect(ran).toBe(1); expect(r.log.filter(x => x.startsWith('ready Learn'))).toHaveLength(1); expect(r.log.some(x => x.includes('tutorial stopped with an error: boom'))).toBe(true)
    // The next pause is about the set again.
    await r.until(() => r.stage.running); await r.s.lost(); expect(r.log.find(x => x.startsWith('pause'))).toContain('T-stop')
  })
  it('another game in the middle of a tutorial starts again where the tutorial was started', async () => {
    const l = { id: 'x', skill: 'stop' as const, title: 'Learn', brief: 'Do it.', pilot: () => nothing, run: async (s: Stage) => { s.load([], v3(), 0); await s.wait(9) } }
    for (const from of ['train', 'range'] as const) {
      let games = 0
      const r = rig({ sets: { stop: quick('stop') }, lessons: [l], saved: { book: at(1) }, on: { welcome: async () => from, pause: async () => ({ do: 'settings' }), settings: async s => { games++; return { ...s, game: 'val' } } } })
      if (from === 'range') { await r.until(() => r.stage.running); r.s.key('Digit1', true) }
      await r.until(() => r.log.some(x => x.startsWith('ready Learn')) && r.stage.running); await r.s.lost()
      await r.until(() => games === 1 && r.stage.running, 60)
      // The number starts a tutorial on the range only.
      expect([r.log.some(x => x.startsWith('ready T-stop')), r.s.key('Digit1', true)]).toEqual([from === 'train', from === 'range'])
    }
  })
  it('offers another go only where there is one', async () => {
    const r = rig({ saved: { taughtAt: 99 } }); await r.until(() => r.results.length >= 2)
    expect(r.results.slice(0, 2).map(v => [v.title.slice(0, 2), !!v.again])).toEqual([['Yo', false], ['T-', true]])
  })
  it('a skill that waits while a set is played again still gets its two sets', async () => {
    const order = async (...again: number[]): Promise<SkillId[]> => {
      let n = 0
      const r = rig({ saved: { book: at(2) }, on: { result: async () => (again.includes(++n) ? 'again' : 'next') } })
      await r.until(() => r.saved.past.length >= 8)
      return r.saved.past.slice(0, 8).map(p => p.skill)
    }
    const plain = await order(), [a, , b, , c, , d] = plain
    expect(plain).toEqual([a, a, b, b, c, c, d, d]); expect(new Set(plain).size).toBe(4)
    expect(await order(1)).toEqual([a, a, a, b, b, c, c, d])
    expect(await order(2)).toEqual([a, a, a, b, b, c, c, d])
    expect(await order(2, 3)).toEqual([a, a, a, a, b, b, c, c])
  })
  it('gives the tutor one whole set to use the advice', async () => {
    let left = false
    const r = rig({ saved: { book: at(3, { stop: 4 }) }, on: { write: async () => 'Stop first.', pause: async () => ({ do: left ? 'resume' : 'settings' }), settings: async s => { left = true; return { ...s, game: 'val' } } } })
    await r.until(() => r.told.some(t => t.startsWith('TEACH-BACK')) && r.stage.running)
    const sets = r.s.book.s.sets
    await r.s.lost(); await r.until(() => r.stage.running && r.stage.game.id === 'val')
    expect(r.s.book.s.sets).toBe(sets); expect(r.log.some(l => l.includes('did not use your advice'))).toBe(false)
  })
  it('says so when the tutor made nothing of the advice', async () => {
    const r = rig({ saved: { book: at(3, { stop: 4 }) }, on: { write: async () => 'Stop first.' } })
    await r.until(() => r.log.some(l => l.includes('did not use your advice')))
    expect(r.told.some(t => t.startsWith('TEACH-BACK'))).toBe(true)
    await expect(r.link.onCall({ name: 'coach_rookie', skill: 'stop', orders: {} })).rejects.toThrow('No advice')
  })
  it('offers the final again after a save was loaded', async () => {
    const offers = (): number => r.log.filter(l => l.startsWith('ready Final')).length
    const r: Rig = rig({ saved: { book: at(4), taughtAt: 99 }, on: { ready: async o => !o.title.startsWith('Final') } })
    await r.until(() => offers() === 1); await r.until(() => r.results.length >= 1)
    r.on.pause = async () => ({ do: 'load', text: at(4) })
    await r.until(() => r.stage.running); r.saved.taughtAt = 99; await r.s.lost()
    await r.until(() => offers() === 2, 60)
  })
  it('says before writing that nobody reads it', async () => {
    let n = 0
    const r = rig({ linkOn: false, saved: { book: at(2) }, on: { result: async () => (n++ ? 'next' : 'chat') } })
    await r.until(() => r.results.length >= 2); expect(r.log).toContain('write The tutor is off. Commands still work.')
  })
  it('says once when the browser cannot keep the progress', async () => {
    const r = rig({ saved: { book: at(2) }, saves: false }), good = rig({ saved: { book: at(2) } }), said = (x: Rig): string[] => x.log.filter(l => l.includes('cannot keep your progress'))
    await r.until(() => r.s.book.s.sets >= 3); await good.until(() => good.s.book.s.sets >= 1)
    expect(said(r)).toHaveLength(1); expect(said(good)).toHaveLength(0)
  })
  it('shows what Claude writes only when the player wrote first', async () => {
    let wrote = false
    const r = rig({ saved: { book: at(2) }, on: { result: async () => { if (wrote) return 'next'; wrote = true; return 'chat' }, write: async () => 'How do I stop faster?' } })
    r.link.onSay('Nobody asked for this.')
    await r.until(() => r.told.some(t => t.includes('How do I stop faster?')))
    r.link.onSay('Tap the opposite key.'); r.link.onSay('And one more thing.')
    const n = r.s.book.s.sets
    await r.until(() => r.s.book.s.sets > n + 2)
    expect(r.log.filter(l => l.startsWith('reply'))).toEqual(['reply Tap the opposite key.'])
  })
  it('keys: harder, map, just tell me', async () => {
    const maps: (string | null)[] = [], r = rig({ saved: { book: at(2) }, on: { map: t => { maps.push(t) } } })
    await r.until(() => r.stage.running)
    expect(r.s.key('BracketRight', true)).toBe(true); r.s.key('BracketRight', true)
    expect(Object.values(r.s.planner.nudge)).toEqual([1])
    r.s.key('Tab', true); expect(maps.at(-1)).toContain('current focus'); r.s.key('Tab', false); expect(maps.at(-1)).toBeNull()
    r.s.key('KeyT', true); expect(r.told.at(-1)).toContain('just tell me'); expect(SKILL_IDS.filter(id => r.s.book.s.skills[id].prompted)).toHaveLength(1)
    expect(r.s.key('KeyW', true)).toBe(false)
  })
  it('a copy that never has a tutor does not speak of one', async () => {
    const r = rig({ sets: { stop: quick('stop') }, saved: { book: at(4) }, linkOn: false, never: true, on: { pause: async () => ({ do: 'leave' }) } })
    await r.until(() => r.stage.running); r.s.key('KeyT', true)
    expect(r.log.filter(l => /tutor/i.test(l))).toEqual([])
    await r.s.lost(); await r.until(() => r.log.some(l => l.startsWith('pause')))
    // The next level would take a teach-back, which needs a tutor.
    expect(r.log.find(l => l.startsWith('pause'))).toContain('level 4, the highest in this copy.')
  })
  it('the pause menu says in words that a skill has no level yet', async () => {
    const r = rig({ sets: { stop: quick('stop'), flash: quick('flash') } })
    const menu = async (sets: number): Promise<string | undefined> => { await r.until(() => r.results.length === sets && r.stage.running); await r.s.lost(); return r.log.filter(l => l.startsWith('pause')).at(-1) }
    expect(await menu(1)).toBe('pause T-flash: not measured yet. One set finds your level.')
    r.s.book.cued('flash'); expect(await menu(1)).toBe('pause T-flash: not measured yet. One set without a cue finds your level.')
    r.s.book.s.skills.flash.prompted = false; expect(await menu(2)).toBe('pause T-flash: level 2. For the next level: 2 more passes at tier 3.')
  })
  it('losing the mouse pauses, and leaving goes to the first screen', async () => {
    let homes = 0
    const r = rig({ saved: { book: at(2) }, on: { welcome: async () => { if (homes++) await new Promise(nothing); return 'train' }, pause: async () => ({ do: 'leave' }) } })
    await r.until(() => r.stage.running)
    await r.s.lost(); await turn()
    expect(homes).toBe(2); expect(r.stage.live).toBe(false); expect(r.told.at(-1)).toBe('closed')
  })
  it('teach-back: advice becomes orders, three games decide, and it is offered once', async () => {
    const offered: string[] = []
    const r = rig({ sets: { ...all(), stop }, saved: { book: at(3, { stop: 4 }) }, on: {
      ready: async o => { if (o.title === 'Coach a rookie') offered.push(o.brief); else if (o.title === 'Crossing') await new Promise(nothing); return true },
      write: async () => 'Tap the opposite key, then shoot once you are slow.',
    } })
    r.s.planner.nudge.stop = -1
    await r.until(() => r.told.some(t => t.startsWith('TEACH-BACK')))
    expect(r.told.at(-1)).toContain('as soon as he is slow'); expect(offered).toHaveLength(1)
    await expect(r.link.onCall({ name: 'coach_rookie', skill: 'stop', orders: { stop: 'fly' } })).rejects.toThrow('does not fit')
    const say = await r.link.onCall({ name: 'coach_rookie', skill: 'stop', orders: { stop: 'opposite key', shoot: 'as soon as he is slow' } })
    expect(say).toContain('The teach-back counts.'); expect(r.s.book.s.skills.stop.taught).toBe(true)
    await expect(r.link.onCall({ name: 'coach_rookie', skill: 'stop', orders: {} })).rejects.toThrow('No advice')
    await r.until(() => r.results.some(v => v.title.startsWith('The rookie')))
  })
  it('final assessment: every skill once, the long round, then the weakest', async () => {
    const r = rig({ saved: { book: at(4), taughtAt: 0 }, finalRound: { ...quick('clutch'), title: 'Long round' }, sets: all(id => id !== 'peek') })
    await r.until(() => r.results.some(v => v.title === 'Final assessment'))
    const plays = r.log.filter(l => l.startsWith('ready T-') && l.includes('Final assessment'))
    expect(new Set(plays.map(l => l.split(' ')[1])).size).toBe(SKILL_IDS.length); expect(plays).toHaveLength(SKILL_IDS.length)
    expect(r.log.some(l => l.startsWith('ready Long round'))).toBe(true)
    const v = r.results.at(-1)!
    expect(v.pass).toBe(false); expect(v.score).toBe(`${SKILL_IDS.length - 1} of ${SKILL_IDS.length}`); expect(v.facts.join(' ')).toContain('Angles'); expect(r.s.book.s.phase).toBe('training')
  })
  it('the long round says after it what was missed, and counts even if the page is closed there', async () => {
    const say = ['Not defused. 2 of 4 enemies down, 41 s.', 'Not met, T-first: 1 of 4 first bullets hit, half needed.'], long = quick('clutch', () => false)
    let phase = ''
    const r = rig({
      saved: { book: at(4), taughtAt: 0 }, finalRound: { ...long, title: 'Long round', run: async (s, t) => ({ ...await long.run(s, t), say }) },
      on: { result: async v => { if (v.title === 'Long round') phase = Gradebook.load(r.saved.book!).s.phase; return 'next' } },
    })
    await r.until(() => r.results.some(v => v.title === 'Final assessment'))
    const [own, all] = r.results.slice(-2)
    expect(own).toMatchObject({ title: 'Long round', score: '1 of 10', pass: false, facts: say }); expect(phase).toBe('training')
    expect(all.score).toBe(`${SKILL_IDS.length} of ${SKILL_IDS.length}`); expect(all.pass).toBe(false); expect(all.facts[0]).toBe('Long round: not passed.')
  })
})
