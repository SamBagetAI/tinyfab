// The factory floor of the home page (design mock v3), as a pure model: /api/board, the done count
// from /api/factory and the optional /api/metrics in, one column per station plus "shipped" out.
// No DOM, no fetch, so it is tested on its own (test/web-floor.test.ts). It shows only what the
// store recorded: no made-up activity.
import type { Board, BoardTask } from "@/lib/board";

/** Crates drawn per station, oldest first. Beyond that, one "+N" crate. */
export const MAX_CRATES = 3;

/**
 * - working: an agent holds a claim there, or checks run on a task there.
 * - needs: a task there waits for the human (approval, or blocked).
 * - idle: only queued tasks: the ant stands with its tool, still.
 * - asleep: nothing there: the ant sleeps on a crate.
 */
export type AntState = "working" | "needs" | "idle" | "asleep";

/** The tool an ant holds, by role. Any other role holds none. */
export type Tool = "clipboard" | "hammer" | "checklist" | "magnifier" | "none";
export const TOOLS: Record<string, Tool> = { planner: "clipboard", builder: "hammer", tester: "checklist", reviewer: "magnifier" };

export interface Crate {
  id: number;
  state: string;
  brief: string;
}

export interface Column {
  id: string;
  /** "01 PLAN"; a human-only station is "04 YOUR DESK". */
  label: string;
  role: string | null;
  /** A station with no role: the human's own desk, drawn as a booth with a flag. */
  desk: boolean;
  tool: Tool;
  ant: AntState;
  crates: Crate[];
  /** Tasks beyond MAX_CRATES. */
  more: number;
  /** Agents holding a claim here, by name. */
  agents: string[];
  /** Tasks that wait for the human here. */
  waiting: number;
  /** Attempts that passed here today (task 20), only when /api/metrics has them and never at a desk. */
  passedToday: number | null;
}

export interface FloorModel {
  columns: Column[];
  /** The "shipped" column's label, numbered after the stations. */
  shippedLabel: string;
  shipped: number;
  /** Something is worked or checked: the belt moves. */
  moving: boolean;
  /** The column the phone shows: the first that needs you, else the busiest, else the first. */
  focus: number;
  /** One line for screen readers: "1 waits for you at plan, 2 in build, 13 shipped". */
  summary: string;
}

export interface Metrics {
  stations?: { id: string; passed_today?: number }[];
}

const two = (n: number) => String(n).padStart(2, "0");
const OPEN = new Set(["done", "cancelled"]);
const NEEDS = new Set(["awaiting_approval", "blocked"]);

/** Oldest first: by the time the task reached its station, then by id. */
function oldestFirst(a: BoardTask, b: BoardTask): number {
  const ta = a.entered_at ?? a.updated_at ?? "";
  const tb = b.entered_at ?? b.updated_at ?? "";
  return ta === tb ? a.id - b.id : ta < tb ? -1 : 1;
}

export function floorModel(board: Board | null | undefined, shipped = 0, metrics?: Metrics | null, max = MAX_CRATES): FloorModel {
  const tasks = board?.tasks ?? [];
  const passed = new Map((metrics?.stations ?? []).map((s) => [s.id, s.passed_today ?? 0]));
  const columns: Column[] = (board?.stations ?? []).map((s, i) => {
    const here = tasks.filter((t) => t.station === s.id && !OPEN.has(t.state)).sort(oldestFirst);
    const desk = !s.role;
    const waiting = here.filter((t) => NEEDS.has(t.state)).length;
    const busy = here.filter((t) => t.state === "working" || t.state === "checking");
    const ant: AntState = waiting ? "needs" : busy.length ? "working" : here.length ? "idle" : "asleep";
    return {
      id: s.id,
      label: `${two(i + 1)} ${desk ? "YOUR DESK" : s.id.toUpperCase()}`,
      role: s.role ?? null,
      desk,
      tool: desk ? "none" : (TOOLS[s.role ?? ""] ?? "none"),
      ant,
      crates: here.slice(0, max).map((t) => ({ id: t.id, state: t.state, brief: t.brief ?? "" })),
      more: Math.max(0, here.length - max),
      agents: [...new Set(busy.map((t) => t.agent_name).filter((n): n is string => !!n))],
      waiting,
      // A desk records approvals, not attempts, so it has no pass count to show.
      passedToday: metrics && !desk ? (passed.get(s.id) ?? 0) : null,
    };
  });
  const count = (c: Column) => c.crates.length + c.more;
  const needIdx = columns.findIndex((c) => c.ant === "needs");
  let busiest = 0;
  columns.forEach((c, i) => {
    if (count(c) > count(columns[busiest]!)) busiest = i;
  });
  const parts = columns.flatMap((c) => {
    const n = count(c);
    if (!n) return [];
    const at = c.desk ? `at ${c.id}` : `in ${c.id}`;
    return c.waiting ? [`${c.waiting} wait${c.waiting === 1 ? "s" : ""} for you at ${c.id}`, ...(n > c.waiting ? [`${n - c.waiting} ${at}`] : [])] : [`${n} ${at}`];
  });
  return {
    columns,
    shippedLabel: `${two(columns.length + 1)} SHIPPED`,
    shipped,
    moving: tasks.some((t) => t.state === "working" || t.state === "checking"),
    focus: needIdx >= 0 ? needIdx : busiest,
    summary: [...(parts.length ? parts : ["Nothing on the line"]), `${shipped} shipped`].join(", "),
  };
}

/** The phone label of a column: "PLAN · YOU" when it needs you, "BUILD · builder-n" while worked. */
export function phoneLabel(c: Column): string {
  const name = c.desk ? "YOUR DESK" : c.id.toUpperCase();
  if (c.ant === "needs") return `${name} · YOU`;
  if (c.ant === "working" && c.agents.length) return `${name} · ${c.agents[0]}`;
  return name;
}
