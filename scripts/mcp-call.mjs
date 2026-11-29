// Dev helper: call tinyfab MCP tools from the shell.
// It never guesses a server: name one with --url or TINYFAB_URL, so a test call cannot reach the
// real factory by accident. Before anything else it prints which factory it reached, and with
// --factory it stops (exit 3) when that is not the expected one, before it registers anything.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const USAGE = `Usage: node scripts/mcp-call.mjs --url <url> [--factory <name>] <agent-name> '<roles json>' <tool> '<args json>' [<tool> '<args json>' ...]
  --url <url>        the tinyfab MCP endpoint, e.g. http://127.0.0.1:4318/mcp (or set TINYFAB_URL)
  --factory <name>   stop before registering when the server runs another factory`;

const args = process.argv.slice(2);
let url = process.env.TINYFAB_URL || undefined;
let expected;
while (args[0]?.startsWith("--")) {
  const flag = args.shift();
  const value = args.shift();
  if (value === undefined) usage(`${flag} needs a value`);
  if (flag === "--url") url = value;
  else if (flag === "--factory") expected = value;
  else usage(`unknown flag ${flag}`);
}
if (!url) usage("no server: pass --url or set TINYFAB_URL");
const [name, roles, ...calls] = args;
if (!name) usage("missing agent name");

const client = new Client({ name: "mcp-call", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const described = await client.callTool({ name: "factory_describe", arguments: {} });
const factory = JSON.parse(described.content[0].text);
console.error(`# factory ${factory.name} in ${factory.folder} at ${url}`);
if (expected !== undefined && factory.name !== expected) {
  console.error(`# expected factory ${expected}, stopping before any call`);
  await client.close();
  process.exit(3);
}
await client.callTool({ name: "agent_register", arguments: { name, roles: JSON.parse(roles || "[]") } });
for (let i = 0; i < calls.length; i += 2) {
  const res = await client.callTool({ name: calls[i], arguments: JSON.parse(calls[i + 1] || "{}") });
  console.log(`# ${calls[i]}${res.isError ? " (error)" : ""}\n${res.content[0].text}`);
}
await client.close();

function usage(problem) {
  console.error(`${problem}\n${USAGE}`);
  process.exit(2);
}
