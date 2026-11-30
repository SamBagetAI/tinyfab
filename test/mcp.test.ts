import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startServer, type RunningServer } from "../src/http.js";
import type { Engine } from "../src/engine/engine.js";
import { makeEngine, tempProject } from "./helpers.js";

let running: RunningServer | undefined;
const clients: Client[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await running?.close();
  running = undefined;
});

async function connect(port: number): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = res.content[0]!.text;
  if (res.isError) return { error: text };
  return JSON.parse(text);
}

describe("MCP server: three agents run the content factory", () => {
  it("writer, reviewer and human move a task from brief to done over MCP", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const writer = await connect(running.port);
    const reviewer = await connect(running.port);
    const human = await connect(running.port);

    const tools = (await writer.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "agent_register", "check_claim", "check_report", "factory_check", "factory_describe", "factory_update", "failure_tag", "learning_accept", "learning_drop", "learning_list", "task_approve", "task_cancel", "task_claim",
      "task_create", "task_create_at", "task_get", "task_heartbeat", "task_list", "task_reject", "task_release",
      "task_submit", "task_title", "task_unblock", "trace_get",
    ]);

    // Sessions must register before agent-only actions.
    expect((await call(writer, "task_claim", { role: "writer" })).error).toMatch(/agent_register first/);

    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    await call(reviewer, "agent_register", { name: "reviewer-1", roles: ["reviewer"] });
    await call(human, "agent_register", { name: "sam" });

    const d = await call(human, "factory_describe");
    expect(d.stations.map((s: { id: string }) => s.id)).toEqual(["brief", "draft", "approve"]);

    const t = await call(human, "task_create", { brief: "Email to beta users: what changed this week" });
    expect(t.state).toBe("awaiting_approval");
    await call(human, "task_approve", { task_id: t.id });

    const claim = await call(writer, "task_claim", { role: "writer" });
    expect(claim.task.id).toBe(t.id);
    expect(claim.station.outputs.map((o: { name: string }) => o.name)).toEqual(["text", "sources"]);

    const sub = await call(writer, "task_submit", {
      task_id: t.id,
      outputs: { text: "Three things changed this week. Reply if one matters to you.", sources: "changelog" },
      evidence: [{ kind: "note", value: "kept under 300 chars" }],
      cost: { usd: 0.004, tokens_in: 1200, tokens_out: 90 },
    });
    expect(sub.checks).toMatchObject([{ name: "length", status: "passed" }]);
    expect(sub.pending_check).toMatchObject({ name: "claims", role: "reviewer" });

    // The writer cannot grade its own draft; the reviewer grades both judges.
    expect((await call(writer, "check_claim", {})).check).toBeNull();
    expect((await call(writer, "check_claim", { role: "reviewer" })).error).toMatch(/did not register role/);
    for (const name of ["claims", "voice"]) {
      const j = await call(reviewer, "check_claim", {});
      expect(j.check.name).toBe(name);
      expect(j.outputs.text).toContain("Three things changed");
      await call(reviewer, "check_report", { check_id: j.check.id, score: 5, comments: `${name}: fine` });
    }
    expect((await call(reviewer, "check_claim", {})).check).toBeNull();
    expect((await call(human, "task_get", { task_id: t.id })).task.state).toBe("awaiting_approval");

    // Nothing left for the writer while the human reads.
    expect((await call(writer, "task_claim", { role: "writer" })).task).toBeNull();

    const done = await call(human, "task_approve", { task_id: t.id, note: "ready to send" });
    expect(done.state).toBe("done");

    const trace = await call(human, "trace_get", { task_id: t.id });
    expect(trace.at(-2)).toMatchObject({ type: "task_approved", actor: "human(via sam)" });
    const detail = await call(writer, "task_get", { task_id: t.id });
    expect(detail.attempts[0]).toMatchObject({ cost_usd: 0.004, tokens_in: 1200, status: "passed" });
  });

  it("serves a plain status page and refuses requests without a session", async () => {
    running = await startServer(makeEngine(tempProject()), 0);
    const page = await fetch(`http://127.0.0.1:${running.port}/status.txt`).then((r) => r.text());
    expect(page).toContain('factory "content"');
    expect(page).toMatch(/draft\s+role writer/);
    const res = await fetch(`http://127.0.0.1:${running.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(400);
  });

  it("files found work with found_in and tells claiming agents about it", async () => {
    running = await startServer(makeEngine(tempProject()), 0);
    const writer = await connect(running.port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    const parent = await call(writer, "task_create_at", { brief: "Post about factories", station: "draft" });
    const claim = await call(writer, "task_claim", { role: "writer" });
    expect(claim.new_work).toContain(`found_in: ${parent.id}`);

    const child = await call(writer, "task_create", { brief: `Found while working on task ${parent.id}: fix the footer`, found_in: parent.id });
    expect(child).toMatchObject({ found_in: parent.id, station: "brief", state: "awaiting_approval" });
    expect(await call(writer, "task_create", { brief: "x", found_in: 999 })).toHaveProperty("error");
    const detail = await call(writer, "task_get", { task_id: parent.id });
    expect(detail.follow_ups).toMatchObject([{ id: child.id, state: "awaiting_approval" }]);
  });

  it("task_create takes a plain title and the agent working a task sets it with task_title", async () => {
    running = await startServer(makeEngine(tempProject()), 0);
    const writer = await connect(running.port);
    const other = await connect(running.port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    await call(other, "agent_register", { name: "writer-2", roles: ["writer"] });
    const titled = await call(writer, "task_create", { brief: "Long brief about the footer.", title: "Fix the footer" });
    expect(titled.title).toBe("Fix the footer");
    expect(await call(writer, "task_create", { brief: "x", title: "a".repeat(81) })).toHaveProperty("error");

    const t = await call(writer, "task_create_at", { brief: "Post about factories", station: "draft" });
    expect(t.title).toBeNull();
    await call(writer, "task_claim", { role: "writer" });
    expect((await call(other, "task_title", { task_id: t.id, title: "Not mine" })).error).toMatch(/not claimed by you/);
    expect((await call(writer, "task_title", { task_id: t.id, title: "  A post about factories  " })).title).toBe("A post about factories");
    expect((await call(writer, "task_get", { task_id: t.id })).task.title).toBe("A post about factories");
    const trace = await call(writer, "trace_get", { task_id: t.id });
    expect(JSON.stringify(trace)).toContain("task_titled");
  });

  it("refuses task_create past the first station; task_create_at places it as a human action", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const agent = await connect(running.port);
    await call(agent, "agent_register", { name: "sam" });

    const refused = await call(agent, "task_create", { brief: "Skip the brief gate", station: "draft" });
    expect(refused.error).toMatch(/Agents can only create tasks at the first station \("brief"\)/);
    expect(refused.error).toContain("task_create_at");
    expect(engine.listTasks()).toEqual([]);

    // The first station by name still works, for older clients.
    expect(await call(agent, "task_create", { brief: "At the start", station: "brief" })).toMatchObject({ station: "brief" });

    const placed = await call(agent, "task_create_at", { brief: "Already briefed", station: "draft", note: "brief agreed in chat" });
    expect(placed).toMatchObject({ station: "draft", state: "queued" });
    const created = engine.trace(placed.id).find((ev) => ev.type === "task_created")!;
    expect(created.actor).toBe("human(via sam)");
    expect(created.payload).toMatchObject({ station: "draft", note: "brief agreed in chat" });

    const tool = (await agent.listTools()).tools.find((t) => t.name === "task_create_at")!;
    expect(tool.description).toMatch(/^HUMAN ACTION\./);
  });
});

const listenerCount = (engine: Engine) => (engine as unknown as { listeners: Set<unknown> }).listeners.size;

async function untilTrue(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("MCP server: claims that wait for work", () => {
  it("a waiting task_claim returns a task created later, with a lease that starts at the claim", async () => {
    let clock = Date.parse("2026-11-29T10:00:00Z");
    const engine = makeEngine(tempProject(), () => new Date(clock));
    running = await startServer(engine, 0);
    const writer = await connect(running.port);
    const human = await connect(running.port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    await call(human, "agent_register", { name: "sam" });

    const baseline = listenerCount(engine);
    const waiting = call(writer, "task_claim", { role: "writer", wait_seconds: 10 });
    await untilTrue(() => listenerCount(engine) === baseline + 1);
    clock += 60_000;
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    const started = Date.now();
    const claim = await waiting;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(claim.task).toMatchObject({ id: t.id, state: "working", claimed_by: claim.task.claimed_by });
    expect(Date.parse(claim.station.lease_until)).toBeGreaterThan(clock);
    expect(listenerCount(engine)).toBe(baseline);
  });

  it("answers null after the wait, at once without one, and refuses more than 300 s", async () => {
    running = await startServer(makeEngine(tempProject()), 0);
    const writer = await connect(running.port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });

    let started = Date.now();
    const none = await call(writer, "task_claim", { role: "writer" });
    expect(none.task).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
    expect((await call(writer, "task_claim", { role: "writer", wait_seconds: 0 })).task).toBeNull();

    started = Date.now();
    const waited = await call(writer, "task_claim", { role: "writer", wait_seconds: 1 });
    expect(waited.task).toBeNull();
    expect(waited.message).toMatch(/after waiting 1 s/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);

    const tooLong = (await writer.callTool({ name: "task_claim", arguments: { role: "writer", wait_seconds: 301 } })) as { isError?: boolean; content: { text: string }[] };
    expect(tooLong.isError).toBe(true);
    expect(tooLong.content[0]!.text).toMatch(/300/);
    expect((await call(writer, "check_claim", { wait_seconds: 301 })).error).toMatch(/300/);
  });

  it("two waiters on one role: one task goes to exactly one, the next task to the other", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const a = await connect(running.port);
    const b = await connect(running.port);
    const human = await connect(running.port);
    await call(a, "agent_register", { name: "writer-a", roles: ["writer"] });
    await call(b, "agent_register", { name: "writer-b", roles: ["writer"] });
    await call(human, "agent_register", { name: "sam" });

    const baseline = listenerCount(engine);
    const results: Record<string, { task: { id: number; claimed_by: string } }> = {};
    const wa = call(a, "task_claim", { role: "writer", wait_seconds: 10 }).then((r) => (results.a = r));
    const wb = call(b, "task_claim", { role: "writer", wait_seconds: 10 }).then((r) => (results.b = r));
    await untilTrue(() => listenerCount(engine) === baseline + 2);

    const t1 = await call(human, "task_create_at", { brief: "First", station: "draft" });
    await untilTrue(() => Object.keys(results).length === 1);
    expect(listenerCount(engine)).toBe(baseline + 1);
    const t2 = await call(human, "task_create_at", { brief: "Second", station: "draft" });
    await Promise.all([wa, wb]);
    expect([results.a!.task.id, results.b!.task.id].sort()).toEqual([t1.id, t2.id]);
    expect(results.a!.task.claimed_by).not.toBe(results.b!.task.claimed_by);
  });

  it("a waiting check_claim gets a judge check when work is submitted, never the waiter's own", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const writer = await connect(running.port);
    const reviewer = await connect(running.port);
    const human = await connect(running.port);
    // The writer also holds the reviewer role, so only the name and session rule keep it off its own work.
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer", "reviewer"] });
    await call(reviewer, "agent_register", { name: "reviewer-1", roles: ["reviewer"] });
    await call(human, "agent_register", { name: "sam" });

    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(writer, "task_claim", { role: "writer" });

    const baseline = listenerCount(engine);
    const judged = call(reviewer, "check_claim", { wait_seconds: 10 });
    const own = call(writer, "check_claim", { wait_seconds: 1 });
    await untilTrue(() => listenerCount(engine) === baseline + 2);
    await call(writer, "task_submit", { task_id: t.id, outputs: { text: "Short and true.", sources: "changelog" } });

    const j = await judged;
    expect(j.check.name).toBe("claims");
    expect(j.task.id).toBe(t.id);
    expect((await own).check).toBeNull();
    expect(listenerCount(engine)).toBe(baseline);
  });

  it("a cancelled wait or a closed session leaves no listener behind", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const writer = await connect(running.port);
    const human = await connect(running.port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    await call(human, "agent_register", { name: "sam" });
    const baseline = listenerCount(engine);

    const abort = new AbortController();
    const cancelled = writer.callTool({ name: "task_claim", arguments: { role: "writer", wait_seconds: 30 } }, undefined, { signal: abort.signal });
    await untilTrue(() => listenerCount(engine) === baseline + 1);
    abort.abort();
    await expect(cancelled).rejects.toThrow();
    await untilTrue(() => listenerCount(engine) === baseline);

    const closing = await connect(running.port);
    await call(closing, "agent_register", { name: "writer-2", roles: ["writer"] });
    const pending = closing.callTool({ name: "task_claim", arguments: { role: "writer", wait_seconds: 30 } }).catch(() => null);
    await untilTrue(() => listenerCount(engine) === baseline + 1);
    await (closing.transport as StreamableHTTPClientTransport).terminateSession();
    await closing.close();
    await pending;
    await untilTrue(() => listenerCount(engine) === baseline);

    const t = await call(human, "task_create_at", { brief: "Nobody is waiting", station: "draft" });
    expect((await call(human, "task_get", { task_id: t.id })).task.state).toBe("queued");
  });

  it("a lease that expires while someone waits makes the task claimable by the waiter", async () => {
    let clock = Date.parse("2026-11-29T10:00:00Z");
    const engine = makeEngine(tempProject(), () => new Date(clock));
    running = await startServer(engine, 0);
    const first = await connect(running.port);
    const second = await connect(running.port);
    const human = await connect(running.port);
    await call(first, "agent_register", { name: "writer-1", roles: ["writer"] });
    await call(second, "agent_register", { name: "writer-2", roles: ["writer"] });
    await call(human, "agent_register", { name: "sam" });

    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(first, "task_claim", { role: "writer" });
    const baseline = listenerCount(engine);
    const waiting = call(second, "task_claim", { role: "writer", wait_seconds: 10 });
    await untilTrue(() => listenerCount(engine) === baseline + 1);

    clock += 24 * 3600_000;
    // Any event (or the 5 s poll) makes the waiter retry; its claim sweeps the expired lease.
    await call(human, "agent_register", { name: "sam-again" });
    const claim = await waiting;
    expect(claim.task.id).toBe(t.id);
    expect(claim.attempt.n).toBe(2);
    const trace = await call(human, "trace_get", { task_id: t.id });
    expect(trace.map((e: { type: string }) => e.type)).toContain("lease_expired");
  });
});

describe("MCP server: a session that ends frees its work", () => {
  /** A client whose standing GET event stream the test can cut, as a dropped connection would. */
  async function connectDroppable(port: number, reconnectMs = 20) {
    const streams: AbortController[] = [];
    const droppingFetch: typeof fetch = (input, init) => {
      if (init?.method !== "GET") return fetch(input, init);
      const cut = new AbortController();
      streams.push(cut);
      init.signal?.addEventListener("abort", () => cut.abort());
      return fetch(input, { ...init, signal: cut.signal });
    };
    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        fetch: droppingFetch,
        reconnectionOptions: { initialReconnectionDelay: reconnectMs, maxReconnectionDelay: reconnectMs, reconnectionDelayGrowFactor: 1, maxRetries: 5 },
      }),
    );
    clients.push(client);
    await untilTrue(() => streams.length > 0);
    return { client, streams };
  }

  async function setup(sessionGraceMs = 60_000) {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0, "127.0.0.1", { sessionGraceMs });
    const human = await connect(running.port);
    await call(human, "agent_register", { name: "sam" });
    return { engine, human, port: running.port };
  }

  const state = async (human: Client, id: number) => (await call(human, "task_get", { task_id: id })).task.state as string;

  it("a terminated session returns its task to the queue at once, and another writer takes attempt 2", async () => {
    const { human, port } = await setup();
    const first = await connect(port);
    await call(first, "agent_register", { name: "writer-1", roles: ["writer"] });
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    expect((await call(first, "task_claim", { role: "writer" })).task.id).toBe(t.id);

    await (first.transport as StreamableHTTPClientTransport).terminateSession();
    await first.close();

    expect(await state(human, t.id)).toBe("queued");
    const detail = await call(human, "task_get", { task_id: t.id });
    expect(detail.attempts.at(-1).status).toBe("session_closed");
    const trace = await call(human, "trace_get", { task_id: t.id });
    expect(trace.at(-1)).toMatchObject({ type: "session_closed", actor: "system" });

    const second = await connect(port);
    await call(second, "agent_register", { name: "writer-2", roles: ["writer"] });
    const claim = await call(second, "task_claim", { role: "writer" });
    expect(claim.task.id).toBe(t.id);
    expect(claim.attempt.n).toBe(2);
  });

  it("a client that only closes (no DELETE) loses its claim after the grace", async () => {
    const { human, port } = await setup(50);
    const writer = await connect(port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(writer, "task_claim", { role: "writer" });
    // Give the client's GET event stream time to open, so its drop is a sign of a dead client.
    await new Promise((r) => setTimeout(r, 100));
    expect(await state(human, t.id)).toBe("working");

    await writer.close();
    const deadline = Date.now() + 3000;
    while ((await state(human, t.id)) !== "queued" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(await state(human, t.id)).toBe("queued");
    const trace = await call(human, "trace_get", { task_id: t.id });
    expect(trace.at(-1)).toMatchObject({ type: "session_closed", payload: { reason: "connection lost" } });
  });

  it("a heartbeat note shows on the board and in the trace; a note over 200 chars is refused", async () => {
    const { human, port } = await setup();
    const writer = await connect(port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(writer, "task_claim", { role: "writer" });

    expect((await call(writer, "task_heartbeat", { task_id: t.id, note: "running tests" })).lease_until).toBeTruthy();
    const board = (await (await fetch(`http://127.0.0.1:${port}/api/board`)).json()) as { tasks: { id: number; progress_note: string | null }[] };
    expect(board.tasks.find((x) => x.id === t.id)!.progress_note).toBe("running tests");
    const trace = await call(human, "trace_get", { task_id: t.id });
    expect(trace.at(-1)).toMatchObject({ type: "task_progress", payload: { note: "running tests" } });

    const tooLong = (await writer.callTool({ name: "task_heartbeat", arguments: { task_id: t.id, note: "x".repeat(201) } })) as { isError?: boolean };
    expect(tooLong.isError).toBe(true);
  });

  it("a dropped event stream that comes back within the grace keeps the claim", async () => {
    const { human, port } = await setup(400);
    const { client: writer, streams } = await connectDroppable(port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(writer, "task_claim", { role: "writer" });

    streams.at(-1)!.abort();
    await untilTrue(() => streams.length > 1);
    await new Promise((r) => setTimeout(r, 600));
    expect(await state(human, t.id)).toBe("working");
    expect((await call(writer, "task_heartbeat", { task_id: t.id })).lease_until).toBeTruthy();
  });

  it("a reviewer whose session ends hands its judge check to another reviewer, never to the writer", async () => {
    const { human, port } = await setup();
    const writer = await connect(port);
    const r1 = await connect(port);
    const r2 = await connect(port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer", "reviewer"] });
    await call(r1, "agent_register", { name: "reviewer-1", roles: ["reviewer"] });
    await call(r2, "agent_register", { name: "reviewer-2", roles: ["reviewer"] });
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(writer, "task_claim", { role: "writer" });
    await call(writer, "task_submit", { task_id: t.id, outputs: { text: "Short and true.", sources: "changelog" } });
    const j = await call(r1, "check_claim", {});
    expect((await call(r2, "check_claim", {})).check).toBeNull();

    await (r1.transport as StreamableHTTPClientTransport).terminateSession();
    await r1.close();

    expect((await call(writer, "check_claim", {})).check).toBeNull();
    expect((await call(r2, "check_claim", {})).check.id).toBe(j.check.id);
    const trace = await call(human, "trace_get", { task_id: t.id });
    expect(trace.map((e: { type: string }) => e.type)).toContain("check_session_closed");
  });

  it("a session with no claims writes no task events, and stopping the server keeps claims", async () => {
    const { engine, human, port } = await setup(50);
    const idle = await connect(port);
    await call(idle, "agent_register", { name: "writer-idle", roles: ["writer"] });
    const writer = await connect(port);
    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    const t = await call(human, "task_create_at", { brief: "Note to beta users", station: "draft" });
    await call(writer, "task_claim", { role: "writer" });
    const before = (await call(human, "trace_get", { task_id: t.id })).length;

    await (idle.transport as StreamableHTTPClientTransport).terminateSession();
    await idle.close();
    expect((await call(human, "trace_get", { task_id: t.id })).length).toBe(before);

    await running!.close();
    running = undefined;
    await new Promise((r) => setTimeout(r, 150));
    const task = engine.getTask(t.id).task;
    expect(task.state).toBe("working");
    expect(engine.trace(t.id).some((e) => e.type === "session_closed")).toBe(false);
  });
});

describe("MCP server: agents see which factory they are on", () => {
  it("agent_register and factory_describe name the factory and its folder", async () => {
    const root = tempProject();
    running = await startServer(makeEngine(root), 0);
    const writer = await connect(running.port);
    const reg = await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    expect(reg.factory).toEqual({ name: "content", folder: resolve(root) });
    expect(reg.next).toContain(`You are on factory "content" in ${resolve(root)}`);
    expect((await call(writer, "factory_describe")).folder).toBe(resolve(root));
  });
});

const run = promisify(execFile);
const SCRIPT = join(import.meta.dirname, "..", "scripts", "mcp-call.mjs");
/** Runs scripts/mcp-call.mjs without TINYFAB_URL. Async: the server lives in this process. */
async function mcpCall(args: string[]) {
  const env = { ...process.env };
  delete env.TINYFAB_URL;
  try {
    const r = await run(process.execPath, [SCRIPT, ...args], { env });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    const err = e as { code: number; stdout: string; stderr: string };
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}
const agentCount = (engine: Engine) =>
  ((engine as unknown as { db: { prepare(s: string): { get(): { n: number } } } }).db.prepare("SELECT COUNT(*) AS n FROM agents").get()).n;

describe("scripts/mcp-call.mjs: never reaches a factory by accident", () => {
  it("refuses to run without a server", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const r = await mcpCall(["tester", "[]", "task_list", "{}"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("no server: pass --url or set TINYFAB_URL");
    expect(r.stderr).toContain("Usage:");
    expect(agentCount(engine)).toBe(0);
  });

  it("prints the factory it reached, then calls the tools", async () => {
    const root = tempProject();
    const engine = makeEngine(root);
    running = await startServer(engine, 0);
    const url = `http://127.0.0.1:${running.port}/mcp`;
    const r = await mcpCall(["--url", url, "--factory", "content", "tester", "[]", "task_create", JSON.stringify({ brief: "Note" })]);
    expect(r.code).toBe(0);
    expect(r.stderr.startsWith(`# factory content in ${resolve(root)} at ${url}`)).toBe(true);
    expect(r.stdout).toContain("# task_create\n");
    expect(engine.listTasks()).toHaveLength(1);
  });

  it("stops before registering when the factory is not the expected one", async () => {
    const engine = makeEngine(tempProject());
    running = await startServer(engine, 0);
    const url = `http://127.0.0.1:${running.port}/mcp`;
    const r = await mcpCall(["--url", url, "--factory", "tinyfab", "tester", "[]", "task_create", JSON.stringify({ brief: "Junk" })]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("# expected factory tinyfab, stopping before any call");
    expect(agentCount(engine)).toBe(0);
    expect(engine.listTasks()).toHaveLength(0);
  });
});

describe("factory_check over MCP", () => {
  it("passes a valid draft with a plain summary, explains problems with a fix, and writes nothing", async () => {
    const root = tempProject();
    const engine = makeEngine(root);
    running = await startServer(engine, 0);
    const client = await connect(running.port);
    const before = readFileSync(join(root, "factory.yaml"), "utf8");
    const files = readdirSync(root).sort();

    const good = await call(client, "factory_check", { content: before });
    expect(good.ok).toBe(true);
    expect(good.problems).toEqual([]);
    expect(good.summary).toContain("2. draft: done by the writer agent.");
    expect(good.summary).toContain("claims (graded by the reviewer agent, score >= 4)");
    expect(good.summary).toContain("Done means: ready for you.");

    const bad = before
      .replace("rubric: rubrics/claims.md", "rubric: rubrics/missing.md")
      .replace("name: voice\n        role: reviewer", "name: voice\n        role: writer")
      .replace("next: done", "next: publish");
    const res = await call(client, "factory_check", { content: bad });
    expect(res.ok).toBe(false);
    const problems = res.problems.map((p: { problem: string }) => p.problem);
    expect(problems).toContain('station "draft": judge "claims" rubric file "rubrics/missing.md" not found');
    expect(problems.some((p: string) => /judge "voice" must use a different role/.test(p))).toBe(true);
    expect(problems).toContain('station "approve": next "publish" is not a station');
    for (const p of res.problems) expect(p.fix.length).toBeGreaterThan(10);
    expect(res.problems.find((p: { problem: string }) => p.problem.includes("different role")).fix).toMatch(/never grades/);

    expect(readFileSync(join(root, "factory.yaml"), "utf8")).toBe(before);
    expect(readdirSync(root).sort()).toEqual(files);
    expect(engine.factoryVersions().length).toBe(0);
  });
});
