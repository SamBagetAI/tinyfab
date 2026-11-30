import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Engine } from "../src/engine/engine.js";
import { startServer, type RunningServer } from "../src/http.js";
import { loadFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";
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

/** The blank factory with these command checks at its "work" station (then a human review). */
function project(checks: string[]): string {
  const root = tempProject("blank");
  const f = join(root, "factory.yaml");
  const list = checks.map((run, i) => `\n      - { type: command, name: c${i + 1}, run: "${run}", timeout_s: 30 }`).join("");
  writeFileSync(f, readFileSync(f, "utf8").replace("    checks: []", `    checks:${list}`));
  return root;
}

const until = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** Starts a server with a short reply wait, registers a worker and claims a new task. */
async function claimed(checks: string[]) {
  const engine = makeEngine(project(checks));
  running = await startServer(engine, 0, "127.0.0.1", { replyWaitMs: 300 });
  const worker = await connect(running.port);
  await call(worker, "agent_register", { name: "worker-1", roles: ["worker"] });
  const t = await call(worker, "task_create", { brief: "Do the thing" });
  expect((await call(worker, "task_claim", { role: "worker" })).task.id).toBe(t.id);
  return { engine, worker, id: t.id as number };
}

describe("slow checks: the submit reply does not wait for them", () => {
  it("answers at once with the task in checking, stays responsive, and records the result later", async () => {
    const { engine, worker, id } = await claimed(["true", "sleep 2"]);
    const other = await connect(running!.port);

    const started = Date.now();
    const sub = await call(worker, "task_submit", { task_id: id, outputs: { result: "done" } });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(sub).toMatchObject({ checks_running: true, task: { id, state: "checking" } });
    expect(sub.checks).toMatchObject([{ name: "c1", status: "passed" }]);
    expect(sub.next).toMatch(/task_get/);

    // Another session is answered while the check runs.
    const t0 = Date.now();
    expect((await call(other, "task_list", {})).length).toBe(1);
    expect(Date.now() - t0).toBeLessThan(1000);

    await until(() => engine.getTask(id).task.state !== "checking");
    const got = await call(other, "task_get", { task_id: id });
    expect(got.task).toMatchObject({ station: "review", state: "awaiting_approval" });
    expect(got.attempts.at(-1).checks.map((c: { name: string; status: string }) => `${c.name}:${c.status}`)).toEqual(["c1:passed", "c2:passed"]);
  });

  it("a station with only quick checks still answers with the full result", async () => {
    const { worker, id } = await claimed(["true"]);
    const sub = await call(worker, "task_submit", { task_id: id, outputs: { result: "done" } });
    expect(sub.checks_running).toBeUndefined();
    expect(sub.checks).toMatchObject([{ name: "c1", status: "passed" }]);
    expect(sub.task).toMatchObject({ station: "review", state: "awaiting_approval" });
  });

  it("a slow check that fails still sends feedback after the early reply", async () => {
    const { engine, worker, id } = await claimed(["sleep 1; echo too short; exit 1"]);
    const sub = await call(worker, "task_submit", { task_id: id, outputs: { result: "done" } });
    expect(sub).toMatchObject({ checks_running: true, task: { state: "checking" } });

    await until(() => engine.getTask(id).task.state !== "checking");
    const t = engine.getTask(id).task;
    expect(t).toMatchObject({ station: "work", state: "queued" });
    expect(t.feedback).toMatch(/too short/);
  });
});

describe("slow checks: after a restart", () => {
  it("resumes the remaining checks of a task left in checking", async () => {
    const root = project(["true", "true"]);
    const db = openDb(":memory:");
    const first = new Engine({ root, factory: loadFactory(root), db });
    const w = first.registerAgent("worker-1", ["worker"]);
    const t = first.createTask("agent:worker-1", "Do the thing");
    first.claim(w.id, "worker");
    const { attempt_id } = await first.submit(w.id, t.id, { result: "done" });

    // As if the server stopped after the first check: the task is back in checking, the second check never ran.
    db.prepare("UPDATE tasks SET state = 'checking', station = 'work' WHERE id = ?").run(t.id);
    db.prepare("UPDATE attempts SET status = 'submitted' WHERE id = ?").run(attempt_id);
    db.prepare("DELETE FROM checks WHERE attempt_id = ? AND idx = 1").run(attempt_id);

    const second = new Engine({ root, factory: loadFactory(root), db });
    const resumed = second.resumeChecks();
    expect(resumed.tasks).toEqual([t.id]);
    await resumed.done;

    expect(second.getTask(t.id).task).toMatchObject({ station: "review", state: "awaiting_approval" });
    const ev = second.trace(t.id).find((e) => e.type === "checks_resumed");
    expect(ev?.payload).toMatchObject({ attempt_id, from: 1 });
    expect(second.getTask(t.id).attempts.at(-1)!.checks.map((c) => c.name)).toEqual(["c1", "c2"]);
  });

  it("leaves a task alone while a judge check waits for a reviewer", async () => {
    const e = makeEngine(tempProject("content"));
    const sam = e.registerAgent("sam", []);
    const writer = e.registerAgent("writer-1", ["writer"]);
    const t = e.createTask("agent:sam", "A short post");
    e.approve(t.id, undefined, sam.id);
    e.claim(writer.id, "writer");
    const sub = await e.submit(writer.id, t.id, { text: "Short and true." });
    expect(sub.pending_check).toBeTruthy();
    expect(e.getTask(t.id).task.state).toBe("checking");

    expect(e.resumeChecks().tasks).toEqual([]);
    expect(e.trace(t.id).some((x) => x.type === "checks_resumed")).toBe(false);
  });
});
