import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "./engine/engine.js";
import { FactoryError, loadFactory, parseFactory } from "./factory/schema.js";
import { startServer, type RunningServer } from "./http.js";
import { HUMAN_TOOLS, VERSION } from "./mcp/server.js";
import { openDb, openDbReadOnly } from "./store/db.js";
import { statusText } from "./status.js";
import { listTemplates, templatesText } from "./templates.js";
import { DEFAULT_PORT, findServer, PORT_RANGE, releaseLock, serverInfoPath, takeLock } from "./discovery.js";

export { PORT_RANGE, serverInfoPath };

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), "..", "templates");

const HELP = `tinyfab ${VERSION}: run your own factory, with your agents over MCP.

Usage:
  tinyfab init [--template <name>]          write factory.yaml and starter files here (default: content)
  tinyfab templates [--json]                list the templates: what each makes and its steps
  tinyfab serve [--port <n>] [--idle <min>]  start the MCP server and the board (port ${DEFAULT_PORT}, or the next free one)
  tinyfab connect                           MCP on stdio for one agent session: starts or reuses the server here
  tinyfab validate                          check factory.yaml
  tinyfab status                            print task counts per station (server running or not)
  tinyfab mcp-config [claude|codex|gemini]  print how to connect an agent

Options:
  --dir <path>   project folder (default: current folder)
`;

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const opts = parseFlags(rest);
  const root = resolve(String(opts.dir ?? "."));
  try {
    switch (cmd) {
      case "init":
        return init(root, String(opts.template ?? "content"));
      case "templates": {
        const list = listTemplates(TEMPLATES);
        console.log(opts.json ? JSON.stringify(list, null, 2) : templatesText(list));
        return 0;
      }
      case "validate":
        loadFactory(root);
        console.log("factory.yaml is valid.");
        return 0;
      case "status":
        console.log(status(root));
        return 0;
      case "serve": {
        const port = opts.port === undefined ? undefined : Number(opts.port);
        if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535)) {
          console.error(`--port needs a port number, got "${opts.port}".`);
          return 1;
        }
        const idle = opts.idle === undefined ? undefined : Number(opts.idle);
        if (idle !== undefined && !(Number.isFinite(idle) && idle > 0)) {
          console.error(`--idle needs a number of minutes above 0, got "${opts.idle}".`);
          return 1;
        }
        return await serve(root, { port, idleMinutes: idle });
      }
      case "connect": {
        const { runConnect } = await import("./connect.js");
        return await runConnect(root);
      }
      case "mcp-config":
        console.log(mcpConfig(String(opts._[0] ?? "claude"), Number(opts.port ?? DEFAULT_PORT)));
        return 0;
      case undefined:
      case "help":
      case "--help":
      case "-h":
        console.log(HELP);
        return 0;
      case "--version":
      case "-v":
        console.log(VERSION);
        return 0;
      default:
        console.error(`Unknown command "${cmd}".\n\n${HELP}`);
        return 1;
    }
  } catch (e) {
    if (e instanceof FactoryError || e instanceof AlreadyRunningError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
}

function init(root: string, template: string): number {
  const src = join(TEMPLATES, template);
  if (!existsSync(src)) {
    console.error(`Unknown template "${template}". Run "tinyfab templates" to see them all (${readdirSync(TEMPLATES).join(", ")}).`);
    return 1;
  }
  const written: string[] = [];
  const skipped: string[] = [];
  for (const file of walk(src)) {
    const rel = relative(src, file);
    const dest = join(root, rel);
    if (existsSync(dest)) {
      skipped.push(rel);
      continue;
    }
    cpSync(file, dest, { recursive: true });
    written.push(rel);
  }
  const gi = join(root, ".gitignore");
  const line = ".tinyfab/tinyfab.db*";
  if (!existsSync(gi) || !readFileSync(gi, "utf8").includes(line)) {
    appendFileSync(gi, `${existsSync(gi) ? "\n" : ""}# tinyfab: keep the database local; outputs in .tinyfab/tasks are yours to commit or not\n${line}\n`);
    written.push(".gitignore (tinyfab entry)");
  }
  console.log(`Template "${template}" in ${root}`);
  for (const w of written) console.log(`  + ${w}`);
  for (const s of skipped) console.log(`  = ${s} (exists, kept)`);
  console.log(`\nNext: edit factory.yaml and the guides, then run "tinyfab serve".`);
  return 0;
}

/** Reads factory.yaml and the database without writing anything, so it is safe next to a running server. */
export function status(root: string): string {
  const factory = loadFactory(root);
  const dbPath = join(root, ".tinyfab", "tinyfab.db");
  if (!existsSync(dbPath)) return `tinyfab ${VERSION}: factory "${factory.name}"\n\nno tasks yet`;
  const db = openDbReadOnly(dbPath);
  try {
    return statusText(new Engine({ root, factory, db }), { sweep: false });
  } finally {
    db.close();
  }
}


/** What a running `serve` writes to .tinyfab/server.json, so `tinyfab connect` can find it. */
export interface ServerInfo {
  port: number;
  pid: number;
  version: string;
  root: string;
  started_at: string;
}

/** `serve` refused because a server already runs for the folder. */
export class AlreadyRunningError extends Error {}

export interface ServeOptions {
  /** Use exactly this port (0: any free port). Without it, the first free port of PORT_RANGE. */
  port?: number;
  /** Stop after this many minutes with no MCP session, no event stream and no check running. */
  idleMinutes?: number;
}

export interface Serving {
  port: number;
  factoryName: string;
  stations: number;
  resumed: number[];
  /** Resolves when the server stopped, by stop() or by the idle timer. */
  stopped: Promise<void>;
  stop(): Promise<void>;
}

/** Starts the server for a project folder and writes .tinyfab/server.json. */
export async function startServe(root: string, opts: ServeOptions = {}): Promise<Serving> {
  const factory = loadFactory(root);
  // One server per folder: a second one would share the database and run the same checks twice.
  const already = await findServer(root);
  if (already) throw new AlreadyRunningError(`tinyfab already runs for ${resolve(root)} on port ${already.port} (http://127.0.0.1:${already.port}/); use it or stop it.`);
  // The running server holds .tinyfab/serve.lock with its pid, so two serves started at the same
  // moment cannot both pass the check above.
  mkdirSync(join(root, ".tinyfab"), { recursive: true });
  const lock = join(root, ".tinyfab", "serve.lock");
  const holder = takeLock(lock);
  if (holder !== null) {
    throw new AlreadyRunningError(
      `tinyfab already runs for ${resolve(root)}${holder ? ` (process ${holder})` : ""}, or is starting; use it or stop it. If no tinyfab runs there, delete ${lock}.`,
    );
  }
  let db: ReturnType<typeof openDb>;
  try {
    db = openDb(join(root, ".tinyfab", "tinyfab.db"));
  } catch (e) {
    releaseLock(lock);
    throw e;
  }
  const engine = new Engine({ root, factory, db });
  engine.recordFactoryVersion(readFileSync(join(root, "factory.yaml"), "utf8"), "changed on disk");
  let running: RunningServer;
  try {
    running = await listenOnFreePort(engine, opts.port);
  } catch (e) {
    db.close();
    releaseLock(lock);
    throw e;
  }
  const stopWatch = watchFactory(root, engine);
  // Tasks left in "checking" when the server last stopped: run their remaining checks.
  const resumed = engine.resumeChecks();
  const info: ServerInfo = { port: running.port, pid: process.pid, version: VERSION, root: resolve(root), started_at: new Date().toISOString() };
  writeFileSync(serverInfoPath(root), JSON.stringify(info, null, 2) + "\n");

  let idleTimer: NodeJS.Timeout | undefined;
  let stopping: Promise<void> | undefined;
  let resolveStopped!: () => void;
  const stopped = new Promise<void>((r) => (resolveStopped = r));
  const stop = () =>
    (stopping ??= (async () => {
      clearInterval(idleTimer);
      stopWatch();
      await running.close();
      db.close();
      removeServerInfo(root, process.pid);
      releaseLock(lock);
      resolveStopped();
    })());

  if (opts.idleMinutes !== undefined && opts.idleMinutes > 0) {
    const windowMs = opts.idleMinutes * 60_000;
    let idleSince = Date.now();
    idleTimer = setInterval(() => {
      if (!running.isIdle()) idleSince = Date.now();
      else if (Date.now() - idleSince >= windowMs) void stop();
    }, Math.min(15_000, Math.max(50, windowMs / 4)));
  }
  return { port: running.port, factoryName: factory.name, stations: factory.stations.length, resumed: resumed.tasks, stopped, stop };
}

/** Listens on the forced port, or on the first free port of PORT_RANGE. */
async function listenOnFreePort(engine: Engine, port: number | undefined): Promise<RunningServer> {
  if (port !== undefined) return startServer(engine, port);
  for (const p of PORT_RANGE) {
    try {
      return await startServer(engine, p);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    }
  }
  throw new Error(`Ports ${PORT_RANGE[0]} to ${PORT_RANGE.at(-1)} are all in use. Pass --port <n> to pick one.`);
}

/** Removes server.json when it is still the one this process wrote. */
function removeServerInfo(root: string, pid: number) {
  try {
    const info = JSON.parse(readFileSync(serverInfoPath(root), "utf8")) as ServerInfo;
    if (info.pid === pid) rmSync(serverInfoPath(root), { force: true });
  } catch {
    // already gone or unreadable: nothing to clean
  }
}

async function serve(root: string, opts: ServeOptions): Promise<number> {
  const s = await startServe(root, opts);
  const url = `http://127.0.0.1:${s.port}`;
  console.log(`tinyfab ${VERSION}: factory "${s.factoryName}" (${s.stations} stations)`);
  console.log(`  MCP     ${url}/mcp`);
  console.log(`  UI      ${url}/`);
  console.log(`\nKeep ${HUMAN_TOOLS.join(", ")} on "ask every time" in your agent, so each approval is a human click.`);
  console.log(`Run "tinyfab mcp-config" to see how. Ctrl+C to stop.`);
  if (opts.idleMinutes) console.log(`Stops by itself after ${opts.idleMinutes} min with no session, no open board and no check running.`);
  if (s.resumed.length) console.log(`Resuming checks of task(s) ${s.resumed.join(", ")} left in "checking".`);
  const onSignal = () => void s.stop();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  await s.stopped;
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  return 0;
}

/** Reloads factory.yaml when it changes on disk. An invalid edit is reported and the running definition is kept. */
function watchFactory(root: string, engine: Engine): () => void {
  const file = join(root, "factory.yaml");
  let timer: NodeJS.Timeout | undefined;
  const check = () => {
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      return; // mid-save; the next event will retry
    }
    try {
      const next = parseFactory(content, root);
      engine.reload(next, content, "changed on disk", "human(file)");
    } catch (e) {
      if (e instanceof FactoryError) console.error(`factory.yaml changed but is invalid; keeping the running version.\n${e.message}`);
      else throw e;
    }
  };
  const watcher = watch(root, (_event, name) => {
    if (name !== "factory.yaml") return;
    clearTimeout(timer);
    timer = setTimeout(check, 150);
  });
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

/**
 * The Claude Code "ask" rules for the human tools, under both names: the server added by hand
 * (`mcp__tinyfab__`) and the one the plugin brings (`mcp__plugin_tinyfab_tinyfab__`).
 */
export function askRules(): string[] {
  return ["mcp__tinyfab__", "mcp__plugin_tinyfab_tinyfab__"].flatMap((prefix) => HUMAN_TOOLS.map((t) => `${prefix}${t}`));
}

export function mcpConfig(client: string, port: number): string {
  const url = `http://127.0.0.1:${port}/mcp`;
  const ask = askRules().map((t) => `"${t}"`).join(", ");
  if (client === "codex") {
    return `# ~/.codex/config.toml
[mcp_servers.tinyfab]
url = "${url}"

# Keep human actions manual: ${HUMAN_TOOLS.join(", ")} should always need your approval.`;
  }
  if (client === "gemini") {
    const names = HUMAN_TOOLS.map((t) => `"${t}"`).join(", ");
    return `# Connect Gemini CLI (run in your project). Do not add --trust: it skips every approval.
gemini mcp add --transport http tinyfab ${url}

# Keep human actions on "ask" (~/.gemini/policies/tinyfab.toml):
[[rule]]
mcpName = "tinyfab"
toolName = [${names}]
decision = "ask_user"
priority = 999

# When Gemini asks about one of these, allow it once. "Always allow" (for the tool or for the
# server) lasts for the session and skips the rule.`;
  }
  return `# Connect Claude Code (run in your project):
claude mcp add --transport http tinyfab ${url}

# Keep human actions on "ask every time" (.claude/settings.json). The second set of names is for
# the tinyfab plugin, if you installed it:
{
  "permissions": {
    "ask": [${ask}]
  }
}`;
}

type Flags = { [k: string]: string | boolean | string[]; _: string[] };

function parseFlags(args: string[]): Flags {
  const out: Flags = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2) as [string, string | undefined];
      if (v !== undefined) out[k] = v;
      else if (args[i + 1] && !args[i + 1]!.startsWith("--")) out[k] = args[++i]!;
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}
