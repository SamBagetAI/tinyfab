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
    const child = spawn("sh", ["-c", run], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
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
      child.kill("SIGKILL");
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
