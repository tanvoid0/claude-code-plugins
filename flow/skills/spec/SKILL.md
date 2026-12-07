---
name: spec
description: Before starting a task whose goal, scope or finish line is unclear, interview the user in batched multiple-choice rounds and write .claude/spec.md with the goal, the check that proves it done, and what may be touched — so the work can then run without stopping to ask.
argument-hint: "<what you want built or changed>"
---

# spec

A task stops halfway when a question surfaces that could have been asked at
the start. Ask them all up front, in as few rounds as possible, and write the
answers down where the rest of the work — and any later session — can find them.

Skip this if the task is already clear: a named file, a stated outcome, an
obvious way to check it. Then just do it.

## 1. Look before asking

Read enough of the repo to answer what it can answer: the code around
`$ARGUMENTS`, `CLAUDE.md`, `.claude/rules/project.md`, the test setup. A
question the repo answers is a question you should not ask. Delegate a wide
search to a read-only agent (`crew:scout` or `Explore`) so only its summary
lands here.

## 2. Ask in rounds

Each round is **one** AskUserQuestion call with up to four questions, each with
2–4 options and your recommendation first, labelled `(Recommended)`. Usually one
round is enough; never more than three.

Ask only what changes what you will build:

- **Outcome** — what the user sees or can do when it is finished.
- **Done check** — the command or observation that proves it. Offer the ones
  you found (`npm test`, a new test for this behaviour, a page that renders).
- **Scope** — what may be touched, and what must not: public APIs, schemas,
  dependencies, files someone else owns.
- **Irreversible or outward-facing choices** — data migrations, published
  interfaces, anything sent to other people.

Everything else is not a question. A choice that is cheap to reverse (a name, a
file layout, which of two equivalent libraries) you make, and write down as an
assumption.

## 3. Write `.claude/spec.md`

Short — under ~40 lines. Overwrite any earlier one.

```markdown
# Spec — <one-line goal>

## Done when
- <check: a command and its expected result, or what to look at>

## Scope
- May change: <paths, areas>
- Must not change: <paths, interfaces, dependencies>

## Decisions
- <question> → <answer> (user)
- <choice> → <what you chose> (assumed; cheap to change)

## Out of scope
- <what was explicitly left for later>
```

Add `.claude/spec.md` to `.gitignore` unless the user wants it committed.

## 4. Offer the gate

If `Done when` has a command, and `.claude/flow.json` does not exist yet,
offer to write `{ "check": "<command>" }` there. Then the flow plugin runs that
check at the end of every turn that changed files, and sends a failure back
before the turn can end. Say plainly that it will not run until the user trusts
it themselves, by running this from the repo:

```bash
node "<this skill's directory>/../../hooks/gate.js" trust
```

Do not run that command yourself. Trusting a command that runs without a prompt
is the user's call.

## 5. Go

Report the spec in three lines — goal, done check, assumptions — and start the
work in the same turn. From here, follow the spec: a new question that only the
user can answer goes into a single batch at a natural checkpoint, not one at a
time. If one cannot wait, ask it with your recommendation, and carry on with
everything that does not depend on it.
