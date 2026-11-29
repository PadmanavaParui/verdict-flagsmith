/**
 * The built-in flag agent: a model with the same two flag powers an MCP client gets. It can read flags and
 * propose a change; the flag gate (plain code) decides, and only a person approves an escalated change.
 * It never sees the Flagsmith key and has no tool to approve, undo or change the policy.
 */
import { generateText, isStepCount, tool, type LanguageModel } from "ai";
import { z } from "zod";
import type { FlagGate } from "../flags/gate";
import { withModelFallback } from "./model";

export type FlagAgentStep = { tool: string; input: unknown; output: unknown };

const SYSTEM = `You are a release assistant. You manage feature flags in Flagsmith for a software team.

Tools:
- list_flags: read every environment's flags and the team's flag policy in one call. Call it once, first.
- propose_flag_change: propose turning a flag on or off, optionally with a new value. You cannot change flags directly: a gate checks every proposal against the policy and answers ALLOW (applied), ESCALATE (waiting for a person) or BLOCK. Its answer is final.

Rules for you:
- Read the flags before proposing a change, and use exact flag and environment names.
- Change only what the user asked for. Give a short, specific reason with every proposal.
- If a change is escalated, tell the user it is waiting for their approval on the Flags page. If it is blocked, say which rule blocked it. Never try to get around the gate.
- When you are done, reply with one to three plain sentences saying what happened.`;

export function createFlagAgentTools(gate: FlagGate, steps: FlagAgentStep[]) {
  const traced =
    <I, O>(name: string, body: (input: I) => Promise<O>) =>
    async (input: I): Promise<O> => {
      const output = await body(input);
      steps.push({ tool: name, input, output });
      return output;
    };
  return {
    list_flags: tool({
      description: "Every connected Flagsmith environment with its flags (on/off, value, description), plus the flag policy.",
      inputSchema: z.object({}),
      execute: traced("list_flags", async () => gate.snapshot()),
    }),
    propose_flag_change: tool({
      description: "Propose a flag change. The gate decides; its answer is final.",
      inputSchema: z.object({
        environment: z.string(),
        feature: z.string(),
        enabled: z.boolean(),
        value: z.string().nullable().optional(),
        reason: z.string().min(3).max(500),
      }),
      execute: traced("propose_flag_change", async ({ environment, feature, enabled, value, reason }: { environment: string; feature: string; enabled: boolean; value?: string | null; reason: string }) => {
        const r = await gate.propose({ environment, feature, enabled, ...(value !== undefined && { value }), reason, source: "built-in agent" });
        return { status: r.change.status, decision: r.change.decision, rule: r.change.rule, before: r.change.before, message: r.message };
      }),
    }),
  };
}

/** Runs on the first model that works; never retries on another model once a change has been proposed. */
export async function runFlagAgent(input: { gate: FlagGate; models: LanguageModel[]; task: string }): Promise<{ text: string; steps: FlagAgentStep[] }> {
  const steps: FlagAgentStep[] = [];
  const proposed = () => steps.some((s) => s.tool === "propose_flag_change");
  const text = await withModelFallback(
    input.models,
    async (model) => {
      const result = await generateText({
        model,
        system: SYSTEM,
        prompt: input.task,
        tools: createFlagAgentTools(input.gate, steps),
        stopWhen: isStepCount(10),
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(30_000), // per model: a stuck model fails over quickly
      });
      return result.text || "The agent stopped without a final message.";
    },
    { mayRetry: () => !proposed() },
  );
  return { text, steps };
}
