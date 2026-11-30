import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, webFile, type RunningServer } from "../src/http.js";
import type { Engine } from "../src/engine/engine.js";
import { createAt, makeEngine, tempProject } from "./helpers.js";

let running: RunningServer | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

/** Runs one task through the content factory: a length fail, a claims fail with a tag, then done. */
async function seed(e: Engine) {
  const w = e.registerAgent("writer-1", ["writer"]);
  const r = e.registerAgent("reviewer-1", ["reviewer"]);
  const h = e.registerAgent("sam", []);
  const t = e.createTask("agent:sam", "Post about factories");
  e.approve(t.id, "go", h.id);
  e.claim(w.id, "writer");
  const f1 = await e.submit(w.id, t.id, { text: "x".repeat(1400) }, [], { usd: 0.02 });
  e.tagFailure("agent:sam", f1.attempt_id, "agent", "ignored the limit");
  e.claim(w.id, "writer");
  await e.submit(w.id, t.id, { text: "Short.", sources: "s" }, [], { usd: 0.01 });
  const j = e.claimCheck(r.id)!;
  await e.reportCheck(r.id, j.check.id, 2, "invented a claim");
  e.claim(w.id, "writer");
  await e.submit(w.id, t.id, { text: "Short and true.", sources: "s" });
  for (let c = e.claimCheck(r.id); c; c = e.claimCheck(r.id)) await e.reportCheck(r.id, c.check.id, 5, "fine");
  e.approve(t.id, "ship", h.id);
  e.createTask("agent:sam", "Second idea, waiting for a brief approval");
  return t.id;
}

const get = (path: string) => fetch(`http://127.0.0.1:${running!.port}${path}`);

describe("read-only UI server", () => {
  it("serves the board, task view, metrics and factory from recorded data", async () => {
    const e = makeEngine(tempProject());
    const id = await seed(e);
    running = await startServer(e, 0);

    const board = await get("/api/board").then((r) => r.json());
    expect(board.stations.map((s: { id: string }) => s.id)).toEqual(["brief", "draft", "approve"]);
    expect(board.tasks.map((t: { id: number; state: string }) => [t.id, t.state])).toEqual([[2, "awaiting_approval"], [1, "done"]]);

    const task = await get(`/api/tasks/${id}`).then((r) => r.json());
    expect(task.attempts).toHaveLength(3);
    expect(task.attempts[2].outputs.text).toMatchObject({ text: "Short and true." });
    expect(task.attempts[1].checks.find((c: { name: string }) => c.name === "claims")).toMatchObject({ status: "failed", score: 2, run_by_name: "reviewer-1", output: "invented a claim" });
    expect(task.attempts[0].agent_name).toBe("writer-1");
    expect(task.trace.at(-1).type).toBe("task_done");

    const m = await get("/api/metrics").then((r) => r.json());
    expect(m.tasks).toMatchObject({ total: 2, done: 1, by_state: { done: 1, awaiting_approval: 1 } });
    expect(m.throughput.at(-1).done).toBe(1);
    const draft = m.stations.find((s: { id: string }) => s.id === "draft");
    expect(draft).toMatchObject({ visits: 1, attempts: 3, first_try_pass_rate: 0, cost_usd: 0.03 });
    expect(m.checks.map((c: { name: string; runs: number; passed: number }) => [c.name, c.runs, c.passed])).toEqual([
      ["length", 3, 2],
      ["claims", 2, 1],
      ["voice", 1, 1],
    ]);
    expect(m.failures).toEqual({ failed_attempts: 2, tagged: { agent: 1 }, untagged: 1 });
    expect(m.human).toEqual({ approvals: { approved: 2 }, touchpoints_per_done_task: 2 });
    expect(m.cost).toMatchObject({ measured_usd: null, reported_usd: 0.03, attempts: 3, measured_attempts: 0, unreported_attempts: 1, attempts_without_cost: 1 });
    // The cost breakdown: numbers, roles, station and check names only.
    expect(m.cost.by_role).toEqual([
      { role: "writer", measured_usd: null, reported_usd: 0.03, attempts: 3, judge_checks: 0, without_cost: 1 },
      { role: "reviewer", measured_usd: null, reported_usd: null, attempts: 0, judge_checks: 3, without_cost: 3 },
    ]);
    expect(m.cost.by_task).toEqual([{ id, brief: "Post about factories", measured_usd: null, reported_usd: 0.03, attempts: 3 }]);
    expect(m.cost.retries).toMatchObject({ measured_usd: null, reported_usd: 0.01, measured_share: null, reported_share: 0.33 });
    expect(m.cost.judges).toMatchObject({ measured_usd: null, checks: 3, measured_checks: 0 });
    expect(draft).toMatchObject({ reported_usd: 0.03, measured_usd: null });
    expect(m.agents.find((a: { name: string }) => a.name === "reviewer-1")).toMatchObject({ graded: 3, attempts: 0 });
    expect(m.agents.find((a: { name: string }) => a.name === "writer-1")).toMatchObject({ shipped: 1, first_try_streak: 0 });
    expect(draft).toMatchObject({ passed_today: 1 });

    const f = await get("/api/factory").then((r) => r.json());
    expect(f.stations[1].checks[1]).toEqual({ name: "claims", type: "judge", role: "reviewer", pass: "score >= 4" });
    expect(f.stations[1].on_fail).toEqual({ retry: 2, then: "block" });

    expect((await get("/api/tasks/999")).status).toBe(404);
  });

  it("serves the classic UI files under /classic/ and stays read-only and local", async () => {
    running = await startServer(makeEngine(tempProject()), 0);
    const html = await get("/classic/").then((r) => r.text());
    expect(html).toContain('<script src="/app.js">');
    expect((await get("/app.js")).headers.get("content-type")).toContain("javascript");
    expect((await get("/app.css")).status).toBe(200);
    const floor = await get("/floor.js");
    expect(floor.headers.get("content-type")).toContain("javascript");
    expect(await floor.text()).toContain("export function floorSvg");
    expect(await get("/app.js").then((r) => r.text())).toContain('import("/floor.js")');
    expect((await fetch(`http://127.0.0.1:${running.port}/floor.js`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`http://127.0.0.1:${running.port}/api/board`, { method: "POST" })).status).toBe(405);

    // A request whose Host is not this machine is refused (DNS rebinding).
    const status = await new Promise<number>((resolve) => {
      request({ host: "127.0.0.1", port: running!.port, path: "/api/board", headers: { host: "evil.example:80" } }, (res) => resolve(res.statusCode!)).end();
    });
    expect(status).toBe(403);
  });

  it("serves the tinyfab ant as the logo, the favicon and the empty board", async () => {
    running = await startServer(makeEngine(tempProject()), 0);
    const ant = await get("/ant.svg");
    expect(ant.status).toBe(200);
    expect(ant.headers.get("content-type")).toBe("image/svg+xml");
    expect(await ant.text()).toContain("prefers-reduced-motion");
    const mark = await get("/ant-mark.svg");
    expect(mark.status).toBe(200);
    expect(mark.headers.get("content-type")).toBe("image/svg+xml");
    expect(await mark.text()).not.toContain("animation");

    const html = await get("/classic/").then((r) => r.text());
    expect(html).toContain('<link rel="icon" href="/ant-mark.svg" type="image/svg+xml" />');
    expect(html).toContain('<img src="/ant-mark.svg" alt=""');

    const js = await get("/app.js").then((r) => r.text());
    expect(js).toContain("Nothing on the line yet. Ask your agent to create a task.");
    expect(js).toContain('liveEl.classList.toggle("busy"');
    const css = await get("/app.css").then((r) => r.text());
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.live\.on\.busy::before \{ animation: none/);

    // Still read-only: the new files answer GET only.
    expect((await fetch(`http://127.0.0.1:${running.port}/ant.svg`, { method: "POST" })).status).toBe(405);
  });

  it("serves the built React UI at / from the files on disk", async () => {
    const web = join(tempProject(), "built-ui");
    mkdirSync(join(web, "assets"), { recursive: true });
    writeFileSync(join(web, "index.html"), '<!doctype html><div id="root"></div><script type="module" src="/assets/index-abc.js"></script>');
    writeFileSync(join(web, "assets", "index-abc.js"), "console.log(1)");
    writeFileSync(join(web, "assets", "index-abc.css"), "body{}");
    writeFileSync(join(web, "assets", "font-abc.woff2"), "x");
    writeFileSync(join(web, "assets", "notes.txt"), "not a UI file type");
    running = await startServer(makeEngine(tempProject()), 0, "127.0.0.1", { webDir: web });

    const index = await get("/");
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(index.headers.get("cache-control")).toBe("no-cache");
    expect(await index.text()).toContain('<div id="root">');
    const js = await get("/assets/index-abc.js");
    expect(js.headers.get("content-type")).toContain("text/javascript");
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect((await get("/assets/index-abc.css")).headers.get("content-type")).toContain("text/css");
    expect((await get("/assets/font-abc.woff2")).headers.get("content-type")).toBe("font/woff2");

    // Only UI files: no other types, no unknown paths, no traversal, no writes.
    expect((await get("/assets/notes.txt")).status).toBe(404);
    expect((await get("/assets/missing.js")).status).toBe(404);
    expect((await get("/assets/..%2F..%2Fpackage.json")).status).toBe(404);
    expect((await get("/nope")).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${running.port}/`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`http://127.0.0.1:${running.port}/assets/index-abc.js`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`http://127.0.0.1:${running.port}/classic/`, { method: "POST" })).status).toBe(405);

    // The classic UI is still served until its files are removed.
    const classic = await get("/classic");
    expect(classic.url).toMatch(/\/classic\/$/);
    expect(await classic.text()).toContain('<script src="/app.js">');
  });

  it("links to no classic page from the React UI", () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : [join(dir, e.name)]));
    for (const file of [...sources("web/src"), "web/index.html"]) expect(readFileSync(file, "utf8"), file).not.toContain("/classic");
  });

  it("keeps the page working when the UI is rebuilt under a running server", async () => {
    const web = join(tempProject(), "built-ui");
    const build = (name: string) => {
      rmSync(join(web, "assets"), { recursive: true, force: true }); // a build empties the folder first
      mkdirSync(join(web, "assets"), { recursive: true });
      writeFileSync(join(web, "assets", `${name}.js`), `console.log("${name}")`);
      writeFileSync(join(web, "index.html"), `<!doctype html><div id="root"></div><script type="module" src="/assets/${name}.js"></script>`);
    };
    build("index-a");
    running = await startServer(makeEngine(tempProject()), 0, "127.0.0.1", { webDir: web });
    expect(await (await get("/")).text()).toContain("/assets/index-a.js");
    expect((await get("/assets/index-a.js")).status).toBe(200);

    build("index-b");
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/assets/index-b.js");
    expect((await get("/assets/index-b.js")).status).toBe(200);
    expect(await (await get("/assets/index-b.js")).text()).toContain("index-b");
    expect((await get("/assets/index-a.js")).status).toBe(404);
  });

  it("serves the UI once it is built after the server started", async () => {
    const web = join(tempProject(), "later-ui");
    running = await startServer(makeEngine(tempProject()), 0, "127.0.0.1", { webDir: web });
    const before = await get("/");
    expect(before.status).toBe(503);
    expect(await before.text()).not.toContain("restart");

    mkdirSync(join(web, "assets"), { recursive: true });
    writeFileSync(join(web, "index.html"), '<!doctype html><div id="root"></div><script type="module" src="/assets/late.js"></script>');
    writeFileSync(join(web, "assets", "late.js"), "console.log(1)");
    const after = await get("/");
    expect(after.status).toBe(200);
    expect(await after.text()).toContain('<div id="root">');
    expect((await get("/assets/late.js")).status).toBe(200);
  });

  it("never serves a file outside the UI folder", async () => {
    const project = tempProject();
    const web = join(project, "built-ui");
    mkdirSync(join(web, "assets"), { recursive: true });
    writeFileSync(join(web, "index.html"), "<!doctype html>");
    writeFileSync(join(project, "secret.json"), '{"secret": true}');
    writeFileSync(join(project, "built-ui-other.js"), "outside, next to the folder");
    running = await startServer(makeEngine(tempProject()), 0, "127.0.0.1", { webDir: web });

    // Raw request paths, sent as written (fetch would clean the dots up before sending).
    const raw = (path: string) =>
      new Promise<{ status: number; body: string }>((done, fail) => {
        const req = request({ host: "127.0.0.1", port: running!.port, path, headers: { host: `127.0.0.1:${running!.port}` } }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => done({ status: res.statusCode ?? 0, body }));
        });
        req.on("error", fail);
        req.end();
      });
    for (const path of ["/../secret.json", "/assets/../../secret.json", "/%2e%2e/secret.json", "/assets/%2e%2e/%2e%2e/secret.json", "/..%2Fsecret.json", "/../built-ui-other.js"]) {
      const r = await raw(path);
      expect(r.body, path).not.toContain("secret");
      expect(r.body, path).not.toContain("outside");
    }

    // The lookup itself, without the URL parser in front of it.
    expect(webFile(web, "/")).toBe(join(web, "index.html"));
    expect(webFile(web, "/../secret.json")).toBeNull();
    expect(webFile(web, "/assets/../../secret.json")).toBeNull();
    expect(webFile(web, "/../built-ui-other.js")).toBeNull();
    expect(webFile(web, "/index.html")).toBeNull();
    expect(webFile(web, "/assets")).toBeNull();
  });

  it("says how to build the UI when it is missing", async () => {
    running = await startServer(makeEngine(tempProject()), 0, "127.0.0.1", { webDir: join(tempProject(), "no-ui") });
    const res = await get("/");
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("npm run build");
    expect((await get("/api/board")).status).toBe(200);
  });

  it("streams events live", async () => {
    const e = makeEngine(tempProject());
    running = await startServer(e, 0);
    const res = await get("/api/stream");
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    e.createTask("agent:sam", "live one");
    let text = "";
    while (!text.includes("task_entered_station")) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('"type":"task_created"');
    await reader.cancel();
  });

  it("shows found work on the child and follow-ups on the parent", async () => {
    const e = makeEngine(tempProject());
    const parent = createAt(e, "Post about factories", "draft");
    const child = e.createTask("agent:writer-1", "Found while working on task 1: fix the footer", undefined, 0, parent.id);
    running = await startServer(e, 0);

    const c = await get(`/api/tasks/${child.id}`).then((r) => r.json());
    expect(c.found_in).toEqual({ id: parent.id, brief: "Post about factories", title: null, state: "queued" });
    const p = await get(`/api/tasks/${parent.id}`).then((r) => r.json());
    expect(p.follow_ups).toMatchObject([{ id: child.id, station: "brief", state: "awaiting_approval" }]);
    expect(p.trace.at(-1)).toMatchObject({ type: "follow_up_filed", payload: { task: child.id } });
    expect((await fetch(`http://127.0.0.1:${running.port}/api/tasks/${child.id}`, { method: "POST" })).status).not.toBe(200);
  });
});
