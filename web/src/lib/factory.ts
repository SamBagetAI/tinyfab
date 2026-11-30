// The Factory page model (design mock v3), from /api/factory: how the line is built, one card per
// station, your desk for human steps, then "Shipped". Holdout checks show as "hidden", never their files.
import { ago } from "./format";
import type { LearningSummary } from "./learnings";

export interface FactoryStation {
  id: string;
  description?: string;
  role: string | null;
  gate: "auto" | "human";
  outputs: { name: string; kind: string; required?: boolean }[];
  checks: { name: string; type: string; role?: string; pass?: string }[];
  on_fail: { retry: number; then: string };
  limits?: { max_attempts?: number; max_output_chars?: number; max_new_tasks?: number; max_evidence?: number };
  /** The caps as plain rules from factory_describe, for example "at most 3 new tasks per attempt". */
  caps?: string[];
}

export interface FactoryDescription {
  name: string;
  description?: string;
  roles?: Record<string, unknown>;
  stations: FactoryStation[];
  versions?: { id: number; at: string; hash: string; reason: string | null }[];
  /** Open proposals and how many lines each station file holds. */
  learnings?: LearningSummary;
}

export interface Card {
  num: string;
  title: string;
  /** The role whose ant works here; null on your desk and on "Shipped" (they show an ant too). */
  role: string | null;
  who: string;
  desk: boolean;
  items: { name: string; kind: string }[];
  /**
   * Where work goes next, the same lines in every card, shown at its foot: "passes: test",
   * "fails 4 times: back to plan", "you approve: shipped", "you reject: back to build".
   */
  rules: string[];
}

export interface FactoryModel {
  cards: Card[];
  meta: string[];
}

const two = (n: number) => String(n).padStart(2, "0");

function kindOf(c: FactoryStation["checks"][number]): string {
  if (c.type === "judge") return [c.role, c.pass].filter(Boolean).join(" · ");
  if (c.type === "holdout") return "hidden";
  return c.type;
}

/** The fail line, from on_fail and the attempt limit (the engine allows 1 + retry tries, at most max_attempts). */
export function failLine(s: FactoryStation): string {
  const tries = Math.min(1 + s.on_fail.retry, s.limits?.max_attempts ?? Infinity);
  const where = s.on_fail.then === "block" ? "blocked" : `back to ${s.on_fail.then}`;
  return tries > 1 ? `fails ${tries} times: ${where}` : `fails: ${where}`;
}

/** The caps rule, for example "caps: 80000 chars, 3 new tasks, 5 evidence"; null when the station sets none. */
export function capsLine(s: FactoryStation): string | null {
  const l = s.limits ?? {};
  const parts = [
    l.max_output_chars !== undefined && `${l.max_output_chars} chars`,
    l.max_new_tasks !== undefined && `${l.max_new_tasks} new ${l.max_new_tasks === 1 ? "task" : "tasks"}`,
    l.max_evidence !== undefined && `${l.max_evidence} evidence`,
  ].filter(Boolean);
  return parts.length ? `caps: ${parts.join(", ")}` : null;
}

/** How a station is named in the rules: a station only you work is "your desk". */
const nameOf = (s: FactoryStation | undefined) => (!s ? "shipped" : s.role ? s.id : "your desk");

export function factoryModel(f: FactoryDescription, now = Date.now()): FactoryModel {
  const cards: Card[] = f.stations.map((s, i) => {
    const num = two(i + 1);
    const next = nameOf(f.stations[i + 1]);
    if (!s.role) {
      // A rejection goes back to the last station an agent worked (the engine's lastWorkedStation).
      const back = [...f.stations.slice(0, i)].reverse().find((x) => x.role);
      const rules = [`you approve: ${next}`, back ? `you reject: back to ${back.id}` : "you reject: blocked"];
      return { num, title: "Your desk", role: null, who: "you", desk: true, items: [{ name: s.id, kind: "your approval" }], rules };
    }
    // An optional output with a check of the same name (the diff) is written by that check, not the agent.
    const byTinyfab = (o: FactoryStation["outputs"][number]) => o.required === false && s.checks.some((c) => c.name === o.name);
    const items = [
      ...s.outputs.map((o) => ({ name: o.name, kind: byTinyfab(o) ? "by tinyfab" : "output" })),
      ...s.checks.filter((c) => !s.outputs.some((o) => byTinyfab(o) && o.name === c.name)).map((c) => ({ name: c.name, kind: kindOf(c) })),
    ];
    const caps = capsLine(s);
    const rules = [
      ...(s.gate === "human"
        ? [`passes: your approval, then ${next}`, ...(s.checks.length ? [failLine(s)] : []), `you reject: back to ${s.id}`]
        : [`passes: ${next}`, ...(s.checks.length ? [failLine(s)] : [])]),
      ...(caps ? [caps] : []),
    ];
    return { num, title: s.id, role: s.role, who: s.role, desk: false, items, rules };
  });
  cards.push({ num: two(cards.length + 1), title: "Shipped", role: null, who: "done", desk: false, items: [{ name: "ready for a person", kind: "tinyfab stops" }], rules: ["a person merges or publishes it"] });

  const last = f.versions?.[0];
  const roles = Object.keys(f.roles ?? {}).length;
  return {
    cards,
    meta: [
      last ? `factory.yaml · version ${last.id} · changed ${ago(last.at, now)}` : "factory.yaml",
      `${roles} ${roles === 1 ? "role" : "roles"}`,
      "never pushes to main, never merges on its own",
    ],
  };
}
