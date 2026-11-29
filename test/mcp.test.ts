import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startServer, type RunningServer } from "../src/http.js";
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
      "agent_register", "check_claim", "check_report", "factory_describe", "factory_update", "failure_tag", "task_approve", "task_cancel", "task_claim",
      "task_create", "task_get", "task_heartbeat", "task_list", "task_reject", "task_release",
      "task_submit", "task_unblock", "trace_get",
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
    const parent = await call(writer, "task_create", { brief: "Post about factories", station: "draft" });
    const claim = await call(writer, "task_claim", { role: "writer" });
    expect(claim.new_work).toContain(`found_in: ${parent.id}`);

    const child = await call(writer, "task_create", { brief: `Found while working on task ${parent.id}: fix the footer`, found_in: parent.id });
    expect(child).toMatchObject({ found_in: parent.id, station: "brief", state: "awaiting_approval" });
    expect(await call(writer, "task_create", { brief: "x", found_in: 999 })).toHaveProperty("error");
    const detail = await call(writer, "task_get", { task_id: parent.id });
    expect(detail.follow_ups).toMatchObject([{ id: child.id, state: "awaiting_approval" }]);
  });
});
