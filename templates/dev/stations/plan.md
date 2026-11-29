# Plan

Turn the brief (an issue) into a plan small enough to build and review in one go.

1. Read the brief and the guides. Read only the code you need to understand the change.
2. Output `plan` with:
   - Goal: one sentence on what changes for the user.
   - Files: the files you expect to touch, and why.
   - Steps: short, ordered.
   - Tests: what new or changed tests prove it works.
   - Out of scope: what you will not do.
3. If the issue is too big for one small branch, say so and propose how to split it.

Also output `decision`: the short card the human reads to approve the plan (format in the claim).

Do not write code here. A human approves the plan before building starts.
