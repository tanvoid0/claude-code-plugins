---
name: merge
description: Review uncommitted changes, unmerged branches and worktrees, merge what is ready into the base branch, and clean up what has landed — one grouped question, then no more stops.
argument-hint: "[base branch] [--fetch]"
disable-model-invocation: true
---

# merge

Land what is finished, tidy what has landed, and leave everything else exactly
where it was. One survey, one batch of questions, then work through it without
stopping again.

The script is `survey.js`, next to this SKILL.md. Call it by this skill
directory's absolute path (`$CLAUDE_PLUGIN_ROOT` is not set in the shell).

## 1. Survey

Run from the repo, passing `--base <branch>` if `$ARGUMENTS` names one and
`--fetch` if it says so:

```bash
node "<this skill's directory>/survey.js"
```

It prints the base and how far it is from its remote, the main checkout's
uncommitted files, stashes, every branch (merged, squashed, pr-merged or
unmerged, with ahead/behind, unpushed commits, PRs and worktree), and every
worktree, each with a proposed action. Do not re-derive any of it with your own
git commands.

If it fails with `no base branch found`, ask the user which branch is the base
and run it again with `--base <branch>`. That one question comes before the
batch in step 3. Never pick the checked-out branch for them.

If there is nothing to do — no uncommitted files, nothing unmerged, nothing to
tidy — say so in one line and stop.

## 2. Review before asking

The user should decide with the facts in front of them, so look first:

- **Uncommitted files** (`→ review`): `git diff --stat`, then read the diff.
  Flag what should not be committed: secrets, debug output, stray large or
  generated files, unfinished edits. Draft a commit message from it.
- **Unmerged branches** (`→ ask`): `git log --oneline <base>..<branch>` and
  `git diff --stat <base>...<branch>` for each. Say in one line what each does
  and whether it looks finished. A diff with real logic in it and a `crew:reviewer`
  agent available → have it review the branch rather than reading it all here.
- **Worktrees to ask about** (`→ ask: detached HEAD` or `ignored files`): for a
  detached one, `git log --oneline <base>..<commit>`. For ignored files, get
  their names; if the list says `and N more`, `--json` has all of them under
  `precious`.
- **The check.** Find the command that proves the base still works: the project's
  `CLAUDE.md`, `.claude/rules/project.md`, or the obvious one for the stack
  (`npm test`, `cargo test`, `pytest`). If there is none, that is a question.

## 3. Ask once

One AskUserQuestion call, every decision in it, each option with your
recommendation first. Only what applies:

1. **Uncommitted changes** — commit (with your drafted message) / stash / leave
   them and merge nothing into this checkout.
2. **Which branches to merge** (multi-select) — name each with its one-line
   summary. More than four: offer the ones that look finished, and say the rest
   are kept unless named under Other.
3. **How** — merge commit (recommended: history stays true) / squash / and
   whether to push the base when done (default: do not push).
4. **Cleanup** — remove what has landed (merged branches, clean worktrees,
   stale entries) / keep everything. A worktree marked `ask` gets its own option
   that says what would be lost, with the ignored files named.

State the check command in the question text rather than asking for it, unless
you could not find one. Branches with an open PR are kept unless the user picks
them. Anything marked `skip` is not offered.

After this, do not stop to ask again. Anything that cannot proceed safely is
skipped and reported at the end.

## 4. Merge

From the main checkout, which must be on the base with no uncommitted changes
(commit or stash first, as answered; if the answer was "leave them", skip merging):

```bash
git switch <base>
git merge --no-ff --no-commit <branch>     # or: git merge --squash <branch>
```

Then run the check, with the merge staged but not committed.

- **Passes** → `git commit` (a squash gets a message summarising the branch).
- **Fails** → `git merge --abort` (after a squash, `git reset --merge`), keep
  the branch, record the failing output's last lines, go on to the next one.
- **Conflicts** → `git merge --abort` and keep the branch. Do not resolve
  conflicts unless the user asked for that in step 3.

One branch at a time, so a failure names its cause.

## 5. Clean up

If cleanup was chosen, hand the landed items to the script. It re-checks each
one and refuses anything unsafe — a dirty, locked or in-use worktree, one with
ignored files outside build and dependency folders, a detached one whose commits
are on no branch, a branch with commits not in the base:

```bash
node "<this skill's directory>/survey.js" tidy --base <base> --worktree <path> --branch <name> --prune
```

Repeat `--worktree` and `--branch` as needed. Remove worktrees before their
branches. Branches merged in step 4 are now landed, so include them.

Never delete branches or worktrees with raw git commands, and never use
`--force`, `-D` or `reset --hard` yourself: the script is the only thing that
deletes, because it checks first. A refusal is reported, not worked around.

`--allow-ignored` only after the user has seen the file names and said yes to
losing them. It covers every worktree in the call, so run it as a separate call
naming only those worktrees.

Remote branches are left alone unless the user asked; then
`git push origin --delete <branch>` for landed ones only.

## 6. Report

Run the survey again, then report in a few lines: what was committed, merged
(with the check result), deleted, and kept — and for each kept or skipped item,
why and what would unblock it. Push only if the user chose that in step 3.
