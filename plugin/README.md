# tinyfab plugin for Claude Code

Works from tinyfab 0.5.0, the first tagged release (`v0.5.0`): the plugin runs that release with
`npx`, so until the tag exists its server cannot start. Until then, install tinyfab by hand (see
the main README, "Try it").

Install, in Claude Code:

```text
/plugin marketplace add SamBagetAI/tinyfab
/plugin install tinyfab@tinyfab
```

Then say what work you want a factory for, for example "set up a tinyfab for my LinkedIn posts".
The plugin brings:

- the tinyfab MCP server (`tinyfab connect`): it starts or reuses one local server for the project
  folder, on 127.0.0.1 only;
- three skills: `design` (design the line with you, then build and check it), `board` (the board
  link and the status) and `agents` (how to run each agent in its own session).

The plugin never allows a tinyfab tool by itself: the human tools stay on "ask", and the design
skill adds them to `permissions.ask` in the project's `.claude/settings.json`. More in
[docs/guide.md](../docs/guide.md#install-the-plugin).
