// "Not heavier": passes when the UI built from the branch sends no more bytes on a first visit than
// the UI built from the base branch. Prints both, so the numbers on the card are measured here and
// not written by the builder.
// Usage (in factory.yaml): run: 'sh ../dogfood/checks/in-branch.sh node "$PWD/checks/weight.mjs" main'
import { baseBuild, build, kb, weigh } from "./ui.mjs";

const base = process.argv[2] ?? "main";
const before = weigh(baseBuild(base));
const after = weigh(build(process.cwd()));

const pct = (a, b) => (a === 0 ? "" : ` (${b <= a ? "" : "+"}${(((b - a) / a) * 100).toFixed(1)}%)`);
const row = (name, key) => `${name.padEnd(22)}${kb(before[key]).padStart(10)}  ->${kb(after[key]).padStart(10)}${pct(before[key], after[key])}`;

console.log(`First visit, bytes sent (${base} -> this branch):`);
console.log(row("JavaScript (gzip)", "js"));
console.log(row("CSS (gzip)", "css"));
console.log(row("HTML (gzip)", "html"));
console.log(row("Fonts (woff2)", "fonts"));
console.log(row("Total", "total"));
console.log(row("Not counted: .woff", "fallback"));

if (after.total > before.total) {
  console.log(`\nHeavier than ${base} by ${kb(after.total - before.total)}. This line only takes changes that send the same or less.`);
  process.exit(1);
}
console.log(after.total === before.total ? `\nSame weight as ${base}.` : `\nLighter than ${base} by ${kb(before.total - after.total)}.`);
