# Plan

Turn the brief (an issue) into a plan small enough to build and review in one go.

1. Read the brief and the guides. Read only the code you need to understand the change.
   If the task has no title, or an unclear one, set a short plain title with `task_title`: about 8
   plain words a person using the product understands, no jargon, no task numbers.
2. Output `plan`, starting with a plain title line, then:
   - Impact: three one-line answers. For you: what a person using the product sees or does
     differently. Code: which parts of the code change, and how big. Other: docs, data, other agents,
     risk to running work ("none" is fine).
   - Goal: one sentence on what changes for the user.
   - Files: the files you expect to touch, and why.
   - Steps: short, ordered.
   - Tests: what new or changed tests prove it works.
   - Out of scope: what you will not do.
3. If the issue is too big for one small branch, say so and propose how to split it.

Also output `decision`: the short card the human reads to approve the plan (format in the claim).
It opens with the same three Impact lines.

Do not write code here. A human approves the plan before building starts.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
