# Security

tinyfab coordinates agents that do real work and stops at the gates where a person decides, so a hole
in it matters: a way past a human gate, or a way to make it leak what it keeps.

## Reporting a problem

Please do not open a public issue. Use GitHub's private reporting instead: on this repository,
Security, then "Report a vulnerability". Say what you found, how to reproduce it, and what someone
could do with it.

You will get an answer within a week. Once it is fixed, you are credited in the fix unless you ask
not to be.

## What counts

For example: an agent that passes a human gate, changes the factory or unblocks a task without a
human action; an agent that grades its own work; holdout files or a scorer's log reaching an agent;
the server or the UI answering a request from another machine or another site; a factory file or an
output that makes tinyfab run something it was not configured to run.

## What it does not promise

tinyfab cannot prove that a person is behind an approval relayed by their agent: keep the human
tools on "ask every time" in your agent. Costs are what agents report. An agent with shell access on
the same machine can read files tinyfab cannot hide from it, so keep holdout files outside the
project and out of your agent's reach.
