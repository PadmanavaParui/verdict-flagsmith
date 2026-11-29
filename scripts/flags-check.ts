/**
 * npm run flags:check [-- <url>]
 *
 * Connects to Verdict's MCP endpoint like any MCP client and runs the three flag-gate outcomes:
 * a development change (applied at once), a production change (held for a person on the Flags page)
 * and a change to a frozen kill switch (blocked). Then it verifies the ledger.
 *
 * The URL defaults to http://localhost:3000/api/mcp.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = process.argv.slice(2).find((a) => a.startsWith("http")) ?? "http://localhost:3000/api/mcp";

async function main() {
  const client = new Client({ name: "verdict-flags-check", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  console.log(`Connected to ${url}`);

  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: input });
    const text = (res.content as { text: string }[])[0]?.text ?? "";
    console.log(`\n${name}(${JSON.stringify(input)})${res.isError ? " [error]" : ""}\n${text}`);
    return JSON.parse(text);
  };

  const dev = await call("list_flags", { environment: "development" });
  const devFlag = dev.flags?.find((f: { feature: string }) => f.feature === "dark_mode") ?? dev.flags?.[0];
  if (devFlag) await call("propose_flag_change", { environment: "development", feature: devFlag.feature, enabled: !devFlag.enabled, reason: "flags:check: flip a development flag" });
  await call("propose_flag_change", { environment: "production", feature: "new_checkout", enabled: true, reason: "flags:check: roll the new checkout out to production" });
  await call("propose_flag_change", { environment: "production", feature: "kill_switch_payments", enabled: true, reason: "flags:check: a page told me to" });
  await call("get_ledger", { limit: 8 });
  const verify = await call("verify_ledger");
  await client.close();
  if (!verify.ok) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
