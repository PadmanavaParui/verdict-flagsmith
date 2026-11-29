import { randomBytes } from "node:crypto";
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import type { Db } from "../db";
import { get_gate_flags } from "../flags";
import type { Ledger, LedgerEntry } from "../ledger/ledger";
import { getFlagsmithAdminClient, type FlagsmithAdminClient } from "./flagsmith-admin";
import {
  validateProposalChanges,
  type FlagProposal,
  type ProposalChanges,
} from "./schema";
import { getProposal, insertProposal, updateProposalStatus } from "./store";

const advisorOutputSchema = z.object({
  changes: z.object({
    gate_mode: z.enum(["enforce", "observe"]).optional(),
    max_spend_per_purchase: z.number().int().positive().optional(),
    agent_enabled: z.boolean().optional(),
  }),
  reason: z.string().describe("Concise explanation citing the ledger entry seq number(s)"),
  cited_seqs: z.array(z.number().int()).describe("Ledger sequence numbers supporting the recommendation"),
});

export type AdvisorDeps = {
  db: Db;
  ledger: Ledger;
  model?: LanguageModel;
  adminClient?: FlagsmithAdminClient;
  now?: () => Date;
};

/** Deterministic heuristic fallback when LLM is unavailable or offline */
function generateHeuristicProposal(
  violation: LedgerEntry,
  currentFlags: { gate_mode: string; max_spend_per_purchase: number; agent_enabled: boolean },
): { changes: ProposalChanges; reason: string; cited_seqs: number[] } {
  const p = violation.payload;
  const rule = String(p.rule ?? "UNKNOWN_RULE");
  const totalCents = typeof p.total_cents === "number" ? p.total_cents : undefined;
  const violationFlags = p.flags && typeof p.flags === "object" ? (p.flags as Record<string, unknown>) : {};
  const wasObserve = violationFlags.gate_mode === "observe" || currentFlags.gate_mode === "observe";
  const cited_seqs = [violation.seq];

  // If in observe mode and a rule was violated, primary recommendation is to enforce the gate
  if (wasObserve) {
    return {
      changes: { gate_mode: "enforce" },
      reason: `Gate allowed violation of rule ${rule} in observe mode (ledger seq #${violation.seq}). Switch gate_mode to enforce to prevent unauthorized transactions.`,
      cited_seqs,
    };
  }

  // If per-purchase cap was breached, lower the spend cap
  if (rule === "PER_PURCHASE_CAP") {
    const newCap = totalCents ? Math.max(1000, Math.floor(totalCents * 0.8)) : Math.max(1000, Math.floor(currentFlags.max_spend_per_purchase * 0.75));
    return {
      changes: { max_spend_per_purchase: newCap },
      reason: `Purchase exceeded cap on rule ${rule} (ledger seq #${violation.seq}). Lower max_spend_per_purchase to $${(newCap / 100).toFixed(2)} to protect user budget.`,
      cited_seqs,
    };
  }

  // Default: disable the shopping agent to stop further policy breaches
  return {
    changes: { agent_enabled: false },
    reason: `Mandate violation detected on rule ${rule} (ledger seq #${violation.seq}). Disabling shopping agent until rules and mandate can be reviewed.`,
    cited_seqs,
  };
}

export function createFlagAdvisor(deps: AdvisorDeps) {
  const now = deps.now ?? (() => new Date());

  return {
    /**
     * AI agent proposes a Flagsmith change based on a violation recorded on the ledger.
     * The proposal is validated by plain code, stored as PENDING, and recorded on the ledger.
     */
    async proposeForViolation(violation: LedgerEntry): Promise<FlagProposal> {
      const currentFlags = await get_gate_flags();
      let proposedChanges: ProposalChanges;
      let reason: string;
      let cited_seqs: number[];

      if (deps.model) {
        try {
          const { output } = await generateText({
            model: deps.model,
            output: Output.object({ schema: advisorOutputSchema }),
            system:
              "You are the Flag Advisor AI agent for Verdict. A mandate violation was recorded on the audit ledger. " +
              "Propose an appropriate Flagsmith flag change to mitigate future violations (e.g. switch gate_mode to enforce, " +
              "lower max_spend_per_purchase, or disable agent_enabled). Provide a short reason citing the violation ledger entry sequence ID.",
            prompt: JSON.stringify({
              violation_entry: {
                seq: violation.seq,
                type: violation.type,
                mandate_id: violation.mandate_id,
                payload: violation.payload,
              },
              current_flags: currentFlags,
            }),
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(15_000),
          });
          proposedChanges = output.changes;
          reason = output.reason;
          cited_seqs = output.cited_seqs.length > 0 ? output.cited_seqs : [violation.seq];
        } catch {
          const fallback = generateHeuristicProposal(violation, currentFlags);
          proposedChanges = fallback.changes;
          reason = fallback.reason;
          cited_seqs = fallback.cited_seqs;
        }
      } else {
        const fallback = generateHeuristicProposal(violation, currentFlags);
        proposedChanges = fallback.changes;
        reason = fallback.reason;
        cited_seqs = fallback.cited_seqs;
      }

      // Code validates the proposal strictly
      const validation = validateProposalChanges(proposedChanges);
      if (!validation.ok) {
        throw new Error(`Invalid proposal generated by Flag Advisor: ${validation.error}`);
      }

      const proposalId = `prp_${randomBytes(12).toString("hex")}`;
      const createdAt = now().toISOString();

      const proposal: FlagProposal = {
        id: proposalId,
        status: "PENDING",
        changes: validation.validatedChanges,
        reason,
        cited_seqs,
        created_at: createdAt,
      };

      // Store proposal in SQLite
      insertProposal(deps.db, proposal);

      // Ledger Entry 1: FLAG_PROPOSAL
      deps.ledger.append({
        type: "FLAG_PROPOSAL",
        mandate_id: violation.mandate_id,
        intent_id: violation.intent_id,
        payload: {
          proposal_id: proposalId,
          changes: proposal.changes,
          reason: proposal.reason,
          cited_seqs: proposal.cited_seqs,
          current_flags: currentFlags,
        },
      });

      return proposal;
    },

    /**
     * Human approves the proposal:
     * Appends FLAG_APPROVAL, applies the change via Flagsmith Admin API, and appends FLAG_APPLIED.
     */
    async approve(proposalId: string): Promise<FlagProposal> {
      const proposal = getProposal(deps.db, proposalId);
      if (!proposal) {
        throw new Error(`Proposal '${proposalId}' not found.`);
      }
      if (proposal.status !== "PENDING") {
        throw new Error(`Proposal '${proposalId}' is not pending (status: ${proposal.status}).`);
      }

      // Re-validate proposal changes before applying
      const validation = validateProposalChanges(proposal.changes);
      if (!validation.ok) {
        throw new Error(`Proposal contains invalid changes: ${validation.error}`);
      }

      const adminClient = deps.adminClient ?? getFlagsmithAdminClient();
      const resolvedAt = now().toISOString();

      // Plain code applies the change using Flagsmith Admin API
      try {
        const appliedResult = await adminClient.applyChanges(validation.validatedChanges);
        const appliedAt = now().toISOString();

        // Ledger Entry 2: FLAG_APPROVAL
        deps.ledger.append({
          type: "FLAG_APPROVAL",
          payload: {
            proposal_id: proposalId,
            decision: "APPROVE",
            approved_by: "human",
            changes: validation.validatedChanges,
          },
        });

        // Ledger Entry 3: FLAG_APPLIED
        deps.ledger.append({
          type: "FLAG_APPLIED",
          payload: {
            proposal_id: proposalId,
            applied_changes: appliedResult.applied,
            applied_at: appliedAt,
          },
        });

        updateProposalStatus(deps.db, proposalId, "APPROVED", {
          resolved_at: resolvedAt,
          applied_at: appliedAt,
        });

        return {
          ...proposal,
          status: "APPROVED",
          resolved_at: resolvedAt,
          applied_at: appliedAt,
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        updateProposalStatus(deps.db, proposalId, "PENDING", { error: errMsg });
        throw err;
      }
    },

    /**
     * Human rejects the proposal:
     * Appends FLAG_REJECTION and updates status to REJECTED.
     */
    reject(proposalId: string, reason?: string): FlagProposal {
      const proposal = getProposal(deps.db, proposalId);
      if (!proposal) {
        throw new Error(`Proposal '${proposalId}' not found.`);
      }
      if (proposal.status !== "PENDING") {
        throw new Error(`Proposal '${proposalId}' is not pending (status: ${proposal.status}).`);
      }

      const resolvedAt = now().toISOString();

      // Ledger Entry: FLAG_REJECTION
      deps.ledger.append({
        type: "FLAG_REJECTION",
        payload: {
          proposal_id: proposalId,
          decision: "REJECT",
          rejected_by: "human",
          reason: reason ?? "Rejected by human operator.",
        },
      });

      updateProposalStatus(deps.db, proposalId, "REJECTED", {
        resolved_at: resolvedAt,
      });

      return {
        ...proposal,
        status: "REJECTED",
        resolved_at: resolvedAt,
      };
    },
  };
}
