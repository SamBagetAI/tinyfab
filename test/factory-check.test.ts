import { describe, expect, it } from "vitest";
import { checkFactory, fixHint, summarizeFactory, parseFactory } from "../src/factory/schema.js";

const LINE = `version: 1
name: bakery-posts
roles:
  writer: {}
  reviewer: {}
stations:
  - id: idea
    gate: human
  - id: draft
    role: writer
    outputs:
      - { name: text, kind: text }
      - { name: photo_idea, kind: text, required: false }
    checks:
      - { type: command, name: length, run: node checks/length.mjs }
      - { type: judge, name: voice, role: reviewer, rubric: rubrics/voice.md }
    on_fail: { retry: 2, then: block }
  - id: final-read
    gate: human
    next: done
`;

describe("checkFactory", () => {
  it("summarises a valid line in plain words", () => {
    const r = checkFactory(LINE);
    expect(r.ok).toBe(true);
    expect(r.summary).toBe(
      [
        'Factory "bakery-posts": 3 steps.',
        "1. idea: done by you. You decide: approve to go on, reject with a note.",
        "2. draft: done by the writer agent. Hands over: text, photo_idea (optional). Checked: length (a script), voice (graded by the reviewer agent, score >= 4). On a fail: retries with the feedback up to 2 times, then stops for you.",
        "3. final-read: done by you. You decide: approve to go on, reject with a note. Then it is done.",
        "Done means: ready for you. tinyfab never publishes, sends, merges or deploys.",
      ].join("\n"),
    );
  });

  it("returns YAML and schema problems with a fix each", () => {
    const yaml = checkFactory("version: 1\nname: [oops");
    expect(yaml.ok).toBe(false);
    expect(yaml.problems[0]!.fix).toMatch(/YAML syntax/);
    const schema = checkFactory(LINE.replace("id: final-read", "id: Final Read"));
    expect(schema.problems[0]!.problem).toMatch(/lowercase/);
    expect(schema.problems[0]!.fix).toMatch(/final-read/);
    const role = checkFactory(LINE.replace("role: writer\n    outputs", "role: editor\n    outputs"));
    expect(role.problems.map((p) => p.problem)).toContain('station "draft": unknown role "editor"');
  });

  it("looks for rubric files only when given the project folder", () => {
    expect(checkFactory(LINE).ok).toBe(true);
    const r = checkFactory(LINE, "/nonexistent-tinyfab-root");
    expect(r.problems.map((p) => p.problem)).toContain('station "draft": judge "voice" rubric file "rubrics/voice.md" not found');
  });

  it("has a fix for every problem the rules can raise", () => {
    for (const p of [
      'stations: duplicate id "a"',
      'station "a": on_fail.then "x" is not a station or "block"',
      'station "a": needs a role (agent work) or gate: human (human-only step)',
      'station "a": decision_card needs a role (the agent that writes the card)',
      'station "a": check "c" type "human" is not supported in this version yet (supported: command, judge, holdout)',
    ]) expect(fixHint(p)).not.toMatch(/examples in docs/);
  });

  it("names where an agent station has a gate and where work goes back", () => {
    const f = parseFactory(LINE.replace("then: block", "then: idea").replace("on_fail", "gate: human\n    on_fail"));
    const s = summarizeFactory(f);
    expect(s).toContain("then goes back to idea.");
    expect(s).toContain("Then you decide: approve to go on, reject to send it back with a note.");
  });
});
