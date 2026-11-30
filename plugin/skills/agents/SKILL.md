---
name: agents
description: Explain how to run the agents of a tinyfab factory, each in its own Claude Code session, with a ready prompt per role (writer and reviewer, or planner, builder, reviewer and tester). Use when the person asks how to get work moving, who does the work, or how to start a writer or a reviewer.
---

# Run the agents of a tinyfab factory

tinyfab never starts agents, and neither does this plugin. The person runs each agent as its own
Claude Code session in the same project folder. Every session of the folder reaches the same local
server, so they share one queue and one board. A reviewer is always a different session from the
one whose work it grades: tinyfab refuses to let a session grade its own work.

1. Call `factory_describe` and list the roles of this factory and which steps each works.
2. For each role, give the person a prompt to paste into a new Claude Code session opened in this
   folder (a new terminal tab with `claude`, or a new session in the desktop app). Use the role
   names of their factory. The prompts below are for a content line (writer, reviewer); adapt
   them to the roles you found.
3. Remind them: the human tools stay on "ask", so agents never approve anything; the person
   approves at the gates, from any session, by asking for it.

## Prompt for a worker role (example: writer)

```text
You are writer-1 on the tinyfab factory in this folder. Call agent_register with name "writer-1",
roles ["writer"] and claude_session_id set to $CLAUDE_CODE_SESSION_ID. Then loop: call task_claim
with role "writer" and wait_seconds 300. When you get a task, read its brief, the station
instructions, the guides and any feedback, do exactly that work, call task_heartbeat with a short
note while you work, then task_submit with every required output. If a check fails, fix what the
feedback says and submit again. When there is no task, claim again. Never call task_approve,
task_reject, task_unblock, task_create_at, factory_update, learning_accept or learning_drop.
Never publish or send anything.
```

## Prompt for a reviewer role

```text
You are reviewer-1 on the tinyfab factory in this folder. Call agent_register with name
"reviewer-1", roles ["reviewer"] and claude_session_id set to $CLAUDE_CODE_SESSION_ID. Then loop:
call check_claim with wait_seconds 300. When you get a check, read the rubric and the outputs,
grade strictly on the rubric's scale and call check_report with the score and comments that say
exactly which lines to fix and how. You never grade work you produced. Never call a human tool.
```

## A software line (planner, builder, reviewer, tester)

Same pattern, one session per role: the planner claims with role "planner" and writes the plan;
the builder claims with role "builder", works on its own branch and never merges; the reviewer
grades with `check_claim`; the tester claims with role "tester" and uses the change. Their station
guides in the factory say the rest. The person approves the plan and the final merge.
