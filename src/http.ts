import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { EngineError, type Engine } from "./engine/engine.js";
import { createSessionServer, type SessionServer, VERSION } from "./mcp/server.js";
import { statusText } from "./status.js";

export interface RunningServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** The React UI, built by `npm run build:ui` into dist/ui, next to this file once compiled. */
const WEB_DIR = join(HERE, "ui");
/** The classic UI (plain files in ui/), served under /classic/ until its tests and docs move to the React UI. */
const UI_DIR = join(HERE, "..", "ui");
const STATIC: Record<string, [file: string, type: string]> = {
  "/classic/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/floor.js": ["floor.js", "text/javascript; charset=utf-8"],
  "/ant.svg": ["ant.svg", "image/svg+xml"],
  "/ant-mark.svg": ["ant-mark.svg", "image/svg+xml"],
};

export interface ServerOptions {
  /**
   * How long a session may stay with no open connection, after its event stream was open once,
   * before tinyfab ends it and returns its claimed work to the queue. Default 60 s.
   */
  sessionGraceMs?: number;
  /** Where the built React UI is. Default: dist/ui next to the compiled server. */
  webDir?: string;
  /** How long task_submit and check_report wait for checks before answering. Default 20 s. */
  replyWaitMs?: number;
}

/** Default grace before a session whose connections all dropped is ended. */
export const SESSION_GRACE_MS = 60_000;

type LiveSession = {
  transport: StreamableHTTPServerTransport;
  session: SessionServer;
  /** Requests of this session still open, including its standing GET event stream. */
  open: number;
  /** The client opened its GET event stream at least once, so dropping it means something. */
  streamSeen: boolean;
  grace: NodeJS.Timeout | null;
};

/**
 * One local process: MCP over Streamable HTTP at /mcp, a read-only JSON API at /api,
 * a live event stream at /api/stream and the UI at /. Nothing outside /mcp can change state.
 */
export async function startServer(engine: Engine, port: number, host = "127.0.0.1", opts: ServerOptions = {}): Promise<RunningServer> {
  const sessions = new Map<string, LiveSession>();
  const streams = new Set<ServerResponse>();
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const graceMs = opts.sessionGraceMs ?? SESSION_GRACE_MS;
  // The built UI's folder. Each file is looked up on disk per request, so a rebuild needs no restart.
  const webDir = opts.webDir ?? WEB_DIR;
  // On shutdown, sessions close without releasing work: a restart keeps claims and leases decide.
  let shuttingDown = false;

  /** Ends a session once: forgets it and, unless the server is stopping, frees the work it held. */
  const endSession = (id: string, reason: string) => {
    const live = sessions.get(id);
    if (!live) return;
    sessions.delete(id);
    if (live.grace) clearTimeout(live.grace);
    if (!shuttingDown) live.session.closeSession(reason);
  };

  /** Counts open requests per session; when none is left after the stream was seen, starts the grace. */
  const track = (id: string, req: IncomingMessage, res: ServerResponse) => {
    const live = sessions.get(id);
    if (!live) return;
    if (live.grace) clearTimeout(live.grace);
    live.grace = null;
    live.open++;
    if (req.method === "GET") live.streamSeen = true;
    res.once("close", () => {
      live.open--;
      if (live.open > 0 || !live.streamSeen || shuttingDown || sessions.get(id) !== live) return;
      live.grace = setTimeout(() => {
        endSession(id, "connection lost");
        live.transport.close().catch(() => {});
      }, graceMs);
      live.grace.unref();
    });
  };

  const handleMcp = async (req: IncomingMessage, res: ServerResponse) => {
    const sid = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(sid) ? sid[0] : sid;
    const body = req.method === "POST" ? await readJson(req) : undefined;

    let transport = sessionId ? sessions.get(sessionId)?.transport : undefined;
    if (!transport) {
      if (req.method !== "POST" || sessionId || !isInitializeRequest(body)) {
        return send(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "No valid session. Send an initialize request first." }, id: null });
      }
      const session = createSessionServer(engine, { replyWaitMs: opts.replyWaitMs });
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableDnsRebindingProtection: true,
        allowedHosts,
        onsessioninitialized: (id) => {
          sessions.set(id, { transport: created, session, open: 0, streamSeen: false, grace: null });
        },
        // The client ended its session (HTTP DELETE): free its work at once.
        onsessionclosed: (id) => endSession(id, "terminated"),
      });
      created.onclose = () => {
        if (created.sessionId) endSession(created.sessionId, "closed");
      };
      await session.connect(created);
      transport = created;
    } else if (sessionId) {
      track(sessionId, req, res);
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
      const built = webFile(webDir, path);
      if (built) return sendBuilt(res, path, built);
      if (path === "/") return sendMissingUi(res);
      if (path === "/classic") return res.writeHead(301, { location: "/classic/" }).end();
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
      shuttingDown = true;
      off();
      clearInterval(ping);
      for (const s of streams) s.end();
      streams.clear();
      for (const live of [...sessions.values()]) {
        if (live.grace) clearTimeout(live.grace);
        await live.transport.close().catch(() => {});
      }
      sessions.clear();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      data += c;
      if (data.length > 10_000_000) {
        req.removeAllListeners("data");
        req.destroy();
        reject(new Error("body too large"));
      }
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

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
};

/**
 * The built UI file for a URL path, as it is on disk now ("/" is index.html), or null. Only a file
 * of a known type that stays inside the UI folder is ever returned. Looked up per request, so the
 * new files of a rebuild are found at once and the deleted ones are gone.
 */
export function webFile(dir: string, path: string): string | null {
  if (path === "/index.html") return null; // the page is served at "/" only
  const root = resolve(dir);
  const file = resolve(root, path === "/" ? "index.html" : "." + path);
  if (!file.startsWith(root + sep)) return null;
  if (!(extname(file) in TYPES)) return null;
  try {
    return statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function sendBuilt(res: ServerResponse, path: string, file: string) {
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    // Deleted between the lookup and the read (a build in progress): not there, not a server error.
    return send(res, 404, { error: "not found" });
  }
  // Hashed asset names change with their content, so they can be cached for good; the page cannot.
  const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
  res.writeHead(200, { "content-type": TYPES[extname(file)], "cache-control": cache, "x-content-type-options": "nosniff" }).end(body);
}

function sendMissingUi(res: ServerResponse) {
  res
    .writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    .end(
      `<!doctype html><meta charset="utf-8"><title>tinyfab</title><body style="font:15px/1.5 system-ui;margin:48px">` +
        `<p>The tinyfab UI is not built. Run <code>npm run build</code> in the tinyfab folder, then reload this page.</p>` +
        `<p>The classic UI is at <a href="/classic/">/classic/</a>.</p></body>`,
    );
}
