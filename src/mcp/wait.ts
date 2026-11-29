import type { Engine } from "../engine/engine.js";

/** The longest a claim may wait for work, in seconds. */
export const MAX_WAIT_SECONDS = 300;
/** Retry this often even without events, so leases that expire are picked up. */
export const POLL_MS = 5_000;
/** Send a progress notification this often while waiting, when the client asked for progress. */
export const PROGRESS_MS = 15_000;

export type WaitOptions = {
  seconds: number;
  /** Aborted when the client cancels the call or the session closes. */
  signal?: AbortSignal;
  /** Called every `progressMs` while waiting, with the seconds waited so far. */
  onTick?: (waitedSeconds: number) => void;
  pollMs?: number;
  progressMs?: number;
};

/**
 * Tries to claim at once; if nothing is there and `seconds > 0`, retries on every engine event
 * (coalesced) and every `pollMs`, until a claim succeeds, the deadline passes or `signal` aborts.
 * Resolves with the claim, or null when the wait ends without work. Every exit path removes the
 * engine listener and clears the timers. The claim itself happens in `tryClaim` at the moment
 * work is found, so its lease starts then, not when the wait started.
 */
export function waitForWork<T>(engine: Pick<Engine, "onEvent">, tryClaim: () => T | null, opts: WaitOptions): Promise<T | null> {
  const first = tryClaim();
  if (first !== null || opts.seconds <= 0 || opts.signal?.aborted) return Promise.resolve(first);

  const started = Date.now();
  return new Promise<T | null>((resolve, reject) => {
    let finished = false;
    let scheduled: NodeJS.Immediate | null = null;

    const finish = (value: T | null, error?: unknown) => {
      if (finished) return;
      finished = true;
      unsubscribe();
      clearTimeout(deadline);
      clearInterval(poll);
      clearInterval(progress);
      if (scheduled) clearImmediate(scheduled);
      opts.signal?.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error);
      else resolve(value);
    };

    const attempt = () => {
      scheduled = null;
      if (finished) return;
      try {
        const claim = tryClaim();
        if (claim !== null) finish(claim);
      } catch (e) {
        finish(null, e);
      }
    };

    // Events fire inside engine operations; retry once the current operation is over.
    const schedule = () => {
      if (!finished && !scheduled) scheduled = setImmediate(attempt);
    };
    const onAbort = () => finish(null);

    const unsubscribe = engine.onEvent(schedule);
    const deadline = setTimeout(() => finish(null), opts.seconds * 1000);
    const poll = setInterval(schedule, opts.pollMs ?? POLL_MS);
    const progress = setInterval(() => opts.onTick?.(Math.round((Date.now() - started) / 1000)), opts.progressMs ?? PROGRESS_MS);
    opts.signal?.addEventListener("abort", onAbort);
  });
}
