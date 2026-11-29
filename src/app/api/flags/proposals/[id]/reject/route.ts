import { connection } from "next/server";
import { getFlagAdvisor } from "@/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await ctx.params;
  const advisor = getFlagAdvisor();

  let reason: string | undefined;
  try {
    const body = (await request.json()) as { reason?: string };
    if (typeof body?.reason === "string") reason = body.reason;
  } catch {
    // Body optional
  }

  try {
    const proposal = advisor.reject(id, reason);
    return Response.json({ proposal, status: "REJECTED" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes("not found") ? 404 : msg.includes("not pending") ? 409 : 500;
    return Response.json({ error: "REJECTION_ERROR", message: msg }, { status });
  }
}
