# tinyfab

Run your own factory. You define the work, the stations and the checks in one file. Your agents (Claude Code, Codex, any MCP client) plug in over MCP, take tasks and report back. tinyfab keeps the line moving, runs the checks and records everything.

tinyfab never runs agents and never publishes, sends, merges or deploys. Its last state is "ready"; a human takes it from there.

> Status: 0.4 (early). See [SPEC.md](SPEC.md) for the full design and roadmap.

## Quick start

```bash
npx tinyfab init --template content   # posts and emails: length script, claims and voice judges
# or: --template dev (issue -> plan -> tested, reviewed branch) or --template blank
npx tinyfab serve                     # MCP at /mcp, UI at http://127.0.0.1:4317/
npx tinyfab mcp-config                # how to connect Claude Code (or: mcp-config codex)
npx tinyfab status                    # task counts per station, server running or not
```

Then run one agent session per role:

- writer: "register as writer-1 with role writer, claim a task and do it"
- reviewer: "register as reviewer-1 with role reviewer, claim checks and grade them"
- you: "register as me, create a task: LinkedIn post about X", and later "approve task 1"

## How it works

- **Stations**: each step of the line has one role, instructions, required outputs and checks.
- **Tasks** move station to station: `queued` → `working` → `checking` → next station, `awaiting_approval`, retry with feedback, or `blocked`.
- **Checks** decide when work is done, cheapest first:
  - `command`: any script; exit 0 = pass.
  - `judge`: another agent grades the outputs against your rubric (`check_claim`, `check_report`). It is never given work it produced, even under a new session with the same name.
  - `holdout`: a scorer with files outside the project folder. Agents only see its score and one-line summary, never its log or files, so they cannot tune their work to the hidden cases.
- **Human gates** (`gate: human`) wait for `task_approve` / `task_reject`, relayed by your agent. Keep those tools on "ask every time" so each approval is your click.
- **Decision cards**: a station with `decision_card: true` must hand you a short card with its work: what changes, your conditions (met or not), risk, recommendation. A submit without all four parts is refused. At the gate, the UI and `task_get` show the card first, with the short work (the post, the verdict), the check results and change size measured by tinyfab, and fold everything else away.
- **Changing the factory**: edit `factory.yaml` and the running server reloads it (an invalid edit is refused and the running version kept), or ask your agent to call `factory_update`, which is a human action like approvals. Every version is recorded.
- **Everything is traced**: outputs are plain files in `.tinyfab/tasks/`, every change is an event (`trace_get`).
- **Read-only UI** at `http://127.0.0.1:4317/`, live over Server-Sent Events: a board per station (what needs you, what is blocked), each task's attempts, outputs, check grades and timeline, the factory graph, and metrics (time per station, first-try pass rate, check pass rates, failures by root cause, human touchpoints, reported cost). It has no buttons: work and approvals go through MCP.

## tinyfab builds tinyfab

`dogfood/` holds the factory this repo uses on itself (the `dev` template): plan (you approve) → build on a branch (typecheck and tests in a clean checkout of the branch, then a reviewer agent) → merge-ready (you merge). Run it with `npx tinyfab serve --dir dogfood`.

## Principles built in

- The builder never grades itself.
- Narrow stations, explicit transitions.
- Every failure can be tagged with its root cause: `spec`, `harness`, `agent`, `other`.
- Humans own the brief and the gates; agents do the rest.

## Develop

```bash
npm install
npm test
npm run build
```

Requires Node 22.13+ (uses the built-in `node:sqlite`). MIT licensed.
