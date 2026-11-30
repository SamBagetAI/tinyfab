// The task page (design mock v3, "A task waiting for you"), as a pure model: /api/tasks/:id in, the
// decision first out. No DOM, no fetch, so it is tested on its own (test/web-task.test.ts).
import { stateWords, taskTitle } from "./board";
import { usd } from "./format";
import type { Learning } from "./learnings";

export interface ViewCheck {
  name: string;
  type?: string;
  /** pending, claimed, running, passed, failed, skipped, cancelled */
  status: string;
  score?: number | null;
  output?: string | null;
  private_output?: string | null;
  run_by_name?: string | null;
  measured_usd?: number | null;
  measured_note?: string | null;
  station?: string;
}

export interface ViewAttempt {
  id: number;
  n: number;
  station: string;
  status: string;
  agent_name?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
  cost_usd?: number | null;
  measured_usd?: number | null;
  measured_note?: string | null;
  outputs?: Record<string, { file: string; text: string }> | null;
  evidence?: { kind: string; value: string; note?: string }[] | null;
  checks?: ViewCheck[];
}

export interface TaskView {
  task: { id: number; brief: string; title?: string | null; station: string; state: string; feedback?: string | null; updated_at?: string; agent_name?: string | null };
  found_in: { id: number; brief: string; title?: string | null; state: string } | null;
  follow_ups: { id: number; brief: string; title?: string | null; station: string; state: string }[];
  gate: {
    card: {
      station: string;
      by: string | null;
      sections: Record<string, string>;
      /** The three labelled Impact lines, or null (free text or an old card without Impact). */
      impact?: { for_you: string; code: string; other: string } | null;
      work: { name: string; text: string }[];
    } | null;
    checks: ViewCheck[];
    all_checks_passed: boolean;
    size: { files: number; added: number; removed: number } | null;
    your_notes?: unknown;
  };
  attempts: ViewAttempt[];
  approvals: { id?: number; station: string; decision: string; note?: string | null; at: string }[];
  /** Learnings this task gave the reason for (a reject note, a failed review). */
  learnings?: Learning[];
}

export interface Fact {
  k: string;
  v: string;
}

export interface TaskModel {
  id: number;
  title: string;
  /** "NEEDS YOU" when the next move is the human's, else null (no yellow). */
  tag: string | null;
  /** "#21 · plan" */
  meta: string;
  headline: string;
  facts: Fact[];
  /** The work itself when the card carries it (a post, a verdict), shown under the facts. */
  work: Fact[];
  /** The one command to say to your agent, or null when there is nothing to decide. */
  command: string | null;
  hint: string | null;
}

const RUNNING = new Set(["pending", "claimed", "running"]);

const list = (names: string[]) => names.join(", ");

/**
 * The checks in one line: "All passed", "2 of 3 passed · ci running", "review failed (score 3)",
 * "2 of 3 passed · lint skipped" or "none". Skipped and cancelled checks are named, never counted as passed.
 */
export function checksSummary(checks: ViewCheck[]): string {
  if (checks.length === 0) return "none";
  const passed = checks.filter((c) => c.status === "passed");
  const failed = checks.filter((c) => c.status === "failed");
  const running = checks.filter((c) => RUNNING.has(c.status));
  const skipped = checks.filter((c) => c.status === "skipped");
  const cancelled = checks.filter((c) => c.status === "cancelled");
  const tail = [
    running.length ? `${list(running.map((c) => c.name))} running` : "",
    skipped.length ? `${list(skipped.map((c) => c.name))} skipped` : "",
    cancelled.length ? `${list(cancelled.map((c) => c.name))} cancelled` : "",
  ].filter(Boolean);
  if (failed.length) {
    const f = failed.map((c) => `${c.name} failed${c.score != null ? ` (score ${c.score})` : ""}`);
    return [list(f), ...tail].join(" · ");
  }
  if (passed.length === checks.length) return "All passed";
  return [`${passed.length} of ${checks.length} passed`, ...tail].join(" · ");
}

/** The checks the decision reads: the gate's for a task at a gate, else those of the latest attempt. */
export function currentChecks(view: TaskView): ViewCheck[] {
  if (view.task.state === "awaiting_approval" && view.gate.checks.length) return view.gate.checks;
  const last = view.attempts[view.attempts.length - 1];
  return last?.checks ?? [];
}

const firstLine = (text: string | null | undefined) =>
  String(text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) ?? "";

/** Light markdown cleanup for a one-line headline: no "#", "-", "**" or backticks. */
const plain = (line: string) => line.replace(/^#+\s*|^[-*]\s+/, "").replace(/\*\*|`/g, "").trim();

const MISSING = "Not written by the agent.";

/**
 * The Impact section as the first facts: three rows when its lines are labelled, else one row with
 * the text. An old card without Impact gives no rows and no warning.
 */
export function impactFacts(card: NonNullable<TaskView["gate"]["card"]>): Fact[] {
  if (card.impact) return [
    { k: "For you", v: card.impact.for_you },
    { k: "Code", v: card.impact.code },
    { k: "Other", v: card.impact.other },
  ];
  const text = card.sections.Impact?.trim();
  return text ? [{ k: "Impact", v: text }] : [];
}

export function taskModel(view: TaskView): TaskModel {
  const { task, gate } = view;
  const { title } = taskTitle(task);
  const sections = gate.card?.sections ?? {};
  const checks = currentChecks(view);
  let summary = checksSummary(checks);
  if (gate.size && task.state === "awaiting_approval") summary += ` · ${gate.size.files} file${gate.size.files === 1 ? "" : "s"}, +${gate.size.added} / -${gate.size.removed}`;
  const meta = `#${task.id} · ${task.station}`;

  if (task.state === "awaiting_approval") {
    const rec = plain(firstLine(sections.Recommendation));
    return {
      id: task.id,
      title,
      tag: "NEEDS YOU",
      meta,
      headline: rec || `Approve the ${task.station}: ${title}`,
      facts: gate.card
        ? [
            ...impactFacts(gate.card),
            { k: "What changes", v: sections["What changes"]?.trim() || MISSING },
            { k: "Risk", v: sections.Risk?.trim() || MISSING },
            { k: "Checks", v: summary },
          ]
        : // No card (a human gate before any agent ran): the brief is what you approve.
          [
            { k: "Brief", v: task.brief.trim() },
            { k: "Checks", v: summary },
          ],
      // Short text outputs next to the card (the post, the verdict): you approve the work, not a summary of it.
      work: (gate.card?.work ?? []).map((w) => ({ k: w.name, v: w.text.trim() })),
      command: `approve task ${task.id}`,
      hint: `Say it to your agent. To send it back: "reject task ${task.id}: why".`,
    };
  }
  if (task.state === "blocked") {
    const why = plain(firstLine(task.feedback));
    return {
      id: task.id,
      title,
      tag: "NEEDS YOU",
      meta,
      headline: `Blocked: ${why || title}`,
      facts: [
        { k: "Task", v: title },
        { k: "Station", v: task.station },
        { k: "Checks", v: summary },
      ],
      work: [],
      command: `unblock task ${task.id}`,
      hint: "Say it to your agent once the cause is fixed.",
    };
  }
  const words = stateWords({ station: task.station, state: task.state, agent_name: lastAgent(view) });
  return {
    id: task.id,
    title,
    tag: null,
    meta,
    headline: title,
    facts: [
      { k: "Station", v: task.station },
      { k: "State", v: task.state === "done" ? "shipped" : `${words.state}${words.who ? ` · ${words.who}` : ""}` },
      { k: "Checks", v: summary },
    ],
    work: [],
    command: null,
    hint: null,
  };
}

function lastAgent(view: TaskView): string | null {
  const last = view.attempts[view.attempts.length - 1];
  return view.task.state === "working" && last?.status === "working" ? (last.agent_name ?? null) : null;
}

// ---------- long text ----------

/** A long text as its first lines plus the rest, so the page shows a short version first. */
export function clip(text: string, maxLines = 4, maxChars = 360): { short: string; more: boolean } {
  const lines = text.split("\n");
  let short = lines.slice(0, maxLines).join("\n");
  if (short.length > maxChars) short = short.slice(0, maxChars).replace(/\s+\S*$/, "") + "…";
  return { short, more: short.length < text.length };
}

/** Lines in a row with the same text become one line ending in "×N". */
export function groupRepeats(lines: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j++;
    out.push(j - i > 1 ? `${lines[i]} ×${j - i}` : lines[i]!);
    i = j;
  }
  return out;
}

/** A log for a collapsed block: repeats grouped, then the last `n` lines and how many are hidden. */
export function logTail(text: string, n = 12): { lines: string[]; hidden: number; all: string[] } {
  const all = groupRepeats(text.replace(/\s+$/, "").split("\n"));
  const lines = all.slice(-n);
  return { lines, hidden: all.length - lines.length, all };
}

// ---------- history ----------


export function attemptCost(a: Pick<ViewAttempt, "measured_usd" | "cost_usd" | "measured_note">): string {
  const parts: string[] = [];
  if (a.measured_usd != null) parts.push(`${usd(a.measured_usd)} measured`);
  if (a.cost_usd != null) parts.push(`${usd(a.cost_usd)} reported`);
  return parts.length ? parts.join(", ") : "cost not reported";
}

/** One line per attempt: "build · attempt 2 · builder-a · passed · $0.40 measured". */
export function attemptLine(a: ViewAttempt): string {
  return [a.station, `attempt ${a.n}`, a.agent_name ?? "agent", a.status, attemptCost(a)].join(" · ");
}

/** The latest plan output, if any attempt wrote one. */
export function latestPlan(view: TaskView): string | null {
  for (let i = view.attempts.length - 1; i >= 0; i--) {
    const p = view.attempts[i]!.outputs?.plan?.text;
    if (p) return p;
  }
  return null;
}

/** One-line summary of a part of the history, shown on its closed row. */
export function countLabel(n: number, one: string, many = `${one}s`): string {
  return n === 0 ? `no ${many}` : `${n} ${n === 1 ? one : many}`;
}
