// "Same looks": passes when every page of the UI built from the branch is, pixel for pixel, the page
// built from the base branch. Both show the same made-up tasks, at the same frozen time, on a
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
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  const png = await page.screenshot({ fullPage: true });
  await page.close();
  return png;
}

try {
  stops.push(await serve(baseDir, data.a, PORTS[0]));
  stops.push(await serve(branchDir, data.b, PORTS[1]));
  browser = await chromium.launch({ channel: "chrome" });
  const keep = join(tmpdir(), "tinyfab-speed-looks");
  rmSync(keep, { recursive: true, force: true });
  for (const [screen, w, h] of SCREENS) {
    for (const [name, hash] of PAGES) {
      const [a, b] = [await shoot(PORTS[0], hash, w, h), await shoot(PORTS[1], hash, w, h)];
      const [pa, pb] = [PNG.sync.read(a), PNG.sync.read(b)];
      let diff = -1;
      if (pa.width === pb.width && pa.height === pb.height) {
        diff = 0;
        for (let i = 0; i < pa.data.length; i += 4) {
          if (pa.data[i] !== pb.data[i] || pa.data[i + 1] !== pb.data[i + 1] || pa.data[i + 2] !== pb.data[i + 2] || pa.data[i + 3] !== pb.data[i + 3]) diff++;
        }
      }
      const label = `${name} on ${screen} (${pa.width}x${pa.height})`;
      if (diff === 0) console.log(`same      ${label}`);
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
