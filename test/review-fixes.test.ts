import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffSize } from "../src/engine/engine.js";
import { runCommand } from "../src/engine/checks.js";
import { createAt, makeEngine, tempProject } from "./helpers.js";

// Fixes from the code review of 2026-11-30.

const SHORT = "Short post. One idea. A question?";
const SESSION = "0b6f4a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";

describe("a judge never grades work from its own session", () => {
  it("skips work from another agent the same MCP session registered", async () => {
    const e = makeEngine(tempProject());
    const writer = e.registerAgent("builder-a", ["writer"]);
    const t = createAt(e, "brief", "draft");
    e.claim(writer.id, "writer");
    await e.submit(writer.id, t.id, { text: SHORT, sources: "s" });
    const renamed = e.registerAgent("rev-b", ["reviewer"]);
    expect(e.claimCheck(renamed.id, undefined, [writer.id, renamed.id])).toBeNull();
    expect(e.claimCheck(renamed.id)!.check.name).toBe("claims"); // without the session list it is another agent
  });

  it("skips work from the same Claude Code session under another name", async () => {
    const e = makeEngine(tempProject());
    const writer = e.registerAgent("builder-a", ["writer"], SESSION);
    const t = createAt(e, "brief", "draft");
    e.claim(writer.id, "writer");
    await e.submit(writer.id, t.id, { text: SHORT, sources: "s" });
    expect(e.claimCheck(e.registerAgent("rev-b", ["reviewer"], SESSION).id)).toBeNull();
    expect(e.claimCheck(e.registerAgent("rev-c", ["reviewer"]).id)!.check.name).toBe("claims");
  });
});

describe("a task that leaves checking while a check runs", () => {
  it("stays cancelled when the running check ends", async () => {
    const root = tempProject("blank");
    const f = join(root, "factory.yaml");
    writeFileSync(f, readFileSync(f, "utf8").replace("    checks: []", `    checks:\n      - { type: command, name: slow, run: "sleep 1", timeout_s: 30 }`));
    const e = makeEngine(root);
    const w = e.registerAgent("worker-1", ["worker"]);
    const t = e.createTask("agent:worker-1", "Do the thing");
    e.claim(w.id, "worker");
    const submitted = e.submit(w.id, t.id, { result: "done" });
    await new Promise((r) => setTimeout(r, 200));
    e.cancel("agent:worker-1", t.id, "not needed");
    const res = await submitted;
    expect(res).toMatchObject({ ignored: true });
    expect(e.getTask(t.id).task.state).toBe("cancelled");
    expect(e.trace(t.id).map((ev) => ev.type)).toContain("check_result_ignored");
  });
});

describe("check commands", () => {
  it("stop the whole process tree on a timeout", async () => {
    const started = Date.now();
    const r = await runCommand("sleep 5; echo never", { cwd: process.cwd(), env: {}, timeoutS: 1 });
    expect(r.timedOut).toBe(true);
    expect(r.passed).toBe(false);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("the size of a change", () => {
  it("counts removed lines that start with dashes and skips only the file headers", () => {
    const diff = ["diff --git a/x.sql b/x.sql", "--- a/x.sql", "+++ b/x.sql", "@@ -1,2 +1,1 @@", "--- old comment", "-select 1;", "+select 2;", ""].join("\n");
    expect(diffSize(diff)).toEqual({ files: 1, added: 1, removed: 2 });
  });
});
