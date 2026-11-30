import { existsSync, readFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { ensureServer } from "../src/connect.js";
import { findServer, pidAlive } from "../src/discovery.js";
import { main, PORT_RANGE, serverInfoPath, startServe, type Serving } from "../src/main.js";
import { VERSION } from "../src/mcp/server.js";
import { tempProject } from "./helpers.js";

const serving: Serving[] = [];
const blockers: Server[] = [];
afterEach(async () => {
  for (const s of serving.splice(0)) await s.stop();
  for (const b of blockers.splice(0)) {
    b.closeAllConnections();
    await new Promise((r) => b.close(r));
  }
});

function get(port: number, path: string, host = `127.0.0.1:${port}`): Promise<{ status: number; body: string }> {
  return new Promise((ok, ko) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", ko);
    req.end();
  });
}

async function listenOn(port: number): Promise<boolean> {
  const s = createServer();
  return new Promise((ok) => {
    s.once("error", () => ok(false));
    s.listen(port, "127.0.0.1", () => {
      blockers.push(s);
      ok(true);
    });
  });
}

describe("tinyfab serve", () => {
  it("writes server.json, answers /health with the root, and removes server.json on stop", async () => {
    const root = tempProject();
    const s = await startServe(root, { port: 0 });
    const info = JSON.parse(readFileSync(serverInfoPath(root), "utf8"));
    expect(info).toMatchObject({ port: s.port, pid: process.pid, version: VERSION, root: resolve(root) });
    const health = await get(s.port, "/health");
    expect(JSON.parse(health.body)).toEqual({ ok: true, version: VERSION, root: resolve(root) });
    // A non-local Host is still refused.
    expect((await get(s.port, "/health", "evil.example:80")).status).toBe(403);
    await s.stop();
    expect(existsSync(serverInfoPath(root))).toBe(false);
  });

  it("moves to the next free port when the first one is busy", async () => {
    // Find two free ports in the range in a row; hold the first.
    let first = -1;
    for (const p of PORT_RANGE.slice(0, -1)) {
      if (await listenOn(p)) {
        first = p;
        break;
      }
    }
    expect(first).toBeGreaterThan(0);
    const s = await startServe(tempProject());
    serving.push(s);
    expect(s.port).not.toBe(first); // another test file may free a lower port meanwhile
    expect(PORT_RANGE).toContain(s.port);
  });

  it("with --idle, stops after the window with no session, and not while a session is open", async () => {
    const root = tempProject();
    const s = await startServe(root, { port: 0, idleMinutes: 0.01 }); // 600 ms
    serving.push(s);
    const client = new Client({ name: "t", version: "0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${s.port}/mcp`));
    await client.connect(transport);
    const raced = await Promise.race([s.stopped.then(() => "stopped"), new Promise((r) => setTimeout(() => r("open"), 1200))]);
    expect(raced).toBe("open");
    await transport.terminateSession();
    await client.close();
    const t0 = Date.now();
    await s.stopped;
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(existsSync(join(root, ".tinyfab", "server.json"))).toBe(false);
  });

  it("refuses a second server for the same folder, naming the port of the first", async () => {
    const root = tempProject();
    const first = await startServe(root, { port: 0 });
    serving.push(first);
    await expect(startServe(root)).rejects.toThrow(`tinyfab already runs for ${resolve(root)} on port ${first.port}`);
    // The first one still owns server.json.
    expect(JSON.parse(readFileSync(serverInfoPath(root), "utf8")).port).toBe(first.port);
  });

  it("finds a server of the folder that has no server.json, so connect reuses it and serve refuses", async () => {
    const root = tempProject();
    const s = await startServe(root); // on a port of the range
    serving.push(s);
    rmSync(serverInfoPath(root));
    expect(await findServer(root)).toEqual({ port: s.port, version: VERSION });
    expect(await ensureServer(root)).toEqual({ port: s.port, version: VERSION, started: false });
    await expect(startServe(root)).rejects.toThrow(/already runs/);
    // Another folder's server on the range is not this folder's.
    expect(await findServer(tempProject())).toBeNull();
  });

  it("refuses --idle and --port values that are not numbers", async () => {
    const root = tempProject();
    const errors: string[] = [];
    const orig = console.error;
    console.error = (m: string) => errors.push(m);
    try {
      expect(await main(["serve", "--dir", root, "--idle", "abc"])).toBe(1);
      expect(await main(["serve", "--dir", root, "--idle", "0"])).toBe(1);
      expect(await main(["serve", "--dir", root, "--port", "x"])).toBe(1);
    } finally {
      console.error = orig;
    }
    expect(errors[0]).toContain('--idle needs a number of minutes above 0, got "abc"');
    expect(errors[2]).toContain("--port needs a port number");
    expect(existsSync(serverInfoPath(root))).toBe(false);
  });

  it("holds serve.lock while it runs: refuses when a live process holds it, takes over a dead one's", async () => {
    const root = tempProject();
    mkdirSync(join(root, ".tinyfab"), { recursive: true });
    const lock = join(root, ".tinyfab", "serve.lock");
    writeFileSync(lock, String(process.ppid)); // a live process that is not a tinyfab server
    await expect(startServe(root, { port: 0 })).rejects.toThrow(`(process ${process.ppid})`);
    let dead = 999_999;
    while (pidAlive(dead)) dead++;
    writeFileSync(lock, String(dead));
    const s = await startServe(root, { port: 0 });
    expect(readFileSync(lock, "utf8")).toBe(String(process.pid));
    await s.stop();
    expect(existsSync(lock)).toBe(false);
  });

  it("leaves no timer behind after skipping a busy port", async () => {
    let busy = -1;
    for (const p of PORT_RANGE.slice(0, -1)) {
      if (await listenOn(p)) {
        busy = p;
        break;
      }
    }
    const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    const before = timers();
    const s = await startServe(tempProject());
    expect(s.port).not.toBe(busy);
    await s.stop();
    expect(timers()).toBeLessThanOrEqual(before);
  });
});
