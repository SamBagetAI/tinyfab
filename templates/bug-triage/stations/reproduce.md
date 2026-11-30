# Reproduce

Try to make the bug happen, and write down exactly how.

1. Read the report. Do not edit any code.
2. Output `steps` in markdown with four headings: `## Steps` (numbered, from a clean start), `## Expected`, `## Actual` (with the exact error or output), `## Reproduced` ("yes", "no" or "sometimes", and on which version).
3. Submit. A script checks the four headings.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
