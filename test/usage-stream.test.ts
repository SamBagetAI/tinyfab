import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSessionUsage } from "../src/engine/usage.js";
import { SESSION, claudeDir, record } from "./transcript.js";

const FROM = new Date("2026-11-29T10:00:00.000Z");
const TO = new Date("2026-11-29T10:30:00.000Z");

describe("usage: a large transcript is streamed", () => {
  it("gives the same totals as a small one and does not block the event loop", async () => {
    const u = { input_tokens: 100, output_tokens: 50 };
    const lines = [record("2026-11-29T10:01:00.000Z", "msg_a", "claude-opus-5-5", u), record("2026-11-29T10:02:00.000Z", "msg_b", "claude-opus-5-5", u)];
    const small = claudeDir(lines);
    const big = claudeDir(lines);

    // About 20 MB of tool results and user turns, the bulk of a real long session, then one more message.
    const filler = JSON.stringify({ type: "user", timestamp: "2026-11-29T10:03:00.000Z", message: { role: "user", content: "x".repeat(2000) } }) + "\n";
    const file = join(big, "projects", "-tmp-some-project", `${SESSION}.jsonl`);
    const chunk = filler.repeat(1000);
    for (let i = 0; i < 10; i++) appendFileSync(file, chunk);
    appendFileSync(file, record("2026-11-29T10:04:00.000Z", "msg_a", "claude-opus-5-5", u) + "\n"); // same message again: not counted

    let ticks = 0;
    let stop = false;
    const tick = () => {
      ticks++;
      if (!stop) setImmediate(tick);
    };
    setImmediate(tick);
    const [a, b] = [await readSessionUsage(SESSION, FROM, TO, small), await readSessionUsage(SESSION, FROM, TO, big)];
    stop = true;

    expect(b).toEqual(a);
    expect(b).toMatchObject({ ok: true, messages: 2 });
    expect(ticks).toBeGreaterThan(5);
  });
});
