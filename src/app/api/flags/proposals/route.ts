import { connection } from "next/server";
import { listProposals } from "@/advisor/store";
import { getDb } from "@/db";
import { get_gate_flags } from "@/flags";
import { getFlagAdvisor, getLedger } from "@/server";

export async function GET() {
  await connection();
  const db = getDb();
  const flags = await get_gate_flags();
  const pending = listProposals(db, "PENDING");
  const all = listProposals(db);
  const resolved = all.filter((p) => p.status !== "PENDING");

  return Response.json({
    flags,
    pending,
    resolved,
  });
}

/** Trigger Flag Advisor manually on the latest violation */
export async function POST(request: Request) {
  await connection();
  const ledger = getLedger();
  const entries = ledger.export().entries;

  let targetSeq: number | undefined;
  try {
    const body = (await request.json()) as { seq?: number };
    if (typeof body?.seq === "number") targetSeq = body.seq;
  } catch {
    // No body or invalid JSON is fine, fall back to finding latest violation
  }

  const violationEntry = targetSeq !== undefined
    ? entries.find((e) => e.seq === targetSeq && e.type === "VIOLATION")
    : entries.slice().reverse().find((e) => e.type === "VIOLATION");

  if (!violationEntry) {
    return Response.json(
      { error: "NO_VIOLATIONS", message: "No mandate violation found on the ledger to analyze." },
      { status: 404 },
    );
  }

  try {
    const advisor = getFlagAdvisor();
    const proposal = await advisor.proposeForViolation(violationEntry);
    return Response.json({ proposal }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ error: "ADVISOR_ERROR", message: msg }, { status: 500 });
  }
}
