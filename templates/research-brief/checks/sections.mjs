// Fails and names each markdown heading missing from an output.
// Usage: node checks/sections.mjs --output text --need "Intro,This week,Links"
import { readFileSync } from "node:fs";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const output = arg("output", "text");
const need = arg("need", "").split(",").map((s) => s.trim()).filter(Boolean);
const env = `TINYFAB_OUTPUT_${output.toUpperCase().replace(/-/g, "_")}`;
const file = process.env[env];
if (!file) {
  console.error(`${env} is not set`);
  process.exit(2);
}
const headings = readFileSync(file, "utf8")
  .split("\n")
  .filter((l) => /^#{1,6}\s/.test(l))
  .map((l) => l.replace(/^#+\s*/, "").trim().toLowerCase());
const missing = need.filter((n) => !headings.includes(n.toLowerCase()));
if (missing.length) {
  console.error(`\`${output}\` is missing the heading(s): ${missing.map((m) => `"## ${m}"`).join(", ")}. Add each as a markdown heading.`);
  process.exit(1);
}
console.log(`ok: ${need.length} heading(s) found in ${output}`);
