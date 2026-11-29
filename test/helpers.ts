import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../src/engine/engine.js";
import { loadFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";

export const TEMPLATES = join(import.meta.dirname, "..", "templates");

/** A temp project folder initialised from a template. */
export function tempProject(template = "content"): string {
  const dir = mkdtempSync(join(tmpdir(), "tinyfab-test-"));
  cpSync(join(TEMPLATES, template), dir, { recursive: true });
  return dir;
}

export function makeEngine(root: string, now?: () => Date) {
  const db = openDb(":memory:");
  return new Engine({ root, factory: loadFactory(root), db, now });
}
