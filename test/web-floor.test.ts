import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Floor } from "../web/src/floor/Floor";
import { FloorError } from "../web/src/floor/FloorError";
import { floorModel, MAX_CRATES, phoneLabel, type FloorModel } from "../web/src/floor/model";

// The factory floor of the React UI (web/src/floor), from /api/board, the done count and /api/metrics.
// The cases of test/ui-floor.test.ts (the classic floor), ported to the new model and drawing.

const DEV = [
  { id: "plan", role: "planner", gate: "human" },
  { id: "build", role: "builder", gate: "auto" },
  { id: "test", role: "tester", gate: "auto" },
  { id: "review", role: "reviewer", gate: "auto" },
  { id: "polish", role: "stylist", gate: "auto" },
  { id: "merge-ready", role: null, gate: "human" },
];
const CONTENT = [
  { id: "brief", role: null, gate: "human" },
  { id: "draft", role: "writer", gate: "auto" },
  { id: "approve", role: null, gate: "human" },
];

const task = (id: number, station: string, state: string, extra: Record<string, unknown> = {}) => ({ id, station, state, brief: `task ${id}`, agent_name: null, ...extra });

const draw = (m: FloorModel, motion = true) => renderToStaticMarkup(createElement(Floor, { model: m, taskHref: (id: number) => `#/task/${id}`, motion }));

describe("web floor model", () => {
  const board = {
    stations: DEV,
    tasks: [
      task(1, "plan", "awaiting_approval"),
      task(2, "plan", "queued"),
      task(3, "build", "working", { agent_name: "builder-l" }),
      task(4, "build", "blocked"),
      task(5, "review", "checking"),
      task(6, "merge-ready", "awaiting_approval"),
      task(7, "merge-ready", "done"),
      task(8, "build", "cancelled"),
      task(9, "test", "queued"),
    ],
  };
  const m = floorModel(board, 42);
  const col = (id: string) => m.columns.find((c) => c.id === id)!;

  it("numbers one column per station, the human-only station as YOUR DESK, then shipped", () => {
    expect(m.columns.map((c) => c.label)).toEqual(["01 PLAN", "02 BUILD", "03 TEST", "04 REVIEW", "05 POLISH", "06 YOUR DESK"]);
    expect(m.shippedLabel).toBe("07 SHIPPED");
    const content = floorModel({ stations: CONTENT, tasks: [] }, 3);
    expect(content.columns.map((c) => c.label)).toEqual(["01 YOUR DESK", "02 DRAFT", "03 YOUR DESK"]);
    expect(content.shippedLabel).toBe("04 SHIPPED");
    expect(content.columns.map((c) => c.ant)).toEqual(["asleep", "asleep", "asleep"]);
  });

  it("gives each ant its state: needs you, working, idle or asleep", () => {
    expect(col("plan")).toMatchObject({ ant: "needs", waiting: 1, tool: "clipboard" });
    // A blocked task needs the human too (task_unblock), even with an agent at work there.
    expect(col("build")).toMatchObject({ ant: "needs", waiting: 1, agents: ["builder-l"], tool: "hammer" });
    expect(col("review")).toMatchObject({ ant: "working", tool: "magnifier" });
    expect(col("test")).toMatchObject({ ant: "idle", tool: "checklist" });
    expect(col("polish")).toMatchObject({ ant: "asleep", tool: "none", crates: [] });
    expect(col("merge-ready")).toMatchObject({ desk: true, ant: "needs", waiting: 1, tool: "none" });
    expect(m.moving).toBe(true);
    const working = floorModel({ stations: DEV, tasks: [task(3, "build", "working", { agent_name: "builder-l" })] }, 0);
    expect(working.columns[1]).toMatchObject({ ant: "working", agents: ["builder-l"] });
  });

  it("keeps open tasks only, oldest first", () => {
    expect(col("build").crates.map((k) => [k.id, k.state])).toEqual([
      [3, "working"],
      [4, "blocked"],
    ]);
    expect(col("merge-ready").crates.map((k) => k.id)).toEqual([6]);
    const order = floorModel(
      {
        stations: DEV,
        tasks: [
          task(5, "build", "queued", { entered_at: "2026-11-29T10:00:00Z" }),
          task(2, "build", "queued", { entered_at: "2026-11-29T11:00:00Z" }),
          task(9, "build", "queued", { entered_at: "2026-11-29T09:00:00Z" }),
        ],
      },
      0,
    );
    expect(order.columns[1]!.crates.map((k) => k.id)).toEqual([9, 5, 2]);
  });

  it("caps the crates per station and counts the rest on a +N crate", () => {
    const many = floorModel({ stations: DEV, tasks: Array.from({ length: MAX_CRATES + 4 }, (_, i) => task(i + 1, "build", "queued")) }, 0);
    expect(many.columns[1]!.crates).toHaveLength(MAX_CRATES);
    expect(many.columns[1]!.more).toBe(4);
    expect(draw(many)).toContain(">+4<");
  });

  it("carries the shipped count to the truck and sums up the floor in words", () => {
    expect(m.shipped).toBe(42);
    expect(m.summary).toBe("1 waits for you at plan, 1 in plan, 1 waits for you at build, 1 in build, 1 in test, 1 in review, 1 waits for you at merge-ready, 42 shipped");
    expect(floorModel({ stations: DEV, tasks: [] }, 0).summary).toBe("Nothing on the line, 0 shipped");
  });

  it("focuses the phone on the station that needs you, else the busiest", () => {
    expect(m.focus).toBe(0);
    expect(phoneLabel(m.columns[0]!)).toBe("PLAN · YOU");
    const busy = floorModel({ stations: DEV, tasks: [task(1, "build", "queued"), task(2, "test", "working", { agent_name: "tester-s" }), task(3, "test", "queued")] }, 0);
    expect(busy.focus).toBe(2);
    expect(phoneLabel(busy.columns[2]!)).toBe("TEST · tester-s");
    expect(phoneLabel(busy.columns[5]!)).toBe("YOUR DESK");
  });

  it("shows task 20's passes today only when /api/metrics has them, never at your desk", () => {
    expect(m.columns.every((c) => c.passedToday === null)).toBe(true);
    expect(draw(m)).not.toContain("today");
    const metrics = {
      stations: [
        { id: "plan", passed_today: 4 },
        { id: "merge-ready", passed_today: 5 },
      ],
    };
    const withM = floorModel(board, 42, metrics);
    expect(withM.columns.map((c) => c.passedToday)).toEqual([4, 0, 0, 0, 0, null]);
    expect(draw(withM)).toContain('01 PLAN<tspan class="today"> · 4 today</tspan>');
    expect(draw(withM)).not.toContain("5 today");
  });

  it("works on an empty or missing board", () => {
    expect(floorModel(undefined).columns).toEqual([]);
    expect(draw(floorModel({ stations: [], tasks: [] }, 0))).toContain("01 SHIPPED");
  });
});

describe("web floor drawing", () => {
  const board = {
    stations: DEV,
    tasks: [task(1, "plan", "awaiting_approval"), task(3, "build", "working", { agent_name: "builder-l" }), task(6, "merge-ready", "awaiting_approval")],
  };
  const html = draw(floorModel(board, 13));

  it("links every crate to its task with a label in words", () => {
    expect(html).toContain('<a href="#/task/1" class="fl-crate" aria-label="Task #1, needs you: task 1">');
    expect(html).toContain('aria-label="Task #3, being worked: task 3"');
    expect(html).toContain('aria-label="Factory floor: 1 waits for you at plan, 1 in build, 1 waits for you at merge-ready, 13 shipped"');
  });

  it("raises the YOU sign and the yellow flag when a task waits for you", () => {
    expect(html.match(/>YOU</g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('fill="#fab219" stroke="#141414" stroke-width="2" stroke-linejoin="round" class="fl-flag"');
    const calm = draw(floorModel({ stations: DEV, tasks: [task(3, "build", "working", { agent_name: "builder-l" })] }, 0));
    expect(calm).not.toContain(">YOU<");
    expect(calm).not.toContain("fl-flag");
  });

  it("puts the working agent's name under its ant and swings the builder's hammer", () => {
    expect(html).toContain('class="who"');
    expect(html).toContain(">builder-l<");
    expect(html).toContain("fl-swing");
    expect(html).toContain("fl-belt");
  });

  it("lets an empty station's ant sleep on a crate, with no 'Nothing here'", () => {
    const empty = draw(floorModel({ stations: DEV, tasks: [] }, 0));
    expect(empty).toContain('data-ant="asleep"');
    expect(empty).toContain('class="asleep"');
    expect(empty).toContain("fl-z1");
    expect(empty).not.toMatch(/nothing here/i);
    expect(empty).not.toContain("fl-belt"); // the belt only moves while something is worked or checked
  });

  it("escapes text from briefs, agent names and station ids", () => {
    const evil = "<script>alert(1)</script>";
    const out = draw(floorModel({ stations: [{ id: `s"${evil}`, role: "builder", gate: "auto" }], tasks: [task(1, `s"${evil}`, "working", { agent_name: evil, brief: `"${evil}` })] }, 0));
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("draws a still frame under reduced motion: no animation elements or classes", () => {
    const still = draw(floorModel(board, 13), false);
    expect(still).not.toMatch(/<animate/);
    expect(still).not.toMatch(/class="[^"]*\bfl-(belt|roll|bob|swing|tick|scan|sign|flag|z1|z2|slide)\b/);
    expect(still).toContain(">YOU<"); // the same picture, standing still
  });

  it("shows the snapped belt and a reload lever on an error", () => {
    const err = renderToStaticMarkup(createElement(FloorError, { message: "fetch failed" }));
    expect(err).toContain('role="alert"');
    expect(err).toContain("The belt snapped: fetch failed");
    expect(err).toContain('<button type="button" class="lever">');
    expect(err).toContain("RELOAD");
  });
});
