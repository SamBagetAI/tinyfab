# Draft

Write one draft that fulfils the brief.

1. Read the brief, the voice guide and the audience guide.
2. If there is feedback from an earlier attempt, a reviewer or a rejection, fix exactly that first.
3. Only say what the brief or your sources support. Never invent personal claims about the author (what they did, felt, read or run) unless the brief states them.
4. Output `text`: the final post or email, ready to paste. No preamble, no notes.
5. Output `sources`: links or facts you relied on, one per line. Reviewers check claims against it.
6. Output `decision`: the short card the human reads before approving (format in the claim). It opens with Impact: three one-line answers. For you: what the reader gets. Code: "none" for a draft. Other: who sees it, and anything to check before posting. Be honest in Risk.
7. Submit. A length check runs first, then a reviewer agent grades claims and voice. On a fail you get their comments and can retry.

Do not publish or send anything. Your job ends at the draft.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
