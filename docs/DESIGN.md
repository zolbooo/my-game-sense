# Game Sense: design

A browser FPS that trains aim and game sense for CS2 and Valorant. You play short measured sets, one after another. A
live Claude agent watches the measurements, chooses what you play next, and now and then says one line or asks one
question. The teaching rules come from Jane Street's [socratic-tutor](https://github.com/janestreet/agent_skills) skill
(MIT, copied unchanged into `server/skill/`), bent toward practice.

## Practice first

1. **Play is the default.** A session is back-to-back sets, most of them 40 to 80 seconds long. The aim is that you have
   control of the gun for at least four fifths of the time.
2. **The game never waits for Claude.** The next set is ready the moment the last one ends. Claude thinks while you
   play, and what it decides takes effect at the next break.
3. **Levels come from play.** Each of the eleven skills has a set that measures it, including the thinking ones.
   Nothing you type can raise a level by itself. Only the last step, to 5, also needs a rookie who wins with your advice.
4. **Questions are rare.** At most one per four sets, never two in a row, always skippable, always about a moment from
   one of your last sets, shown frozen on screen. Code enforces the limit, not the prompt.
5. **A wrong answer becomes a set.** The skill says to answer a mistake with a narrower question. Here the narrower
   question is a set built to make the mistake hurt.

## Who does what

| Claude (Agent SDK, local Node server) | The game (browser) | The gradebook and planner (shared code) |
|---|---|---|
| Finds the cause behind the numbers | Runs sets, measures, records every pose for replay | Holds levels and evidence, applies the level rules |
| Picks the next sets, gives cues, asks rarely | Shows a moment from your eyes, the enemy's, or above | Always has a next set ready if Claude has not chosen |
| Answers when you type to it | Plays the rookie by the orders it is given | Limits how often Claude may speak and ask |

Claude's tools: `plan_next` (skill, tier, how many sets), `cue` (one short line before a set), `ask` (one question on
one recorded moment), `note` (record a misconception), `coach_rookie` (turn your advice into orders). It has no file,
shell or web access.

## Rule by rule

| Skill rule | In the game |
|---|---|
| Guard: confirm intent | Before anything else, once: sensitivity, with a room to check it by turning and to set it from one full-turn swipe. Then the first screen: warm up on the range, or train? The range has no tutor and no levels. |
| 4-10 subskills, two-level tree | 11 skills in two branches, Hands and Head. |
| Diagnostic, 3-5 probes, no teaching | Five played sets that between them touch every skill but flashes, which start unmeasured. No cues, no questions, no scores until the end. See "The opening". |
| Skill map, 0-5, on every level change | Shown between sets when a level changes, and on Tab. Untested skills show "?". |
| One question at a time, nothing after it | One, on its own screen, then straight back to play. |
| Wrong: narrower question, explain after 2-3 failures | Wrong: a set that exposes it. Three failed sets on one skill: Claude may explain, in at most two sentences. |
| Right: sometimes push back | A cue may argue the other side before a set. Right and wrong answers get the same tone, so tone gives nothing away. |
| Check real output, not descriptions | Everything graded is telemetry. |
| Levels earned: 2+ independent checks, 1+ unprompted | See "Levels". |
| Spaced review, failing lowers the level | Old skills come back unannounced, within a session and after 1, 3, 7, 16 and 35 days. |
| Level 5: edge case AND can teach it | Tier 5 sets, where the usual rule flips, then coach a rookie who does exactly what you typed. |
| Final mixed assessment | At 4/5 everywhere: one set per skill in random order, then one long round that needs all of them but flashes. |
| No flattery | In the prompt. |
| show progress / harder / easier / just tell me / save state / resume from | Tab / ] / [ / T / pause menu. Or type them. |

## Curriculum

Hands
1. `placement` Crosshair placement: head height, at the edge the enemy will come from, before they come.
2. `first` First bullet: flick, settle, click. Accuracy before speed.
3. `stop` Stop to shoot. Counter-strafing in CS2; in Valorant the opposite key gains almost nothing, so the lesson is to stop at all.
4. `spray` Recoil: tap, burst or spray by distance, and pulling the pattern down.

Head
5. `peek` Angles: who sees whom first, distance from the corner, tight against wide.
6. `flash` Flashes: blind him and not yourself, go in while it lasts, turn away from his.
7. `clear` Clearing: open one angle at a time, close ones first.
8. `sound` Sound: where, how far, how many, and what silence means.
9. `timing` Timing: where can they be by now, and where can they not be.
10. `trade` Trading: spacing, refragging, not dying to the same spray.
11. `clutch` Clutch and post-plant: who the clock is working for, isolating duels, fake defuses.

Head skills are played live as short repeated situations, not posed as puzzles. Smoke appears as a variation. Other
utility, economy, line-ups, agents and real maps are left out.

## Levels

    0 unaware . 1 heard of it . 2 can follow . 3 can do with help . 4 independent . 5 can teach it

- Every set is played at a tier, 1 to 5. Two passes at tier T or higher, on different layouts, set the level to T. At
  least one must be unprompted: no cue on that skill since you last played a different one.
- Level 5 also needs a teach-back.
- The diagnostic places a skill at 3 at most.
- The first set of a skill that is still unmeasured after that finds its level. It is played at tier 2. A pass sets level 2 at
  once, unless a cue came before it. Otherwise the level is 1 if at least half of the set went right, and 0 if not.
- A failed set removes one held pass. A failed review is played once more; failing that too drops one level.
- The planner plays at most two sets of one skill in a row, as many as a level needs. Claude's own plan and the "Again" button
  are free of that, and a review may come in between.
- Pass marks are fixed and difficulty moves. Aim sets are 20 reps with a bar of 15, or 14 for Crossing.

## The opening

The first five sets find the levels. They are played at tier 3, so a beginner fails most of the tries in them.

- The first card says that they are hard on purpose and that losing most fights is normal. The other four stay short.
- That card is for Crossing, which needs counter-strafing. A second button on it starts the tutorial, which ends at the same
  card. Whoever has done it, or has played the set without it, is not offered it again.
- Six failed tries in a row end a set. A try fails with a cross, also when the fight itself was won, so the player never reads
  that he lost six. The set counts with what went right until then, out of its whole length. What it would have measured on
  the side stays unmeasured, because so few tries say little about that. The player reads why it ended, and the tutor's report
  says that it was cut short.

## It has to feel like the game

The first sets measured well and played badly: people who could not die, never shot back and kept coming out of the same
wall. Measuring must never bend what a fight is. `tests/feel.ts` checks for every set what a program can see of these rules,
and `tests/cards.test.ts` the length of the cards.

- Everyone has 100 health and bullets do the damage they do in the game: against armour in CS2, without a shield in
  Valorant, so there three body shots kill. The player can die. The gun is never locked and the magazine is never endless.
- Every enemy the player meets can shoot back, at every tier. The tier sets how quick and sharp he is.
- A fight ends when someone dies. Nobody disappears or walks off while in view, and no rep is cut short because the first
  bullet missed. The first bullet can be measured without stopping the fight.
- What happens in a fight can be heard, from where it happens. A flash is heard leaving the hand, bouncing and going off,
  so a player who has turned away knows when to turn back. `tests/audio.test.ts` asks for a decision about every event of
  the simulation, so none is silent by accident.
- Nobody is met in the same place twice running, and no place holds more than a quarter of them. The map changes every
  few reps.
- A kill with a cross needs a reason the player can see at once. Every cross comes with one plain sentence: what the player did, in words that make sense without knowing how the set is scored ("You did not run into the gap before you shot", not "You did not run out"). A tick that lacks something else the pass needs says so in the same place, beside a tick ("Won, but your first bullet missed the head").
- The card says what a pass needs, and every rule that usually decides. Only a limit that hardly ever costs a tick may be left to its clock on the screen and to its cross, like the 0.4 s for which two enemies may see you in Second in. When something besides the number of ticks was missing, the result says what, and how much of it is needed ("19 of 20, only 3 first bullets on the head (10 needed)").
- No hidden time limits. Every limit runs on screen, named, while it counts (`Stage.clock`), and the main ones are on the card before the set (`SetDef.limit`).
- **A card is short.** Brief and limit together are at most 70 words at every tier: what to do, and the limits that run on a clock. A rule that needs more words than that is too complicated to be graded on: simplify it, or leave it out of the grading and report it as a fact after the set. The cross says what went wrong when it happens.
- Prefer moving on through the map to being put back at the start. Put the player back only after a death.
- Prefer rules that the fight itself enforces (he shoots you if you are slow) to hidden limits.

What a fight here still lacks: a hit slows nobody down, bullets do not go through thin walls, and only the close enemies in
Long way sidestep while they shoot. Everyone else stands still.

## Fair sets

The simulation runs without a browser, so every set is tested with scripted players over many seeds. Correct play must
pass at least 80% of the time. Every lazy way to game the measure (never moving, creeping, spraying, waiting) must pass
at most 20%, from tier 2 up.

Those players have steady hands. The lower tiers are for people who do not have them yet, so `tests/ladder.test.ts` also
plays the right way with ordinary and shaky hands: ordinary hands get through tiers 1 and 2, shaky ones through tier 1.

## Game profiles

CS2 and Valorant differ in more than numbers, so each has its own profile, taken from that game: how far a mouse count turns
you at a given sensitivity number, field of view, run speed, stopping, rifle fire rate, damage, recoil, and bomb or spike
timers.

Where the numbers come from:

- **CS2** movement, damage, spread, step range and timers: the game's own files in SteamDatabase's public dump,
  [GameTracking-CS2](https://github.com/SteamTracking/GameTracking-CS2), build of 16 December 2026. Walking and crouching
  speed, and how much worse the gun shoots between standing and a full run, are less certain.
- **AK-47 recoil:** simulated once from the recoil seed and strength in those files. The whole pattern has the height and
  width others have measured. Single bullets can be off.
- **CS2 flashbang:** nobody had published good numbers, so flight and blind time were fitted to throws in two public sets of
  match recordings, [CS2CD](https://huggingface.co/datasets/CS2CD/CS2CD.Counter-Strike_2_Cheat_Detection) and
  [cs2demos](https://huggingface.co/datasets/aldigobbler/cs2demos).
- **Valorant** rifle, recoil, round and spike: [valorant.gs](https://valorant.gs) and
  [valorant-api.com](https://valorant-api.com), which read the game's files, and Riot's patch notes. The flash is KAY/O's, from
  patch notes 10.06 and 11.08 and the official wiki.
- **Estimates,** because nothing is published: Valorant's body sizes, crouching speed and footstep range, and the speed,
  lift and angle falloff of its flash. The tutor may not quote body sizes and footstep range as facts.

## Technical shape

- Browser: Vite, TypeScript, Three.js. Server: Node, one process, bound to 127.0.0.1, serving the page and one
  WebSocket. The tutor is one Agent SDK session per training session, paid by the API key of whoever runs the server.
- Without a key there is no tutor. The server never takes a Claude Code login it finds on the computer unless `TUTOR_LOGIN=1`
  allows it, because its owner would pay for something nobody asked for.
- The site is the same page without the server, so without the tutor. It says so once, on the first screen.
- The agent is isolated: no built-in tools, no user settings, hooks or other MCP servers.
- The WebSocket checks the page's origin, so another website cannot talk to the tutor, and no other page may show the game
  in a frame.
- Without the tutor every set still plays. The planner chooses the sets, there are no cues, and levels end at 4.
- Simulation is plain TypeScript with no browser APIs, fixed step, seeded random. It runs in Node for tests.
- Maps are axis-aligned boxes, so line of sight, collision and "which spots can see you" are exact.
- Look and shots are handled at input-event time, not at the next tick.

## Look

Level-designer test range. Walls carry a measuring grid like engine developer textures. The tutor marks the world in
chalk. Walls and floors are pale. Strong colours are for enemies, the crosshair and marks that mean something.

## Automated browser runs

Real pointer lock moves the cursor of whoever is using the computer, even from headless Chrome. Scripts call
`fakeLock(page)` from `scripts/fake-lock.mts` before `page.goto()`, and send movement with `turn(page, dx, dy)`.
