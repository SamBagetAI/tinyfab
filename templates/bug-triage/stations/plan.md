# Plan

Propose labels and a fix plan from the report and the reproduction (in `upstream`).

1. Read both. Do not edit any code, and do not file or label anything anywhere: your outputs are text for your human.
2. Output `labels`: severity (low, medium, high), area, and "bug" or "not a bug", one per line.
3. Output `plan`: the likely cause, with the file or function if you found it; the smallest fix; how to test it; and the risk.
4. Output `decision`: the short card your human reads before approving (format in the claim). It opens with Impact: three one-line answers (For you, Code: "none", Other). Be honest in Risk.
5. Submit. A reviewer grades the plan.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
