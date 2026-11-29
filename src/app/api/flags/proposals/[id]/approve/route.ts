import { connection } from "next/server";
import { getFlagAdvisor } from "@/server";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await ctx.params;
  const advisor = getFlagAdvisor();

  try {
    const proposal = await advisor.approve(id);
    return Response.json({ proposal, status: "APPROVED" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes("not found") ? 404 : msg.includes("not pending") ? 409 : 500;
    return Response.json({ error: "APPROVAL_ERROR", message: msg }, { status });
  }
}
