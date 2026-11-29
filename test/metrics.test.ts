import { describe, expect, it } from "vitest";
import { computeMetrics, firstTryStreak } from "../src/engine/metrics.js";
import { loadFactory } from "../src/factory/schema.js";
import { openDb } from "../src/store/db.js";
import { tempProject } from "./helpers.js";

/** A store with agents and attempts written directly, so each case sets exactly what it tests. */
function store() {
  const db = openDb(":memory:");
  const factory = loadFactory(tempProject());
  db.prepare("INSERT INTO tasks (brief, station, state, created_at, updated_at) VALUES ('t', 'draft', 'queued', ?, ?)").run("2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z");
  const agent = (id: string, name: string) =>
    db.prepare("INSERT INTO agents (id, name, roles_json, connected_at, last_seen) VALUES (?, ?, '[\"writer\"]', ?, ?)").run(id, name, "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z");
  let minute = 0;
  /** Attempts are added oldest first; each ends one minute after the previous one unless `ended` is given. */
  const attempt = (agentId: string, status: string, n = 1, ended?: string, station = "draft") => {
    minute++;
    const at = ended ?? new Date(Date.UTC(2026, 10, 2, 10, minute)).toISOString();
    db.prepare("INSERT INTO attempts (task_id, station, n, agent_id, status, started_at, ended_at) VALUES (1, ?, ?, ?, ?, ?, ?)").run(station, n, agentId, status, at, at);
  };
  const metrics = (now = new Date("2026-11-29T11:30:00.000Z")) => computeMetrics(db, factory, now);
  const who = (m: ReturnType<typeof metrics>, name: string) => m.agents.find((a) => a.name === name);
  return { agent, attempt, metrics, who };
}

describe("metrics: the floor's game stats", () => {
  it("counts shipped work per agent name, across sessions with the same name", () => {
    const s = store();
    s.agent("a1", "writer-1");
    s.agent("a2", "writer-1"); // the same agent, reconnected
    s.attempt("a1", "passed");
    s.attempt("a1", "failed");
    s.attempt("a2", "passed", 2);
    s.attempt("a2", "released");
    s.attempt("a2", "working");
    expect(s.who(s.metrics(), "writer-1")).toMatchObject({ shipped: 2 });
  });

  it("counts the first-try streak newest first and stops at a fail", () => {
    const s = store();
    s.agent("a1", "writer-1");
    s.attempt("a1", "failed"); // oldest
    s.attempt("a1", "passed");
    s.attempt("a1", "passed"); // newest
    expect(s.who(s.metrics(), "writer-1")).toMatchObject({ shipped: 2, first_try_streak: 2 });
  });

  it("stops the streak at a pass that needed a second attempt", () => {
    const s = store();
    s.agent("a1", "writer-1");
    s.attempt("a1", "passed");
    s.attempt("a1", "passed", 2);
    s.attempt("a1", "passed");
    expect(s.who(s.metrics(), "writer-1")).toMatchObject({ shipped: 3, first_try_streak: 1 });
  });

  it("skips released, expired and closed attempts, whose work was never judged", () => {
    const s = store();
    s.agent("a1", "writer-1");
    s.attempt("a1", "passed");
    s.attempt("a1", "released");
    s.attempt("a1", "expired");
    s.attempt("a1", "session_closed");
    s.attempt("a1", "passed");
    expect(s.who(s.metrics(), "writer-1")).toMatchObject({ shipped: 2, first_try_streak: 2 });
  });

  it("gives zero to an agent with no attempts", () => {
    const s = store();
    s.agent("r1", "reviewer-1");
    expect(s.who(s.metrics(), "reviewer-1")).toMatchObject({ shipped: 0, first_try_streak: 0 });
    expect(firstTryStreak([])).toBe(0);
  });

  it("counts passes today per station, with an injected clock", () => {
    const s = store();
    s.agent("a1", "writer-1");
    s.attempt("a1", "passed", 1, "2026-11-29T11:00:00.000Z");
    s.attempt("a1", "passed", 1, "2026-11-29T11:10:00.000Z");
    s.attempt("a1", "failed", 1, "2026-11-29T11:20:00.000Z");
    s.attempt("a1", "passed", 1, "2026-11-27T11:00:00.000Z"); // two days ago
    const m = s.metrics();
    expect(m.stations.find((x) => x.id === "draft")).toMatchObject({ passed_today: 2 });
    expect(m.stations.find((x) => x.id === "brief")).toMatchObject({ passed_today: 0 });
    expect(s.metrics(new Date("2026-11-30T11:30:00.000Z")).stations.find((x) => x.id === "draft")).toMatchObject({ passed_today: 0 });
  });
});
