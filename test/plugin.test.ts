import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { HUMAN_TOOLS } from "../src/mcp/server.js";

const REPO = join(import.meta.dirname, "..");
const PLUGIN = join(REPO, "plugin");
const json = (p: string) => JSON.parse(readFileSync(join(REPO, p), "utf8"));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
}

function frontmatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return {};
  return Object.fromEntries(m[1]!.split("\n").map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
}

describe("the Claude Code plugin", () => {
  it("has a marketplace entry and a manifest with the same name", () => {
    const market = json(".claude-plugin/marketplace.json");
    const manifest = json("plugin/.claude-plugin/plugin.json");
    expect(market.plugins).toHaveLength(1);
    expect(market.plugins[0]).toMatchObject({ name: manifest.name, source: "./plugin" });
    expect(manifest.name).toBe("tinyfab");
  });

  it("starts tinyfab connect for the project folder from a pinned release", () => {
    const server = json("plugin/.mcp.json").mcpServers.tinyfab;
    expect(server.command).toBe("npx");
    const spec = server.args.find((a: string) => a.startsWith("github:"));
    expect(spec).toMatch(/^github:SamBagetAI\/tinyfab#v\d+\.\d+\.\d+$/);
    expect(server.args.slice(-3)).toEqual(["connect", "--dir", "${CLAUDE_PROJECT_DIR}"]);
    // The release the plugin pins is the plugin's own version, and the design skill warms the same one.
    const version = json("plugin/.claude-plugin/plugin.json").version;
    expect(spec.endsWith(`#v${version}`)).toBe(true);
    expect(readFileSync(join(PLUGIN, "skills/design/SKILL.md"), "utf8")).toContain(spec);
  });

  it("never pre-allows a tinyfab tool anywhere in plugin/", () => {
    for (const f of files(PLUGIN)) {
      const text = readFileSync(f, "utf8");
      expect(text, relative(REPO, f)).not.toMatch(/"allow"\s*:/);
      expect(text, relative(REPO, f)).not.toMatch(/allowed-tools/);
      expect(text, relative(REPO, f)).not.toMatch(/"permissions"\s*:/);
    }
    // And the plugin ships no settings or hooks that could.
    expect(files(PLUGIN).map((f) => relative(PLUGIN, f)).sort()).toEqual([
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "README.md",
      "skills/agents/SKILL.md",
      "skills/board/SKILL.md",
      "skills/design/SKILL.md",
    ]);
  });

  it("has three skills, each with a name and a description", () => {
    const skills = readdirSync(join(PLUGIN, "skills")).sort();
    expect(skills).toEqual(["agents", "board", "design"]);
    for (const s of skills) {
      const fm = frontmatter(readFileSync(join(PLUGIN, "skills", s, "SKILL.md"), "utf8"));
      expect(fm.name).toBe(s);
      expect(fm.description!.length).toBeGreaterThan(40);
    }
  });

  it("the design skill builds from the description, keeps human tools on ask and changes a running factory only through factory_update", () => {
    const text = readFileSync(join(PLUGIN, "skills/design/SKILL.md"), "utf8");
    expect(text).toContain("factory_check");
    expect(text).toContain("factory_update");
    expect(text).toMatch(/Do not edit it on\s+disk/);
    expect(text).toMatch(/Never edit a running `factory.yaml` on disk/);
    expect(text).not.toMatch(/tinyfab init/);
    expect(text).toMatch(/Never offer a template choice/);
    for (const t of HUMAN_TOOLS) expect(text).toContain(`mcp__plugin_tinyfab_tinyfab__${t}`);
    expect(text).toMatch(/never put a tinyfab tool under `allow`/);
  });

  it("the design skill checks the draft and reads the summary before it writes factory.yaml", () => {
    const text = readFileSync(join(PLUGIN, "skills/design/SKILL.md"), "utf8");
    expect(text).toContain("Do not write `factory.yaml` yet");
    const check = text.indexOf("Call `factory_check` with the full draft");
    const write = text.indexOf("Write `factory.yaml` only when the check is `ok` and they say go");
    expect(check).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(check);
    // Nothing claims a file write is the person's approval: in accept-edits mode it is not.
    expect(text).not.toMatch(/each write is the person's approval/i);
  });

  it("says the install works from the first tagged release, and what to do until then", () => {
    for (const f of ["README.md", "plugin/README.md", "docs/guide.md"]) {
      const text = readFileSync(join(REPO, f), "utf8");
      expect(text, f).toMatch(/first tagged release/);
      expect(text, f).toMatch(/by hand/);
    }
    expect(readFileSync(join(REPO, "docs/guide.md"), "utf8")).toMatch(/### Releases[\s\S]*tag the merge commit `v<version>`/);
  });

  it("is written without an em-dash", () => {
    for (const f of [...files(PLUGIN), join(REPO, ".claude-plugin/marketplace.json")]) expect(readFileSync(f, "utf8"), f).not.toContain("—");
  });
});

describe("plugin and package versions", () => {
  it("pin the release of the package version, so tagging that version makes the install work", async () => {
    const { VERSION } = await import("../src/mcp/server.js");
    expect(json("package.json").version).toBe(VERSION);
    expect(json("plugin/.claude-plugin/plugin.json").version).toBe(VERSION);
  });
});
