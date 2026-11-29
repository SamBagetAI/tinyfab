import type { Engine } from "./engine/engine.js";
import { VERSION } from "./mcp/server.js";

/**
 * Plain-text factory status: one line per station with task counts per state.
 * Shared by the /status.txt page and the `tinyfab status` command.
 * `sweep: false` reads only (no lease expiry, no events), for the CLI.
 */
export function statusText(engine: Engine, opts: { sweep?: boolean } = {}): string {
  const d = engine.describe({ sweep: opts.sweep ?? true });
  const lines = [`tinyfab ${VERSION}: factory "${d.name}"`, ""];
  for (const s of d.stations) {
    const counts = Object.entries(s.counts).map(([k, v]) => `${k}: ${v}`).join(", ") || "empty";
    lines.push(`${s.id.padEnd(16)} ${(s.role ? `role ${s.role}` : "human").padEnd(18)} ${counts}`);
  }
  return lines.join("\n");
}
