import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { Engine, EngineError, FAILURE_CAUSES } from "../engine/engine.js";
import { checkFactory, FactoryError } from "../factory/schema.js";
import { MAX_WAIT_SECONDS, waitForWork } from "./wait.js";

export const VERSION = "0.4.0";

/** Tools that act for a human. Keep them on "ask every time" in your agent. */
export const HUMAN_TOOLS = ["task_approve", "task_reject", "task_unblock", "task_create_at", "factory_update", "learning_accept", "learning_drop"] as const;

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

const waitSeconds = z
  .number()
  .int()
  .min(0)
  .max(MAX_WAIT_SECONDS)
  .optional()
  .describe(`Wait up to this many seconds (max ${MAX_WAIT_SECONDS}) for work to arrive; default 0 answers at once`);

const waited = (seconds: number | undefined) => (seconds ? ` after waiting ${seconds} s` : "");

function ok(value: unknown): Result {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(e: unknown): Result {
  const msg = e instanceof EngineError || e instanceof FactoryError ? e.message : `Internal error: ${(e as Error).message}`;
  return { content: [{ type: "text", text: msg }], isError: true };
}

/** How long task_submit and check_report wait for the checks before answering with the task in "checking". */
export const REPLY_WAIT_MS = 20_000;

export interface SessionOptions {
  /** Reply wait for task_submit and check_report. Default REPLY_WAIT_MS; tests set it lower. */
  replyWaitMs?: number;
}

/**
 * Waits for `work` up to `ms`. Finished in time: its result (or its error). Not finished: the
 * answer of `early()`, while the work keeps running; its result is recorded in the store either way.
 */
async function replyWithin<T>(work: Promise<T>, ms: number, early: () => unknown): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((r) => {
    timer = setTimeout(() => r("late"), ms);
  });
  try {
    const first = await Promise.race([work.then((value) => ({ value })), late]);
    if (first === "late") {
      work.catch(() => {}); // the engine records its own errors; nobody waits for this one now
      return early();
    }
    return first.value;
  } finally {
    clearTimeout(timer);
  }
}

/** Description of factory_check, shared by the session server and by `tinyfab connect` before a factory exists. */
export const FACTORY_CHECK_DESCRIPTION =
  "Checks a draft factory.yaml with the real rules and writes nothing. Returns ok, or every problem with a plain one-line fix, and a plain-words summary of the line (steps, who does each, what is checked, where the person decides). Guide, rubric and instruction files are looked for in the project folder, so write them before checking. Use it before the person starts the factory and before proposing a factory_update.";

/** Adds the read-only factory_check tool to a server. `root` is the project folder. */
export function registerFactoryCheck(server: McpServer, root: string): void {
  server.registerTool(
    "factory_check",
    {
      description: FACTORY_CHECK_DESCRIPTION,
      inputSchema: { content: z.string().min(1).describe("The full draft factory.yaml") },
      annotations: { readOnlyHint: true },
    },
    ({ content }) => {
      try {
        return ok(checkFactory(content, root));
      } catch (e) {
        return fail(e);
      }
    },
  );
}

/** The MCP server of one session, plus what to do when that session ends. */
export type SessionServer = McpServer & {
  /** Returns the work held by every agent registered in this session to the queue. Runs once. */
  closeSession(reason: string): void;
};

/**
 * One MCP server per client session. The session remembers which agent registered,
 * so the agent id never has to travel in tool arguments.
 */
export function createSessionServer(engine: Engine, opts: SessionOptions = {}): SessionServer {
  const server = new McpServer({ name: "tinyfab", version: VERSION });
  const replyWaitMs = opts.replyWaitMs ?? REPLY_WAIT_MS;
  /** The reply when checks outlive the reply wait: the task as recorded now and the checks done so far. */
  const stillChecking = (taskId: number) => {
    const t = engine.getTask(taskId);
    const latest = t.attempts.at(-1) as { id: number; checks: { name: string; type: string; status: string; output: string | null }[] } | undefined;
    return {
      attempt_id: latest?.id ?? null,
      task: t.task,
      checks_running: true,
      checks: (latest?.checks ?? []).map((c) => ({ name: c.name, type: c.type, status: c.status, output: c.output })),
      next: `Checks are still running; the result is recorded either way. Follow it with task_get ${taskId}; do not submit again.`,
    };
  };
  let agentId: string | null = null;
  let agentName = "unregistered";
  // A session may register more than once; each id can hold work when the session ends.
  const registered: string[] = [];
  let closed = false;

  const needAgent = (): string => {
    if (!agentId) throw new EngineError("Call agent_register first (name + roles) in this session.");
    return agentId;
  };
  const actor = () => (agentId ? `agent:${agentName}` : "agent:unregistered");
  const run = async (fn: () => unknown | Promise<unknown>): Promise<Result> => {
    try {
      return ok(await fn());
    } catch (e) {
      return fail(e);
    }
  };

  /**
   * Waits for work for up to `seconds`. While waiting, sends a progress notification every 15 s
   * when the client sent a progress token, so clients that reset their timeout on progress keep
   * the call open. Cancelling the call or closing the session ends the wait.
   */
  const waitFor = <T>(tryClaim: () => T | null, seconds: number | undefined, extra: ToolExtra) => {
    const token = extra._meta?.progressToken;
    return waitForWork(engine, tryClaim, {
      seconds: seconds ?? 0,
      signal: extra.signal,
      onTick:
        token === undefined
          ? undefined
          : (waitedSeconds) => {
              extra
                .sendNotification({
                  method: "notifications/progress",
                  params: { progressToken: token, progress: waitedSeconds, total: seconds, message: `Waiting for work (${waitedSeconds} s)` },
                })
                .catch(() => {});
            },
    });
  };

  server.registerTool(
    "agent_register",
    {
      description:
        "Start here. Registers this session as an agent with a name and the roles it will work (see factory_describe for roles). Human actions (approve, reject, unblock) only need a name.",
      inputSchema: {
        name: z.string().min(1),
        roles: z.array(z.string()).default([]),
        claude_session_id: z
          .string()
          .optional()
          .describe("Claude Code only: your own session id from $CLAUDE_CODE_SESSION_ID, so tinyfab can measure your token cost from your own transcript"),
      },
    },
    ({ name, roles, claude_session_id }) =>
      run(() => {
        const a = engine.registerAgent(name, roles, claude_session_id);
        agentId = a.id;
        agentName = a.name;
        registered.push(a.id);
        const { name: factoryName, folder } = engine.describe({ sweep: false });
        const factory = { name: factoryName, folder };
        const where = `You are on factory "${factory.name}" in ${factory.folder}.`;
        return {
          agent: a,
          factory,
          next: `${where} ${roles.length ? "Call task_claim with one of your roles." : "You can create tasks, list them and relay human approvals."}`,
        };
      }),
  );

  server.registerTool(
    "factory_describe",
    { description: "Describes the factory: stations in order, roles, outputs, checks and task counts per state." },
    () => run(() => engine.describe()),
  );

  registerFactoryCheck(server, engine.root);

  server.registerTool(
    "factory_update",
    {
      description:
        "HUMAN ACTION. Only call this when the human user explicitly asks to change the factory. Replaces factory.yaml with new content after validating it, then reloads the running factory. Invalid content is refused with the list of problems.",
      inputSchema: {
        content: z.string().min(1).describe("The full new factory.yaml"),
        reason: z.string().min(1).describe("Why the factory changes; recorded with the version"),
      },
    },
    ({ content, reason }) => run(() => engine.updateFactory(content, reason, `human(via ${agentName})`)),
  );

  server.registerTool(
    "task_create",
    {
      description:
        "Adds a task to the factory at the first station, so it meets the first gate like any other. A human-only first station (gate: human) waits for task_approve. Found work outside your task? File it here with found_in set to the task you were working on, instead of doing it there. To place a task at a later station, a human uses task_create_at.",
      inputSchema: {
        brief: z.string().min(1).describe("What should be produced, for whom, and why"),
        station: z.string().optional().describe("Only the first station is accepted; kept for older clients."),
        priority: z.number().int().default(0),
        found_in: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Id of the task you were working on when you found this work. The new task starts at the first station."),
        title: z
          .string()
          .max(80)
          .optional()
          .describe("A short title in plain words: about 8 words, no jargon, no task numbers. Shown in lists; the brief stays behind it."),
      },
    },
    ({ brief, station, priority, found_in, title }) => run(() => engine.createTask(actor(), brief, station, priority, found_in, title, agentId ?? undefined)),
  );

  server.registerTool(
    "task_create_at",
    {
      description:
        "HUMAN ACTION. Only call this when the human user explicitly asks to place a new task at a given station. Adds a task there, past any earlier gate. Agents use task_create, which always starts at the first station.",
      inputSchema: {
        brief: z.string().min(1).describe("What should be produced, for whom, and why"),
        station: z.string().min(1).describe("The station to place the task at"),
        note: z.string().optional().describe("Why the human places it there; recorded with the event"),
        priority: z.number().int().default(0),
        title: z
          .string()
          .max(80)
          .optional()
          .describe("A short title in plain words: about 8 words, no jargon, no task numbers. Shown in lists; the brief stays behind it."),
      },
    },
    ({ brief, station, note, priority, title }) => run(() => engine.createTaskAt(brief, station, note, needAgent(), priority, title)),
  );

  server.registerTool(
    "task_list",
    {
      description: "Lists tasks, newest first. Filter by station, state (queued, working, checking, awaiting_approval, blocked, done, cancelled) or role.",
      inputSchema: {
        station: z.string().optional(),
        state: z.string().optional(),
        role: z.string().optional(),
        limit: z.number().int().positive().max(500).default(50),
      },
    },
    (filter) => run(() => engine.listTasks(filter)),
  );

  server.registerTool(
    "task_get",
    {
      description:
        "Full detail of one task: attempts, outputs (file paths), evidence, check results and approvals. When the task waits for a human, `decision` comes first: the agent's decision card, every check result, the size of the change and the human's notes. Show the human the decision, not the details.",
      inputSchema: { task_id: z.number().int() },
    },
    ({ task_id }) =>
      run(() => {
        const detail = engine.getTask(task_id);
        return detail.task.state === "awaiting_approval" ? { decision: engine.gateView(task_id), ...detail } : detail;
      }),
  );

  server.registerTool(
    "task_claim",
    {
      description:
        "Claims the next queued task for one of your roles. Returns the brief, station instructions, guides, required outputs, checks and feedback from earlier attempts. Returns null when there is nothing to do. Use wait_seconds to wait for work instead of polling. Keep the lease alive with task_heartbeat on long work.",
      inputSchema: { role: z.string(), wait_seconds: waitSeconds },
    },
    ({ role, wait_seconds }, extra) =>
      run(async () => {
        const id = needAgent();
        const claim = await waitFor(() => engine.claim(id, role), wait_seconds, extra);
        return claim ?? { task: null, message: `No queued task for role "${role}"${waited(wait_seconds)}.` };
      }),
  );

  server.registerTool(
    "task_heartbeat",
    {
      description:
        'Renews your lease on a task you are working. Pass a short note (for example "running tests") to show what you are doing now; it is recorded and shown on the board.',
      inputSchema: { task_id: z.number().int(), note: z.string().max(200).optional() },
    },
    ({ task_id, note }) => run(() => engine.heartbeat(needAgent(), task_id, note)),
  );

  server.registerTool(
    "task_title",
    {
      description:
        "Sets the short plain title of a task you are working (about 8 plain words, no jargon, no task numbers). Use it when the task has no title or an unclear one. An empty title clears it, and readers then show the brief's first line.",
      inputSchema: { task_id: z.number().int(), title: z.string().max(80) },
    },
    ({ task_id, title }) => run(() => engine.setTitle(needAgent(), task_id, title)),
  );

  server.registerTool(
    "task_release",
    {
      description: "Gives a claimed task back to the queue without submitting.",
      inputSchema: { task_id: z.number().int(), reason: z.string() },
    },
    ({ task_id, reason }) => run(() => engine.release(needAgent(), task_id, reason)),
  );

  server.registerTool(
    "task_submit",
    {
      description:
        "Ends your attempt. tinyfab stores the outputs as files, runs the station checks, then moves the task: next station, waiting for human approval, retry with feedback, or blocked. If the checks take longer than about 20 s, the reply comes first with checks_running: true; the checks keep running and their result is recorded, so follow it with task_get and do not submit again. Report your cost if you know it.",
      inputSchema: {
        task_id: z.number().int(),
        outputs: z.record(z.string(), z.string()).describe("One entry per station output name; for kind file, the file path"),
        evidence: z
          .array(z.object({ kind: z.string(), value: z.string(), note: z.string().optional() }))
          .default([])
          .describe("Proof of the work: command output, links, screenshot paths"),
        cost: z
          .object({ usd: z.number().optional(), tokens_in: z.number().int().optional(), tokens_out: z.number().int().optional() })
          .default({}),
      },
    },
    ({ task_id, outputs, evidence, cost }) =>
      run(() => replyWithin(engine.submit(needAgent(), task_id, outputs, evidence, cost), replyWaitMs, () => stillChecking(task_id))),
  );

  server.registerTool(
    "check_claim",
    {
      description:
        "For judge agents. Claims the next pending judge check for one of your roles: returns the brief, the rubric, the pass rule and the outputs to grade. You are never given work you produced. Returns null when there is nothing to grade. Use wait_seconds to wait for work instead of polling.",
      inputSchema: { role: z.string().optional().describe("Judge role to claim for; default: any of your roles"), wait_seconds: waitSeconds },
    },
    ({ role, wait_seconds }, extra) =>
      run(async () => {
        const id = needAgent();
        const claim = await waitFor(() => engine.claimCheck(id, role, registered), wait_seconds, extra);
        return claim ?? { check: null, message: `No pending check for your roles${waited(wait_seconds)}.` };
      }),
  );

  server.registerTool(
    "check_report",
    {
      description:
        "For judge agents. Reports your grade for a claimed check. On a pass, the next checks run; on a fail, your comments go back to the worker as feedback, so say exactly what to fix.",
      inputSchema: {
        check_id: z.number().int(),
        score: z.number().describe("Score on the rubric's scale (usually 1 to 5)"),
        comments: z.string().min(1),
      },
    },
    ({ check_id, score, comments }) =>
      run(() =>
        replyWithin(engine.reportCheck(needAgent(), check_id, score, comments), replyWaitMs, () => {
          const taskId = engine.taskOfCheck(check_id);
          return { check: { id: check_id }, ...(taskId === null ? { checks_running: true } : stillChecking(taskId)) };
        }),
      ),
  );

  server.registerTool(
    "failure_tag",
    {
      description: `Records the root cause of a failed attempt so the factory can improve: ${FAILURE_CAUSES.join(", ")}. spec = the brief or instructions were unclear; harness = a guide, check or tool was missing or wrong; agent = the agent made a mistake.`,
      inputSchema: { attempt_id: z.number().int(), cause: z.enum(FAILURE_CAUSES), note: z.string().default("") },
    },
    ({ attempt_id, cause, note }) => run(() => engine.tagFailure(actor(), attempt_id, cause, note)),
  );

  server.registerTool(
    "task_approve",
    {
      description:
        "HUMAN ACTION. Before asking, show the human the task's decision card (task_get, field `decision`): what changes, their conditions, checks, risk, recommendation. Only call this when the human explicitly approves. Passes a human gate and moves the task on.",
      inputSchema: { task_id: z.number().int(), note: z.string().optional() },
    },
    ({ task_id, note }) => run(() => engine.approve(task_id, note, needAgent())),
  );

  server.registerTool(
    "task_reject",
    {
      description:
        "HUMAN ACTION. Only call this when the human user explicitly rejects this task. The note becomes feedback for the next attempt. Optionally send the task to another station.",
      inputSchema: { task_id: z.number().int(), note: z.string().min(1), send_to: z.string().optional() },
    },
    ({ task_id, note, send_to }) =>
      run(() => {
        const task = engine.reject(task_id, note, send_to, needAgent());
        const l = task.learning_proposed;
        return l ? { ...task, next: `Tell the human: learning ${l.id} is proposed for "${l.station}" ("${l.text}"). They can accept or drop it.` } : task;
      }),
  );

  server.registerTool(
    "learning_list",
    {
      description:
        "Lists learnings: one-line lessons proposed from reject notes and failed reviews, for the station that did the work. state: proposed (waiting for a human), accepted (in learnings/<station>.md) or dropped.",
      inputSchema: {
        state: z.enum(["proposed", "accepted", "dropped"]).optional(),
        station: z.string().optional(),
        task_id: z.number().int().optional().describe("Only learnings this task gave the reason for"),
        limit: z.number().int().positive().max(500).default(50),
      },
    },
    (filter) => run(() => engine.learnings(filter)),
  );

  server.registerTool(
    "learning_accept",
    {
      description:
        "HUMAN ACTION. Only call this when the human user explicitly accepts this learning. Appends it as one line to learnings/<station>.md, which every later agent at that station reads with its guides. Pass `text` only with the human's own rewrite.",
      inputSchema: {
        learning_id: z.number().int(),
        text: z.string().optional().describe("The human's rewrite of the line; leave out to keep the proposed text"),
      },
    },
    ({ learning_id, text }) => run(() => engine.acceptLearning(learning_id, text, needAgent())),
  );

  server.registerTool(
    "learning_drop",
    {
      description: "HUMAN ACTION. Only call this when the human user explicitly drops this learning. Nothing is written; the same reason may be proposed again later.",
      inputSchema: { learning_id: z.number().int(), note: z.string().optional().describe("Why, in the human's words") },
    },
    ({ learning_id, note }) => run(() => engine.dropLearning(learning_id, note, needAgent())),
  );

  server.registerTool(
    "task_unblock",
    {
      description: "HUMAN ACTION. Only call this when the human user asks to unblock this task. Returns it to the queue with a fresh attempt count.",
      inputSchema: { task_id: z.number().int(), note: z.string().default("") },
    },
    ({ task_id, note }) => run(() => engine.unblock(task_id, note, needAgent())),
  );

  server.registerTool(
    "task_cancel",
    { description: "Cancels a task. Needs agent_register first.", inputSchema: { task_id: z.number().int(), reason: z.string() } },
    ({ task_id, reason }) =>
      run(() => {
        needAgent();
        return engine.cancel(actor(), task_id, reason);
      }),
  );

  server.registerTool(
    "trace_get",
    { description: "Full event history of a task, oldest first.", inputSchema: { task_id: z.number().int() } },
    ({ task_id }) => run(() => engine.trace(task_id)),
  );

  return Object.assign(server, {
    closeSession(reason: string) {
      if (closed) return;
      closed = true;
      if (registered.length) engine.sessionClosed(registered, reason);
    },
  });
}
