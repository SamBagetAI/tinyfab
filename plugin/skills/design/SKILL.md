---
name: design
description: Design and start a tinyfab factory from the person's own description of their work. Use when someone wants to set up tinyfab, turn a piece of recurring work (posts, emails, code, research, anything) into steps with checks and approvals, or asks for "a tinyfab for my ...". Listens first, proposes the line in plain words, and writes files only after the person agrees.
---

# Design a tinyfab factory with the person

tinyfab runs a line of steps (stations) for a piece of work: agents do the work, scripts and
reviewer agents check it, and the person decides at the gates. It stops at "ready": tinyfab never
publishes, sends, merges or deploys. Your job here is to help the person think their line through,
then build it from what they said. There is no template to pick: you build from their description.

## Before you start

- The tinyfab tools come from this plugin's MCP server (`mcp__plugin_tinyfab_tinyfab__*`), which
  runs the tinyfab release the plugin pins. The first start downloads and builds it, which can take
  a minute. If the tools are missing, run
  `npx -y github:SamBagetAI/tinyfab#v0.5.0 --version` once with Bash to warm it. If npx cannot
  find that version, it is not released yet: tell the person the plugin works from the first
  tagged release, and until then tinyfab can be installed by hand (the README's "Try it").
  Otherwise ask the person to run `/mcp` and reconnect tinyfab.
- If `factory.yaml` already exists in the project folder, the factory is running. Do not edit it on
  disk. To change it, draft the new content, check it with `factory_check`, show the person the
  plain summary, and only when they ask for the change call `factory_update` (a human tool: they
  approve the call). Stop here for a running factory.

## 1. Listen

Ask the person to describe the work and its steps in their own words: what they make, how often,
how they do it today, what bothers them. Do not show yaml or tinyfab words (station, judge, gate)
yet. Let them talk; take notes.

## 2. Ask only where it is vague

At most about 5 questions, one at a time, each with a suggested answer they can just accept.
Pick from these, skip any their description already answers:

- What does "done" mean? (Suggest: ready for you to post, send or merge; tinyfab stops there.)
- Where do you want to decide? (Suggest: before work starts, and on the final result.)
- What makes the work good or bad? (These become checks: hard limits as scripts, judgment as a
  reviewer's rubric.) Ask for one or two examples they liked, to capture their voice or standard.
- Who reads or uses it? (Becomes the audience guide.)
- What must never happen? (Becomes a hard check, for example "no made-up numbers".)

## 3. Propose the line in plain words

One line per step, in their words:

- who does it: "you" (a person) or an agent role such as "writer", "reviewer", "builder";
- what it hands over (the outputs);
- what is checked: cheap script checks first (length, format, tests), then a reviewer agent with
  a rubric; the one who did the work never grades it;
- what happens on a fail: rewrite with the feedback, up to N times, then stop for you (or go back
  to an earlier step);
- where the person decides.

End with "Done means: ...". Keep it short enough to read in one go.

## 4. Adjust until they say it is right

Change the line as they ask. Nothing is written before they agree.

## 5. Build from the agreed line, factory.yaml last

Write the supporting files in the project folder first:

- Station guides, for example `stations/draft.md`: what the agent at that step does, step by
  step, which outputs to send, and "do not publish or send anything".
- Guides every agent reads, listed under `guides:`: for content, `guides/voice.md` (from their
  examples: sentence length, words they use and avoid, how they open and close) and
  `guides/audience.md`; for code, `AGENTS.md` (how to work in the repo, how to run the tests).
- Rubrics for reviewer checks, for example `rubrics/voice.md`: a 1 to 5 scale with what each score
  looks like, and "return the score and the lines to fix".
- Check scripts, for example `checks/length.mjs`: small Node scripts (pattern below).
- Add `.tinyfab/tinyfab.db*` to `.gitignore` (create the file if needed).
- Keep the human tools on "ask": add these to `permissions.ask` in the project's
  `.claude/settings.json` (merge with what is there; never put a tinyfab tool under `allow`):
  `mcp__plugin_tinyfab_tinyfab__task_approve`, `mcp__plugin_tinyfab_tinyfab__task_reject`,
  `mcp__plugin_tinyfab_tinyfab__task_unblock`, `mcp__plugin_tinyfab_tinyfab__task_create_at`,
  `mcp__plugin_tinyfab_tinyfab__factory_update`, `mcp__plugin_tinyfab_tinyfab__learning_accept`,
  `mcp__plugin_tinyfab_tinyfab__learning_drop`.

Do not write `factory.yaml` yet: as soon as a valid one is on disk, tinyfab starts the server for
this folder. Keep it as a draft in the conversation until step 6 says it is clean.

## 6. Check the draft, then write factory.yaml

1. Call `factory_check` with the full draft content (it finds the guides, rubrics and scripts you
   just wrote). Fix every problem it lists (each comes with a fix), and check again until it says
   `ok`.
2. Run each script check once with Bash on a sample output, so it is known to work, for example
   `printf 'A short sample post' > /tmp/sample.txt && TINYFAB_OUTPUT_TEXT=/tmp/sample.txt node checks/length.mjs`.
3. Read the `factory_check` summary back to the person. It should match the line they agreed on.
   Write `factory.yaml` only when the check is `ok` and they say go.
4. Once `factory.yaml` is written, the other tinyfab tools appear (if not, ask the person to run
   `/mcp` and reconnect tinyfab). The server starts by itself for this folder.
5. Give the board link (see the board skill) and offer to file their first idea with `task_create`
   (it starts at the first step and waits for them like any other).
6. Point to the agents skill for running the agents, each in its own session. You never start them.

## factory.yaml reference

```yaml
version: 1
name: bakery-posts                 # lowercase, digits, dashes
description: One line on what the line makes.
guides:                            # files every agent reads (add `for: [writer]` to limit)
  - path: guides/voice.md
roles:                             # every role used below, with one line each
  writer: { description: Drafts the post }
  reviewer: { description: Grades drafts; never grades its own work }
stations:                          # in order; the last one ends in done
  - id: idea                       # a person's step: no role, gate: human
    description: You write the idea and approve it to start.
    gate: human
  - id: draft                      # an agent's step
    role: writer
    instructions: stations/draft.md
    outputs:                       # kinds: text, file, url, diff
      - { name: text, kind: text }
      - { name: photo_idea, kind: text, required: false }
    checks:                        # run in order; the first fail stops
      - { type: command, name: length, run: node checks/length.mjs --max 1300 }
      - { type: judge, name: voice, role: reviewer, rubric: rubrics/voice.md, pass: "score >= 4" }
    on_fail: { retry: 2, then: block }   # or then: <an earlier station id> to send it back
  - id: final-read
    description: You read it. Approve = ready to post. Reject = back to drafting with your note.
    gate: human
    next: done
```

Other fields: `gate: human` on an agent's station (the person approves its result),
`decision_card: true` (the agent also writes a short card for that gate), `next: <id>` to jump,
`limits` (`max_attempts`, `lease_minutes`, `max_output_chars`). A judge's role must differ from the
station's role.

## Check script pattern

tinyfab runs the command in the project folder and passes each output as a file path in
`TINYFAB_OUTPUT_<NAME>` (name in capitals, dashes as underscores). Exit 0 to pass; anything else
fails, and what the script prints goes back to the agent as feedback, so say exactly what to fix.

```js
// checks/length.mjs: fails when the text is longer than --max characters.
import { readFileSync } from "node:fs";
const i = process.argv.indexOf("--max");
const max = i > -1 ? Number(process.argv[i + 1]) : 1300;
const text = readFileSync(process.env.TINYFAB_OUTPUT_TEXT, "utf8").trim();
if (text.length > max) {
  console.error(`The post is ${text.length} characters; the limit is ${max}. Cut ${text.length - max}.`);
  process.exit(1);
}
console.log(`ok: ${text.length}/${max} characters`);
```

## Worked example: Maya's bakery posts

Maya says: "I want two LinkedIn posts a week about the bakery. I jot ideas in my phone. Posts
should sound like me, no made-up numbers, not too long, and nothing goes out before I say yes.
Sometimes a photo idea would help."

Questions, one at a time: who reads them (suggest: local customers, other owners, suppliers)?
Paste two posts you liked. Anything off limits (suggest: prices, staff names)? Hashtags and emoji
(suggest: at most 3 hashtags, no emoji)? A photo idea always, or only when you ask?

Proposed line:
1. Idea (you): you write the idea in a line or two and approve it to start.
2. Draft (writer agent): writes the post and, if asked, a photo idea. Checked: under 1300
   characters and at most 3 hashtags (scripts), then no numbers or claims without a source, and
   sounds like you (a reviewer agent, never the writer). On a fail it rewrites with the feedback,
   up to 2 times, then stops for you.
3. Final read (you): approve and it is ready to post; reject sends it back with your note.
Done means: ready for you to post. tinyfab never posts.

Built from that line: `guides/voice.md` (from her two posts), `guides/audience.md`,
`stations/draft.md`, `rubrics/claims.md`, `rubrics/voice.md`, `checks/length.mjs` and
`checks/hashtags.mjs` first; then `factory_check` on the draft (stations idea, draft, final-read;
roles writer and reviewer; an optional `photo_idea` output) until ok; then, once Maya has read the
summary and says go, `factory.yaml`.

## Never

- Never offer a template choice: build from what the person said.
- Never edit a running `factory.yaml` on disk: changes go through `factory_update`, on ask.
- Never call a human tool (`task_approve`, `task_reject`, `task_unblock`, `task_create_at`,
  `factory_update`, `learning_accept`, `learning_drop`) unless the person explicitly asks for that
  action, and never allow them in settings.
- Never start agents, and never publish, send, merge or deploy anything.
