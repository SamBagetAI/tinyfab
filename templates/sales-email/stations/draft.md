# Draft

Write one short sales email from the brief.

1. Read the brief. Fix any feedback first.
2. Output `text`: a subject line, then the email, under 900 characters. One reason it matters to this prospect, the offer, and the one ask.
3. No false claims about the product or the prospect: only what the brief says. No made-up numbers, customers or urgency.
4. Output `decision`: the short card your human reads before approving (format in the claim). It opens with Impact: three one-line answers (For you, Code: "none", Other). Be honest in Risk.
5. Submit. A length check runs first, then a reviewer grades claims and tone.

Do not publish, post or send anything. Your job ends at your outputs.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
