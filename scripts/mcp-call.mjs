// Dev helper: call tinyfab MCP tools from the shell.
// Usage: node scripts/mcp-call.mjs <agent-name> '<roles json>' <tool> '<args json>' [<tool> '<args json>' ...]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [name, roles, ...calls] = process.argv.slice(2);
const url = process.env.TINYFAB_URL ?? "http://127.0.0.1:4317/mcp";
const client = new Client({ name: "mcp-call", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
await client.callTool({ name: "agent_register", arguments: { name, roles: JSON.parse(roles || "[]") } });
for (let i = 0; i < calls.length; i += 2) {
  const res = await client.callTool({ name: calls[i], arguments: JSON.parse(calls[i + 1] || "{}") });
  console.log(`# ${calls[i]}${res.isError ? " (error)" : ""}\n${res.content[0].text}`);
}
await client.close();
