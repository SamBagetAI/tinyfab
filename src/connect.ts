import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { checkFactory } from "./factory/schema.js";
import { FACTORY_CHECK_DESCRIPTION, HUMAN_TOOLS, VERSION } from "./mcp/server.js";

/**
 * `tinyfab connect`: an MCP server on stdio for one client session (a Claude Code plugin starts
 * it), relaying to the local HTTP server of the project folder. It reuses the server that runs
 * for this folder or starts one (`serve --idle 30`), so every session of the folder shares one
 * server, one board and one queue. Before factory.yaml exists it serves factory_check only.
 */

const CLI = join(dirname(fileURLToPath(import.meta.url)), "cli.js");
/** Minutes a server started by connect keeps running with no session, no board and no check. */
export const CONNECT_IDLE_MINUTES = 30;
/** Above the longest wait of task_claim and check_claim (300 s). */
const CALL_TIMEOUT_MS = 330_000;
const START_TIMEOUT_MS = 30_000;
/** A lock older than this was left by a connect that died while starting the server. */
const STALE_LOCK_MS = 60_000;

const FACTORY_CHECK_TOOL: Tool = {
  name: "factory_check",
  description: FACTORY_CHECK_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: { content: { type: "string", minLength: 1, description: "The full draft factory.yaml" } },
    required: ["content"],
  },
  annotations: { readOnlyHint: true },
};

export interface Health {
  ok: boolean;
  version: string;
  root: string;
}

/** GET /health of a local server, or null when nothing tinyfab answers there. */
export function health(port: number, timeoutMs = 1500): Promise<Health | null> {
  return new Promise((ok) => {
    const req = request({ host: "127.0.0.1", port, path: "/health", headers: { host: `127.0.0.1:${port}` }, timeout: timeoutMs }, (res) => {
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

/** The server that runs for this folder now, read from .tinyfab/server.json and checked with /health. */
export async function findServer(root: string): Promise<{ port: number; version: string } | null> {
  let port: number;
  try {
    port = (JSON.parse(readFileSync(join(root, ".tinyfab", "server.json"), "utf8")) as { port: number }).port;
  } catch {
    return null;
  }
  if (!Number.isInteger(port)) return null;
  const h = await health(port);
  return h && resolve(h.root) === resolve(root) ? { port, version: h.version } : null;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Finds the server of this folder, or starts one. One connect at a time starts it, under
 * .tinyfab/server.lock; the others wait for it to answer.
 */
export async function ensureServer(root: string): Promise<{ port: number; version: string; started: boolean }> {
  const found = await findServer(root);
  if (found) return { ...found, started: false };
  const dir = join(root, ".tinyfab");
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, "server.lock");
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    let fd: number | null = null;
    try {
      fd = openSync(lock, "wx");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (fd !== null) {
      closeSync(fd);
      try {
        const again = await findServer(root); // started by another connect just before we took the lock
        if (again) return { ...again, started: false };
        const s = await startDetached(root, deadline);
        return { ...s, started: true };
      } finally {
        rmSync(lock, { force: true });
      }
    }
    // Another connect is starting it: wait for it to answer, or for its lock to go stale.
    const up = await findServer(root);
    if (up) return { ...up, started: false };
    try {
      if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmSync(lock, { force: true });
    } catch {
      // the lock went away: try again
    }
    await pause(200);
  }
  throw new Error(`The tinyfab server for ${root} did not start within ${START_TIMEOUT_MS / 1000} s. See ${join(dir, "server.log")}.`);
}

/** Starts `tinyfab serve --idle` for the folder, detached, with its output in .tinyfab/server.log. */
async function startDetached(root: string, deadline: number): Promise<{ port: number; version: string }> {
  const logFile = join(root, ".tinyfab", "server.log");
  const out = openSync(logFile, "a");
  let exited: number | null = null;
  try {
    const child = spawn(process.execPath, [CLI, "serve", "--dir", root, "--idle", String(CONNECT_IDLE_MINUTES)], {
      detached: true,
      stdio: ["ignore", out, out],
      cwd: root,
    });
    child.once("exit", (code) => (exited = code ?? 1));
    child.unref();
  } finally {
    closeSync(out);
  }
  while (Date.now() < deadline) {
    const s = await findServer(root);
    if (s) return s;
    if (exited !== null) {
      const tail = readFileSync(logFile, "utf8").trim().split("\n").slice(-8).join("\n");
      throw new Error(`The tinyfab server for ${root} stopped at start (exit ${exited}):\n${tail}`);
    }
    await pause(150);
  }
  throw new Error(`The tinyfab server for ${root} did not answer within ${START_TIMEOUT_MS / 1000} s. See ${logFile}.`);
}

/** The instructions a client sees at connect time. */
export function connectInstructions(root: string, state: { factory: boolean; serverVersion?: string }): string {
  const ask = `Keep the human tools (${HUMAN_TOOLS.join(", ")}) on "ask": only call them when the person explicitly asks.`;
  if (!state.factory) {
    return [
      `No factory.yaml in ${root} yet, so only factory_check is available.`,
      `To design one, use the tinyfab design skill: listen to how the person describes their work, propose a line in plain words, and write files only after they agree. Check the draft with factory_check.`,
      `Once factory.yaml is written, the other tinyfab tools appear here (if they do not, run /mcp and reconnect tinyfab).`,
      ask,
    ].join("\n");
  }
  const lines = [`tinyfab for ${root}: call agent_register first, then the tools for your role.`, ask];
  if (state.serverVersion && state.serverVersion !== VERSION) {
    lines.push(
      `Note: the running tinyfab server is version ${state.serverVersion} and this plugin is ${VERSION}. Tools are relayed as the server has them. Stop that server to update; the next session starts the new one.`,
    );
  }
  return lines.join("\n");
}

export interface ConnectOptions {
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  /** Where to log; default stderr (Claude Code shows it in its MCP logs). */
  log?: (line: string) => void;
}

/** Runs the relay until the client closes stdin. */
export async function runConnect(rootArg: string, opts: ConnectOptions = {}): Promise<number> {
  const root = resolve(rootArg);
  const log = opts.log ?? ((line: string) => process.stderr.write(`tinyfab connect: ${line}\n`));
  const stdin = opts.stdin ?? process.stdin;
  const factoryFile = join(root, "factory.yaml");

  let upstream: { client: Client; transport: StreamableHTTPClientTransport } | null = null;
  let serverVersion: string | undefined;

  const attach = async () => {
    const s = await ensureServer(root);
    if (s.started) log(`started the server for ${root} on port ${s.port}`);
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${s.port}/mcp`));
    const client = new Client({ name: "tinyfab-connect", version: VERSION });
    await client.connect(transport);
    upstream = { client, transport };
    serverVersion = s.version;
  };

  const hasFactory = existsSync(factoryFile);
  if (hasFactory) await attach();

  const server = new Server(
    { name: "tinyfab", version: VERSION },
    { capabilities: { tools: { listChanged: true } }, instructions: connectInstructions(root, { factory: hasFactory, serverVersion }) },
  );

  server.setRequestHandler(ListToolsRequestSchema, async (req) => {
    if (!upstream) return { tools: [FACTORY_CHECK_TOOL] };
    return upstream.client.listTools(req.params);
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra): Promise<CallToolResult> => {
    const { name, arguments: args } = req.params;
    if (!upstream) {
      if (name !== "factory_check") {
        return { content: [{ type: "text", text: `No factory.yaml in ${root} yet. Design one with the tinyfab design skill; only factory_check works until then.` }], isError: true };
      }
      const content = typeof args?.content === "string" ? args.content : "";
      if (!content) return { content: [{ type: "text", text: "factory_check needs `content`: the full draft factory.yaml." }], isError: true };
      return { content: [{ type: "text", text: JSON.stringify(checkFactory(content, root), null, 2) }] };
    }
    const token = extra._meta?.progressToken;
    try {
      return (await upstream.client.callTool({ name, arguments: args }, undefined, {
        signal: extra.signal,
        timeout: CALL_TIMEOUT_MS,
        resetTimeoutOnProgress: true,
        onprogress:
          token === undefined
            ? undefined
            : (p) => {
                extra.sendNotification({ method: "notifications/progress", params: { ...p, progressToken: token } }).catch(() => {});
              },
      })) as CallToolResult;
    } catch (e) {
      // The server may have stopped (a restart, a crash): reach it again for the next call.
      if (!(await findServer(root))) {
        const stale = upstream;
        upstream = null;
        await stale.client.close().catch(() => {});
        try {
          await attach();
          return { content: [{ type: "text", text: `The tinyfab server restarted, so this session starts fresh: call agent_register again, then retry ${name}.` }], isError: true };
        } catch (again) {
          return { content: [{ type: "text", text: (again as Error).message }], isError: true };
        }
      }
      return { content: [{ type: "text", text: `tinyfab: ${(e as Error).message}` }], isError: true };
    }
  });

  // Before a factory exists: watch for factory.yaml, then relay and tell the client the tools changed.
  let watcher: FSWatcher | null = null;
  let poll: NodeJS.Timeout | null = null;
  let switching = false;
  const stopWatching = () => {
    watcher?.close();
    watcher = null;
    if (poll) clearInterval(poll);
    poll = null;
  };
  const tryAttach = async () => {
    if (upstream || switching || !existsSync(factoryFile)) return;
    let content: string;
    try {
      content = readFileSync(factoryFile, "utf8");
    } catch {
      return;
    }
    if (!checkFactory(content, root).ok) return; // being written, or not valid yet
    switching = true;
    try {
      await attach();
      stopWatching();
      log(`factory.yaml found: relaying to the server of ${root}`);
      await server.sendToolListChanged().catch(() => {});
    } catch (e) {
      log((e as Error).message);
    } finally {
      switching = false;
    }
  };
  if (!hasFactory) {
    try {
      watcher = watch(root, (_event, file) => {
        if (file === "factory.yaml") setTimeout(() => void tryAttach(), 200);
      });
    } catch {
      // watching is a nicety: the poll below covers it
    }
    poll = setInterval(() => void tryAttach(), 2000);
  }

  const transport = new StdioServerTransport(stdin as NodeJS.ReadStream, (opts.stdout ?? process.stdout) as NodeJS.WriteStream);
  await server.connect(transport);

  await new Promise<void>((done) => {
    stdin.once("end", done);
    stdin.once("close", done);
    transport.onclose = done;
  });
  stopWatching();
  const up = upstream as { client: Client; transport: StreamableHTTPClientTransport } | null;
  if (up) {
    // Ends the HTTP session at once, so the server frees this session's work now.
    await up.transport.terminateSession().catch(() => {});
    await up.client.close().catch(() => {});
  }
  await server.close().catch(() => {});
  return 0;
}
