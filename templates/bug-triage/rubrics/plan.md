# Fix plan rubric

Checks that the plan is grounded and small. Score 1 to 5. Pass at 4.

- 5: the cause is shown by the reproduction or the code; the fix is the smallest that works; the test would catch the bug coming back.
- 4: sound plan, one detail to firm up.
- 3: the cause is a guess the reproduction does not support, or the test is vague.
- 2: the fix is much bigger than the bug, or misses the cause.
- 1: no real plan.

Return the score and what to change.
