import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { EngineError, type Engine } from "./engine/engine.js";
import { createSessionServer, VERSION } from "./mcp/server.js";

export interface RunningServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");
const STATIC: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
};

/**
 * One local process: MCP over Streamable HTTP at /mcp, a read-only JSON API at /api,
 * a live event stream at /api/stream and the UI at /. Nothing outside /mcp can change state.
 */
export async function startServer(engine: Engine, port: number, host = "127.0.0.1"): Promise<RunningServer> {
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const streams = new Set<ServerResponse>();
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  const handleMcp = async (req: IncomingMessage, res: ServerResponse) => {
    const sid = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(sid) ? sid[0] : sid;
    const body = req.method === "POST" ? await readJson(req) : undefined;

    let transport = sessionId ? transports.get(sessionId) : undefined;
    if (!transport) {
      if (req.method !== "POST" || sessionId || !isInitializeRequest(body)) {
        return send(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "No valid session. Send an initialize request first." }, id: null });
      }
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableDnsRebindingProtection: true,
        allowedHosts,
        onsessioninitialized: (id) => {
          transports.set(id, created);
        },
        onsessionclosed: (id) => {
          transports.delete(id);
        },
      });
      created.onclose = () => {
        if (created.sessionId) transports.delete(created.sessionId);
      };
      await createSessionServer(engine).connect(created);
      transport = created;
    }
    await transport.handleRequest(req, res, body);
  };

  const handleApi = (path: string, res: ServerResponse) => {
    if (path === "/api/board") return send(res, 200, engine.board());
    if (path === "/api/metrics") return send(res, 200, engine.metrics());
    if (path === "/api/factory") return send(res, 200, { ...engine.describe(), versions: engine.factoryVersions(), version: VERSION });
    if (path === "/api/events") return send(res, 200, engine.recentEvents());
    const m = /^\/api\/tasks\/(\d+)$/.exec(path);
    if (m) return send(res, 200, engine.taskView(Number(m[1])));
    return send(res, 404, { error: "not found" });
  };

  const handleStream = (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`retry: 2000\n\n`);
    streams.add(res);
    req.on("close", () => streams.delete(res));
  };

  const off = engine.onEvent((e) => {
    const line = `data: ${JSON.stringify(e)}\n\n`;
    for (const s of streams) s.write(line);
  });
  const ping = setInterval(() => {
    for (const s of streams) s.write(`: ping\n\n`);
  }, 20_000);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://local");
    const path = url.pathname;
    const route = async () => {
      if (path === "/mcp") return handleMcp(req, res);
      // Everything else is read-only and only for this machine (blocks DNS rebinding).
      if (!allowedHosts.includes(String(req.headers.host))) return send(res, 403, { error: "forbidden host" });
      if (req.method !== "GET") return send(res, 405, { error: "read-only" });
      if (path === "/health") return send(res, 200, { ok: true, version: VERSION });
      if (path === "/status.txt") return sendText(res, statusText(engine));
      if (path === "/api/stream") return handleStream(req, res);
      if (path.startsWith("/api/")) return handleApi(path, res);
      const asset = STATIC[path];
      if (asset) return sendFile(res, asset[0], asset[1]);
      return send(res, 404, { error: "not found" });
    };
    route().catch((e: Error) => {
      if (res.headersSent) return;
      if (e instanceof EngineError) return send(res, 404, { error: e.message });
      send(res, 500, { error: e.message });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const actual = (server.address() as { port: number }).port;
  if (actual !== port) allowedHosts.push(`127.0.0.1:${actual}`, `localhost:${actual}`);

  return {
    server,
    port: actual,
    close: async () => {
      off();
      clearInterval(ping);
      for (const s of streams) s.end();
      streams.clear();
      for (const t of transports.values()) await t.close().catch(() => {});
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function statusText(engine: Engine): string {
  const d = engine.describe();
  const lines = [`tinyfab ${VERSION}: factory "${d.name}"`, ""];
  for (const s of d.stations) {
    const counts = Object.entries(s.counts).map(([k, v]) => `${k}: ${v}`).join(", ") || "empty";
    lines.push(`${s.id.padEnd(16)} ${(s.role ? `role ${s.role}` : "human").padEnd(18)} ${counts}`);
  }
  return lines.join("\n");
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      data += c;
      if (data.length > 10_000_000) reject(new Error("body too large"));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : undefined);
      } catch {
        resolve(undefined);
      }
    });
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
}

function sendText(res: ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(text);
}

function sendFile(res: ServerResponse, file: string, type: string) {
  const p = join(UI_DIR, file);
  if (!existsSync(p)) return send(res, 500, { error: `UI file ${file} missing` });
  res.writeHead(200, { "content-type": type, "cache-control": "no-cache", "x-content-type-options": "nosniff" }).end(readFileSync(p));
}
