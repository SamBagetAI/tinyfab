import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, statSync, watch } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "./engine/engine.js";
import { FactoryError, loadFactory, parseFactory } from "./factory/schema.js";
import { startServer } from "./http.js";
import { HUMAN_TOOLS, VERSION } from "./mcp/server.js";
import { openDb, openDbReadOnly } from "./store/db.js";
import { statusText } from "./status.js";

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), "..", "templates");
const DEFAULT_PORT = 4317;

const HELP = `tinyfab ${VERSION}: run your own factory, with your agents over MCP.

Usage:
  tinyfab init [--template content|dev|blank]   write factory.yaml and starter files here
  tinyfab serve [--port ${DEFAULT_PORT}]             start the MCP server (and status page)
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
      case "validate":
        loadFactory(root);
        console.log("factory.yaml is valid.");
        return 0;
      case "status":
        console.log(status(root));
        return 0;
      case "serve":
        return await serve(root, Number(opts.port ?? DEFAULT_PORT));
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
    if (e instanceof FactoryError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
}

function init(root: string, template: string): number {
  const src = join(TEMPLATES, template);
  if (!existsSync(src)) {
    console.error(`Unknown template "${template}". Available: ${readdirSync(TEMPLATES).join(", ")}`);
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

async function serve(root: string, port: number): Promise<number> {
  const factory = loadFactory(root);
  const db = openDb(join(root, ".tinyfab", "tinyfab.db"));
  const engine = new Engine({ root, factory, db });
  engine.recordFactoryVersion(readFileSync(join(root, "factory.yaml"), "utf8"), "changed on disk");
  const running = await startServer(engine, port);
  const stopWatch = watchFactory(root, engine);
  // Tasks left in "checking" when the server last stopped: run their remaining checks.
  const resumed = engine.resumeChecks();
  const url = `http://127.0.0.1:${running.port}`;
  console.log(`tinyfab ${VERSION}: factory "${factory.name}" (${factory.stations.length} stations)`);
  console.log(`  MCP     ${url}/mcp`);
  console.log(`  UI      ${url}/`);
  console.log(`\nKeep ${HUMAN_TOOLS.join(", ")} on "ask every time" in your agent, so each approval is a human click.`);
  console.log(`Run "tinyfab mcp-config" to see how. Ctrl+C to stop.`);
  if (resumed.tasks.length) console.log(`Resuming checks of task(s) ${resumed.tasks.join(", ")} left in "checking".`);
  await new Promise<void>((r) => {
    process.once("SIGINT", r);
    process.once("SIGTERM", r);
  });
  stopWatch();
  await running.close();
  db.close();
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

export function mcpConfig(client: string, port: number): string {
  const url = `http://127.0.0.1:${port}/mcp`;
  const ask = HUMAN_TOOLS.map((t) => `"mcp__tinyfab__${t}"`).join(", ");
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

# Keep human actions on "ask every time" (.claude/settings.json):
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
