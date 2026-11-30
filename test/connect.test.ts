import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { connectInstructions } from "../src/connect.js";
import { PORT_RANGE, pidAlive } from "../src/discovery.js";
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

/** The pid of the server running for a folder: from server.json, or from serve.lock while it starts. */
function serverPid(root: string): number | null {
  for (const f of ["server.json", "serve.lock"]) {
    try {
      const text = readFileSync(join(root, ".tinyfab", f), "utf8");
      const pid = f === "server.json" ? JSON.parse(text).pid : Number(text.trim());
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {
      // not there
    }
  }
  return null;
}

/** Stops a server process: SIGTERM, then SIGKILL to its process group if it is still there after 3 s. */
async function stopServer(pid: number): Promise<boolean> {
  const exited = async (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!pidAlive(pid)) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return !pidAlive(pid);
  };
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return true;
  }
  if (await exited(3000)) return true;
  try {
    process.kill(-pid, "SIGKILL"); // started detached: its own process group
  } catch {
    process.kill(pid, "SIGKILL");
  }
  await exited(2000);
  return false;
}

const started = new Set<number>();
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  // Stop every server the tests started, even when the test failed.
  for (const root of roots.splice(0)) {
    const pid = serverPid(root);
    if (pid) started.add(pid);
  }
  const killed: number[] = [];
  for (const pid of started) if (!(await stopServer(pid))) killed.push(pid);
  const left = [...started].filter(pidAlive);
  started.clear();
  expect(left, "servers left running").toEqual([]);
  expect(killed, "servers that ignored SIGTERM").toEqual([]);
});

afterAll(() => {
  // Nothing from the compiled CLI of this run may still run.
  let leftover = "";
  try {
    leftover = execFileSync("pgrep", ["-f", out], { encoding: "utf8" }).trim();
  } catch {
    // pgrep exits 1 when nothing matches
  }
  rmSync(out, { recursive: true, force: true });
  expect(leftover, "processes left from the compiled CLI").toBe("");
});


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
    started.add(info.pid);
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

describe("a server on a fallback port", () => {
  let blocker: Server | undefined;
  afterEach(async () => {
    blocker?.closeAllConnections();
    await new Promise((r) => (blocker ? blocker.close(r) : r(null)));
    blocker = undefined;
  });

  /** Holds the first free port of the range, so serve has to skip at least one busy port. */
  async function holdAPort(): Promise<number> {
    for (const p of PORT_RANGE.slice(0, -2)) {
      const s = createServer();
      const ok = await new Promise<boolean>((r) => {
        s.once("error", () => r(false));
        s.listen(p, "127.0.0.1", () => r(true));
      });
      if (ok) {
        blocker = s;
        return p;
      }
    }
    throw new Error("no free port in the range");
  }

  function serve(root: string, extra: string[] = []) {
    const child = spawn(process.execPath, [join(out, "cli.js"), "serve", "--dir", root, ...extra], { stdio: "ignore" });
    started.add(child.pid!);
    const exit = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
    return { child, exit };
  }

  const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms))]);

  it("exits on SIGTERM", async () => {
    const busy = await holdAPort();
    const root = tempProject();
    const { child, exit } = serve(root);
    const info = await until(async () => {
      try {
        return JSON.parse(readFileSync(join(root, ".tinyfab", "server.json"), "utf8"));
      } catch {
        return null;
      }
    });
    expect(info.port).toBeGreaterThan(busy);
    child.kill("SIGTERM");
    expect(await within(exit, 3000)).toBe(0);
  }, 20_000);

  it("exits by itself after --idle", async () => {
    const busy = await holdAPort();
    const root = tempProject();
    const { exit } = serve(root, ["--idle", "0.01"]);
    const info = await until(async () => {
      try {
        return JSON.parse(readFileSync(join(root, ".tinyfab", "server.json"), "utf8"));
      } catch {
        return null;
      }
    });
    expect(info.port).toBeGreaterThan(busy);
    expect(await within(exit, 5000)).toBe(0);
  }, 20_000);
});

describe("connect instructions", () => {
  it("say when the running server has another version", () => {
    expect(connectInstructions("/p", { factory: true, serverVersion: VERSION })).not.toContain("Note:");
    expect(connectInstructions("/p", { factory: true, serverVersion: "0.0.1" })).toContain("the running tinyfab server is version 0.0.1");
    expect(connectInstructions("/p", { factory: false })).toContain("design skill");
  });
});
