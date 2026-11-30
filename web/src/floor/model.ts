// The factory floor of the home page (design mock v3), as a pure model: /api/board, the done count
// from /api/factory and the optional /api/metrics in, one column per agent station, then one
// YOUR DESK, then "shipped" out. No DOM, no fetch, so it is tested on its own
// (test/web-floor.test.ts). It shows only what the store recorded: no made-up activity.
import { taskTitle, type Board, type BoardTask } from "@/lib/board";

/** Crates drawn per column, oldest first. Beyond that, one "+N" crate. */
export const MAX_CRATES = 3;

/**
 * - working: an agent holds a claim there, or checks run on a task there.
 * - needs: at your desk, a task waits for you.
 * - idle: only queued tasks: the ant stands with its tool, still.
 * - asleep: nothing there: the ant sleeps on a crate.
 */
export type AntState = "working" | "needs" | "idle" | "asleep";

/** The tool an ant holds, by role. Any other role holds a wrench. */
export type Tool = "clipboard" | "wrench" | "checklist" | "magnifier" | "pen" | "none";
export const TOOLS: Record<string, Tool> = { planner: "clipboard", builder: "wrench", tester: "checklist", reviewer: "magnifier", writer: "pen" };

export interface Crate {
  id: number;
  state: string;
  brief: string;
  /** What the crate says it is: the task's title, or the brief's first line on old tasks. */
  title: string;
  /** The station the task is at: at your desk, crates come from every gate. */
  station: string;
}

export interface Column {
  /** The station id, or "desk". */
  id: string;
  /** "01 PLAN", "04 YOUR DESK". */
  label: string;
  role: string | null;
  /** The one desk of the human: every task that waits for you sits here. */
  desk: boolean;
  tool: Tool;
  ant: AntState;
  crates: Crate[];
  /** Tasks beyond MAX_CRATES. */
  more: number;
  /** Agents holding a claim here, by name. */
  agents: string[];
  /** Tasks that wait for you (the desk only). */
  waiting: number;
  /** Attempts that passed here today (task 20), only when /api/metrics has them and never at the desk. */
  passedToday: number | null;
}

export interface FloorModel {
  columns: Column[];
  /** The "shipped" column's label, numbered after the desk. */
  shippedLabel: string;
  shipped: number;
  /** Something is worked or checked: the belt moves. */
  moving: boolean;
  /** One line for screen readers: "1 waits for you, 2 in build, 13 shipped". */
  summary: string;
}

export interface Metrics {
  stations?: { id: string; passed_today?: number }[];
}

export const DESK = "desk";
const two = (n: number) => String(n).padStart(2, "0");
const OPEN = new Set(["done", "cancelled"]);
const NEEDS = new Set(["awaiting_approval", "blocked"]);

/** Oldest first: by the time the task reached its station, then by id. */
function oldestFirst(a: BoardTask, b: BoardTask): number {
  const ta = a.entered_at ?? a.updated_at ?? "";
  const tb = b.entered_at ?? b.updated_at ?? "";
  return ta === tb ? a.id - b.id : ta < tb ? -1 : 1;
}

const crate = (t: BoardTask): Crate => ({ id: t.id, state: t.state, brief: t.brief ?? "", title: taskTitle({ title: t.title, brief: t.brief ?? "" }).title, station: t.station });

export function floorModel(board: Board | null | undefined, shipped = 0, metrics?: Metrics | null, max = MAX_CRATES): FloorModel {
  const stations = board?.stations ?? [];
  const human = new Set(stations.filter((s) => !s.role).map((s) => s.id));
  const open = (board?.tasks ?? []).filter((t) => !OPEN.has(t.state)).sort(oldestFirst);
  // A task waits for you when it needs your approval or an unblock, or sits at a station with no agent.
  const forYou = (t: BoardTask) => NEEDS.has(t.state) || human.has(t.station);
  const passed = new Map((metrics?.stations ?? []).map((s) => [s.id, s.passed_today ?? 0]));

  const agentStations = stations.filter((s) => s.role);
  const columns: Column[] = agentStations.map((s, i) => {
    const here = open.filter((t) => t.station === s.id && !forYou(t));
    const busy = here.filter((t) => t.state === "working" || t.state === "checking");
    return {
      id: s.id,
      label: `${two(i + 1)} ${s.id.toUpperCase()}`,
      role: s.role ?? null,
      desk: false,
      tool: TOOLS[s.role ?? ""] ?? "wrench",
      ant: busy.length ? "working" : here.length ? "idle" : "asleep",
      crates: here.slice(0, max).map(crate),
      more: Math.max(0, here.length - max),
      agents: [...new Set(busy.map((t) => t.agent_name).filter((n): n is string => !!n))],
      waiting: 0,
      passedToday: metrics ? (passed.get(s.id) ?? 0) : null,
    };
  });
  const mine = open.filter(forYou);
  columns.push({
    id: DESK,
    label: `${two(agentStations.length + 1)} YOUR DESK`,
    role: null,
    desk: true,
    tool: "none",
    ant: mine.length ? "needs" : "asleep",
    crates: mine.slice(0, max).map(crate),
    more: Math.max(0, mine.length - max),
    agents: [],
    waiting: mine.length,
    // The desk records approvals, not attempts, so it has no pass count to show.
    passedToday: null,
  });

  const parts = columns.flatMap((c) => {
    const n = c.crates.length + c.more;
    if (!n) return [];
    return c.desk ? [`${n} wait${n === 1 ? "s" : ""} for you`] : [`${n} in ${c.id}`];
  });
  return {
    columns,
    shippedLabel: `${two(columns.length + 1)} SHIPPED`,
    shipped,
    moving: open.some((t) => t.state === "working" || t.state === "checking"),
    summary: [...(parts.length ? parts : ["Nothing on the line"]), `${shipped} shipped`].join(", "),
  };
}
