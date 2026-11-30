import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and dashes");

const outputSchema = z.object({
  name: z.string().regex(/^[a-z0-9_-]+$/i, "use letters, digits, dash or underscore"),
  kind: z.enum(["text", "file", "url", "diff"]),
  required: z.boolean().default(true),
});

const commandCheck = z.object({
  type: z.literal("command"),
  name: z.string(),
  run: z.string(),
  timeout_s: z.number().int().positive().default(300),
});

const judgeCheck = z.object({
  type: z.literal("judge"),
  name: z.string(),
  role: id,
  rubric: z.string(),
  pass: z.string().default("score >= 4"),
});

const humanCheck = z.object({
  type: z.literal("human"),
  name: z.string(),
  question: z.string(),
});

const holdoutCheck = z.object({
  type: z.literal("holdout"),
  name: z.string(),
  run: z.string(),
  files: z.string(),
  timeout_s: z.number().int().positive().default(300),
});

const checkSchema = z.discriminatedUnion("type", [commandCheck, judgeCheck, humanCheck, holdoutCheck]);

const stationSchema = z.object({
  id,
  description: z.string().optional(),
  role: id.optional(),
  instructions: z.string().optional(),
  outputs: z.array(outputSchema).default([]),
  checks: z.array(checkSchema).default([]),
  gate: z.enum(["none", "human"]).default("none"),
  /** The agent here also writes a short decision card for the human gate that follows. */
  decision_card: z.boolean().default(false),
  next: z.string().optional(),
  on_fail: z
    .object({
      retry: z.number().int().min(0).default(2),
      then: z.string().default("block"),
    })
    .default({ retry: 2, then: "block" }),
  limits: z
    .object({
      max_attempts: z.number().int().positive().optional(),
      lease_minutes: z.number().positive().optional(),
      max_output_chars: z.number().int().positive().optional(),
      budget_usd: z.number().positive().optional(),
      // Caps on what one attempt may produce: 0 means none at all.
      max_new_tasks: z.number().int().min(0).optional(),
      max_evidence: z.number().int().min(0).optional(),
    })
    .default({}),
});

export const factorySchema = z.object({
  version: z.literal(1),
  name: z.string(),
  description: z.string().optional(),
  guides: z
    .array(z.object({ path: z.string(), for: z.array(id).optional() }))
    .default([]),
  roles: z.record(id, z.object({ description: z.string().optional() })).default({}),
  stations: z.array(stationSchema).min(1),
});

export type Factory = z.infer<typeof factorySchema>;
export type Station = Factory["stations"][number];
export type Check = Station["checks"][number];
export type OutputSpec = Station["outputs"][number];

export const DECISION_OUTPUT = "decision";
/** Headings a decision card must have, in this order. */
export const DECISION_SECTIONS = ["Impact", "What changes", "Your conditions", "Risk", "Recommendation"] as const;

/** Check types this version can run. Others validate but are refused at load. */
export const SUPPORTED_CHECKS: ReadonlySet<Check["type"]> = new Set(["command", "judge", "holdout"]);

/** Parses a judge pass rule like "score >= 4". */
export function parsePassRule(rule: string): ((score: number) => boolean) | null {
  const m = /^\s*score\s*(>=|>|<=|<|==)\s*(\d+(?:\.\d+)?)\s*$/.exec(rule);
  if (!m) return null;
  const n = Number(m[2]);
  const ops = { ">=": (s: number) => s >= n, ">": (s: number) => s > n, "<=": (s: number) => s <= n, "<": (s: number) => s < n, "==": (s: number) => s === n };
  return ops[m[1] as keyof typeof ops];
}

export class FactoryError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid factory:\n- ${problems.join("\n- ")}`);
  }
}

/** Parse and validate factory YAML text. `root` enables file-existence checks. */
export function parseFactory(text: string, root?: string): Factory {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new FactoryError([`YAML: ${(e as Error).message}`]);
  }
  const parsed = factorySchema.safeParse(raw);
  if (!parsed.success) {
    throw new FactoryError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  const factory = parsed.data;
  const problems = semanticProblems(factory, root);
  if (problems.length) throw new FactoryError(problems);
  // A decision card is one more required output, so claims, limits and storage treat it like any other.
  for (const st of factory.stations) {
    if (st.decision_card && !st.outputs.some((o) => o.name === DECISION_OUTPUT)) st.outputs.push({ name: DECISION_OUTPUT, kind: "text", required: true });
  }
  return factory;
}

export function loadFactory(root: string, file = "factory.yaml"): Factory {
  const path = join(root, file);
  if (!existsSync(path)) throw new FactoryError([`${file} not found in ${root} (run "tinyfab init")`]);
  return parseFactory(readFileSync(path, "utf8"), root);
}

function semanticProblems(f: Factory, root?: string): string[] {
  const problems: string[] = [];
  const stationIds = new Set<string>();
  const roles = new Set(Object.keys(f.roles));

  for (const s of f.stations) {
    if (stationIds.has(s.id)) problems.push(`stations: duplicate id "${s.id}"`);
    stationIds.add(s.id);
  }

  for (const g of f.guides) {
    for (const r of g.for ?? []) if (!roles.has(r)) problems.push(`guides "${g.path}": unknown role "${r}"`);
    if (root && !existsSync(join(root, g.path))) problems.push(`guides: file "${g.path}" not found`);
  }

  for (const s of f.stations) {
    const where = `station "${s.id}"`;
    if (s.role && !roles.has(s.role)) problems.push(`${where}: unknown role "${s.role}"`);
    if (!s.role && s.gate !== "human") problems.push(`${where}: needs a role (agent work) or gate: human (human-only step)`);
    if (!s.role && (s.outputs.length || s.checks.length)) problems.push(`${where}: outputs and checks need a role to produce work`);
    if (s.decision_card && !s.role) problems.push(`${where}: decision_card needs a role (the agent that writes the card)`);
    if (s.next && s.next !== "done" && !stationIds.has(s.next)) problems.push(`${where}: next "${s.next}" is not a station`);
    if (s.on_fail.then !== "block" && !stationIds.has(s.on_fail.then)) problems.push(`${where}: on_fail.then "${s.on_fail.then}" is not a station or "block"`);
    if (s.instructions && looksLikePath(s.instructions) && root && !existsSync(join(root, s.instructions))) {
      problems.push(`${where}: instructions file "${s.instructions}" not found`);
    }
    const names = new Set<string>();
    for (const o of s.outputs) {
      if (names.has(o.name)) problems.push(`${where}: duplicate output "${o.name}"`);
      names.add(o.name);
    }
    for (const c of s.checks) {
      if (!SUPPORTED_CHECKS.has(c.type)) {
        problems.push(`${where}: check "${c.name}" type "${c.type}" is not supported in this version yet (supported: ${[...SUPPORTED_CHECKS].join(", ")})`);
      }
      if (c.type === "holdout" && root) {
        const dir = resolve(root, expandHome(c.files));
        const rel = relative(resolve(root), dir);
        if (!rel.startsWith("..") && !isAbsolute(rel)) problems.push(`${where}: holdout "${c.name}" files must live outside the project folder, where agents work (got "${c.files}")`);
        else if (!existsSync(dir)) problems.push(`${where}: holdout "${c.name}" files "${c.files}" not found`);
      }
      if (c.type === "judge") {
        if (!roles.has(c.role)) problems.push(`${where}: judge "${c.name}" unknown role "${c.role}"`);
        if (c.role === s.role) problems.push(`${where}: judge "${c.name}" must use a different role than the station (the builder never grades itself)`);
        if (!parsePassRule(c.pass)) problems.push(`${where}: judge "${c.name}" pass rule "${c.pass}" must look like "score >= 4"`);
        if (root && !existsSync(join(root, c.rubric))) problems.push(`${where}: judge "${c.name}" rubric file "${c.rubric}" not found`);
      }
    }
  }
  return problems;
}

export function looksLikePath(s: string): boolean {
  return !s.includes("\n") && /\.(md|txt)$/i.test(s.trim());
}

export function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/** One problem in a draft factory, with a plain one-line fix. */
export interface FactoryProblem {
  problem: string;
  fix: string;
}

export type FactoryCheckResult =
  | { ok: true; summary: string; problems: [] }
  | { ok: false; summary: string | null; problems: FactoryProblem[] };

/**
 * Checks a draft factory.yaml the way the server would load it, and writes nothing. Every problem
 * comes with a plain fix; a valid draft comes with a plain-words summary of the line.
 */
export function checkFactory(text: string, root?: string): FactoryCheckResult {
  try {
    const factory = parseFactory(text, root);
    return { ok: true, summary: summarizeFactory(factory), problems: [] };
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    return { ok: false, summary: null, problems: e.problems.map((problem) => ({ problem, fix: fixHint(problem) })) };
  }
}

/** A plain one-line fix for a problem reported by parseFactory. */
export function fixHint(problem: string): string {
  const rules: [RegExp, string][] = [
    [/^YAML:/, "Fix the YAML syntax: check indentation (spaces, not tabs) and quotes around text with a colon."],
    [/^version: /, "Put `version: 1` at the top of the file."],
    [/^name: /, "Give the factory a name, for example `name: linkedin-posts`."],
    [/^stations: (Too small|Invalid input: expected array)/i, "Add at least one station under `stations:`."],
    [/duplicate id/, "Give each station its own id."],
    [/guides "[^"]*": unknown role/, "Use a role listed under `roles:` in the guide's `for:`, or add that role."],
    [/guides: file "([^"]*)" not found/, "Write that guide file, or fix its path (relative to the project folder)."],
    [/judge "[^"]*" must use a different role/, "Pick another role for the judge, such as a reviewer: the one who did the work never grades it."],
    [/judge "[^"]*" unknown role/, "Add the judge's role under `roles:`, or use one that is listed."],
    [/pass rule/, 'Write the pass rule like "score >= 4".'],
    [/rubric file "[^"]*" not found/, "Write the rubric file (what a 1 and a 5 look like), or fix its path."],
    [/unknown role/, "Add that role under `roles:` with a one-line description, or use one that is listed."],
    [/needs a role \(agent work\) or gate: human/, "Give the station a `role:` (an agent does it) or `gate: human` (a person does it)."],
    [/outputs and checks need a role/, "Add a `role:` to the station, or move its outputs and checks to a station an agent works."],
    [/decision_card needs a role/, "Add a `role:` to the station, or remove `decision_card`."],
    [/next "[^"]*" is not a station/, 'Set `next:` to the id of a station below, or to "done".'],
    [/on_fail.then "[^"]*" is not a station/, 'Set `on_fail.then` to "block" or to the id of a station to send the work back to.'],
    [/instructions file "[^"]*" not found/, "Write that station guide, or put the instructions inline as text."],
    [/duplicate output/, "Give each output of a station its own name."],
    [/is not supported in this version/, "Use a command, judge or holdout check; for a person's decision, use `gate: human`."],
    [/holdout "[^"]*" files must live outside/, "Move the holdout files outside the project folder, for example under ~/."],
    [/holdout "[^"]*" files "[^"]*" not found/, "Create the holdout folder, or fix its path."],
    [/use lowercase letters, digits and dashes/, "Use lowercase letters, digits and dashes in ids, for example `final-read`."],
    [/use letters, digits, dash or underscore/, "Use letters, digits, dash or underscore in output names, for example `photo_idea`."],
    [/Invalid option|expected one of/i, "Use one of the allowed values named in the problem."],
    [/expected (string|number|boolean)/i, "Give this field a value of the type named in the problem."],
    [/Invalid input/i, "Check this field against the examples in docs/guide.md."],
  ];
  for (const [re, fix] of rules) if (re.test(problem)) return fix;
  return "Check this field against the examples in docs/guide.md.";
}

/** The line in plain words: stations in order, who works each, what is checked, where a person decides. */
export function summarizeFactory(f: Factory): string {
  const lines: string[] = [`Factory "${f.name}": ${f.stations.length} step${f.stations.length === 1 ? "" : "s"}.`];
  if (f.description) lines.push(f.description);
  f.stations.forEach((s, i) => {
    const who = s.role ? `the ${s.role} agent` : "you";
    const parts: string[] = [`${i + 1}. ${s.id}: done by ${who}.`];
    if (s.description) parts.push(s.description);
    const outs = s.outputs.filter((o) => o.name !== DECISION_OUTPUT || !s.decision_card);
    if (outs.length) parts.push(`Hands over: ${outs.map((o) => (o.required ? o.name : `${o.name} (optional)`)).join(", ")}.`);
    if (s.checks.length) {
      const checks = s.checks.map((c) => {
        if (c.type === "command") return `${c.name} (a script)`;
        if (c.type === "judge") return `${c.name} (graded by the ${c.role} agent, ${c.pass})`;
        if (c.type === "holdout") return `${c.name} (hidden tests)`;
        return `${c.name} (a person)`;
      });
      parts.push(`Checked: ${checks.join(", ")}.`);
      const then = s.on_fail.then === "block" ? "stops for you" : `goes back to ${s.on_fail.then}`;
      parts.push(`On a fail: ${s.on_fail.retry ? `retries with the feedback up to ${s.on_fail.retry} time${s.on_fail.retry === 1 ? "" : "s"}, then ` : ""}${then}.`);
    }
    if (s.decision_card) parts.push("Writes a short decision card for you.");
    if (s.gate === "human") parts.push(s.role ? "Then you decide: approve to go on, reject to send it back with a note." : "You decide: approve to go on, reject with a note.");
    const next = s.next ?? f.stations[i + 1]?.id ?? "done";
    if (next === "done" || i === f.stations.length - 1) parts.push(next === "done" ? "Then it is done." : `Then: ${next}.`);
    else if (s.next) parts.push(`Then: ${s.next}.`);
    lines.push(parts.join(" "));
  });
  lines.push("Done means: ready for you. tinyfab never publishes, sends, merges or deploys.");
  return lines.join("\n");
}
