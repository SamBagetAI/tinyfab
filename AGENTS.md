# AGENTS.md

Map for agents working on tinyfab. Keep this file short; details live in the linked files.

- What and why: [SPEC.md](SPEC.md) (design, MCP tools, roadmap). [README.md](README.md) (user view).
- Code:
  - `src/factory/schema.ts`: factory.yaml schema and validation rules.
  - `src/engine/engine.ts`: task lifecycle, checks, approvals, events. All state changes go through here.
  - `src/mcp/server.ts`: MCP tools (one server per session).
  - `src/http.ts`: local HTTP server (/mcp, status page).
  - `src/main.ts`: CLI (init, serve, validate, mcp-config).
  - `templates/`: starter factories copied by `tinyfab init`.
- Tests: `npm test` (vitest). `test/mcp.test.ts` runs two real MCP clients end to end.
- Rules:
  - Every state change writes an event; the UI and metrics read only events.
  - tinyfab never runs agents and never acts outside the project folder.
  - A judge check never runs on its own work; hidden files are never served over MCP.
  - Writing style for docs and messages: plain words, no em-dash.
