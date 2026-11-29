import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine/engine.js";
import { loadFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";
import { tempProject } from "./helpers.js";
import { SESSION, claudeDir, record } from "./transcript.js";

/** The reviewer's own Claude Code session, in the same config folder as the writer's. */
const REVIEWER = "22222222-3333-4444-8555-666666666666";
const SHORT = { text: "Short post. One idea. A question?", sources: "s" };
const LONG = { text: "x".repeat(1400) };
/** Input tokens on claude-opus-5-5 at $4 per million. */
const usd = (dollars: number) => ({ input_tokens: dollars * 250_000, output_tokens: 0 });

function setup(writerLines: string[], reviewerLines: string[]) {
  const dir = claudeDir(writerLines);
  writeFileSync(join(dir, "projects", "-tmp-some-project", `${REVIEWER}.jsonl`), reviewerLines.join("\n") + "\n");
  const clock = { t: new Date("2026-11-29T10:00:00.000Z") };
  const root = tempProject();
  const e = new Engine({ root, factory: loadFactory(root), db: openDb(":memory:"), now: () => clock.t, claudeDir: dir });
  const at = (iso: string) => (clock.t = new Date(`2026-11-29T${iso}:00.000Z`));
  return { e, at, dir };
}

describe("measured cost of judge checks", () => {
  it("measures each judge check over its own claim window, from the reviewer's own transcript", async () => {
    const { e, at, dir } = setup(
      [record("2026-11-29T10:05:00.000Z", "w1", "claude-opus-5-5", usd(4))],
      [
        record("2026-11-29T10:12:00.000Z", "r0", "claude-opus-5-5", usd(4)), // before the claim: not counted
        record("2026-11-29T10:20:00.000Z", "r1", "claude-opus-5-5", usd(2)), // claims
        record("2026-11-29T10:40:00.000Z", "r2", "claude-opus-5-5", usd(1)), // voice
      ],
    );
    const writer = e.registerAgent("writer-1", ["writer"], SESSION);
    const reviewer = e.registerAgent("reviewer-1", ["reviewer"], REVIEWER);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    at("10:10");
    await e.submit(writer.id, t.id, SHORT);
    at("10:15");
    const claims = e.claimCheck(reviewer.id)!;
    at("10:25");
    await e.reportCheck(reviewer.id, claims.check.id, 5, "true");
    at("10:30");
    const voice = e.claimCheck(reviewer.id)!;
    at("10:45");
    await e.reportCheck(reviewer.id, voice.check.id, 5, "in voice");

    const checks = e.getTask(t.id).attempts[0]!.checks as { name: string; measured_usd: number | null; measured_note: string | null }[];
    expect(checks.find((c) => c.name === "claims")).toMatchObject({ measured_usd: 2, measured_note: null });
    expect(checks.find((c) => c.name === "voice")).toMatchObject({ measured_usd: 1, measured_note: null });
    const ev = e.trace(t.id).filter((x) => x.type === "cost_measured");
    expect(ev.map((x) => x.payload)).toEqual([
      expect.objectContaining({ attempt_id: expect.any(Number), usd: 4 }),
      expect.objectContaining({ check_id: claims.check.id, usd: 2 }),
      expect.objectContaining({ check_id: voice.check.id, usd: 1 }),
    ]);
    expect(JSON.stringify(e.trace(t.id))).not.toContain(REVIEWER);

    const m = e.metrics();
    // Judge cost is counted in the totals and under the reviewer.
    expect(m.cost.measured_usd).toBe(7);
    expect(m.cost.judges).toMatchObject({ measured_usd: 3, checks: 2, measured_checks: 2 });
    expect(m.cost.judges.by_check).toEqual([
      { station: "draft", name: "claims", role: "reviewer", measured_usd: 2, checks: 1, without_cost: 0 },
      { station: "draft", name: "voice", role: "reviewer", measured_usd: 1, checks: 1, without_cost: 0 },
    ]);
    expect(m.cost.by_role).toEqual([
      { role: "writer", measured_usd: 4, reported_usd: null, attempts: 1, judge_checks: 0, without_cost: 0 },
      { role: "reviewer", measured_usd: 3, reported_usd: null, attempts: 0, judge_checks: 2, without_cost: 0 },
    ]);
    expect(m.agents.find((a) => a.name === "reviewer-1")).toMatchObject({ measured_usd: 3, reported_usd: null });
    expect(m.cost.by_task).toEqual([{ id: t.id, brief: "A post", measured_usd: 7, reported_usd: null, attempts: 1 }]);
    expect(JSON.stringify(m)).not.toContain(REVIEWER);
    expect(JSON.stringify(m)).not.toContain(dir);
  });

  it("measures from the new claim when a check's lease expired and it was claimed again", async () => {
    const { e, at } = setup(
      [],
      [
        record("2026-11-29T10:20:00.000Z", "r1", "claude-opus-5-5", usd(4)), // during the lapsed claim
        record("2026-11-29T11:05:00.000Z", "r2", "claude-opus-5-5", usd(1)),
      ],
    );
    const writer = e.registerAgent("writer-1", ["writer"]);
    const reviewer = e.registerAgent("reviewer-1", ["reviewer"], REVIEWER);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    at("10:10");
    await e.submit(writer.id, t.id, SHORT);
    at("10:15");
    const first = e.claimCheck(reviewer.id)!;
    at("11:00"); // the 30 minute lease has lapsed
    const again = e.claimCheck(reviewer.id)!;
    expect(again.check.id).toBe(first.check.id);
    at("11:10");
    await e.reportCheck(reviewer.id, again.check.id, 5, "true");
    const claims = (e.getTask(t.id).attempts[0]!.checks as { name: string; measured_usd: number | null }[]).find((c) => c.name === "claims");
    expect(claims?.measured_usd).toBe(1);
  });

  it("measures nothing for a reviewer without a session", async () => {
    const { e, at } = setup([], [record("2026-11-29T10:20:00.000Z", "r1", "claude-opus-5-5", usd(4))]);
    const writer = e.registerAgent("writer-1", ["writer"]);
    const reviewer = e.registerAgent("reviewer-1", ["reviewer"]);
    const human = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "A post");
    e.approve(t.id, "go", human.id);
    e.claim(writer.id, "writer");
    await e.submit(writer.id, t.id, SHORT);
    at("10:15");
    const c = e.claimCheck(reviewer.id)!;
    at("10:25");
    await e.reportCheck(reviewer.id, c.check.id, 5, "true");
    const claims = (e.getTask(t.id).attempts[0]!.checks as { name: string; measured_usd: number | null; measured_note: string | null }[]).find((x) => x.name === "claims");
    expect(claims).toMatchObject({ measured_usd: null, measured_note: null });
    expect(e.trace(t.id).some((x) => x.type.startsWith("cost_"))).toBe(false);
    expect(e.metrics().cost.judges).toMatchObject({ measured_usd: null, checks: 1, measured_checks: 0 });
  });
});

describe("cost breakdown in metrics", () => {
  /**
   * Task 1: attempt 1 fails the length check ($4 measured, $0.02 reported), attempt 2 passes
   * ($2 measured, $0.01 reported), judges by a reviewer without a session. Task 2: one attempt with
   * no tokens in its window ($0 measured, $0.50 reported).
   */
  async function seeded() {
    const { e, at } = setup(
      [record("2026-11-29T10:05:00.000Z", "w1", "claude-opus-5-5", usd(4)), record("2026-11-29T10:15:00.000Z", "w2", "claude-opus-5-5", usd(2))],
      [],
    );
    const writer = e.registerAgent("writer-1", ["writer"], SESSION);
    const reviewer = e.registerAgent("reviewer-1", ["reviewer"]);
    const human = e.registerAgent("sam", []);
    const t1 = e.createTask("agent:sam", "First post");
    e.approve(t1.id, "go", human.id);
    e.claim(writer.id, "writer");
    at("10:10");
    await e.submit(writer.id, t1.id, LONG, [], { usd: 0.02 });
    at("10:12");
    e.claim(writer.id, "writer");
    at("10:20");
    await e.submit(writer.id, t1.id, SHORT, [], { usd: 0.01 });
    for (let c = e.claimCheck(reviewer.id); c; c = e.claimCheck(reviewer.id)) await e.reportCheck(reviewer.id, c.check.id, 5, "fine");
    const t2 = e.createTask("agent:sam", "Second post");
    e.approve(t2.id, "go", human.id);
    at("10:30");
    e.claim(writer.id, "writer");
    at("10:40");
    await e.submit(writer.id, t2.id, SHORT, [], { usd: 0.5 });
    return { e, t1, t2 };
  }

  it("splits cost by role, by task, on retries and on judges, with measured and reported apart", async () => {
    const { e, t1, t2 } = await seeded();
    const m = e.metrics();
    const draft = m.stations.find((s) => s.id === "draft")!;
    expect(draft).toMatchObject({ measured_usd: 6, reported_usd: 0.53 });

    // Per role: the writer's figures are the draft station's; the reviewer has graded checks with no cost.
    const writer = m.cost.by_role.find((r) => r.role === "writer")!;
    const reviewer = m.cost.by_role.find((r) => r.role === "reviewer")!;
    expect(writer).toEqual({ role: "writer", measured_usd: draft.measured_usd, reported_usd: draft.reported_usd, attempts: 3, judge_checks: 0, without_cost: 0 });
    expect(reviewer).toEqual({ role: "reviewer", measured_usd: null, reported_usd: null, attempts: 0, judge_checks: 2, without_cost: 2 });
    const roleMeasured = m.cost.by_role.reduce((a, r) => a + (r.measured_usd ?? 0), 0);
    const stationMeasured = m.stations.reduce((a, s) => a + (s.measured_usd ?? 0), 0);
    expect(roleMeasured).toBeCloseTo(stationMeasured + (m.cost.judges.measured_usd ?? 0), 10);

    // Retries: attempt 2 of task 1 only.
    expect(m.cost.retries).toEqual({
      measured_usd: 2,
      reported_usd: 0.01,
      measured_share: 0.33,
      reported_share: 0.02,
      by_station: [{ station: "draft", retry_attempts: 1, measured_usd: 2, reported_usd: 0.01, measured_share: 0.33, reported_share: 0.02 }],
    });

    // Most expensive first, by measured cost; reported stays its own figure.
    expect(m.cost.by_task).toEqual([
      { id: t1.id, brief: "First post", measured_usd: 6, reported_usd: 0.03, attempts: 2 },
      { id: t2.id, brief: "Second post", measured_usd: 0, reported_usd: 0.5, attempts: 1 },
    ]);
    expect(m.cost.measured_usd).toBe(6);
    expect(m.cost.reported_usd).toBe(0.53);
  });

  it("is empty, not zero, when nothing was recorded", () => {
    const root = tempProject();
    const e = new Engine({ root, factory: loadFactory(root), db: openDb(":memory:") });
    const m = e.metrics();
    expect(m.cost).toMatchObject({ measured_usd: null, reported_usd: null, by_role: [], by_task: [] });
    expect(m.cost.retries).toEqual({ measured_usd: null, reported_usd: null, measured_share: null, reported_share: null, by_station: [] });
    expect(m.cost.judges).toEqual({ measured_usd: null, checks: 0, measured_checks: 0, by_check: [] });
  });
});
