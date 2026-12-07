# flow

Three things that cut the stops in a session: ask everything up front
(`/flow:spec`), let the project's check say when a turn is done (the Stop
gate), and land and tidy the branches agents leave behind (`/flow:merge`).

## `/flow:merge`: land what is finished

Agents leave work lying around. A worktree per subagent, a branch per attempt,
a stash from before the last `/clear`. Claude Code keeps any worktree with
changes or commits and has no step that merges them back, so they pile up until
someone spends an afternoon with `git branch -vv` working out which ones are
safe to delete.

`/flow:merge` does that afternoon in one pass.

### What it does

1. **Survey.** `survey.js` prints everything not yet on the base branch in one
   call: uncommitted files, stashes, each branch, each worktree, with a proposed
   action for each. One script call instead of the dozen git commands a model
   would run to build the same picture, and the output is the only thing that
   lands in context.
2. **Review.** The uncommitted diff is read for things that should not be
   committed. Each unmerged branch is summarised in one line, and a branch with
   real logic in it goes to a reviewer agent when one is installed.
3. **Ask once.** Every decision goes in one grouped question: what to do with the
   uncommitted changes, which branches to merge, how, and whether to clean up.
   After that it does not stop again.
4. **Merge.** Each branch is merged with `--no-commit`, the project's check runs
   on the staged result, and only a passing merge is committed. A failure or a
   conflict is aborted, and the branch is kept and reported.
5. **Clean up.** `survey.js tidy` removes worktrees and deletes branches, after
   re-checking each one.
6. **Report** what was merged, deleted and kept, and why.

It is user-invoked only (`disable-model-invocation`), so it costs nothing in
context until you type it, and it never runs on its own initiative.

### What counts as landed

`git branch -d` and `git branch --merged` only recognise a branch whose tip is
an ancestor of the base. Squash merges and rebases, which is how most pull
requests land, leave every such branch looking unmerged forever.

The survey calls a branch landed if any of these hold, against the local base
and its remote-tracking branch:

| state | test |
|---|---|
| `merged` | the tip is an ancestor of the base |
| `squashed` | `git cherry` finds every commit's patch in the base, or the whole branch squashed onto its merge base matches one commit there |
| `pr-merged` | GitHub says a PR from this branch was merged into the base at exactly this tip (needs `gh`) |

The base is what `--base` names, else the branch `origin/HEAD` points to, else
`main`, `master`, `trunk` or `develop`. With none of those, the script stops and
asks for `--base` rather than measuring against whatever is checked out.

### What it will not delete

The rules live in the script, not the prompt, so they are checked against the
repo as it is at the moment of deletion. `tidy` refuses:

- the main checkout, and the worktree it is running in
- a locked worktree, since an agent or another session may be using it
- a worktree with any uncommitted or untracked file
- a detached worktree whose commit is on no local or remote branch, and `--prune`
  while a missing worktree is in that state
- a worktree holding any ignored file, unless you pass `--allow-ignored`.
  `git worktree remove` would take it with it. Files under `node_modules`,
  `dist`, `build`, `target`, `.venv`, `venv`, `__pycache__`, `.next`,
  `coverage`, `.turbo`, `.dart_tool`, `.pytest_cache` and `.mypy_cache`, at any
  depth, do not count.
- a branch with any commit not in the base, a branch checked out anywhere, and
  the base itself

No `--force`, ever. Branches are deleted with `-D` only after the script has
confirmed their content is in the base. That is needed because `-d` misses
squash merges. Remote branches are left alone unless you ask.

## `/flow:spec`: ask everything up front

A task stops halfway when a question comes up that could have been asked at the
start. `/flow:spec <task>` reads the repo first, so it does not ask what the code
already answers. Then it asks in rounds of up to four multiple-choice questions,
each with a recommended answer. Usually one round is enough, and it never asks
more than three.

It asks only about the outcome, the check that proves it done, what may and may
not be touched, and anything irreversible. Choices that are cheap to change are
made and written down as assumptions.

The answers go in `.claude/spec.md`, which a later session or a handoff can
point to. The model may invoke it on its own when a task is unclear, and skips it
when the task is already clear.

## The Stop gate: done means the check passed

Opt-in, per project:

```json
{ "check": "npm test", "timeout": 300 }
```

in `.claude/flow.json`. When a turn ends, the hook compares the working tree
with the state in which the check last passed, or with the tree as the session
found it. If anything changed, it runs the check.

| result | what happens |
|---|---|
| nothing changed | nothing runs: a turn that only answered a question costs nothing |
| check passes | the turn ends |
| check fails | the turn is sent back with the last 40 lines of output |
| fails twice more | the turn ends anyway, and you are told it still fails |
| nothing changed since you were told | nothing runs until a file does change |

Comparing the tree instead of watching `Edit` and `Write` means changes made
through the shell count too. The two-block cap bounds the loop even when
`stop_hook_active` does not reach the hook, and a new prompt from you starts a
fresh count.

**Trust.** A command in a repo file that runs without a prompt is a way for any
repo you clone to run code. So the gate runs nothing until you trust that exact
command for that repo:

```bash
node <plugin>/hooks/gate.js trust
```

Run it from the repo. Trust is kept in `~/.claude/flow-trust.json` as a hash of
the repo path, the command, `.claude/flow.json` and what the check goes through:

- the `scripts` of `package.json`, and `Makefile`, `justfile`, `Taskfile.yml`,
  `pyproject.toml` and `composer.json`, at the root and in any folder the command
  names (`cd web && npm test`)
- any existing file the command names, apart from a `>` redirect target

`trust` prints the files it covered. Change one, whether you, a checkout or
Claude did it, and the gate stops running until you trust it again. Until then,
the hook tells you and never blocks. A check that rewrites a file it names would
ask every time, so do not name an output file. `/flow:spec` offers to write
`flow.json`, but never runs `trust` for you.

**What trust does not cover.** Test files and sources are code too, and so is
configuration a tool reads by itself (`conftest.py`, `jest.config.js`,
`build.rs`, `.npmrc`) and scripts in other workspace packages. **A trusted check
runs whatever you check out.** Before checking out code you do not trust, such
as a stranger's pull request, switch the gate off:

```bash
claude plugin disable flow@tanvoid0
```

Then start a new session; `claude plugin enable flow@tanvoid0` turns it back on.
Deleting `~/.claude/flow-trust.json` works at once, in running sessions too, but
means trusting every repo again.

## Install

```bash
claude plugin marketplace add tanvoid0/claude-code-plugins
```

```bash
claude plugin install flow@tanvoid0
```

## Check

```bash
node skills/merge/survey.js --selftest && node hooks/gate.js --selftest
```

It builds a throwaway repo with a merged, a squash-merged, an unmerged and an
empty branch, plus clean, dirty, locked, detached and ignored-file worktrees.
It checks each is classified correctly, then asks `tidy` to delete all of them
and checks that only the safe ones go.

## Notes

`survey.js` uses git and Node's standard library. With `gh` installed and signed
in, it adds one `gh pr list` call to the survey, which shows open PRs and
catches PR merges; without `gh`, it says PRs were not checked. `--fetch` runs
`git fetch --prune` first, which updates remote-tracking refs and never touches
local branches.
