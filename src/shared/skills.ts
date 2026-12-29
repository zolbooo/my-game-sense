export const SKILL_IDS = ['placement', 'first', 'stop', 'spray', 'peek', 'flash', 'clear', 'sound', 'timing', 'trade', 'clutch'] as const
export type SkillId = (typeof SKILL_IDS)[number]
export type Branch = 'Hands' | 'Head'

export const SKILLS: Record<SkillId, { name: string; branch: Branch; about: string }> = {
  placement: { name: 'Crosshair placement', branch: 'Hands', about: 'Crosshair at head height, at the edge the enemy will come from, before he comes.' },
  first: { name: 'First bullet', branch: 'Hands', about: 'Flick, settle, click. Accuracy before speed.' },
  stop: { name: 'Stop to shoot', branch: 'Hands', about: 'Counter-strafe. What matters is your speed at the moment of the shot.' },
  spray: { name: 'Recoil', branch: 'Hands', about: 'Tap, burst or spray by distance, and pulling the pattern down.' },
  peek: { name: 'Angles', branch: 'Head', about: 'Who sees whom first. Distance from the corner, tight against wide.' },
  flash: { name: 'Flashes', branch: 'Head', about: 'Blind him, not yourself. Swing while it lasts. Turn away from his.' },
  clear: { name: 'Clearing', branch: 'Head', about: 'Open one angle at a time.' },
  sound: { name: 'Sound', branch: 'Head', about: 'Where, how far, how many, and what silence means.' },
  timing: { name: 'Timing', branch: 'Head', about: 'Where can they be by now, and where can they not be.' },
  trade: { name: 'Trading', branch: 'Head', about: 'Spacing and refragging without dying to the same spray.' },
  clutch: { name: 'Clutch', branch: 'Head', about: 'Who the clock works for, isolating duels, fake defuses.' },
}

/** Meaning of each level, in the words of the socratic-tutor skill. */
export const LEVELS = ['unaware', 'heard of it', 'can follow along', 'can do with help', 'independent', 'can teach it'] as const
