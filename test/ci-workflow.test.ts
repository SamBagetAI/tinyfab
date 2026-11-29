import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

// Guards the one-run-per-commit setup of tinyfab's own CI (task 16).
const workflow = parseYaml(
  readFileSync(join(import.meta.dirname, "..", ".github", "workflows", "ci.yml"), "utf8"),
) as {
  on: { push?: { branches?: string[] }; pull_request?: unknown };
  jobs: { check: { if?: string } };
};

describe("ci workflow", () => {
  it("runs on push to every branch, so the ci check can read pushed branches", () => {
    expect(workflow.on.push?.branches).toEqual(["**"]);
  });

  it("still listens to pull_request, for pull requests from forks", () => {
    expect("pull_request" in workflow.on).toBe(true);
  });

  it("skips the pull_request run for same-repo pull requests", () => {
    const condition = workflow.jobs.check.if ?? "";
    expect(condition).toContain("github.event_name == 'push'");
    expect(condition).toContain("github.event.pull_request.head.repo.full_name != github.repository");
  });
});
