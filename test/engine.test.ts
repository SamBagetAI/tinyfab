import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Engine, EngineError } from "../src/engine/engine.js";
import { openDb } from "../src/store/db.js";
import { createAt, makeEngine, tempProject } from "./helpers.js";

const LONG = "x".repeat(1400);
const SHORT = "Short post. One idea. A question?";

/** Grades every pending judge check with the same score. */
async function judgeAll(e: Engine, reviewerId: string, score: number, comments = "graded") {
  const done: string[] = [];
  for (let c = e.claimCheck(reviewerId); c; c = e.claimCheck(reviewerId)) {
    const r = await e.reportCheck(reviewerId, c.check.id, score, comments);
    done.push(`${c.check.name}:${r.check.status}`);
    if (r.check.status === "failed") break;
  }
  return done;
}

describe("engine: content factory end to end", () => {
  it("moves a task from brief to done through a script, two judges, a rejection and a full trace", async () => {
    const root = tempProject();
    const e = makeEngine(root);
    const writer = e.registerAgent("writer-1", ["writer"]);
    const reviewer = e.registerAgent("reviewer-1", ["reviewer"]);
    const human = e.registerAgent("sam", []);

    // Brief is a human-only station: the task waits for approval.
    const t = e.createTask("agent:sam", "LinkedIn post about software factories");
    expect(t).toMatchObject({ station: "brief", state: "awaiting_approval" });
    expect(e.claim(writer.id, "writer")).toBeNull();
    e.approve(t.id, "go", human.id);

    // Attempt 1: too long. The script fails first, so no judge is ever asked.
    const c1 = e.claim(writer.id, "writer")!;
    expect(c1.station.checks.map((c) => c.name)).toEqual(["length", "claims", "voice"]);
    expect(c1.guides.map((g) => g.path)).toEqual(["guides/voice.md", "guides/audience.md"]);
    const r1 = await e.submit(writer.id, t.id, { text: LONG }, [], { usd: 0.01 });
    expect(r1.checks).toMatchObject([{ name: "length", status: "failed" }]);
    expect(r1.pending_check).toBeUndefined();
    expect(r1.task).toMatchObject({ state: "queued", station: "draft" });
    expect(e.claimCheck(reviewer.id)).toBeNull();

    // Attempt 2: length passes, then the claims judge is queued for a reviewer.
    const c2 = e.claim(writer.id, "writer")!;
    expect(c2.feedback).toContain("limit is 1300");
    const r2 = await e.submit(writer.id, t.id, { text: SHORT, sources: "OpenAI harness engineering" });
    expect(r2.checks).toMatchObject([{ name: "length", status: "passed" }]);
    expect(r2.pending_check).toMatchObject({ name: "claims", role: "reviewer" });
    expect(r2.task.state).toBe("checking");

    // The reviewer sees the brief, rubric and outputs, and fails it: the comments become feedback.
    const j = e.claimCheck(reviewer.id)!;
    expect(j.check).toMatchObject({ name: "claims", pass: "score >= 4" });
    expect(j.rubric).toContain("Invented personal claims");
    expect(j.guides.map((g) => g.path)).toEqual(["guides/voice.md", "guides/audience.md"]);
    expect(j.outputs.text).toBe(SHORT);
    expect(j.task.brief).toContain("software factories");
    const f = await e.reportCheck(reviewer.id, j.check.id, 2, 'Cut "I read this last week": not in the brief.');
    expect(f.check.status).toBe("failed");
    expect(f.task.state).toBe("queued");
    expect(f.task.feedback).toContain('Check "claims" failed on attempt 2 (score 2, needs score >= 4)');
    expect(f.task.feedback).toContain("Cut \"I read this last week\"");

    // Attempt 3 (last retry): both judges pass, the task waits at the human gate.
    const c3 = e.claim(writer.id, "writer")!;
    expect(c3.attempt.n).toBe(3);
    expect(c3.previous_attempts.at(-1)!.checks.map((c: { name: unknown }) => c.name)).toEqual(["length", "claims"]);
    await e.submit(writer.id, t.id, { text: SHORT, sources: "OpenAI harness engineering" });
    expect(await judgeAll(e, reviewer.id, 5)).toEqual(["claims:passed", "voice:passed"]);
    expect(e.getTask(t.id).task).toMatchObject({ station: "approve", state: "awaiting_approval" });

    // Human rejects: back to draft with a fresh round, then approves.
    e.reject(t.id, "Add a concrete number", undefined, human.id);
    const c4 = e.claim(writer.id, "writer")!;
    expect(c4.feedback).toBe('Rejected at "approve": Add a concrete number');
    expect(c4.attempt.n).toBe(1);
    await e.submit(writer.id, t.id, { text: "3 factories, 1 lesson. What's yours?", sources: "Augment" });
    await judgeAll(e, reviewer.id, 4);
    e.approve(t.id, "ship it", human.id);
    expect(e.getTask(t.id).task.state).toBe("done");

    // Outputs are plain files; rounds never overwrite each other.
    const detail = e.getTask(t.id);
    const files = detail.attempts.map((a) => a.outputs?.text).filter(Boolean) as string[];
    expect(files).toEqual([1, 2, 3, 4].map((n) => join(".tinyfab/tasks", String(t.id), `draft/${n}/text.md`)));
    expect(readFileSync(join(root, files[0]!), "utf8")).toBe(LONG);
    expect(existsSync(join(root, files[3]!))).toBe(true);
    const judged = detail.attempts[2]!.checks as { name: string; status: string; score: number | null; run_by: string }[];
    expect(judged.map((c) => [c.name, c.status, c.score, c.run_by])).toEqual([
      ["length", "passed", null, "tinyfab"],
      ["claims", "passed", 5, reviewer.id],
      ["voice", "passed", 5, reviewer.id],
    ]);

    const trace = e.trace(t.id);
    const types = trace.map((x) => x.type);
    expect(types.slice(0, 8)).toEqual([
      "task_created", "task_entered_station", "task_approved", "task_entered_station",
      "task_claimed", "task_submitted", "check_failed", "task_retry",
    ]);
    expect(types.filter((x) => x === "check_pending")).toHaveLength(5);
    expect(trace.find((x) => x.type === "check_failed" && x.actor === "agent:reviewer-1")).toBeTruthy();
    expect(types.at(-1)).toBe("task_done");
  });

  it("never lets an agent grade its own work, even with both roles or a new session", async () => {
    const e = makeEngine(tempProject());
    const both = e.registerAgent("solo", ["writer", "reviewer"]);
    const t = createAt(e, "brief", "draft");
    e.claim(both.id, "writer");
    await e.submit(both.id, t.id, { text: SHORT, sources: "s" });
    expect(e.claimCheck(both.id)).toBeNull();
    const sameName = e.registerAgent("solo", ["reviewer"]);
    expect(e.claimCheck(sameName.id)).toBeNull();
    const other = e.registerAgent("reviewer-2", ["reviewer"]);
    expect(e.claimCheck(other.id)!.check.name).toBe("claims");
  });

  it("returns an expired judge claim to the pending queue", async () => {
    let now = new Date("2026-01-01T10:00:00Z");
    const e = makeEngine(tempProject(), () => now);
    const w = e.registerAgent("w", ["writer"]);
    const r1 = e.registerAgent("r1", ["reviewer"]);
    const r2 = e.registerAgent("r2", ["reviewer"]);
    const t = createAt(e, "brief", "draft");
    e.claim(w.id, "writer");
    await e.submit(w.id, t.id, { text: SHORT, sources: "s" });
    const j = e.claimCheck(r1.id)!;
    expect(e.claimCheck(r2.id)).toBeNull();
    now = new Date("2026-01-01T10:31:00Z");
    expect(e.claimCheck(r2.id)!.check.id).toBe(j.check.id);
    await expect(e.reportCheck(r1.id, j.check.id, 5, "late")).rejects.toThrow(/not claimed by you/);
    expect(e.trace(t.id).some((x) => x.type === "check_lease_expired")).toBe(true);
  });

  it("sessionClosed frees the tasks and judge checks of every agent id from one session", async () => {
    const e = makeEngine(tempProject());
    const w1 = e.registerAgent("w1", ["writer"]);
    const w2 = e.registerAgent("w2", ["writer"]);
    const r1 = e.registerAgent("r1", ["reviewer"]);
    const r2 = e.registerAgent("r2", ["reviewer"]);
    const other = e.registerAgent("other", ["writer"]);
    const judged = createAt(e, "judged", "draft");
    e.claim(w1.id, "writer");
    await e.submit(w1.id, judged.id, { text: SHORT, sources: "s" });
    const j = e.claimCheck(r1.id)!;
    const t1 = createAt(e, "one", "draft");
    const t2 = createAt(e, "two", "draft");
    const t3 = createAt(e, "three", "draft");
    expect(e.claim(w2.id, "writer")!.task.id).toBe(t1.id);
    expect(e.claim(r1.id, "reviewer")).toBeNull();
    // One session registered as w2 and then as r1; it also claimed a second task as w2.
    expect(e.claim(w2.id, "writer")!.task.id).toBe(t2.id);
    expect(e.claim(other.id, "writer")!.task.id).toBe(t3.id);

    const before = e.trace(t3.id).length;
    expect(e.sessionClosed([w2.id, r1.id, w2.id], "terminated")).toEqual({ tasks: [t1.id, t2.id], checks: [j.check.id] });
    for (const id of [t1.id, t2.id]) {
      const d = e.getTask(id);
      expect(d.task.state).toBe("queued");
      expect(d.task.feedback).toMatch(/session closed/);
      expect(d.attempts.at(-1)!.status).toBe("session_closed");
      expect(e.trace(id).at(-1)).toMatchObject({ type: "session_closed", actor: "system" });
    }
    expect(e.getTask(t3.id).task.state).toBe("working");
    expect(e.trace(t3.id)).toHaveLength(before);
    expect(e.trace(judged.id).some((x) => x.type === "check_session_closed")).toBe(true);
    expect(e.claimCheck(r2.id)!.check.id).toBe(j.check.id);
    // The next claim is attempt 2: the closed attempt counts like an expired lease.
    expect(e.claim(other.id, "writer")!.attempt.n).toBe(2);
    // Nothing claimed: no events, nothing freed.
    const events = e.recentEvents().length;
    expect(e.sessionClosed([w1.id], "closed")).toEqual({ tasks: [], checks: [] });
    expect(e.recentEvents()).toHaveLength(events);
  });

  it("cancelling a task closes its open checks", async () => {
    const e = makeEngine(tempProject());
    const w = e.registerAgent("w", ["writer"]);
    const r = e.registerAgent("r", ["reviewer"]);
    const t = createAt(e, "brief", "draft");
    e.claim(w.id, "writer");
    await e.submit(w.id, t.id, { text: SHORT, sources: "s" });
    e.cancel("agent:w", t.id, "changed my mind");
    expect(e.claimCheck(r.id)).toBeNull();
  });

  it("blocks after the retry limit, then a human can unblock", async () => {
    const e = makeEngine(tempProject());
    const w = e.registerAgent("w", ["writer"]);
    const h = e.registerAgent("h", []);
    const t = createAt(e, "brief", "draft");
    for (let i = 0; i < 3; i++) {
      e.claim(w.id, "writer");
      await e.submit(w.id, t.id, { text: LONG });
    }
    expect(e.getTask(t.id).task.state).toBe("blocked");
    expect(e.claim(w.id, "writer")).toBeNull();

    const failed = e.getTask(t.id).attempts.at(-1)!;
    e.tagFailure("agent:w", failed.id as number, "spec", "brief did not give a length");
    expect(e.trace(t.id).at(-1)).toMatchObject({ type: "failure_tagged", payload: { cause: "spec" } });

    e.unblock(t.id, "limit raised", h.id);
    expect(e.claim(w.id, "writer")!.attempt.n).toBe(1);
  });

  it("returns expired work leases to the queue", () => {
    let now = new Date("2026-01-01T10:00:00Z");
    const e = makeEngine(tempProject(), () => now);
    const w = e.registerAgent("w", ["writer"]);
    const t = createAt(e, "brief", "draft");
    e.claim(w.id, "writer");
    now = new Date("2026-01-01T10:31:00Z");
    expect(e.getTask(t.id).task.state).toBe("queued");
    expect(e.trace(t.id).at(-1)!.type).toBe("lease_expired");
    expect(() => e.heartbeat(w.id, t.id)).toThrow(EngineError);
  });

  it("records a heartbeat note as progress and shows the latest one of the current attempt on the board", () => {
    let now = new Date("2026-01-01T10:00:00Z");
    const e = makeEngine(tempProject(), () => now);
    const w1 = e.registerAgent("w1", ["writer"]);
    const w2 = e.registerAgent("w2", ["writer"]);
    const t = createAt(e, "brief", "draft");
    const row = () => e.board().tasks.find((x) => (x as { id: number }).id === t.id) as Record<string, unknown>;
    const progress = () => e.trace(t.id).filter((x) => x.type === "task_progress");

    e.claim(w1.id, "writer");
    e.heartbeat(w1.id, t.id);
    e.heartbeat(w1.id, t.id, "   ");
    expect(progress()).toHaveLength(0);
    expect(row()).toMatchObject({ progress_note: null, progress_at: null });

    e.heartbeat(w1.id, t.id, "  reading the brief ");
    now = new Date("2026-01-01T10:01:00Z");
    e.heartbeat(w1.id, t.id, "running tests");
    expect(progress().map((x) => x.payload)).toEqual([{ note: "reading the brief" }, { note: "running tests" }]);
    expect(progress()[0]).toMatchObject({ actor: "agent:w1" });
    expect(row()).toMatchObject({ progress_note: "running tests", progress_at: "2026-01-01T10:01:00.000Z" });

    e.heartbeat(w1.id, t.id, "y".repeat(250));
    expect((progress().at(-1)!.payload as { note: string }).note).toHaveLength(200);

    // A new attempt starts without the last agent's note.
    e.release(w1.id, t.id, "not mine");
    e.claim(w2.id, "writer");
    expect(row()).toMatchObject({ progress_note: null, progress_at: null });
    e.heartbeat(w2.id, t.id, "drafting");
    expect(row()).toMatchObject({ progress_note: "drafting" });
  });

  it("enforces ownership, roles, outputs and gates", async () => {
    const e = makeEngine(tempProject());
    const w1 = e.registerAgent("w1", ["writer"]);
    const w2 = e.registerAgent("w2", ["writer"]);
    expect(() => e.registerAgent("x", ["ghost"])).toThrow(/Unknown role/);
    expect(() => e.claim(w1.id, "reviewer")).toThrow(/did not register role/);
    expect(() => e.claimCheck(w1.id, "reviewer")).toThrow(/did not register role/);

    const t = createAt(e, "brief", "draft");
    e.claim(w1.id, "writer");
    await expect(e.submit(w2.id, t.id, { text: SHORT })).rejects.toThrow(/not claimed by you/);
    await expect(e.submit(w1.id, t.id, {})).rejects.toThrow(/Missing required output\(s\): text/);
    await expect(e.submit(w1.id, t.id, { text: SHORT, extra: "?" })).rejects.toThrow(/Unexpected output/);
    expect(() => e.approve(t.id, undefined, w2.id)).toThrow(/not awaiting approval/);

    e.release(w1.id, t.id, "switching");
    expect(e.claim(w2.id, "writer")!.attempt.n).toBe(1);
  });
});

describe("engine: command checks see earlier stations", () => {
  it("passes upstream output paths in TINYFAB_UPSTREAM_<STATION>_<OUTPUT>", async () => {
    const root = mkdtempSync(join(tmpdir(), "tinyfab-upstream-"));
    writeFileSync(
      join(root, "factory.yaml"),
      `version: 1
name: upstream
roles: { w: {} }
stations:
  - id: first
    role: w
    outputs: [{ name: out, kind: text }, { name: release-notes, kind: text }]
  - id: second-step
    role: w
    outputs: [{ name: ok, kind: text }]
    checks:
      - { type: command, name: show, run: "node -e \\"console.log(process.env.TINYFAB_UPSTREAM_FIRST_OUT + '|' + process.env.TINYFAB_UPSTREAM_FIRST_RELEASE_NOTES + '|' + process.env.TINYFAB_UPSTREAM_SECOND_STEP_OK)\\"" }
`,
    );
    const e = makeEngine(root);
    const w = e.registerAgent("w", ["w"]);
    const t = e.createTask("x", "two steps");
    e.claim(w.id, "w");
    await e.submit(w.id, t.id, { out: "feature-branch", "release-notes": "notes" });
    e.claim(w.id, "w");
    const r = await e.submit(w.id, t.id, { ok: "yes" });
    const [out, notes, self] = r.checks[0]!.output.trim().split("|");
    expect(readFileSync(out!, "utf8")).toBe("feature-branch");
    expect(readFileSync(notes!, "utf8")).toBe("notes");
    expect(self).toBe("undefined"); // the station's own outputs stay in TINYFAB_OUTPUT_*
    expect(e.getTask(t.id).task.state).toBe("done");
  });
});

describe("engine: work found along the way", () => {
  it("links a found task to its parent, writes both events and starts at the first station", () => {
    const e = makeEngine(tempProject());
    const parent = createAt(e, "parent brief", "draft");
    const plain = e.createTask("x", "plain brief");
    const child = e.createTask("agent:w", "Found while working on task 1: fix the footer", undefined, 0, parent.id);

    expect(child.found_in).toBe(parent.id);
    expect(child.station).toBe(plain.station);
    expect(child.state).toBe(plain.state); // the first station is a human gate here: it waits for approval
    const created = e.trace(child.id).find((ev) => ev.type === "task_created")!;
    expect(created.payload.found_in).toBe(parent.id);
    const filed = e.trace(parent.id).find((ev) => ev.type === "follow_up_filed")!;
    expect(filed.payload).toEqual({ task: child.id, brief: child.brief });
    expect(filed.actor).toBe("agent:w");

    const p = e.getTask(parent.id);
    expect(p.found_in).toBeNull();
    expect(p.follow_ups.map((f) => f.id)).toEqual([child.id]);
    const c = e.taskView(child.id);
    expect(c.found_in).toEqual({ id: parent.id, brief: "parent brief", title: null, state: parent.state });
    expect(c.follow_ups).toEqual([]);
  });

  it("refuses an unknown parent or a later station, and writes nothing", () => {
    const e = makeEngine(tempProject());
    const parent = createAt(e, "parent", "draft");
    const count = () => (e.recentEvents(1000) as unknown[]).length;
    const before = count();
    expect(() => e.createTask("x", "found", undefined, 0, 999)).toThrow(EngineError);
    expect(() => e.createTask("x", "found", "draft", 0, parent.id)).toThrow(/first station/);
    expect(e.listTasks().map((t) => t.id)).toEqual([parent.id]);
    expect(count()).toBe(before);
  });

  it("tells claiming agents how to file found work", () => {
    const e = makeEngine(tempProject());
    const w = e.registerAgent("w", ["writer"]);
    const t = createAt(e, "brief", "draft");
    expect(e.claim(w.id, "writer")!.new_work).toContain(`found_in: ${t.id}`);
  });

  it("adds the found_in column to a database made before it existed", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tinyfab-old-")), "old.db");
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, brief TEXT NOT NULL, station TEXT NOT NULL, state TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0, station_attempts INTEGER NOT NULL DEFAULT 0, claimed_by TEXT, lease_until TEXT, feedback TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    old.exec("INSERT INTO tasks (brief, station, state, created_at, updated_at) VALUES ('old', 'draft', 'queued', 'a', 'a')");
    old.close();
    const db = openDb(file);
    const cols = (db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("found_in");
    expect(db.prepare("SELECT found_in FROM tasks WHERE id = 1").get()).toEqual({ found_in: null });
    db.close();
  });
});

describe("engine: task titles", () => {
  it("stores a title at create and puts it in the event; no title gives null", () => {
    const e = makeEngine(tempProject());
    const t = e.createTask("agent:w", "A long brief.\nWith detail.", undefined, 0, undefined, "  Plain task titles  ");
    expect(t.title).toBe("Plain task titles");
    expect(e.trace(t.id).find((ev) => ev.type === "task_created")!.payload.title).toBe("Plain task titles");
    const plain = e.createTask("agent:w", "no title");
    expect(plain.title).toBeNull();
    expect(e.trace(plain.id).find((ev) => ev.type === "task_created")!.payload).not.toHaveProperty("title");
    expect(e.createTask("agent:w", "blank title", undefined, 0, undefined, "   ").title).toBeNull();
    const w = e.registerAgent("w", ["writer"]);
    const at = e.createTaskAt("placed", "draft", undefined, w.id, 0, "Placed by a human");
    expect(at.title).toBe("Placed by a human");
    expect(e.gateView(at.id).task.title).toBe("Placed by a human");
    expect((e.board().tasks as { id: number; title: string | null }[]).find((x) => x.id === at.id)!.title).toBe("Placed by a human");
  });

  it("refuses a title over 80 characters or with a newline, and writes nothing", () => {
    const e = makeEngine(tempProject());
    const count = () => (e.recentEvents(1000) as unknown[]).length;
    const before = count();
    expect(() => e.createTask("x", "brief", undefined, 0, undefined, "a".repeat(81))).toThrow(/80/);
    expect(() => e.createTask("x", "brief", undefined, 0, undefined, "two\nlines")).toThrow(/one line/);
    expect(e.createTask("x", "brief", undefined, 0, undefined, "a".repeat(80)).title).toHaveLength(80);
    expect(count()).toBeGreaterThan(before);
    expect(e.listTasks()).toHaveLength(1);
  });

  it("lets only the agent holding the claim set the title, with a task_titled event", () => {
    const e = makeEngine(tempProject());
    const w = e.registerAgent("w", ["writer"]);
    const other = e.registerAgent("o", ["writer"]);
    const t = createAt(e, "brief", "draft");
    expect(() => e.setTitle(w.id, t.id, "Too early")).toThrow(/not claimed by you/);
    e.claim(w.id, "writer");
    expect(() => e.setTitle(other.id, t.id, "Not mine")).toThrow(/not claimed by you/);
    expect(e.setTitle(w.id, t.id, "A clear title").title).toBe("A clear title");
    expect(() => e.setTitle(w.id, t.id, "x".repeat(81))).toThrow(EngineError);
    expect(e.setTitle(w.id, t.id, "").title).toBeNull();
    const titled = e.trace(t.id).filter((ev) => ev.type === "task_titled").map((ev) => ev.payload);
    expect(titled).toEqual([
      { from: null, to: "A clear title" },
      { from: "A clear title", to: null },
    ]);
    expect(titled.every(Boolean)).toBe(true);
    // Same title again: no new event.
    e.setTitle(w.id, t.id, "");
    expect(e.trace(t.id).filter((ev) => ev.type === "task_titled")).toHaveLength(2);
  });

  it("shows titles of the parent and follow-ups", () => {
    const e = makeEngine(tempProject());
    const parent = e.createTask("x", "parent brief", undefined, 0, undefined, "The parent");
    const child = e.createTask("agent:w", "Found while working on task 1: fix it", undefined, 0, parent.id, "Fix it");
    expect(e.getTask(parent.id).follow_ups).toMatchObject([{ id: child.id, title: "Fix it" }]);
    expect(e.getTask(child.id).found_in).toMatchObject({ id: parent.id, title: "The parent" });
    expect(e.trace(parent.id).find((ev) => ev.type === "follow_up_filed")!.payload.title).toBe("Fix it");
  });

  it("adds the title column to a database made before it existed; old rows read null", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tinyfab-old-")), "old.db");
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, brief TEXT NOT NULL, station TEXT NOT NULL, state TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0, station_attempts INTEGER NOT NULL DEFAULT 0, claimed_by TEXT, lease_until TEXT, feedback TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, found_in INTEGER REFERENCES tasks(id))`);
    old.exec("INSERT INTO tasks (brief, station, state, created_at, updated_at) VALUES ('old', 'draft', 'queued', 'a', 'a')");
    old.close();
    const db = openDb(file);
    const cols = (db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("title");
    expect(db.prepare("SELECT title FROM tasks WHERE id = 1").get()).toEqual({ title: null });
    db.close();
  });
});

describe("engine: outputs written by a command check", () => {
  const DIFF = "diff --git a/x b/x\n--- a/x\n+++ b/x\n+one\n+two\n-three\n";
  function project(script: string) {
    const root = tempProject("blank");
    writeFileSync(join(root, "write.sh"), script);
    writeFileSync(
      join(root, "factory.yaml"),
      `version: 1
name: t
roles: { b: {}, r: {} }
stations:
  - id: build
    role: b
    outputs:
      - { name: branch, kind: text }
      - { name: diff, kind: diff, required: false }
    checks:
      - { type: command, name: diff, run: "sh write.sh" }
      - { type: judge, name: review, role: r, pass: "score >= 4", rubric: rubric.md }
    gate: human
`,
    );
    writeFileSync(join(root, "rubric.md"), "Grade it.");
    const e = makeEngine(root);
    const b = e.registerAgent("b", ["b"]);
    const r = e.registerAgent("r", ["r"]);
    const t = e.createTask("x", "issue");
    e.claim(b.id, "b");
    return { e, b, r, t };
  }
  const writer = `printf '${DIFF.replace(/\n/g, "\\n")}' > "$TINYFAB_OUTPUT_DIFF"\n`;

  it("stores an optional output the check wrote, for the judge, the gate and the trace", async () => {
    const { e, b, r, t } = project(writer);
    await e.submit(b.id, t.id, { branch: "feature" });
    const j = e.claimCheck(r.id)!;
    expect(j.outputs).toEqual({ branch: "feature", diff: DIFF });
    await e.reportCheck(r.id, j.check.id, 5, "ok");
    expect(e.gateView(t.id).size).toEqual({ files: 1, added: 2, removed: 1 });
    const ev = e.trace(t.id).find((x) => x.type === "output_written")!;
    expect(ev.actor).toBe("system");
    expect(ev.payload).toMatchObject({ output: "diff", check: "diff", chars: DIFF.length });
  });

  it("replaces what the agent sent with what the check wrote", async () => {
    const { e, b, r, t } = project(writer);
    await e.submit(b.id, t.id, { branch: "feature", diff: "see the branch" });
    expect(e.claimCheck(r.id)!.outputs.diff).toBe(DIFF);
    expect(e.trace(t.id).filter((x) => x.type === "output_written")).toHaveLength(1);
  });

  it("keeps nothing from a failed check", async () => {
    const { e, b, t } = project(`${writer}exit 1\n`);
    await e.submit(b.id, t.id, { branch: "feature" });
    const attempt = e.getTask(t.id).attempts.at(-1)!;
    expect(attempt.outputs).toEqual({ branch: expect.any(String) });
    expect(e.trace(t.id).some((x) => x.type === "output_written")).toBe(false);
  });

  it("records nothing when a check leaves the outputs alone", async () => {
    const { e, b, r, t } = project("true\n");
    await e.submit(b.id, t.id, { branch: "feature", diff: DIFF });
    expect(e.claimCheck(r.id)!.outputs.diff).toBe(DIFF);
    expect(e.trace(t.id).some((x) => x.type === "output_written")).toBe(false);
  });
});

describe("engine: new tasks start at the first station", () => {
  it("refuses an agent creating a task past the first station, and writes nothing", () => {
    for (const [template, later, first] of [["dev", "build", "plan"], ["content", "draft", "brief"]] as const) {
      const e = makeEngine(tempProject(template));
      const count = () => (e.recentEvents(1000) as unknown[]).length;
      const before = count();
      expect(() => e.createTask("agent:w", "skip the gate", later)).toThrow(
        `Agents can only create tasks at the first station ("${first}"). A human can place a task elsewhere with task_create_at.`,
      );
      expect(e.listTasks()).toEqual([]);
      expect(count()).toBe(before);
      expect(e.createTask("agent:w", "no station").station).toBe(first);
      expect(e.createTask("agent:w", "first by name", first).station).toBe(first);
    }
  });

  it("lets a human place a task at a later station, recorded as a human action", () => {
    const e = makeEngine(tempProject("dev"));
    const via = e.registerAgent("sam", []);
    const t = e.createTaskAt("Settled plan, build it", "build", "plan agreed in chat", via.id);
    expect(t).toMatchObject({ station: "build", state: "queued" });
    const created = e.trace(t.id).find((ev) => ev.type === "task_created")!;
    expect(created.actor).toBe("human(via sam)");
    expect(created.payload).toMatchObject({ station: "build", note: "plan agreed in chat", via_agent_id: via.id });
    expect(() => e.createTaskAt("x", "build", undefined, "a_nobody")).toThrow(/Unknown agent/);
    expect(() => e.createTaskAt("x", "nowhere", undefined, via.id)).toThrow(EngineError);
  });
});

