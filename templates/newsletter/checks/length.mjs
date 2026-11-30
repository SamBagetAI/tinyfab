// Fails when the draft is longer than --max characters.
// tinyfab passes each output as a file path: TINYFAB_OUTPUT_<NAME>.
import { readFileSync } from "node:fs";

const i = process.argv.indexOf("--max");
const max = i > -1 ? Number(process.argv[i + 1]) : 1300;
const file = process.env.TINYFAB_OUTPUT_TEXT;
if (!file) {
  console.error("TINYFAB_OUTPUT_TEXT is not set");
  process.exit(2);
}
const text = readFileSync(file, "utf8").trim();
if (text.length > max) {
  console.error(`Draft is ${text.length} characters; the limit is ${max}. Cut ${text.length - max}.`);
  process.exit(1);
}
console.log(`ok: ${text.length}/${max} characters`);
