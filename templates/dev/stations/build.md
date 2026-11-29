# Build

Implement the approved plan (in `upstream`, from the plan station) on a new local branch. Notes the human left when approving (in `human_notes`) are part of the plan and win over it.

1. Create a branch from the main branch, for example `tinyfab/task-<id>-<slug>`. Never commit to the main branch.
2. Make the change and its tests. Keep it to the plan; note anything you had to change.
3. Run the project's checks yourself before submitting.
4. Commit on your branch. Do not merge or open a pull request. Push only if this factory runs the `ci` check at the test station: then push your own branch (`git push -u origin <branch>`, never the main branch) after every commit you submit, so CI runs on it.
5. Output:
   - `branch`: the branch name only.
   - `summary`: what changed and why, and anything that differs from the plan.
   Do not send a diff: tinyfab computes it from `branch` (`git diff main...<branch>`).
6. Submit. tinyfab stores the diff of your branch, runs the checks in a clean checkout of it, then a reviewer agent grades the diff. On a fail you get the output and the reviewer's comments.

At each step, call `task_heartbeat` with a short `note` on what you are doing now (for example: reading the code, running tests, rebasing). It keeps your lease and shows the human the line is moving.

## Work found along the way

Found other work that is not part of this task? File it with `task_create` and `found_in` set to this task's id, with a brief starting "Found while working on task N:". Do not do it in this task. The new task starts at the first station and waits for a person like any other.
