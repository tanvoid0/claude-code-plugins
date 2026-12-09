---
name: handoff
description: Write a copy-pasteable handoff so unfinished work can continue in a fresh session instead of an expensive one. Use when the user says handoff, hand over, wrap up, /clear but keep the context, continue this tomorrow, or when a session has grown too big to keep working in.
---

# handoff

A long session is expensive because every turn re-reads all of it. The way out
is a fresh session — but only if the state survives the jump. That is this file.

Write `.claude/handoff.md` in the project root. It answers six things, in this
order: the goal, where things stand, the files involved, what changed, what
failed and why, and the next step. Keep it under ~80 lines: a handoff nobody
reads costs more than it saves.

**Updating one.** If `.claude/handoff.md` already exists, read it before
overwriting. Five of the six sections are rewritten from scratch, because they
describe the present, not a history. `What failed` is the exception: it is the
only part that gets more valuable with age. Carry each of its entries over
word for word, add this session's, and drop one only when its reason no longer
holds (say which, and why, when you tell the user).

First get the stamp line, from the script two levels up from this skill's
directory (use the absolute path; `$CLAUDE_PLUGIN_ROOT` is not set in the shell):

```bash
node "<this skill's directory>/../../hooks/handoff.js" stamp
```

It prints `Written <UTC time> on branch <branch> at <commit>.` Put it under the
title exactly as printed: `/governor:continue` checks the repo against it, and a
hand-typed date is one it cannot read. If the script is not to hand, write
`Written <YYYY-MM-DD HH:MM> UTC.` instead.

```markdown
# Handoff — <one-line goal>

<stamp line> True then: check branches, files and PRs before acting.

## Goal
<1-2 lines: what the user wants, and what "done" looks like>

## Where things stand
<2-4 lines: what works now, what is half-done, what is untouched>

## Files involved
- `path/to/file.ext:120` — what it does, what is left in it

## What changed
- <edit or decision> — because <reason>. Do not re-litigate.

## What failed — DO NOT REPEAT
- <what was tried> — failed because <why>. Instead: <what works, or what is still open>

## Next
1. <the first concrete action the next session should take>
   - Check: <command and expected result, or what you should see>
2. ...

## Questions for the user
- <a decision only the user can make, with your recommended answer>
```

Keep the six headings as written: `handoff.js check` looks for each and says
which are missing, and counts the `What failed` entries so the next session
reads them first. `Questions for the user` is the only optional section.

Rules that make it worth its tokens:

- **Write for someone with no memory of this conversation.** No "as discussed",
  no "the file we looked at" — paths, names, line numbers. Paths go in
  backticks: the check looks for each one and reports any that went missing.
- **Changes with their reasons.** `What changed` holds this session's edits and
  the decisions behind them. The expensive part of a session is not the edits,
  it is the reasoning that chose them. A next session that re-derives it pays
  twice.
- **Failures with their causes.** One bullet per dead end: what was tried, the
  error or observation that killed it, and what to do instead. "Tried X, did
  not work" is not enough: without the why, the next session cannot tell a
  dead end from bad luck and tries it again. Anything that wasted time goes
  here too. If nothing failed, keep the heading and write `Nothing failed.` as
  a plain line, not a bullet.
- **Next steps as actions, not topics.** "Wire `AiChatExport` into
  `ai_assistant_page.dart`" beats "continue the chat export work".
- **Every next step gets a check.** Otherwise the next session has to work out
  what "done" looks like. If there is no way to check one, say that.
- **Open questions in one place.** The next session asks them together, before
  it starts, rather than stopping halfway for each. Leave the section out if
  there are none.
- **No secrets.** Leave out keys, tokens, passwords and personal data; say where
  they live instead. This file can end up committed.
- **Do not summarise the conversation.** Nobody needs the narrative, only the
  position.

Then tell the user, in one line, that it exists and that a fresh session picks
it up with `/governor:continue`.

If nothing is outstanding, do not write the file — say the work is done.

Add `.claude/handoff.md` to `.gitignore` if the project does not already ignore
it, unless the user wants it committed for a teammate.
