import { APPROVER_HEADER, approverAllowed } from "@/flags/approver";
import { FlagGateError } from "@/flags/gate";
import { getFlagGate, readJson } from "@/server";

/** A person approves or rejects a flag change the gate escalated. Only the web app calls this; the MCP server has no such tool. */
export async function POST(request: Request, ctx: RouteContext<"/api/flags/changes/[id]">) {
  if (!approverAllowed(request.headers.get(APPROVER_HEADER))) {
    return Response.json({ error: "APPROVER_REQUIRED", message: "This server requires the approver token to approve, reject or undo a change." }, { status: 401 });
  }
  const { id } = await ctx.params;
  const body = await readJson(request);
  const gate = getFlagGate();
  try {
    if (body?.action === "approve") return Response.json(await gate.approve(id));
    if (body?.action === "revert") return Response.json(await gate.revert(id));
    if (body?.action === "reject") return Response.json({ change: gate.reject(id), message: "Rejected. Nothing was changed in Flagsmith." });
    return Response.json({ error: "INVALID_ACTION", message: 'action must be "approve", "reject" or "revert".' }, { status: 400 });
  } catch (err) {
    if (err instanceof FlagGateError) return Response.json({ error: err.code, message: err.message }, { status: err.code === "NOT_FOUND" ? 404 : 409 });
    console.error(err);
    return Response.json({ error: "INTERNAL", message: "Something went wrong." }, { status: 500 });
  }
}
