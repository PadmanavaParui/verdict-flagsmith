import { connection } from "next/server";
import { get_gate_mode } from "@/flags";
import { readJson } from "@/server";

export async function GET() {
  await connection();
  const mode = await get_gate_mode();
  return Response.json({ mode: mode.toUpperCase() });
}

/** Enforce: the gate stops payments. Observe: the gate only records what it would have done. */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body?.mode !== "ENFORCE" && body?.mode !== "OBSERVE") {
    return Response.json({ error: "INVALID_MODE", message: 'mode must be "ENFORCE" or "OBSERVE".' }, { status: 400 });
  }
  const mode = await get_gate_mode();
  return Response.json({ mode: mode.toUpperCase() });
}
