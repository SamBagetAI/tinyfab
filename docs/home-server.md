# tinyfab on a home server

A recipe for running tinyfab on an always-on box (a home server, a Proxmox VM, a cloud VM) next to
agents that run there all day, and for checking the board from a laptop or a phone. It changes
nothing in tinyfab: the server still answers only on `127.0.0.1`, and you reach it through SSH.

## The shape

One VM per project. tinyfab and the agents run on the same VM, as the same user. You stay on your
laptop or phone.

```text
  VM (one per project)                              you
  +-----------------------------------------+
  | tmux: planner, builder, reviewer,       |
  |       tester (Claude Code sessions)     |
  |          |  MCP over 127.0.0.1:4317      |
  |          v                              |       laptop or phone
  | tinyfab serve (systemd user service) <--+-----  ssh -L 4317:127.0.0.1:4317
  |   project checkout, .tinyfab/           |       browser: http://localhost:4317
  +-----------------------------------------+
```

The agents talk to tinyfab on the VM itself. You never talk to tinyfab over the network: you open
an SSH tunnel to the VM and your browser talks to the end of the tunnel.

## Install

On the VM, as the user who will run the agents:

```bash
node --version                             # 22.13 or later
npm install -g github:SamBagetAI/tinyfab   # not on npm yet
```

Then either start a factory in the project checkout with `tinyfab init --template dev` (see the
[guide](guide.md#templates)), or use a factory folder the project already has (this repo keeps its
own in `dogfood/`). Run `tinyfab validate --dir <folder>` once to see that it loads.

## Where things live

- **The factory folder** is the folder that holds `factory.yaml`: the project checkout itself, or a
  subfolder of it such as `dogfood/`. Every command takes it as `--dir <folder>`.
- **The database and the outputs** are in `<folder>/.tinyfab/`: the database is `tinyfab.db` (with
  `tinyfab.db-wal` and `tinyfab.db-shm` next to it while the server runs) and every output is a plain
  file in `.tinyfab/tasks/<task>/<station>/<n>/`. Nothing is kept anywhere else.
- **Cost measurement** reads the agents' transcripts under `~/.claude/projects/` of the user running
  tinyfab (see [Cost](guide.md#cost)). That is one more reason to run tinyfab as the same user as the
  agents.
- **Backup**: stop the service, copy `<folder>/.tinyfab/`, start it again. Copying the database while
  the server writes to it can give a broken copy.

## Run it as a service

A systemd user unit keeps `tinyfab serve` running and starts it again after a crash or a reboot.
Run it as the same user as the agents, so the checks use that user's git and CI login and cost can
be measured from that user's transcripts.

Find the two paths the unit needs:

```bash
command -v tinyfab
```

```bash
dirname "$(command -v node)"
```

Write `~/.config/systemd/user/tinyfab.service`, with your paths and your factory folder in place of
the ones below:

```ini
[Unit]
Description=tinyfab factory (MCP and read-only UI on 127.0.0.1:4317)

[Service]
# The folder that holds node (from `dirname "$(command -v node)"`), then the usual ones.
Environment=PATH=/home/you/.nvm/versions/node/v22.13.0/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/you/.nvm/versions/node/v22.13.0/bin/tinyfab serve --dir /home/you/myproject --port 4317
Restart=on-failure

[Install]
WantedBy=default.target
```

Then, once:

```bash
loginctl enable-linger "$USER"
```

```bash
systemctl --user daemon-reload
```

```bash
systemctl --user enable --now tinyfab
```

`enable-linger` lets your user services run with nobody logged in, so tinyfab starts at boot. To
see what it printed, and its errors:

```bash
journalctl --user -u tinyfab -f
```

What a restart does to running work:

- `systemctl --user stop tinyfab` (or a reboot) sends SIGTERM and tinyfab stops cleanly. Claims are
  kept and leases decide: a task whose lease runs out goes back to the queue as usual. If an agent in
  tmux loses its connection over the restart, tell it to register again and go on claiming.
- Tasks left in `checking` run their remaining checks on the next start.
- Edits to `factory.yaml` are picked up without a restart. An invalid edit is reported in the log and
  the running version is kept.

**Several factories on one VM** (for example the project's main line and a second line): one unit
each, with its own `--dir` and its own `--port` (4317, 4318, ...), for example `tinyfab-speed.service`.

## Connect the agents

On the VM, in the project checkout:

```bash
tinyfab mcp-config claude
```

It prints the `claude mcp add` line for `http://127.0.0.1:4317/mcp` and the `permissions.ask` block
that keeps the human tools on "ask every time". Add both. For a second factory, pass its port
(`tinyfab mcp-config claude --port 4318`), give it another server name in `claude mcp add` (for
example `tinyfab-speed`), and change the names in the ask list to match
(`mcp__tinyfab-speed__task_approve`, and so on). `tinyfab mcp-config codex` and
`tinyfab mcp-config gemini` do the same for those clients.

Then open one tmux window per role, start Claude Code in each, and paste the standing-agent prompt
from the [guide](guide.md#standing-agents) with that window's name and role. Each session waits for
work with `task_claim` and `wait_seconds`, so it costs nothing while the queue is empty.

Never run these sessions with permission prompts turned off (bypass mode, or "always allow" on the
tinyfab server). The ask list is what makes each approval a human click; with prompts off, an agent
could approve its own work.

## Look at the board from a laptop

On the laptop:

```bash
ssh -N -L 4317:127.0.0.1:4317 you@vm
```

Then open http://localhost:4317 in the laptop's browser. Stop the tunnel with Ctrl+C.

**The local port must be the server's port.** tinyfab answers a request only when its Host header is
`127.0.0.1:<port>` or `localhost:<port>`, with the port it listens on, and refuses any other with 403
"forbidden host". That is what keeps a web page you visit from reaching it through a made-up domain
(DNS rebinding). Through `-L 8080:127.0.0.1:4317`, the browser sends `Host: localhost:8080` and is
refused. If 4317 is taken on your laptop, run the server on another port on both ends.

For a second factory, add a second forward: `-L 4318:127.0.0.1:4318`.

## From a phone

Use an SSH app that can forward ports (for example Termius or Blink on iOS, Termius or JuiceSSH on
Android). Set the same forward, local port 4317 to `127.0.0.1:4317` on the VM, connect, then open
`http://localhost:4317` in the phone's browser. Phones may close the tunnel when the SSH app goes to
the background; reopen the app to bring it back.

For a quick look without a tunnel or a browser, the board as text:

```bash
ssh you@vm tinyfab status --dir /home/you/myproject
```

`tinyfab status` only reads the database and is safe next to the running server. If `tinyfab` is
not found this way, use the full path from `command -v tinyfab`: a non-interactive SSH command may
not load the shell setup that puts node on PATH.

## Why not a VPN or a proxy

A VPN alone does not reach the UI: tinyfab listens only on `127.0.0.1`, so nothing answers on the
VM's VPN address. Use SSH over the VPN address instead, with the same command as above.

A reverse proxy in front of it (nginx, `tailscale serve` and the like) works only if it rewrites the
Host header to `127.0.0.1:4317`. Do not do that. The UI has no login, so anyone on that network would
see every task and output, and `/mcp` would let anyone on that network register as an agent and
claim, submit or report work. tinyfab stays local on purpose; the SSH login is the lock.

## What stays human

tinyfab never runs agents, pushes, merges or deploys, on a server as on a laptop. On the VM, these
stay yours:

- **Approving and rejecting at gates.** Say "approve task 12" (or reject, with your reason) in your
  own agent session, for example a Claude Code session in tmux that you reach over SSH, and click
  allow when it asks. The UI shows the decision but has no buttons.
- **Unblocking** a blocked task, **creating a task at a later station**, and **changing the
  factory** (`factory_update`): the same, one human click each.
- **Merging** the branch in your forge (GitHub, Forgejo, ...). A `ci` check, when the factory has
  one, only reads the CI result of the commit the builder pushed.
- **Deploying**, by your own means, after the merge.
