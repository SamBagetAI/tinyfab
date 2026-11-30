import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { FactoryPage } from "../web/src/app/FactoryPage.js";
import { TaskBody } from "../web/src/app/TaskPage.js";
import type { FactoryDescription } from "../web/src/lib/factory.js";
import type { TaskView } from "../web/src/lib/task.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Engine } from "../src/engine/engine.js";
import { learningText, normalizeLearning } from "../src/engine/learnings.js";
import { startServer, type RunningServer } from "../src/http.js";
import { HUMAN_TOOLS } from "../src/mcp/server.js";
import { learningItem, stationLearningLines, waitingLabel } from "../web/src/lib/learnings.js";
import { createAt, makeEngine, tempProject } from "./helpers.js";

const SHORT = "Short post. One idea. A question?";

/** A content-factory engine with a writer, a reviewer and a human relay named "sam". */
function setup() {
  const root = tempProject();
  const e = makeEngine(root);
  return {
    root,
    e,
    writer: e.registerAgent("writer-1", ["writer"]),
    reviewer: e.registerAgent("reviewer-1", ["reviewer"]),
    human: e.registerAgent("sam", []),
  };
}

/** Puts a task at the human "approve" gate after one passed draft attempt, so a reject goes back to draft. */
async function atGate(s: ReturnType<typeof setup>, brief = "A post") {
  const t = createAt(s.e, brief, "draft");
  s.e.claim(s.writer.id, "writer");
  await s.e.submit(s.writer.id, t.id, { text: SHORT });
  for (let c = s.e.claimCheck(s.reviewer.id); c; c = s.e.claimCheck(s.reviewer.id)) await s.e.reportCheck(s.reviewer.id, c.check.id, 5, "fine");
  expect(s.e.getTask(t.id).task).toMatchObject({ station: "approve", state: "awaiting_approval" });
  return t;
}

let priority = 0;

/** Fails the first judge on a fresh task at draft with these comments. Higher priority, so it is claimed before earlier retries. */
async function judgeFails(s: ReturnType<typeof setup>, comments: string) {
  const t = createAt(s.e, "Another post", "draft", ++priority);
  s.e.claim(s.writer.id, "writer");
  await s.e.submit(s.writer.id, t.id, { text: SHORT });
  const c = s.e.claimCheck(s.reviewer.id)!;
  await s.e.reportCheck(s.reviewer.id, c.check.id, 2, comments);
  return t;
}

describe("learnings: text", () => {
  it("takes the first plain line, without marks, cut on a word", () => {
    expect(learningText("\n- **Cite** a `source` for every number\nmore")).toBe("Cite a source for every number");
    const long = learningText("word ".repeat(60))!;
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("...")).toBe(true);
    expect(learningText("  \n ")).toBeNull();
    expect(normalizeLearning("Cite a SOURCE, for every number!")).toBe(normalizeLearning("cite a source for every number"));
  });

  it("skips a leading verdict or score and takes the line that states the reason", () => {
    expect(learningText("Fail.\nThe second sentence claims a number with no source.")).toBe("The second sentence claims a number with no source.");
    expect(learningText("Not yet: the tone is salesy.")).toBe("the tone is salesy.");
    expect(learningText("Close. One line to change: cut the last sentence.")).toBe("One line to change: cut the last sentence.");
    expect(learningText("**Score: 2/5**\n\n- Cite it or cut it")).toBe("Cite it or cut it");
    expect(learningText("Fail (score 2): no test for the new route")).toBe("no test for the new route");
    // A word that starts a reason is kept.
    expect(learningText("No source for the number")).toBe("No source for the number");
    expect(learningText("Close the file handle after reading")).toBe("Close the file handle after reading");
    // Only verdicts: nothing to learn.
    expect(learningText("Fail.\nNot yet.\nScore 2")).toBeNull();
  });
});

describe("learnings: engine", () => {
  it("a reject proposes a learning for the station the task goes back to", async () => {
    const s = setup();
    const t = await atGate(s);
    s.e.reject(t.id, "Add a concrete number\nand more detail", undefined, s.human.id);
    const [l] = s.e.learnings();
    expect(l).toMatchObject({ station: "draft", text: "Add a concrete number", state: "proposed", source: "reject", task_id: t.id, seen: 1, task_ids: [t.id] });
    expect(s.e.trace(t.id).map((ev) => ev.type)).toContain("learning_proposed");
    expect(s.e.getTask(t.id).learnings).toHaveLength(1);
    expect(s.e.taskView(t.id).learnings).toHaveLength(1);
  });

  it("a reject with send_to proposes for that station; a reject that blocks proposes nothing", async () => {
    const s = setup();
    const t = await atGate(s);
    s.e.reject(t.id, "Wrong idea", "brief", s.human.id);
    expect(s.e.learnings()[0]).toMatchObject({ station: "brief" });
    const lone = createAt(s.e, "No work yet", "approve");
    s.e.reject(lone.id, "Nobody worked this", undefined, s.human.id);
    expect(s.e.getTask(lone.id).task.state).toBe("blocked");
    expect(s.e.learnings({ task_id: lone.id })).toEqual([]);
  });

  it("a failed judge proposes for the station of the attempt; a failed command check proposes nothing", async () => {
    const s = setup();
    const t = await judgeFails(s, 'Cut "I read this last week": not in the brief.');
    expect(s.e.learnings()).toMatchObject([{ station: "draft", source: "judge", text: 'Cut "I read this last week": not in the brief.', task_id: t.id }]);

    const long = createAt(s.e, "Too long", "draft", ++priority);
    s.e.claim(s.writer.id, "writer");
    const r = await s.e.submit(s.writer.id, long.id, { text: "x".repeat(1400) });
    expect(r.checks).toMatchObject([{ name: "length", status: "failed" }]);
    expect(s.e.learnings({ task_id: long.id })).toEqual([]);
  });

  it("the same reason twice is one proposal seen twice; a reason already in the file is not proposed", async () => {
    const s = setup();
    const a = await judgeFails(s, "Cite a source for every number.");
    const b = await judgeFails(s, "cite a SOURCE for every number");
    const all = s.e.learnings();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ seen: 2, task_ids: [a.id, b.id] });
    expect(s.e.trace(b.id).map((ev) => ev.type)).toContain("learning_seen_again");

    mkdirSync(join(s.root, "learnings"), { recursive: true });
    writeFileSync(join(s.root, "learnings", "draft.md"), "# Learnings: draft\n\n- Never invent a quote (task 1, 2026-01-01)\n");
    await judgeFails(s, "Never invent a quote!");
    expect(s.e.learnings()).toHaveLength(1);
  });

  it("accept appends the line to learnings/<station>.md, and later claims and reviews at that station read it", async () => {
    const s = setup();
    const t = await judgeFails(s, "Cite a source for every number.");
    const id = s.e.learnings()[0]!.id;
    const r = s.e.acceptLearning(id, "Cite one source per number", s.human.id);
    expect(r).toMatchObject({ file: "learnings/draft.md", learning: { state: "accepted", text: "Cite one source per number", decided_by: "human(via sam)" } });
    const file = readFileSync(join(s.root, "learnings", "draft.md"), "utf8");
    expect(file).toMatch(/^# Learnings: draft\n/);
    expect(file).toMatch(new RegExp(`- Cite one source per number \\(task ${t.id}, \\d{4}-\\d{2}-\\d{2}\\)\\n$`));
    const ev = s.e.trace(t.id).find((x) => x.type === "learning_accepted")!;
    expect(ev).toMatchObject({ actor: "human(via sam)", payload: { learning_id: id, edited: true, written: true } });

    // The retry at draft and its review get the file with their guides.
    const claim = s.e.claim(s.writer.id, "writer")!;
    expect(claim.guides.map((g) => g.path)).toEqual(["guides/voice.md", "guides/audience.md", "learnings/draft.md"]);
    expect(claim.guides.at(-1)!.content).toContain("Cite one source per number");
    await s.e.submit(s.writer.id, t.id, { text: SHORT });
    expect(s.e.claimCheck(s.reviewer.id)!.guides.map((g) => g.path)).toContain("learnings/draft.md");

    expect(() => s.e.acceptLearning(id, undefined, s.human.id)).toThrow(/already accepted/);
    expect(() => s.e.dropLearning(id, undefined, s.human.id)).toThrow(/already accepted/);
    expect(s.e.learningSummary().accepted).toMatchObject({ draft: 1, brief: 0 });
  });

  it("a review that opens with a verdict proposes its reason; two reasons stay two proposals", async () => {
    const s = setup();
    await judgeFails(s, "Fail.\nThe second sentence claims a number with no source. Cite it or cut it.");
    await judgeFails(s, "Fail.\nThe tone is salesy; drop the exclamation marks.");
    expect(s.e.learnings().map((l) => [l.text, l.seen])).toEqual([
      ["The tone is salesy; drop the exclamation marks.", 1],
      ["The second sentence claims a number with no source. Cite it or cut it.", 1],
    ]);
    // A review with nothing but a verdict proposes nothing.
    const bare = await judgeFails(s, "Fail.");
    expect(s.e.learnings({ task_id: bare.id })).toEqual([]);
  });

  it("seen counts tasks, not retries of the same task", async () => {
    const s = setup();
    const t = await judgeFails(s, "Fail.\nCite a source for every number.");
    // The retry of the same task gets the same reason again: still one task.
    s.e.claim(s.writer.id, "writer");
    await s.e.submit(s.writer.id, t.id, { text: SHORT });
    await s.e.reportCheck(s.reviewer.id, s.e.claimCheck(s.reviewer.id)!.check.id, 2, "Not yet: cite a source for every number");
    expect(s.e.learnings()).toMatchObject([{ seen: 1, task_ids: [t.id] }]);
    expect(s.e.trace(t.id).map((ev) => ev.type)).not.toContain("learning_seen_again");
    const other = await judgeFails(s, "Cite a source for every number!");
    expect(s.e.learnings()).toMatchObject([{ seen: 2, task_ids: [t.id, other.id] }]);
  });

  it("a reject reports only the learning it proposed, never an older one of the same task", async () => {
    const s = setup();
    // The task first fails a review (a learning for draft), then passes and reaches the gate.
    const t = await judgeFails(s, "Cite a source for every number.");
    s.e.claim(s.writer.id, "writer");
    await s.e.submit(s.writer.id, t.id, { text: SHORT });
    for (let c = s.e.claimCheck(s.reviewer.id); c; c = s.e.claimCheck(s.reviewer.id)) await s.e.reportCheck(s.reviewer.id, c.check.id, 5, "fine");
    // A reject whose note is only a verdict proposes nothing, and says nothing about the older one.
    expect(s.e.reject(t.id, "Not yet.", undefined, s.human.id)).not.toHaveProperty("learning_proposed");
    expect(s.e.learnings({ task_id: t.id })).toHaveLength(1);
  });

  it("refuses an empty or multi-line rewrite", async () => {
    const s = setup();
    await judgeFails(s, "Cite a source.");
    const id = s.e.learnings()[0]!.id;
    expect(() => s.e.acceptLearning(id, "  ", s.human.id)).toThrow(/must not be empty/);
    expect(() => s.e.acceptLearning(id, "one\ntwo", s.human.id)).toThrow(/one line/);
    expect(s.e.learnings()[0]!.state).toBe("proposed");
  });

  it("drop writes no file, records the note, and the reason may come back later", async () => {
    const s = setup();
    const t = await judgeFails(s, "Cite a source.");
    const id = s.e.learnings()[0]!.id;
    expect(s.e.dropLearning(id, "one-off", s.human.id).learning).toMatchObject({ state: "dropped", note: "one-off" });
    expect(existsSync(join(s.root, "learnings"))).toBe(false);
    expect(s.e.trace(t.id).map((ev) => ev.type)).toContain("learning_dropped");
    await judgeFails(s, "Cite a source.");
    expect(s.e.learnings({ state: "proposed" })).toHaveLength(1);
  });

  it("other stations never receive the file, and nothing writes it without accept", async () => {
    const s = setup();
    await judgeFails(s, "Cite a source.");
    expect(existsSync(join(s.root, "learnings"))).toBe(false);
    expect(s.e.board().learnings_waiting).toBe(1);
  });
});

describe("learnings: MCP and API", () => {
  let running: RunningServer | undefined;
  const clients: Client[] = [];
  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => {});
    await running?.close();
    running = undefined;
  });
  async function connect(port: number) {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    clients.push(client);
    return client;
  }
  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return res.isError ? { error: res.content[0]!.text } : JSON.parse(res.content[0]!.text);
  }

  it("keeps the two new tools human: on the ask list and described as HUMAN ACTION", async () => {
    expect(HUMAN_TOOLS).toEqual(expect.arrayContaining(["learning_accept", "learning_drop"]));
    const s = setup();
    running = await startServer(s.e as Engine, 0);
    const c = await connect(running.port);
    const tools = (await c.listTools()).tools;
    for (const name of ["learning_accept", "learning_drop"]) expect(tools.find((t) => t.name === name)!.description).toMatch(/^HUMAN ACTION/);
    expect(tools.find((t) => t.name === "learning_list")!.description).not.toMatch(/HUMAN ACTION/);
  });

  it("reject, learning_list, learning_accept, then the next claim reads the learning", async () => {
    const s = setup();
    const t = await atGate(s);
    running = await startServer(s.e, 0);
    const human = await connect(running.port);
    const writer = await connect(running.port);
    await call(human, "agent_register", { name: "sam" });
    await call(writer, "agent_register", { name: "writer-2", roles: ["writer"] });

    const rej = await call(human, "task_reject", { task_id: t.id, note: "Open with the number" });
    expect(rej).toMatchObject({ id: t.id, station: "draft", learning_proposed: { station: "draft", text: "Open with the number" } });
    const [l] = await call(writer, "learning_list", { state: "proposed" });
    expect((await call(human, "task_get", { task_id: t.id })).learnings).toHaveLength(1);

    expect(await call(human, "learning_accept", { learning_id: l.id })).toMatchObject({ file: "learnings/draft.md" });
    const claim = await call(writer, "task_claim", { role: "writer" });
    expect(claim.guides.at(-1)).toMatchObject({ path: "learnings/draft.md" });
    expect(claim.guides.at(-1).content).toContain("Open with the number");

    const base = `http://127.0.0.1:${running.port}`;
    const list = await (await fetch(`${base}/api/learnings`)).json();
    expect(list).toMatchObject([{ id: l.id, state: "accepted" }]);
    expect((await fetch(`${base}/api/learnings`, { method: "POST" })).status).toBe(405);
    const factory = await (await fetch(`${base}/api/factory`)).json();
    expect(factory.learnings).toMatchObject({ waiting: [], accepted: { draft: 1 } });
  });
});

describe("learnings: page models", () => {
  const row = { id: 4, station: "draft", text: "Cite a source", state: "proposed", source: "judge", task_id: 12, seen: 3, task_ids: [12, 14, 19] };
  it("shows a waiting proposal with its count and the sentence to say", () => {
    expect(learningItem(row)).toEqual({
      id: 4,
      text: "Cite a source",
      meta: "for draft · from a failed review · seen 3 times · tasks 12, 14, 19",
      state: "waiting for you",
      command: "accept learning 4",
    });
    expect(learningItem({ ...row, state: "accepted", seen: 1, task_ids: [12], source: "reject" })).toMatchObject({
      meta: "for draft · from a reject · task 12",
      state: "accepted",
      command: null,
    });
  });
  it("sums them per station and for the board", () => {
    expect(stationLearningLines({ waiting: [row], accepted: { draft: 2, brief: 0 } }, ["brief", "draft", "approve"])).toEqual(["draft: 1 waits for you, 2 in learnings/draft.md"]);
    expect(waitingLabel(0)).toBeNull();
    expect(waitingLabel(2)).toBe("2 learnings wait for you");
  });

  it("the task page shows this task's proposal and the copy command; the factory page lists the waiting ones", async () => {
    const s = setup();
    const t = await atGate(s);
    s.e.reject(t.id, "Open with the number", undefined, s.human.id);
    const view = s.e.taskView(t.id) as unknown as TaskView;
    const task = renderToStaticMarkup(createElement(TaskBody, { view }));
    expect(task).toContain("Learnings from this task");
    expect(task).toContain("Open with the number");
    expect(task).toContain("<code>accept learning 1</code>");
    expect(task).not.toMatch(/<form/);

    const f = { ...s.e.describe(), learnings: s.e.learningSummary() } as unknown as FactoryDescription;
    const page = renderToStaticMarkup(createElement(FactoryPage, { factory: f }));
    expect(page).toContain("Learnings waiting for you");
    expect(page).toContain("<li>draft: 1 waits for you</li>");
  });
});
