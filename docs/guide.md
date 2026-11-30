# tinyfab guide

Everything the [README](../README.md) leaves out: the factory file, checks, gates and decision cards,
the MCP tools, the UI, and how to work on the code. The design and its reasons are in
[spec.md](spec.md).

## Install the plugin

The shortest way in, with no terminal: tinyfab as a Claude Code plugin. It works from tinyfab
0.5.0, the first tagged release: the plugin runs the release it pins (`v0.5.0`) with `npx`, so
until that tag exists its server cannot start (npx reports it cannot find the version). Until
then, install tinyfab by hand ([On your machine](#on-your-machine)) and connect it with
`tinyfab mcp-config claude`. To try the plugin from a branch, see [Releases](#releases).

In Claude Code, opened in the folder where the work lives:

```text
/plugin marketplace add SamBagetAI/tinyfab
/plugin install tinyfab@tinyfab
```

Then describe the work, for example "set up a tinyfab for my LinkedIn posts" (or run
`/tinyfab:design`). The plugin brings:

- **The tinyfab MCP server**, through `tinyfab connect` (run with `npx` from a pinned release of
  this repo, so the first start downloads and builds it, which takes a minute). It starts the local
  server for the project folder, or reuses the one that runs, so every session of the folder shares
  one server, one queue and one board. The tools are named `mcp__plugin_tinyfab_tinyfab__<tool>`.
- **Three skills**: `design` (below), `board` (the board link and what waits for you) and `agents`
  (a ready prompt per role, to paste into a new session each; the plugin never starts agents).

A plugin cannot set permission rules, and this one allows no tinyfab tool. The design skill adds
the human tools to `permissions.ask` in the project's `.claude/settings.json`, so each approval is
your click. `tinyfab mcp-config claude` prints the same rules.

## Design your factory from Claude

The `design` skill starts from your words, not from a template. In order:

1. **Listen.** You describe the work and its steps as you would to a colleague.
2. **Ask only where it is vague**: at most about five questions, one at a time, each with a
   suggested answer: what "done" means, where you want to decide, what makes the work good or
   bad, who reads or uses it, what must never happen.
3. **Propose the line in plain words**: one line per step, with who does it, what it hands over,
   what is checked (scripts first, then a reviewer agent with a rubric, never the one who did the
   work), what happens on a fail, and where you decide. Then "done means".
4. **Adjust** until you say it is right. Nothing is written before that.
5. **Build** from the agreed line: station guides, guides, rubrics, check scripts, the
   `.gitignore` entry and the ask rules. `factory.yaml` stays a draft for now.
6. **Check, then write `factory.yaml`**: `factory_check` must say ok on the draft, each script check
   runs once on a sample, and Claude reads you the summary. Only then, on your go, it writes
   `factory.yaml` (which starts the server), gives the board link and offers to file your first
   idea with `task_create`.

To change a factory that runs, the skill drafts the new content, checks it with `factory_check`
and calls `factory_update` only when you ask: a human tool, so you approve it and the change is
recorded as yours. It never edits a running `factory.yaml` on disk.

### Example: Maya's bakery posts

Maya runs a small bakery and says: "I want two LinkedIn posts a week about the bakery. I jot ideas
in my phone. Posts should sound like me, no made-up numbers, not too long, and nothing goes out
before I say yes. Sometimes a photo idea would help."

Claude asks, one at a time: who reads them (local customers, other owners, suppliers)? Paste two
posts you liked. Anything off limits (prices, staff names)? Hashtags and emoji? A photo idea
always, or only when asked? Then it proposes:

1. **Idea** (you): you write the idea in a line or two and approve it to start.
2. **Draft** (writer agent): writes the post and, if asked, a photo idea. Checked: under 1300
   characters and at most 3 hashtags (scripts), then no numbers or claims without a source, and
   sounds like you (a reviewer agent, never the writer). On a fail it rewrites with the feedback,
   up to 2 times, then stops for you.
3. **Final read** (you): approve and it is ready to post; reject sends it back with your note.

Done means: ready for you to post. tinyfab never posts.

Once Maya agrees, Claude writes, from scratch: `guides/voice.md` (from her two posts),
`guides/audience.md`, `stations/draft.md`, `rubrics/claims.md`, `rubrics/voice.md`,
`checks/length.mjs` and `checks/hashtags.mjs`. Then it drafts `factory.yaml` (stations `idea`,
`draft`, `final-read`; roles `writer` and `reviewer`; an optional `photo_idea` output) and checks
it with `factory_check`:

```yaml
version: 1
name: bakery-posts
description: Two LinkedIn posts a week about the bakery, ready for Maya to post.
guides:
  - path: guides/voice.md
  - path: guides/audience.md
roles:
  writer: { description: Drafts the post and, when asked, a photo idea }
  reviewer: { description: Grades drafts on claims and voice; never grades its own work }
stations:
  - id: idea
    description: You write the idea in a line or two and approve it to start.
    gate: human
  - id: draft
    role: writer
    instructions: stations/draft.md
    outputs:
      - { name: text, kind: text }
      - { name: photo_idea, kind: text, required: false }
    checks:
      - { type: command, name: length, run: node checks/length.mjs --max 1300 }
      - { type: command, name: hashtags, run: node checks/hashtags.mjs --max 3 }
      - { type: judge, name: claims, role: reviewer, rubric: rubrics/claims.md }
      - { type: judge, name: voice, role: reviewer, rubric: rubrics/voice.md }
    on_fail: { retry: 2, then: block }
  - id: final-read
    description: You read it. Approve = ready to post. Reject = back to drafting with your note.
    gate: human
    next: done
```

`factory_check` says ok, Claude reads Maya the summary, and on her go writes `factory.yaml`. That
starts the server, and the board opens on
`http://127.0.0.1:4317/`. Maya then opens a writer session and a reviewer session with the prompts
from the agents skill.

### How the plugin reaches the server

The plugin runs `tinyfab connect` (see [tinyfab connect](#tinyfab-connect)): the first session in a
folder starts its server, the others share it. If new tools do not show once `factory.yaml` is
written, run `/mcp` and reconnect tinyfab.

## On your machine

Needs Node 22.13 or later (tinyfab uses Node's built-in SQLite).

```bash
npm install -g github:SamBagetAI/tinyfab   # not on npm yet
tinyfab init --template content            # factory.yaml, guides, rubrics, a check script
tinyfab serve                              # MCP at http://127.0.0.1:4317/mcp, UI at /
```

| Command | What it does |
|---|---|
| `tinyfab init [--template <name>]` | Writes the starter files of a template (default `content`); never overwrites one that exists. |
| `tinyfab templates [--json]` | Lists the templates: what each makes and its steps. |
| `tinyfab serve [--port <n>] [--idle <minutes>]` | Runs the MCP server and the UI, for this machine only, on port 4317 or, when it is busy, the next free one up to 4336 (`--port` forces one). Writes `.tinyfab/server.json` so `connect` can find it. Refuses to start when a server already runs for the folder (found through `server.json` or `/health` on those ports) and names its port, so two servers never share one database; while it runs it holds `.tinyfab/serve.lock` (its pid), so two serves started at the same moment cannot both start. With `--idle`, stops after that many minutes with no MCP session, no open board and no check running. |
| `tinyfab connect` | MCP on stdio for one agent session: starts or reuses the server of the folder (see below). |
| `tinyfab validate` | Checks `factory.yaml` and says what is wrong in plain words. |
| `tinyfab status` | Prints the board. Reads only: safe next to a running server, and waits up to 2 seconds if the server is busy writing. It never changes the database file. With no server running it also creates no files on Node 22.15 or later (on Node 22.13 and 22.14, SQLite may leave an empty `tinyfab.db-wal`); with one running, SQLite may update its shared-memory file (`tinyfab.db-shm`), which is normal. |
| `tinyfab mcp-config [claude\|codex\|gemini]` | Prints how to connect an agent and keep human actions on "ask". |

All commands take `--dir <folder>`. Everything tinyfab keeps lives in that folder: the database in
`.tinyfab/tinyfab.db` and every output as a plain file in `.tinyfab/tasks/<task>/<station>/<n>/`.

### tinyfab connect

`tinyfab connect --dir <folder>` is an MCP server on stdio for one agent session, and an MCP client
of the folder's local server, for clients that start their MCP servers themselves (a Claude Code
plugin, for example). It reads `.tinyfab/server.json` (port, pid, version, root, written by
`serve`) and asks `/health`, which names the folder the server runs for; without a `server.json` it
asks `/health` on ports 4317 to 4336. If no server answers for this folder, one connect takes `.tinyfab/server.lock` and starts `tinyfab serve --idle 30` in the
background (its output goes to `.tinyfab/server.log`); the others wait for it. Each session gets
its own MCP session on the server, so leases, judge independence and freeing work when a session
ends work as with a direct connection: when the client closes, connect ends its session at once and
the work it held goes back to the queue.

A server started before this version does not name its folder in `/health`, so connect cannot recognise it: restart a running tinyfab after updating, before you use connect.

Before `factory.yaml` exists, connect serves `factory_check` only. When a valid `factory.yaml`
appears, it starts relaying and tells the client the tools changed. When its version differs from
the running server's, it still relays and says so in its instructions; stop that server and the
next session starts the new one.

Running it on an always-on home server or VM next to your agents, and looking at the board from a
laptop or phone through an SSH tunnel: see [home-server.md](home-server.md).

## Templates

- **content**: brief (you) → draft (writer; length script, claims judge, voice judge) → approve
  (you) → done, which means ready to publish. You publish.
- **dev**: plan (planner; you approve) → build (builder, on its own branch; typecheck and tests run
  on a clean checkout of the branch, then a reviewer judge) → test (a separate tester uses the
  change) → merge-ready (you merge). If your project runs GitHub Actions, turn on the `ci` check at
  the test station (commented out in `factory.yaml`): builders then push their own branch and the
  task reaches merge-ready only once CI passed on that exact commit, with the result on the card.
  tinyfab's own dogfood factory has it on.
- **blank**: one agent station and one human review, to start from.

Six smaller examples, each ending at a gate where you decide; none of them sends, posts, publishes
or files anything:

- **linkedin-research**: brief (you) → research (researcher; at least 2 source links) → draft
  (writer; length, claims and voice judges) → approve (you).
- **newsletter**: brief (you paste a week of notes) → draft (writer; Intro, This week and Links
  headings, at least 3 links, length, claims judge) → approve (you).
- **article**: brief (you) → draft (writer; length, at least 2 source links, claims and structure
  judges) → approve (you).
- **bug-triage**: report (you) → reproduce (triager; Steps, Expected, Actual, Reproduced) → plan
  (triager; labels and a fix plan, plan judge) → decide (you). It never edits code; labels are text.
- **research-brief**: question (you) → research (researcher; at least 3 links) → write (writer; a
  one-page brief with Question, Answer, Evidence, Open questions; claims judge) → approve (you).
- **sales-email**: brief (you) → draft (writer; under 900 characters, no-false-claims and tone
  judges) → approve (you).

`tinyfab templates` lists them all with their steps (`--json` for the same as JSON), and
`tinyfab init --template <name>` copies one into your folder. Two small scripts come with the
templates that need them: `checks/links.mjs --output <name> --min <n>` (counts http(s) links, never
opens them) and `checks/sections.mjs --output <name> --need "A,B"` (names each missing markdown
heading).

### Add a template

1. Make a folder under `templates/` named like the template (lowercase, dashes).
2. Put a `factory.yaml` in it with `name` and a one-line `description` (shown by
   `tinyfab templates`), and every file it points to: station guides, rubrics, guides and check
   scripts. A template is copied whole, so copy a shared script into it rather than pointing
   outside.
3. End the line at a human gate: tinyfab stops at "ready for you".
4. Run `npm test`: `test/templates.test.ts` loads every folder with the real schema from a copy, so
   a missing file or a missing description fails with no test change.

## The factory file

`factory.yaml` sits at the root of the project and is versioned with it. Edit it while the server
runs: it reloads, and an invalid edit is refused with the reason while the running version stays.
Every version is kept (Factory page in the UI).

Work in flight survives an edit. A judge check that waits or is being graded follows its name: if
you add a check before it, it is still found (a `check_moved` event). If you remove or rename it,
the waiting check is skipped (`check_skipped`), never blocking the checks after it, and the task goes
back to its station with a note to submit again, without using a retry. A reload picks up
`factory.yaml`, not new tinyfab code: after upgrading tinyfab, run `npm run build` and restart
`tinyfab serve`. A new UI build alone needs no restart: the server looks up each UI file on disk
when it is asked for, so reloading the page picks up the new build (only files inside the UI folder
are ever served).

```yaml
version: 1
name: content
guides:                       # files every agent of a role reads first
  - path: guides/voice.md
roles:
  writer: { description: Drafts posts }
  reviewer: { description: Grades drafts }
stations:
  - id: brief
    gate: human               # a human-only step: waits for your approval
  - id: draft
    role: writer              # who may claim work here
    instructions: stations/draft.md
    outputs:
      - { name: text, kind: text }
    checks:                   # all must pass, in order, cheapest first
      - { type: command, name: length, run: "node checks/length.mjs --max 1300" }
      - { type: judge, name: claims, role: reviewer, rubric: rubrics/claims.md, pass: "score >= 4" }
    on_fail: { retry: 2, then: block }   # or: then: <station> to send it back
    decision_card: true       # the writer also writes the card you read at the next gate
    limits: { max_output_chars: 60000, lease_minutes: 30, budget_usd: 2, max_new_tasks: 3, max_evidence: 5 }
  - id: approve
    gate: human
    next: done
```

### Caps

Three optional `limits` cap what one attempt may produce, so an agent that loops or misreads its
brief cannot flood the board or the person reviewing:

| Limit | Counts | Refused call |
|---|---|---|
| `max_output_chars` | the characters of all outputs in one `task_submit` | the submit |
| `max_evidence` | the evidence items in one `task_submit` | the submit |
| `max_new_tasks` | the tasks the agent files with `task_create` (with or without `found_in`) while it holds an attempt at this station | the next `task_create` |

`0` means none at all. A refused call changes nothing: no attempt ends, no file is written, no task
is created, and the agent keeps its task with a plain reason, for example "This station allows at
most 3 new tasks per attempt; you have filed 3. Put the rest in your outputs for the person to
read." Each refusal is a `cap_refused` event on the task the agent holds (station, cap, limit,
count), shown on its timeline. An agent that holds no attempt is not capped by `max_new_tasks`.
A decision card needs no cap: it is one output, so there is at most one per attempt.

`factory_describe` lists each station's caps as plain lines in `caps`, `task_claim` returns them
in `station.limits`, and the Factory page shows them as a rule on the station card, for example
"caps: 80000 chars, 3 new tasks, 5 evidence".

## Checks

| Type | Run by | Passes when | Agents see |
|---|---|---|---|
| `command` | tinyfab, in the project folder | the command exits 0 | its output |
| `judge` | another agent with the given role, never one that did the work (not the same agent, name, MCP session or Claude Code session) | its score meets `pass` | the judge's comments |
| `holdout` | tinyfab, with files outside the project | the scorer prints `{"pass": true}` | only the score and a one-line summary |

Commands get each output as a file path in `TINYFAB_OUTPUT_<NAME>`, and the outputs of earlier
stations (the latest passed attempt at each) in `TINYFAB_UPSTREAM_<STATION>_<NAME>`, for example
`TINYFAB_UPSTREAM_BUILD_BRANCH` at the test station. Names are upper case with `-` turned into `_`.
A command runs in its own process group: at `timeout_s` the whole tree (the shell and everything it
started, like `npm test` or `gh`) is stopped, so a hung test never keeps a task in `checking`.
Holdout scorers get their files in `TINYFAB_HOLDOUT_DIR`. Optional outputs the agent did not send
get a path too: a command check that passes may write one, and tinyfab stores what it wrote as that
output (replacing what the agent sent, if anything) and records an `output_written` event. In the dev template,
`checks/in-branch.sh <command>` runs the command on a clean temporary checkout of the submitted
branch, and the first check, `checks/diff.sh main`, writes `git diff main...<branch>` as the `diff`
output, so builders do not paste it. It fails on an empty diff or one over 60000 chars
(`--max-chars N` to change it).

`checks/ci.sh` (dev template) waits for GitHub Actions on the build branch. It fails if
`origin/<branch>` is missing or not at the local commit ("push your branch"; when origin cannot be
reached after three tries, it says so instead), then polls
`gh run list` for runs on that exact commit and passes once all of them succeeded. A failed run
fails the check with the run link and the tail of the failed steps' log, which goes back to the
builder. It needs `gh` installed and signed in, and a workflow that runs on push to any branch.
tinyfab's own `.github/workflows/ci.yml` runs once per commit: on push for its own branches, and on
`pull_request` only for pull requests from forks, so a branch with an open pull request does not run
CI twice (its pull_request run shows as skipped, which `ci.sh` accepts).
`TINYFAB_CI_TIMEOUT_S` (default 1100) and `TINYFAB_CI_INTERVAL_S` (default 20) tune the wait; keep
`timeout_s` on the check above the timeout. `TINYFAB_CI_GH` names the `gh` to run (default: `gh` on
`PATH`). tinyfab only reads CI: it never pushes, starts runs or merges.

A failed check sends the task back with the check's output as feedback, up to `retry` times, then
blocks it or sends it to another station. Tag what went wrong with `failure_tag` (`spec`, `harness`,
`agent` or `other`) and the Metrics page shows where the factory needs work.

### Slow checks

`task_submit` and `check_report` wait about 20 seconds for the checks. When the checks end sooner,
the reply holds the full result, as always. When a check takes longer (the dev template's `ci`
check can take 20 minutes), the reply comes first with the task in `checking`,
`checks_running: true`, the checks done so far and a `next` line. The checks keep running on the
server and their results land on the task with their events, as usual: follow them with `task_get`
or on the task page, and do not submit again. The submit itself is recorded before any check
starts, so a dropped call never loses the work. If a check run ends with an unexpected error,
tinyfab records a `checks_error` event and fails the attempt with that message (or blocks the task
when its station left the factory meanwhile), so a task never stays in `checking` silently. A task
cancelled while a check runs stays cancelled: the check's result is recorded with a
`check_result_ignored` event and nothing moves. When `tinyfab serve` starts, tasks left in `checking` by a stop
(and not waiting for a judge) get their remaining checks run again, from after the last recorded
one, with a `checks_resumed` event. Measured cost is read from the transcript as a stream, so a
large transcript never pauses the server for other agents.

## Gates and decision cards

A human gate waits for `task_approve` or `task_reject`, which your agent relays when you say so.
Keep those tools, `task_unblock`, `task_create_at`, `factory_update`, `learning_accept` and
`learning_drop` on "ask every time" in your
agent, so every human action is your click (`tinyfab mcp-config` prints the settings).

In Gemini CLI the setting is a policy rule in `~/.gemini/policies/` (`tinyfab mcp-config gemini`
prints it). Two things get past it: a server added with `--trust`, and an "always allow" answer (for
the tool or for the whole server), which lasts for the session. So add tinyfab without `--trust`, and
allow each human action once.

Agents can only create tasks at the first station, so every new task meets your first gate.
`task_create` with any other station is refused. To place a task further down the line (for example
straight at `build` when the plan is already settled), ask your agent to use `task_create_at`: it is
a human action, recorded with you as the actor and the agent that relayed it.

A station with `decision_card: true` must hand in a short card with its work, or the submit is
refused:

```markdown
## Impact
- For you: what a person using the product sees or does differently
- Code: which parts of the code change, and how big
- Other: docs, data, other agents, risk to running work ("none" is fine)
## What changes
## Your conditions      each note you left, met or not met, with the proof
## Risk
## Recommendation
```

Impact comes first and is three one-line answers. A card without it is refused once, with the
format, and the agent retries. Cards stored before Impact existed are never checked again: they
still show, just without Impact. The station instructions in every template ask plans and test
reports to open with a plain title line and the same three Impact lines.

At the gate, the UI and `task_get` show the card first, with the short outputs (the post itself),
the check results and the size of the change measured by tinyfab, and fold the rest away. Notes you
leave when approving reach the next agents as `human_notes`, and they win over the plan.

## MCP tools

Agents start with `agent_register` (a name and the roles it works; Claude Code sessions also pass
`claude_session_id`, see [Cost](#cost)). Its result names the factory and its folder
(`factory: { name, folder }`, also in `next`), so an agent notices when it reached the wrong server.
`factory_describe` returns the same `name` and `folder`. Human actions are marked.

| Tool | For |
|---|---|
| `agent_register`, `factory_describe` | joining and reading the factory |
| `factory_check` | checking a draft `factory.yaml` without writing anything: `ok` or every problem with a one-line fix, and the line in plain words |
| `task_create`, `task_list`, `task_get`, `trace_get`, `task_cancel` (after `agent_register`) | tasks |
| `task_claim`, `task_heartbeat`, `task_title`, `task_release`, `task_submit` | doing the work at a station (`task_claim` can wait for work, see below) |
| `check_claim`, `check_report` | judging someone else's work (`check_claim` can wait too) |
| `failure_tag` | saying why an attempt failed |
| `learning_list` | reading proposed, accepted and dropped learnings (see Learnings below) |
| `task_approve`, `task_reject`, `task_unblock`, `task_create_at`, `factory_update`, `learning_accept`, `learning_drop` | human actions |

A claim returns the brief, the station instructions, the guides (with the station's accepted
learnings, see below), the outputs of earlier stations (`upstream`, e.g. the approved plan), your
notes (`human_notes`), the feedback from earlier attempts and `new_work`, a one-line reminder of how
to file work found along the way.

### Learnings

A reason you give once should not be lost after the retry. When you reject a task (`task_reject`)
or a judge fails one, tinyfab turns the reason into a proposed one-line learning for the station
that did the work: for a reject, the station the task goes back to; for a failed judge, the station
of the attempt. The text is the first plain line of your note or of the judge's comments that
states a reason, at most 160 characters; no model writes it. A leading verdict or score ("Fail.",
"Not yet:", "Close.", "Score: 2/5") is skipped, and a note that is only a verdict proposes nothing.
Failed command checks (test output) and rejects that block a task make none.

Proposals are short and never repeat: the same reason from another task (ignoring case and
punctuation) adds to the open proposal's count, shown as "seen 3 times" (three tasks) with every
task that gave it. A retry of the same task that gets the same reason again counts nothing: the
work is not fixed yet, the mistake did not come back elsewhere. A reason already in the station's
file is not proposed again. The `task_reject` reply names the learning that reject proposed or
counted, if any.

Nothing changes until you decide. A proposal shows on its task page (with the sentence to say, for
example `accept learning 4`), on the Factory page under "Learnings waiting for you", and as a small
"N learnings wait for you" link above the board. Tell your agent:

- `learning_accept` (a human action): appends the line to `learnings/<station>.md` in the factory
  folder, as `- <text> (task N, YYYY-MM-DD)`, creating the file with a heading when it is missing.
  Pass `text` to keep your own wording instead of the proposed one.
- `learning_drop` (a human action, with an optional note): closes it and writes nothing. The same
  reason may be proposed again later.

From then on every `task_claim` and `check_claim` at that station gets the file in its `guides`, so
the worker follows the lesson and the reviewer checks it. Other stations do not get it. The file is
yours: edit or delete lines by hand at any time; tinyfab reads it fresh on every claim. Each step is
an event on the task that gave the reason: `learning_proposed`, `learning_seen_again`,
`learning_accepted`, `learning_dropped`. `learning_list` (any agent) and `GET /api/learnings` list
them; the task view and `task_get` carry the task's own under `learnings`.

### Task titles

Every task can carry a short title in plain words (about 8 words, no jargon, no task numbers):
`task_create` and `task_create_at` take an optional `title`, and the agent working a task can set
or change it with `task_title` (the plan station asks the planner to do so when a task has none or
an unclear one). A title is one line of at most 80 characters; an empty one clears it. Each change
is a `task_titled` event with the old and the new title.

The board cards, the Shipped column, the floor crates, the task page and its follow-up links show the
title, with the brief behind it (the card's tooltip and the Brief part of the task page). Old tasks
without a title show the first line of their brief instead.

### Work found along the way

An agent that finds work outside its task files it instead of doing it or forgetting it:
`task_create` with `found_in` set to the id of the task it was working on. The new task starts at
the first station, so it waits for your approval like any other. Its Task page shows "Found while
working on #N", the parent lists its follow-ups, and the parent's timeline gets a `follow_up_filed`
event. Every template's station instructions say so.

## Standing agents

An agent does not have to be started for each task. `task_claim` and `check_claim` take an optional
`wait_seconds` (up to 300): when nothing is there, the call stays open and returns as soon as work
for one of your roles arrives, or `task: null` / `check: null` when the time is up. The lease starts
when the work is handed to you, not when you started waiting, and two waiting sessions never get the
same task. Without `wait_seconds` (or with 0), a claim answers at once, as before.

So you can keep one session open per role, each looping on its own:

| Session | Registers as | Claims with |
|---|---|---|
| planner | `planner` | `task_claim` |
| builder | `builder` | `task_claim` |
| reviewer | `reviewer` (a judge) | `check_claim` |
| tester | `tester` | `task_claim` |

Paste this into each session, with its name and role:

```text
Use the tinyfab MCP tools. Call agent_register with name "builder-1", roles ["builder"] and
claude_session_id set to the output of `echo $CLAUDE_CODE_SESSION_ID`. Then loop: call task_claim with role "builder" and wait_seconds 300. If it returns no task, claim
again. If it returns a task, do the work as the station instructions say, call task_heartbeat with
a short note at each step (for example "running tests"), then task_submit, then claim again. Never call task_approve, task_reject, task_unblock,
task_create_at, factory_update, learning_accept or learning_drop.
```

For the reviewer, use `check_claim` with `wait_seconds: 300` and `check_report` instead.

- tinyfab still never starts, schedules or restarts agents: you open the sessions, and they stop when
  you close them. Human gates still wait for you.
- The client's own timeout for a tool call must be longer than the wait. tinyfab sends a progress
  notification every 15 s while waiting when the client asks for progress, which keeps clients that
  reset their timeout on progress happy. Claude Code waits long for MCP calls by default; if yours
  cuts them earlier, raise the `MCP_TOOL_TIMEOUT` environment variable (milliseconds) or set
  `"timeout": 600000` on the tinyfab server in `.mcp.json`. Gemini CLI waits 10 minutes by default
  (`timeout` on the server in its `settings.json`).
- Cancelling the call or closing the session ends the wait and leaves nothing behind.

### When a session ends while it holds work

A claimed task or judge check belongs to the session that claimed it. When that session ends,
tinyfab gives the work back instead of leaving it stuck until the lease runs out:

- The client ends its session (HTTP DELETE, `terminateSession()` in the MCP SDK): its working tasks
  go back to `queued` and its claimed judge checks back to pending at once.
- The client's process exits or its connection drops: once the session has no open connection left
  (its standing event stream included) for 60 s, tinyfab ends it and frees its work the same way. A
  reconnect within those 60 s keeps the claim (the MCP SDK reopens a dropped stream on its own).

The attempt ends with status `session_closed` and counts like an expired lease; the next agent gets
the feedback "Previous attempt's session closed without a submit." The task's timeline shows a
`session_closed` event (`check_session_closed` for a judge check) with the reason: `terminated`,
`closed` or `connection lost`. Stopping the tinyfab server frees nothing: after a restart the
claims and leases stand as before.

Agents should still call `task_heartbeat` on long work. Pass a short `note` (at most 200
characters, for example "running tests" or "rebasing onto main") to say what you are doing now: it
is recorded as a `task_progress` event, and the board shows the latest note of the current
attempt and its age on the working card, under the title ("running tests · 40s ago"). The note is the agent's own
words, not checked by tinyfab. A new claim starts without the last agent's note. A heartbeat without a note records nothing. A client that never opens the event stream
and never sends DELETE is not noticed when it goes away; its work comes back when the lease ends. A
living agent whose connection is gone for over 60 s (a laptop asleep) loses its claim: its submit is
refused with "not claimed by you", and it claims again.

## Cost

Agents often cannot see their own token use, so tinyfab can measure it for Claude Code sessions.

- **Opt in.** A Claude Code session passes its own session id to `agent_register` as
  `claude_session_id` (Claude Code sets it in the shell as `$CLAUDE_CODE_SESSION_ID`). Anything that
  is not a UUID is refused.
- **What is read.** At `task_submit`, tinyfab reads that one session's transcript,
  `~/.claude/projects/<folder>/<session id>.jsonl` and its subagent transcripts (or under
  `$CLAUDE_CONFIG_DIR` when set). Only the assistant records between the claim and the submit
  count, and each API message counts once (Claude Code writes one message as several records).
- **Judge checks.** A reviewer that passed its session id is measured the same way at
  `check_report`, for the window from its `check_claim` to the report. If the check's lease lapsed
  and it was claimed again, the window starts at the new claim. The cost is recorded on the check
  ("$0.12 measured" next to its score) and counted in the totals. Judges never report a cost.
- **Price.** Tokens are priced per model from a table kept by hand in `src/engine/pricing.ts`
  (input, output, cache read, 5 minute and 1 hour cache writes). A model missing from the table keeps
  its tokens and gets no dollar figure, with a note on the attempt.
- **Where it shows.** The attempt line says "$0.42 measured" or "$0.40 reported" (both when both
  exist). Metrics show measured and reported cost side by side, per station and per agent, and a
  **Cost** section answers where the money goes:
  - **By role**: attempts under their station's role, judge checks under the judge's role.
  - **Most expensive tasks**: the 20 tasks with the highest measured cost (then reported), each
    linking to its page.
  - **Retries by station**: what attempts after the first at a station cost, and their share of that
    station's attempt cost. A tile gives the overall share ("Retries cost 33% of the measured attempt
    cost"), measured when anything was measured, else reported.
  - **Judge checks**: measured cost per check, and how many graded checks were not measured.

  Every figure keeps measured and reported apart, and counts what has neither. A station
  `budget_usd` uses measured cost when there is one, else reported cost (judge checks are not part
  of the budget).
- **Not counted.** Work before the claim or after the submit (or the report), and idle waiting. If
  one session holds several claims at once, the windows overlap and the same tokens can count twice;
  the attempt or check carries a note when that happens.
- **Privacy.** tinyfab reads only the transcript of the session that passed its id, read-only, and
  stores numbers only: tokens per model, dollars, and a short note. The session id and the file path
  are never returned over MCP or the JSON API, and nothing is sent anywhere. Other clients keep
  reporting their cost in `task_submit`.

## The UI

`http://127.0.0.1:4317/`, read-only and live. The tabs are Board, Metrics and Factory. On each live event a
page fetches only what it shows (the board page its board, factory and metrics; the others their own).

**Board** (home, `#/`): a slim band of the animated floor on top (described below), so you see
the line working, then the line as columns, one per station in factory order, then **Shipped**.
Each column header has the station, its count and its role. A station only you work (a human gate
with no agent role, like merge-ready in the dev template) is titled **Your desk**, with the station
under it, and has a yellow tint. Each task is a card in its station's column: its number, its title
("Found while working on task N:" becomes a small "from #N"), a mark and its status in words
("approve the plan", "building · builder-n", "queued for test") and how long it has been at this
station ("4m"). A card that needs you (waiting for your approval, or blocked) has the yellow NEEDS
YOU tag and the first line of the agent's Recommendation, in whatever column it sits; yellow means
only that. A working card shows the agent's latest progress note and its age, and moves: a thin strip
runs along its bottom edge and its mark breathes (both stop when the system asks for reduced motion). In a column, cards
that need you come first, then working (an agent holds it, or its checks run), then waiting
(queued). Shipped holds the done count and the last 5 done tasks. On a phone the columns scroll
sideways, one column per screen with the edge of the next one showing, snapping into place; the
board opens on the column with a card that needs you (else the first station with work), and the
page itself never scrolls sideways.
Nothing on the board can be dragged or changed.

**Task** (`#/task/N`, opened from a card or a box on the floor) leads with the decision. A task that
waits for you has a yellow NEEDS YOU tag, the agent's Recommendation as the headline, three short
rows (What changes, Risk, Checks) and one command to say to your agent, `approve task N` (or
`unblock task N` for a blocked task), with a COPY button. The page never approves anything itself:
COPY only puts the command on your clipboard, and you approve, reject or unblock through your agent.
When the card has Impact, three more rows come first: For you, Code and Other (or one Impact row
with the agent's text when the lines are not labelled); an older card without Impact shows none and
no warning. When the card carries the work itself (a post, a verdict), it sits under the rows. Checks read
in one line: "All passed", "2 of 3 passed · ci running", "review failed (score 3)" or "lint
skipped" (a skipped check is never counted as passed). Any other task shows its title, its station,
its state in words and its checks, with no tag and no command. Everything else sits behind one closed
"Plan, brief and history" row: the rest of the decision card, the plan, the brief, feedback,
attempts (one line each with cost), checks, approvals and notes, and linked tasks, each closed with a
one-line summary. Long text shows its first lines and "show all"; a log shows its last 12 lines,
repeated lines grouped as "×3", and "show all" for the rest. When a reject or a failed review of this
task proposed a learning, a "Learnings from this task" block sits under the decision: the line, its
station, how often it was seen, and the sentence to say (`accept learning N`) with a COPY button.
The page refreshes on live events.

**Metrics** leads with three numbers: tasks shipped in the last 7 days, the share of station visits
whose first attempt passed, and the measured cost (or the reported cost, labelled so, when nothing
was measured). Below them, one bar per agent station for its first-try pass rate. A closed **More**
holds cost by role and what retries cost first, then the agents (active ones only; "show N retired"
adds agents not seen for 24 hours, each with its shipped count and first-try streak); an empty table
is not shown. `/api/metrics` still has everything else (time per station, checks, failures by root cause,
cost by task and judge checks), measured and reported kept apart (see [Cost](#cost)).

**Factory** shows how the line is built: one card per station, in order, every card with the same
parts. On top, an ant and who works it (the role, "you" on your desk, "done" at Shipped). Then its
outputs and checks ("by tinyfab" for an output a check writes, like the diff; "command"; the judge's
role and pass rule; "hidden" for a holdout, never its files). At its foot, where work goes next:
"passes: test", "fails 4 times: back to plan", "you approve: shipped", "you reject: back to test".
Human steps are **Your desk**, tinted yellow, and the line ends at **Shipped**. Under the cards: the factory.yaml version and when it changed, the number of roles,
and what tinyfab never does. Then, when there are any, one line per station with its waiting
learnings and how many lines its `learnings/<station>.md` holds, and "Learnings waiting for you",
each with its sentence to copy (see [Learnings](#learnings)). The versions open from a closed row.

The UI is React and shadcn/ui, in `web/`, with hash routes (`#/`, `#/metrics`, `#/factory`,
`#/task/<id>`): Schibsted Grotesk for words and JetBrains Mono for numbers, ids and labels, both
shipped in the package (nothing loads from the internet), square corners, hairline rules, and safety
yellow only for what needs you. It is light only (near-white surfaces, grey hairlines and black ink,
whatever the system's color scheme)
and stops moving under reduced motion. On a phone, tables become stacked rows, station cards stack,
and every link and button is at least 44 px tall.

The tinyfab ant is the logo and the tab icon. An empty board shows the ant and a line on how to
start, and the live dot becomes a small bobbing ant while a task is being worked or checked (it
stays still when the system asks for reduced motion).

The floor (`web/src/floor`, the band above the board) is one conveyor belt with a numbered column per agent station
("01 PLAN"), then one **YOUR DESK**, then "SHIPPED". Every open task is a crate with its number,
linked to the task, oldest first, at most 3 per column and then one "+N" crate. Every task that waits
for you sits at your desk, whatever gate it came from (a brief or plan to approve, a blocked task, a
task at a station with no agent): the ant there holds up a yellow YOU sign and the booth's hard-hat
yellow flag goes up and waves (lowered, still yellow, when nothing waits). Each station's ant wears a
yellow hard hat and holds a tool for its role (planner: clipboard, builder: wrench, tester:
checklist, reviewer: magnifying glass, writer: pen; any other role: a wrench):

- **Working** (an agent holds a claim there, or checks run): the tool moves and the agent's name sits
  under the belt.
- **Standing by** (only queued tasks): the ant stands still with its tool.
- **Asleep** (nothing there): the ant sleeps on a crate, z z fading in turn.

The truck at the end carries the shipped count. The belt and its rollers move only while something
is worked or checked. Each station label shows how many tasks passed there today ("02 BUILD · 4
today") when `/api/metrics` has it (your desk records approvals, not attempts, so it shows none);
streaks move to Metrics. On a phone the floor shows the whole line at a readable size and scrolls
sideways in its own box (the page never does); it opens on your desk when something waits there, at
the start of the line otherwise. When `/api/board` fails, or the live stream has
been down for 10 seconds, the belt snaps, the ant looks puzzled, and a RELOAD lever reloads the
page (it does nothing else). Under reduced motion it is a still frame, and nothing moves while the
tab is hidden.

The agents table on Metrics shows each agent's record ("7 shipped · 3 in a row") and each station
label on the floor how many tasks passed there today ("02 BUILD · 4 today"). The numbers come from
`/api/metrics` (if that fails, the floor draws without them) and are counted by agent name, so an
agent that reconnects keeps its record:

- **Shipped** (`shipped` on each agent): the agent's attempts that passed their station.
- **In a row** (`first_try_streak`): the agent's judged attempts (passed or failed), newest first,
  counted while each one passed on the first attempt at its station. A fail, or a pass that needed a
  second attempt, ends it. Released, expired and closed attempts are skipped: their work was never
  judged. Hidden when it is 0.
- **Today** (`passed_today` on each station): attempts that passed at that station and ended today,
  in the server's local time zone. Shown on agent stations only: your desk records approvals, not
  attempts.

## The speed line

[speed/](../speed) is a second factory this repo runs on itself: one task is one idea for making
the UI lighter to load, without changing how it looks. It is the dogfood line with two more command
checks at `build`, both run by tinyfab on a clean checkout of the branch and compared with `main`:

| Check | Passes when | Prints |
|---|---|---|
| `weight` | a first visit sends no more bytes than on `main` | JavaScript, CSS and HTML (gzipped), fonts (woff2) and the total, before and after |
| `looks` | board, metrics, factory and a task page match `main` pixel for pixel, on a desktop and on a phone, apart from rendering noise (under 0.05% of a picture) | each picture as `same` or `DIFFERENT`, and where the two versions were kept |

```bash
node dist/cli.js serve --dir speed --port 4318
```

Sessions opened in this repository reach it as the `tinyfab-speed` server (`.mcp.json`), next to
`tinyfab` for the dogfood line on 4317. Its seven human actions are on "ask" in
`.claude/settings.json`, like the dogfood ones.

Both sides show the same made-up tasks (`scripts/demo.mjs`) at the same frozen time. `looks` needs
Google Chrome. The scripts are read from `speed/checks/` in your folder, not from the branch, so a
builder cannot change what measures its work. The pictures do not prove the UI still behaves the
same: that is the tester's job. The build of `main` is kept in the temp folder, one per commit.

## Develop

```bash
npm install          # also builds dist/ (the server, then the UI into dist/ui)
npm run build        # the same, after a change; a new UI build shows on reload, server code needs a restart
npm run dev:ui       # the UI with live reload, reading /api from a tinyfab on 4317 (TINYFAB_URL)
npm test             # the whole suite, a few seconds, no network, no model
npm run typecheck
node scripts/demo.mjs /tmp/tf-demo && node dist/cli.js serve --dir /tmp/tf-demo   # made-up tasks
npm run record       # re-records docs/tour.gif and docs/social-preview.png (needs Google Chrome)
```

Where the code lives is in [AGENTS.md](../AGENTS.md).

### Releases

The plugin pins a release: `plugin/.mcp.json` runs `npx -y github:SamBagetAI/tinyfab#v<version>`.
A release, done by a person (tinyfab never tags or pushes):

1. Bump the version in `package.json` (and `package-lock.json`), `VERSION` in
   `src/mcp/server.ts`, `plugin/.claude-plugin/plugin.json` and the ref in `plugin/.mcp.json` and
   the design skill, together. `test/plugin.test.ts` fails if they differ.
2. Merge, then tag the merge commit `v<version>` and push the tag. The plugin install works only
   once that tag exists.

To try the plugin before a release, from a branch: copy `.claude-plugin/` and `plugin/` to a
scratch folder, change the ref in the copy's `plugin/.mcp.json` to `#<branch>`, then in a test
project run `claude plugin marketplace add <copy> --scope project` and
`claude plugin install tinyfab@tinyfab --scope project`.
