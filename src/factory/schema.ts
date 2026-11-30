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
