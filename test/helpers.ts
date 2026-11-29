import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../src/engine/engine.js";
import { loadFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";

export const TEMPLATES = join(import.meta.dirname, "..", "templates");

/**
 * A temp project folder initialised from a template. Decision cards are switched off
 * unless asked for, so tests about other features do not have to write one.
 */
export function tempProject(template = "content", opts: { decisionCards?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "tinyfab-test-"));
  cpSync(join(TEMPLATES, template), dir, { recursive: true });
  if (!opts.decisionCards) {
    const f = join(dir, "factory.yaml");
    writeFileSync(f, readFileSync(f, "utf8").replace(/^\s*decision_card: true.*\n/gm, ""));
  }
  return dir;
}

export function makeEngine(root: string, now?: () => Date) {
  const db = openDb(":memory:");
  return new Engine({ root, factory: loadFactory(root), db, now });
}

const humans = new WeakMap<Engine, string>();

/** Places a task at a later station as a human would (task_create_at), relayed by an agent named "sam". */
export function createAt(e: Engine, brief: string, station: string, priority = 0) {
  let via = humans.get(e);
  if (!via) {
    via = e.registerAgent("sam", []).id;
    humans.set(e, via);
  }
  return e.createTaskAt(brief, station, undefined, via, priority);
}
