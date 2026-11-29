# AGENTS.md

Map for agents working on tinyfab. Keep this file short; details live in the linked files.

- What and why: [SPEC.md](SPEC.md) (design, MCP tools, roadmap). [README.md](README.md) (user view).
- Code:
  - `src/factory/schema.ts`: factory.yaml schema and validation rules.
  - `src/engine/engine.ts`: task lifecycle, checks, approvals, events. All state changes go through here.
  - `src/mcp/server.ts`: MCP tools (one server per session).
  - `src/engine/metrics.ts`: metrics computed from the store.
  - `src/http.ts`: local HTTP server (/mcp, read-only /api, /api/stream SSE, UI files).
  - `ui/`: the read-only UI (plain HTML, CSS, JS; no build step).
  - `src/main.ts`: CLI (init, serve, validate, mcp-config).
  - `templates/`: starter factories copied by `tinyfab init` (content, dev, blank).
  - `dogfood/`: the factory this repo runs on itself (dev template).
- Tests: `npm test` (vitest). `test/mcp.test.ts` runs real MCP clients end to end; `test/ui.test.ts` covers the API and live stream.
- Rules:
  - Every state change writes an event; the UI and metrics read only events.
  - tinyfab never runs agents and never acts outside the project folder.
  - A judge check never runs on its own work; holdout files and scorer logs are never returned over MCP.
  - Human actions (approve, reject, unblock, factory_update) stay on "ask" in agents.
  - Writing style for docs and messages: plain words, no em-dash.
