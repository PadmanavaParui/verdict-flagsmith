import { describe, expect, it, vi } from "vitest";
import { openDb } from "../db";
import { createLedger, type LedgerEntry } from "../ledger/ledger";
import { createFlagAdvisor } from "./advisor";
import type { FlagsmithAdminClient } from "./flagsmith-admin";
import { getProposal } from "./store";

function makeViolationEntry(overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    seq: 42,
    ts: "2026-11-29T12:00:00.000Z",
    type: "VIOLATION",
    mandate_id: "mnd_test01",
    intent_id: "int_test01",
    payload: {
      rule: "PER_PURCHASE_CAP",
      total_cents: 8000,
      merchant: "demo-store",
      category: "keyboards",
      quantity: 1,
      flags: { gate_mode: "observe", max_spend_per_purchase: 4000, agent_enabled: true },
    },
    prev_hash: "0".repeat(64),
    hash: "1".repeat(64),
    ...overrides,
  };
}

describe("Flag Advisor", () => {
  it("proposes a valid flag change citing the violation sequence ID and records FLAG_PROPOSAL", async () => {
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const advisor = createFlagAdvisor({ db, ledger });

    const violation = makeViolationEntry({ seq: 56 });
    const proposal = await advisor.proposeForViolation(violation);

    expect(proposal.status).toBe("PENDING");
    expect(proposal.cited_seqs).toContain(56);
    expect(proposal.changes.gate_mode).toBe("enforce");

    // Check DB
    const stored = getProposal(db, proposal.id);
    expect(stored).not.toBeNull();
    expect(stored?.status).toBe("PENDING");

    // Check ledger entry 1: FLAG_PROPOSAL
    const entries = ledger.export().entries;
    const propEntry = entries.find((e) => e.type === "FLAG_PROPOSAL");
    expect(propEntry).toBeDefined();
    expect(propEntry?.payload.proposal_id).toBe(proposal.id);
    expect(propEntry?.payload.cited_seqs).toEqual([56]);

    // Ledger chain verification
    expect(ledger.verifyChain().ok).toBe(true);
  });

  it("applies approved proposal via Flagsmith Admin API and records FLAG_APPROVAL and FLAG_APPLIED", async () => {
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const mockAdminClient: FlagsmithAdminClient = {
      applyChanges: vi.fn().mockResolvedValue({
        success: true,
        applied: { gate_mode: "enforce" },
      }),
    };

    const advisor = createFlagAdvisor({ db, ledger, adminClient: mockAdminClient });
    const violation = makeViolationEntry({ seq: 56 });

    // 1. Propose
    const proposal = await advisor.proposeForViolation(violation);

    // 2. Approve
    const approved = await advisor.approve(proposal.id);
    expect(approved.status).toBe("APPROVED");
    expect(approved.applied_at).toBeDefined();

    // Verify Admin API was called with the exact changes
    expect(mockAdminClient.applyChanges).toHaveBeenCalledWith(proposal.changes);

    // Verify DB updated
    const stored = getProposal(db, proposal.id);
    expect(stored?.status).toBe("APPROVED");
    expect(stored?.applied_at).toBeDefined();

    // Verify 3 ledger entries exist: PROPOSAL, APPROVAL, APPLIED
    const entries = ledger.export().entries;
    const types = entries.map((e) => e.type);
    expect(types).toEqual(["FLAG_PROPOSAL", "FLAG_APPROVAL", "FLAG_APPLIED"]);

    const approvalEntry = entries[1];
    expect(approvalEntry.payload.proposal_id).toBe(proposal.id);
    expect(approvalEntry.payload.decision).toBe("APPROVE");

    const appliedEntry = entries[2];
    expect(appliedEntry.payload.proposal_id).toBe(proposal.id);
    expect(appliedEntry.payload.applied_changes).toEqual({ gate_mode: "enforce" });

    // Ledger chain verification
    expect(ledger.verifyChain().ok).toBe(true);
  });

  it("records rejection on human reject without applying changes", async () => {
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const mockAdminClient: FlagsmithAdminClient = {
      applyChanges: vi.fn(),
    };

    const advisor = createFlagAdvisor({ db, ledger, adminClient: mockAdminClient });
    const violation = makeViolationEntry({ seq: 77 });

    const proposal = await advisor.proposeForViolation(violation);
    const rejected = advisor.reject(proposal.id, "Testing rejection path");

    expect(rejected.status).toBe("REJECTED");
    expect(mockAdminClient.applyChanges).not.toHaveBeenCalled();

    // Verify DB
    const stored = getProposal(db, proposal.id);
    expect(stored?.status).toBe("REJECTED");

    // Verify ledger has PROPOSAL and REJECTION
    const entries = ledger.export().entries;
    const types = entries.map((e) => e.type);
    expect(types).toEqual(["FLAG_PROPOSAL", "FLAG_REJECTION"]);

    // Ledger chain verification
    expect(ledger.verifyChain().ok).toBe(true);
  });

  it("cannot approve an already resolved proposal", async () => {
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const mockAdminClient: FlagsmithAdminClient = {
      applyChanges: vi.fn().mockResolvedValue({ success: true, applied: {} }),
    };

    const advisor = createFlagAdvisor({ db, ledger, adminClient: mockAdminClient });
    const proposal = await advisor.proposeForViolation(makeViolationEntry());

    await advisor.approve(proposal.id);
    await expect(advisor.approve(proposal.id)).rejects.toThrow(/not pending/);
  });

  it("proposes lowering max_spend_per_purchase when enforce mode has a spend cap violation", async () => {
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const advisor = createFlagAdvisor({ db, ledger });

    const violation = makeViolationEntry({
      seq: 99,
      payload: {
        rule: "PER_PURCHASE_CAP",
        total_cents: 8000,
        flags: { gate_mode: "enforce", max_spend_per_purchase: 4000, agent_enabled: true },
      },
    });

    const proposal = await advisor.proposeForViolation(violation);
    expect(proposal.changes.max_spend_per_purchase).toBeDefined();
    expect(proposal.changes.max_spend_per_purchase).toBeLessThanOrEqual(6400);
    expect(proposal.cited_seqs).toEqual([99]);
  });
});
