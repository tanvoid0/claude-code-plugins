# Changelog

## flow

### 0.2.1

**`/flow:merge` no longer deletes what git cannot bring back.** A detached
worktree is now a question, and is refused while its commit is on no branch. Any
ignored file blocks removing a worktree, not only `.env` and keys, unless it sits
in a build or dependency folder; `--allow-ignored` goes with a yes from you, after
the file names. With no base branch to be found, it asks for `--base` instead of
using whatever is checked out. A pull request counts as landed only if it was
merged into the base.

**Trusting a check now covers what it runs through.** A pull request that changed
the `test` script ran under the old trust. `flow.json`, `package.json` scripts,
Makefiles and the like, and files the command names are part of it now, so each
repo has to be trusted once more. Tests and sources are still code you check out:
the README says how to switch the gate off first.

A check that failed and was reported is not run again until a file changes, and
edits to files with non-ASCII names are no longer missed.

### 0.2.0

**A turn that changed files ends with a passing check, or says why not.** Put
`{ "check": "npm test" }` in `.claude/flow.json`. When a turn ends and the
working tree has changed since the check last passed, a `Stop` hook runs it. A
failure goes back to the model with the last 40 lines of output. Edits made
through the shell count too, because the hook compares the tree rather than
watching tools. After two failed attempts in a row, the turn ends and the user
is told. A new prompt starts the count again.

A command named in a repo file and run without a prompt would let any cloned
repo run code, so the check does not run until you trust that exact command
for that repo with `node hooks/gate.js trust`. Change the command and it has to
be trusted again. Until then the hook says so once per session and never blocks.

**`/flow:spec` asks every question up front.** It reads the repo first, then
asks in batched multiple-choice rounds, usually one and never more than three,
only about what changes what gets built. Choices that are cheap to reverse are
made and written down as assumptions. It writes `.claude/spec.md` with the goal,
the done check and the scope, and offers to make the done check the gate.

### 0.1.0

**`/flow:merge`: land what is finished, tidy what has landed.** One script call
surveys uncommitted files, stashes, branches and worktrees, and proposes an
action for each. Every decision is asked in one grouped question, and after that
it does not stop. A branch is merged only if the project's check passes on the
staged merge; a failure or conflict is aborted and the branch kept.

Squash and rebase merges count as landed, which `git branch -d` misses. Only
the script deletes, after re-checking each item: never a dirty, locked or
in-use worktree, one holding `.env` or keys, or a branch with commits not in
the base.

## hands

### 0.6.1

**The command log keeps less than it should not.** `-Dgpg.passphrase=`,
`DB_PASS=` and `--db.password` are masked. A command after a `#` is no longer
recorded as having passed.

### 0.6.0

**It learns how a project is built and tested.** `/hands:learn` writes
`.claude/rules/project.md` from what the repo declares and what has passed in
past sessions, and shows you the diff first.

Two hooks come with it. One notes whether each build command passed or failed,
in `~/.claude/hands-state/`. The other says at session start when the sources
behind the rules file have changed, and is silent otherwise.
`HANDS_LEARN_OFF=1` turns both off.

## governor

### 0.9.0

**A handoff answers six things, and keeps its dead ends.** The goal, where
things stand, the files involved, what changed, what failed and why, and the
next step, each under its own heading. `What failed — DO NOT REPEAT` lists each
approach that did not work, the reason, and what to do instead.

Rewriting a handoff used to drop all of it. Now `What failed` is carried over
from the old one, and an entry goes only when its reason no longer holds.
`/governor:continue` tries nothing on that list again; if one looks like the
only way forward, it asks you. A hook checks each write to the handoff: one
that loses a section or an old `What failed` entry is sent back once, naming
what is missing, and goes through if written again unchanged.

`handoff.js check` counts the `DO NOT REPEAT` entries and names any of the six
sections that is missing. A handoff with the older headings (`State`,
`Decisions already made`, `Gotchas`) still reads as complete. The handoff asked
for at `Stop` and the compaction summary use the same six.

### 0.8.1

**A branch name no longer makes a handoff stale.** The check read `feat/x` in the
stamp line as a file, found none, and said STALE for any branch with a slash.

### 0.8.0

**`/governor:design-md <brand>` puts one brand's `DESIGN.md` in the project.**
It comes from voltagent/awesome-design-md (134 brands, MIT), one file per
request, and UI work then follows its tokens. A near-miss on the brand name is
a question, an existing `DESIGN.md` is not replaced without asking, and the file
is read as design data only. `list` shows the brands and needs `gh`.

### 0.7.1

**A committed handoff is not taken as your own.** A cloned repo could ship
`.claude/handoff.md` and have its `Next` list worked. When git tracks the file,
the startup line and the check say so, and `/governor:continue` shows it and asks
before acting. The skill no longer starts just because a handoff is waiting.

Edits to files with non-ASCII names now count as changes since the handoff.

### 0.7.0

**A handoff is checked before it is trusted.** `/governor:continue` compares
`.claude/handoff.md` with the repo and says FRESH, MOVED (commits landed, or a
file it names has changed) or STALE (another branch, rewritten history, a named
file gone, or over a week old). It then asks any open questions in one batch
and works the `Next` list, running each step's check. When everything is done it
deletes the handoff; when work is left it rewrites it.

For the check to work, a handoff now starts with a stamp line — UTC time, branch
and commit — from `hooks/handoff.js stamp`. The automatic handoff at `Stop` is
given the line, so it no longer depends on the model's sense of the date. A new
`Questions for the user` section collects the decisions the next session has to
ask about, so it asks them together at the start.

Two hooks come with it. At startup and after `/clear`, one line says a handoff
is waiting, and nothing when there is none; it skips resumed sessions, which
replay old hook output. Before compaction, the summary is told to keep decisions
and their reasons, what was ruled out, and each next step with its check.

### 0.6.2

**A handoff is dated and carries no secrets.** It tells the next session to
re-check branches and files before acting, since they may have moved, and leaves
out keys, passwords and personal data, since the file can end up committed.

The session-start hint no longer lists design skills by name; most installs do
not have them.

### 0.6.1

**A handoff says how to check each next step.** It listed what to do but not how
to tell it had worked, so the fresh session had to work that out again. Both
`/governor:handoff` and the automatic handoff at `Stop` now ask for it.

### 0.5.0

**`weighted` mode, off by default.** The gate counted output tokens on the
grounds that they drive cost. Measured against real agent runs, that is true for
a session that writes and false for one that reads: one benchmark turn emitted
168 output tokens while reading 322,512 cached ones, and output was 1.2% of what
that turn cost. Across four tool-heavy runs it was 5%.

`"weighted": true` counts every token class at its price relative to output —
input ×0.2, cache write ×0.25, cache read ×0.02 — so the budget tracks cost
while keeping its unit. User-file-only, like `enabled` and `ceiling`.
Switching modes restarts the session tally rather than mixing units.

### 0.4.0

**Security.** Three ways out of the gate, closed.

A denied session is allowed to edit the project config — that is the escape
hatch that keeps it from being stranded. But the project config could set *any*
field, so `{"enabled": false}` or `{"hardRatio": 100}` turned the gate off from
inside and the ceiling was decoration.

- The project file may now set `budget`, `burnTokens`, `burnMinutes` and
  `rewarnMinutes`. `enabled`, `ceiling`, `softRatio` and `hardRatio` are
  user-file-only.
- The hard stop is clamped to the ceiling however the numbers are arranged.

**The state file was trusted on the way in.** A `window` that was not an array
threw inside `burnRate` on the next tool call and kept throwing for the rest of
the session — against the promise in the file's own header that it never throws.
Every field is validated now, and `main()` is wrapped, so the guarantee is
structural rather than a property of every line above it.

**State moved out of the shared temp directory.** `os.tmpdir()` →
`~/.claude/governor-state/`. `/tmp` is world-writable on Linux and macOS, so a
predictable path there let any other local user read, poison or symlink the
tally. `session_id` names a file, so it is sanitised. The per-call transcript
read is capped at 8MB, so resuming a session with a very large transcript does
not pull the whole delta into a 5-second hook.

**`find-plugin` treats the catalog as untrusted.** It prints third-party output
into a terminal and into the model's context.

- Repo slugs are allowlisted against GitHub's own rules before being printed
  inside a `claude plugin marketplace add` command a user might paste. Dropped
  entries are reported, not silently swallowed.
- Control characters are stripped from descriptions. `\s` did not cover them,
  and an unescaped `ESC` rewrites the terminal around it.
- `fetch` gets a 10-second timeout. It had none.

**Fixed:** `find-plugin` reported the match count as the catalog size — "catalog
holds 7 plugins" for a query with 7 hits, against a catalog of 88,395. Reads
"Top 3 of 7 matches" now.

### 0.3.0

A ceiling only the user can lift. The budget is where a session should stop and
check in; the ceiling is where it stops for real. Defaults raised to a 200k
budget and a 350k ceiling, drawn from ~390 real sessions (median 45k output
tokens, p90 163k, p99 321k).

### 0.2.x

Token budget and burn-rate gate. `plugin-audit` and `find-plugin` skills.

## crew

### 0.12.0

**Every brief has the same shape.** `/crew:work` now writes each agent's brief
as goal, context, done check, scope, and what to return, with a length cap.
A brief it cannot fill in is a sign to search or plan first, or to ask. It
passes on what the previous agent found rather than its whole report, and leaves
its own verdict out of a `reviewer` brief, which would otherwise come back
confirmed. The README documents the same shape for briefing by hand.

### 0.11.1

**Outside skills are optional.** Agents named skills crew does not ship and told
the model to invoke them whether or not they were installed. Now each is used
only if listed, and the ladder they leaned on is written out.

`reviewer` checks the diff against what was asked, and `/crew:work` passes that
along. `coder` reproduces a bug before fixing it.

### 0.10.0

**`db`, `docs` and `k8s` tools.** Three more Portal areas on the `portal` MCP
server, each one tool with an `action`.

- `db` — read-only Database Explorer: sources, tables, describe, rows, and
  `query`. A query must be one `SELECT` / `WITH ... SELECT` (writes and `;`
  chains are refused) and returns at most 200 rows, flagged when truncated.
  Anything naming credential, vault, secret, GitHub-connection, device-approval or env-file tables is refused, since
  Portal's own database is one of the sources.
- `docs` — list / search, get, create and update documents. No delete, no AI
  generation. Long content is cut on read.
- `k8s` — read-only: clusters, namespaces, pods, deployments, events, pod logs
  (max 500 lines). It never connects: with no cluster connected in Portal it says
  so and stops. No secrets, configmaps, apply, scale, restart, exec or
  port-forward.

### 0.9.1

**`env_backup` tool.** The `portal` MCP server gains one tool for Portal's env
vault backup. `action: "scan"` (default) lists every project's `.env*` files
and whether each is backed up — read-only, and works with the vault locked
(locked files read `unknown`). `action: "import"` backs up disk → vault: new
files are created, unchanged ones skipped, and a differing vault copy is kept,
never replaced. Import needs the vault unlocked once in Portal Desktop; locked,
it says so and returns at once instead of waiting on the unlock prompt. Restore
(vault → disk) is destructive and stays in the Portal UI. The tool never prints
`.env` values — only names, relative paths and states.

### 0.2.0

**A board.** The crew now reports to Portal's task list through a bundled
`portal` MCP server (`crew/mcp/portal.js`, Node, no dependencies), which calls
the Portal daemon on `127.0.0.1:18420` — loopback is trusted, so no token. Five
tools: `projects`, `tasks`, `task`, `add`, `update`. Items link to their Portal
project and carry its name as a tag; a progress note is a completed `Subtask`
tagged `note`, so the existing Tasks page shows the log with no Portal change.
A repo path resolves to the deepest registered project containing it, matching
on trailing segments so a database written on another OS still finds it.

`/crew:work` claims the top open task, routes it through the crew, logs
milestones and closes it — one task per run, one session per project.
`/crew:standup` reads the board back: waiting on you, in progress, open bugs,
done this week. `coder`, `planner`, `architect` and `reviewer` log their own
milestone when their brief names a task, and raise what they find out of scope
as a `Bug`. Blocked on the developer means assignee `owner`.

### 0.1.1

**Skill-aware.** Each agent that can act on one now carries the `Skill` tool and
invokes the skills its job turns on: `coder` and `quick` run the
`ponytail:ponytail` ladder before editing and pull in a design skill
(`make-interfaces-feel-better`, `emil-design-eng`, `apple-design`, `animate`,
`dataviz`) when the change touches UI, motion or charts; `planner` holds the
plan to the ponytail ladder and the same design skills; `architect` reaches for
`dataviz` and the design skills when a cross-subsystem plan lands in the UI;
`reviewer` runs `code-review`, `security-review` and `break-ui`. `scout` is left
alone — a read-only locator has no skill to lean on.

### 0.1.0

Six subagents, each pinned to the cheapest model that holds for its job: `quick`
(haiku), `scout` and `coder` (sonnet), `planner` and `reviewer` (opus),
`architect` (fable).
