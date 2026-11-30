// Learnings: a reason given once (a human reject note, a failed judge comment) becomes a proposed
// one-line lesson for the station that did the work. Only a person accepts one, and accepting appends
// it to `learnings/<station>.md` in the factory folder, which later claims at that station receive
// with their guides. The engine owns the records and events; this file holds the text and file helpers.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Longest proposed learning, in characters. */
export const LEARNING_MAX = 160;
/** Longest learning a person may write when accepting, in characters. */
export const LEARNING_EDIT_MAX = 300;

export type LearningState = "proposed" | "accepted" | "dropped";
export type LearningSource = "reject" | "judge";

export interface LearningRow {
  id: number;
  station: string;
  text: string;
  state: LearningState;
  source: LearningSource;
  /** The task whose reject or failed review first gave this reason. */
  task_id: number;
  /** How many times the same reason came back while the proposal was open. */
  seen: number;
  /** Every task that gave this reason, first one first. */
  task_ids: number[];
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  note: string | null;
}

/** The file of a station's accepted learnings, relative to the factory folder. */
export function learningsFile(station: string): string {
  return `learnings/${station}.md`;
}

/**
 * A verdict or a score at the start of a line ("Fail.", "Not yet:", "Close.", "Score: 2/5", "3/5 -"),
 * with what follows it. Reviews often open this way; the verdict says nothing about what to fix.
 * A word must end with punctuation or the line, so "No source for the number" keeps its "No".
 */
const VERDICT =
  /^(?:verdict\s*:\s*)?(?:fail(?:ed|s|ing)?|pass(?:ed|es)?|not yet|not quite|close|almost|nope|no|rejected?|needs work|score\s*:?\s*\d+(?:\.\d+)?(?:\s*\/\s*\d+)?|\d+(?:\.\d+)?\s*\/\s*\d+)(?:\s*\([^)]*\))?\s*(?:[.:;,!-]+|$)\s*/i;

/** A line without its leading verdicts and scores; empty when the line was only a verdict. */
function withoutVerdict(line: string): string {
  let rest = line;
  for (let m = VERDICT.exec(rest); m && m[0]; m = VERDICT.exec(rest)) rest = rest.slice(m[0].length);
  return rest.trim();
}

/**
 * The proposed text of a reason: its first plain line that states the reason, without list marks,
 * heading marks, emphasis, code ticks or a leading verdict ("Fail.", "Not yet:", "Score 2:"), cut at
 * LEARNING_MAX characters on a word. Null when no line says more than a verdict.
 */
export function learningText(reason: string): string | null {
  const line = reason
    .split("\n")
    .map((l) => withoutVerdict(l.replace(/^\s*(?:#+|[-*]|\d+\.)\s+/, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim()))
    .find(Boolean);
  if (!line) return null;
  if (line.length <= LEARNING_MAX) return line;
  return line.slice(0, LEARNING_MAX - 3).replace(/\s+\S*$/, "") + "...";
}

/** The form two reasons are compared in: lowercase letters and digits, single spaces. */
export function normalizeLearning(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The line written to the file: "- <text> (task N, YYYY-MM-DD)". */
export function learningLine(text: string, taskId: number, at: string): string {
  return `- ${text} (task ${taskId}, ${at.slice(0, 10)})`;
}

/** The learnings in a station file, one per bullet, without the "(task N, date)" tail. */
export function readLearnings(root: string, station: string): string[] {
  const p = join(root, learningsFile(station));
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => /^\s*[-*]\s+\S/.test(l))
    .map((l) => l.replace(/^\s*[-*]\s+/, "").replace(/\s*\(task \d+, \d{4}-\d{2}-\d{2}\)\s*$/, "").trim());
}

/** Appends one line to a station file, creating it with a heading when it is missing. */
export function appendLearning(root: string, station: string, line: string): string {
  const rel = learningsFile(station);
  const p = join(root, rel);
  if (!existsSync(p)) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `# Learnings: ${station}\n\nLessons a person accepted from rejected or failed work at this station.\n\n`);
  }
  const text = readFileSync(p, "utf8");
  appendFileSync(p, `${text.endsWith("\n") || !text ? "" : "\n"}${line}\n`);
  return rel;
}
