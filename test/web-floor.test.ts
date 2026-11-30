import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Floor } from "../web/src/floor/Floor";
import { FloorError } from "../web/src/floor/FloorError";
import { floorModel, MAX_CRATES, type FloorModel } from "../web/src/floor/model";

// The factory floor of the React UI (web/src/floor), from /api/board, the done count and /api/metrics.
// The floor's cases (first written for the classic floor, now removed) on the React model and drawing.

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

  it("numbers one column per agent station, then one YOUR DESK, then shipped", () => {
    expect(m.columns.map((c) => c.label)).toEqual(["01 PLAN", "02 BUILD", "03 TEST", "04 REVIEW", "05 POLISH", "06 YOUR DESK"]);
    expect(m.shippedLabel).toBe("07 SHIPPED");
    const content = floorModel({ stations: CONTENT, tasks: [task(1, "brief", "awaiting_approval"), task(2, "approve", "awaiting_approval")] }, 3);
    expect(content.columns.map((c) => c.label)).toEqual(["01 DRAFT", "02 YOUR DESK"]);
    expect(content.shippedLabel).toBe("03 SHIPPED");
    expect(content.columns[1]).toMatchObject({ desk: true, waiting: 2, ant: "needs" });
  });

  it("brings every task that waits for you to the one desk, from every gate", () => {
    expect(col("desk")).toMatchObject({ desk: true, ant: "needs", waiting: 3, tool: "none", passedToday: null });
    expect(col("desk").crates.map((k) => [k.id, k.station])).toEqual([
      [1, "plan"],
      [4, "build"],
      [6, "merge-ready"],
    ]);
    expect(m.columns.some((c) => c.id === "merge-ready")).toBe(false);
    const calm = floorModel({ stations: DEV, tasks: [] }, 0);
    expect(calm.columns.at(-1)).toMatchObject({ desk: true, ant: "asleep", waiting: 0, crates: [] });
  });

  it("gives each station's ant its state and its role's tool", () => {
    expect(col("plan")).toMatchObject({ ant: "idle", tool: "clipboard" });
    expect(col("build")).toMatchObject({ ant: "working", agents: ["builder-l"], tool: "wrench" });
    expect(col("review")).toMatchObject({ ant: "working", tool: "magnifier" });
    expect(col("test")).toMatchObject({ ant: "idle", tool: "checklist" });
    expect(col("polish")).toMatchObject({ ant: "asleep", tool: "wrench", crates: [] });
    expect(floorModel({ stations: CONTENT, tasks: [] }).columns[0]!.tool).toBe("pen");
    expect(m.moving).toBe(true);
  });

  it("keeps open tasks only, oldest first", () => {
    expect(col("build").crates.map((k) => [k.id, k.state])).toEqual([[3, "working"]]);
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

  it("caps the crates per column and counts the rest on a +N crate", () => {
    const many = floorModel({ stations: DEV, tasks: Array.from({ length: MAX_CRATES + 4 }, (_, i) => task(i + 1, "build", "queued")) }, 0);
    expect(many.columns[1]!.crates).toHaveLength(MAX_CRATES);
    expect(many.columns[1]!.more).toBe(4);
    expect(draw(many)).toContain(">+4<");
    const waiting = floorModel({ stations: DEV, tasks: Array.from({ length: 5 }, (_, i) => task(i + 1, "plan", "awaiting_approval")) }, 0);
    expect(waiting.columns.at(-1)).toMatchObject({ waiting: 5, more: 2 });
  });

  it("carries the shipped count to the truck and sums up the floor in words", () => {
    expect(m.shipped).toBe(42);
    expect(m.summary).toBe("1 in plan, 1 in build, 1 in test, 1 in review, 3 wait for you, 42 shipped");
    expect(floorModel({ stations: DEV, tasks: [] }, 0).summary).toBe("Nothing on the line, 0 shipped");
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
    expect(floorModel(undefined).columns.map((c) => c.label)).toEqual(["01 YOUR DESK"]);
    expect(draw(floorModel({ stations: [], tasks: [] }, 0))).toContain("02 SHIPPED");
  });
});

describe("web floor drawing", () => {
  const board = {
    stations: DEV,
    tasks: [task(1, "plan", "awaiting_approval"), task(3, "build", "working", { agent_name: "builder-l" }), task(6, "merge-ready", "awaiting_approval")],
  };
  const html = draw(floorModel(board, 13));

  it("links every crate to its task with a label in words", () => {
    expect(html).toContain('<a href="#/task/1" class="fl-crate" aria-label="Task #1 at plan, needs you: Task 1">');
    expect(html).toContain('aria-label="Task #3 at build, being worked: Task 3"');
    expect(html).toContain('aria-label="Factory floor: 1 in build, 2 wait for you, 13 shipped"');
  });

  it("raises the YOU sign and the hard-hat yellow flag at the one desk when a task waits for you", () => {
    expect(html.match(/>YOU</g)?.length).toBe(1);
    expect(html).toContain('fill="#fab219" stroke="#141414" stroke-width="2" stroke-linejoin="round" class="fl-flag"');
    const calm = draw(floorModel({ stations: DEV, tasks: [task(3, "build", "working", { agent_name: "builder-l" })] }, 0));
    expect(calm).not.toContain(">YOU<");
    expect(calm).not.toContain("fl-flag");
    expect(calm).toContain('fill="#fab219"'); // the lowered flag stays hard-hat yellow
  });

  it("puts the working agent's name under its ant and swings the builder's wrench", () => {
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

  it("labels a crate with the task's title when it has one, else the brief's first line", () => {
    const out = draw(
      floorModel({ stations: DEV, tasks: [task(1, "build", "working", { title: "Plain task titles", brief: "Long brief.\nMore." }), task(2, "build", "queued", { title: null, brief: "Old task brief. Detail." })] }, 0),
    );
    expect(out).toContain('aria-label="Task #1 at build, being worked: Plain task titles"');
    expect(out).toContain('aria-label="Task #2 at build, queued: Old task brief"');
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
    expect(still).toContain('class="floor-line"');
  });

  it("shows the snapped belt and a reload lever on an error", () => {
    const err = renderToStaticMarkup(createElement(FloorError, { message: "fetch failed" }));
    expect(err).toContain('role="alert"');
    expect(err).toContain("The belt snapped: fetch failed");
    expect(err).toContain('<button type="button" class="lever">');
    expect(err).toContain("RELOAD");
  });
});
