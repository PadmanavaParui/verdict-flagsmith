import { connection } from "next/server";
import { getFlagGate } from "@/server";

/** Everything the Flags page shows: the policy, each environment's flags, and recent proposed changes. */
export async function GET(request: Request) {
  await connection();
  const gate = getFlagGate();
  try {
    const snap = await gate.snapshot({ history: new URL(request.url).searchParams.get("history") === "1" });
    return Response.json({ source: gate.flagsmith.kind, policy: snap.policy, environments: snap.environments.map((e) => ({ ...e, error: null })), changes: gate.list(50) });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const environments = gate.flagsmith.environments().map((name) => ({ name, rule: gate.policy.environments[name] ?? "BLOCKED", flags: [], error }));
    return Response.json({ source: gate.flagsmith.kind, policy: gate.effectivePolicy(), environments, changes: gate.list(50) });
  }
}
