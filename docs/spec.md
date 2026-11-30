# tinyfab: spec v1 (draft)

> MIT licensed. Published on npm as `tinyfab` (name free on npm; the `tinyfab` GitHub account is taken, so the repo lives under our own org). An open-source, local-first tool to run your own factory: you define the work, the stations and the checks; your own agents plug in over MCP; a read-only UI shows status, traces and costs.

Status: 0.1 to 0.4 implemented (2026-11-29); `human` checks and team mode are not built yet. factory_update is a human action (kept on ask), since it can change gates. Added after the first dogfood run: a separate `test` station in the dev template, human approval notes passed to the next agents, and decision cards at human gates (`decision_card: true`). A card has five sections: Impact (three one-line answers: For you, Code, Other), What changes, Your conditions, Risk, Recommendation. Submit requires all five on new cards; stored cards are only parsed, so old cards without Impact still show. `gateView` returns `card.impact` (`for_you`, `code`, `other`) when the three lines are labelled, else null.

---

## 1. Goals and non-goals

**Goals**
- Let anyone describe a factory for any kind of work (code, content, research, ops) in one versioned file.
- Coordinate external agents (Claude Code, Codex, any MCP client) through a queue of tasks that move between stations.
- Make every task traceable: who did what, with which evidence, which checks passed, at what cost.
- Enforce the core factory principles by design (see section 2), not by convention.
- Run locally with one command. Keep the architecture ready for a team mode later.

**Non-goals (v1)**
- Running agents. tinyfab never starts, hosts or prompts an agent. Agents come to it.
- Acting on the outside world. tinyfab never publishes, sends, merges or deploys. Its last state is "ready" and a human takes it from there.
- Reading outside the project folder, with one exception: when a Claude Code agent passes its own session id to `agent_register`, tinyfab reads that one session's transcript under `~/.claude/projects`, read-only, to measure the agent's cost. It stores numbers only.
- A visual factory editor. The file is the source of truth.
- Multi-user auth, remote hosting, billing.

## 2. Principles built into the design

| Principle (from research) | How tinyfab enforces it |
|---|---|
| Verification is the bottleneck | Every station declares its checks; a task cannot advance until they pass |
| The builder never grades itself | A judge check can never be claimed by the agent that produced the work |
| Hidden checks resist gaming | `holdout` checks are run by tinyfab; their files are never returned over MCP |
| Humans move to specs and gates | `gate: human` stations wait for an approval recorded with actor and time |
| Narrow stations | One station = one job, one role, explicit transitions (a graph, not a free loop) |
| Every failure improves the factory | Failed checks require a root-cause tag: `spec`, `harness`, `agent`, `other` |
| Everything is traceable | Append-only event log per task; the UI is built only from it |
| Small batches | Optional per-station limits on output size and attempts |
| CI before the human gate | A command check can wait for CI on the pushed branch; tinyfab reads CI results, never pushes, triggers runs or merges |

## 3. Concepts

- **Factory**: the definition loaded from `factory.yaml`. One per project folder.
- **Station**: a step in the line. Has instructions, a role allowed to work it, outputs, checks, an optional human gate and transitions.
- **Role**: a named kind of worker (`writer`, `reviewer`, `builder`). Agents declare which roles they take when they connect.
- **Agent**: an MCP client session identified by a name and its roles. tinyfab records it, it does not run it.
- **Task**: a unit of work with a brief. It sits at exactly one station at a time.
- **Attempt**: one agent's work on a task at one station. Holds outputs, evidence and cost. A task can have several attempts per station.
- **Output**: what an attempt produces: text, a file path, a URL, a diff reference. Stored as artifacts.
- **Evidence**: proof attached to an attempt (command output, screenshot path, links, notes). Required by some checks.
- **Check**: a verification run on an attempt. Types are user-chosen per station (section 5).
- **Gate**: a human approval required before leaving a station.
- **Event**: an immutable record of anything that happened. The single source for the UI and metrics.

## 4. Task lifecycle

```
            create
              |
              v
  +------> queued --claim--> working --submit--> checking
  |                             |                    |
  |                         (timeout/release)        +--all pass--> [gate?] --approve--> next station / done
  |                             |                    |                  |
  +-----------------------------+                    |               reject
  |                                                  |                  |
  +--------------------- on_fail (retry) <-- failed -+------------------+
                                                     |
                                              (max attempts)
                                                     v
                                                  blocked  --human unblock--> queued
```

States: `queued`, `working`, `checking`, `awaiting_approval`, `blocked`, `done`, `cancelled`.

- `done` at the last station means **ready**. For content it reads "ready to publish". tinyfab stops there.
- A claim has a lease (default 30 min). Agents renew it with a heartbeat; an expired lease returns the task to `queued`.
- When the session holding a claim ends (DELETE at once, or 60 s with no open connection), its tasks return to `queued` and its judge checks to pending, with a `session_closed` event.
- `on_fail` decides what happens after a failed check: retry at the same station (with the failure feedback attached), send back to an earlier station, or block.

## 5. The factory file

`factory.yaml` lives at the project root, is versioned with the project, and is validated on load and on every change.

### 5.1 Schema (v1)

```yaml
version: 1
name: string
description: string            # optional

guides:                         # files agents receive as context (feedforward)
  - path: string                # relative to project root
    for: [role, ...]            # optional, default: all roles

roles:
  <role-id>:
    description: string

stations:
  - id: string                  # unique, kebab-case
    description: string
    role: <role-id>             # who may claim work here; omitted for human-only stations
    instructions: path | string # what to do here (markdown file or inline)
    outputs:                    # what an attempt must return
      - name: string
        kind: text | file | url | diff
        required: bool          # default true
    checks:                     # all must pass, run in order (cheapest first)
      - <check>
    gate: none | human          # default none
    next: <station-id> | done   # default: next station in the list, or done if last
    on_fail:
      retry: int                # retries at this station, default 2
      then: block | <station-id>
    limits:                     # optional
      max_attempts: int
      lease_minutes: int
      max_output_chars: int
      budget_usd: number        # per task at this station, from measured cost, else agent-reported cost
      max_new_tasks: int        # >= 0, tasks one attempt may file with task_create
      max_evidence: int         # >= 0, evidence items one task_submit may carry
      # A call over a cap (output size, new tasks, evidence) is refused and recorded as a cap_refused event.
```

### 5.2 Check types

Checks are defined by the user per station. v1 ships four built-in types; the interface is open so more can be added.

```yaml
# Deterministic: a shell command run by tinyfab in the project folder.
- type: command
  name: tests
  run: "npm test"
  timeout_s: 300

# Agent judge: another agent grades the attempt against a rubric.
- type: judge
  name: voice
  role: reviewer                # must differ from the station role
  rubric: rubrics/voice.md
  pass: "score >= 4"            # judge returns a 1..5 score and comments

# Human check: a person reviews via their agent (same mechanism as a gate,
# but scoped to one criterion and recorded as a check).
- type: human
  name: facts-ok
  question: "Are all numbers and claims sourced?"

# Hidden check: tinyfab runs it; inputs live outside anything served over MCP.
- type: holdout
  name: commonmark-spec
  run: "node scripts/score.js"  # receives the attempt outputs, prints JSON {pass, score}
  files: ~/.tinyfab/holdouts/commonmark/   # never exposed through MCP tools or resources
```

**Independence rules (enforced)**
- A `judge` check is claimable only by an agent session that did not produce the attempt, and its `role` must differ from the station role (validation error otherwise).
- `holdout` files are never returned by any MCP tool or resource. Limitation: an agent with shell access on the same machine could still read them; the docs tell users to keep holdouts outside the project and deny that path in their agent's permissions.

### 5.3 Example: content factory (first test case)

```yaml
version: 1
name: content
guides:
  - path: guides/voice.md
  - path: guides/audience.md
roles:
  writer:   { description: "Drafts posts and emails" }
  reviewer: { description: "Grades drafts against the rubric" }

stations:
  - id: brief
    description: "Human states the idea, audience and goal"
    gate: human                       # task enters only with an approved brief

  - id: draft
    role: writer
    instructions: stations/draft.md
    outputs:
      - { name: text, kind: text }
      - { name: sources, kind: text, required: false }
    checks:
      - type: command
        name: length
        run: "node checks/length.js --max 1300"
      - type: judge
        name: voice
        role: reviewer
        rubric: rubrics/voice.md
        pass: "score >= 4"
    on_fail: { retry: 2, then: block }

  - id: approve
    description: "Human reads the final draft"
    gate: human
    next: done                        # done = ready to publish; tinyfab never posts
```

### 5.4 Example: the project itself (dogfooding)

```yaml
version: 1
name: tinyfab-dev
guides:
  - path: AGENTS.md
  - path: docs/architecture.md
roles:
  planner:  { description: "Turns an issue into a small, testable plan" }
  builder:  { description: "Implements one plan in its own branch or worktree" }
  reviewer: { description: "Reviews diffs against the plan and conventions" }

stations:
  - id: plan
    role: planner
    instructions: stations/plan.md
    outputs: [{ name: plan, kind: text }]
    gate: human

  - id: build
    role: builder
    instructions: stations/build.md
    outputs:
      - { name: branch, kind: text }
      - { name: diff, kind: diff }
    checks:
      - { type: command, name: lint,  run: "npm run lint" }
      - { type: command, name: types, run: "npm run typecheck" }
      - { type: command, name: tests, run: "npm test" }
      - { type: judge, name: review, role: reviewer, rubric: rubrics/review.md, pass: "score >= 4" }
    limits: { max_output_chars: 40000 }   # keeps PRs small
    on_fail: { retry: 3, then: plan }

  - id: test
    role: tester
    instructions: stations/test.md
    outputs: [{ name: verdict, kind: text }, { name: report, kind: text }]
    checks:
      - { type: command, name: verdict, run: "node checks/verdict.mjs" }
      # Reads GitHub Actions on the commit the builder pushed (TINYFAB_UPSTREAM_BUILD_BRANCH).
      - { type: command, name: ci, run: "sh checks/ci.sh", timeout_s: 1200 }
    on_fail: { retry: 0, then: build }

  - id: merge-ready
    gate: human                           # human merges; tinyfab never does
    next: done
```

## 6. MCP interface

One local server process serves MCP (Streamable HTTP on `127.0.0.1`) and the UI. Several agents can connect at once. Each session starts by registering.

### 6.1 Tools

| Tool | Who | What it does |
|---|---|---|
| `agent_register(name, roles[], claude_session_id?)` | agent | Opens a session; returns an agent id used in every later call. Claude Code sessions may pass their own session id so tinyfab measures their cost |
| `factory_describe()` | any | Stations, roles, checks (holdout details hidden), current counts |
| `factory_check(content)` | any | Checks a draft `factory.yaml` with the real rules (files looked up in the project folder) and writes nothing. Returns `ok`, every problem with a plain one-line fix, and a plain-words summary of the line. Not a human tool: it changes nothing |
| `factory_update(patch, reason)` | any | Proposes an edit to `factory.yaml`; validated, written, logged as an event |
| `task_create(brief, station?, priority?, found_in?, title?)` | any | Adds a task at the first station; any other `station` is refused, so every new task meets the first gate. `found_in` links work found while doing another task. `title` is a short plain title (one line, max 80 chars) |
| `task_create_at(brief, station, note?, priority?, title?)` | human via agent | Adds a task at any station, past earlier gates |
| `task_list(filter)` | any | Tasks by station, state, role |
| `task_claim(role, wait_seconds?)` | agent | Claims the next queued task its role can work; returns task, station instructions, guides, previous attempts and failure feedback. With `wait_seconds` (max 300) the call waits for work instead of returning null; the lease starts when the task is handed over |
| `task_heartbeat(task_id, note?)` | agent | Renews the lease. A short `note` (max 200 chars) is recorded as a `task_progress` event and shown on the working row of the board |
| `task_title(task_id, title)` | agent | Sets or clears (empty) the title of a task the agent holds; recorded as a `task_titled` event with the old and new title |
| `task_release(task_id, reason)` | agent | Gives the task back to the queue |
| `task_submit(task_id, outputs, evidence?, cost?)` | agent | Ends the attempt; tinyfab runs the station checks |
| `check_claim(role?, wait_seconds?)` | agent | Claims a pending judge check it is allowed to run (never its own work); can wait for one like `task_claim` |
| `check_report(check_id, score, comments)` | agent | Returns a judge result |
| `failure_tag(attempt_id, cause, note)` | any | Root cause of a failed check: `spec`, `harness`, `agent`, `other` |
| `task_approve(task_id, note?)` | human via agent | Passes a gate or human check |
| `task_reject(task_id, note, send_to?)` | human via agent | Fails a gate, with feedback and optional target station |
| `task_unblock(task_id, note)` | human via agent | Returns a blocked task to the queue |
| `learning_list(state?, station?, task_id?)` | any | Proposed, accepted and dropped learnings |
| `learning_accept(learning_id, text?)` | human via agent | Appends a proposed learning (or the human's rewrite) to `learnings/<station>.md` |
| `learning_drop(learning_id, note?)` | human via agent | Closes a proposed learning; writes nothing |
| `task_cancel(task_id, reason)` | any | Cancels a task |
| `trace_get(task_id)` | any | Full event history of a task |

**Human actions over MCP.** `task_approve`, `task_reject`, `task_unblock` and `task_create_at` are recorded with `actor: human` and the agent session that relayed them. Agents can only create tasks at the first station (`task_create`); placing a task at a later station is `task_create_at`, a human action, so no agent can skip the first gate. Decision: these tools (and `factory_update`, `learning_accept`, `learning_drop`) must stay on "ask every time" in the agent's permission settings, so each approval is a human click. `tinyfab mcp-config` prints the permission snippet next to the connection snippet, and `tinyfab serve` warns once at startup. tinyfab itself cannot prove a human was behind the call; a one-time code per gate may come later as an option.

### 6.2 Resources

- `tinyfab://factory` : the parsed factory definition
- `tinyfab://guides/{path}` : guide files
- `tinyfab://task/{id}` : task, attempts, outputs, check results

## 7. Data model (SQLite)

- `tasks` (id, brief, station, state, priority, created_at, updated_at, found_in: the task this work was found in, or null; title: a short plain title, or null on old tasks, which then show the brief's first line)
- `attempts` (id, task_id, station, agent_id, started_at, ended_at, outputs_index_json, evidence_json, cost_usd, tokens_in, tokens_out, measured_usd, measured_tokens_json, measured_note)

Outputs are stored as plain files, SQLite keeps only the index:

```
.tinyfab/
  tinyfab.db
  tasks/<task-id>/<station>/<attempt-n>/
    text.md            # one file per output, named after the output
    diff.patch
    evidence/          # screenshots, command logs
```

The `.tinyfab/` folder is readable, diffable and easy to review. Users choose whether to commit it (default `.gitignore` entry: `tinyfab.db` only).
- `checks` (id, attempt_id, name, type, status, score, output, run_by, started_at, claimed_at, ended_at, measured_usd, measured_tokens_json, measured_note)
- `approvals` (id, task_id, station, decision, note, actor, via_agent_id, at)
- `failures` (id, attempt_id, check_id, cause, note)
- `agents` (id, name, roles_json, connected_at, last_seen, client_session: the Claude Code session id, never returned)
- `events` (id, at, task_id, type, actor, payload_json) : append-only, the source of truth for UI and metrics
- `factory_versions` (id, at, hash, content, reason)
- `learnings` (id, station, text, norm: the compare form, state: proposed, accepted or dropped, source: reject or judge, task_id, seen, task_ids_json, created_at, decided_at, decided_by, note). A reject note or a failed judge comment proposes one for the station that did the work (events `learning_proposed`, `learning_seen_again`); only the human actions write `learnings/<station>.md` (`learning_accepted`) or close it (`learning_dropped`). Claims and judge claims at that station get the file in `guides`.

Cost comes in two kinds, kept apart. Reported cost is what an agent sends in `task_submit`. Measured cost is read by tinyfab from the agent's own Claude Code transcript when it opts in (`claude_session_id`), for the window from claim to submit, priced per model from a hand-kept table, and recorded with a `cost_measured` (or `cost_not_measured`) event. A judge check is measured the same way from the reviewer's own session, for the window from `check_claim` to `check_report`, and recorded on the check. The UI labels each.

## 8. UI (read-only)

Served on `http://127.0.0.1:<port>`, live updates over Server-Sent Events. No write actions.

- **Board** (home): the line as columns, one per station in factory order, then Shipped; a card per task with its title, status in words, age at the station, the progress note when working, and the Recommendation's first line when it needs you. A station only a person works is "Your desk", tinted yellow; the NEEDS YOU tag marks every card waiting for you. On a phone the columns scroll sideways, one per screen.
- **Floor**: the animated factory floor (ants, crates, belt and truck) on its own tab, the same facts drawn as a line.
- **Task**: the decision first, then the timeline of events, each attempt with outputs and evidence, each check with result and comments, approvals with actor and time, cost per attempt.
- **Factory**: one card per station from `factory.yaml` (role, outputs, checks, what happens on a fail), human steps as "Your desk", with the current version and change history.
- **Metrics**: shipped in the last 7 days, first-try pass rate and measured cost as three numbers, a first-try bar per station, then agents, cost by role and what retries cost. `/api/metrics` also has throughput, time per station, pass rate per check, failures by root cause (spec / harness / agent / other), human touchpoints, and cost per task, station, role and agent, measured and reported, with what judge checks cost.

Light only. Every page works at 375 px.

## 9. CLI

```
npx tinyfab init [--template <name>]               # writes factory.yaml + guides + rubrics
npx tinyfab templates [--json]                     # lists the templates and their steps
npx tinyfab serve [--port <n>] [--idle <min>]      # MCP server + UI; 4317 or the next free port to 4336; writes .tinyfab/server.json
npx tinyfab connect [--dir <folder>]               # MCP on stdio; starts or reuses the folder's server (used by the Claude Code plugin)
npx tinyfab validate                               # checks factory.yaml
npx tinyfab mcp-config [claude|codex|gemini]       # prints the snippet to connect an agent
```

### 9.1 The Claude Code plugin

`plugin/` (listed by `.claude-plugin/marketplace.json` at the repo root) holds a manifest, an
`.mcp.json` that runs `npx -y github:SamBagetAI/tinyfab#v<version> connect --dir ${CLAUDE_PROJECT_DIR}`,
and three skills: `design` (designs a factory from the person's own description and builds it only
after they agree), `board` and `agents`. Decisions: the design flow never starts from a template;
the plugin allows no tool (plugins cannot set permission rules, and the human tools stay on ask);
`connect` never writes the factory; the server it starts listens on 127.0.0.1 only and stops after
30 idle minutes. A release is a tag `v<version>` matching `package.json`, which the plugin pins.

## 10. Milestones

| Version | Scope | Done when |
|---|---|---|
| 0.1 | Factory file + validation, SQLite, MCP core (register, describe, create, claim, submit, approve/reject), `command` checks, event log | One agent moves a task through the content template end to end |
| 0.2 | `judge` checks with independence rule, `on_fail`, leases, failure tags, `trace_get` | Writer and reviewer run as two sessions; a failed voice check returns feedback and retries |
| 0.3 | Read-only UI (board, task, factory, metrics) with live updates | You can follow both test factories without touching the terminal |
| 0.4 | `holdout` checks, `factory_update`, templates, docs | The project builds its own issues through the dev template (dogfooding) |

## 11. Decisions (2026-11-29)

1. **Name:** `tinyfab`. **License:** MIT.
2. **Human approval:** approval tools stay on "ask every time" in the agent (section 6.1). One-time codes are a possible later option, not v1.
3. **Outputs:** files under `.tinyfab/`, indexed in SQLite (section 7).
4. **Cost:** measured from the agent's own Claude Code transcript when it opts in, else self-reported by the agent; the UI labels which. Other clients keep reporting.
5. **Team mode:** decided after 0.4, from what dogfooding shows. v1 code keeps agent and actor ids on every event so it can grow into identities.
