import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Log, TaskBody } from "../web/src/app/TaskPage.js";
import { checksSummary, clip, groupRepeats, logTail, taskModel, type TaskView, type ViewCheck } from "../web/src/lib/task.js";

// The task page of the React UI (web/src/app/TaskPage.tsx, model in web/src/lib/task.ts), from /api/tasks/:id.

const CARD = {
  "What changes": "A stale check is skipped and its task goes back to build with a note.",
  Risk: "Low. Undo is one revert.",
  Recommendation: "Approve: it stops one stale check from freezing every review.\nMore reasons here.",
  "Your conditions": "None set on this task.",
};

function view(over: Partial<TaskView["task"]> = {}, rest: Partial<TaskView> = {}): TaskView {
  return {
    task: { id: 21, brief: "Found while working on task 12: stale checks freeze reviews. Long detail.", station: "plan", state: "awaiting_approval", feedback: null, ...over },
    found_in: { id: 12, brief: "The review station", state: "done" },
    follow_ups: [],
    gate: {
      card: { station: "plan", by: "planner-a", sections: CARD, work: [] },
      checks: [
        { name: "plan-shape", type: "command", status: "passed", score: null },
        { name: "review", type: "judge", status: "passed", score: 5 },
      ],
      all_checks_passed: true,
      size: null,
    },
    attempts: [
      {
        id: 1,
        n: 1,
        station: "plan",
        status: "passed",
        agent_name: "planner-a",
        measured_usd: 0.42,
        outputs: { plan: { file: "tasks/21/plan.md", text: "# Plan\nDo the thing." } },
        checks: [{ name: "review", type: "judge", status: "passed", score: 5, output: "fine" }],
      },
    ],
    approvals: [],
    ...rest,
  };
}

const html = (v: TaskView) => renderToStaticMarkup(createElement(TaskBody, { view: v }));

const c = (name: string, status: string, score: number | null = null): ViewCheck => ({ name, status, score });

describe("web task model", () => {
  it("a task at a gate: the recommendation is the headline, three facts in order, approve command, NEEDS YOU", () => {
    const m = taskModel(view());
    expect(m.tag).toBe("NEEDS YOU");
    expect(m.meta).toBe("#21 · plan");
    expect(m.headline).toBe("Approve: it stops one stale check from freezing every review.");
    expect(m.facts.map((f) => f.k)).toEqual(["What changes", "Risk", "Checks"]);
    expect(m.facts[1]!.v).toBe("Low. Undo is one revert.");
    expect(m.facts[2]!.v).toBe("All passed");
    expect(m.command).toBe("approve task 21");
  });

  it("Impact comes first: three rows when labelled, one row as text, nothing on an old card", () => {
    const impact = { for_you: "Stale checks no longer freeze reviews.", code: "One engine function.", other: "none" };
    const labelled = view({}, { gate: { ...view().gate, card: { station: "plan", by: "planner-a", sections: { ...CARD, Impact: "- For you: ...\n- Code: ...\n- Other: none" }, impact, work: [] } } });
    expect(taskModel(labelled).facts.map((f) => f.k)).toEqual(["For you", "Code", "Other", "What changes", "Risk", "Checks"]);
    expect(taskModel(labelled).facts[0]!.v).toBe("Stale checks no longer freeze reviews.");

    const free = view({}, { gate: { ...view().gate, card: { station: "plan", by: "planner-a", sections: { ...CARD, Impact: "Everyone sees fewer frozen reviews." }, impact: null, work: [] } } });
    expect(taskModel(free).facts.slice(0, 2)).toEqual([
      { k: "Impact", v: "Everyone sees fewer frozen reviews." },
      { k: "What changes", v: CARD["What changes"] },
    ]);

    // An old card (no Impact): no Impact row and no "not written" warning for it.
    const old = taskModel(view());
    expect(old.facts.map((f) => f.k)).toEqual(["What changes", "Risk", "Checks"]);
    expect(old.facts.some((f) => f.v === "Not written by the agent.")).toBe(false);

    // On the page Impact comes before What changes and is not repeated in the decision card part.
    const out = html(labelled);
    expect(out.indexOf("For you")).toBeLessThan(out.indexOf("What changes"));
    expect(out.match(/Stale checks no longer freeze reviews\./g)).toHaveLength(1);
  });

  it("a task at a gate without a card (a human gate before any agent) shows the brief to approve", () => {
    const v = view();
    v.gate.card = null;
    v.gate.checks = [];
    v.attempts = [];
    const m = taskModel(v);
    expect(m.headline).toBe("Approve the plan: Stale checks freeze reviews");
    expect(m.facts).toEqual([
      { k: "Brief", v: v.task.brief },
      { k: "Checks", v: "none" },
    ]);
    expect(m.command).toBe("approve task 21");
  });

  it("a card that carries the work (a post) shows it under the facts, and a missing section says so", () => {
    const v = view();
    v.gate.card = { station: "draft", by: "writer-1", sections: { Recommendation: "Approve." }, work: [{ name: "text", text: "The post itself.\n" }] };
    const m = taskModel(v);
    expect(m.work).toEqual([{ k: "text", v: "The post itself." }]);
    expect(m.facts[0]!.v).toBe("Not written by the agent.");
    expect(html(v)).toContain("The post itself.");
  });

  it("a blocked task: the feedback in the headline and the unblock command", () => {
    const m = taskModel(view({ state: "blocked", station: "build", feedback: "max attempts: tests failed\nlog..." }));
    expect(m.tag).toBe("NEEDS YOU");
    expect(m.headline).toBe("Blocked: max attempts: tests failed");
    expect(m.command).toBe("unblock task 21");
  });

  it("a working task: no tag, no command, the state in words", () => {
    const v = view({ state: "working", station: "build" });
    v.attempts.push({ id: 2, n: 1, station: "build", status: "working", agent_name: "builder-a", checks: [] });
    const m = taskModel(v);
    expect(m.tag).toBeNull();
    expect(m.command).toBeNull();
    expect(m.headline).toBe("Stale checks freeze reviews");
    expect(m.facts).toEqual([
      { k: "Station", v: "build" },
      { k: "State", v: "building · builder-a" },
      { k: "Checks", v: "none" },
    ]);
  });

  it("summarizes checks: all passed, running, failed with a score, skipped and none", () => {
    expect(checksSummary([c("ci", "passed"), c("review", "passed", 5)])).toBe("All passed");
    expect(checksSummary([c("diff", "passed"), c("typecheck", "passed"), c("ci", "pending")])).toBe("2 of 3 passed · ci running");
    expect(checksSummary([c("diff", "passed"), c("review", "claimed")])).toBe("1 of 2 passed · review running");
    expect(checksSummary([c("tests", "passed"), c("review", "failed", 3)])).toBe("review failed (score 3)");
    expect(checksSummary([c("tests", "passed"), c("lint", "skipped")])).toBe("1 of 2 passed · lint skipped");
    expect(checksSummary([])).toBe("none");
  });

  it("a task still checking reads the latest attempt: running, not failed", () => {
    const v = view({ state: "checking", station: "test" });
    v.attempts.push({ id: 3, n: 1, station: "test", status: "checking", agent_name: "tester-a", checks: [c("diff", "passed"), c("ci", "pending")] });
    expect(taskModel(v).facts[2]!.v).toBe("1 of 2 passed · ci running");
  });

  it("clips long text, groups repeated lines and keeps the last 12 lines of a log", () => {
    expect(clip("short").more).toBe(false);
    expect(clip("a\nb\nc\nd\ne\nf").short).toBe("a\nb\nc\nd");
    expect(groupRepeats(["warn: x", "warn: x", "warn: x", "ok"])).toEqual(["warn: x ×3", "ok"]);
    const log = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const t = logTail(log);
    expect(t.lines).toHaveLength(12);
    expect(t.lines[0]).toBe("line 29");
    expect(t.hidden).toBe(28);
  });
});

describe("web task page", () => {
  it("renders the decision first: tag, headline, facts, the copy command and the agent line", () => {
    const out = html(view());
    expect(out).toContain("NEEDS YOU");
    expect(out).toContain("Approve: it stops one stale check from freezing every review.");
    expect(out.indexOf("What changes")).toBeLessThan(out.indexOf("Risk"));
    expect(out.indexOf("Risk")).toBeLessThan(out.indexOf("All passed"));
    expect(out).toContain("<code>approve task 21</code>");
    expect(out).toContain(">COPY</button>");
    expect(out).toContain("Say it to your agent.");
    expect(out).toContain("Plan, brief and history");
    // Closed by default: the plan and the attempts are not on the page until opened.
    expect(out).not.toContain("Do the thing.");
    expect(out).not.toContain("planner-a · passed");
  });

  it("shows the task's own title: in the model, beside the headline at a gate, and on linked tasks", () => {
    const v = view({ title: "Skip stale checks" }, { found_in: { id: 12, brief: "The review station", title: "Review station", state: "done" } });
    const m = taskModel(v);
    expect(m.title).toBe("Skip stale checks");
    const out = html(v);
    expect(out).toContain('<span class="meta task-title">Skip stale checks</span>');
    // An old task without a title falls back to the brief's first line.
    expect(taskModel(view()).title).toBe("Stale checks freeze reviews");
    // A working task's headline is the title: it is not repeated.
    expect(html(view({ title: "Skip stale checks", state: "working" }))).not.toContain("task-title");
  });

  it("has no form and no button that writes: only copy and open buttons", () => {
    const out = html(view());
    expect(out).not.toMatch(/<form|method=|formaction/i);
    const buttons = [...out.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[0]);
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b).toMatch(/COPY|aria-controls|aria-expanded/);
    expect(buttons.filter((b) => /COPY/.test(b))).toHaveLength(1);
  });

  it("a working task has no tag and no command bar", () => {
    const out = html(view({ state: "working", station: "build" }));
    expect(out).not.toContain("NEEDS YOU");
    expect(out).not.toContain('class="cmd"');
  });

  it("a long log is collapsed to its last 12 lines, and shows everything after show all", () => {
    const log = Array.from({ length: 200 }, (_, i) => `ci line ${i + 1}`).join("\n");
    const tail = renderToStaticMarkup(createElement(Log, { text: log }));
    expect(tail).toContain("ci line 200");
    expect(tail).toContain("ci line 189");
    expect(tail).not.toContain("ci line 188\n");
    expect(tail).toContain("show all (188 more lines)");
    const full = renderToStaticMarkup(createElement(Log, { text: log, initialFull: true }));
    expect(full).toContain("ci line 1\n");
    expect(full).toContain("show the last 12 lines");
  });

  it("a long description in a fact shows its first lines and a show all button", () => {
    const long = Array.from({ length: 10 }, (_, i) => `- change ${i + 1}`).join("\n");
    const v = view();
    v.gate.card!.sections = { ...CARD, "What changes": long };
    const out = html(v);
    expect(out).toContain("- change 4");
    expect(out).not.toContain("- change 5");
    expect(out).toContain("show all");
  });
});
