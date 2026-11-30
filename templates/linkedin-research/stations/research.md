# Research

Find what the post needs, and where it comes from.

1. Read the brief. Note the claims the post will need to make.
2. Output `notes`: the facts you found, one per line, each in plain words.
3. Output `sources`: one full link per fact (at least 2). Prefer the original source over a summary of it.
4. Submit. A script checks that `sources` has at least 2 links.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
