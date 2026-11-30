import { describe, expect, it } from "vitest";
import { cleanTitle, doneCountOf, listModel, stateWords, taskTitle, trackFor, type Board, type BoardStation } from "../web/src/lib/board.js";
import { ago } from "../web/src/lib/format.js";

// The home status list of the React UI (web/src/lib/board.ts), from /api/board.

const DEV: BoardStation[] = [
  { id: "plan", role: "planner", gate: "human" },
  { id: "build", role: "builder", gate: "auto" },
  { id: "test", role: "tester", gate: "auto" },
  { id: "merge-ready", role: null, gate: "human" },
];
const CONTENT: BoardStation[] = [
  { id: "brief", role: null, gate: "human" },
  { id: "draft", role: "writer", gate: "auto" },
  { id: "approve", role: null, gate: "human" },
];

const shape = (cells: ReturnType<typeof trackFor>) => cells.map((c) => (c.at === "here" ? `[${c.tone}]` : c.at === "past" ? "#" : "."));

describe("web list model", () => {
  it("cleans titles: both prefixes, first sentence, no closing period", () => {
    expect(cleanTitle("Found while working on task 12: the footer overlaps. It also wraps badly.")).toEqual({ title: "The footer overlaps", from: 12 });
    expect(cleanTitle("Split from task 26: The decision page.\nMore detail here.")).toEqual({ title: "The decision page", from: 26 });
    expect(cleanTitle("Measured cost from the agent's own transcript (v0.4)")).toEqual({ title: "Measured cost from the agent's own transcript (v0.4)", from: null });
    expect(cleanTitle("Version 0.4.1 is out. Tell people.").title).toBe("Version 0.4.1 is out");
    expect(cleanTitle("").title).toBe("Task");
  });

  it("shows the task's own title when set, else the brief's first line; the brief stays behind it", () => {
    expect(taskTitle({ title: "Plain task titles", brief: "Split from task 26: long brief. More." })).toEqual({ title: "Plain task titles", from: 26 });
    expect(taskTitle({ title: null, brief: "Old brief. More." })).toEqual({ title: "Old brief", from: null });
    expect(taskTitle({ title: "  ", brief: "Old brief" }).title).toBe("Old brief");
    expect(taskTitle({ brief: "No title field" }).title).toBe("No title field");
    const m = listModel(
      {
        stations: DEV,
        tasks: [
          { id: 2, title: "Fix the footer", brief: "Long brief about the footer.", station: "build", state: "working" },
          { id: 1, title: null, brief: "An old task. Detail.", station: "build", state: "queued" },
          { id: 3, title: "Shipped one", brief: "x", station: "merge-ready", state: "done" },
        ],
      },
      1,
    );
    const rows = m.groups.flatMap((g) => g.rows);
    expect(rows.map((r) => [r.id, r.title, r.brief])).toEqual([
      [2, "Fix the footer", "Long brief about the footer."],
      [1, "An old task", "An old task. Detail."],
    ]);
    expect(m.shipped.recent).toEqual([{ id: 3, title: "Shipped one", brief: "x" }]);
  });

  it("draws the track on a 4-station factory: one cell per station plus shipped", () => {
    expect(trackFor({ station: "build", state: "queued" }, DEV).map((c) => c.label)).toEqual(["plan", "build", "test", "merge-ready", "shipped"]);
    expect(shape(trackFor({ station: "build", state: "queued" }, DEV))).toEqual(["#", "[outline]", ".", ".", "."]);
    expect(shape(trackFor({ station: "test", state: "working" }, DEV))).toEqual(["#", "#", "[filled]", ".", "."]);
    expect(shape(trackFor({ station: "test", state: "checking" }, DEV))).toEqual(["#", "#", "[filled]", ".", "."]);
    expect(shape(trackFor({ station: "plan", state: "awaiting_approval" }, DEV))).toEqual(["[needs]", ".", ".", ".", "."]);
    expect(shape(trackFor({ station: "build", state: "blocked" }, DEV))).toEqual(["#", "[needs]", ".", ".", "."]);
    expect(shape(trackFor({ station: "merge-ready", state: "done" }, DEV))).toEqual(["#", "#", "#", "#", "[filled]"]);
  });

  it("draws the track on the content template (3 stations)", () => {
    expect(trackFor({ station: "draft", state: "working" }, CONTENT).map((c) => c.label)).toEqual(["brief", "draft", "approve", "shipped"]);
    expect(shape(trackFor({ station: "brief", state: "awaiting_approval" }, CONTENT))).toEqual(["[needs]", ".", ".", "."]);
    expect(shape(trackFor({ station: "approve", state: "awaiting_approval" }, CONTENT))).toEqual(["#", "#", "[needs]", "."]);
    expect(shape(trackFor({ station: "draft", state: "done" }, CONTENT))).toEqual(["#", "#", "#", "[filled]"]);
  });

  it("puts the status in words, long and short", () => {
    expect(stateWords({ station: "plan", state: "awaiting_approval" })).toEqual({ state: "approve the plan", who: null, short: "approve" });
    expect(stateWords({ station: "approve", state: "awaiting_approval" }).state).toBe("approve");
    expect(stateWords({ station: "build", state: "blocked" })).toEqual({ state: "unblock", who: null, short: "unblock" });
    expect(stateWords({ station: "build", state: "working", agent_name: "builder-n" })).toEqual({ state: "building", who: "builder-n", short: "build" });
    expect(stateWords({ station: "test", state: "working", agent_name: "tester-s3" }).state).toBe("testing");
    expect(stateWords({ station: "plan", state: "working" }).state).toBe("planning");
    expect(stateWords({ station: "polish", state: "working" }).state).toBe("polish");
    expect(stateWords({ station: "build", state: "checking" })).toEqual({ state: "checking", who: null, short: "checking" });
    expect(stateWords({ station: "test", state: "queued" })).toEqual({ state: "queued for test", who: null, short: "queued" });
  });

  it("groups tasks as Needs you, Working, Waiting; done becomes N shipped; cancelled is hidden", () => {
    const board: Board = {
      stations: DEV,
      tasks: [
        { id: 21, brief: "Factory check robustness", station: "plan", state: "awaiting_approval" },
        { id: 19, brief: "What retries and reviews cost", station: "build", state: "working", agent_name: "builder-n" },
        { id: 8, brief: "Stuck one", station: "build", state: "blocked" },
        { id: 7, brief: "Found while working on task 3: agents create tasks only at the first station", station: "test", state: "checking" },
        { id: 12, brief: "The helper cannot reach the real factory", station: "test", state: "queued" },
        { id: 5, brief: "Old idea", station: "plan", state: "cancelled" },
        { id: 4, brief: "Shipped first.", station: "merge-ready", state: "done", updated_at: "2026-11-01T10:00:00Z" },
        { id: 6, brief: "Shipped last.", station: "merge-ready", state: "done", updated_at: "2026-11-02T10:00:00Z" },
      ],
    };
    const m = listModel(board, 13);
    expect(m.groups.map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([
      ["Needs you", [21, 8]],
      ["Working", [19, 7]],
      ["Waiting for an agent", [12]],
    ]);
    expect(m.groups.flatMap((g) => g.rows).some((r) => r.id === 5 || r.id === 4)).toBe(false);
    const found = m.groups[1]!.rows[1]!;
    expect(found).toMatchObject({ title: "Agents create tasks only at the first station", from: 3, marker: "working", state: "checking" });
    expect(found.brief).toContain("Found while working on task 3");
    expect(m.shipped).toEqual({
      count: 13,
      recent: [
        { id: 6, title: "Shipped last", brief: "Shipped last." },
        { id: 4, title: "Shipped first", brief: "Shipped first." },
      ],
    });
    // Without the store's count, the done tasks on the board are counted.
    expect(listModel(board).shipped.count).toBe(2);
  });

  it("leaves empty groups out and counts done from the factory", () => {
    expect(listModel({ stations: CONTENT, tasks: [] })).toEqual({ groups: [], shipped: { count: 0, recent: [] } });
    expect(doneCountOf({ stations: [{ counts: { done: 2, queued: 1 } }, { counts: { done: 3 } }, {}] })).toBe(5);
    expect(doneCountOf(null)).toBeUndefined();
  });

  it("puts the latest progress note and its time on working rows only", () => {
    const at = "2026-01-01T10:00:00.000Z";
    const board: Board = {
      stations: DEV,
      tasks: [
        { id: 3, brief: "Working one", station: "build", state: "working", agent_name: "builder-1", progress_note: "running tests", progress_at: at },
        { id: 2, brief: "Queued one", station: "build", state: "queued", progress_note: "stale", progress_at: at },
        { id: 1, brief: "Needs one", station: "plan", state: "awaiting_approval", progress_note: "stale", progress_at: at },
        { id: 4, brief: "Quiet one", station: "build", state: "working", agent_name: "builder-2" },
      ],
    };
    const rows = Object.fromEntries(listModel(board).groups.flatMap((g) => g.rows).map((r) => [r.id, r]));
    expect(rows[3]).toMatchObject({ state: "building", who: "builder-1", note: "running tests", noteAt: at });
    expect(rows[2]).toMatchObject({ note: null, noteAt: null });
    expect(rows[1]).toMatchObject({ note: null, noteAt: null });
    expect(rows[4]).toMatchObject({ note: null, noteAt: null });
  });

  it("says how long ago, short", () => {
    const t0 = Date.parse("2026-01-01T10:00:00Z");
    const at = "2026-01-01T10:00:00Z";
    expect(ago(at, t0)).toBe("0s ago");
    expect(ago(at, t0 - 5000)).toBe("0s ago");
    expect(ago(at, t0 + 59_000)).toBe("59s ago");
    expect(ago(at, t0 + 60_000)).toBe("1m ago");
    expect(ago(at, t0 + 2 * 3600_000)).toBe("2h ago");
    expect(ago(at, t0 + 3 * 86400_000)).toBe("3d ago");
  });
});
