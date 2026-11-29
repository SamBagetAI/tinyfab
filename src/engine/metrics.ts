import type { Db } from "../store/db.js";
import type { Factory } from "../factory/schema.js";

/**
 * Factory metrics, computed only from what the store recorded. Cost comes in two kinds kept apart:
 * measured (by tinyfab, from the agent's own Claude Code transcript) and reported (by the agent).
 */
export function computeMetrics(db: Db, factory: Factory, now = new Date()) {
  const all = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[];

  const byState = Object.fromEntries(
    all<{ state: string; n: number }>("SELECT state, COUNT(*) AS n FROM tasks GROUP BY state").map((r) => [r.state, r.n]),
  );
  const tasksTotal = Object.values(byState).reduce((a, b) => a + b, 0);
  const done = byState.done ?? 0;

  // Throughput: tasks done per day, last 14 days (UTC days).
  const days: { day: string; done: number }[] = [];
  const doneByDay = new Map(
    all<{ day: string; n: number }>("SELECT substr(at, 1, 10) AS day, COUNT(*) AS n FROM events WHERE type = 'task_done' GROUP BY day").map((r) => [r.day, r.n]),
  );
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    days.push({ day: d, done: doneByDay.get(d) ?? 0 });
  }

  // Time per station: from entering a station to the next station change, done or cancel.
  const moves = all<{ task_id: number; type: string; at: string; payload_json: string }>(
    "SELECT task_id, type, at, payload_json FROM events WHERE task_id IS NOT NULL AND type IN ('task_entered_station', 'task_done', 'task_cancelled') ORDER BY task_id, id",
  );
  const durations = new Map<string, number[]>();
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i]!;
    if (m.type !== "task_entered_station") continue;
    const station = JSON.parse(m.payload_json).station as string;
    const next = moves[i + 1];
    if (!next || next.task_id !== m.task_id) continue; // still there
    const ms = Date.parse(next.at) - Date.parse(m.at);
    durations.set(station, [...(durations.get(station) ?? []), ms]);
  }

  const attemptStats = new Map(
    all<{ station: string; submitted: number; passed: number; failed: number; cost: number | null; measured: number | null; unreported: number }>(
      `SELECT station,
              SUM(status IN ('submitted', 'passed', 'failed')) AS submitted,
              SUM(status = 'passed') AS passed,
              SUM(status = 'failed') AS failed,
              SUM(cost_usd) AS cost,
              SUM(measured_usd) AS measured,
              SUM(status IN ('submitted', 'passed', 'failed') AND cost_usd IS NULL AND measured_usd IS NULL) AS unreported
       FROM attempts GROUP BY station`,
    ).map((r) => [r.station, r]),
  );
  const stateCounts = all<{ station: string; state: string; n: number }>("SELECT station, state, COUNT(*) AS n FROM tasks GROUP BY station, state");

  const stations = factory.stations.map((s) => {
    const d = durations.get(s.id) ?? [];
    const a = attemptStats.get(s.id);
    return {
      id: s.id,
      role: s.role ?? null,
      gate: s.gate,
      now: Object.fromEntries(stateCounts.filter((c) => c.station === s.id && c.state !== "done" && c.state !== "cancelled").map((c) => [c.state, c.n])),
      visits: d.length,
      avg_minutes: d.length ? round(d.reduce((x, y) => x + y, 0) / d.length / 60_000, 1) : null,
      attempts: a?.submitted ?? 0,
      first_try_pass_rate: firstTryRate(db, s.id),
      cost_usd: a?.cost != null ? round(a.cost, 4) : null,
      reported_usd: a?.cost != null ? round(a.cost, 4) : null,
      measured_usd: a?.measured != null ? round(a.measured, 4) : null,
    };
  });

  const checks = all<{ station: string; name: string; type: string; runs: number; passed: number; failed: number; avg_score: number | null }>(
    `SELECT a.station, c.name, c.type, COUNT(*) AS runs, SUM(c.status = 'passed') AS passed, SUM(c.status = 'failed') AS failed,
            AVG(c.score) AS avg_score
     FROM checks c JOIN attempts a ON a.id = c.attempt_id
     WHERE c.status IN ('passed', 'failed')
     GROUP BY a.station, c.name, c.type ORDER BY a.station, MIN(c.idx)`,
  ).map((c) => ({ ...c, pass_rate: c.runs ? round(c.passed / c.runs, 2) : null, avg_score: c.avg_score == null ? null : round(c.avg_score, 1) }));

  const tagged = all<{ cause: string; n: number }>("SELECT cause, COUNT(*) AS n FROM failures GROUP BY cause");
  const failedAttempts = (db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE status = 'failed'").get() as { n: number }).n;
  const taggedAttempts = (db.prepare("SELECT COUNT(DISTINCT attempt_id) AS n FROM failures").get() as { n: number }).n;

  const approvals = Object.fromEntries(
    all<{ decision: string; n: number }>("SELECT decision, COUNT(*) AS n FROM approvals GROUP BY decision").map((r) => [r.decision, r.n]),
  );
  const approvalsTotal = Object.values(approvals).reduce((a, b) => a + b, 0);

  const agents = all<{ name: string; roles_json: string; last_seen: string; attempts: number; graded: number; cost: number | null; measured: number | null }>(
    `SELECT ag.name, ag.roles_json, MAX(ag.last_seen) AS last_seen,
            (SELECT COUNT(*) FROM attempts a JOIN agents x ON x.id = a.agent_id WHERE x.name = ag.name AND a.status != 'working') AS attempts,
            (SELECT COUNT(*) FROM checks c JOIN agents x ON x.id = c.run_by WHERE x.name = ag.name AND c.status IN ('passed', 'failed')) AS graded,
            (SELECT SUM(a.cost_usd) FROM attempts a JOIN agents x ON x.id = a.agent_id WHERE x.name = ag.name) AS cost,
            (SELECT SUM(a.measured_usd) FROM attempts a JOIN agents x ON x.id = a.agent_id WHERE x.name = ag.name) AS measured
     FROM agents ag GROUP BY ag.name ORDER BY last_seen DESC`,
  ).map((a) => ({
    name: a.name,
    roles: JSON.parse(a.roles_json) as string[],
    last_seen: a.last_seen,
    attempts: a.attempts,
    graded: a.graded,
    cost_usd: a.cost == null ? null : round(a.cost, 4),
    reported_usd: a.cost == null ? null : round(a.cost, 4),
    measured_usd: a.measured == null ? null : round(a.measured, 4),
  }));

  const cost = db
    .prepare(
      `SELECT SUM(cost_usd) AS total, SUM(measured_usd) AS measured, SUM(cost_usd IS NULL) AS unreported,
              SUM(measured_usd IS NOT NULL) AS measured_n, SUM(cost_usd IS NULL AND measured_usd IS NULL) AS neither, COUNT(*) AS n
       FROM attempts WHERE status != 'working'`,
    )
    .get() as { total: number | null; measured: number | null; unreported: number | null; measured_n: number | null; neither: number | null; n: number };

  return {
    tasks: { total: tasksTotal, by_state: byState, done },
    throughput: days,
    stations,
    checks,
    failures: { failed_attempts: failedAttempts, tagged: Object.fromEntries(tagged.map((t) => [t.cause, t.n])), untagged: failedAttempts - taggedAttempts },
    human: { approvals, touchpoints_per_done_task: done ? round(approvalsTotal / done, 1) : null },
    cost: {
      measured_usd: cost.measured == null ? null : round(cost.measured, 4),
      reported_usd: cost.total == null ? null : round(cost.total, 4),
      attempts: cost.n,
      measured_attempts: cost.measured_n ?? 0,
      unreported_attempts: cost.unreported ?? 0,
      attempts_without_cost: cost.neither ?? 0,
    },
    agents,
  };
}

function firstTryRate(db: Db, station: string): number | null {
  // Share of station visits (rounds) whose first attempt passed every check.
  const rows = db.prepare("SELECT status FROM attempts WHERE station = ? AND n = 1 AND status IN ('passed', 'failed')").all(station) as { status: string }[];
  if (!rows.length) return null;
  return round(rows.filter((r) => r.status === "passed").length / rows.length, 2);
}

function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
