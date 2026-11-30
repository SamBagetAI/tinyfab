import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";

/**
 * Finding the tinyfab server that runs for a project folder: from .tinyfab/server.json, or by
 * asking /health on the ports `serve` uses. Shared by `serve` (never start a second server for a
 * folder) and `connect` (reuse the one that runs).
 */

export const DEFAULT_PORT = 4317;
/** Ports `serve` tries in order when no --port is given. */
export const PORT_RANGE: readonly number[] = Array.from({ length: 20 }, (_, i) => DEFAULT_PORT + i);

export function serverInfoPath(root: string): string {
  return join(root, ".tinyfab", "server.json");
}

export interface Health {
  ok: boolean;
  version: string;
  root?: string;
}

/** GET /health of a local server, or null when nothing tinyfab answers there. */
export function health(port: number, timeoutMs = 1500): Promise<Health | null> {
  return new Promise((ok) => {
    const req = request({ host: "127.0.0.1", port, path: "/health", agent: false, headers: { host: `127.0.0.1:${port}` }, timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => {
        try {
          const h = JSON.parse(body) as Health;
          ok(res.statusCode === 200 && h.ok ? h : null);
        } catch {
          ok(null);
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => ok(null));
    req.end();
  });
}

const sameRoot = (h: Health | null, root: string) => !!h?.root && resolve(h.root) === resolve(root);

/**
 * The server that runs for this folder now, or null. Reads .tinyfab/server.json first; when it is
 * missing or stale, asks /health on every port of PORT_RANGE and matches the folder, so a server
 * that wrote no server.json (or lost it) is still found.
 */
export async function findServer(root: string): Promise<{ port: number; version: string } | null> {
  try {
    const port = (JSON.parse(readFileSync(serverInfoPath(root), "utf8")) as { port: number }).port;
    if (Number.isInteger(port) && port > 0) {
      const h = await health(port);
      if (h && sameRoot(h, root)) return { port, version: h.version };
    }
  } catch {
    // no server.json, or unreadable: ask the ports
  }
  const answers = await Promise.all(PORT_RANGE.map(async (port) => ({ port, h: await health(port, 800) })));
  const hit = answers.find((a) => sameRoot(a.h, root));
  return hit ? { port: hit.port, version: hit.h!.version } : null;
}
