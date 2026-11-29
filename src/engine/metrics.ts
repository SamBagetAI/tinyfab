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

  // Passed today, per station: in the server's local time zone, so "today" matches the person's day.
  const today = localDay(now);
  const passedToday = new Map<string, number>();
  for (const r of all<{ station: string; ended_at: string | null }>("SELECT station, ended_at FROM attempts WHERE status = 'passed'")) {
    if (r.ended_at && localDay(new Date(r.ended_at)) === today) passedToday.set(r.station, (passedToday.get(r.station) ?? 0) + 1);
  }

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
      passed_today: passedToday.get(s.id) ?? 0,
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

  // Judged attempts per agent name, newest first, for the shipped count and the first-try streak.
  const judged = new Map<string, { n: number; status: string }[]>();
  for (const r of all<{ name: string; n: number; status: string }>(
    `SELECT x.name, a.n, a.status FROM attempts a JOIN agents x ON x.id = a.agent_id
     WHERE a.status IN ('passed', 'failed') ORDER BY COALESCE(a.ended_at, a.started_at) DESC, a.id DESC`,
  )) {
    judged.set(r.name, [...(judged.get(r.name) ?? []), r]);
  }
  const agents = all<{ name: string; roles_json: string; last_seen: string; attempts: number; graded: number; cost: number | null; measured: number | null }>(
    `SELECT ag.name, ag.roles_json, MAX(ag.last_seen) AS last_seen,
            (SELECT COUNT(*) FROM attempts a JOIN agents x ON x.id = a.agent_id WHERE x.name = ag.name AND a.status != 'working') AS attempts,
            (SELECT COUNT(*) FROM checks c JOIN agents x ON x.id = c.run_by WHERE x.name = ag.name AND c.status IN ('passed', 'failed')) AS graded,
            (SELECT SUM(a.cost_usd) FROM attempts a JOIN agents x ON x.id = a.agent_id WHERE x.name = ag.name) AS cost,
            (SELECT SUM(m) FROM (SELECT a.measured_usd AS m FROM attempts a JOIN agents x ON x.id = a.agent_id WHERE x.name = ag.name
                                 UNION ALL SELECT c.measured_usd FROM checks c JOIN agents x ON x.id = c.run_by WHERE x.name = ag.name)) AS measured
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
    shipped: (judged.get(a.name) ?? []).filter((x) => x.status === "passed").length,
    first_try_streak: firstTryStreak(judged.get(a.name) ?? []),
  }));

  const cost = db
    .prepare(
      `SELECT SUM(cost_usd) AS total, SUM(measured_usd) AS measured, SUM(cost_usd IS NULL) AS unreported,
              SUM(measured_usd IS NOT NULL) AS measured_n, SUM(cost_usd IS NULL AND measured_usd IS NULL) AS neither, COUNT(*) AS n
       FROM attempts WHERE status != 'working'`,
    )
    .get() as { total: number | null; measured: number | null; unreported: number | null; measured_n: number | null; neither: number | null; n: number };

  const breakdown = costBreakdown(db, factory);
  const totalMeasured = sum(cost.measured, breakdown.judges.measured_usd);

  return {
    tasks: { total: tasksTotal, by_state: byState, done },
    throughput: days,
    shipped_7d: shippedSince(db, new Date(now.getTime() - 7 * 86_400_000)),
    first_try_pass_rate: firstTryRate(db),
    stations,
    checks,
    failures: { failed_attempts: failedAttempts, tagged: Object.fromEntries(tagged.map((t) => [t.cause, t.n])), untagged: failedAttempts - taggedAttempts },
    human: { approvals, touchpoints_per_done_task: done ? round(approvalsTotal / done, 1) : null },
    cost: {
      // Attempts plus judge checks; judges never report cost, so reported is attempts only.
      measured_usd: money(totalMeasured),
      reported_usd: money(cost.total),
      attempts: cost.n,
      measured_attempts: cost.measured_n ?? 0,
      unreported_attempts: cost.unreported ?? 0,
      attempts_without_cost: cost.neither ?? 0,
      ...breakdown,
    },
    agents,
  };
}

type CostRow = { measured: number | null; reported: number | null; without: number | null; n: number };

/**
 * Where the cost goes: per role, per task, on retries (attempts after the first at a station) and on
 * judge checks. Measured and reported are summed apart and never mixed into one figure.
 * `without_cost` counts submitted attempts (or graded checks) with neither kind.
 */
function costBreakdown(db: Db, factory: Factory) {
  const all = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[];
  const roleOf = new Map(factory.stations.map((s) => [s.id, s.role ?? null]));
  const SUBMITTED = "status IN ('submitted', 'passed', 'failed')";
  const GRADED = "c.type = 'judge' AND c.status IN ('passed', 'failed')";

  const perStation = all<CostRow & { station: string; retry_measured: number | null; retry_reported: number | null; retries: number }>(
    `SELECT station, SUM(measured_usd) AS measured, SUM(cost_usd) AS reported, COUNT(*) AS n,
            SUM(cost_usd IS NULL AND measured_usd IS NULL) AS without,
            SUM(CASE WHEN n > 1 THEN measured_usd END) AS retry_measured, SUM(CASE WHEN n > 1 THEN cost_usd END) AS retry_reported,
            SUM(n > 1) AS retries
     FROM attempts WHERE ${SUBMITTED} GROUP BY station`,
  );
  const judgeRows = all<CostRow & { station: string; name: string; role: string | null }>(
    `SELECT a.station, c.name, c.role, SUM(c.measured_usd) AS measured, COUNT(*) AS n, SUM(c.measured_usd IS NULL) AS without
     FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE ${GRADED} GROUP BY a.station, c.name, c.role ORDER BY a.station, MIN(c.idx)`,
  );

  type RoleAcc = { role: string | null; measured: number | null; reported: number | null; attempts: number; judge_checks: number; without: number };
  const roles = new Map<string, RoleAcc>();
  const roleAcc = (role: string | null) => {
    const key = role ?? "";
    let r = roles.get(key);
    if (!r) roles.set(key, (r = { role, measured: null, reported: null, attempts: 0, judge_checks: 0, without: 0 }));
    return r;
  };
  for (const s of perStation) {
    const r = roleAcc(roleOf.get(s.station) ?? null);
    r.measured = sum(r.measured, s.measured);
    r.reported = sum(r.reported, s.reported);
    r.attempts += s.n;
    r.without += s.without ?? 0;
  }
  for (const j of judgeRows) {
    const r = roleAcc(j.role);
    r.measured = sum(r.measured, j.measured);
    r.judge_checks += j.n;
    r.without += j.without ?? 0;
  }

  const byTask = all<{ id: number; brief: string; measured: number | null; reported: number | null; attempts: number }>(
    `SELECT t.id, t.brief,
            (SELECT SUM(m) FROM (SELECT a.measured_usd AS m FROM attempts a WHERE a.task_id = t.id
                                 UNION ALL SELECT c.measured_usd FROM checks c JOIN attempts a ON a.id = c.attempt_id WHERE a.task_id = t.id)) AS measured,
            (SELECT SUM(a.cost_usd) FROM attempts a WHERE a.task_id = t.id) AS reported,
            (SELECT COUNT(*) FROM attempts a WHERE a.task_id = t.id AND a.${SUBMITTED}) AS attempts
     FROM tasks t`,
  )
    .filter((t) => t.measured != null || t.reported != null)
    .sort((a, b) => (b.measured ?? 0) - (a.measured ?? 0) || (b.reported ?? 0) - (a.reported ?? 0) || a.id - b.id)
    .slice(0, 20)
    .map((t) => ({ id: t.id, brief: t.brief.length > 80 ? t.brief.slice(0, 79) + "…" : t.brief, measured_usd: money(t.measured), reported_usd: money(t.reported), attempts: t.attempts }));

  let allMeasured: number | null = null;
  let allReported: number | null = null;
  let retryMeasured: number | null = null;
  let retryReported: number | null = null;
  const retries = factory.stations
    .filter((st) => perStation.some((s) => s.station === st.id))
    .map((st) => {
      const s = perStation.find((x) => x.station === st.id)!;
      allMeasured = sum(allMeasured, s.measured);
      allReported = sum(allReported, s.reported);
      retryMeasured = sum(retryMeasured, s.retry_measured);
      retryReported = sum(retryReported, s.retry_reported);
      return {
        station: st.id,
        retry_attempts: s.retries,
        measured_usd: money(s.retry_measured),
        reported_usd: money(s.retry_reported),
        measured_share: share(s.retry_measured, s.measured),
        reported_share: share(s.retry_reported, s.reported),
      };
    });

  const judgeMeasured = judgeRows.reduce<number | null>((acc, j) => sum(acc, j.measured), null);
  return {
    by_role: [...roles.values()].map((r) => ({
      role: r.role,
      measured_usd: money(r.measured),
      reported_usd: money(r.reported),
      attempts: r.attempts,
      judge_checks: r.judge_checks,
      without_cost: r.without,
    })),
    by_task: byTask,
    retries: {
      measured_usd: money(retryMeasured),
      reported_usd: money(retryReported),
      // Share of attempt cost (judge checks are not retries and are left out of both sides).
      measured_share: share(retryMeasured, allMeasured),
      reported_share: share(retryReported, allReported),
      by_station: retries,
    },
    judges: {
      measured_usd: money(judgeMeasured),
      checks: judgeRows.reduce((acc, j) => acc + j.n, 0),
      measured_checks: judgeRows.reduce((acc, j) => acc + j.n - (j.without ?? 0), 0),
      by_check: judgeRows.map((j) => ({ station: j.station, name: j.name, role: j.role, measured_usd: money(j.measured), checks: j.n, without_cost: j.without ?? 0 })),
    },
  };
}

/** Adds two sums where null means "none recorded" (so null + null stays null). */
function sum(a: number | null, b: number | null): number | null {
  return a == null ? b : b == null ? a : a + b;
}
function money(x: number | null): number | null {
  return x == null ? null : round(x, 4);
}
function share(part: number | null, whole: number | null): number | null {
  if (whole == null || whole <= 0) return null;
  return round((part ?? 0) / whole, 2);
}

/**
 * Consecutive first-try passes, newest first, over judged attempts only (passed or failed).
 * A fail, or a pass that needed more than one attempt at its station, ends the streak.
 */
export function firstTryStreak(newestFirst: { n: number; status: string }[]): number {
  let streak = 0;
  for (const a of newestFirst) {
    if (a.status !== "passed" || a.n !== 1) break;
    streak++;
  }
  return streak;
}

/** YYYY-MM-DD of a date in the server's local time zone. */
function localDay(d: Date): string {
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Tasks done since a moment (the last 7 days for "shipped this week"). */
function shippedSince(db: Db, since: Date): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'task_done' AND at >= ?").get(since.toISOString()) as { n: number }).n;
}

/** Share of station visits (rounds) whose first attempt passed every check; all stations when none is given. */
function firstTryRate(db: Db, station?: string): number | null {
  const where = station === undefined ? "" : "station = ? AND ";
  const args = station === undefined ? [] : [station];
  const rows = db.prepare(`SELECT status FROM attempts WHERE ${where}n = 1 AND status IN ('passed', 'failed')`).all(...args) as { status: string }[];
  if (!rows.length) return null;
  return round(rows.filter((r) => r.status === "passed").length / rows.length, 2);
}

function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
