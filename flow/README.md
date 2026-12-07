# flow

Agents leave work lying around. A worktree per subagent, a branch per attempt,
a stash from before the last `/clear`. Claude Code keeps any worktree with
changes or commits and has no step that merges them back, so they pile up until
someone spends an afternoon with `git branch -vv` working out which ones are
safe to delete.

`/flow:merge` does that afternoon in one pass.

## What it does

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

## What counts as landed

`git branch -d` and `git branch --merged` only recognise a branch whose tip is
an ancestor of the base. Squash merges and rebases, which is how most pull
requests land, leave every such branch looking unmerged forever.

The survey calls a branch landed if any of these hold, against the local base
and its remote-tracking branch:

| state | test |
|---|---|
| `merged` | the tip is an ancestor of the base |
| `squashed` | `git cherry` finds every commit's patch in the base, or the whole branch squashed onto its merge base matches one commit there |
| `pr-merged` | GitHub says a PR from this branch was merged at exactly this tip (needs `gh`) |

## What it will not delete

The rules live in the script, not the prompt, so they are checked against the
repo as it is at the moment of deletion. `tidy` refuses:

- the main checkout, and the worktree it is running in
- a locked worktree, since an agent or another session may be using it
- a worktree with any uncommitted or untracked file
- a worktree holding ignored files git cannot restore — `.env`, keys,
  `*.local` — unless you pass `--allow-ignored`. `git worktree remove` would
  take them with it.
- a branch with any commit not in the base, a branch checked out anywhere, and
  the base itself

No `--force`, ever. Branches are deleted with `-D` only after the script has
confirmed their content is in the base. That is needed because `-d` misses
squash merges. Remote branches are left alone unless you ask.

## Install

```bash
claude plugin marketplace add tanvoid0/claude-code-plugins
```

```bash
claude plugin install flow@tanvoid0
```

## Check

```bash
node skills/merge/survey.js --selftest
```

It builds a throwaway repo with a merged, a squash-merged, an unmerged and an
empty branch, plus a clean, a dirty, a locked and a `.env`-holding worktree.
It checks each is classified correctly, then asks `tidy` to delete all of them
and checks that only the safe ones go.

## Notes

`survey.js` uses git and Node's standard library. With `gh` installed and signed
in, it adds one `gh pr list` call to the survey, which shows open PRs and
catches PR merges; without `gh`, it says PRs were not checked. `--fetch` runs
`git fetch --prune` first, which updates remote-tracking refs and never touches
local branches.
