/**
 * Who may approve, reject or undo a flag change. With VERDICT_APPROVER_TOKEN set, a request must carry the same
 * value in the x-verdict-approver header; the Flags page asks the person for it once. An agent connected over
 * MCP never sees it. Without the variable (the local demo) the endpoints are open, as the README says.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const APPROVER_HEADER = "x-verdict-approver";

const digest = (s: string) => createHash("sha256").update(s).digest();

export function approverAllowed(given: string | null, token: string | undefined = process.env.VERDICT_APPROVER_TOKEN): boolean {
  if (!token) return true;
  if (!given) return false;
  return timingSafeEqual(digest(given), digest(token)); // equal-length digests, so the comparison takes constant time
}
