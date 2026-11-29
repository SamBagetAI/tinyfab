// The Metrics page model (design mock v3), from /api/metrics: three big numbers, one first-try bar per
// agent station, then the tables behind "More". Empty tables come out as null so they are not drawn.

export interface MetricsAgent {
  name: string;
  roles: string[];
  last_seen: string;
  attempts: number;
  graded: number;
  measured_usd: number | null;
  reported_usd: number | null;
  shipped?: number;
  first_try_streak?: number;
}

export interface Metrics {
  shipped_7d?: number;
  first_try_pass_rate?: number | null;
  throughput?: { day: string; done: number }[];
  stations: { id: string; role: string | null; first_try_pass_rate: number | null }[];
  cost: {
    measured_usd: number | null;
    reported_usd: number | null;
    by_role?: { role: string | null; measured_usd: number | null; reported_usd: number | null; attempts: number; judge_checks: number }[];
    retries?: { by_station: { station: string; retry_attempts: number; measured_usd: number | null; reported_usd: number | null }[] };
  };
  agents: MetricsAgent[];
}

export interface Table {
  head: string[];
  /** Columns from this index on are numbers: mono, right-aligned. */
  numFrom: number;
  rows: string[][];
}

export interface MetricsModel {
  numbers: { value: string; label: string }[];
  bars: { station: string; value: number; label: string }[];
  agents: Table | null;
  retired: number;
  byRole: Table | null;
  retries: Table | null;
}

/** An agent not seen for this long is retired: hidden until "show retired" is on. */
export const RETIRED_AFTER_MS = 24 * 3_600_000;

export const pct = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
export const usd = (x: number | null | undefined) => (x == null ? "–" : `$${x < 10 ? x.toFixed(2) : Math.round(x).toLocaleString("en-US")}`);

export function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)}h ago`;
  return `${Math.round(min / 1440)}d ago`;
}

function table(head: string[], numFrom: number, rows: string[][]): Table | null {
  return rows.length ? { head, numFrom, rows } : null;
}

export function metricsModel(m: Metrics, opts: { now?: number; showRetired?: boolean } = {}): MetricsModel {
  const now = opts.now ?? Date.now();
  const shipped = m.shipped_7d ?? (m.throughput ?? []).slice(-7).reduce((a, d) => a + d.done, 0);
  // Measured cost when anything was measured, else what agents reported, and the label says which.
  const cost =
    m.cost.measured_usd != null
      ? { value: usd(m.cost.measured_usd), label: "measured cost" }
      : m.cost.reported_usd != null
        ? { value: usd(m.cost.reported_usd), label: "reported cost" }
        : { value: "–", label: "cost not measured" };

  // A session with no role only relays a person's approvals: it is not an agent at work.
  const workers = m.agents.filter((a) => a.roles.length > 0);
  const live = workers.filter((a) => now - Date.parse(a.last_seen) < RETIRED_AFTER_MS);
  const shown = opts.showRetired ? workers : live;

  return {
    numbers: [
      { value: String(shipped), label: "shipped this week" },
      { value: pct(m.first_try_pass_rate), label: "pass on the first try" },
      cost,
    ],
    bars: m.stations
      .filter((s) => s.role && s.first_try_pass_rate != null)
      .map((s) => ({ station: s.id, value: s.first_try_pass_rate!, label: pct(s.first_try_pass_rate) })),
    agents: table(
      ["Agent", "Roles", "Shipped", "In a row", "Cost", "Seen"],
      2,
      shown.map((a) => [a.name, a.roles.join(", "), String(a.shipped ?? 0), String(a.first_try_streak ?? 0), usd(a.measured_usd ?? a.reported_usd), ago(a.last_seen, now)]),
    ),
    retired: workers.length - live.length,
    byRole: table(
      ["Role", "Attempts", "Judge checks", "Measured", "Reported"],
      1,
      (m.cost.by_role ?? [])
        .filter((r) => r.attempts || r.judge_checks)
        .map((r) => [r.role ?? "no role", String(r.attempts), String(r.judge_checks), usd(r.measured_usd), usd(r.reported_usd)]),
    ),
    retries: table(
      ["Station", "Retries", "Measured", "Reported"],
      1,
      (m.cost.retries?.by_station ?? []).filter((r) => r.retry_attempts > 0).map((r) => [r.station, String(r.retry_attempts), usd(r.measured_usd), usd(r.reported_usd)]),
    ),
  };
}
