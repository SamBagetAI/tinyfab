import { describe, expect, it } from "vitest";
import { FactoryError, loadFactory, parseFactory } from "../src/factory/schema.js";
import { tempProject } from "./helpers.js";

function problems(yaml: string): string[] {
  try {
    parseFactory(yaml);
    return [];
  } catch (e) {
    if (e instanceof FactoryError) return e.problems;
    throw e;
  }
}

const base = `
version: 1
name: t
roles: { writer: {}, reviewer: {} }
`;

describe("factory schema", () => {
  it("loads the shipped templates", () => {
    expect(loadFactory(tempProject("content")).stations.map((s) => s.id)).toEqual(["brief", "draft", "approve"]);
    expect(loadFactory(tempProject("blank")).name).toBe("my-factory");
  });

  it("applies defaults", () => {
    const f = parseFactory(base + `stations:\n  - { id: a, role: writer }\n`);
    expect(f.stations[0]).toMatchObject({ gate: "none", outputs: [], checks: [], on_fail: { retry: 2, then: "block" } });
  });

  it("reports structural mistakes in plain words", () => {
    const p = problems(
      base +
        `stations:
  - { id: a, role: ghost }
  - { id: a, role: writer, next: nowhere }
  - { id: b }
  - { id: c, gate: human, outputs: [{ name: x, kind: text }] }
  - { id: d, role: writer, on_fail: { then: elsewhere } }
`,
    );
    expect(p).toContain(`stations: duplicate id "a"`);
    expect(p).toContain(`station "a": unknown role "ghost"`);
    expect(p).toContain(`station "a": next "nowhere" is not a station`);
    expect(p).toContain(`station "b": needs a role (agent work) or gate: human (human-only step)`);
    expect(p).toContain(`station "c": outputs and checks need a role to produce work`);
    expect(p).toContain(`station "d": on_fail.then "elsewhere" is not a station or "block"`);
  });

  it("never lets a station judge its own work", () => {
    const p = problems(
      base + `stations:\n  - id: a\n    role: writer\n    checks: [{ type: judge, name: v, role: writer, rubric: r.md }]\n`,
    );
    expect(p.some((x) => x.includes("must use a different role than the station"))).toBe(true);
  });

  it("refuses check types this version cannot run yet", () => {
    const p = problems(
      base + `stations:\n  - id: a\n    role: writer\n    checks: [{ type: judge, name: v, role: reviewer, rubric: r.md }]\n`,
    );
    expect(p).toEqual([`station "a": check "v" type "judge" is not supported in this version yet (supported: command)`]);
  });

  it("reports bad YAML and missing files", () => {
    expect(problems("version: [")[0]).toMatch(/^YAML:/);
    const root = tempProject("content");
    expect(() => parseFactory(base + `guides: [{ path: nope.md }]\nstations:\n  - { id: a, role: writer }\n`, root)).toThrow(/file "nope.md" not found/);
  });
});
