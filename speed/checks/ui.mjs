// Shared by the two checks of the speed line. Both compare the UI built from the submitted branch
// (the current folder: checks/in-branch.sh puts us in a clean checkout of it) with the UI built
// from the base branch. The base build is kept in the temp folder, one per commit.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** The repository this factory lives in (speed/checks/ui.mjs is two folders down). */
export const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const sh = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed in ${cwd}:\n${(r.stdout + r.stderr).slice(-2000)}`);
  return r.stdout;
};

/** Builds the server and the UI in `dir` (dist/), unless it is already there. */
export function build(dir) {
  if (!existsSync(join(dir, "dist", "ui", "index.html"))) sh("npm", ["run", "build", "--silent"], dir);
  return dir;
}

/** A built copy of the base branch, made once per commit and reused by both checks. */
export function baseBuild(base = "main") {
  const sha = execFileSync("git", ["-C", repo, "rev-parse", `refs/heads/${base}`], { encoding: "utf8" }).trim();
  const dir = join(tmpdir(), `tinyfab-speed-base-${sha.slice(0, 12)}`);
  if (existsSync(join(dir, "dist", "ui", "index.html"))) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = spawnSync("sh", ["-c", `git -C "${repo}" archive ${sha} | tar -x -C "${dir}"`], { encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`could not copy ${base} (${sha}): ${tar.stderr}`);
  symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"));
  return build(dir);
}

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}

/**
 * What a browser downloads to show the UI the first time, in bytes as sent (text is gzipped, as the
 * server could send it; woff2 is already compressed). The .woff files are fallbacks no current
 * browser asks for, so they are listed but not counted.
 */
export function weigh(dir) {
  const out = { js: 0, css: 0, html: 0, fonts: 0, fallback: 0, total: 0 };
  for (const f of files(join(dir, "dist", "ui"))) {
    const ext = extname(f);
    const raw = readFileSync(f);
    if (ext === ".js") out.js += gzipSync(raw).length;
    else if (ext === ".css") out.css += gzipSync(raw).length;
    else if (ext === ".html") out.html += gzipSync(raw).length;
    else if (ext === ".woff2") out.fonts += raw.length;
    else if (ext === ".woff") out.fallback += raw.length;
  }
  out.total = out.js + out.css + out.html + out.fonts;
  return out;
}

/** A throwaway factory with made-up tasks, written by the base build so both sides show the same data. */
export function demoData(base) {
  const home = mkdtempSync(join(tmpdir(), "tinyfab-speed-data-"));
  sh(process.execPath, ["--no-warnings", join(base, "scripts", "demo.mjs"), join(home, "a")], base);
  cpSync(join(home, "a"), join(home, "b"), { recursive: true });
  return { home, a: join(home, "a"), b: join(home, "b") };
}

/** Runs the server built in `dir` on `port`, showing the factory in `data`. Returns a stop function. */
export async function serve(dir, data, port) {
  const ui = spawn(process.execPath, ["--no-warnings", join(dir, "dist", "cli.js"), "serve", "--dir", data, "--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  ui.stderr.on("data", (b) => (err += b));
  await new Promise((ready, fail) => {
    ui.stdout.on("data", (b) => b.toString().includes("UI ") && ready());
    ui.on("exit", (code) => fail(new Error(`tinyfab serve from ${dir} exited (${code}); is port ${port} free?\n${err.slice(-800)}`)));
  });
  return () => ui.kill();
}

export const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
