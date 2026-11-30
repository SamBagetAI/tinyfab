# Draft

Write one LinkedIn post from the brief and the research (in `upstream`).

1. Read the brief, the research notes and the voice guide. Fix any feedback first.
2. Only say what the notes and sources support. Never invent personal claims about the author.
3. Output `text`: the post, ready to paste, under 1300 characters. No preamble.
4. Output `sources`: the links you relied on, one per line.
5. Output `decision`: the short card your human reads before approving (format in the claim). It opens with Impact: three one-line answers (For you, Code: "none", Other). Be honest in Risk.
6. Submit. A length check runs first, then a reviewer grades claims and voice.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
