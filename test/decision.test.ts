import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCard, parseImpact } from "../src/engine/engine.js";
import { loadFactory, parseFactory } from "../src/factory/schema.js";
import { makeEngine, tempProject } from "./helpers.js";

const IMPACT = `## Impact
- For you: a status command shows the line in one screen.
- Code: one new CLI command and its test.
- Other: none.

`;

/** A card written before Impact existed. */
const OLD_CARD = `## What changes
Adds a status command.

## Your conditions
- Read-only: met (database hash unchanged after 3 runs).

## Risk
Low. Small change, easy to undo.

## Recommendation
Approve: everything the brief asked for works.`;

const CARD = IMPACT + OLD_CARD;

describe("decision cards", () => {
  it("parse sections by heading, any level, case-insensitive", () => {
    expect(parseCard(CARD)).toEqual({
      Impact: "- For you: a status command shows the line in one screen.\n- Code: one new CLI command and its test.\n- Other: none.",
      "What changes": "Adds a status command.",
      "Your conditions": "- Read-only: met (database hash unchanged after 3 runs).",
      Risk: "Low. Small change, easy to undo.",
      Recommendation: "Approve: everything the brief asked for works.",
    });
    expect(Object.keys(parseCard("# what changes\nx\n### RISK:\ny"))).toEqual(["What changes", "Risk"]);
  });

  it("read the three labelled Impact lines, or null for free text or a missing line", () => {
    expect(parseImpact(parseCard(CARD).Impact)).toEqual({
      for_you: "a status command shows the line in one screen.",
      code: "one new CLI command and its test.",
      other: "none.",
    });
    expect(parseImpact("* **For you:** sees more\n**Code**: small\nother: none")).toEqual({ for_you: "sees more", code: "small", other: "none" });
    expect(parseImpact("It changes the status page for everyone.")).toBeNull();
    expect(parseImpact("- For you: x\n- Code: y")).toBeNull();
    expect(parseImpact(undefined)).toBeNull();
  });

  it("add a required decision output and need a role", () => {
    const f = parseFactory(`version: 1\nname: t\nroles: { w: {} }\nstations:\n  - { id: a, role: w, decision_card: true, gate: human }\n`);
    expect(f.stations[0]!.outputs).toEqual([{ name: "decision", kind: "text", required: true }]);
    expect(() => parseFactory(`version: 1\nname: t\nstations:\n  - { id: a, gate: human, decision_card: true }\n`)).toThrow(/decision_card needs a role/);
  });

  it("are required at submit, then shown first at the gate with tinyfab's own check results", async () => {
    const e = makeEngine(tempProject("content", { decisionCards: true }));
    const w = e.registerAgent("writer-1", ["writer"]);
    const r = e.registerAgent("reviewer-1", ["reviewer"]);
    const h = e.registerAgent("sam", []);
    const t = e.createTask("agent:sam", "Post about factories");
    e.approve(t.id, "no invented claims please", h.id);

    const c = e.claim(w.id, "writer")!;
    expect(c.station.outputs.map((o) => o.name)).toEqual(["text", "sources", "decision"]);
    expect(c.decision_card!.format).toContain("## Your conditions");
    expect(c.decision_card!.format.indexOf("## Impact")).toBeLessThan(c.decision_card!.format.indexOf("## What changes"));
    expect(c.decision_card!.format).toContain("- For you:");
    expect(c.decision_card!.conditions_to_address).toMatchObject([{ note: "no invented claims please" }]);

    await expect(e.submit(w.id, t.id, { text: "Short.", sources: "s" })).rejects.toThrow(/Missing required output\(s\): decision/);
    await expect(e.submit(w.id, t.id, { text: "Short.", sources: "s", decision: "## What changes\nA post." })).rejects.toThrow(
      /decision card is missing: Impact, Your conditions, Risk, Recommendation/,
    );
    // A card in the old format is refused once, and the error shows the new format.
    await expect(e.submit(w.id, t.id, { text: "Short.", sources: "s", decision: OLD_CARD })).rejects.toThrow(/missing: Impact\.[\s\S]*## Impact\n- For you:/);
    await e.submit(w.id, t.id, { text: "Short.", sources: "s", decision: CARD });
    for (let j = e.claimCheck(r.id); j; j = e.claimCheck(r.id)) await e.reportCheck(r.id, j.check.id, 5, "ok");

    const g = e.gateView(t.id);
    expect(g.task.state).toBe("awaiting_approval");
    expect(g.card).toMatchObject({ station: "draft", by: "writer-1", sections: { Recommendation: "Approve: everything the brief asked for works." } });
    expect(g.card!.impact).toEqual({ for_you: "a status command shows the line in one screen.", code: "one new CLI command and its test.", other: "none." });
    expect(g.card!.work).toEqual([{ name: "text", text: "Short." }, { name: "sources", text: "s" }]);
    expect(g.checks.map((x) => [x.name, x.status, x.score])).toEqual([
      ["length", "passed", null],
      ["claims", "passed", 5],
      ["voice", "passed", 5],
    ]);
    expect(g.all_checks_passed).toBe(true);
    expect(g.your_notes).toMatchObject([{ note: "no invented claims please" }]);

    const board = e.board().tasks.find((x) => (x as { id: number }).id === t.id);
    expect(board).toMatchObject({ recommendation: "Approve: everything the brief asked for works.", all_checks_passed: true });
    expect(e.taskView(t.id).gate.card).not.toBeNull();

    // A card stored before Impact existed is only parsed, never re-checked: it still shows.
    const stored = e.getTask(t.id).attempts.find((a) => a.station === "draft")!.outputs as Record<string, string>;
    writeFileSync(join(e.root, stored.decision!), OLD_CARD);
    const old = e.gateView(t.id).card!;
    expect(old.sections).not.toHaveProperty("Impact");
    expect(old.sections.Recommendation).toBe("Approve: everything the brief asked for works.");
    expect(old.impact).toBeNull();
  });

  it("every card-writing station in dogfood and the templates asks for Impact", () => {
    const root = join(import.meta.dirname, "..");
    const factories = ["dogfood", ...readdirSync(join(root, "templates")).map((t) => join("templates", t))];
    let cardStations = 0;
    for (const dir of factories) {
      const f = loadFactory(join(root, dir));
      for (const st of f.stations.filter((s) => s.decision_card)) {
        cardStations++;
        expect(readFileSync(join(root, dir, "stations", `${st.id}.md`), "utf8"), `${dir}/${st.id}`).toMatch(/Impact/);
      }
    }
    expect(cardStations).toBeGreaterThanOrEqual(5);
    expect(readFileSync(join(root, "templates/blank/stations/work.md"), "utf8")).toMatch(/Impact/);
  });

  it("measure the size of a passed diff output", async () => {
    const root = tempProject("blank");
    writeFileSync(
      join(root, "factory.yaml"),
      "version: 1\nname: t\nroles: { b: {} }\nstations:\n  - id: build\n    role: b\n    outputs: [{ name: diff, kind: diff }]\n    gate: human\n    decision_card: true\n",
    );
    const e = makeEngine(root);
    const b = e.registerAgent("b", ["b"]);
    const t = e.createTask("x", "issue");
    e.claim(b.id, "b");
    const diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n+one\n+two\n-three\ndiff --git a/y b/y\n+four\n";
    await e.submit(b.id, t.id, { diff, decision: CARD });
    expect(e.gateView(t.id).size).toEqual({ files: 2, added: 3, removed: 1 });
    expect(e.gateView(t.id).all_checks_passed).toBe(false); // no checks ran: never shown as green
  });
});
