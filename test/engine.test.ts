import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EngineError } from "../src/engine/engine.js";
import { makeEngine, tempProject } from "./helpers.js";

const LONG = "x".repeat(1400);
const SHORT = "Short post. One idea. A question?";

describe("engine: content factory end to end", () => {
  it("moves a task from brief to done with retries, a rejection and full trace", async () => {
    const root = tempProject();
    const e = makeEngine(root);
    const writer = e.registerAgent("writer-1", ["writer"]);
    const human = e.registerAgent("sam", []);

    // Brief is a human-only station: the task waits for approval.
    const t = e.createTask("agent:sam", "LinkedIn post about software factories");
    expect(t).toMatchObject({ station: "brief", state: "awaiting_approval" });
    expect(e.claim(writer.id, "writer")).toBeNull();

    e.approve(t.id, "go", human.id);
    expect(e.listTasks({ station: "draft" })[0]).toMatchObject({ id: t.id, state: "queued" });

    // Attempt 1: too long, the length check fails and the task is re-queued with feedback.
    const c1 = e.claim(writer.id, "writer")!;
    expect(c1.station.id).toBe("draft");
    expect(c1.station.instructions).toContain("# Draft");
    expect(c1.guides.map((g) => g.path)).toEqual(["guides/voice.md", "guides/audience.md"]);
    const r1 = await e.submit(writer.id, t.id, { text: LONG }, [], { usd: 0.01 });
    expect(r1.checks).toMatchObject([{ name: "length", status: "failed" }]);
    expect(r1.checks[0]!.output).toContain("limit is 1300");
    expect(r1.task).toMatchObject({ state: "queued", station: "draft" });
    expect(r1.task.feedback).toContain('Check "length" failed on attempt 1');

    // Attempt 2 sees the feedback and the earlier attempt.
    const c2 = e.claim(writer.id, "writer")!;
    expect(c2.attempt.n).toBe(2);
    expect(c2.feedback).toContain("limit is 1300");
    expect(c2.previous_attempts).toHaveLength(1);
    const r2 = await e.submit(writer.id, t.id, { text: SHORT, sources: "https://example.com" });
    expect(r2.checks).toMatchObject([{ name: "length", status: "passed" }]);
    expect(r2.task).toMatchObject({ station: "approve", state: "awaiting_approval" });

    // Human rejects at the final gate: back to draft with the note as feedback.
    e.reject(t.id, "Add a concrete number", undefined, human.id);
    const c3 = e.claim(writer.id, "writer")!;
    expect(c3.feedback).toBe('Rejected at "approve": Add a concrete number');
    expect(c3.attempt.n).toBe(1); // new round at the station after a human rejection
    await e.submit(writer.id, t.id, { text: "3 factories, 1 lesson. What's yours?" });
    e.approve(t.id, "ship it", human.id);
    expect(e.getTask(t.id).task.state).toBe("done");

    // Outputs are plain files under .tinyfab/tasks.
    const detail = e.getTask(t.id);
    const files = detail.attempts.map((a) => a.outputs?.text).filter(Boolean) as string[];
    expect(files).toHaveLength(3);
    expect(readFileSync(join(root, files[1]!), "utf8")).toBe(SHORT);
    expect(existsSync(join(root, ".tinyfab/tasks", String(t.id), "draft/2/sources.md"))).toBe(true);
    // A new round after a rejection never overwrites earlier attempts.
    expect(files[2]).toBe(join(".tinyfab/tasks", String(t.id), "draft/3/text.md"));
    expect(readFileSync(join(root, files[0]!), "utf8")).toBe(LONG);
    expect(detail.approvals).toHaveLength(3);

    // The trace tells the whole story.
    const types = e.trace(t.id).map((x) => x.type);
    expect(types).toEqual([
      "task_created", "task_entered_station", "task_approved", "task_entered_station",
      "task_claimed", "task_submitted", "check_failed", "task_retry",
      "task_claimed", "task_submitted", "check_passed", "task_entered_station",
      "task_rejected", "task_entered_station",
      "task_claimed", "task_submitted", "check_passed", "task_entered_station",
      "task_approved", "task_done",
    ]);
    expect(e.trace(t.id).find((x) => x.type === "task_approved")!.actor).toBe("human(via sam)");
  });

  it("blocks after the retry limit, then a human can unblock", async () => {
    const e = makeEngine(tempProject());
    const w = e.registerAgent("w", ["writer"]);
    const h = e.registerAgent("h", []);
    const t = e.createTask("x", "brief", "draft");
    for (let i = 0; i < 3; i++) {
      e.claim(w.id, "writer");
      await e.submit(w.id, t.id, { text: LONG });
    }
    const blocked = e.getTask(t.id).task;
    expect(blocked.state).toBe("blocked");
    expect(e.claim(w.id, "writer")).toBeNull();

    const failed = e.getTask(t.id).attempts.at(-1)!;
    e.tagFailure("agent:w", failed.id as number, "spec", "brief did not give a length");
    expect(e.trace(t.id).at(-1)).toMatchObject({ type: "failure_tagged", payload: { cause: "spec" } });

    e.unblock(t.id, "limit raised", h.id);
    expect(e.claim(w.id, "writer")!.attempt.n).toBe(1);
  });

  it("returns expired leases to the queue", () => {
    let now = new Date("2026-01-01T10:00:00Z");
    const e = makeEngine(tempProject(), () => now);
    const w = e.registerAgent("w", ["writer"]);
    const t = e.createTask("x", "brief", "draft");
    e.claim(w.id, "writer");
    now = new Date("2026-01-01T10:31:00Z");
    expect(e.getTask(t.id).task.state).toBe("queued");
    expect(e.trace(t.id).at(-1)!.type).toBe("lease_expired");
    expect(() => e.heartbeat(w.id, t.id)).toThrow(EngineError);
  });

  it("enforces ownership, roles, outputs and gates", async () => {
    const e = makeEngine(tempProject());
    const w1 = e.registerAgent("w1", ["writer"]);
    const w2 = e.registerAgent("w2", ["writer"]);
    expect(() => e.registerAgent("x", ["ghost"])).toThrow(/Unknown role/);
    expect(() => e.claim(w1.id, "reviewer")).toThrow(/did not register role/);

    const t = e.createTask("x", "brief", "draft");
    e.claim(w1.id, "writer");
    await expect(e.submit(w2.id, t.id, { text: SHORT })).rejects.toThrow(/not claimed by you/);
    await expect(e.submit(w1.id, t.id, {})).rejects.toThrow(/Missing required output\(s\): text/);
    await expect(e.submit(w1.id, t.id, { text: SHORT, extra: "?" })).rejects.toThrow(/Unexpected output/);
    expect(() => e.approve(t.id, undefined, w2.id)).toThrow(/not awaiting approval/);

    e.release(w1.id, t.id, "switching");
    expect(e.claim(w2.id, "writer")!.attempt.n).toBe(1);
  });
});
