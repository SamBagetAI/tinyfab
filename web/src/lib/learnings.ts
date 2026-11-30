// Learnings on the task and factory pages, as a pure model: rows from the API in, lines and the
// sentence to say to your agent out. The UI never accepts or drops one itself: it stays read-only.

export interface Learning {
  id: number;
  station: string;
  text: string;
  /** proposed (waits for you), accepted (in learnings/<station>.md) or dropped */
  state: string;
  source: string;
  task_id: number;
  seen: number;
  task_ids: number[];
  note?: string | null;
}

export interface LearningSummary {
  waiting: Learning[];
  /** How many lines each station's learnings file holds. */
  accepted: Record<string, number>;
}

export interface LearningItem {
  id: number;
  text: string;
  /** "for build · from a reject · seen 3 times · tasks 12, 14, 19" */
  meta: string;
  /** "waiting for you", "accepted" or "dropped" */
  state: string;
  /** The sentence to say to your agent while it waits, else null. */
  command: string | null;
}

const FROM: Record<string, string> = { reject: "from a reject", judge: "from a failed review" };

export function learningItem(l: Learning): LearningItem {
  const seen = l.seen > 1 ? `seen ${l.seen} times` : "";
  const tasks = l.task_ids.length > 1 ? `tasks ${l.task_ids.join(", ")}` : `task ${l.task_id}`;
  return {
    id: l.id,
    text: l.text,
    meta: [`for ${l.station}`, FROM[l.source] ?? l.source, seen, tasks].filter(Boolean).join(" · "),
    state: l.state === "proposed" ? "waiting for you" : l.state,
    command: l.state === "proposed" ? `accept learning ${l.id}` : null,
  };
}

export const LEARNING_HINT = 'Say it to your agent. To skip it: "drop learning N". To change the words: "accept learning N as: ...".';

/** The factory page line per station: "build: 2 wait for you, 5 in learnings/build.md". */
export function stationLearningLines(s: LearningSummary, stations: string[]): string[] {
  return stations.flatMap((id) => {
    const waiting = s.waiting.filter((l) => l.station === id).length;
    const accepted = s.accepted[id] ?? 0;
    if (!waiting && !accepted) return [];
    const parts = [waiting ? `${waiting} wait${waiting === 1 ? "s" : ""} for you` : "", accepted ? `${accepted} in learnings/${id}.md` : ""];
    return [`${id}: ${parts.filter(Boolean).join(", ")}`];
  });
}

/** The board link text, or null when nothing waits. */
export function waitingLabel(n: number | undefined): string | null {
  if (!n) return null;
  return `${n} learning${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} for you`;
}
