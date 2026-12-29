# Game Sense

**[Play it in your browser](https://zolbooo.github.io/my-game-sense/)** with a mouse and a keyboard. There is nothing to install.

![Clearing a room: an enemy in the corner under a red post, a green post on a corner that is done, an orange one still to check](public/preview.jpg)

A first-person shooter for practising the parts of CS2 and Valorant that decide fights. You play short sets, one after
another, each about one skill. When a fight does not count, one sentence says why. The game measures what you do, keeps a
level for every skill in your browser, and picks what you need next.

On your own computer, a Claude agent can join as a [tutor](#the-tutor). The site has none.

## The sets

| Set | What it trains |
|---|---|
| Run-through | Crosshair placement: at head height, where the enemy will appear |
| Post | The first bullet: flick, settle, click |
| Crossing | Stopping before you shoot |
| Long way | Tapping, bursting or spraying, by distance |
| Corners | Peeking: seeing him before he sees you |
| Wall by wall | Flashes: blinding him, and turning away from his |
| Rooms | Clearing a room one angle at a time |
| Behind the walls | Hearing which door he will come out of |
| Past the gap | Timing: where he can be by now |
| Second in | Trading for a team-mate |
| Last one alive | Defusing, holding the bomb, and telling a fake defuse from a real one |

Each has five tiers, from easy to hard. The first five sets you play find your level. They are hard on purpose: losing most
fights there is normal. The range has bots that shoot back, and tutorials for counter-strafing and flashes.

## Keys

The first screen asks for your sensitivity: type the number you use in CS2 or Valorant.

| Key | |
|---|---|
| Mouse, left button | look, shoot. There is no aiming down sights |
| W A S D, Shift, Ctrl or C, Space | move, walk, crouch, jump |
| R, E | reload, defuse (hold it) |
| G, F | throw a flash, toss one |
| Tab (hold) | map of your levels |
| [ and ] | easier, harder |
| T | have the tutor say what to change |
| Esc | pause, settings, save text |

## Run it yourself

You need Node 22.12, 24 or 26, and [pnpm](https://pnpm.io/installation) 10 or newer. It takes about 550 MB of disk space, most
of it Claude's program for the tutor.

```sh
git clone https://github.com/zolbooo/my-game-sense.git
cd my-game-sense
pnpm install
pnpm dev        # prints the address, normally http://127.0.0.1:5173/
```

`PORT` picks another port. Your levels belong to the address you play at. To take them along, copy the save text from the
pause menu of one and paste it in the other.

It is tested in Chrome. In a browser without raw mouse input, your system's mouse acceleration also works in the game, and the
game says so.

## The tutor

The tutor is Claude, started by the local server through the Claude Agent SDK. It reads your results, chooses your next
sets, gives a short hint now and then, and answers when you write to it. To have one, make a file named `.env` in the project
folder, put your API key in it and start the game again:

```
ANTHROPIC_API_KEY=your-key
```

- **It costs money.** It needs an API key of your own, from the [Claude Console](https://platform.claude.com/), and what it
  uses is billed to that key. A scripted session of five sets cost about 0.2 USD. A session lasts from Train to End session,
  a reload or a lost connection, and stops at 3 USD. The next one starts a new limit.
- **It sends data to Anthropic:** your levels, the results of your sets and what you type to it. The Agent SDK adds your
  operating system, your shell, the path of a temporary folder and an id for this computer.
- **It can only use the game's five tools.** It cannot read files, run commands or open web pages. Grading is done by the
  game's code, not by Claude.
- The server listens on 127.0.0.1 only, so other computers cannot reach it.

Without a key there is no tutor, even if you are signed in to Claude Code:
[Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) ask for an API key in software like this. The game
then picks the next set by itself, and levels end at 4, because the last step is coaching a rookie together with Claude.

`TUTOR_BUDGET_USD`, `TUTOR_MODEL` and `TUTOR_EFFORT` change the limit, the model and its effort. Like `PORT`, they can stand in
`.env` or be set in the terminal.

## Work on it

```sh
pnpm dev          # with LIVE=1 set, open pages reload when a file changes
pnpm typecheck
pnpm test         # scripted players play every set, so this takes many minutes
pnpm build        # dist/, which is the site
```

Every push to `main` runs the tests and then updates the site. The rules behind the sets, and where the numbers for both
games come from, are in [docs/DESIGN.md](docs/DESIGN.md). Automated Chrome runs must use `scripts/fake-lock.mts`: a real
pointer lock moves the cursor of whoever is using the computer.

## Names and licences

Not endorsed by Riot Games or Valve. VALORANT and Counter-Strike are their trademarks. The game contains no art, sound or
code from either.

The code is under the [MIT licence](LICENSE). What comes from others keeps its own: `server/skill/` is an unchanged copy of
[socratic-tutor](https://github.com/janestreet/agent_skills/tree/master/socratic-tutor) by Jane Street, under the MIT licence
in that folder. The page contains Three.js (MIT) with earcut (ISC), and the fonts Barlow, Barlow Condensed and IBM Plex Mono
(SIL Open Font License 1.1). All [licences](https://zolbooo.github.io/my-game-sense/licenses.txt) are published with it.
