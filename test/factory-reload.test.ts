import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Engine } from "../src/engine/engine.js";
import { parseFactory } from "../src/factory/schema.js";
import { makeEngine, TEMPLATES } from "./helpers.js";

// A factory reload (factory.yaml edited while work is in flight) must never jam judge work.

const factory = (checks: string) => `version: 1
name: t
roles: { builder: {}, reviewer: {} }
stations:
  - id: build
    role: builder
    outputs: [{ name: summary, kind: text }]
    on_fail: { retry: 3 }
    checks:
${checks}
  - { id: done-gate, gate: human }
`;
const JUDGE = `      - { type: judge, name: review, role: reviewer, rubric: rubric.md, pass: "score >= 4" }`;
const LATER = `      - { type: command, name: after, run: "echo after" }`;
const BEFORE = `      - { type: command, name: lint, run: "echo lint" }`;

function project(checks: string) {
  const root = mkdtempSync(join(tmpdir(), "tinyfab-reload-"));
  writeFileSync(join(root, "factory.yaml"), factory(checks));
  writeFileSync(join(root, "rubric.md"), "Grade it.");
  return root;
}

function reload(e: Engine, checks: string) {
  const content = factory(checks);
  e.reload(parseFactory(content, e.root), content, "test edit", "human");
}

async function submitted(checks: string) {
  const e = makeEngine(project(checks));
  const b = e.registerAgent("builder-1", ["builder"]);
  const r = e.registerAgent("reviewer-1", ["reviewer"]);
  const t = e.createTask("x", "brief");
  e.claim(b.id, "builder");
  const sub = await e.submit(b.id, t.id, { summary: "did it" });
  expect(sub.pending_check?.name).toBe("review");
  return { e, b, r, t, checkId: sub.pending_check!.check_id };
}

const types = (e: Engine, taskId: number) => e.trace(taskId).map((ev) => ev.type as string);

describe("factory reload while a judge check waits", () => {
  it("finds a moved judge by name: claim, report and the remaining checks run from the right place", async () => {
    const { e, r, t, checkId } = await submitted([JUDGE, LATER].join("\n"));
    reload(e, [BEFORE, JUDGE, LATER].join("\n"));

    const c = e.claimCheck(r.id)!;
    expect(c.check).toMatchObject({ id: checkId, name: "review" });
    expect(e.trace(t.id).find((ev) => ev.type === "check_moved")!.payload).toMatchObject({ check: "review", from: 0, to: 1 });

    const rep = await e.reportCheck(r.id, checkId, 5, "fine");
    expect(rep.check.status).toBe("passed");
    // Only "after" runs: "lint" sits before the judge, so it is not run again.
    expect((rep as { checks?: { name: string }[] }).checks?.map((x) => x.name)).toEqual(["after"]);
    expect(e.getTask(t.id).task).toMatchObject({ station: "done-gate", state: "awaiting_approval" });
  });

  it("skips a removed judge with a clear event, requeues the task without using a retry, and claims the next check", async () => {
    const { e, b, r, t, checkId } = await submitted(JUDGE);
    const second = e.createTask("x", "second");
    e.claim(b.id, "builder");
    const before = e.getTask(t.id).task.station_attempts;
    reload(e, [JUDGE.replace("name: review", "name: review-2")].join("\n"));
    const sub2 = await e.submit(b.id, second.id, { summary: "second" });
    expect(sub2.pending_check?.name).toBe("review-2");

    // The stale row does not block: the claim returns the next pending check.
    const c = e.claimCheck(r.id)!;
    expect(c.check.name).toBe("review-2");
    expect(c.task.id).toBe(second.id);

    const row = e.getTask(t.id).attempts.flatMap((a) => a.checks as { id: number; status: string }[]).find((x) => x.id === checkId)!;
    expect(row.status).toBe("skipped");
    const skipped = e.trace(t.id).find((ev) => ev.type === "check_skipped")!;
    expect(skipped.payload).toMatchObject({ check: "review", check_id: checkId, reason: "no longer in the factory" });
    const task = e.getTask(t.id).task;
    expect(task).toMatchObject({ station: "build", state: "queued" });
    expect(task.feedback).toMatch(/check "review", which no longer exists\. Submit again\./);
    expect(task.station_attempts).toBe(before - 1);
    expect(types(e, t.id)).not.toContain("attempt_failed");
  });

  it("returns null instead of throwing when the only pending judge was removed", async () => {
    const { e, r } = await submitted(JUDGE);
    reload(e, BEFORE);
    expect(e.claimCheck(r.id)).toBeNull();
  });

  it("a judge removed while claimed: the report is not recorded, the row is skipped and the task requeued", async () => {
    const { e, r, t, checkId } = await submitted(JUDGE);
    e.claimCheck(r.id);
    reload(e, BEFORE);
    const rep = await e.reportCheck(r.id, checkId, 5, "fine");
    expect(rep.check).toMatchObject({ id: checkId, status: "skipped" });
    expect((rep as { message?: string }).message).toMatch(/no longer in the factory/);
    expect(e.getTask(t.id).task.state).toBe("queued");
    expect(types(e, t.id)).toContain("check_skipped");
  });
});

describe("the dev template's diff check, end to end", () => {
  it("a build submitted with branch and summary only gets its diff from git", async () => {
    const root = mkdtempSync(join(tmpdir(), "tinyfab-diff-"));
    cpSync(join(TEMPLATES, "dev", "checks"), join(root, "checks"), { recursive: true });
    writeFileSync(
      join(root, "factory.yaml"),
      `version: 1
name: t
roles: { builder: {} }
stations:
  - id: build
    role: builder
    outputs:
      - { name: branch, kind: text }
      - { name: summary, kind: text }
      - { name: diff, kind: diff, required: false }
    checks:
      - { type: command, name: diff, run: "sh checks/diff.sh main" }
  - { id: merge-ready, gate: human }
`,
    );
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    writeFileSync(join(root, ".gitignore"), ".tinyfab/\n");
    writeFileSync(join(root, "a.txt"), "one\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("switch", "-q", "-c", "feature");
    writeFileSync(join(root, "a.txt"), "one\ntwo\n");
    git("commit", "-q", "-am", "change");
    git("switch", "-q", "main");

    const e = makeEngine(root);
    const b = e.registerAgent("builder-1", ["builder"]);
    const t = e.createTask("x", "brief");
    e.claim(b.id, "builder");
    const sub = await e.submit(b.id, t.id, { branch: "feature", summary: "adds a line" });
    expect(sub.checks.map((c) => [c.name, c.status])).toEqual([["diff", "passed"]]);
    const stored = e.getTask(t.id).attempts[0]!.outputs as Record<string, string>;
    expect(readFileSync(join(root, stored.diff!), "utf8")).toBe(git("diff", "main...feature"));
    expect(types(e, t.id)).toContain("output_written");
  });
});
