import { describe, expect, it } from "vitest";
import { waitForWork } from "../src/mcp/wait.js";

type Listener = () => void;

/** A stand-in for the engine's event hook. */
function fakeEngine() {
  const listeners = new Set<Listener>();
  return {
    listeners,
    onEvent(fn: Listener) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit() {
      for (const fn of listeners) fn();
    },
  };
}

describe("waitForWork", () => {
  it("returns at once when work is there or no wait is asked", async () => {
    const engine = fakeEngine();
    expect(await waitForWork(engine, () => "job", { seconds: 10 })).toBe("job");
    expect(await waitForWork(engine, () => null, { seconds: 0 })).toBeNull();
    expect(engine.listeners.size).toBe(0);
  });

  it("retries on events, coalesced, and cleans up after success", async () => {
    const engine = fakeEngine();
    let tries = 0;
    let ready = false;
    const p = waitForWork(engine, () => (tries++, ready ? "job" : null), { seconds: 10 });
    expect(engine.listeners.size).toBe(1);
    engine.emit();
    engine.emit();
    engine.emit();
    await new Promise((r) => setImmediate(r));
    expect(tries).toBe(2);
    ready = true;
    engine.emit();
    expect(await p).toBe("job");
    expect(engine.listeners.size).toBe(0);
  });

  it("polls without events, sends progress ticks, and stops at the deadline", async () => {
    const engine = fakeEngine();
    let tries = 0;
    const ticks: number[] = [];
    const result = await waitForWork(engine, () => (tries++, null), { seconds: 0.3, pollMs: 50, progressMs: 100, onTick: (s) => ticks.push(s) });
    expect(result).toBeNull();
    expect(tries).toBeGreaterThanOrEqual(4);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(engine.listeners.size).toBe(0);
  });

  it("ends on abort and rejects when a retry throws, cleaning up both times", async () => {
    const engine = fakeEngine();
    const abort = new AbortController();
    const p = waitForWork(engine, () => null, { seconds: 10, signal: abort.signal });
    abort.abort();
    expect(await p).toBeNull();
    expect(engine.listeners.size).toBe(0);

    let first = true;
    const q = waitForWork(engine, () => {
      if (first) return (first = false), null;
      throw new Error("role removed");
    }, { seconds: 10 });
    engine.emit();
    await expect(q).rejects.toThrow("role removed");
    expect(engine.listeners.size).toBe(0);
  });
});
