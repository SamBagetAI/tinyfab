# Contributing

Thanks for helping. tinyfab is small on purpose: one engine that moves tasks between stations, an MCP
server for the agents, a read-only UI for the person. It never runs agents and never acts outside the
project folder. Changes that keep it that way are the easiest to take.

## Before you start

For anything larger than a fix, open an issue first and say what you want to change and why.
[docs/spec.md](docs/spec.md) has the principles the code keeps; a change that breaks one of them
needs a reason.

## Running it

```bash
node --version       # 22.13 or later
npm install          # also builds dist/
npm test             # the whole suite, no network, no model
npm run typecheck
```

Try the UI on made-up tasks:

```bash
node scripts/demo.mjs /tmp/tf-demo && node dist/cli.js serve --dir /tmp/tf-demo
```

## Calling tools from a shell

`scripts/mcp-call.mjs` calls tinyfab tools without an agent. It never picks a server for you: pass
`--url` (or set `TINYFAB_URL`), and add `--factory <name>` to stop before anything is registered when
the server runs another factory. It prints the factory name and folder it reached first.

```bash
node dist/cli.js serve --dir /tmp/tf-demo --port 4399
```

```bash
node scripts/mcp-call.mjs --url http://127.0.0.1:4399/mcp --factory content tester '[]' factory_describe '{}'
```

Run test calls against a temporary factory like this one, never the dogfood server on port 4317.

## A map of the code (optional)

[graphify](https://github.com/Graphify-Labs/graphify) turns the repo into a graph you and your agent
can ask instead of searching files. It needs Python 3.11 or later.

```bash
pipx install graphifyy        # the CLI
graphify install              # the /graphify skill for your agent
graphify hook install         # rebuild the map after each commit
npm run graph                 # build it now: graphify-out/graph.html, GRAPH_REPORT.md, graph.json
```

The map stays on your machine: `graphify-out/` is ignored by git. [AGENTS.md](AGENTS.md) tells agents
to use it when it is there.

## Checks

| Command | Needs | Runs on pull requests |
|---|---|---|
| `npm run typecheck` | nothing | yes |
| `npm test` | nothing | yes |
| the package installs and runs | nothing | yes |
| `npm run record` | Google Chrome | no: re-records the README's GIF and social card from `scripts/demo.mjs` |

A change comes with tests (`test/`) and with [docs/guide.md](docs/guide.md) brought up to date. The
README stays short. After a change to how the UI looks, run `npm run record`; a new social preview is
uploaded by hand in Settings → General → Social preview.

## tinyfab builds tinyfab

You can send a change through the repo's own factory: `node dist/cli.js serve --dir dogfood`, then
connect agents with the roles in [dogfood/factory.yaml](dogfood/factory.yaml). A plan approved there
and a branch that reached merge-ready make a good pull request.

## Rules

- **Everything in English**, with plain words: code, comments, messages, docs.
- **Human actions stay human.** Approve, reject, unblock and factory changes are never automatic and
  never exposed without being marked as human actions.
- **The builder never grades itself**, and holdout files and scorer logs never go out over MCP.
- **Never commit real work data** (outputs, databases) or a real key or token. Pictures come from
  `scripts/demo.mjs`.

## Pull requests

- One change per pull request, with a short description of what it changes for the person running
  a factory.
- Say which checks you ran. The automatic ones must pass.

By sending a pull request you agree that your change is released under the [MIT license](LICENSE).
