#!/usr/bin/env node
/**
 * Fills a throwaway folder with a content factory and made-up tasks at every stage, for the
 * README's pictures and for trying the UI without real work:
 *
 *   node scripts/demo.mjs /tmp/tf-demo && node dist/cli.js serve --dir /tmp/tf-demo
 *
 * Uses the built engine (run `npm run build` first). Nothing here calls a model.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Engine } from "../dist/engine/engine.js";
import { loadFactory } from "../dist/factory/schema.js";
import { main } from "../dist/main.js";
import { openDb } from "../dist/store/db.js";

const root = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: node scripts/demo.mjs <empty folder>");
mkdirSync(root, { recursive: true });
const log = console.log;
console.log = () => {};
await main(["init", "--template", "content", "--dir", root]);
console.log = log;

const e = new Engine({ root, factory: loadFactory(root), db: openDb(join(root, ".tinyfab", "tinyfab.db")) });
const writer = e.registerAgent("writer-1", ["writer"]);
const writer2 = e.registerAgent("writer-2", ["writer"]);
const reviewer = e.registerAgent("reviewer-1", ["reviewer"]);
const you = e.registerAgent("you", []);

const card = (what, risk, rec) =>
  `## Impact\n- For you: ${what}\n- Code: none, this is a draft.\n- Other: nothing is posted until you post it.\n\n## What changes\n${what}\n\n## Your conditions\n- No invented personal claims: met. Every sentence comes from the brief; the claims judge gave 5/5.\n\n## Risk\n${risk}\n\n## Recommendation\n${rec}`;
const gradeAll = async (score = 5) => {
  for (let c = e.claimCheck(reviewer.id); c; c = e.claimCheck(reviewer.id)) {
    await e.reportCheck(reviewer.id, c.check.id, c.check.name === "voice" ? Math.min(score, 4) : score, "Every sentence traces to the brief.");
  }
};
const draft = async (agent, id, text, decision) => {
  e.claim(agent.id, "writer");
  return e.submit(agent.id, id, { text, sources: "The brief", decision }, [], { usd: 0.004, tokens_in: 3100, tokens_out: 220 });
};

// 1. Done: approved and ready to publish.
const t1 = e.createTask("agent:you", "LinkedIn post: what 10 articles about software factories agree on. End with a question.");
e.approve(t1.id, "Keep it under 900 characters.", you.id);
await draft(writer, t1.id, "10 articles about software factories. They agree on 2 things.\n\nWriting code is not the bottleneck anymore. Checking it is.\n\nAnd humans do not leave. They move to the spec and the gates.\n\nWhere do you sit?", card("A 190-character post, ready to paste.", "Low. You post it yourself.", "Approve: short, on brief."));
await gradeAll();
e.approve(t1.id, "ship it", you.id);

// 2. Needs you: a draft with its decision card.
const t2 = e.createTask("agent:you", "LinkedIn post: why every gate in our factory now opens on one decision card. End with a question.");
e.approve(t2.id, "No invented personal claims.", you.id);
await draft(
  writer,
  t2.id,
  "Our factory showed too much at the approval gate.\n\nSo every gate now opens on one card: what changes, your conditions, checks, risk, recommendation. The details fold away.\n\nWhat do you need to see before you say yes?",
  card("A 230-character LinkedIn post about decision cards, ready to paste.", "Low. A draft you post yourself; nothing is published by tinyfab.", "Approve: on brief, short, ends with a question."),
);
await gradeAll();

// 3. Retried: the claims judge caught an invented claim, the writer is on its second try.
const t3 = e.createTask("agent:you", "Email to beta users: what changed this week. Three short points.");
e.approve(t3.id, undefined, you.id);
await draft(writer2, t3.id, "Hi! I spent all weekend on this release...", card("A short email.", "Low.", "Approve."));
const j = e.claimCheck(reviewer.id);
await e.reportCheck(reviewer.id, j.check.id, 2, 'Cut "I spent all weekend on this release": the brief does not say that.');
e.claim(writer2.id, "writer");

// 4. Waiting for the brief to be approved.
e.createTask("agent:you", "LinkedIn post: one lesson from running a reviewer agent on every draft.");

// 5. Queued for a writer.
const t5 = e.createTask("agent:you", "Email to the team: how to read a decision card in 30 seconds.");
e.approve(t5.id, undefined, you.id);

console.log(`demo factory in ${root}: ${e.listTasks().length} tasks`);
