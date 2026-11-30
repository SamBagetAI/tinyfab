import { describe, expect, it } from "vitest";
import { mcpConfig } from "../src/main.js";

describe("tinyfab mcp-config", () => {
  it("keeps task_create_at on ask with the other human actions", () => {
    for (const client of ["claude", "codex", "gemini"]) {
      const out = mcpConfig(client, 4317);
      for (const tool of ["task_approve", "task_reject", "task_unblock", "task_create_at", "factory_update", "learning_accept", "learning_drop"]) expect(out).toContain(tool);
    }
    expect(mcpConfig("claude", 4317)).toContain('"mcp__tinyfab__task_create_at"');
  });

  it("gives Gemini CLI a connect command and a rule that asks before every human action", () => {
    const out = mcpConfig("gemini", 4399);
    expect(out).toContain("gemini mcp add --transport http tinyfab http://127.0.0.1:4399/mcp");
    // The server is never added as trusted: that would skip every approval.
    expect(out).not.toMatch(/mcp add[^\n]*--trust/);
    expect(out).toContain("~/.gemini/policies/tinyfab.toml");
    expect(out).toContain('mcpName = "tinyfab"');
    expect(out).toContain('toolName = ["task_approve", "task_reject", "task_unblock", "task_create_at", "factory_update", "learning_accept", "learning_drop"]');
    expect(out).toContain('decision = "ask_user"');
    // Above Gemini CLI's own "always allow" and trusted-server rules, which sit lower in its user tier.
    expect(out).toContain("priority = 999");
  });
});

describe("ask rules for the plugin", () => {
  it("cover every human tool under the plugin's tool names too", async () => {
    const { askRules } = await import("../src/main.js");
    const { HUMAN_TOOLS } = await import("../src/mcp/server.js");
    for (const t of HUMAN_TOOLS) {
      expect(askRules()).toContain(`mcp__tinyfab__${t}`);
      expect(askRules()).toContain(`mcp__plugin_tinyfab_tinyfab__${t}`);
    }
    expect(mcpConfig("claude", 4317)).toContain('"mcp__plugin_tinyfab_tinyfab__task_approve"');
  });
});
