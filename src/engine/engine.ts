import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Db } from "../store/db.js";
import { DECISION_OUTPUT, DECISION_SECTIONS, type Check, type Factory, type Station, expandHome, looksLikePath, parseFactory, parsePassRule } from "../factory/schema.js";
import { runCommand } from "./checks.js";
import { computeMetrics } from "./metrics.js";
import { priceUsage } from "./pricing.js";
import { defaultClaudeDir, isSessionId, readSessionUsage } from "./usage.js";
import { LEARNING_EDIT_MAX, type LearningRow, type LearningSource, appendLearning, learningLine, learningText, learningsFile, normalizeLearning, readLearnings } from "./learnings.js";

export type TaskState =
  | "queued"
  | "working"
  | "checking"
  | "awaiting_approval"
  | "blocked"
  | "done"
  | "cancelled";

export const FAILURE_CAUSES = ["spec", "harness", "agent", "other"] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

export interface TaskRow {
  id: number;
  brief: string;
  station: string;
  state: TaskState;
  priority: number;
  station_attempts: number;
  claimed_by: string | null;
  lease_until: string | null;
  feedback: string | null;
  created_at: string;
  updated_at: string;
  /** The task an agent was working on when it found this work, or null. */
  found_in: number | null;
  /** A short plain title, or null (old tasks): readers then show the brief's first line. */
  title: string | null;
}

/** Longest title, in characters. */
export const TITLE_MAX = 80;

/** A title is one trimmed line of at most TITLE_MAX characters; empty means no title. */
export function normalizeTitle(title: string | undefined | null): string | null {
  if (title === undefined || title === null) return null;
  const t = title.trim();
  if (!t) return null;
  if (/[\r\n]/.test(t)) throw new EngineError("title must be one line");
  if (t.length > TITLE_MAX) throw new EngineError(`title is ${t.length} characters, over the limit of ${TITLE_MAX}. Keep it to about 8 plain words.`);
  return t;
}

export interface AgentRow {
  id: string;
  name: string;
  roles: string[];
}

export interface Evidence {
  kind: string;
  value: string;
  note?: string;
}

export interface Cost {
  usd?: number;
  tokens_in?: number;
  tokens_out?: number;
}

export class EngineError extends Error {}

const DONE = "done";
/** File extension of each output kind, where tinyfab stores outputs. */
const OUTPUT_EXT = { text: "md", diff: "patch", url: "url.txt", file: "path.txt" } as const;
const DEFAULT_LEASE_MIN = 30;

export interface EngineOptions {
  root: string;
  factory: Factory;
  db: Db;
  /** Where outputs are written. Default: <root>/.tinyfab */
  dataDir?: string;
  now?: () => Date;
  /** Claude Code's config folder, where session transcripts are read for measured cost. Default: $CLAUDE_CONFIG_DIR or ~/.claude */
  claudeDir?: string;
}

/**
 * The factory engine: tasks move between stations; every change is an event.
 * It never runs agents and never acts outside the project folder.
 */
/** A station's caps as plain rules, for factory_describe and the Factory page. Empty when none are set. */
export function capLines(limits: Station["limits"]): string[] {
  const lines: string[] = [];
  if (limits.max_output_chars !== undefined) lines.push(`at most ${limits.max_output_chars} output chars`);
  if (limits.max_new_tasks !== undefined) lines.push(`at most ${limits.max_new_tasks} new tasks per attempt`);
  if (limits.max_evidence !== undefined) lines.push(`at most ${limits.max_evidence} evidence items`);
  return lines;
}

export class Engine {
  readonly root: string;
  readonly dataDir: string;
  private factory: Factory;
  private db: Db;
  private now: () => Date;
  private claudeDir: string | undefined;
  private listeners = new Set<(e: { id: number; type: string; task_id: number | null }) => void>();
  /** Attempts whose checks are running in this process right now, so they never run twice. */
  private checksInFlight = new Set<number>();

  /** True while any check of this process is running (used by `serve --idle`). */
  checksRunning(): boolean {
    return this.checksInFlight.size > 0;
  }

  constructor(opts: EngineOptions) {
    this.root = opts.root;
    this.factory = opts.factory;
    this.db = opts.db;
    this.dataDir = opts.dataDir ?? join(opts.root, ".tinyfab");
    this.now = opts.now ?? (() => new Date());
    this.claudeDir = opts.claudeDir;
  }

  get definition(): Factory {
    return this.factory;
  }

  /** Records factory.yaml content if it changed since the last recorded version. Returns true when recorded. */
  recordFactoryVersion(content: string, reason: string): boolean {
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
    const last = this.db.prepare("SELECT hash FROM factory_versions ORDER BY id DESC LIMIT 1").get() as { hash: string } | undefined;
    if (last?.hash === hash) return false;
    this.db.prepare("INSERT INTO factory_versions (at, hash, content, reason) VALUES (?, ?, ?, ?)").run(this.ts(), hash, content, last ? reason : "first load");
    return true;
  }

  /** Swaps in a new validated definition (file edited on disk or factory_update). */
  reload(factory: Factory, content: string, reason: string, actor: string) {
    this.factory = factory;
    if (this.recordFactoryVersion(content, reason)) this.event(null, "factory_updated", actor, { reason, stations: factory.stations.map((s) => s.id) });
  }

  /**
   * Validates new factory.yaml content, writes it and reloads. Human action: it can change gates.
   * Tasks at a station that no longer exists stay where they are until a human moves them.
   */
  updateFactory(content: string, reason: string, actor: string) {
    const next = parseFactory(content, this.root);
    writeFileSync(join(this.root, "factory.yaml"), content);
    this.reload(next, content, reason, actor);
    const orphaned = (this.db.prepare("SELECT DISTINCT station FROM tasks WHERE state NOT IN ('done', 'cancelled')").all() as { station: string }[])
      .map((r) => r.station)
      .filter((id) => !next.stations.some((s) => s.id === id));
    return { stations: next.stations.map((s) => s.id), orphaned_stations: orphaned };
  }

  onEvent(fn: (e: { id: number; type: string; task_id: number | null }) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---------- agents ----------

  /**
   * Registers an agent. `clientSession` is a Claude Code session id (a UUID): when given, tinyfab
   * measures the cost of each attempt from that session's own transcript. It is never returned.
   */
  registerAgent(name: string, roles: string[], clientSession?: string): AgentRow {
    const known = new Set(Object.keys(this.factory.roles));
    const unknown = roles.filter((r) => !known.has(r));
    if (unknown.length) throw new EngineError(`Unknown role(s): ${unknown.join(", ")}. Roles in this factory: ${[...known].join(", ") || "(none)"}`);
    if (clientSession !== undefined && !isSessionId(clientSession)) throw new EngineError("claude_session_id must be a Claude Code session id (a UUID, from $CLAUDE_CODE_SESSION_ID).");
    const id = "a_" + randomBytes(4).toString("hex");
    const at = this.ts();
    this.db
      .prepare("INSERT INTO agents (id, name, roles_json, connected_at, last_seen, client_session) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, name, JSON.stringify(roles), at, at, clientSession ?? null);
    this.event(null, "agent_registered", `agent:${name}`, { agent_id: id, roles, measured_cost: clientSession !== undefined });
    return { id, name, roles };
  }

  private agent(agentId: string): AgentRow {
    const row = this.db.prepare("SELECT id, name, roles_json FROM agents WHERE id = ?").get(agentId) as
      | { id: string; name: string; roles_json: string }
      | undefined;
    if (!row) throw new EngineError(`Unknown agent "${agentId}". Call agent_register first.`);
    this.db.prepare("UPDATE agents SET last_seen = ? WHERE id = ?").run(this.ts(), agentId);
    return { id: row.id, name: row.name, roles: JSON.parse(row.roles_json) };
  }

  private actorOf(agentId: string): string {
    return `agent:${this.agent(agentId).name}`;
  }

  // ---------- factory ----------

  /** `sweep: false` keeps this a pure read (no lease expiry, no events). */
  describe(opts: { sweep?: boolean } = {}) {
    if (opts.sweep ?? true) this.sweep();
    const counts = this.db
      .prepare("SELECT station, state, COUNT(*) AS n FROM tasks GROUP BY station, state")
      .all() as { station: string; state: string; n: number }[];
    return {
      name: this.factory.name,
      folder: resolve(this.root),
      description: this.factory.description,
      roles: this.factory.roles,
      stations: this.factory.stations.map((s) => ({
        id: s.id,
        description: s.description,
        role: s.role ?? null,
        gate: s.gate,
        next: this.nextOf(s),
        outputs: s.outputs,
        checks: s.checks.map((c) => ({ name: c.name, type: c.type, ...(c.type === "judge" ? { role: c.role, pass: c.pass } : {}) })),
        on_fail: s.on_fail,
        limits: s.limits,
        caps: capLines(s.limits),
        counts: Object.fromEntries(counts.filter((c) => c.station === s.id).map((c) => [c.state, c.n])),
      })),
    };
  }

  // ---------- tasks ----------

  /**
   * Adds a task at the first station. Agents cannot place a task further down the line, so every new task
   * meets the factory's first gate; a human places one elsewhere with `createTaskAt`.
   */
  createTask(actor: string, brief: string, stationId?: string, priority = 0, foundIn?: number, title?: string, agentId?: string): TaskRow {
    this.sweep();
    if (!brief.trim()) throw new EngineError("brief must not be empty");
    const t = normalizeTitle(title);
    const first = this.factory.stations[0]!;
    // Checked before anything is written: a refused call leaves no task and no event.
    if (stationId !== undefined && this.station(stationId).id !== first.id) {
      throw new EngineError(
        `Agents can only create tasks at the first station ("${first.id}"). A human can place a task elsewhere with task_create_at.`,
      );
    }
    if (foundIn !== undefined) this.task(foundIn);
    if (agentId !== undefined) this.checkNewTaskCap(agentId);
    return this.insertTask(actor, brief, t, first, priority, foundIn, agentId !== undefined ? { agent_id: agentId } : {});
  }

  /**
   * Refuses a new task when the agent holds an attempt at a station with `max_new_tasks` and has already
   * filed that many tasks since the attempt started. An agent that holds no attempt is not capped.
   */
  private checkNewTaskCap(agentId: string) {
    const held = this.db
      .prepare("SELECT task_id, station, started_at FROM attempts WHERE agent_id = ? AND status = 'working'")
      .all(agentId) as { task_id: number; station: string; started_at: string }[];
    for (const a of held) {
      const limit = this.factory.stations.find((s) => s.id === a.station)?.limits.max_new_tasks;
      if (limit === undefined) continue;
      const { n } = this.db
        .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'task_created' AND at >= ? AND json_extract(payload_json, '$.agent_id') = ?")
        .get(a.started_at, agentId) as { n: number };
      if (n >= limit) {
        this.refuseOverCap(a.task_id, this.actorOf(agentId), a.station, "max_new_tasks", limit, n,
          `This station allows at most ${limit} new ${limit === 1 ? "task" : "tasks"} per attempt; you have filed ${n}. Put the rest in your outputs for the person to read.`);
      }
    }
  }

  /** Records a refused call as a `cap_refused` event on the task the agent holds, then refuses it. */
  private refuseOverCap(taskId: number, actor: string, station: string, cap: string, limit: number, count: number, message: string): never {
    this.event(taskId, "cap_refused", actor, { station, cap, limit, count });
    throw new EngineError(message);
  }

  /** Human action (relayed by an agent): adds a task at any station, past the first gate if the human says so. */
  createTaskAt(brief: string, stationId: string, note: string | undefined, viaAgentId: string, priority = 0, title?: string): TaskRow {
    this.sweep();
    const via = this.agent(viaAgentId);
    if (!brief.trim()) throw new EngineError("brief must not be empty");
    const t = normalizeTitle(title);
    const station = this.station(stationId);
    return this.insertTask(`human(via ${via.name})`, brief, t, station, priority, undefined, { note: note ?? null, via_agent_id: via.id });
  }

  private insertTask(
    actor: string,
    brief: string,
    title: string | null,
    station: Station,
    priority: number,
    foundIn: number | undefined,
    extra: Record<string, unknown>,
  ): TaskRow {
    const at = this.ts();
    const res = this.db
      .prepare(
        "INSERT INTO tasks (brief, title, station, state, priority, created_at, updated_at, found_in) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)",
      )
      .run(brief, title, station.id, priority, at, at, foundIn ?? null);
    const id = Number(res.lastInsertRowid);
    this.event(id, "task_created", actor, {
      brief,
      ...(title !== null ? { title } : {}),
      station: station.id,
      priority,
      ...(foundIn !== undefined ? { found_in: foundIn } : {}),
      ...extra,
    });
    if (foundIn !== undefined) this.event(foundIn, "follow_up_filed", actor, { task: id, brief, ...(title !== null ? { title } : {}) });
    this.enterStation(id, station.id, null, actor);
    return this.task(id);
  }

  listTasks(filter: { station?: string; state?: string; role?: string; limit?: number } = {}): TaskRow[] {
    this.sweep();
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.station) {
      where.push("station = ?");
      args.push(filter.station);
    }
    if (filter.state) {
      where.push("state = ?");
      args.push(filter.state);
    }
    if (filter.role) {
      const ids = this.factory.stations.filter((s) => s.role === filter.role).map((s) => s.id);
      if (!ids.length) return [];
      where.push(`station IN (${ids.map(() => "?").join(",")})`);
      args.push(...ids);
    }
    const sql = `SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`;
    return this.db.prepare(sql).all(...args, filter.limit ?? 100) as unknown as TaskRow[];
  }

  getTask(taskId: number) {
    this.sweep();
    const task = this.task(taskId);
    const attempts = this.db.prepare("SELECT * FROM attempts WHERE task_id = ? ORDER BY id").all(taskId) as Record<string, unknown>[];
    const checks = this.db
      .prepare(
        "SELECT c.id, c.attempt_id, c.name, c.type, c.status, c.score, c.output, c.run_by, c.role, c.idx, c.started_at, c.ended_at, c.measured_usd, c.measured_note FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE a.task_id = ? ORDER BY c.id",
      )
      .all(taskId) as Record<string, unknown>[];
    const approvals = this.db.prepare("SELECT * FROM approvals WHERE task_id = ? ORDER BY id").all(taskId);
    const found_in =
      task.found_in === null
        ? null
        : ((this.db.prepare("SELECT id, brief, title, state FROM tasks WHERE id = ?").get(task.found_in) as
            | { id: number; brief: string; title: string | null; state: string }
            | undefined) ?? null);
    const follow_ups = this.db
      .prepare("SELECT id, brief, title, station, state FROM tasks WHERE found_in = ? ORDER BY id")
      .all(taskId) as { id: number; brief: string; title: string | null; station: string; state: string }[];
    return {
      task,
      found_in,
      follow_ups,
      attempts: attempts.map((a) => ({
        ...a,
        outputs: a.outputs_index_json ? JSON.parse(String(a.outputs_index_json)) : null,
        measured_tokens: a.measured_tokens_json ? JSON.parse(String(a.measured_tokens_json)) : null,
        evidence: a.evidence_json ? JSON.parse(String(a.evidence_json)) : null,
        checks: checks.filter((c) => c.attempt_id === a.id),
      })),
      approvals,
      learnings: this.learnings({ task_id: taskId }),
    };
  }

  trace(taskId: number) {
    this.task(taskId);
    const rows = this.db.prepare("SELECT * FROM events WHERE task_id = ? ORDER BY id").all(taskId) as {
      payload_json: string | null;
    }[];
    return rows.map((r) => ({ ...r, payload: r.payload_json ? JSON.parse(r.payload_json) : null, payload_json: undefined }));
  }

  /** Claims the next queued task at a station the agent's role can work. */
  claim(agentId: string, role: string) {
    this.sweep();
    const agent = this.agent(agentId);
    if (!agent.roles.includes(role)) throw new EngineError(`Agent "${agent.name}" did not register role "${role}"`);
    const stations = this.factory.stations.filter((s) => s.role === role).map((s) => s.id);
    if (!stations.length) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM tasks WHERE state = 'queued' AND station IN (${stations.map(() => "?").join(",")})
         ORDER BY priority DESC, id ASC LIMIT 1`,
      )
      .get(...stations) as TaskRow | undefined;
    if (!row) return null;

    const station = this.station(row.station);
    const n = row.station_attempts + 1;
    const at = this.ts();
    const lease = this.leaseUntil(station);
    this.db
      .prepare("UPDATE tasks SET state = 'working', claimed_by = ?, lease_until = ?, station_attempts = ?, updated_at = ? WHERE id = ?")
      .run(agentId, lease, n, at, row.id);
    const attempt = this.db
      .prepare("INSERT INTO attempts (task_id, station, n, agent_id, status, started_at) VALUES (?, ?, ?, ?, 'working', ?)")
      .run(row.id, station.id, n, agentId, at);
    this.event(row.id, "task_claimed", `agent:${agent.name}`, { station: station.id, attempt: n, attempt_id: Number(attempt.lastInsertRowid) });

    return {
      task: this.task(row.id),
      attempt: { id: Number(attempt.lastInsertRowid), n },
      station: {
        id: station.id,
        description: station.description,
        instructions: this.instructionsOf(station),
        outputs: station.outputs,
        checks: station.checks.map((c) => ({ name: c.name, type: c.type })),
        limits: station.limits,
        lease_until: lease,
      },
      guides: [...this.guidesFor(role), ...this.learningGuides(station.id)],
      upstream: this.upstreamOutputs(row.id, station.id),
      human_notes: this.humanNotes(row.id),
      ...(station.decision_card ? { decision_card: { format: DECISION_FORMAT, conditions_to_address: this.humanNotes(row.id) } } : {}),
      feedback: row.feedback,
      previous_attempts: this.previousAttempts(row.id, station.id),
      new_work: `Found work outside this task? Call task_create with found_in: ${row.id}. Do not do it here.`,
    };
  }

  /** Renews the lease. A non-empty note (trimmed, at most 200 chars) is recorded as a progress event. */
  heartbeat(agentId: string, taskId: number, note?: string) {
    const task = this.ownedWorking(agentId, taskId);
    const lease = this.leaseUntil(this.station(task.station));
    this.db.prepare("UPDATE tasks SET lease_until = ?, updated_at = ? WHERE id = ?").run(lease, this.ts(), taskId);
    const text = (note ?? "").trim().slice(0, 200);
    if (text) this.event(taskId, "task_progress", this.actorOf(agentId), { note: text });
    return { lease_until: lease };
  }

  /**
   * Sets or clears the task's short plain title. Only the agent holding the claim may do it, for
   * example the planner when a task has no title or an unclear one. Writes a task_titled event.
   */
  setTitle(agentId: string, taskId: number, title: string) {
    const task = this.ownedWorking(agentId, taskId);
    const next = normalizeTitle(title);
    if (next === task.title) return task;
    this.db.prepare("UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?").run(next, this.ts(), taskId);
    this.event(taskId, "task_titled", this.actorOf(agentId), { from: task.title, to: next });
    return this.task(taskId);
  }

  release(agentId: string, taskId: number, reason: string) {
    const task = this.ownedWorking(agentId, taskId);
    this.endAttempt(taskId, task.station, "released");
    this.db
      .prepare("UPDATE tasks SET state = 'queued', claimed_by = NULL, lease_until = NULL, station_attempts = station_attempts - 1, updated_at = ? WHERE id = ?")
      .run(this.ts(), taskId);
    this.event(taskId, "task_released", this.actorOf(agentId), { reason });
    return this.task(taskId);
  }

  /** Ends an attempt with its outputs, then runs the station checks and moves the task. */
  async submit(
    agentId: string,
    taskId: number,
    outputs: Record<string, string>,
    evidence: Evidence[] = [],
    cost: Cost = {},
  ) {
    const task = this.ownedWorking(agentId, taskId);
    const station = this.station(task.station);
    const actor = this.actorOf(agentId);

    const missing = station.outputs.filter((o) => o.required && !(outputs[o.name] ?? "").trim()).map((o) => o.name);
    if (missing.length) throw new EngineError(`Missing required output(s): ${missing.join(", ")}`);
    const expected = new Set(station.outputs.map((o) => o.name));
    const extra = Object.keys(outputs).filter((k) => !expected.has(k));
    if (extra.length) throw new EngineError(`Unexpected output(s): ${extra.join(", ")}. Expected: ${[...expected].join(", ") || "(none)"}`);
    const totalChars = Object.values(outputs).reduce((n, v) => n + v.length, 0);
    const max = station.limits.max_output_chars;
    if (max && totalChars > max) {
      this.refuseOverCap(taskId, actor, station.id, "max_output_chars", max, totalChars,
        `Outputs are ${totalChars} chars, over this station's limit of ${max}. Split the work into smaller tasks.`);
    }
    const maxEvidence = station.limits.max_evidence;
    if (maxEvidence !== undefined && evidence.length > maxEvidence) {
      this.refuseOverCap(taskId, actor, station.id, "max_evidence", maxEvidence, evidence.length,
        `This submit has ${evidence.length} evidence items, over this station's limit of ${maxEvidence}. Keep the ones that prove the work.`);
    }
    if (station.decision_card) {
      const missingSections = DECISION_SECTIONS.filter((name) => !(name in parseCard(outputs[DECISION_OUTPUT] ?? "")));
      if (missingSections.length) throw new EngineError(`The decision card is missing: ${missingSections.join(", ")}.\n\n${DECISION_FORMAT}`);
    }

    const attempt = this.db
      .prepare("SELECT id, n FROM attempts WHERE task_id = ? AND station = ? AND status = 'working' ORDER BY id DESC LIMIT 1")
      .get(taskId, station.id) as { id: number; n: number };
    // Folder number counts every attempt at this station, across rounds, so a new round never overwrites files.
    const dir = this.attemptDir(taskId, station.id, attempt.id);
    const index = this.writeOutputs(dir, station, outputs, evidence);

    this.db
      .prepare("UPDATE attempts SET status = 'submitted', ended_at = ?, outputs_index_json = ?, evidence_json = ?, cost_usd = ?, tokens_in = ?, tokens_out = ? WHERE id = ?")
      .run(this.ts(), JSON.stringify(index), JSON.stringify(evidence), cost.usd ?? null, cost.tokens_in ?? null, cost.tokens_out ?? null, attempt.id);
    this.db
      .prepare("UPDATE tasks SET state = 'checking', claimed_by = NULL, lease_until = NULL, feedback = NULL, updated_at = ? WHERE id = ?")
      .run(this.ts(), taskId);
    this.event(taskId, "task_submitted", actor, { station: station.id, attempt: attempt.n, attempt_id: attempt.id, outputs: Object.keys(outputs), cost });
    // The submit is recorded above, before the first await: whatever happens next, the work is not lost.
    await this.measureCost(taskId, attempt.id, agentId).catch((e: Error) =>
      this.event(taskId, "cost_not_measured", actor, { attempt_id: attempt.id, reason: `cost read failed: ${e.message}` }),
    );

    const run = await this.runChecks(taskId, attempt.id, 0);
    return { attempt_id: attempt.id, ...run, task: this.task(taskId) };
  }

  // ---------- judge checks ----------

  /**
   * Claims the oldest pending judge check for one of the agent's roles.
   * Never returns a check on work this agent (by session or by name) produced.
   */
  claimCheck(agentId: string, role?: string, sameSession: string[] = []) {
    this.sweep();
    const agent = this.agent(agentId);
    if (role && !agent.roles.includes(role)) throw new EngineError(`Agent "${agent.name}" did not register role "${role}"`);
    const roles = role ? [role] : agent.roles;
    if (!roles.length) throw new EngineError("Register with a judge role (see factory_describe) to grade work.");
    // Never this agent, nor another agent of the same MCP session or the same Claude Code session.
    const mine = [...new Set([agent.id, ...sameSession])];
    const next = this.db.prepare(
      `SELECT c.id, c.attempt_id, c.name, c.role, c.idx, a.task_id, a.station, a.n, a.outputs_index_json, a.evidence_json
       FROM checks c JOIN attempts a ON a.id = c.attempt_id JOIN agents ag ON ag.id = a.agent_id
       WHERE c.status = 'pending' AND c.role IN (${roles.map(() => "?").join(",")})
         AND a.agent_id NOT IN (${mine.map(() => "?").join(",")}) AND ag.name != ?
         AND (ag.client_session IS NULL OR ag.client_session IS NOT (SELECT client_session FROM agents WHERE id = ?))
       ORDER BY c.id LIMIT 1`,
    );
    type Pending = { id: number; attempt_id: number; name: string; role: string; idx: number; task_id: number; station: string; n: number; outputs_index_json: string | null; evidence_json: string | null };
    // A pending check that the factory no longer has is skipped (resolveJudge writes why), so one
    // stale row never blocks the next ones.
    let row: Pending | undefined;
    let resolved: ReturnType<Engine["resolveJudge"]> = null;
    while (!resolved) {
      row = next.get(...roles, ...mine, agent.name, agent.id) as Pending | undefined;
      if (!row) return null;
      resolved = this.resolveJudge(row);
    }
    if (!row) return null;
    const { station, check } = resolved;
    const lease = this.leaseUntil(station);
    this.db.prepare("UPDATE checks SET status = 'claimed', run_by = ?, lease_until = ?, claimed_at = ? WHERE id = ?").run(agent.id, lease, this.ts(), row.id);
    this.event(row.task_id, "check_claimed", `agent:${agent.name}`, { check: row.name, check_id: row.id, attempt_id: row.attempt_id });

    const outputs = this.readOutputs(parseIndex(row.outputs_index_json));
    return {
      check: { id: row.id, name: row.name, role: row.role, pass: check.pass, lease_until: lease },
      task: { id: row.task_id, brief: this.task(row.task_id).brief },
      station: { id: station.id, description: station.description },
      attempt: { id: row.attempt_id, n: row.n },
      rubric: this.readRel(check.rubric, `(missing rubric ${check.rubric})`),
      guides: [...this.guidesFor(row.role), ...this.learningGuides(station.id)],
      upstream: this.upstreamOutputs(row.task_id, station.id),
      human_notes: this.humanNotes(row.task_id),
      outputs,
      evidence: row.evidence_json ? JSON.parse(row.evidence_json) : [],
      how_to_report: `Grade the outputs against the brief and the rubric only. Call check_report with a score and comments; it passes when ${check.pass}. On a fail, the comments become the worker's feedback: say exactly what to fix.`,
    };
  }

  /**
   * Finds the station's judge check for a stored check row. The row keeps the position the check had
   * when it was queued; after a factory reload that position may hold another check, so the judge is
   * looked up by name. A judge found at a new position updates the row (`check_moved` event). When the
   * station or the judge is gone, the row is skipped (`check_skipped`) and the task goes back to its
   * station for a new submit, without using a retry; the caller gets null.
   */
  private resolveJudge(row: { id: number; attempt_id: number; name: string; idx: number; task_id: number; station: string }): { station: Station; check: Extract<Check, { type: "judge" }>; idx: number } | null {
    const station = this.factory.stations.find((s) => s.id === row.station);
    const isMine = (c: Check | undefined): c is Extract<Check, { type: "judge" }> => c?.type === "judge" && c.name === row.name;
    if (station) {
      if (isMine(station.checks[row.idx])) return { station, check: station.checks[row.idx] as Extract<Check, { type: "judge" }>, idx: row.idx };
      const idx = station.checks.findIndex(isMine);
      if (idx >= 0) {
        this.db.prepare("UPDATE checks SET idx = ? WHERE id = ?").run(idx, row.id);
        this.event(row.task_id, "check_moved", "system", { check: row.name, check_id: row.id, from: row.idx, to: idx });
        return { station, check: station.checks[idx] as Extract<Check, { type: "judge" }>, idx };
      }
    }
    this.db.prepare("UPDATE checks SET status = 'skipped', lease_until = NULL, ended_at = ?, output = ? WHERE id = ?").run(this.ts(), "No longer in the factory.", row.id);
    this.event(row.task_id, "check_skipped", "system", {
      check: row.name,
      check_id: row.id,
      reason: station ? "no longer in the factory" : `station "${row.station}" is no longer in the factory`,
    });
    const task = this.task(row.task_id);
    // Moving tasks off a removed station is for a person; here only the row is closed.
    if (station && task.state === "checking" && task.station === station.id) {
      this.db.prepare("UPDATE tasks SET station_attempts = MAX(station_attempts - 1, 0) WHERE id = ?").run(row.task_id);
      this.setState(
        row.task_id,
        "queued",
        `The factory changed while this attempt waited for check "${row.name}", which no longer exists. Submit again.`,
      );
      this.event(row.task_id, "task_requeued", "system", { reason: "check_removed", check: row.name, attempt_id: row.attempt_id });
    }
    return null;
  }

  /** Records a judge's score. A pass resumes the remaining checks; a fail sends feedback to the worker. */
  async reportCheck(agentId: string, checkId: number, score: number, comments: string) {
    this.sweep();
    const agent = this.agent(agentId);
    if (!Number.isFinite(score)) throw new EngineError("score must be a number");
    if (!comments.trim()) throw new EngineError("comments must say why: they are the feedback on a fail and the record on a pass");
    const row = this.db
      .prepare("SELECT c.*, a.task_id, a.station, a.n FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE c.id = ?")
      .get(checkId) as { id: number; attempt_id: number; name: string; status: string; run_by: string | null; idx: number; task_id: number; station: string; n: number } | undefined;
    if (!row) throw new EngineError(`Unknown check ${checkId}`);
    if (row.status !== "claimed" || row.run_by !== agent.id) throw new EngineError(`Check ${checkId} is not claimed by you (status: ${row.status}). Its lease may have expired; claim again.`);
    const resolved = this.resolveJudge(row);
    if (!resolved) {
      // The factory dropped this judge while it was being graded: nothing to grade against.
      return {
        check: { id: checkId, name: row.name, status: "skipped" as const, score: null },
        message: `Check "${row.name}" is no longer in the factory, so this report was not recorded. The task went back to its station for a new submit.`,
        task: this.task(row.task_id),
      };
    }
    const { station, check, idx } = resolved;
    const passed = parsePassRule(check.pass)!(score);
    const status = passed ? "passed" : "failed";
    this.db
      .prepare("UPDATE checks SET status = ?, score = ?, output = ?, ended_at = ?, lease_until = NULL WHERE id = ?")
      .run(status, score, comments, this.ts(), checkId);
    this.event(row.task_id, `check_${status}`, `agent:${agent.name}`, { check: row.name, type: "judge", score, rule: check.pass, check_id: checkId });
    await this.measureCheckCost(row.task_id, checkId, agent.id);
    if (!this.isChecking(row.task_id, station.id)) {
      return { check: { id: checkId, name: row.name, status, score }, ...this.leftChecking(row.task_id, row.attempt_id, row.name, []), task: this.task(row.task_id) };
    }

    if (!passed) {
      this.proposeLearning(row.task_id, station.id, comments, "judge");
      this.failAttempt(row.task_id, row.attempt_id, station, `Check "${row.name}" failed on attempt ${row.n} (score ${score}, needs ${check.pass}):\n${comments}`);
      return { check: { id: checkId, name: row.name, status, score }, task: this.task(row.task_id) };
    }
    const run = await this.runChecks(row.task_id, row.attempt_id, idx + 1);
    return { check: { id: checkId, name: row.name, status, score }, ...run, task: this.task(row.task_id) };
  }

  /**
   * Runs the station checks from index `from`, at most once at a time per attempt. A slow command
   * check may outlive the request that started it (the MCP reply does not wait for it), so an
   * unexpected error is recorded and fails the attempt: a task never stays in "checking" silently.
   */
  private async runChecks(taskId: number, attemptId: number, from: number) {
    if (this.checksInFlight.has(attemptId)) return { checks: [], already_running: true };
    this.checksInFlight.add(attemptId);
    try {
      return await this.runChecksNow(taskId, attemptId, from);
    } catch (e) {
      const message = (e as Error).message ?? String(e);
      this.event(taskId, "checks_error", "system", { attempt_id: attemptId, error: message });
      const row = this.db.prepare("SELECT station, n, status FROM attempts WHERE id = ?").get(attemptId) as { station: string; n: number; status: string } | undefined;
      if (row && row.status === "submitted" && this.task(taskId).state === "checking") {
        const station = this.factory.stations.find((s) => s.id === row.station);
        const feedback = `Checks could not run on attempt ${row.n}: ${message}`;
        if (station) this.failAttempt(taskId, attemptId, station, feedback);
        else {
          // The station left the factory: moving the task is for a person, so it waits blocked with the reason.
          this.db.prepare("UPDATE attempts SET status = 'failed' WHERE id = ?").run(attemptId);
          this.setState(taskId, "blocked", feedback);
          this.event(taskId, "task_blocked", "system", { reason: "station removed", station: row.station });
        }
      }
      return { checks: [], error: message };
    } finally {
      this.checksInFlight.delete(attemptId);
    }
  }

  /**
   * After a restart: tasks left in "checking" with no judge check waiting and no run in flight get
   * their remaining checks run again, from after the last recorded one. Called once at serve start.
   * Returns the task ids it resumed and a promise that settles when their checks end.
   */
  resumeChecks(): { tasks: number[]; done: Promise<unknown> } {
    const stuck = this.db.prepare("SELECT id, station FROM tasks WHERE state = 'checking' ORDER BY id").all() as { id: number; station: string }[];
    const tasks: number[] = [];
    const runs: Promise<unknown>[] = [];
    for (const t of stuck) {
      const attempt = this.db
        .prepare("SELECT id, n FROM attempts WHERE task_id = ? AND station = ? AND status = 'submitted' ORDER BY id DESC LIMIT 1")
        .get(t.id, t.station) as { id: number; n: number } | undefined;
      if (!attempt || this.checksInFlight.has(attempt.id)) continue;
      const rows = this.db.prepare("SELECT name, status, output, idx FROM checks WHERE attempt_id = ? ORDER BY idx").all(attempt.id) as {
        name: string;
        status: string;
        output: string | null;
        idx: number;
      }[];
      if (rows.some((r) => r.status === "pending" || r.status === "claimed")) continue; // a judge has it
      const station = this.station(t.station);
      const failed = rows.find((r) => r.status === "failed");
      tasks.push(t.id);
      if (failed) {
        // The check failed but the server stopped before the feedback was sent.
        this.event(t.id, "checks_resumed", "system", { attempt_id: attempt.id, from: failed.idx });
        this.failAttempt(t.id, attempt.id, station, `Check "${failed.name}" failed on attempt ${attempt.n}:\n${failed.output ?? ""}`.trim());
        continue;
      }
      const from = rows.length ? Math.max(...rows.map((r) => r.idx)) + 1 : 0;
      this.event(t.id, "checks_resumed", "system", { attempt_id: attempt.id, from });
      runs.push(this.runChecks(t.id, attempt.id, from));
    }
    return { tasks, done: Promise.all(runs) };
  }

  /** The task a check belongs to (for replies that come back before the check run ends). */
  taskOfCheck(checkId: number): number | null {
    const row = this.db.prepare("SELECT a.task_id FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE c.id = ?").get(checkId) as { task_id: number } | undefined;
    return row?.task_id ?? null;
  }

  /**
   * Runs the station checks from index `from`, in order. Command checks run here;
   * a judge check is queued for another agent and pauses the run until it reports.
   */
  private async runChecksNow(taskId: number, attemptId: number, from: number) {
    const attempt = this.db.prepare("SELECT id, n, station, outputs_index_json FROM attempts WHERE id = ?").get(attemptId) as {
      id: number;
      n: number;
      station: string;
      outputs_index_json: string | null;
    };
    const station = this.station(attempt.station);
    const index = parseIndex(attempt.outputs_index_json);
    // Every declared output gets a path, sent or not, so a command check can write one (the dev template's diff).
    const dir = this.attemptDir(taskId, station.id, attempt.id);
    mkdirSync(dir, { recursive: true });
    const paths: Record<string, string> = Object.fromEntries(
      station.outputs.map((spec) => [spec.name, index[spec.name] ?? relative(this.root, join(dir, `${spec.name}.${OUTPUT_EXT[spec.kind]}`))]),
    );
    const results: { name: string; type: string; status: "passed" | "failed"; output: string }[] = [];

    for (let i = from; i < station.checks.length; i++) {
      const check = station.checks[i]!;
      if (check.type === "judge") {
        const ins = this.db
          .prepare("INSERT INTO checks (attempt_id, name, type, status, role, idx, started_at) VALUES (?, ?, 'judge', 'pending', ?, ?, ?)")
          .run(attempt.id, check.name, check.role, i, this.ts());
        const checkId = Number(ins.lastInsertRowid);
        this.event(taskId, "check_pending", "system", { check: check.name, type: "judge", role: check.role, check_id: checkId });
        return { checks: results, pending_check: { check_id: checkId, name: check.name, role: check.role } };
      }
      if (check.type !== "command" && check.type !== "holdout") continue; // other types are refused at load in this version
      const started = this.ts();
      const env: Record<string, string> = {
        TINYFAB_TASK_ID: String(taskId),
        TINYFAB_STATION: station.id,
        TINYFAB_ATTEMPT: String(attempt.n),
        TINYFAB_ATTEMPT_DIR: dir,
      };
      for (const [name, file] of Object.entries(paths)) env[`TINYFAB_OUTPUT_${envName(name)}`] = join(this.root, file);
      // Outputs of earlier stations (e.g. the build branch, for a check at the test station).
      for (const up of this.upstreamIndexes(taskId, station.id)) {
        for (const [name, file] of Object.entries(up.index)) env[`TINYFAB_UPSTREAM_${envName(up.station)}_${envName(name)}`] = join(this.root, file);
      }
      const before = Object.fromEntries(Object.entries(paths).map(([name, file]) => [name, fileStamp(join(this.root, file))]));
      if (check.type === "holdout") env.TINYFAB_HOLDOUT_DIR = expandHome(check.files);
      const r = await runCommand(check.run, { cwd: this.root, env, timeoutS: check.timeout_s });
      if (!this.isChecking(taskId, station.id)) return this.leftChecking(taskId, attempt.id, check.name, results);

      // Holdout: agents only ever see the score and the scorer's own summary, never its log.
      const verdict = check.type === "holdout" ? readVerdict(r.output, r.passed) : null;
      const passed = verdict ? verdict.pass : r.passed;
      const status = passed ? "passed" : "failed";
      const publicOutput = verdict
        ? [verdict.score != null ? `score ${verdict.score}` : null, verdict.summary || null].filter(Boolean).join(": ") || (passed ? "passed" : "failed")
        : r.output;
      const ins = this.db
        .prepare("INSERT INTO checks (attempt_id, name, type, status, score, output, private_output, run_by, idx, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'tinyfab', ?, ?, ?)")
        .run(attempt.id, check.name, check.type, status, verdict?.score ?? null, publicOutput, verdict ? r.output : null, i, started, this.ts());
      this.event(taskId, `check_${status}`, "system", {
        check: check.name,
        type: check.type,
        ...(verdict ? { score: verdict.score } : { exit_code: r.exitCode, timed_out: r.timedOut }),
        check_id: Number(ins.lastInsertRowid),
      });
      results.push({ name: check.name, type: check.type, status, output: publicOutput });
      if (passed && check.type === "command") this.pickUpWrittenOutputs(taskId, attempt.id, check.name, paths, before, index);
      if (!passed) {
        const label = verdict ? `Hidden check "${check.name}"` : `Check "${check.name}"`;
        this.failAttempt(taskId, attempt.id, station, `${label} failed on attempt ${attempt.n}:\n${publicOutput}`.trim());
        return { checks: results };
      }
    }

    if (!this.isChecking(taskId, station.id)) return { checks: results };
    this.db.prepare("UPDATE attempts SET status = 'passed' WHERE id = ?").run(attempt.id);
    this.passStation(taskId, station, "system");
    return { checks: results };
  }

  /** True while the task still waits on this station's checks (not cancelled or moved meanwhile). */
  private isChecking(taskId: number, stationId: string): boolean {
    const t = this.task(taskId);
    return t.state === "checking" && t.station === stationId;
  }

  /** A check ended after the task left "checking" (cancelled, for example): its result is not acted on. */
  private leftChecking(taskId: number, attemptId: number, check: string, results: unknown[]) {
    this.event(taskId, "check_result_ignored", "system", { attempt_id: attemptId, check, state: this.task(taskId).state });
    return { checks: results, ignored: true };
  }

  /**
   * After a passed command check: any declared output file the check created or changed is stored as
   * that output, replacing what the agent sent. The judge and the gate view then read tinyfab's version.
   */
  private pickUpWrittenOutputs(
    taskId: number,
    attemptId: number,
    checkName: string,
    paths: Record<string, string>,
    before: Record<string, string | null>,
    index: Record<string, string>,
  ) {
    const written = Object.entries(paths).filter(([name, file]) => {
      const now = fileStamp(join(this.root, file));
      return now !== null && now !== before[name];
    });
    if (!written.length) return;
    for (const [name, file] of written) index[name] = file;
    this.db.prepare("UPDATE attempts SET outputs_index_json = ? WHERE id = ?").run(JSON.stringify(index), attemptId);
    for (const [name, file] of written) {
      const chars = readFileSync(join(this.root, file), "utf8").length;
      this.event(taskId, "output_written", "system", { output: name, check: checkName, chars, attempt_id: attemptId });
    }
  }

  /** The folder of one attempt's files. The number counts every attempt at this station, across rounds. */
  private attemptDir(taskId: number, stationId: string, attemptId: number) {
    const seq = (this.db.prepare("SELECT COUNT(*) AS c FROM attempts WHERE task_id = ? AND station = ? AND id <= ?").get(taskId, stationId, attemptId) as { c: number }).c;
    return join(this.dataDir, "tasks", String(taskId), stationId, String(seq));
  }

  /**
   * Measures an attempt's cost from the agent's own Claude Code transcript, for the window from
   * claim to submit. Only for agents that passed their session id. Stores numbers only.
   */
  private async measureCost(taskId: number, attemptId: number, agentId: string) {
    const row = this.db
      .prepare("SELECT a.started_at, a.ended_at, ag.client_session FROM attempts a JOIN agents ag ON ag.id = a.agent_id WHERE a.id = ?")
      .get(attemptId) as { started_at: string; ended_at: string; client_session: string | null } | undefined;
    if (!row?.client_session) return;
    await this.recordMeasured(taskId, agentId, "attempts", attemptId, { attempt_id: attemptId }, row.client_session, row.started_at, row.ended_at);
  }

  /**
   * Measures a judge check's cost from the reviewer's own Claude Code transcript, for the window from
   * check_claim to check_report. Only for reviewers that passed their session id. Stores numbers only.
   */
  private async measureCheckCost(taskId: number, checkId: number, agentId: string) {
    const row = this.db
      .prepare("SELECT c.claimed_at, c.ended_at, ag.client_session FROM checks c JOIN agents ag ON ag.id = c.run_by WHERE c.id = ?")
      .get(checkId) as { claimed_at: string | null; ended_at: string; client_session: string | null } | undefined;
    if (!row?.client_session || !row.claimed_at) return;
    await this.recordMeasured(taskId, agentId, "checks", checkId, { check_id: checkId }, row.client_session, row.claimed_at, row.ended_at);
  }

  /** Reads one session's usage for a window, prices it, and stores it on an attempt or a check, with its event. */
  private async recordMeasured(
    taskId: number,
    agentId: string,
    table: "attempts" | "checks",
    id: number,
    ref: { attempt_id: number } | { check_id: number },
    session: string,
    from: string,
    to: string,
  ) {
    const actor = this.actorOf(agentId);
    const usage = await readSessionUsage(session, new Date(from), new Date(to), this.claudeDir ?? defaultClaudeDir());
    if (!usage.ok) {
      this.db.prepare(`UPDATE ${table} SET measured_note = ? WHERE id = ?`).run(usage.reason, id);
      this.event(taskId, "cost_not_measured", actor, { ...ref, reason: usage.reason });
      return;
    }
    const tokens = Object.fromEntries(
      Object.entries(usage.models).map(([m, t]) => [m, { input: t.input, output: t.output, cache_read: t.cache_read, cache_write: t.cache_write_5m + t.cache_write_1h }]),
    );
    const priced = priceUsage(usage.models);
    const notes: string[] = [];
    if (priced.unpriced.length) notes.push(`no price for model ${priced.unpriced.join(", ")}`);
    // Another attempt or judge check from the same session whose window overlaps this one: tokens may count twice.
    const selfAttempt = table === "attempts" ? id : -1;
    const selfCheck = table === "checks" ? id : -1;
    const overlap = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM attempts a JOIN agents ag ON ag.id = a.agent_id
                 WHERE ag.client_session = ? AND a.id != ? AND a.started_at <= ? AND COALESCE(a.ended_at, ?) >= ?)
              + (SELECT COUNT(*) FROM checks c JOIN agents ag ON ag.id = c.run_by
                 WHERE ag.client_session = ? AND c.id != ? AND c.claimed_at IS NOT NULL AND c.claimed_at <= ? AND COALESCE(c.ended_at, ?) >= ?) AS n`,
      )
      .get(session, selfAttempt, to, to, from, session, selfCheck, to, to, from) as { n: number };
    if (overlap.n) notes.push("another claim from the same session overlapped this one, so some tokens may be counted twice");
    const usd = priced.usd == null ? null : Math.round(priced.usd * 1_000_000) / 1_000_000;
    this.db
      .prepare(`UPDATE ${table} SET measured_usd = ?, measured_tokens_json = ?, measured_note = ? WHERE id = ?`)
      .run(usd, JSON.stringify(tokens), notes.length ? notes.join("; ") : null, id);
    const totals = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
    for (const t of Object.values(tokens)) {
      totals.input += t.input;
      totals.output += t.output;
      totals.cache_read += t.cache_read;
      totals.cache_write += t.cache_write;
    }
    this.event(taskId, "cost_measured", actor, { ...ref, usd, tokens: totals, messages: usage.messages });
  }

  private failAttempt(taskId: number, attemptId: number, station: Station, feedback: string) {
    this.db.prepare("UPDATE attempts SET status = 'failed' WHERE id = ?").run(attemptId);
    this.onFail(taskId, station, feedback);
    const budget = station.limits.budget_usd;
    if (budget === undefined) return;
    // Measured cost wins over reported cost for the same attempt.
    const spent = (
      this.db.prepare("SELECT COALESCE(SUM(COALESCE(measured_usd, cost_usd)), 0) AS s FROM attempts WHERE task_id = ? AND station = ?").get(taskId, station.id) as { s: number }
    ).s;
    const now = this.task(taskId);
    if (spent > budget && now.station === station.id && now.state === "queued") {
      this.setState(taskId, "blocked", `Budget of $${budget} at station "${station.id}" exceeded ($${spent.toFixed(2)} spent, measured or reported).`);
      this.event(taskId, "task_blocked", "system", { reason: "budget", spent, budget });
    }
  }

  tagFailure(actor: string, attemptId: number, cause: FailureCause, note = "") {
    if (!FAILURE_CAUSES.includes(cause)) throw new EngineError(`cause must be one of ${FAILURE_CAUSES.join(", ")}`);
    const a = this.db.prepare("SELECT id, task_id, status FROM attempts WHERE id = ?").get(attemptId) as
      | { id: number; task_id: number; status: string }
      | undefined;
    if (!a) throw new EngineError(`Unknown attempt ${attemptId}`);
    if (a.status !== "failed") throw new EngineError(`Attempt ${attemptId} did not fail (status: ${a.status})`);
    const check = this.db.prepare("SELECT id FROM checks WHERE attempt_id = ? AND status = 'failed' ORDER BY id DESC LIMIT 1").get(attemptId) as { id: number } | undefined;
    this.db.prepare("INSERT INTO failures (attempt_id, check_id, cause, note, at) VALUES (?, ?, ?, ?, ?)").run(attemptId, check?.id ?? null, cause, note, this.ts());
    this.event(a.task_id, "failure_tagged", actor, { attempt_id: attemptId, cause, note });
    return { attempt_id: attemptId, cause };
  }

  // ---------- human actions (relayed by an agent) ----------

  approve(taskId: number, note: string | undefined, viaAgentId: string) {
    this.sweep();
    const via = this.agent(viaAgentId);
    const task = this.task(taskId);
    if (task.state !== "awaiting_approval") throw new EngineError(`Task ${taskId} is ${task.state}, not awaiting approval`);
    const station = this.station(task.station);
    this.recordApproval(taskId, station.id, "approved", note, via);
    this.advance(taskId, station, `human(via ${via.name})`);
    return this.task(taskId);
  }

  reject(taskId: number, note: string, sendTo: string | undefined, viaAgentId: string) {
    this.sweep();
    const via = this.agent(viaAgentId);
    const task = this.task(taskId);
    if (task.state !== "awaiting_approval") throw new EngineError(`Task ${taskId} is ${task.state}, not awaiting approval`);
    if (!note.trim()) throw new EngineError("A rejection needs a note: it becomes the feedback for the next attempt");
    const station = this.station(task.station);
    this.recordApproval(taskId, station.id, "rejected", note, via);
    const actor = `human(via ${via.name})`;
    const target = sendTo ? this.station(sendTo).id : station.role ? station.id : this.lastWorkedStation(taskId);
    const feedback = `Rejected at "${station.id}": ${note}`;
    let learning: number | null = null;
    if (!target) {
      this.setState(taskId, "blocked", feedback);
      this.event(taskId, "task_blocked", actor, { reason: "rejected, no station to send back to" });
    } else {
      learning = this.proposeLearning(taskId, target, note, "reject");
      this.enterStation(taskId, target, feedback, actor);
    }
    // Only a learning this reject proposed or counted, never an older one from the same task.
    return { ...this.task(taskId), ...(learning !== null ? { learning_proposed: this.learning(learning) } : {}) };
  }

  unblock(taskId: number, note: string, viaAgentId: string) {
    const via = this.agent(viaAgentId);
    const task = this.task(taskId);
    if (task.state !== "blocked") throw new EngineError(`Task ${taskId} is ${task.state}, not blocked`);
    this.enterStation(taskId, task.station, note ? `Unblocked: ${note}` : task.feedback, `human(via ${via.name})`);
    return this.task(taskId);
  }

  /** HUMAN ACTION. Appends a proposed learning (or the person's rewrite of it) to its station file. */
  acceptLearning(learningId: number, text: string | undefined, viaAgentId: string) {
    const via = this.agent(viaAgentId);
    const row = this.openLearning(learningId);
    const line = text === undefined ? row.text : text.trim();
    if (!line) throw new EngineError("text must not be empty; leave it out to keep the proposed text");
    if (/[\r\n]/.test(line)) throw new EngineError("A learning is one line");
    if (line.length > LEARNING_EDIT_MAX) throw new EngineError(`text is ${line.length} characters, over the limit of ${LEARNING_EDIT_MAX}. Keep it to one short line.`);
    const actor = `human(via ${via.name})`;
    // The file is the truth: a line already there (added by hand, say) is not written twice.
    const already = readLearnings(this.root, row.station).some((l) => normalizeLearning(l) === normalizeLearning(line));
    const file = already ? learningsFile(row.station) : appendLearning(this.root, row.station, learningLine(line, row.task_id, this.ts()));
    this.db
      .prepare("UPDATE learnings SET state = 'accepted', text = ?, norm = ?, decided_at = ?, decided_by = ? WHERE id = ?")
      .run(line, normalizeLearning(line), this.ts(), actor, learningId);
    this.event(row.task_id, "learning_accepted", actor, { learning_id: learningId, station: row.station, text: line, edited: line !== row.text, file, written: !already });
    return { learning: this.learning(learningId), file };
  }

  /** HUMAN ACTION. Closes a proposed learning without writing anything; it may be proposed again later. */
  dropLearning(learningId: number, note: string | undefined, viaAgentId: string) {
    const via = this.agent(viaAgentId);
    const row = this.openLearning(learningId);
    const actor = `human(via ${via.name})`;
    this.db
      .prepare("UPDATE learnings SET state = 'dropped', decided_at = ?, decided_by = ?, note = ? WHERE id = ?")
      .run(this.ts(), actor, note?.trim() || null, learningId);
    this.event(row.task_id, "learning_dropped", actor, { learning_id: learningId, station: row.station, note: note?.trim() || null });
    return { learning: this.learning(learningId) };
  }

  /** Learnings, newest first, filtered by state, station or a task that gave the reason. */
  learnings(filter: { state?: string; station?: string; task_id?: number; limit?: number } = {}): LearningRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.state) (where.push("state = ?"), args.push(filter.state));
    if (filter.station) (where.push("station = ?"), args.push(filter.station));
    if (filter.task_id !== undefined) (where.push("EXISTS (SELECT 1 FROM json_each(task_ids_json) WHERE value = ?)"), args.push(filter.task_id));
    const rows = this.db
      .prepare(`SELECT * FROM learnings ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`)
      .all(...args, filter.limit ?? 100) as unknown as StoredLearning[];
    return rows.map(toLearning);
  }

  /** For the factory page: open proposals, and how many lines each station file holds. */
  learningSummary() {
    return {
      waiting: this.learnings({ state: "proposed" }),
      accepted: Object.fromEntries(this.factory.stations.map((s) => [s.id, readLearnings(this.root, s.id).length])),
    };
  }

  cancel(actor: string, taskId: number, reason: string) {
    const task = this.task(taskId);
    if (task.state === "done" || task.state === "cancelled") throw new EngineError(`Task ${taskId} is already ${task.state}`);
    if (task.state === "working") this.endAttempt(taskId, task.station, "cancelled");
    this.db
      .prepare("UPDATE checks SET status = 'cancelled', lease_until = NULL WHERE status IN ('pending', 'claimed') AND attempt_id IN (SELECT id FROM attempts WHERE task_id = ?)")
      .run(taskId);
    this.db.prepare("UPDATE tasks SET state = 'cancelled', claimed_by = NULL, lease_until = NULL, updated_at = ? WHERE id = ?").run(this.ts(), taskId);
    this.event(taskId, "task_cancelled", actor, { reason });
    return this.task(taskId);
  }

  /**
   * What a human needs to decide at a gate, on one screen: the card the last agent wrote,
   * every latest check result (from tinyfab, not from the agent), the size of the change and the human's own notes.
   */
  gateView(taskId: number) {
    const task = this.task(taskId);
    const latest = this.latestPassed(taskId);
    const read = (file: string) => this.readRel(file, "");
    let card: {
      station: string;
      by: string | null;
      sections: Record<string, string>;
      impact: Impact | null;
      work: { name: string; text: string }[];
    } | null = null;
    let size: { files: number; added: number; removed: number } | null = null;
    for (const a of latest) {
      const index = parseIndex(a.outputs_index_json);
      const station = this.factory.stations.find((s) => s.id === a.station);
      if (index[DECISION_OUTPUT]) {
        // Short text outputs next to the card (the post, the verdict) so the human reads the work, not only a summary of it.
        const work = (station?.outputs ?? [])
          .filter((o) => o.kind === "text" && o.name !== DECISION_OUTPUT && index[o.name])
          .map((o) => ({ name: o.name, text: read(index[o.name]!) }))
          .filter((o) => o.text.length <= 2000);
        // Old cards (before Impact) are only parsed here, never re-checked: they still show.
        const sections = parseCard(read(index[DECISION_OUTPUT]));
        card = { station: a.station, by: a.agent, sections, impact: parseImpact(sections.Impact), work };
      }
      const diff = station?.outputs.find((o) => o.kind === "diff");
      if (diff && index[diff.name]) size = diffSize(read(index[diff.name]));
    }
    const checks = latest.flatMap((a) =>
      (this.db.prepare("SELECT name, type, status, score FROM checks WHERE attempt_id = ? ORDER BY idx, id").all(a.id) as {
        name: string;
        type: string;
        status: string;
        score: number | null;
      }[]).map((c) => ({ station: a.station, ...c })),
    );
    return {
      task: { id: task.id, title: task.title, brief: task.brief, station: task.station, state: task.state },
      card,
      checks,
      all_checks_passed: checks.length > 0 && checks.every((c) => c.status === "passed"),
      size,
      your_notes: this.humanNotes(taskId),
    };
  }

  /** The latest passed attempt at each station this task went through, oldest first. */
  private latestPassed(taskId: number) {
    return this.db
      .prepare(
        `SELECT a.id, a.station, a.outputs_index_json, ag.name AS agent FROM attempts a LEFT JOIN agents ag ON ag.id = a.agent_id
         WHERE a.id IN (SELECT MAX(id) FROM attempts WHERE task_id = ? AND status = 'passed' GROUP BY station) ORDER BY a.id`,
      )
      .all(taskId) as { id: number; station: string; outputs_index_json: string | null; agent: string | null }[];
  }

  /**
   * What a board card needs from a gate: the first line of the Recommendation and whether every
   * latest check passed. Reads only the decision file and one count query, unlike gateView, which
   * also reads the work and the whole diff.
   */
  private gateSummary(taskId: number): { recommendation: string | null; all_checks_passed: boolean } {
    const latest = this.latestPassed(taskId);
    let recommendation: string | null = null;
    for (const a of latest) {
      const file = parseIndex(a.outputs_index_json)[DECISION_OUTPUT];
      if (file) recommendation = firstPlainLine(parseCard(this.readRel(file, "")).Recommendation);
    }
    const ids = latest.map((a) => a.id);
    const counts = ids.length
      ? (this.db
          .prepare(`SELECT COUNT(*) AS n, SUM(status = 'passed') AS passed FROM checks WHERE attempt_id IN (${ids.map(() => "?").join(",")})`)
          .get(...ids) as { n: number; passed: number | null })
      : { n: 0, passed: 0 };
    return { recommendation, all_checks_passed: counts.n > 0 && counts.passed === counts.n };
  }

  // ---------- read models for the UI (read-only) ----------

  /** Tasks for the board: active ones plus the most recent finished ones. */
  board(doneLimit = 30) {
    this.sweep();
    const rows = this.db
      .prepare(
        `SELECT t.*, ag.name AS agent_name,
                (SELECT MAX(at) FROM events e WHERE e.task_id = t.id AND e.type = 'task_entered_station') AS entered_at,
                (SELECT COUNT(*) FROM attempts a WHERE a.task_id = t.id AND a.status != 'working') AS attempts_total,
                (SELECT name FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE a.task_id = t.id AND c.status IN ('pending', 'claimed') LIMIT 1) AS waiting_check,
                p.at AS progress_at,
                json_extract(p.payload_json, '$.note') AS progress_note
         FROM tasks t LEFT JOIN agents ag ON ag.id = t.claimed_by
         -- The latest progress note of the current attempt: after the latest claim, so a note never
         -- carries over to the next attempt.
         LEFT JOIN events p ON p.id = (
           SELECT e.id FROM events e WHERE e.task_id = t.id AND e.type = 'task_progress'
             AND e.id > COALESCE((SELECT MAX(c.id) FROM events c WHERE c.task_id = t.id AND c.type = 'task_claimed'), 0)
           ORDER BY e.id DESC LIMIT 1)
         WHERE t.state NOT IN ('done', 'cancelled')
            OR t.id IN (SELECT id FROM tasks WHERE state IN ('done', 'cancelled') ORDER BY updated_at DESC LIMIT ?)
         ORDER BY t.priority DESC, t.id DESC`,
      )
      .all(doneLimit);
    const tasks = (rows as { id: number; state: string }[]).map((t) => {
      return t.state === "awaiting_approval" ? { ...t, ...this.gateSummary(t.id) } : t;
    });
    const waiting = (this.db.prepare("SELECT COUNT(*) AS n FROM learnings WHERE state = 'proposed'").get() as { n: number }).n;
    return { stations: this.factory.stations.map((s) => ({ id: s.id, role: s.role ?? null, gate: s.gate, description: s.description ?? null })), tasks, learnings_waiting: waiting };
  }

  /** One task with output contents, checks, approvals and its full trace, agent ids resolved to names. */
  taskView(taskId: number) {
    const detail = this.getTask(taskId);
    const names = new Map((this.db.prepare("SELECT id, name FROM agents").all() as { id: string; name: string }[]).map((a) => [a.id, a.name]));
    const MAX = 100_000;
    // Holdout logs are shown to the local human only; no MCP tool returns them.
    const privateOf = (checkId: number) => (this.db.prepare("SELECT private_output FROM checks WHERE id = ?").get(checkId) as { private_output: string | null }).private_output;
    const attempts = detail.attempts.map((a) => {
      const files = (a.outputs ?? {}) as Record<string, string>;
      const contents = Object.fromEntries(
        Object.entries(files).map(([name, file]) => {
          const text = this.readRel(file);
          return [name, { file, text: text.length > MAX ? text.slice(0, MAX) + "\n[truncated]" : text }];
        }),
      );
      return {
        ...a,
        agent_name: names.get(String((a as Record<string, unknown>).agent_id)) ?? String((a as Record<string, unknown>).agent_id),
        outputs: contents,
        checks: (a.checks as Record<string, unknown>[]).map((c) => ({ ...c, private_output: c.type === "holdout" ? privateOf(Number(c.id)) : undefined, run_by_name: c.run_by === "tinyfab" ? "tinyfab" : names.get(String(c.run_by)) ?? c.run_by ?? null })),
      };
    });
    return {
      task: detail.task,
      found_in: detail.found_in,
      follow_ups: detail.follow_ups,
      gate: this.gateView(taskId),
      attempts,
      approvals: detail.approvals,
      learnings: detail.learnings,
      trace: this.trace(taskId),
    };
  }

  metrics() {
    this.sweep();
    return computeMetrics(this.db, this.factory, this.now());
  }

  factoryVersions(limit = 20) {
    return this.db.prepare("SELECT id, at, hash, reason FROM factory_versions ORDER BY id DESC LIMIT ?").all(limit);
  }

  recentEvents(limit = 50) {
    return (this.db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?").all(limit) as { payload_json: string | null }[]).map((r) => ({
      ...r,
      payload: r.payload_json ? JSON.parse(r.payload_json) : null,
      payload_json: undefined,
    }));
  }

  // ---------- internals ----------

  private onFail(taskId: number, station: Station, feedback: string) {
    const task = this.task(taskId);
    const limit = Math.min(1 + station.on_fail.retry, station.limits.max_attempts ?? Infinity);
    if (task.station_attempts < limit) {
      this.setState(taskId, "queued", feedback);
      this.event(taskId, "task_retry", "system", { station: station.id, attempts: task.station_attempts, limit });
    } else if (station.on_fail.then === "block") {
      this.setState(taskId, "blocked", feedback);
      this.event(taskId, "task_blocked", "system", { reason: "max attempts", station: station.id, attempts: task.station_attempts });
    } else {
      this.enterStation(taskId, station.on_fail.then, feedback, "system");
    }
  }

  private passStation(taskId: number, station: Station, actor: string) {
    if (station.gate === "human") {
      this.setState(taskId, "awaiting_approval", null);
      this.event(taskId, "awaiting_approval", "system", { station: station.id });
    } else {
      this.advance(taskId, station, actor);
    }
  }

  private advance(taskId: number, from: Station, actor: string) {
    this.enterStation(taskId, this.nextOf(from), null, actor);
  }

  /** Puts a task at the start of a station (or done). Human-only stations wait for approval. */
  private enterStation(taskId: number, stationId: string, feedback: string | null, actor: string) {
    const at = this.ts();
    if (stationId === DONE) {
      this.db
        .prepare("UPDATE tasks SET state = 'done', claimed_by = NULL, lease_until = NULL, feedback = NULL, updated_at = ? WHERE id = ?")
        .run(at, taskId);
      this.event(taskId, "task_done", actor, {});
      return;
    }
    const station = this.station(stationId);
    const state: TaskState = station.role ? "queued" : "awaiting_approval";
    this.db
      .prepare("UPDATE tasks SET station = ?, state = ?, station_attempts = 0, claimed_by = NULL, lease_until = NULL, feedback = ?, updated_at = ? WHERE id = ?")
      .run(station.id, state, feedback, at, taskId);
    this.event(taskId, "task_entered_station", actor, { station: station.id, state });
  }

  private nextOf(s: Station): string {
    if (s.next) return s.next;
    const i = this.factory.stations.findIndex((x) => x.id === s.id);
    return this.factory.stations[i + 1]?.id ?? DONE;
  }

  private lastWorkedStation(taskId: number): string | null {
    const row = this.db.prepare("SELECT station FROM attempts WHERE task_id = ? ORDER BY id DESC LIMIT 1").get(taskId) as { station: string } | undefined;
    return row && this.factory.stations.some((s) => s.id === row.station && s.role) ? row.station : null;
  }

  /** Returns expired leases to the queue. */
  private sweep() {
    const now = this.ts();
    const lapsed = this.db
      .prepare("SELECT c.id, c.name, c.run_by, a.task_id FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE c.status = 'claimed' AND c.lease_until < ?")
      .all(now) as { id: number; name: string; run_by: string; task_id: number }[];
    for (const c of lapsed) {
      this.db.prepare("UPDATE checks SET status = 'pending', run_by = NULL, lease_until = NULL WHERE id = ?").run(c.id);
      this.event(c.task_id, "check_lease_expired", "system", { check: c.name, check_id: c.id, agent_id: c.run_by });
    }
    const expired = this.db.prepare("SELECT id, station, claimed_by FROM tasks WHERE state = 'working' AND lease_until < ?").all(now) as {
      id: number;
      station: string;
      claimed_by: string;
    }[];
    for (const t of expired) {
      this.endAttempt(t.id, t.station, "expired");
      this.setState(t.id, "queued", "Previous attempt's lease expired without a submit.");
      this.event(t.id, "lease_expired", "system", { agent_id: t.claimed_by });
    }
  }

  /**
   * An agent's MCP session ended (it closed, or its connection dropped and did not come back).
   * Its working tasks go back to the queue and its claimed judge checks back to pending, like an
   * expired lease, with attempts and history kept. Agents with nothing claimed write no event.
   */
  sessionClosed(agentIds: string[], reason: string) {
    const released: { tasks: number[]; checks: number[] } = { tasks: [], checks: [] };
    for (const agentId of new Set(agentIds)) {
      const checks = this.db
        .prepare("SELECT c.id, c.name, a.task_id FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE c.status = 'claimed' AND c.run_by = ?")
        .all(agentId) as { id: number; name: string; task_id: number }[];
      for (const c of checks) {
        this.db.prepare("UPDATE checks SET status = 'pending', run_by = NULL, lease_until = NULL WHERE id = ?").run(c.id);
        this.event(c.task_id, "check_session_closed", "system", { check: c.name, check_id: c.id, agent_id: agentId, reason });
        released.checks.push(c.id);
      }
      const tasks = this.db.prepare("SELECT id, station FROM tasks WHERE state = 'working' AND claimed_by = ?").all(agentId) as {
        id: number;
        station: string;
      }[];
      for (const t of tasks) {
        this.endAttempt(t.id, t.station, "session_closed");
        this.setState(t.id, "queued", "Previous attempt's session closed without a submit.");
        this.event(t.id, "session_closed", "system", { agent_id: agentId, reason });
        released.tasks.push(t.id);
      }
    }
    return released;
  }

  private ownedWorking(agentId: string, taskId: number): TaskRow {
    this.sweep();
    this.agent(agentId);
    const task = this.task(taskId);
    if (task.state !== "working" || task.claimed_by !== agentId) {
      throw new EngineError(`Task ${taskId} is not claimed by you (state: ${task.state}). Its lease may have expired; claim again.`);
    }
    return task;
  }

  private endAttempt(taskId: number, station: string, status: string) {
    this.db
      .prepare("UPDATE attempts SET status = ?, ended_at = ? WHERE task_id = ? AND station = ? AND status = 'working'")
      .run(status, this.ts(), taskId, station);
  }

  private setState(taskId: number, state: TaskState, feedback: string | null) {
    this.db
      .prepare("UPDATE tasks SET state = ?, claimed_by = NULL, lease_until = NULL, feedback = ?, updated_at = ? WHERE id = ?")
      .run(state, feedback, this.ts(), taskId);
  }

  private recordApproval(taskId: number, station: string, decision: string, note: string | undefined, via: AgentRow) {
    this.db
      .prepare("INSERT INTO approvals (task_id, station, decision, note, actor, via_agent_id, at) VALUES (?, ?, ?, ?, 'human', ?, ?)")
      .run(taskId, station, decision, note ?? null, via.id, this.ts());
    this.event(taskId, `task_${decision}`, `human(via ${via.name})`, { station, note: note ?? null });
  }

  private writeOutputs(dir: string, station: Station, outputs: Record<string, string>, evidence: Evidence[]) {
    mkdirSync(dir, { recursive: true });
    const index: Record<string, string> = {};
    for (const spec of station.outputs) {
      const value = outputs[spec.name];
      if (value === undefined) continue;
      const file = join(dir, `${spec.name}.${OUTPUT_EXT[spec.kind]}`);
      writeFileSync(file, value);
      index[spec.name] = relative(this.root, file);
    }
    if (evidence.length) writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence, null, 2));
    return index;
  }

  /** Notes humans left when approving or rejecting this task: they often carry conditions for the next station. */
  private humanNotes(taskId: number) {
    return this.db
      .prepare("SELECT station, decision, note, at FROM approvals WHERE task_id = ? AND note IS NOT NULL AND note != '' ORDER BY id")
      .all(taskId);
  }

  /** Output files (paths relative to the root) of the latest passed attempt at every other station this task went through. */
  private upstreamIndexes(taskId: number, stationId: string) {
    const rows = this.db
      .prepare(
        `SELECT station, outputs_index_json FROM attempts WHERE id IN (
           SELECT MAX(id) FROM attempts WHERE task_id = ? AND station != ? AND status = 'passed' GROUP BY station)
         ORDER BY id`,
      )
      .all(taskId, stationId) as { station: string; outputs_index_json: string | null }[];
    return rows.map((r) => ({ station: r.station, index: parseIndex(r.outputs_index_json) }));
  }

  /** Outputs of the latest passed attempt at every other station this task went through (e.g. the approved plan). */
  private upstreamOutputs(taskId: number, stationId: string) {
    return this.upstreamIndexes(taskId, stationId).map(({ station, index }) => ({ station, outputs: this.readOutputs(index) }));
  }

  private previousAttempts(taskId: number, stationId: string) {
    const attempts = this.db
      .prepare("SELECT id, n, status, outputs_index_json FROM attempts WHERE task_id = ? AND station = ? AND status != 'working' ORDER BY id")
      .all(taskId, stationId) as { id: number; n: number; status: string; outputs_index_json: string | null }[];
    return attempts.map((a) => ({
      attempt_id: a.id,
      n: a.n,
      status: a.status,
      outputs: a.outputs_index_json ? JSON.parse(a.outputs_index_json) : null,
      checks: this.db.prepare("SELECT name, status, output FROM checks WHERE attempt_id = ? ORDER BY id").all(a.id),
    }));
  }

  /** A file under the project root as text, or `missing` when it is not there. */
  private readRel(file: string, missing = "(missing file)"): string {
    const p = join(this.root, file);
    return existsSync(p) ? readFileSync(p, "utf8") : missing;
  }

  /** The contents of every output in an index. */
  private readOutputs(index: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(index).map(([name, file]) => [name, this.readRel(file)]));
  }

  private instructionsOf(s: Station): string | null {
    if (!s.instructions) return null;
    if (looksLikePath(s.instructions)) {
      return this.readRel(s.instructions, `(missing file ${s.instructions})`);
    }
    return s.instructions;
  }

  private guidesFor(role: string) {
    return this.factory.guides
      .filter((g) => !g.for || g.for.includes(role))
      .map((g) => ({ path: g.path, content: this.readRel(g.path) }));
  }

  /** A station's accepted learnings, as a guide, when its file exists. */
  private learningGuides(stationId: string) {
    const path = learningsFile(stationId);
    return existsSync(join(this.root, path)) ? [{ path, content: this.readRel(path) }] : [];
  }

  /**
   * Turns a reason into a proposed learning for a station. A reason already in the station file is
   * skipped; one that matches an open proposal from another task adds to its `seen` count (one per
   * task, so a retry repeating the reason counts nothing) instead of a new row. Built by tinyfab from
   * the text, never by a model, and never written to a file here. Returns the id it created or
   * counted, or null when it did neither.
   */
  private proposeLearning(taskId: number, stationId: string, reason: string, source: LearningSource): number | null {
    const text = learningText(reason);
    if (!text) return null;
    const norm = normalizeLearning(text);
    if (!norm || readLearnings(this.root, stationId).some((l) => normalizeLearning(l) === norm)) return null;
    const open = this.db
      .prepare("SELECT id, seen, task_ids_json FROM learnings WHERE state = 'proposed' AND station = ? AND norm = ?")
      .get(stationId, norm) as { id: number; seen: number; task_ids_json: string } | undefined;
    if (open) {
      const ids = JSON.parse(open.task_ids_json) as number[];
      if (ids.includes(taskId)) return null;
      ids.push(taskId);
      this.db.prepare("UPDATE learnings SET seen = ?, task_ids_json = ? WHERE id = ?").run(ids.length, JSON.stringify(ids), open.id);
      this.event(taskId, "learning_seen_again", "system", { learning_id: open.id, station: stationId, source, seen: ids.length });
      return open.id;
    }
    const res = this.db
      .prepare("INSERT INTO learnings (station, text, norm, state, source, task_id, seen, task_ids_json, created_at) VALUES (?, ?, ?, 'proposed', ?, ?, 1, ?, ?)")
      .run(stationId, text, norm, source, taskId, JSON.stringify([taskId]), this.ts());
    const id = Number(res.lastInsertRowid);
    this.event(taskId, "learning_proposed", "system", { learning_id: id, station: stationId, source, text });
    return id;
  }

  private learning(id: number): LearningRow {
    const row = this.db.prepare("SELECT * FROM learnings WHERE id = ?").get(id) as unknown as StoredLearning | undefined;
    if (!row) throw new EngineError(`Unknown learning ${id}`);
    return toLearning(row);
  }

  private openLearning(id: number): LearningRow {
    const row = this.learning(id);
    if (row.state !== "proposed") throw new EngineError(`Learning ${id} is already ${row.state}`);
    return row;
  }

  private leaseUntil(s: Station): string {
    const min = s.limits.lease_minutes ?? DEFAULT_LEASE_MIN;
    return new Date(this.now().getTime() + min * 60_000).toISOString();
  }

  private station(id: string): Station {
    const s = this.factory.stations.find((x) => x.id === id);
    if (!s) throw new EngineError(`Unknown station "${id}"`);
    return s;
  }

  private task(id: number): TaskRow {
    const t = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
    if (!t) throw new EngineError(`Unknown task ${id}`);
    return t;
  }

  private ts(): string {
    return this.now().toISOString();
  }

  private event(taskId: number | null, type: string, actor: string, payload: unknown) {
    const res = this.db
      .prepare("INSERT INTO events (at, task_id, type, actor, payload_json) VALUES (?, ?, ?, ?, ?)")
      .run(this.ts(), taskId, type, actor, JSON.stringify(payload));
    const e = { id: Number(res.lastInsertRowid), type, task_id: taskId };
    for (const fn of this.listeners) fn(e);
  }
}

type StoredLearning = Omit<LearningRow, "task_ids"> & { task_ids_json: string; norm: string };

/** A learnings row as readers see it: task ids parsed, the compare form left out. */
function toLearning({ task_ids_json, norm: _norm, ...r }: StoredLearning): LearningRow {
  return { ...r, task_ids: JSON.parse(task_ids_json) as number[] };
}

/** The first non-blank line of a card section, without list marks, emphasis or code ticks; null when empty. */
function firstPlainLine(text: string | undefined): string | null {
  const line = (text ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").replace(/[*_`]/g, "").trim()).find(Boolean);
  return line ?? null;
}

/** An attempt's output index (output name to file path, relative to the root); empty when there is none. */
function parseIndex(json: unknown): Record<string, string> {
  return json ? (JSON.parse(String(json)) as Record<string, string>) : {};
}

/** Modification time and content hash of a file, or null when it does not exist: tells whether a check wrote it. */
function fileStamp(path: string): string | null {
  if (!existsSync(path)) return null;
  const mtime = statSync(path, { bigint: true }).mtimeNs;
  return `${mtime}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

/** An output or station name as it appears in an environment variable: `release-notes` becomes `RELEASE_NOTES`. */
function envName(name: string) {
  return name.toUpperCase().replace(/-/g, "_");
}

/** Reads a holdout scorer's verdict: the last stdout line that is JSON {pass, score?, summary?}. */
function readVerdict(output: string, exitOk: boolean): { pass: boolean; score: number | null; summary: string } {
  const lines = output.trim().split("\n").reverse();
  for (const line of lines) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && typeof v.pass === "boolean") {
        return { pass: v.pass && exitOk, score: typeof v.score === "number" ? v.score : null, summary: typeof v.summary === "string" ? v.summary.slice(0, 500) : "" };
      }
    } catch {
      // not JSON, keep looking
    }
  }
  return { pass: false, score: null, summary: exitOk ? "scorer printed no verdict line" : "scorer failed" };
}

export const DECISION_FORMAT = `Write the \`decision\` output as a short decision card for the human, in this exact shape (plain words, a few lines each):

## Impact
- For you: one line on what a person using the product sees or does differently.
- Code: one line on which parts of the code change, and how big.
- Other: one line on docs, data, other agents or risk to running work. "none" is a fine answer.

## What changes
One or two sentences: what is different for the user if this is approved.

## Your conditions
Each condition the human set (see human_notes), each marked "met" or "not met" with the proof in a few words. "None" if there were none.

## Risk
Low, medium or high, and why in one line. What could go wrong, and how easy it is to undo.

## Recommendation
"Approve" or "Reject", and the one reason that matters most.`;

/** Splits a decision card into its sections by heading (any # level), keyed by the canonical section name. */
export function parseCard(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const line of text.split("\n")) {
    const h = /^#{1,6}\s*(.+?)\s*#*\s*$/.exec(line);
    const name = h ? DECISION_SECTIONS.find((n) => n.toLowerCase() === h[1]!.toLowerCase().replace(/:$/, "")) : undefined;
    if (name) {
      current = name;
      out[name] = "";
    } else if (current) {
      out[current] += line + "\n";
    }
  }
  for (const k of Object.keys(out)) {
    out[k] = out[k]!.trim();
    if (!out[k]) delete out[k];
  }
  return out;
}

export interface Impact {
  for_you: string;
  code: string;
  other: string;
}

const IMPACT_LABELS: [keyof Impact, RegExp][] = [
  ["for_you", /^for you$/i],
  ["code", /^code$/i],
  ["other", /^other$/i],
];

/**
 * Reads the three labelled lines of an Impact section ("- For you: ...", "- Code: ...", "- Other: ...").
 * Returns null when any of the three is missing, so free text is shown as it is.
 */
export function parseImpact(text: string | undefined): Impact | null {
  if (!text) return null;
  const out: Partial<Impact> = {};
  for (const line of text.split("\n")) {
    const m = /^\s*(?:[-*]\s+)?(?:\*\*)?([^:*]+?)(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = IMPACT_LABELS.find(([, re]) => re.test(m[1]!.trim()))?.[0];
    const value = m[2]!.trim();
    if (key && value && out[key] === undefined) out[key] = value;
  }
  return out.for_you && out.code && out.other ? (out as Impact) : null;
}

export function diffSize(diff: string): { files: number; added: number; removed: number } {
  let files = 0;
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) {
      files++;
      inHunk = false;
    } else if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk && (line.startsWith("--- ") || line.startsWith("+++ "))) continue; // a file header
    else if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { files, added, removed };
}
