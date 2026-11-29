// Passes when the tester's verdict is "pass". Prints the report so a fail reaches the builder as feedback.
import { readFileSync } from "node:fs";

const verdict = readFileSync(process.env.TINYFAB_OUTPUT_VERDICT, "utf8").trim().toLowerCase();
const report = readFileSync(process.env.TINYFAB_OUTPUT_REPORT, "utf8").trim();
console.log(`Tester verdict: ${verdict}\n\n${report}`);
process.exit(verdict === "pass" ? 0 : 1);
