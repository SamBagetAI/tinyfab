# Research

Find what answers the question, and where it comes from.

1. Read the question. Note what would change the answer.
2. Output `notes`: the facts you found, one per line, including the ones that disagree.
3. Output `sources`: one full link per fact (at least 3). Prefer original sources.
4. Submit. A script checks that `sources` has at least 3 links.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
