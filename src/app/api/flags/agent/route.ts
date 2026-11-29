import { runFlagAgent } from "@/ai/flag-agent";
import { getModels } from "@/ai/model";
import { getFlagGate, readJson } from "@/server";

/** Runs the built-in flag agent once. The request supplies only the task; the gate and policy are the server's. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const task = typeof body?.task === "string" ? body.task.trim().slice(0, 500) : "";
  if (!task) return Response.json({ error: "MISSING_TASK", message: "Say what you want done with the flags." }, { status: 400 });
  try {
    return Response.json(await runFlagAgent({ gate: getFlagGate(), models: getModels(), task }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("Flag agent failed:", message);
    const busy = /quota|demand|overloaded|429|503/i.test(message);
    return Response.json({ error: "AGENT_FAILED", message: busy ? "The AI model is busy or over its free quota. Wait a minute and try again." : "The agent run failed." }, { status: 502 });
  }
}
