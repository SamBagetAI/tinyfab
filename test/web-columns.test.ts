import { describe, expect, it } from "vitest";
import { columnsModel, DESK_TITLE, SHIPPED, startColumn, type Board, type BoardStation } from "../web/src/lib/board.js";
import { hrefOf, parseRoute } from "../web/src/lib/route.js";

// The column board on Home (web/src/lib/board.ts columnsModel), from /api/board.

const DEV: BoardStation[] = [
  { id: "plan", role: "planner", gate: "human" },
  { id: "build", role: "builder", gate: "auto" },
  { id: "test", role: "tester", gate: "auto" },
  { id: "merge-ready", role: null, gate: "human" },
];

describe("web column board", () => {
  it("has one column per station in factory order, then Shipped; a station only you work is Your desk", () => {
    const cols = columnsModel({ stations: DEV, tasks: [] });
    expect(cols.map((c) => c.id)).toEqual(["plan", "build", "test", "merge-ready", SHIPPED]);
    expect(cols.map((c) => c.title)).toEqual(["plan", "build", "test", DESK_TITLE, "Shipped"]);
    expect(cols.map((c) => c.desk)).toEqual([false, false, false, true, false]);
    expect(cols.find((c) => c.id === "build")?.role).toBe("builder");
    expect(cols.every((c) => c.count === 0 && c.cards.length === 0)).toBe(true);
  });

  it("puts each task in its station's column: needs you first, then working, then waiting", () => {
    const board: Board = {
      stations: DEV,
      tasks: [
        { id: 9, brief: "Waiting one", station: "build", state: "queued" },
        { id: 8, brief: "Working one", title: "Builds the thing", station: "build", state: "working", agent_name: "builder-1", entered_at: "2026-11-30T08:00:00.000Z", progress_note: "running tests", progress_at: "2026-11-30T08:05:00.000Z" },
        { id: 7, brief: "Checking one", station: "build", state: "checking" },
        { id: 6, brief: "Blocked one", station: "build", state: "blocked" },
        { id: 5, brief: "Plan to approve", station: "plan", state: "awaiting_approval", ...{ recommendation: "Approve: it is small." } },
        { id: 4, brief: "Gone", station: "build", state: "cancelled" },
        { id: 3, brief: "At a station that no longer exists", station: "old", state: "queued" },
      ],
    };
    const cols = columnsModel(board);
    const build = cols.find((c) => c.id === "build")!;
    expect(build.cards.map((c) => `${c.id}:${c.marker}`)).toEqual(["6:needs", "8:working", "7:working", "9:waiting"]);
    expect(build.count).toBe(4);

    const working = build.cards.find((c) => c.id === 8)!;
    expect(working).toMatchObject({ title: "Builds the thing", state: "building", who: "builder-1", since: "2026-11-30T08:00:00.000Z", note: "running tests", noteAt: "2026-11-30T08:05:00.000Z", recommendation: null });
    expect(build.cards.find((c) => c.id === 9)).toMatchObject({ state: "queued for build", note: null });

    const plan = cols.find((c) => c.id === "plan")!;
    expect(plan.cards).toMatchObject([{ id: 5, marker: "needs", state: "approve the plan", recommendation: "Approve: it is small." }]);
    expect(cols.flatMap((c) => c.cards).some((c) => c.id === 3 || c.id === 4)).toBe(false);
  });

  it("a task waiting at your desk sits in the desk column with the needs marker", () => {
    const cols = columnsModel({ stations: DEV, tasks: [{ id: 1, brief: "Ready to merge", station: "merge-ready", state: "awaiting_approval" }] });
    const desk = cols.find((c) => c.desk)!;
    expect(desk.cards).toMatchObject([{ id: 1, marker: "needs" }]);
  });

  it("Shipped counts the store's done tasks and lists the latest ones", () => {
    const board: Board = {
      stations: DEV,
      tasks: [
        { id: 1, brief: "Old", station: "merge-ready", state: "done", updated_at: "2026-11-29T00:00:00.000Z" },
        { id: 2, brief: "New", station: "merge-ready", state: "done", updated_at: "2026-11-30T00:00:00.000Z" },
      ],
    };
    const shipped = columnsModel(board, 12, 1).at(-1)!;
    expect(shipped).toMatchObject({ id: SHIPPED, count: 12 });
    expect(shipped.cards.map((c) => c.id)).toEqual([2]);
    expect(columnsModel(board).find((c) => c.desk)!.count).toBe(0);
  });
});

describe("web routes", () => {
  it("Home holds the floor strip and the board; the old #/floor opens Home", () => {
    expect(parseRoute("")).toEqual({ page: "home" });
    expect(parseRoute("#/")).toEqual({ page: "home" });
    expect(parseRoute("#/floor")).toEqual({ page: "home" });
    expect(parseRoute(hrefOf.home)).toEqual({ page: "home" });
    expect(parseRoute("#/task/12")).toEqual({ page: "task", id: 12 });
  });
});

describe("web column board on a phone", () => {
  const base = { stations: DEV };
  it("opens on the column with a card that needs you", () => {
    const cols = columnsModel({ ...base, tasks: [
      { id: 2, brief: "Building", station: "build", state: "working" },
      { id: 1, brief: "Ready to merge", station: "merge-ready", state: "awaiting_approval" },
    ] });
    expect(cols[startColumn(cols)].id).toBe("merge-ready");
  });
  it("else opens on the first station with work, else the first column", () => {
    const busy = columnsModel({ ...base, tasks: [{ id: 2, brief: "Testing", station: "test", state: "working" }] }, 9);
    expect(busy[startColumn(busy)].id).toBe("test");
    const idle = columnsModel({ ...base, tasks: [] }, 9);
    expect(startColumn(idle)).toBe(0);
  });
});
