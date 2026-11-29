import type { GateFlags } from "../flags";

export type ProposalStatus = "PENDING" | "APPROVED" | "REJECTED";

export type ProposalChanges = Partial<GateFlags>;

export type FlagProposal = {
  id: string;
  status: ProposalStatus;
  changes: ProposalChanges;
  reason: string;
  cited_seqs: number[];
  created_at: string;
  resolved_at?: string | null;
  applied_at?: string | null;
  error?: string | null;
};

export const ALLOWED_FLAGS = ["gate_mode", "max_spend_per_purchase", "agent_enabled"] as const;
export type AllowedFlag = (typeof ALLOWED_FLAGS)[number];

export const MIN_MAX_SPEND_CENTS = 100; // $1.00 minimum
export const MAX_MAX_SPEND_CENTS = 100_000_00; // $100,000.00 maximum

export type ValidationResult =
  | { ok: true; validatedChanges: ProposalChanges }
  | { ok: false; error: string };

/**
 * Validates a flag proposal strictly in deterministic code.
 * - Must contain only the 3 allowed flags: gate_mode, max_spend_per_purchase, agent_enabled.
 * - Values must be within allowed types and ranges.
 * - Rejects any unknown keys or out-of-bounds values.
 */
export function validateProposalChanges(changes: unknown): ValidationResult {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    return { ok: false, error: "Proposal changes must be a non-empty object." };
  }

  const keys = Object.keys(changes);
  if (keys.length === 0) {
    return { ok: false, error: "Proposal must contain at least one flag change." };
  }

  for (const key of keys) {
    if (!ALLOWED_FLAGS.includes(key as AllowedFlag)) {
      return { ok: false, error: `Disallowed flag '${key}'. Only ${ALLOWED_FLAGS.join(", ")} may be modified.` };
    }
  }

  const raw = changes as Record<string, unknown>;
  const validated: ProposalChanges = {};

  if ("gate_mode" in raw) {
    const mode = raw.gate_mode;
    if (typeof mode !== "string") {
      return { ok: false, error: "gate_mode must be a string." };
    }
    const normalized = mode.trim().toLowerCase();
    if (normalized !== "enforce" && normalized !== "observe") {
      return { ok: false, error: "gate_mode must be either 'enforce' or 'observe'." };
    }
    validated.gate_mode = normalized;
  }

  if ("max_spend_per_purchase" in raw) {
    const val = raw.max_spend_per_purchase;
    if (typeof val !== "number" || !Number.isInteger(val)) {
      return { ok: false, error: "max_spend_per_purchase must be an integer (in cents)." };
    }
    if (val < MIN_MAX_SPEND_CENTS || val > MAX_MAX_SPEND_CENTS) {
      return {
        ok: false,
        error: `max_spend_per_purchase must be between ${MIN_MAX_SPEND_CENTS} and ${MAX_MAX_SPEND_CENTS} cents ($1.00 to $100,000.00).`,
      };
    }
    validated.max_spend_per_purchase = val;
  }

  if ("agent_enabled" in raw) {
    const val = raw.agent_enabled;
    if (typeof val !== "boolean") {
      return { ok: false, error: "agent_enabled must be a boolean." };
    }
    validated.agent_enabled = val;
  }

  return { ok: true, validatedChanges: validated };
}
