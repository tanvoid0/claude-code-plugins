# crew

Six subagents, each pinned to the cheapest model that holds for its job.

| agent | model | when |
|---|---|---|
| `quick` | haiku | mechanical, target already named. Typo, value change, rename, run a check. |
| `scout` | sonnet | "where does X live", "what would this touch". Read-only, returns file:line. |
| `coder` | sonnet | implementation against a settled plan or a clear task. |
| `planner` | opus | single-subsystem plan, bug-fix strategy. Read-only. |
| `reviewer` | opus | review a diff with real logic in it. Read-only. |
| `architect` | fable | spans subsystems, migrations, wire contracts. Read-only. |

Search before planning, plan before editing, review anything with a branch or a
loop in it. An agent handed work below its tier names the right agent and hands
back rather than doing it anyway.

The bodies are repo-agnostic: they defer to whatever `CLAUDE.md` the project
supplies for commands and conventions. A project's own
`.claude/agents/<name>.md` overrides the plugin file of the same name — put
repo-specific rules there.

Some bodies name skills crew does not ship (`ponytail`, `break-ui`,
`make-interfaces-feel-better`, `emil-design-eng`, `apple-design`, `animate`). All
are optional: an agent uses one when it is installed and works without it when
not.

## Briefing an agent

An agent starts with none of the conversation, so its brief is everything it
knows. Vague briefs are the documented cause of duplicated and misdirected
subagent work. `/crew:work` uses this shape for every brief, and it works just as
well by hand:

```
Goal: <the outcome, in one sentence>
Context: <paths, decisions made and why, what was ruled out>
Done when: <the command and expected result, or what to look at>
Scope: <what it may change; what it must not>
Return: <what you need back, and a cap, e.g. "file:line list, under 30 lines">
```

The `Return` cap matters as much as the rest. A report the size of the work
it summarises lands in the parent's context and is re-read on every turn after
it. Leave your own verdict out of a `reviewer` brief: an agent told what to
expect tends to report it back.

## Board

The crew reports to Portal's task list, so you can see what is going on without
reading transcripts. A bundled MCP server (`mcp/portal.js`, Node 22+, no
dependencies) calls the daemon Portal runs on `127.0.0.1:18420`; set
`PORTAL_URL` to point elsewhere. Portal has to be running — the tools say so
plainly when it is not.

| tool | does |
|---|---|
| `projects` | Portal projects, filtered by name or path. |
| `tasks` | One project's board, or every project's with `project: "*"`. |
| `task` | One task: description, plan steps, progress log. |
| `add` | New item. `Bug` to raise an issue, `Subtask` + `parent_id` for a plan step. |
| `update` | Change status / assignee / priority, and append a progress note. |
| `run` | Run a command in a project through Portal (shows in Action Runs, tagged `mcp:<client>`); waits and reports success / failure / **stopped by the user**. Needs a Portal build with run tagging. |
| `run_status` | Status + output tail of a run by id. |
| `pipelines` | A project's pipelines, or one pipeline's steps and variables (`id`). |
| `pipeline_run` | Start a pipeline, wait, report per-step result and the failed step's output. Honours **stopped by the user**. |
| `pipeline_status` | One execution by `execution_id`, or a pipeline's recent executions by `pipeline_id`. |
| `pipeline_cancel` | Stop a running execution. |
| `run_cancel` | Stop a running Action Run by id. |
| `env` | Machine env var names (user/system scope); values hidden unless `name` + `reveal`. Read-only. |
| `sdks` | Installed + active versions per manager; `available: true` lists installable ones. |
| `sdk_install` / `sdk_switch` | Install a version, or make one active, via nvm / rustup / sdkman. |
| `project_update` | Star, archive, set stage, rename, set build/start/test commands, refresh metadata. |
| `release` / `release_rehearse` | A project's release plan, health and history; dry-run it and wait. Shipping stays in Portal. |
| `deployments` / `deployment_control` / `container_control` | Deployments and Docker containers: list, start, stop, logs. |
| `custom_scripts` / `custom_script_run` | The saved script library; run one (not sudo, interactive or parameterised ones). |
| `workflow_run` | Run an embedded automation workflow. |
| `db` | Database Explorer, read-only: sources, tables, describe, rows, one `SELECT` (200 rows max). Credential/vault tables refused. |
| `logs` | Portal's own app log, searchable, for the release or a dev build: backend, frontend errors, failed commands, panics. Reads the files, so it works with the app down. Needs a Portal build with app logging. |
| `docs` | Portal documents: list/search, get, create, update. No delete. |
| `k8s` | Kubernetes, read-only: clusters, namespaces, pods, deployments, events, pod logs. Needs a cluster connected in Portal; never connects. |

`project` takes an id, a name, or a path — the deepest registered project that
contains the path wins. A progress note is a completed `Subtask` tagged `note`
under its task, so Portal's Tasks page shows the log as is.

Conventions the agents follow: assignee is whoever owns it (`claude`, `coder`,
…); `owner` means it is waiting on you, with a `BLOCKED:` note saying what for.
Brief an agent with `board task #<id>` and `coder`, `planner`, `architect` and
`reviewer` log their own milestone on it and raise out-of-scope problems as
`Bug`s.

| command | does |
|---|---|
| `/crew:work [id \| title]` | Claim the top open task (or the one named), route it through the crew, log milestones, close it. One task per run. |
| `/crew:standup [project]` | Waiting on you, in progress, open bugs, done this week. Offers one `/crew:work` session per project with queued work. |

Run one `/crew:work` session per project to have several employees at once.

`node mcp/portal.js --selftest` checks project resolution without Portal.

## Install

```bash
claude plugin marketplace add tanvoid0/claude-code-plugins
```

```bash
claude plugin install crew@tanvoid0
```

If you already have agents of the same name in `~/.claude/agents/`, remove those
files — otherwise you are maintaining two copies that will drift.
