# Write

Write a one-page brief from the research (in `upstream`).

1. Read the question and the research. Fix any feedback first.
2. Output `text` in markdown, under 3500 characters, with four headings: `## Question`, `## Answer` (the short answer first), `## Evidence` (each point with its link), `## Open questions` (what is still unknown).
3. Only say what the sources support. Say plainly where they disagree.
4. Output `decision`: the short card your human reads before approving (format in the claim). It opens with Impact: three one-line answers (For you, Code: "none", Other). Be honest in Risk.
5. Submit. Scripts check the headings and the length, then a reviewer grades claims.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
