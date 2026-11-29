import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { Engine } from "./engine/engine.js";
import { createSessionServer, VERSION } from "./mcp/server.js";

export interface RunningServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

/** One local process: MCP over Streamable HTTP at /mcp, status at / (the full UI comes in 0.3). */
export async function startServer(engine: Engine, port: number, host = "127.0.0.1"): Promise<RunningServer> {
  const transports = new Map<string, StreamableHTTPServerTransport>();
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

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://local");
    const route = async () => {
      if (url.pathname === "/mcp") return handleMcp(req, res);
      if (url.pathname === "/health") return send(res, 200, { ok: true, version: VERSION });
      if (url.pathname === "/" && req.method === "GET") return sendText(res, statusText(engine));
      return send(res, 404, { error: "not found" });
    };
    route().catch((e: Error) => {
      if (!res.headersSent) send(res, 500, { error: e.message });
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
      for (const t of transports.values()) await t.close().catch(() => {});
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
  lines.push("", "The full read-only UI arrives in 0.3. Agents connect at /mcp.");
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
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function sendText(res: ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(text);
}
