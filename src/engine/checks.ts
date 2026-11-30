import { spawn } from "node:child_process";

export interface CommandResult {
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

const TAIL = 4000;

/** Runs a shell command in `cwd`. Passes when it exits 0 before the timeout. */
export function runCommand(
  run: string,
  opts: { cwd: string; env: Record<string, string>; timeoutS: number },
): Promise<CommandResult> {
  return new Promise((resolve) => {
    // Its own process group, so a timeout stops the whole tree (npm, vitest, gh), not only the shell.
    const child = spawn("sh", ["-c", run], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let out = "";
    const append = (b: Buffer) => {
      out += b.toString();
      if (out.length > TAIL * 4) out = out.slice(-TAIL * 2);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL"); // the group is already gone; make sure the shell is too
      }
    }, opts.timeoutS * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ passed: false, exitCode: null, timedOut: false, output: `failed to start: ${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const tail = out.length > TAIL ? "…" + out.slice(-TAIL) : out;
      resolve({
        passed: !timedOut && code === 0,
        exitCode: code,
        timedOut,
        output: timedOut ? `${tail}\n[timed out after ${opts.timeoutS}s]` : tail,
      });
    });
  });
}
