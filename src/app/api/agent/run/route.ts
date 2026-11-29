import { runShoppingAgentWithFallback, type AgentEvent } from "@/ai/agent";
import { getModels } from "@/ai/model";
import { getDb } from "@/db";
import { get_gate_flags } from "@/flags";
import type { Mode } from "@/gate/gate";
import { getLatestMandate } from "@/mandate/store";
import { DEMO_USER_ID, getPurchaseFlow, readJson } from "@/server";

/**
 * Runs the shopping agent and streams what it does as newline-delimited JSON, one event per line.
 * The mandate, gate mode and agent switch are resolved at request time from feature flags.
 */
export async function POST(request: Request) {
  const flags = await get_gate_flags();
  if (!flags.agent_enabled) {
    return Response.json(
      { error: "AGENT_DISABLED", message: "The shopping agent is disabled by feature flag." },
      { status: 403 },
    );
  }

  const body = await readJson(request);
  const task = typeof body?.task === "string" ? body.task.trim().slice(0, 500) : "";
  if (!task) return Response.json({ error: "MISSING_TASK", message: "Say what you want the agent to buy." }, { status: 400 });

  const db = getDb();
  const stored = getLatestMandate(db, DEMO_USER_ID);
  if (!stored) return Response.json({ error: "NO_MANDATE", message: "Sign a mandate first." }, { status: 409 });
  const mode: Mode = flags.gate_mode === "observe" ? "OBSERVE" : "ENFORCE";
  const flow = getPurchaseFlow();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AgentEvent | { type: "start"; mandate_id: string; mode: string; defences: boolean }) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      const defences = body?.defences !== false;
      send({ type: "start", mandate_id: stored.mandate.id, mode, defences });
      try {
        await runShoppingAgentWithFallback({ flow, mandateId: stored.mandate.id, mode, defences, models: getModels(), task, onEvent: send });
      } catch (err) {
        console.error("Agent run failed:", err instanceof Error ? err.message : err);
        const busy = /quota|demand|overloaded|429|503/i.test(String(err instanceof Error ? err.message : err));
        send({ type: "error", message: busy ? "The AI model is busy or over its free quota. Wait a minute and try again." : "The agent run failed." });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
