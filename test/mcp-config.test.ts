import { describe, expect, it } from "vitest";
import { mcpConfig } from "../src/main.js";

describe("tinyfab mcp-config", () => {
  it("keeps task_create_at on ask with the other human actions", () => {
    for (const client of ["claude", "codex"]) {
      const out = mcpConfig(client, 4317);
      for (const tool of ["task_approve", "task_reject", "task_unblock", "task_create_at", "factory_update"]) expect(out).toContain(tool);
    }
    expect(mcpConfig("claude", 4317)).toContain('"mcp__tinyfab__task_create_at"');
  });
});
