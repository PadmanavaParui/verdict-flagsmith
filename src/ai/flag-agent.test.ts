import { describe, expect, it } from "vitest";
import { openDb } from "../db";
import { createFakeFlagsmith } from "../flags/flagsmith";
import { createFlagGate } from "../flags/gate";
import { DEFAULT_FLAG_POLICY } from "../flags/policy";
import { createLedger } from "../ledger/ledger";
import { createFlagAgentTools, type FlagAgentStep } from "./flag-agent";

// The tools ignore the execution options; the cast keeps the test independent of the AI SDK's option type.
const opts = { toolCallId: "t", messages: [], context: {} } as never;

describe("flag agent tools", () => {
  it("read flags and send every proposal through the gate, recording each step", async () => {
    const db = openDb(":memory:");
    const flagsmith = createFakeFlagsmith();
    const gate = createFlagGate({ db, ledger: createLedger(db), flagsmith, policy: DEFAULT_FLAG_POLICY });
    const steps: FlagAgentStep[] = [];
    const tools = createFlagAgentTools(gate, steps);
    const listed = (await tools.list_flags.execute!({}, opts)) as Awaited<ReturnType<typeof gate.snapshot>>;
    expect(listed.environments.map((e) => e.name)).toEqual(["development", "production"]);
    expect(Object.keys(listed.policy.environments)).toEqual(["development", "production"]); // staging is not connected, so the agent is not offered it
    const r = await tools.propose_flag_change.execute!({ environment: "production", feature: "new_checkout", enabled: true, reason: "launch" }, opts);
    expect(r).toMatchObject({ status: "AWAITING_APPROVAL", decision: "ESCALATE" });
    expect(gate.list()[0]).toMatchObject({ source: "built-in agent", feature: "new_checkout" });
    expect(steps.map((s) => s.tool)).toEqual(["list_flags", "propose_flag_change"]);
    expect(Object.keys(tools).sort()).toEqual(["list_flags", "propose_flag_change"]);
  });
});
