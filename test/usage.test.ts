import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { priceOf, priceUsage } from "../src/engine/pricing.js";
import { isSessionId, readSessionUsage } from "../src/engine/usage.js";
import { SESSION, claudeDir, record } from "./transcript.js";

const FROM = new Date("2026-11-29T10:00:00.000Z");
const TO = new Date("2026-11-29T10:30:00.000Z");

describe("usage: reading a Claude Code session transcript", () => {
  it("counts each message once, keeps the window inclusive, adds subagents and skips bad lines", async () => {
    const u = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, cache_creation: { ephemeral_5m_input_tokens: 150, ephemeral_1h_input_tokens: 50 } };
    const root = claudeDir(
      [
        record("2026-11-29T09:59:59.999Z", "msg_before", "claude-opus-5-5", u), // before the window
        record("2026-11-29T10:00:00.000Z", "msg_a", "claude-opus-5-5", u), // on the start: counted
        record("2026-11-29T10:00:01.000Z", "msg_a", "claude-opus-5-5", u), // same message, second record: not counted
        "{ this is not json",
        JSON.stringify({ type: "user", timestamp: "2026-11-29T10:05:00.000Z", message: { role: "user" } }),
        record("2026-11-29T10:10:00.000Z", "msg_b", "claude-sonnet-5-5", { input_tokens: 10, output_tokens: 5 }),
        record("2026-11-29T10:30:00.000Z", "msg_c", "claude-opus-5-5", u), // on the end: counted
        record("2026-11-29T10:30:00.001Z", "msg_after", "claude-opus-5-5", u), // after the window
      ],
      [record("2026-11-29T10:20:00.000Z", "msg_sub", "claude-haiku-5-5", { input_tokens: 7, output_tokens: 3 })],
    );
    const r = await readSessionUsage(SESSION, FROM, TO, root);
    expect(r).toEqual({
      ok: true,
      messages: 4,
      models: {
        "claude-opus-5-5": { input: 200, output: 100, cache_read: 2000, cache_write_5m: 300, cache_write_1h: 100 },
        "claude-sonnet-5-5": { input: 10, output: 5, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 },
        "claude-haiku-5-5": { input: 7, output: 3, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 },
      },
    });
  });

  it("refuses an id that is not a UUID and gives a reason for a missing transcript", async () => {
    const root = claudeDir([]);
    expect(isSessionId("../../etc/passwd")).toBe(false);
    expect(await readSessionUsage("../../etc/passwd", FROM, TO, root)).toEqual({ ok: false, reason: "session id is not a UUID" });
    expect(await readSessionUsage("11111111-2222-4333-8444-555555555555", FROM, TO, root)).toEqual({ ok: false, reason: "no transcript found for this session" });
    expect(await readSessionUsage(SESSION, FROM, TO, join(root, "nowhere"))).toMatchObject({ ok: false });
  });
});

describe("pricing", () => {
  it("prices one known model by hand", () => {
    // claude-opus-5-5: $4 input, $20 output, $0.20 cache read, $5 5 min write, $8 1 h write per million.
    const r = priceUsage({ "claude-opus-5-5": { input: 1000, output: 500, cache_read: 2000, cache_write_5m: 1000, cache_write_1h: 1000 } });
    expect(r.unpriced).toEqual([]);
    expect(r.usd).toBeCloseTo((1000 * 4 + 500 * 20 + 2000 * 0.2 + 1000 * 5 + 1000 * 8) / 1_000_000, 10);
  });

  it("matches ids with a date or a suffix, and gives no dollars for an unknown model", () => {
    expect(priceOf("claude-haiku-4-5-20251001")).toMatchObject({ input: 1, output: 5 });
    expect(priceOf("claude-opus-5-5[1m]")).toMatchObject({ input: 4 });
    expect(priceOf("claude-opus-5")).toMatchObject({ input: 5 });
    expect(priceOf("some-other-model")).toBeNull();
    const t = { input: 10, output: 10, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };
    expect(priceUsage({ "some-other-model": t })).toEqual({ usd: null, unpriced: ["some-other-model"] });
    expect(priceUsage({})).toEqual({ usd: 0, unpriced: [] });
  });
});
