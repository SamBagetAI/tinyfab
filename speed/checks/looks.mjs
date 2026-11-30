// "Same looks": passes when every page of the UI built from the branch is the page built from the
// base branch, pixel for pixel apart from rendering noise (under 0.05% of a picture). Both show the same made-up tasks, at the same frozen time, on a
// desktop and on a phone. Needs Google Chrome (playwright-core drives the installed one).
// Usage (in factory.yaml): run: 'sh ../dogfood/checks/in-branch.sh node "$PWD/checks/looks.mjs" main'
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { baseBuild, build, demoData, serve } from "./ui.mjs";

const base = process.argv[2] ?? "main";
const PAGES = [["board", "#/"], ["metrics", "#/metrics"], ["factory", "#/factory"], ["task", "#/task/1"]];
const SCREENS = [["desktop", 1280, 800], ["phone", 390, 844]];
const PORTS = [4571, 4572];
/** Share of a picture's pixels that may differ before it counts as changed: 0.05%. */
const NOISE = 0.0005;

const baseDir = baseBuild(base);
const branchDir = build(process.cwd());
const data = demoData(baseDir);
const now = Date.now();
const stops = [];
let browser;
let failed = 0;

async function shoot(port, hash, w, h) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, reducedMotion: "reduce" });
  await page.clock.setFixedTime(now);
  await page.goto(`http://127.0.0.1:${port}/${hash}`);
  // Wait for the live stream, then leave its dot out of the picture: it pulses on every server
  // event, so it is the one part of a page that differs between two takes of the same build.
  await page.waitForSelector(".live.on");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.live{visibility:hidden!important}" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  const png = await page.screenshot({ fullPage: true });
  await page.close();
  return png;
}

try {
  stops.push(await serve(baseDir, data.a, PORTS[0]));
  stops.push(await serve(branchDir, data.b, PORTS[1]));
  // Software rendering with fixed text settings: with the GPU, the same page can come out with a few
  // anti-aliasing pixels of difference between two takes.
  browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--disable-lcd-text", "--font-render-hinting=none", "--force-color-profile=srgb"] });
  const keep = join(tmpdir(), "tinyfab-speed-looks");
  rmSync(keep, { recursive: true, force: true });
  for (const [screen, w, h] of SCREENS) {
    for (const [name, hash] of PAGES) {
      // The same build does not always draw the same picture: the floor's thin lines can come out a
      // few dozen pixels apart (110 of a million at most, seen over many runs). So a picture counts
      // as changed above NOISE of its pixels, and a pair over it is taken once more. The smallest
      // real change tried (0.3px of letter spacing) moved 4,000 pixels and more on every page.
      let a, b, pa, pb, diff, tries = 0;
      do {
        tries++;
        [a, b] = [await shoot(PORTS[0], hash, w, h), await shoot(PORTS[1], hash, w, h)];
        [pa, pb] = [PNG.sync.read(a), PNG.sync.read(b)];
        diff = -1;
        if (pa.width === pb.width && pa.height === pb.height) {
          diff = 0;
          for (let i = 0; i < pa.data.length; i += 4) {
            if (pa.data[i] !== pb.data[i] || pa.data[i + 1] !== pb.data[i + 1] || pa.data[i + 2] !== pb.data[i + 2] || pa.data[i + 3] !== pb.data[i + 3]) diff++;
          }
        }
      } while ((diff < 0 || diff > pa.width * pa.height * NOISE) && tries < 2);
      const label = `${name} on ${screen} (${pa.width}x${pa.height})`;
      if (diff >= 0 && diff <= pa.width * pa.height * NOISE) console.log(`same      ${label}${diff ? ` (${diff} pixels of rendering noise)` : ""}`);
      else {
        failed++;
        mkdirSync(keep, { recursive: true });
        writeFileSync(join(keep, `${name}-${screen}-${base}.png`), a);
        writeFileSync(join(keep, `${name}-${screen}-branch.png`), b);
        console.log(`DIFFERENT ${label}: ${diff < 0 ? `the size changed to ${pb.width}x${pb.height}` : `${diff} pixels differ`}`);
      }
    }
  }
  const total = PAGES.length * SCREENS.length;
  if (failed) console.log(`\n${failed} of ${total} pictures differ from ${base}. Both versions are in ${keep}. This line only takes changes that look the same.`);
  else console.log(`\n${total} of ${total} pictures match ${base}.`);
} finally {
  await browser?.close();
  for (const stop of stops) stop();
  rmSync(data.home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
