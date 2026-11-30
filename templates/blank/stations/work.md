# Work

Describe what an agent should do at this station, what good looks like, and what to put in each output.

Start what you produce with a plain title line, then Impact: three one-line answers. For you: what a
person sees or does differently. Code: what changes in the code, and how big ("none" if nothing).
Other: docs, data, other people or risk ("none" is fine). If this station writes a decision card
(`decision_card: true`), the card opens with the same Impact lines.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
