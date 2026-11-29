import type { ModelTokens } from "./usage.js";

/** Dollars per million tokens. */
export interface Price {
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
}

/**
 * Anthropic first-party API prices, kept by hand. Copied on 2026-11-29 from Anthropic's public
 * pricing (models table cached 2026-11-03). Cache writes are 1.25x input (5 minutes) and 2x input
 * (1 hour); cache reads are 0.1x input unless a model has its own figure. Haiku 5.5 prompts over
 * 100K tokens cost more; this table uses the base price.
 * Update this table when prices change; a model missing here gets tokens and no dollar figure.
 */
const BASE: Record<string, { input: number; output: number; cache_read?: number }> = {
  "claude-fable-5-2": { input: 8, output: 40, cache_read: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, cache_read: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50 },
  "claude-mythos-5-1": { input: 10, output: 50 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-opus-5-5": { input: 4, output: 20, cache_read: 0.2 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cache_read: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

export const PRICES_AS_OF = "2026-11-29";

/**
 * The price of a model id as written in a transcript. Ids may carry a date or a suffix
 * (`claude-haiku-4-5-20251001`, `claude-opus-5-5[1m]`), so the longest known prefix wins.
 */
export function priceOf(model: string): Price | null {
  let best: string | null = null;
  for (const id of Object.keys(BASE)) {
    if ((model === id || model.startsWith(id + "-") || model.startsWith(id + "[") || model.startsWith(id + "@")) && (!best || id.length > best.length)) best = id;
  }
  if (!best) return null;
  const b = BASE[best]!;
  return { input: b.input, output: b.output, cache_read: b.cache_read ?? b.input * 0.1, cache_write_5m: b.input * 1.25, cache_write_1h: b.input * 2 };
}

export interface PricedUsage {
  /** Dollars for the models with a known price, or null when no model had one. */
  usd: number | null;
  /** Models that had tokens and no price. */
  unpriced: string[];
}

/** Prices per-model token sums. */
export function priceUsage(models: Record<string, ModelTokens>): PricedUsage {
  let usd = 0;
  let priced = 0;
  const unpriced: string[] = [];
  for (const [model, t] of Object.entries(models)) {
    const p = priceOf(model);
    if (!p) {
      unpriced.push(model);
      continue;
    }
    priced++;
    usd +=
      (t.input * p.input + t.output * p.output + t.cache_read * p.cache_read + t.cache_write_5m * p.cache_write_5m + t.cache_write_1h * p.cache_write_1h) /
      1_000_000;
  }
  return { usd: priced || !unpriced.length ? usd : null, unpriced };
}
