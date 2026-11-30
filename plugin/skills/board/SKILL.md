---
name: board
description: Show the tinyfab board for this project and where things stand. Use when the person asks for the board, the status of their factory, what waits for them, or a link to open tinyfab in the browser.
---

# Show the tinyfab board

The board is a read-only page served by the local tinyfab server of this folder, on this machine
only (127.0.0.1). The plugin starts that server the first time a tinyfab tool runs in a session,
and it stops by itself after 30 minutes with no session, no open board and no check running.

1. If there is no `factory.yaml` in the project folder yet, there is no board: offer the design
   skill instead.
2. Make sure the server runs: call `factory_describe` (any tinyfab tool starts it).
3. Read the port from `.tinyfab/server.json` (`port`) and confirm it with
   `curl -s http://127.0.0.1:<port>/health`: its `root` must be this project folder. If it does not
   answer (the server may be restarting), call `factory_describe` again and read the file again.
   The board is `http://127.0.0.1:<port>/`.
   Give the person that link. Open it in their browser only if they ask (`open <url>` on macOS,
   `xdg-open <url>` on Linux).
4. For the status in text, fetch `http://127.0.0.1:<port>/status.txt` with Bash
   (`curl -s http://127.0.0.1:<port>/status.txt`), or use `task_list`. Lead with what waits for the
   person: tasks in `awaiting_approval` (show the decision card with `task_get`) and `blocked`
   tasks.

Never approve, reject or unblock from here unless the person explicitly asks; those are human
tools and they approve each call.
