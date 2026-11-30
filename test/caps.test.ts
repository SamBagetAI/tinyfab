import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startServer, type RunningServer } from "../src/http.js";
import { Engine, EngineError } from "../src/engine/engine.js";
import { FactoryError, loadFactory, parseFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";
import { type FactoryDescription, factoryModel } from "../web/src/lib/factory.js";
import { tempProject } from "./helpers.js";

// Caps on what one attempt may produce (station `limits`): max_new_tasks, max_evidence, max_output_chars.

/** The content factory with `limits` added to the draft station, an engine on it and its db for reading events. */
function capped(limits: string) {
  const root = tempProject();
  const f = join(root, "factory.yaml");
  writeFileSync(f, readFileSync(f, "utf8").replace("    on_fail: { retry: 2, then: block }\n", `    on_fail: { retry: 2, then: block }\n    limits: ${limits}\n`));
  const db = openDb(":memory:");
  const e = new Engine({ root, factory: loadFactory(root), db });
  const writer = e.registerAgent("writer-1", ["writer"]);
  const human = e.registerAgent("sam", []);
  const t = e.createTask("agent:sam", "A post about caps");
  e.approve(t.id, "go", human.id);
  e.claim(writer.id, "writer");
  const refusals = (taskId: number) =>
    (db.prepare("SELECT actor, payload_json FROM events WHERE task_id = ? AND type = 'cap_refused' ORDER BY id").all(taskId) as { actor: string; payload_json: string }[]).map(
      (r) => ({ actor: r.actor, ...JSON.parse(r.payload_json) }),
    );
  const taskCount = () => (db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as { n: number }).n;
  return { e, writer, human, task: t, refusals, taskCount };
}

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof EngineError) return err.message;
    throw err;
  }
  return null;
};

describe("caps: schema", () => {
  const yaml = (limits: string) => `version: 1\nname: t\nroles: { w: {} }\nstations:\n  - { id: a, role: w, limits: ${limits} }\n`;
  const problems = (limits: string) => {
    try {
      parseFactory(yaml(limits));
      return [];
    } catch (e) {
      if (e instanceof FactoryError) return e.problems;
      throw e;
    }
  };

  it("accepts the caps when absent, 0 or positive", () => {
    expect(parseFactory(yaml("{}")).stations[0]!.limits).toEqual({});
    expect(parseFactory(yaml("{ max_new_tasks: 0, max_evidence: 5 }")).stations[0]!.limits).toEqual({ max_new_tasks: 0, max_evidence: 5 });
  });

  it("refuses a negative or fractional cap, with the field path", () => {
    expect(problems("{ max_new_tasks: -1 }").join("\n")).toMatch(/max_new_tasks/);
    expect(problems("{ max_evidence: 1.5 }").join("\n")).toMatch(/max_evidence/);
  });
});

describe("caps: max_new_tasks", () => {
  it("refuses the third task_create from the agent holding the attempt and records it", () => {
    const { e, writer, task, refusals, taskCount } = capped("{ max_new_tasks: 2 }");
    e.createTask("agent:writer-1", "Found while working: one", undefined, 0, task.id, undefined, writer.id);
    e.createTask("agent:writer-1", "Found while working: two", undefined, 0, undefined, undefined, writer.id);
    const before = taskCount();
    expect(refusal(() => e.createTask("agent:writer-1", "Found while working: three", undefined, 0, task.id, undefined, writer.id))).toBe(
      "This station allows at most 2 new tasks per attempt; you have filed 2. Put the rest in your outputs for the person to read.",
    );
    expect(taskCount()).toBe(before);
    expect(refusals(task.id)).toEqual([{ actor: "agent:writer-1", station: "draft", cap: "max_new_tasks", limit: 2, count: 2 }]);
  });

  it("does not count another agent, or the same agent once it holds no attempt", async () => {
    const { e, writer, task, refusals } = capped("{ max_new_tasks: 0 }");
    const other = e.registerAgent("writer-2", ["writer"]);
    expect(e.createTask("agent:writer-2", "Another agent files this", undefined, 0, undefined, undefined, other.id).id).toBeGreaterThan(task.id);
    expect(refusal(() => e.createTask("agent:writer-1", "Not here", undefined, 0, undefined, undefined, writer.id))).toMatch(/at most 0 new tasks/);
    await e.submit(writer.id, task.id, { text: "Short post. One idea." });
    expect(e.createTask("agent:writer-1", "After the attempt", undefined, 0, undefined, undefined, writer.id).state).toBe("awaiting_approval");
    expect(refusals(task.id)).toHaveLength(1);
  });

  it("leaves task_create as it was when the station sets no cap", () => {
    const { e, writer, refusals, task } = capped("{}");
    for (let i = 0; i < 5; i++) e.createTask("agent:writer-1", `Found ${i}`, undefined, 0, undefined, undefined, writer.id);
    expect(refusals(task.id)).toEqual([]);
  });
});

describe("caps: max_evidence and max_output_chars", () => {
  it("refuses a submit over the evidence cap without ending the attempt, and accepts one at the cap", async () => {
    const { e, writer, task, refusals } = capped("{ max_evidence: 2 }");
    const ev = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "log", value: `line ${i}` }));
    await expect(e.submit(writer.id, task.id, { text: "Short post." }, ev(3))).rejects.toThrow(
      "This submit has 3 evidence items, over this station's limit of 2. Keep the ones that prove the work.",
    );
    expect(e.getTask(task.id).task).toMatchObject({ state: "working", claimed_by: writer.id });
    expect(refusals(task.id)).toEqual([{ actor: "agent:writer-1", station: "draft", cap: "max_evidence", limit: 2, count: 3 }]);
    const r = await e.submit(writer.id, task.id, { text: "Short post." }, ev(2));
    expect(r.attempt_id).toBeGreaterThan(0);
  });

  it("records the output size refusal as the same event", async () => {
    const { e, writer, task, refusals } = capped("{ max_output_chars: 10 }");
    await expect(e.submit(writer.id, task.id, { text: "x".repeat(11) })).rejects.toThrow(/over this station's limit of 10/);
    expect(refusals(task.id)).toEqual([{ actor: "agent:writer-1", station: "draft", cap: "max_output_chars", limit: 10, count: 11 }]);
  });
});

describe("caps: describe and the Factory page", () => {
  it("lists the caps as plain rules only where they are set", () => {
    const { e } = capped("{ max_output_chars: 80000, max_new_tasks: 3, max_evidence: 5 }");
    const d = e.describe() as unknown as FactoryDescription & { stations: { caps: string[] }[] };
    expect(d.stations.map((s) => s.caps)).toEqual([[], ["at most 80000 output chars", "at most 3 new tasks per attempt", "at most 5 evidence items"], []]);
    const draft = factoryModel(d).cards[1]!;
    expect(draft.rules.at(-1)).toBe("caps: 80000 chars, 3 new tasks, 5 evidence");
    expect(factoryModel(d).cards.flatMap((c) => c.rules).filter((r) => r.startsWith("caps:"))).toHaveLength(1);
  });
});

describe("caps: over MCP", () => {
  let running: RunningServer | undefined;
  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  it("an over-cap task_create returns an error with the plain reason", async () => {
    const { e, task } = capped("{ max_new_tasks: 0 }");
    running = await startServer(e, 0);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${running.port}/mcp`)));
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    await call("agent_register", { name: "writer-3", roles: ["writer"] });
    // writer-1 holds the only task; writer-3 claims nothing, so it is not capped yet.
    expect((await call("task_create", { brief: "Free to file" })).isError).toBeFalsy();
    const h = e.createTask("agent:sam", "Second post");
    e.approve(h.id, "go", e.registerAgent("sam-2", []).id);
    expect(JSON.parse((await call("task_claim", { role: "writer" })).content[0]!.text).task.id).toBe(h.id);
    const res = await call("task_create", { brief: "Found while working: more", found_in: h.id });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/at most 0 new tasks per attempt; you have filed 0/);
    expect(task.id).not.toBe(h.id);
    await client.close();
  });
});
