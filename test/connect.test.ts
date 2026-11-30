import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { connectInstructions } from "../src/connect.js";
import { VERSION } from "../src/mcp/server.js";
import { TEMPLATES, tempProject } from "./helpers.js";

// connect starts `serve` from the cli.js next to it, so these tests run the compiled CLI. It is
// compiled inside node_modules so the compiled files find the dependencies.
const REPO = join(import.meta.dirname, "..");
let out = "";
const clients: Client[] = [];
const roots: string[] = [];

beforeAll(() => {
  out = mkdtempSync(join(REPO, "node_modules", ".tinyfab-connect-test-"));
  execFileSync(process.execPath, [join(REPO, "node_modules", "typescript", "bin", "tsc"), "-p", join(REPO, "tsconfig.json"), "--outDir", out, "--sourceMap", "false"], { stdio: "inherit" });
}, 60_000);

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  // Stop the servers the tests started.
  for (const root of roots.splice(0)) {
    try {
      const { pid } = JSON.parse(readFileSync(join(root, ".tinyfab", "server.json"), "utf8"));
      process.kill(pid, "SIGTERM");
    } catch {
      // not started or already stopped
    }
  }
});

afterAll(() => rmSync(out, { recursive: true, force: true }));

async function connect(root: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(out, "cli.js"), "connect", "--dir", root], stderr: "pipe" }));
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = res.content[0]!.text;
  return res.isError ? { error: text } : JSON.parse(text);
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("tinyfab connect", () => {
  it("two sessions start one server and share it; closing one frees its claim at once", async () => {
    const root = tempProject();
    roots.push(root);
    const [writer, human] = await Promise.all([connect(root), connect(root)]);
    const info = JSON.parse(readFileSync(join(root, ".tinyfab", "server.json"), "utf8"));
    expect(writer.getInstructions()).toContain("call agent_register first");

    await call(writer, "agent_register", { name: "writer-1", roles: ["writer"] });
    await call(human, "agent_register", { name: "sam" });
    const t = await call(human, "task_create", { brief: "A post about rye bread" });
    await call(human, "task_approve", { task_id: t.id });
    const claim = await call(writer, "task_claim", { role: "writer" });
    expect(claim.task.id).toBe(t.id);
    // Both sessions reached the same server: still the one in server.json.
    expect(JSON.parse(readFileSync(join(root, ".tinyfab", "server.json"), "utf8")).pid).toBe(info.pid);

    await writer.close();
    const back = await until(async () => {
      const got = await call(human, "task_get", { task_id: t.id });
      return got.task.state === "queued" ? got : null;
    }, 3000);
    expect(back.task.claimed_by).toBeNull();
  }, 40_000);

  it("before factory.yaml exists, serves only factory_check, then the tools once it is written", async () => {
    const root = mkdtempSync(join(tmpdir(), "tinyfab-connect-"));
    roots.push(root);
    const client = await connect(root);
    expect(client.getInstructions()).toContain("only factory_check is available");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["factory_check"]);

    const draft = readFileSync(join(TEMPLATES, "content", "factory.yaml"), "utf8");
    const checked = await call(client, "factory_check", { content: draft });
    expect(checked.ok).toBe(false); // the guides and rubrics are not written yet
    expect(checked.problems.map((p: { problem: string }) => p.problem)).toContain('guides: file "guides/voice.md" not found');
    expect((await call(client, "agent_register", { name: "x" })).error).toMatch(/No factory.yaml/);

    let changed = false;
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      changed = true;
    });
    cpSync(join(TEMPLATES, "content"), root, { recursive: true });
    const tools = await until(async () => {
      const names = (await client.listTools()).tools.map((t) => t.name);
      return names.includes("task_claim") ? names : null;
    }, 10_000);
    expect(tools).toContain("factory_check");
    await until(async () => changed, 3000);
    expect((await call(client, "agent_register", { name: "sam" })).agent.name).toBe("sam");
  }, 40_000);
});

describe("connect instructions", () => {
  it("say when the running server has another version", () => {
    expect(connectInstructions("/p", { factory: true, serverVersion: VERSION })).not.toContain("Note:");
    expect(connectInstructions("/p", { factory: true, serverVersion: "0.0.1" })).toContain("the running tinyfab server is version 0.0.1");
    expect(connectInstructions("/p", { factory: false })).toContain("design skill");
  });
});
