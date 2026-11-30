# AGENTS.md

## Working on tinyfab

- Everything in the repository is in English, in plain words: code, comments, messages, docs. No
  em-dash anywhere.
- tinyfab never runs agents and never acts outside the project folder: no publishing, sending,
  merging, pushing or deploying. Its last state is "done", which means ready for a person.
- Every state change goes through `src/engine/engine.ts` and writes an event. The UI and the metrics
  read only what the store recorded.
- Human actions (`task_approve`, `task_reject`, `task_unblock`, `task_create_at`, `factory_update`,
  `learning_accept`, `learning_drop`) are marked as such and stay on "ask" in agents. Never add a
  path that does them automatically.
- A judge check never runs on work from its own session or from an agent with the same name.
  Holdout files and scorer logs are never returned over MCP.
- The UI and the JSON API are read-only and answer only this machine.
- A change comes with tests (`npm test`) and with `docs/guide.md` brought up to date. The README stays
  short; the design is in `docs/spec.md`.

## Where things live

- `src/factory/schema.ts`: the `factory.yaml` schema and its validation rules.
- `src/engine/engine.ts`: task lifecycle, checks, judges, gates, decision cards, events.
  `src/engine/metrics.ts`: metrics from the store. `src/engine/checks.ts`: running commands.
- `src/mcp/server.ts`: the MCP tools, one server per session.
- `src/http.ts`: the local server (`/mcp`, the read-only `/api`, the `/api/stream` events, the UI).
- `src/main.ts`: the CLI. `src/status.ts`: the status text shared by the CLI and `/status.txt`.
- `web/`: the read-only UI (React, shadcn/ui, Tailwind), built by `npm run build` into `dist/ui`.
  `web/src/lib/` holds the page models (`board.ts`, `metrics.ts`, `factory.ts`) and the hash routes
  (`route.ts`); the floor is in `web/src/floor/`. Files in `web/public/` (the tab icon) are copied
  as they are.
- `templates/`: example factories for `tinyfab init`, listed by `tinyfab templates` (`src/templates.ts`).
- `dogfood/`: the factory this repo runs on itself (the dev template).
- `speed/`: a second factory for this repo, for a lighter UI that looks the same: the dogfood line
  plus the `weight` and `looks` checks in `speed/checks/`.
- `test/`: vitest. `test/mcp.test.ts` runs real MCP clients end to end.
- `scripts/`: `demo.mjs` (made-up tasks), `record.mjs` (README pictures), `mcp-call.mjs` (call tools
  from a shell).

## graphify: a map of the code

If `graphify-out/graph.json` exists (made with [graphify](https://github.com/Graphify-Labs/graphify),
see CONTRIBUTING.md), use it before searching or reading files:

- `graphify query "<question>"` to find where something lives, before the first grep or file read.
  Put this rule in the prompt of every subagent that explores the code.
- `graphify explain "<path>::<name>()"` for what a function calls and what calls it, before
  changing it. `graphify path "<A>" "<B>"` for how two things connect.
- Read whole files only for the lines the graph pointed to.
- After changing code, run `npm run graph` (it uses no model and takes seconds).

`graphify-out/` is ignored by git: each person builds their own.
