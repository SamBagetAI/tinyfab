import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module served to the browser, no types
import { floorModel, floorSvg, MAX_BOXES } from "../ui/floor.js";

const stations = [
  { id: "plan", role: "planner", gate: "human" },
  { id: "build", role: "builder", gate: "auto" },
  { id: "review", role: "reviewer", gate: "auto" },
  { id: "polish", role: "stylist", gate: "auto" },
  { id: "merge-ready", role: null, gate: "human" },
];

const task = (id: number, station: string, state: string, extra: Record<string, unknown> = {}) => ({ id, station, state, brief: `task ${id}`, agent_name: null, ...extra });

const factory = (done: Record<string, number>) => ({ stations: stations.map((s) => ({ id: s.id, counts: done[s.id] ? { done: done[s.id] } : {} })) });

describe("factory floor model", () => {
  const board = {
    stations,
    tasks: [
      task(1, "plan", "awaiting_approval"),
      task(2, "plan", "queued"),
      task(3, "build", "working", { agent_name: "builder-l" }),
      task(4, "build", "blocked"),
      task(5, "review", "checking"),
      task(6, "merge-ready", "awaiting_approval"),
      task(7, "merge-ready", "done"),
      task(8, "build", "cancelled"),
    ],
  };
  const m = floorModel(board, factory({ "merge-ready": 42 }));
  const st = (id: string) => m.stations.find((s: { id: string }) => s.id === id);

  it("puts a working ant with the agent's name where a claim is held, and naps elsewhere", () => {
    expect(st("build").ant).toEqual({ role: "builder", outfit: "wrench", state: "working", agents: ["builder-l"], stats: null });
    expect(st("plan").ant).toMatchObject({ outfit: "clipboard", state: "napping", agents: [] });
    expect(st("review").ant).toMatchObject({ outfit: "magnifier", state: "checking" });
    expect(m.moving).toBe(true);
  });

  it("sends tasks that need a person to the booth, and keeps the others on the belt", () => {
    expect(st("plan").gate).toBe(true);
    expect(st("plan").booth).toMatchObject({ waiting: 1, shown: [{ id: 1, state: "awaiting_approval" }] });
    expect(st("plan").belt.shown.map((b: { id: number }) => b.id)).toEqual([2]);
    expect(st("build").booth).toBeNull();
    expect(st("build").belt.shown.map((b: { id: number; state: string }) => [b.id, b.state])).toEqual([[3, "working"], [4, "blocked"]]);
    expect(st("merge-ready").ant).toBeNull();
    expect(st("merge-ready").booth.shown.map((b: { id: number }) => b.id)).toEqual([6]);
  });

  it("counts done tasks from the factory counts, not from the latest tasks on the board", () => {
    expect(m.truck.done).toBe(42);
  });

  it("gives an unknown role the plain hard-hat ant", () => {
    expect(st("polish").ant).toMatchObject({ role: "stylist", outfit: "plain", state: "napping" });
    const svg = floorSvg(m);
    expect(svg).toContain('data-station="polish"');
  });

  it("caps the boxes per station and says how many more", () => {
    const many = { stations, tasks: Array.from({ length: MAX_BOXES + 3 }, (_, i) => task(i + 1, "build", "queued")) };
    const b = floorModel(many, factory({})).stations[1].belt;
    expect(b.shown).toHaveLength(MAX_BOXES);
    expect(b.more).toBe(3);
    expect(floorSvg(floorModel(many, factory({})))).toContain("+3 more");
  });

  it("is still when nothing is being worked or checked", () => {
    const idle = floorModel({ stations, tasks: [task(1, "build", "queued")] }, factory({}));
    expect(idle.moving).toBe(false);
    expect(idle.stations.every((s: { ant: { state: string } | null }) => !s.ant || s.ant.state === "napping")).toBe(true);
    expect(floorSvg(idle)).not.toContain("floor-svg moving");
    expect(floorSvg(idle)).toContain("nothing done yet");
  });
});

describe("factory floor drawing", () => {
  it("links every box to its task with a text label and marks the states", () => {
    const svg = floorSvg(
      floorModel(
        { stations, tasks: [task(1, "plan", "awaiting_approval"), task(4, "build", "blocked"), task(3, "build", "working", { agent_name: "builder-l" })] },
        factory({ "merge-ready": 2 }),
      ),
    );
    expect(svg).toContain('href="#/task/1" class="fl-box needs" aria-label="Task #1, needs you: task 1"');
    expect(svg).toContain('href="#/task/4" class="fl-box blocked"');
    expect(svg).toContain('class="fl-box moving"');
    expect(svg).toContain("builder-l");
    expect(svg).toContain("needs you: 1");
    expect(svg).toContain("2 done");
    expect(svg).toContain('class="fl-zzz"'); // the idle stations nap
    expect(svg).toContain("fl-flag up");
  });

  it("escapes text from task briefs, agent names and station ids", () => {
    const evil = "<script>alert(1)</script>";
    const svg = floorSvg(
      floorModel(
        { stations: [{ id: `s"${evil}`, role: "builder", gate: "auto" }], tasks: [task(1, `s"${evil}`, "working", { agent_name: evil, brief: `"${evil}` })] },
        { stations: [] },
      ),
    );
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(svg).not.toMatch(/aria-label="[^"]*"<script/);
  });

  it("draws an empty factory without failing", () => {
    expect(floorSvg(floorModel({ stations: [], tasks: [] }, { stations: [] }, { agents: [], stations: [] }))).toContain("<svg");
    expect(floorSvg(floorModel({ stations: [], tasks: [] }, { stations: [] }))).toContain("<svg");
    expect(floorModel(undefined, undefined).truck.done).toBe(0);
  });
});

describe("factory floor game stats", () => {
  const board = { stations, tasks: [task(3, "build", "working", { agent_name: "builder-l" }), task(5, "review", "working", { agent_name: "reviewer-r" })] };
  const metrics = {
    agents: [
      { name: "builder-l", shipped: 7, first_try_streak: 3 },
      { name: "reviewer-r", shipped: 2, first_try_streak: 0 },
      { name: "planner-p", shipped: 9, first_try_streak: 9 },
    ],
    stations: [
      { id: "plan", passed_today: 4 },
      { id: "build", passed_today: 0 },
      { id: "review", passed_today: 1 },
      { id: "merge-ready", passed_today: 0 },
    ],
  };

  it("shows each working agent's record on its tag and the passes today on each station sign", () => {
    const m = floorModel(board, factory({}), metrics);
    expect(m.stations[1].ant.stats).toEqual({ shipped: 7, streak: 3 });
    expect(m.stations[0].passedToday).toBe(4);
    const svg = floorSvg(m);
    expect(svg).toContain(">7 shipped · 3 in a row<");
    expect(svg).toContain(">plan · 4 today<");
    expect(svg).toContain(">build · 0 today<");
    expect(svg).toContain(">merge-ready<"); // a human booth shows no count: it records approvals, not attempts
    expect(svg).toContain("builder-l working (7 shipped · 3 in a row), 0 passed today");
  });

  it("shows no pass count at a human-only booth, even when the metrics list it", () => {
    const m = floorModel(board, factory({}), { ...metrics, stations: [...metrics.stations.filter((s) => s.id !== "merge-ready"), { id: "merge-ready", passed_today: 5 }] });
    const booth = m.stations.find((s: { id: string }) => s.id === "merge-ready");
    expect(booth.passedToday).toBeNull();
    const svg = floorSvg(m);
    expect(svg).toContain(">merge-ready<");
    expect(svg).not.toContain("merge-ready · ");
    expect(svg).toContain("merge-ready: 0 tasks; done");
  });

  it("hides the streak when it is zero, and the tag of a napping ant", () => {
    const svg = floorSvg(floorModel(board, factory({}), metrics));
    expect(svg).toContain(">2 shipped<");
    expect(svg).not.toContain("0 in a row");
    expect(svg).not.toContain("9 shipped"); // planner-p holds no claim: the plan ant naps without a tag
  });

  it("draws no numbers without metrics", () => {
    const m = floorModel(board, factory({}));
    expect(m.stations[1].ant.stats).toBeNull();
    expect(m.stations[1].passedToday).toBeNull();
    const svg = floorSvg(m);
    expect(svg).not.toContain("shipped");
    expect(svg).not.toContain("today");
  });

  it("escapes agent names in tags", () => {
    const evil = "<script>alert(1)</script>";
    const svg = floorSvg(
      floorModel({ stations, tasks: [task(3, "build", "working", { agent_name: evil })] }, factory({}), { agents: [{ name: evil, shipped: 1, first_try_streak: 1 }], stations: [] }),
    );
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt; working (1 shipped · 1 in a row)");
  });
});
