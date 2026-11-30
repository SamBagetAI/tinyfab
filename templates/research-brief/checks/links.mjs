// Fails when an output has fewer than --min http(s) links. It never opens them.
// Usage: node checks/links.mjs --output sources --min 2
import { readFileSync } from "node:fs";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const output = arg("output", "text");
const min = Number(arg("min", "1"));
const env = `TINYFAB_OUTPUT_${output.toUpperCase().replace(/-/g, "_")}`;
const file = process.env[env];
if (!file) {
  console.error(`${env} is not set`);
  process.exit(2);
}
const links = readFileSync(file, "utf8").match(/https?:\/\/[^\s)>\]]+/g) ?? [];
if (links.length < min) {
  console.error(`\`${output}\` has ${links.length} link(s); it needs at least ${min}. Add the source of each claim as a full link.`);
  process.exit(1);
}
console.log(`ok: ${links.length} link(s) in ${output}`);
