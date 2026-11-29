import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MetricsPage } from "../web/src/app/MetricsPage.js";
import { type Metrics, metricsModel } from "../web/src/lib/metrics.js";

// The Metrics page of the React UI (web/src/lib/metrics.ts and MetricsPage.tsx), from /api/metrics.

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const agent = (name: string, last_seen: string, extra: Partial<Metrics["agents"][number]> = {}) => ({
  name, roles: ["builder"], last_seen, attempts: 3, graded: 0, measured_usd: 0.5, reported_usd: null, shipped: 2, first_try_streak: 1, ...extra,
});

function metrics(over: Partial<Metrics> = {}, cost: Partial<Metrics["cost"]> = {}): Metrics {
  return {
    shipped_7d: 13,
    first_try_pass_rate: 0.58,
    stations: [
      { id: "plan", role: "planner", first_try_pass_rate: 0.92 },
      { id: "build", role: "builder", first_try_pass_rate: 0.48 },
      { id: "test", role: "tester", first_try_pass_rate: null },
      { id: "merge-ready", role: null, first_try_pass_rate: null },
    ],
    cost: { measured_usd: 3.41, reported_usd: 1.2, by_role: [], retries: { by_station: [] }, ...cost },
    agents: [agent("builder-a", "2026-11-29T11:00:00.000Z"), agent("builder-old", "2026-11-20T11:00:00.000Z"), agent("sam", "2026-11-29T11:30:00.000Z", { roles: [] })],
    ...over,
  };
}

describe("web metrics model", () => {
  it("leads with three numbers: shipped this week, first-try pass, measured cost", () => {
    expect(metricsModel(metrics(), { now: NOW }).numbers).toEqual([
      { value: "13", label: "shipped this week" },
      { value: "58%", label: "pass on the first try" },
      { value: "$3.41", label: "measured cost" },
    ]);
  });

  it("falls back to reported cost, then says cost is not measured", () => {
    expect(metricsModel(metrics({}, { measured_usd: null }), { now: NOW }).numbers[2]).toEqual({ value: "$1.20", label: "reported cost" });
    expect(metricsModel(metrics({}, { measured_usd: null, reported_usd: null }), { now: NOW }).numbers[2]).toEqual({ value: "–", label: "cost not measured" });
    expect(metricsModel(metrics({ first_try_pass_rate: null }), { now: NOW }).numbers[1].value).toBe("–");
  });

  it("draws one bar per agent station that has a first-try rate", () => {
    expect(metricsModel(metrics(), { now: NOW }).bars).toEqual([
      { station: "plan", value: 0.92, label: "92%" },
      { station: "build", value: 0.48, label: "48%" },
    ]);
  });

  it("shows active agents only until retired ones are asked for, and never a role-less relay", () => {
    const m = metricsModel(metrics(), { now: NOW });
    expect(m.agents?.rows.map((r) => r[0])).toEqual(["builder-a"]);
    expect(m.retired).toBe(1);
    expect(metricsModel(metrics(), { now: NOW, showRetired: true }).agents?.rows.map((r) => r[0])).toEqual(["builder-a", "builder-old"]);
  });

  it("leaves empty tables out", () => {
    const m = metricsModel(metrics({ agents: [] }), { now: NOW });
    expect([m.agents, m.byRole, m.retries]).toEqual([null, null, null]);
    const full = metricsModel(
      metrics({}, {
        by_role: [{ role: "builder", measured_usd: 2, reported_usd: null, attempts: 4, judge_checks: 0 }, { role: "tester", measured_usd: null, reported_usd: null, attempts: 0, judge_checks: 0 }],
        retries: { by_station: [{ station: "build", retry_attempts: 2, measured_usd: 0.8, reported_usd: null }, { station: "plan", retry_attempts: 0, measured_usd: null, reported_usd: null }] },
      }),
      { now: NOW },
    );
    expect(full.byRole?.rows).toEqual([["builder", "4", "0", "$2.00", "–"]]);
    expect(full.retries?.rows).toEqual([["build", "2", "$0.80", "–"]]);
  });
});

describe("web metrics page", () => {
  const html = (m: Metrics) => renderToStaticMarkup(createElement(MetricsPage, { metrics: m, now: NOW }));

  it("renders the readout strip and the bars, with no stat cards", () => {
    const out = html(metrics());
    expect(out).toContain('<div class="readout"><div><b>13</b><span>shipped this week</span></div>');
    expect(out).toContain("<b>$3.41</b><span>measured cost</span>");
    expect(out).toContain('aria-label="build: 48% on the first try" style="--v:48%"');
    expect(out).not.toContain("tile");
  });

  it("keeps the tables behind a closed More", () => {
    const out = html(metrics());
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*data-state="closed"[^>]*><span class="caret" aria-hidden="true"><\/span>More<\/button>/);
    expect(out).not.toContain("builder-a");
  });

  it("draws nothing before the metrics arrive", () => {
    expect(renderToStaticMarkup(createElement(MetricsPage, { metrics: null }))).toBe("");
  });
});
