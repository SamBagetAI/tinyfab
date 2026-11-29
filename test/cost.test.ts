import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Engine, EngineError } from "../src/engine/engine.js";
import { loadFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";
import { startServer, type RunningServer } from "../src/http.js";
import { tempProject } from "./helpers.js";
import { SESSION, claudeDir, record } from "./transcript.js";

const SHORT = "Short post. One idea. A question?";
const LONG = "x".repeat(1400);
/** One million input tokens on claude-opus-5-5: exactly $4. */
const MILLION_IN = { input_tokens: 1_000_000, output_tokens: 0 };

function engineAt(root: string, dir: string, clock: { t: Date }) {
  return new Engine({ root, factory: loadFactory(root), db: openDb(":memory:"), now: () => clock.t, claudeDir: dir });
}

describe("measured cost: engine", () => {
  it("measures an attempt from the agent's own transcript between claim and submit", async () => {
    const dir = claudeDir([
      record("2026-11-29T09:00:00.000Z", "msg_early", "claude-opus-5-5", MILLION_IN), // before the claim
      record("2026-11-29T10:10:00.000Z", "msg_1", "claude-opus-5-5", MILLION_IN),
      record("2026-11-29T10:10:00.000Z", "msg_1", "claude-opus-5-5", MILLION_IN), // same message again
    ]);
    const clock = { t: new Date("2026-11-29T10:00:00.000Z") };
    const e = engineAt(tempProject(), dir, clock);
    const writer = e.registerAgent("writer-1", ["writer"], SESSION);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    clock.t = new Date("2026-11-29T10:20:00.000Z");
    await e.submit(writer.id, t.id, { text: SHORT }, [], { usd: 0.5 });

    const a = e.getTask(t.id).attempts[0]!;
    expect(a).toMatchObject({ measured_usd: 4, cost_usd: 0.5, measured_note: null });
    expect(a.measured_tokens).toEqual({ "claude-opus-5-5": { input: 1_000_000, output: 0, cache_read: 0, cache_write: 0 } });
    const ev = e.trace(t.id).find((x) => x.type === "cost_measured");
    expect(ev?.payload).toMatchObject({ usd: 4, tokens: { input: 1_000_000 }, messages: 1 });
    expect(JSON.stringify(e.trace(t.id))).not.toContain(SESSION);

    const m = e.metrics();
    expect(m.cost).toMatchObject({ measured_usd: 4, reported_usd: 0.5, measured_attempts: 1, attempts_without_cost: 0 });
    expect(m.stations.find((s) => s.id === "draft")).toMatchObject({ measured_usd: 4, reported_usd: 0.5 });
    expect(m.agents.find((x) => x.name === "writer-1")).toMatchObject({ measured_usd: 4, reported_usd: 0.5 });
  });

  it("measures nothing for an agent without a session, and refuses a session id that is not a UUID", async () => {
    const clock = { t: new Date("2026-11-29T10:00:00.000Z") };
    const e = engineAt(tempProject(), claudeDir([record("2026-11-29T10:10:00.000Z", "m", "claude-opus-5-5", MILLION_IN)]), clock);
    expect(() => e.registerAgent("w", ["writer"], "../x")).toThrow(EngineError);
    const writer = e.registerAgent("writer-1", ["writer"]);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    clock.t = new Date("2026-11-29T10:20:00.000Z");
    await e.submit(writer.id, t.id, { text: SHORT }, [], { usd: 0.01 });
    expect(e.getTask(t.id).attempts[0]).toMatchObject({ measured_usd: null, measured_note: null, cost_usd: 0.01 });
    expect(e.trace(t.id).some((x) => x.type.startsWith("cost_"))).toBe(false);
  });

  it("notes why when the transcript is missing", async () => {
    const clock = { t: new Date("2026-11-29T10:00:00.000Z") };
    const e = engineAt(tempProject(), claudeDir([], [], "11111111-2222-4333-8444-555555555555"), clock);
    const writer = e.registerAgent("writer-1", ["writer"], SESSION);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    await e.submit(writer.id, t.id, { text: SHORT });
    expect(e.getTask(t.id).attempts[0]).toMatchObject({ measured_usd: null, measured_note: "no transcript found for this session" });
    expect(e.trace(t.id).find((x) => x.type === "cost_not_measured")?.payload).toMatchObject({ reason: "no transcript found for this session" });
  });

  it("blocks on measured cost when it passes the station budget", async () => {
    const root = tempProject();
    const f = join(root, "factory.yaml");
    writeFileSync(f, readFileSync(f, "utf8").replace("    on_fail: { retry: 2, then: block }\n", "    on_fail: { retry: 2, then: block }\n    limits: { budget_usd: 1 }\n"));
    const clock = { t: new Date("2026-11-29T10:00:00.000Z") };
    const e = engineAt(root, claudeDir([record("2026-11-29T10:10:00.000Z", "m", "claude-opus-5-5", MILLION_IN)]), clock);
    const writer = e.registerAgent("writer-1", ["writer"], SESSION);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    clock.t = new Date("2026-11-29T10:20:00.000Z");
    // Reported $0.01 is under the budget; measured $4 is over it.
    const r = await e.submit(writer.id, t.id, { text: LONG }, [], { usd: 0.01 });
    expect(r.task.state).toBe("blocked");
    expect(e.trace(t.id).find((x) => x.type === "task_blocked")?.payload).toMatchObject({ reason: "budget", spent: 4, budget: 1 });
  });
});

describe("measured cost: over MCP", () => {
  let running: RunningServer | undefined;
  const clients: Client[] = [];
  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => {});
    await running?.close();
    running = undefined;
  });

  async function connect(port: number) {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    clients.push(client);
    return client;
  }
  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return res.isError ? { error: res.content[0]!.text } : JSON.parse(res.content[0]!.text);
  }

  it("agent_register takes claude_session_id; task_get shows the measured cost; the API never shows the id or the path", async () => {
    const dir = claudeDir([]);
    const transcript = join(dir, "projects", "-tmp-some-project", `${SESSION}.jsonl`);
    const root = tempProject();
    const engine = new Engine({ root, factory: loadFactory(root), db: openDb(":memory:"), claudeDir: dir });
    running = await startServer(engine, 0);
    const writer = await connect(running.port);
    const human = await connect(running.port);

    expect((await call(writer, "agent_register", { name: "w", roles: ["writer"], claude_session_id: "not-a-uuid" })).error).toMatch(/UUID/);
    const reg = await call(writer, "agent_register", { name: "writer-1", roles: ["writer"], claude_session_id: SESSION });
    expect(JSON.stringify(reg)).not.toContain(SESSION);
    await call(human, "agent_register", { name: "sam" });
    const t = await call(human, "task_create", { brief: "Email to beta users" });
    await call(human, "task_approve", { task_id: t.id });
    await call(writer, "task_claim", { role: "writer" });
    // The agent works: its Claude Code session writes usage into its transcript.
    await new Promise((r) => setTimeout(r, 5));
    appendFileSync(transcript, record(new Date().toISOString(), "msg_1", "claude-sonnet-5-5", { input_tokens: 1000, output_tokens: 100 }) + "\n");
    await new Promise((r) => setTimeout(r, 5));
    await call(writer, "task_submit", { task_id: t.id, outputs: { text: SHORT } });

    const detail = await call(human, "task_get", { task_id: t.id });
    // claude-sonnet-5-5: 1000 x $2 + 100 x $10 per million.
    expect(detail.attempts[0].measured_usd).toBeCloseTo(0.003, 10);
    expect(detail.attempts[0].cost_usd).toBeNull();

    for (const path of ["/api/board", "/api/metrics", "/api/events", `/api/tasks/${t.id}`]) {
      const body = await fetch(`http://127.0.0.1:${running.port}${path}`).then((r) => r.text());
      expect(body).not.toContain(SESSION);
      expect(body).not.toContain(dir);
    }
    const m = await fetch(`http://127.0.0.1:${running.port}/api/metrics`).then((r) => r.json());
    expect(m.cost.measured_attempts).toBe(1);
  });
});
