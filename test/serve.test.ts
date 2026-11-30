import { existsSync, readFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PORT_RANGE, serverInfoPath, startServe, type Serving } from "../src/main.js";
import { VERSION } from "../src/mcp/server.js";
import { tempProject } from "./helpers.js";

const serving: Serving[] = [];
const blockers: Server[] = [];
afterEach(async () => {
  for (const s of serving.splice(0)) await s.stop();
  for (const b of blockers.splice(0)) await new Promise((r) => b.close(r));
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
    expect(s.port).toBeGreaterThan(first);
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
});
