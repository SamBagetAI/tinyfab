import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Token counts for one model. cache_write is the sum of the 5 minute and 1 hour cache writes. */
export interface ModelTokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
}

export type SessionUsage = { ok: true; models: Record<string, ModelTokens>; messages: number } | { ok: false; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when the value looks like a Claude Code session id (a UUID). Anything else is refused. */
export function isSessionId(value: string): boolean {
  return UUID.test(value);
}

/** Claude Code's config folder: $CLAUDE_CONFIG_DIR, else ~/.claude. */
export function defaultClaudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

/**
 * The transcript files of one Claude Code session: `<root>/projects/<folder>/<id>.jsonl`
 * and its subagent transcripts in `<root>/projects/<folder>/<id>/subagents/*.jsonl`.
 */
function sessionFiles(root: string, sessionId: string): string[] {
  const projects = join(root, "projects");
  if (!existsSync(projects)) return [];
  const files: string[] = [];
  for (const folder of readdirSync(projects)) {
    const main = join(projects, folder, `${sessionId}.jsonl`);
    if (existsSync(main)) files.push(main);
    const subs = join(projects, folder, sessionId, "subagents");
    if (existsSync(subs) && statSync(subs).isDirectory()) {
      for (const f of readdirSync(subs)) if (f.endsWith(".jsonl")) files.push(join(subs, f));
    }
  }
  return files;
}

/**
 * Reads the token usage of one Claude Code session between `from` and `to` (both inclusive),
 * from that session's own transcript only. Returns numbers only; never throws on bad input.
 * One API message is written as several records with the same message id and the same usage,
 * so each message is counted once.
 */
export function readSessionUsage(sessionId: string, from: Date, to: Date, root = defaultClaudeDir()): SessionUsage {
  if (!isSessionId(sessionId)) return { ok: false, reason: "session id is not a UUID" };
  let files: string[];
  try {
    files = sessionFiles(root, sessionId);
  } catch {
    return { ok: false, reason: "transcript folder not readable" };
  }
  if (!files.length) return { ok: false, reason: "no transcript found for this session" };

  const fromMs = from.getTime();
  const toMs = to.getTime();
  const seen = new Set<string>();
  const models: Record<string, ModelTokens> = {};
  let messages = 0;
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return { ok: false, reason: "transcript not readable" };
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // a half-written or bad line
      }
      if (rec.type !== "assistant") continue;
      const at = Date.parse(String(rec.timestamp ?? ""));
      if (!Number.isFinite(at) || at < fromMs || at > toMs) continue;
      const msg = rec.message as { id?: string; model?: string; usage?: Record<string, unknown> } | undefined;
      const usage = msg?.usage;
      if (!usage) continue;
      const key = msg.id ?? (typeof rec.requestId === "string" ? rec.requestId : undefined);
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
      const split = usage.cache_creation as Record<string, unknown> | undefined;
      const write1h = num(split?.ephemeral_1h_input_tokens);
      const write5m = split ? num(split.ephemeral_5m_input_tokens) : num(usage.cache_creation_input_tokens);
      const t: ModelTokens = {
        input: num(usage.input_tokens),
        output: num(usage.output_tokens),
        cache_read: num(usage.cache_read_input_tokens),
        cache_write_5m: write5m,
        cache_write_1h: write1h,
      };
      if (!t.input && !t.output && !t.cache_read && !t.cache_write_5m && !t.cache_write_1h) continue;
      const model = typeof msg.model === "string" && msg.model ? msg.model : "unknown";
      const m = (models[model] ??= { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 });
      m.input += t.input;
      m.output += t.output;
      m.cache_read += t.cache_read;
      m.cache_write_5m += t.cache_write_5m;
      m.cache_write_1h += t.cache_write_1h;
      messages++;
    }
  }
  return { ok: true, models, messages };
}
