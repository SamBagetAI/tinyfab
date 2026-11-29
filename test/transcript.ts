import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SESSION = "0b6f2c4e-1d2a-4c8e-9f00-123456789abc";

/** One assistant record as Claude Code writes it in a transcript. */
export function record(at: string, id: string, model: string, usage: Record<string, unknown>) {
  return JSON.stringify({ type: "assistant", timestamp: at, requestId: `req_${id}`, message: { id, model, usage } });
}

/** A temp Claude Code config folder holding one session's transcript (and optional subagent transcripts). */
export function claudeDir(lines: string[], subagents: string[] = [], session = SESSION): string {
  const root = mkdtempSync(join(tmpdir(), "tinyfab-claude-"));
  const folder = join(root, "projects", "-tmp-some-project");
  mkdirSync(join(folder, session, "subagents"), { recursive: true });
  writeFileSync(join(folder, `${session}.jsonl`), lines.join("\n") + "\n");
  if (subagents.length) writeFileSync(join(folder, session, "subagents", "agent-1.jsonl"), subagents.join("\n") + "\n");
  return root;
}
