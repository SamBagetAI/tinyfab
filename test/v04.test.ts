import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FactoryError, loadFactory, parseFactory } from "../src/factory/schema.js";
import { makeEngine, tempProject, TEMPLATES } from "./helpers.js";

const SECRET = "EXPECTED-ANSWER-42";

/** A project whose single station is graded by a hidden scorer with files outside the project. */
function holdoutProject() {
  const root = tempProject("blank");
  const hidden = mkdtempSync(join(tmpdir(), "tinyfab-holdout-"));
  writeFileSync(join(hidden, "expected.txt"), SECRET);
  writeFileSync(
    join(root, "score.mjs"),
    `import { readFileSync } from "node:fs";
const expected = readFileSync(process.env.TINYFAB_HOLDOUT_DIR + "/expected.txt", "utf8");
const got = readFileSync(process.env.TINYFAB_OUTPUT_RESULT, "utf8").trim();
console.log("comparing against " + expected);
const pass = got === expected;
console.log(JSON.stringify({ pass, score: pass ? 1 : 0, summary: pass ? "all hidden cases pass" : "1 of 1 hidden cases fail" }));`,
  );
  writeFileSync(
    join(root, "factory.yaml"),
    `version: 1
name: hidden
roles: { worker: {} }
stations:
  - id: work
    role: worker
    outputs: [{ name: result, kind: text }]
    checks:
      - { type: holdout, name: hidden-cases, run: "node score.mjs", files: "${hidden}" }
`,
  );
  return { root, hidden };
}

describe("holdout checks", () => {
  it("only accept hidden files outside the project folder", () => {
    const { root, hidden } = holdoutProject();
    const yaml = (files: string) => `version: 1\nname: t\nroles: { w: {} }\nstations:\n  - id: a\n    role: w\n    checks: [{ type: holdout, name: h, run: x, files: "${files}" }]\n`;
    expect(() => parseFactory(yaml(hidden), root)).not.toThrow();
    mkdirSync(join(root, "tests-hidden"));
    expect(() => parseFactory(yaml("tests-hidden"), root)).toThrow(/must live outside the project folder/);
    expect(() => parseFactory(yaml(join(hidden, "nope")), root)).toThrow(/not found/);
  });

  it("never show the scorer's log to agents, only the score and summary", async () => {
    const { root } = holdoutProject();
    const e = makeEngine(root);
    const w = e.registerAgent("w", ["worker"]);
    const t = e.createTask("x", "find the answer");

    e.claim(w.id, "worker");
    const fail = await e.submit(w.id, t.id, { result: "41" });
    expect(fail.checks).toEqual([{ name: "hidden-cases", type: "holdout", status: "failed", output: "score 0: 1 of 1 hidden cases fail" }]);
    expect(fail.task.feedback).toBe('Hidden check "hidden-cases" failed on attempt 1:\nscore 0: 1 of 1 hidden cases fail');

    const again = e.claim(w.id, "worker")!;
    const seenByAgents = JSON.stringify([fail, again, e.getTask(t.id), e.trace(t.id)]);
    expect(seenByAgents).not.toContain(SECRET);
    expect(seenByAgents).not.toContain("private_output");

    const pass = await e.submit(w.id, t.id, { result: SECRET });
    expect(pass.checks[0]).toMatchObject({ status: "passed", output: "score 1: all hidden cases pass" });
    expect(e.getTask(t.id).task.state).toBe("done");

    // The local human UI may read the full log.
    const ui = e.taskView(t.id);
    expect(ui.attempts[0]!.checks[0]).toMatchObject({ type: "holdout", score: 0 });
    expect(String(ui.attempts[0]!.checks[0]!.private_output)).toContain(SECRET);
  });
});

describe("factory_update", () => {
  it("validates, writes, reloads and records a version; refuses invalid content", () => {
    const root = tempProject();
    const e = makeEngine(root);
    const original = readFileSync(join(root, "factory.yaml"), "utf8");
    e.recordFactoryVersion(original, "first load");

    expect(() => e.updateFactory(original.replace("role: writer", "role: ghost"), "typo", "human(via sam)")).toThrow(FactoryError);
    expect(readFileSync(join(root, "factory.yaml"), "utf8")).toBe(original);

    const next = original.replace("--max 1300", "--max 900");
    const r = e.updateFactory(next, "shorter posts", "human(via sam)");
    expect(r).toEqual({ stations: ["brief", "draft", "approve"], orphaned_stations: [] });
    expect(readFileSync(join(root, "factory.yaml"), "utf8")).toBe(next);
    expect(e.definition.stations[1]!.checks[0]).toMatchObject({ run: "node checks/length.mjs --max 900" });
    expect(e.factoryVersions()).toHaveLength(2);
    expect(e.recentEvents(1)[0]).toMatchObject({ type: "factory_updated", actor: "human(via sam)", payload: { reason: "shorter posts" } });
  });
});

describe("dev template", () => {
  it("gives the builder and the reviewer the approved plan", async () => {
    const e = makeEngine(tempProject("dev"));
    const planner = e.registerAgent("planner-1", ["planner"]);
    const builder = e.registerAgent("builder-1", ["builder"]);
    const reviewer = e.registerAgent("reviewer-1", ["reviewer"]);
    const human = e.registerAgent("sam", []);

    const t = e.createTask("agent:sam", "Add a status command");
    e.claim(planner.id, "planner");
    await e.submit(planner.id, t.id, { plan: "Goal: tinyfab status prints the board." });
    expect(e.getTask(t.id).task).toMatchObject({ station: "plan", state: "awaiting_approval" });
    e.approve(t.id, "plan ok, but keep status read-only", human.id);

    const c = e.claim(builder.id, "builder")!;
    expect(c.upstream).toEqual([{ station: "plan", outputs: { plan: "Goal: tinyfab status prints the board." } }]);
    expect(c.human_notes).toMatchObject([{ station: "plan", decision: "approved", note: "plan ok, but keep status read-only" }]);
    expect(c.station.checks.map((x) => x.name)).toEqual(["diff", "typecheck", "tests", "review"]);
    expect(e.describe().stations.map((s) => [s.id, s.role, s.next])).toEqual([
      ["plan", "planner", "build"],
      ["build", "builder", "test"],
      ["test", "tester", "merge-ready"],
      ["merge-ready", null, "done"],
    ]);
    expect(e.describe().stations[2]!.on_fail).toEqual({ retry: 0, then: "build" });
    expect(reviewer.roles).toEqual(["reviewer"]);
  });

  it("the tester's verdict check passes on pass and hands the report to the builder on fail", () => {
    const dir = mkdtempSync(join(tmpdir(), "tinyfab-verdict-"));
    const run = (verdict: string) => {
      writeFileSync(join(dir, "verdict.md"), verdict);
      writeFileSync(join(dir, "report.md"), "ran tinyfab status; expected 2 queued, saw 0");
      return spawnSync("node", [join(TEMPLATES, "dev/checks/verdict.mjs")], {
        env: { ...process.env, TINYFAB_OUTPUT_VERDICT: join(dir, "verdict.md"), TINYFAB_OUTPUT_REPORT: join(dir, "report.md") },
        encoding: "utf8",
      });
    };
    expect(run("Pass\n").status).toBe(0);
    const failed = run("fail");
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain("expected 2 queued, saw 0");
  });

  it("in-branch.sh runs the command in a clean checkout of the submitted branch", () => {
    const repo = mkdtempSync(join(tmpdir(), "tinyfab-git-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
    git("checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "only-on-branch.txt"), "hi");
    git("add", ".");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "feature");
    git("checkout", "-q", "main");

    const branchFile = join(repo, "branch.txt");
    const run = (branch: string, ...cmd: string[]) => {
      writeFileSync(branchFile, branch + "\n");
      return spawnSync("sh", [join(TEMPLATES, "dev/checks/in-branch.sh"), ...cmd], {
        cwd: repo,
        env: { ...process.env, TINYFAB_OUTPUT_BRANCH: branchFile },
        encoding: "utf8",
      });
    };
    expect(run("feature", "test", "-f", "only-on-branch.txt").status).toBe(0);
    expect(run("main", "test", "-f", "only-on-branch.txt").status).toBe(1);
    expect(run("nope", "true")).toMatchObject({ status: 2, stdout: expect.stringContaining('Branch "nope" not found') });
    expect(run("x;rm -rf /", "true").status).toBe(2);
    expect(git("worktree", "list").toString().trim().split("\n")).toHaveLength(1); // cleaned up
  });
});

describe("diff.sh", () => {
  it("writes the real diff of the submitted branch and refuses bad branches, empty or oversized diffs", () => {
    const repo = mkdtempSync(join(tmpdir(), "tinyfab-git-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    const commit = (m: string) => git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", m);
    git("init", "-q", "-b", "main");
    commit("init");
    git("branch", "empty");
    git("checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "only-on-branch.txt"), "hi\n");
    git("add", ".");
    commit("feature");
    git("checkout", "-q", "main");

    const branchFile = join(repo, "branch.txt");
    const diffFile = join(repo, "diff.patch");
    const run = (branch: string, ...args: string[]) => {
      writeFileSync(branchFile, branch + "\n");
      rmSync(diffFile, { force: true });
      return spawnSync("sh", [join(TEMPLATES, "dev/checks/diff.sh"), "main", ...args], {
        cwd: repo,
        env: { ...process.env, TINYFAB_OUTPUT_BRANCH: branchFile, TINYFAB_OUTPUT_DIFF: diffFile },
        encoding: "utf8",
      });
    };
    expect(run("feature").status).toBe(0);
    expect(readFileSync(diffFile, "utf8")).toBe(git("diff", "main...feature").toString());
    expect(readFileSync(diffFile, "utf8")).toContain("+hi");
    expect(run("nope")).toMatchObject({ status: 2, stdout: expect.stringContaining('Branch "nope" not found') });
    expect(run("x;rm -rf /").status).toBe(2);
    expect(run("empty")).toMatchObject({ status: 1, stdout: expect.stringContaining("no changes") });
    expect(run("feature", "--max-chars", "10")).toMatchObject({ status: 1, stdout: expect.stringContaining("over the limit of 10") });
    expect(existsSync(diffFile)).toBe(false);
  });

  it("is the same in the dev template and in dogfood, and runs before the other build checks", () => {
    const dogfood = join(TEMPLATES, "..", "dogfood");
    expect(readFileSync(join(dogfood, "checks/diff.sh"), "utf8")).toBe(readFileSync(join(TEMPLATES, "dev/checks/diff.sh"), "utf8"));
    for (const dir of [join(TEMPLATES, "dev"), dogfood]) {
      const build = parseFactory(readFileSync(join(dir, "factory.yaml"), "utf8")).stations.find((st) => st.id === "build")!;
      expect(build.checks[0]).toMatchObject({ type: "command", name: "diff", run: "sh checks/diff.sh main" });
      expect(build.outputs.find((o) => o.name === "diff")!.required).toBe(false);
      expect(readFileSync(join(dir, "stations/build.md"), "utf8")).toContain("Do not send a diff");
    }
  });
});

describe("ci.sh: CI must pass on the pushed commit", () => {
  const sh = (cmd: string) => execFileSync("sh", ["-c", cmd], { encoding: "utf8" }).trim();

  /**
   * A repo with a bare origin and a pushed branch. The bin folder on PATH holds git, node and a
   * signed-out `gh`, like the GitHub CLI preinstalled on CI runners, so the tests never depend on
   * what this machine has installed: ci.sh runs the gh named in TINYFAB_CI_GH instead.
   */
  function setup() {
    const base = mkdtempSync(join(tmpdir(), "tinyfab-ci-"));
    const origin = join(base, "origin.git");
    const repo = join(base, "repo");
    const bin = join(base, "bin");
    mkdirSync(bin);
    symlinkSync(sh("command -v git"), join(bin, "git"));
    symlinkSync(process.execPath, join(bin, "node"));
    execFileSync("git", ["init", "-q", "--bare", origin]);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" }).trim();
    git("remote", "add", "origin", origin);
    git("commit", "-q", "--allow-empty", "-m", "init");
    git("checkout", "-q", "-b", "feature");
    git("commit", "-q", "--allow-empty", "-m", "work");
    git("push", "-q", "origin", "feature");
    const sha = git("rev-parse", "HEAD");
    const branchFile = join(base, "branch.txt");
    writeFileSync(branchFile, "feature\n");
    const runsFile = join(base, "runs.json");
    writeFileSync(join(bin, "gh"), "#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n");
    chmodSync(join(bin, "gh"), 0o755);
    const ghPath = join(base, "fake-gh");
    let gh = join(base, "no-gh");
    const fakeGh = () => {
      gh = ghPath;
      writeFileSync(
        ghPath,
        `#!/bin/sh
case "$1 $2" in
  "auth status") exit "\${FAKE_GH_AUTH:-0}" ;;
  "run list") cat "${runsFile}" ;;
  "run view") echo "npm test: 1 failed (engine.test.ts)" ;;
esac
`,
      );
      chmodSync(ghPath, 0o755);
    };
    const run = (runs: object[] | null, env: Record<string, string> = {}) => {
      if (runs) writeFileSync(runsFile, JSON.stringify(runs));
      return spawnSync("sh", [join(TEMPLATES, "dev/checks/ci.sh")], {
        cwd: repo,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: base, TINYFAB_UPSTREAM_BUILD_BRANCH: branchFile, TINYFAB_CI_INTERVAL_S: "1", TINYFAB_CI_TIMEOUT_S: "1", TINYFAB_CI_GH: gh, ...env },
        encoding: "utf8",
      });
    };
    return { git, sha, run, fakeGh, branchFile };
  }
  const ok = (sha: string, id = 1) => ({ headSha: sha, status: "completed", conclusion: "success", databaseId: id, url: `https://ci/runs/${id}` });

  it("passes when every run on the pushed commit succeeded, ignoring runs on older commits", () => {
    const { sha, run, fakeGh } = setup();
    fakeGh();
    const r = run([ok(sha, 1), ok(sha, 2), { ...ok("0".repeat(40), 3), conclusion: "failure" }]);
    expect(r.stdout).toContain("CI passed on feature");
    expect(r.stdout).toContain("https://ci/runs/2");
    expect(r.stdout).not.toContain("runs/3");
    expect(r.status).toBe(0);
  });

  it("fails with the run link and the failed log on a failed run", () => {
    const { sha, run, fakeGh } = setup();
    fakeGh();
    const r = run([ok(sha, 1), { ...ok(sha, 2), conclusion: "failure" }]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("CI failed on feature");
    expect(r.stdout).toContain("failure https://ci/runs/2");
    expect(r.stdout).not.toContain("runs/1");
    expect(r.stdout).toContain("npm test: 1 failed (engine.test.ts)");
  });

  it("fails while runs are pending or missing at the timeout", () => {
    const { sha, run, fakeGh } = setup();
    fakeGh();
    const pending = run([{ ...ok(sha), status: "in_progress", conclusion: "" }]);
    expect(pending).toMatchObject({ status: 1, stdout: expect.stringContaining("did not finish within 1s") });
    const none = run([ok("0".repeat(40))]);
    expect(none).toMatchObject({ status: 1, stdout: expect.stringContaining("No CI run found for feature") });
  });

  it("fails when the branch is not pushed or origin is behind", () => {
    const { git, run, fakeGh, branchFile } = setup();
    fakeGh();
    git("commit", "-q", "--allow-empty", "-m", "more");
    expect(run([])).toMatchObject({ status: 1, stdout: expect.stringContaining("Push your latest commit") });
    git("branch", "local-only");
    writeFileSync(branchFile, "local-only\n");
    expect(run([])).toMatchObject({ status: 1, stdout: expect.stringContaining('"local-only" is not on origin') });
    writeFileSync(branchFile, "x;rm -rf /\n");
    expect(run([]).status).toBe(2);
  });

  it("fails clearly when gh is missing or signed out, or the branch is unknown", () => {
    const { run, fakeGh } = setup();
    expect(run([])).toMatchObject({ status: 2, stdout: expect.stringContaining("(gh) is not installed") });
    fakeGh();
    expect(run([], { FAKE_GH_AUTH: "1" })).toMatchObject({ status: 2, stdout: expect.stringContaining("not signed in") });
    expect(run([], { TINYFAB_UPSTREAM_BUILD_BRANCH: "/nope" })).toMatchObject({ status: 2, stdout: expect.stringContaining("No branch output") });
  });

  it("is on in dogfood after the tester's verdict, and off by default in the dev template", () => {
    const dogfood = loadFactory(join(TEMPLATES, "..", "dogfood"));
    expect(dogfood.stations.find((s) => s.id === "test")!.checks.map((c) => c.name)).toEqual(["verdict", "ci"]);
    expect(loadFactory(join(TEMPLATES, "dev")).stations.find((s) => s.id === "test")!.checks.map((c) => c.name)).toEqual(["verdict"]);
    expect(readFileSync(join(TEMPLATES, "dev/checks/ci.sh"), "utf8")).toBe(readFileSync(join(TEMPLATES, "..", "dogfood/checks/ci.sh"), "utf8"));
  });
});

describe("station instructions", () => {
  it("tell agents in every template and in dogfood to file found work with found_in", () => {
    const dirs = [...readdirSync(TEMPLATES).map((t) => join(TEMPLATES, t, "stations")), join(TEMPLATES, "..", "dogfood", "stations")];
    const files = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".md")).map((f) => join(d, f)));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) expect(readFileSync(f, "utf8"), f).toContain("found_in");
  });
});
