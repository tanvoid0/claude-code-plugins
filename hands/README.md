# hands

Start, stop and look at the app in front of you.

`governor` decides what a session may spend. `crew` decides who does the work.
`hands` does the part that is not thinking: run the project, free the port, take
the screenshot.

## Why

The token cost of running a project is not the command. It is re-deriving the
command. Four repos in four stacks means reading `package.json`, `Cargo.toml`
and `pyproject.toml` again at the start of every session to work out how the
thing starts, and again to work out what to kill when it will not restart.

`hands` derives it once and writes the answer to `.claude/launch.json` — which
is the harness's own launch format, so `preview_start` reads the same file. One
file, two readers, no new config.

## Commands

| command | does |
|---|---|
| `/up [app]` | detect the stack, start in the background, wait for the port to answer |
| `/down [port\|--all]` | kill the listener and its children — cached port if none given |
| `/restart [app]` | down, wait for the socket to clear, up |
| `/logs` | tail the dev server started by `/up` |
| `/shot` | screenshot the running app: browser pane for web, the window itself for native |
| `/drive` | look at and drive the app in place: a window, an emulator, a page |
| `/procs` | every dev server and container port on this machine, with its pid |
| `/learn` | write or refresh the project's `.claude/rules/project.md`, after showing you the diff |

## Driving without the desktop

Taking over the desktop to look at an app is the expensive way to do it. The mouse
has to be moved, the window found, the right monitor picked, and whatever the user
was doing is interrupted — all before the first useful pixel. `/drive` and `/shot`
skip it: an app is addressed where it already is.

| surface | read it as text | look at it | drive it |
|---|---|---|---|
| web page | `read_page` | Browser pane | `computer` / `form_input` |
| Windows app | `win.ps1 tree` | `win.ps1 shot` | `win.ps1 click/type/key` |
| Android | `android.js ui` | `android.js shot` | `android.js tap/text/key` |

`win.ps1` captures with `PrintWindow(PW_RENDERFULLCONTENT)`, which asks the window
to draw itself into a bitmap — so a window that is covered, on another monitor,
off-screen or minimised captures exactly the same, and nothing is focused or moved.
Input is `PostMessage` into the window's queue: the mouse never moves and the user
keeps their focus. That is best-effort by nature (Win32 controls take it, games do
not), so posted input is followed by a capture to check it landed.

`android.js` boots the emulator with `-no-window`. There is no window to find at
all, and `ui` returns the screen as a list of labelled points — `tap "Sign in"`
rather than coordinates off a screenshot, at a tenth of the tokens.

### Growing it

`stacks/` holds one note per surface — what it is, the commands, the traps actually
hit. `/drive` reads only the note for the surface in front of it, so a session that
touches a Flutter app never loads the note about Windows message posting.

Five are written: `web.md`, `android.md`, `flutter.md`, `tauri.md` and
`windows.md`. A stack with no note gets driven the hard way once, and `/drive`
then says to write the note, so the next session reads it instead of re-deriving
it.

## Learning the project

The same argument applies to installing, building and testing: the cost is
working it out again. `/learn` writes the answer to `.claude/rules/project.md`,
which Claude Code loads by itself, subagents included. Nothing here injects its
own context. The file is plain markdown: edit it, commit it, delete it.

It is written from two sources:

- **What the repo declares** — `package.json` scripts, Makefile and justfile
  targets, CI `run:` steps, manifests and lockfiles.
- **What has actually run** — a hook after each shell command notes whether a
  build tool passed or failed. A failure followed by a working variant
  (`npm test`, then `pnpm test`) is reported as a lesson.

The log only claims what an exit status can back. A piped, `||`-ed or
backgrounded command is not recorded, because `npm test | head` succeeds when
the tests fail, and a command behind a `#` comment never ran. When a chain exits
non-zero, nothing says which link broke, so
nothing is recorded. The same goes for a command whose folder cannot be pinned
down, such as one behind `cd ..` or inside a subshell.

**Staying current.** `/learn` stamps the file with a hash of the sources it read.
At session start, if scripts, CI, manifests or a major dependency version have
changed since, one line says so. Otherwise the hook is silent and costs no
context. Release and minor version bumps do not count.

**On your machine.** The log is `~/.claude/hands-state/<project>.jsonl`, capped
at 256KB, shared by a repo's worktrees, and never sent anywhere. It holds the
command, folder, time, session id and pass or fail, never output. Only build
tools and scripts are logged, so `curl`, `git` and database clients never are.
Secret-looking arguments and env values are replaced with `…`, which is a
filter and not a guarantee. `HANDS_LEARN_OFF=1` turns both hooks off.

Claude Code's own `/init`, `/run-skill-generator` and auto memory cover first
setup, launch recipes and personal notes. This adds proof from real runs and a
warning when the notes fall behind.

## Detection

First rule that matches wins.

| marker | stack | command | port |
|---|---|---|---|
| `src-tauri/tauri.conf.json` | tauri | `<pm> run tauri dev` | from `build.devUrl`, else 1420 |
| `next.config.*` | nextjs | `<pm> run dev` | 3000 |
| `vite.config.*` | vite | `<pm> run dev` | 5173 |
| `manage.py` | django | `<py> python manage.py runserver` | 8000 |
| a `FastAPI()` app | fastapi | `<py> uvicorn <mod>:<var> --reload` | 8000 |
| `scripts.dev` | node | `<pm> run dev` | — |
| `Cargo.toml` | rust | `cargo run` | — |
| `go.mod` | go | `go run .` | — |
| a compose file | compose | `docker compose up` | — |

`<pm>` comes from the lockfile: bun, pnpm, yarn, else npm. `<py>` is `uv run` on
a `uv.lock`, `poetry run` on a `poetry.lock`, nothing otherwise — a bare
`uvicorn` in a managed project resolves to the wrong interpreter.

Tauri outranks the Next config it contains — `npm run dev` there starts half the
application. A compose file ranks last for the mirror reason: a repo with both a
compose file and a dev server usually wants the dev server.

FastAPI is found by walking, not by a filename list. Any `.py` within four
levels that *assigns* `FastAPI(...)` counts — `from fastapi import FastAPI` and
`def build() -> FastAPI(...)` do not — and the app's real variable name is kept,
so `api = FastAPI()` yields `…:api`. Virtualenvs, `site-packages`, `tests`,
build output and dotdirs are skipped: FastAPI's own source lives in
`site-packages`, and matching it would point uvicorn at the library.

Two apps in one repo are ranked, not raced: shallower wins, then `main.py` >
`app.py` > `server.py` > anything else. A sub-router that builds its own
`FastAPI()` therefore loses to the real entrypoint.

If the guess is still wrong, edit `.claude/launch.json` — a cached config is
never overwritten unless you pass `--fresh`.

## Ports

A stack's default port is a guess, and it is wrong for any repo that moved off
it. Four sources, most explicit first:

1. a `--port` / `-p` flag in the dev script — someone typed that on purpose
2. the framework's own config (`server.port` in `vite.config.*`)
3. `PORT` / `APP_PORT` / `SERVER_PORT` in an env file, resolved in the order the
   tooling resolves them: `.env.development.local`, `.env.local`,
   `.env.development`, `.env`
4. the stack default

Which of 2 and 3 applies depends on what the framework actually reads. Next
reads `PORT` itself, so an env file is a genuine override there. Vite does not,
so its own config outranks the env file. Neither `uvicorn` nor `runserver`
reads `PORT` at all — so when an env file names one, `hands` puts it on the
command line (`uvicorn main:app --reload --port 8080`) rather than reporting a
port the server was never told about.

## Schemes

`http://localhost:<port>` is the right URL until it isn't. A dev server on TLS
answers on the same port but rejects `http://`, so the scheme travels with the
port as a `url` — which is a field of the harness's own launch.json schema, so
`preview_start` opens it correctly too, not just `/shot`.

Two sources: a Tauri `build.devUrl` is already a URL, so it is taken whole; a
Vite config with `server.https` set to anything but `false` yields
`https://localhost:<port>`. Everything else gets the plain http form.

## Monorepos

`.claude/launch.json` lives at the repo root — the git root, not the cwd — so
one file holds every app in the workspace. Each is named for its path, so two
Next apps do not collide on `nextjs`.

The root is tried first and wins when it detects: a turborepo with its own
`turbo run dev` script wants that, not one of its apps. Only when the root is
not runnable does `hands` look in `apps/`, `packages/`, `services/`, `crates/`
and `examples/`. One app found there is used; more than one exits 2 with the
list, and `/up` asks rather than picking. `ops.js scan` prints the list at any
time.

## Starting

Spawning is not starting. A dev server that dies on a syntax error still spawns
happily, so `/up` follows the launch with `ops.js wait <port>`, which polls the
socket until it answers or the timeout runs out. "Started" means the port
answered.

`/restart` exists because the reverse is also true: a kill returns before the
socket is released, and a dev server that finds its port taken picks the next
one silently — so the app comes up somewhere nobody is looking.

## Killing

`/down` kills the listening process **and its children**. That is the point: a
Tauri run has cargo holding the app binary as a child, and killing the listener
alone leaves the webview running to fight the next `/up`.

Ports below 1024 are refused unless `--force` is passed, and pids 0 and 4 are
never touched — killing pid 4 on Windows bluescreens the machine.

`/down --all` kills every port cached for the workspace, deduplicated. It only
knows apps that have been detected at least once, so `/procs` remains the check
for anything started outside `hands`.

## Check

```bash
node ops.js selftest
```

```bash
node profile.js selftest
```

The second covers the stamp, what an exit status is allowed to prove, redaction
and the lesson pairing. The first asserts the detection table, the port precedence rules, TLS scheme handling,
the monorepo scan and naming, the launch.json round-trip, the Docker port parse,
and that a port is read off the end of an address — so `:3000` never matches
`:13000` and an IPv6 address, which is nothing but colons, still resolves.
