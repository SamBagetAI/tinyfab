import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine.js";
import { loadFactory } from "../src/factory/schema.js";
import { main, status } from "../src/main.js";
import { statusText } from "../src/status.js";
import { canOpenImmutable, openDb, openDbReadOnly, READ_BUSY_TIMEOUT_MS } from "../src/store/db.js";
import { tempProject } from "./helpers.js";

function fileEngine(root: string, now?: () => Date) {
  const db = openDb(join(root, ".tinyfab", "tinyfab.db"));
  return { db, engine: new Engine({ root, factory: loadFactory(root), db, now }) };
}

describe("tinyfab status", () => {
  it("says there are no tasks yet without creating a database", async () => {
    const root = tempProject();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await main(["status", "--dir", root])).toBe(0);
    const out = log.mock.calls.map((c) => c.join(" ")).join("\n");
    log.mockRestore();
    expect(out).toContain('factory "content"');
    expect(out).toContain("no tasks yet");
    expect(existsSync(join(root, ".tinyfab", "tinyfab.db"))).toBe(false);
  });

  it("prints one line per station, the same text as the server page", () => {
    const root = tempProject();
    const { db, engine } = fileEngine(root);
    engine.createTask("x", "first", "draft");
    engine.createTask("x", "second", "draft");
    engine.createTask("x", "third");
    const serverText = statusText(engine);
    db.close();

    const out = status(root);
    expect(out).toBe(serverText);
    expect(out).toMatch(/^brief\s+human\s+awaiting_approval: 1$/m);
    expect(out).toMatch(/^draft\s+role writer\s+queued: 2$/m);
    expect(out).toMatch(/^approve\s+human\s+empty$/m);
  });

  it("writes nothing to the database, even with an expired lease", () => {
    const root = tempProject();
    const { db, engine } = fileEngine(root, () => new Date("2020-01-01T00:00:00Z"));
    const w = engine.registerAgent("w", ["writer"]);
    engine.createTask("x", "stale", "draft");
    engine.claim(w.id, "writer"); // lease long expired by now
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    const dbFile = join(root, ".tinyfab", "tinyfab.db");
    const before = readFileSync(dbFile);
    const shmBefore = existsSync(`${dbFile}-shm`) ? statSync(`${dbFile}-shm`) : null;
    expect(existsSync(`${dbFile}-wal`)).toBe(false);

    expect(status(root)).toMatch(/^draft\s+role writer\s+working: 1$/m);

    expect(readFileSync(dbFile).equals(before)).toBe(true);
    // No server running: where Node can open the store as immutable, status creates no side files and
    // touches none. On older Node versions SQLite may add an empty `-wal`; the database stays unchanged.
    if (canOpenImmutable()) {
      expect(existsSync(`${dbFile}-wal`)).toBe(false);
      if (shmBefore) {
        const shmAfter = statSync(`${dbFile}-shm`);
        expect(shmAfter.mtimeMs).toBe(shmBefore.mtimeMs);
        expect(shmAfter.size).toBe(shmBefore.size);
      } else {
        expect(existsSync(`${dbFile}-shm`)).toBe(false);
      }
    }
    const check = openDb(dbFile);
    const events = check.prepare("SELECT type FROM events ORDER BY id").all() as { type: string }[];
    check.close();
    expect(events.map((e) => e.type)).not.toContain("lease_expired");
  });

  it("knows which Node versions can open the store as immutable, and the probe creates no files", () => {
    const [major, minor] = process.versions.node.split(".").map(Number);
    const supported = major > 22 || (major === 22 && minor >= 15);
    const cwdBefore = readdirSync(process.cwd()).sort();
    // The strong promise (no side files) must not be skipped silently where Node supports it.
    expect(canOpenImmutable()).toBe(supported);

    const root = tempProject();
    const { db, engine } = fileEngine(root);
    engine.createTask("x", "first", "draft");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    const dir = join(root, ".tinyfab");
    const dirBefore = readdirSync(dir).sort();
    openDbReadOnly(join(dir, "tinyfab.db")).close();

    expect(readdirSync(process.cwd()).sort()).toEqual(cwdBefore);
    if (supported) expect(readdirSync(dir).sort()).toEqual(dirBefore);
  });

  it("sees the latest writes while a server has the store open", () => {
    const root = tempProject();
    const { db, engine } = fileEngine(root);
    engine.createTask("x", "first", "draft");
    expect(existsSync(join(root, ".tinyfab", "tinyfab.db-wal"))).toBe(true);
    expect(status(root)).toMatch(/^draft\s+role writer\s+queued: 1$/m);
    engine.createTask("x", "second", "draft");
    expect(status(root)).toMatch(/^draft\s+role writer\s+queued: 2$/m);
    db.close();
  });

  it("prints the board through the CLI entry point when there are tasks", async () => {
    const root = tempProject();
    const { db, engine } = fileEngine(root);
    engine.createTask("x", "first", "draft");
    engine.createTask("x", "second", "draft");
    engine.createTask("x", "third");
    db.close();

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await main(["status", "--dir", root]);
    const out = log.mock.calls.map((c) => c.join(" ")).join("\n");
    log.mockRestore();
    expect(code).toBe(0);
    expect(out).toMatch(/^brief\s+human\s+awaiting_approval: 1$/m);
    expect(out).toMatch(/^draft\s+role writer\s+queued: 2$/m);
    expect(out).toMatch(/^approve\s+human\s+empty$/m);
  });

  it("waits briefly on a busy database instead of failing at once", () => {
    const root = tempProject();
    const { db } = fileEngine(root);
    db.close();
    const ro = openDbReadOnly(join(root, ".tinyfab", "tinyfab.db"));
    const row = ro.prepare("PRAGMA busy_timeout").get() as Record<string, number>;
    ro.close();
    expect(Object.values(row)[0]).toBe(READ_BUSY_TIMEOUT_MS);
    expect(READ_BUSY_TIMEOUT_MS).toBe(2000);
  });
});
