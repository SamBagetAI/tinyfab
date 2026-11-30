import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadFactory } from "../src/factory/schema.js";
import { main } from "../src/main.js";
import { listTemplates, templatesText } from "../src/templates.js";
import { TEMPLATES } from "./helpers.js";

const folders = readdirSync(TEMPLATES).filter((n) => statSync(join(TEMPLATES, n)).isDirectory());
const tmp = () => mkdtempSync(join(tmpdir(), "tinyfab-tpl-"));

/** Runs main() and returns what it printed. */
async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const [log, error] = [console.log, console.error];
  console.log = (m: string) => out.push(String(m));
  console.error = (m: string) => err.push(String(m));
  try {
    const code = await main(argv);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe("templates", () => {
  it.each(folders)("%s loads with the real schema from a copy and has a one-line description", (name) => {
    const dir = tmp();
    cpSync(join(TEMPLATES, name), dir, { recursive: true });
    const f = loadFactory(dir); // missing guides, rubrics or station files fail here
    expect(f.description?.trim().length).toBeGreaterThan(10);
    expect(f.description).not.toContain("\n");
    expect(f.stations.at(-1)!.gate).toBe("human"); // every line ends with you
  });

  it.each(folders)("%s: a rubric only names outputs its station declares", (name) => {
    const f = loadFactory(join(TEMPLATES, name));
    for (const st of f.stations) {
      const outputs = new Set(st.outputs.map((o) => o.name));
      for (const c of st.checks) {
        if (c.type !== "judge") continue;
        const rubric = readFileSync(join(TEMPLATES, name, c.rubric), "utf8");
        for (const m of rubric.matchAll(/`([a-z0-9_-]+)` outputs?\b/gi)) expect(outputs.has(m[1]!), `${name} ${c.rubric} names "${m[1]}", not an output of ${st.id}`).toBe(true);
        // A rubric that judges against sources needs a sources output at its station.
        if (/\bthe `?sources`?\b/i.test(rubric)) expect(outputs.has("sources"), `${name} ${c.rubric} relies on sources`).toBe(true);
      }
    }
  });

  it("lists all nine with their steps, a person's step as you", () => {
    const list = listTemplates(TEMPLATES);
    expect(list.map((t) => t.name)).toEqual(["article", "blank", "bug-triage", "content", "dev", "linkedin-research", "newsletter", "research-brief", "sales-email"]);
    expect(list.find((t) => t.name === "linkedin-research")!.stations).toEqual([
      { id: "brief", by: "you" },
      { id: "research", by: "researcher" },
      { id: "draft", by: "writer" },
      { id: "approve", by: "you" },
    ]);
    const text = templatesText(list);
    for (const t of list) {
      expect(text).toContain(t.name);
      expect(text).toContain(t.description);
    }
    expect(text).toContain("brief (you) -> research (researcher) -> draft (writer) -> approve (you)");
  });

  it("tinyfab templates prints them, and --json the same data", async () => {
    const text = await run(["templates"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain("sales-email\n  Turns your notes on a prospect");
    const json = await run(["templates", "--json"]);
    expect(JSON.parse(json.out)).toEqual(listTemplates(TEMPLATES));
  });

  it("init starts a template, and an unknown one points to tinyfab templates", async () => {
    const dir = tmp();
    expect((await run(["init", "--template", "sales-email", "--dir", dir])).code).toBe(0);
    expect(existsSync(join(dir, "factory.yaml"))).toBe(true);
    expect(existsSync(join(dir, "checks", "length.mjs"))).toBe(true);
    const bad = await run(["init", "--template", "nope", "--dir", tmp()]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('Run "tinyfab templates"');
  });
});

describe("the shared check scripts", () => {
  const script = (name: string) => join(TEMPLATES, "research-brief", "checks", name);
  const check = (name: string, args: string[], output: string, content: string) => {
    const file = join(tmp(), "out.md");
    writeFileSync(file, content);
    return spawnSync(process.execPath, [script(name), ...args], { env: { ...process.env, [`TINYFAB_OUTPUT_${output}`]: file }, encoding: "utf8" });
  };

  it("links.mjs passes with enough links and names the count when short", () => {
    expect(check("links.mjs", ["--output", "sources", "--min", "2"], "SOURCES", "https://a.example/x\nhttp://b.example").status).toBe(0);
    const r = check("links.mjs", ["--output", "sources", "--min", "3"], "SOURCES", "only https://a.example");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("has 1 link(s); it needs at least 3");
  });

  it("sections.mjs passes with every heading and names each missing one", () => {
    expect(check("sections.mjs", ["--output", "text", "--need", "Question,Answer"], "TEXT", "## Question\nx\n## answer\ny").status).toBe(0);
    const r = check("sections.mjs", ["--output", "text", "--need", "Question,Answer,Evidence"], "TEXT", "## Question\nx");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('"## Answer", "## Evidence"');
  });

  it("every copy of a shared script is the same file", () => {
    for (const name of ["links.mjs", "sections.mjs", "length.mjs"]) {
      const copies = folders.map((f) => join(TEMPLATES, f, "checks", name)).filter(existsSync);
      const first = readFileSync(copies[0]!, "utf8");
      for (const c of copies) expect(readFileSync(c, "utf8"), c).toBe(first);
    }
  });
});
