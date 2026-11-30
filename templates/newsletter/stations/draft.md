# Draft

Write this week's newsletter from the notes in the brief.

1. Read the brief. Fix any feedback first.
2. Output `text` in markdown with three headings, in this order: `## Intro` (two or three sentences), `## This week` (one short paragraph per item), `## Links` (every link from the notes, one per line).
3. Keep it under 6000 characters. Only say what the notes say.
4. Output `decision`: the short card your human reads before approving (format in the claim). It opens with Impact: three one-line answers (For you, Code: "none", Other). Be honest in Risk.
5. Submit. Scripts check the headings, at least 3 links and the length, then a reviewer grades claims.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
