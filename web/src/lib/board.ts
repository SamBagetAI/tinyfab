// The page models of the line, pure: /api/board (and the done count from /api/factory) in,
// the column board (columnsModel) and the status list (listModel) out. No DOM, no fetch, so they
// are tested on their own (test/web-board.test.ts).

export type TaskState = "queued" | "working" | "checking" | "awaiting_approval" | "blocked" | "done" | "cancelled";

export interface BoardStation {
  id: string;
  role: string | null;
  gate?: string | null;
  description?: string | null;
}

export interface BoardTask {
  id: number;
  brief: string;
  /** The short plain title, or null on old tasks (the brief's first line is shown instead). */
  title?: string | null;
  station: string;
  state: TaskState | string;
  agent_name?: string | null;
  updated_at?: string;
  entered_at?: string | null;
  /** The latest progress note of the current attempt and when it came (working tasks). */
  progress_note?: string | null;
  progress_at?: string | null;
}

export interface Board {
  stations: BoardStation[];
  tasks: BoardTask[];
}

/** One cell of the track: a station in factory order, or the last "shipped" cell. */
export interface Cell {
  label: string;
  /** past: filled; ahead: faint; here: the tall current cell. */
  at: "past" | "here" | "ahead";
  /** How the current cell is drawn: filled (working), outline (queued), needs (yellow). */
  tone?: "filled" | "outline" | "needs";
}

export type Marker = "needs" | "working" | "waiting";

export interface Row {
  id: number;
  title: string;
  brief: string;
  /** The task this one was found in or split from, when the brief says so. */
  from: number | null;
  marker: Marker;
  track: Cell[];
  /** The status in words, for the desktop row: "building", "approve the plan". */
  state: string;
  /** The agent holding the task, shown after the state in a lighter ink. */
  who: string | null;
  /** What the agent last said it is doing, and when; working rows only. */
  note: string | null;
  noteAt: string | null;
  /** One word, for the phone row. */
  short: string;
}

export interface Group {
  key: Marker;
  label: string;
  rows: Row[];
}

export interface ListModel {
  groups: Group[];
  shipped: { count: number; recent: { id: number; title: string; brief: string }[] };
}

export const SHIPPED = "shipped";

const PREFIX = /^\s*(?:found while working on task|split from task)\s+#?(\d+)\s*:\s*/i;

/**
 * A short title from a brief: the "Found while working on task N:" or "Split from task N:" prefix
 * removed, then the first line and its first sentence, without the closing period, capitalized.
 */
export function cleanTitle(brief: string): { title: string; from: number | null } {
  const m = PREFIX.exec(brief ?? "");
  const rest = m ? brief.slice(m[0].length) : (brief ?? "");
  const line = rest.trim().split("\n")[0] ?? "";
  const sentence = line.split(/(?<=[.!?])\s+/)[0] ?? "";
  const bare = sentence.replace(/[.]+$/, "").trim();
  const title = bare.charAt(0).toUpperCase() + bare.slice(1);
  return { title: title || `Task`, from: m ? Number(m[1]) : null };
}

/**
 * The title a reader sees: the task's own title when it has one, else the brief's first line
 * (cleanTitle). `from` always comes from the brief's "Found while working on task N:" prefix.
 */
export function taskTitle(task: { title?: string | null; brief: string }): { title: string; from: number | null } {
  const fallback = cleanTitle(task.brief);
  const own = (task.title ?? "").trim();
  return own ? { title: own, from: fallback.from } : fallback;
}

const VERB: Record<string, string> = {
  plan: "planning",
  build: "building",
  test: "testing",
  draft: "drafting",
  review: "reviewing",
};

/** The track: one cell per station in factory order, then "shipped". */
export function trackFor(task: Pick<BoardTask, "station" | "state">, stations: BoardStation[]): Cell[] {
  const labels = [...stations.map((s) => s.id), SHIPPED];
  if (task.state === "done") return labels.map((label, i) => ({ label, at: i < labels.length - 1 ? "past" : "here", tone: i < labels.length - 1 ? undefined : "filled" }));
  const here = Math.max(0, stations.findIndex((s) => s.id === task.station));
  const tone: Cell["tone"] =
    task.state === "awaiting_approval" || task.state === "blocked" ? "needs" : task.state === "queued" ? "outline" : "filled";
  return labels.map((label, i) => (i < here ? { label, at: "past" } : i === here ? { label, at: "here", tone } : { label, at: "ahead" }));
}

function markerOf(state: string): Marker | null {
  if (state === "awaiting_approval" || state === "blocked") return "needs";
  if (state === "working" || state === "checking") return "working";
  if (state === "queued") return "waiting";
  return null;
}

/** The status in words, long and short. */
export function stateWords(task: Pick<BoardTask, "station" | "state" | "agent_name">): { state: string; who: string | null; short: string } {
  switch (task.state) {
    case "awaiting_approval":
      // "approve the plan"; a station already named "approve" just says "approve".
      return { state: task.station === "approve" ? "approve" : `approve the ${task.station}`, who: null, short: "approve" };
    case "blocked":
      return { state: "unblock", who: null, short: "unblock" };
    case "working":
      return { state: VERB[task.station] ?? task.station, who: task.agent_name ?? null, short: task.station };
    case "checking":
      return { state: "checking", who: null, short: "checking" };
    case "queued":
      return { state: `queued for ${task.station}`, who: null, short: "queued" };
    default:
      return { state: String(task.state), who: null, short: String(task.state) };
  }
}

/** How long ago, short: "12s ago", "4m ago", "2h ago", "3d ago". A time in the future reads "0s ago". */
export function ago(at: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  if (!Number.isFinite(s)) return "";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const GROUPS: { key: Marker; label: string }[] = [
  { key: "needs", label: "Needs you" },
  { key: "working", label: "Working" },
  { key: "waiting", label: "Waiting for an agent" },
];

/**
 * The list: Needs you, Working, Waiting for an agent (empty groups left out), in the board's order.
 * Done tasks become one "N shipped" line; `doneCount` is the store's count (the board only returns
 * the latest done tasks). Cancelled tasks are hidden.
 */
export function listModel(board: Board, doneCount?: number, recentShipped = 5): ListModel {
  const stations = board.stations ?? [];
  const tasks = board.tasks ?? [];
  const rows: Row[] = [];
  for (const t of tasks) {
    const marker = markerOf(t.state);
    if (!marker) continue;
    const { title, from } = taskTitle(t);
    const note = t.state === "working" && t.progress_note ? t.progress_note : null;
    const noteAt = note ? (t.progress_at ?? null) : null;
    rows.push({ id: t.id, title, brief: t.brief, from, marker, track: trackFor(t, stations), ...stateWords(t), note, noteAt });
  }
  const groups = GROUPS.map((g) => ({ ...g, rows: rows.filter((r) => r.marker === g.key) })).filter((g) => g.rows.length > 0);
  const done = tasks
    .filter((t) => t.state === "done")
    .sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")) || b.id - a.id);
  return {
    groups,
    shipped: {
      count: Math.max(doneCount ?? 0, done.length),
      recent: done.slice(0, recentShipped).map((t) => ({ id: t.id, title: taskTitle(t).title, brief: t.brief })),
    },
  };
}

/** The store's done count, summed over the stations of /api/factory. */
export function doneCountOf(factory: { stations?: { counts?: Record<string, number> }[] } | null | undefined): number | undefined {
  if (!factory?.stations) return undefined;
  return factory.stations.reduce((n, s) => n + (s.counts?.done ?? 0), 0);
}

// ---------- the column board (Home) ----------

/** One card on the board: a task at its station. */
export interface Card {
  id: number;
  title: string;
  brief: string;
  from: number | null;
  marker: Marker;
  /** The status in words ("building", "approve the plan") and the agent holding it. */
  state: string;
  who: string | null;
  /** When the task entered this station, for "4m at this station". */
  since: string | null;
  /** What the agent last said it is doing, and when; working cards only. */
  note: string | null;
  noteAt: string | null;
  /** The first line of the decision card's Recommendation; cards that need you only. */
  recommendation: string | null;
}

export interface Column {
  /** The station id, or SHIPPED for the last column. */
  id: string;
  /** "Your desk" for a station only a person works, else the station id. */
  title: string;
  role: string | null;
  /** A station only a person works (a human gate with no agent role). */
  desk: boolean;
  /** Tasks in the column; for Shipped, the store's done count. */
  count: number;
  cards: Card[];
}

export const DESK_TITLE = "Your desk";

const ORDER: Record<Marker, number> = { needs: 0, working: 1, waiting: 2 };

/**
 * The board: one column per station in factory order, then Shipped (the latest done tasks).
 * In a column, cards that need you come first, then working, then waiting, each in the board's order.
 * Cancelled tasks and tasks at a station the factory no longer has are left out.
 */
/**
 * The column a phone opens the board on: the first one with a card that needs you, else the first
 * station with work in it, else the first column. A phone shows one column per screen.
 */
export function startColumn(columns: Column[]): number {
  const needs = columns.findIndex((c) => c.cards.some((card) => card.marker === "needs"));
  if (needs >= 0) return needs;
  const busy = columns.findIndex((c) => c.id !== SHIPPED && c.count > 0);
  return busy >= 0 ? busy : 0;
}

export function columnsModel(board: Board, doneCount?: number, recentShipped = 5): Column[] {
  const stations = board.stations ?? [];
  const tasks = (board.tasks ?? []) as (BoardTask & { recommendation?: string | null })[];
  const columns: Column[] = stations.map((s) => {
    const desk = s.gate === "human" && !s.role;
    const cards: Card[] = [];
    for (const t of tasks) {
      if (t.station !== s.id) continue;
      const marker = markerOf(t.state);
      if (!marker) continue;
      const { title, from } = taskTitle(t);
      const { state, who } = stateWords(t);
      const note = t.state === "working" && t.progress_note ? t.progress_note : null;
      cards.push({
        id: t.id,
        title,
        brief: t.brief,
        from,
        marker,
        state,
        who,
        since: t.entered_at ?? null,
        note,
        noteAt: note ? (t.progress_at ?? null) : null,
        recommendation: marker === "needs" ? (t.recommendation ?? null) : null,
      });
    }
    cards.sort((a, b) => ORDER[a.marker] - ORDER[b.marker]); // stable: keeps the board's order inside a group
    return { id: s.id, title: desk ? DESK_TITLE : s.id, role: s.role ?? null, desk, count: cards.length, cards };
  });
  const list = listModel(board, doneCount, recentShipped);
  columns.push({
    id: SHIPPED,
    title: "Shipped",
    role: null,
    desk: false,
    count: list.shipped.count,
    cards: list.shipped.recent.map((r) => ({
      id: r.id,
      title: r.title,
      brief: r.brief,
      from: null,
      marker: "waiting" as const,
      state: "shipped",
      who: null,
      since: null,
      note: null,
      noteAt: null,
      recommendation: null,
    })),
  });
  return columns;
}
