import { connection } from "next/server";
import { getFlagGate } from "@/server";

/** Everything the Flags page shows: the policy, each environment's flags, and recent proposed changes. */
export async function GET() {
  await connection();
  const gate = getFlagGate();
  const environments = await Promise.all(
    gate.flagsmith.environments().map(async (name) => {
      try {
        return { name, rule: gate.policy.environments[name] ?? "BLOCKED", flags: await gate.flagsmith.listFlags(name), error: null };
      } catch (err) {
        return { name, rule: gate.policy.environments[name] ?? "BLOCKED", flags: [], error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  return Response.json({ source: gate.flagsmith.kind, policy: gate.policy, environments, changes: gate.list(50) });
}
