import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Flags, Flagsmith } from "@flagsmith/nodejs";
import { openDb } from "./db";
import {
  get_gate_flags,
  get_gate_mode,
  setFlagsmithClient,
} from "./flags";
import { createGate, type Proposal } from "./gate/gate";
import { createLedger } from "./ledger/ledger";
import { registerPublicKey, submitSignedMandate } from "./mandate/store";
import { sampleMandate, testSigner } from "./mandate/testing";
import { createFlagAdvisor } from "./advisor/advisor";
import type { FlagsmithAdminClient } from "./advisor/flagsmith-admin";
import { getProposal } from "./advisor/store";

describe("Flagsmith Integration Proofs", () => {
  const originalEnv = process.env.FLAGSMITH_ENVIRONMENT_KEY;

  beforeEach(() => {
    delete process.env.FLAGSMITH_ENVIRONMENT_KEY;
    setFlagsmithClient(null);
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.FLAGSMITH_ENVIRONMENT_KEY = originalEnv;
    } else {
      delete process.env.FLAGSMITH_ENVIRONMENT_KEY;
    }
    setFlagsmithClient(null);
  });

  /**
   * PROOF (1): Flipping gate_mode changes gate behavior
   * - In ENFORCE mode: purchases violating mandate rules are BLOCKED and cannot proceed (proceed = false).
   * - In OBSERVE mode: the same violation logs a VIOLATION on the ledger but ALLOWS payment (proceed = true).
   */
  it("PROOF (1): flipping gate_mode changes gate behavior", async () => {
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const signer = await testSigner();
    registerPublicKey(db, "demo-user", signer.publicKeyJwk);

    // Mandate per_purchase_cap_cents is 4000 ($40.00)
    const mandate = sampleMandate({ per_purchase_cap_cents: 4000 });
    submitSignedMandate(db, ledger, { mandate, signature: await signer.sign(mandate) });

    const gate = createGate(db, ledger, { now: () => new Date("2026-11-12T00:00:00Z") });

    // Proposal of $50.00 (5000 cents) breaches the $40.00 limit
    const violatingProposal: Proposal = {
      intent_id: "int_proof_01",
      mandate_id: mandate.id,
      merchant: "demo-store",
      category: "keyboards",
      quantity: 1,
      total_cents: 5000,
    };

    // 1. Behavior under ENFORCE mode:
    const enforceDecision = gate.decide(violatingProposal, {
      gate_mode: "enforce",
      max_spend_per_purchase: 4000,
      agent_enabled: true,
    });

    expect(enforceDecision.decision).toBe("BLOCK");
    expect(enforceDecision.rule).toBe("PER_PURCHASE_CAP");
    expect(enforceDecision.proceed).toBe(false); // CANNOT proceed with purchase

    // 2. Flip gate_mode to OBSERVE mode with the same violating proposal:
    const observeDecision = gate.decide(
      { ...violatingProposal, intent_id: "int_proof_02" },
      {
        gate_mode: "observe",
        max_spend_per_purchase: 4000,
        agent_enabled: true,
      }
    );

    expect(observeDecision.decision).toBe("BLOCK");
    expect(observeDecision.rule).toBe("PER_PURCHASE_CAP");
    expect(observeDecision.proceed).toBe(true); // PROCEEDS with purchase!

    // The VIOLATION entry is captured on the cryptographic ledger
    const entries = ledger.export().entries;
    const violationEntry = entries.find((e) => e.type === "VIOLATION" && e.intent_id === "int_proof_02");
    expect(violationEntry).toBeDefined();
    expect(violationEntry?.payload.rule).toBe("PER_PURCHASE_CAP");

    // Cryptographic hash chain remains valid
    expect(ledger.verifyChain().ok).toBe(true);
  });

  /**
   * PROOF (2): An unapproved proposal does not change any flag
   * - A violation occurs and Flag Advisor generates a proposal to switch gate_mode to enforce.
   * - While the proposal is PENDING (unapproved), live flags and gate evaluations remain unchanged.
   * - Only after explicit human approval does the flag value update.
   */
  it("PROOF (2): an unapproved proposal does not change any flag", async () => {
    let currentModeValue = "observe";

    // Mock Flagsmith client returning current live flag state
    const mockFlags = {
      getFeatureValue: vi.fn((key: string) => (key === "gate_mode" ? currentModeValue : null)),
      isFeatureEnabled: vi.fn((key: string) => (key === "agent_enabled" ? true : false)),
    } as unknown as Flags;

    const mockFlagsmith = {
      getEnvironmentFlags: vi.fn().mockImplementation(async () => mockFlags),
    } as unknown as Flagsmith;

    setFlagsmithClient(mockFlagsmith);
    process.env.FLAGSMITH_ENVIRONMENT_KEY = "test-env-key";

    // Verify initial live flag state is observe
    expect(await get_gate_mode()).toBe("observe");
    let activeFlags = await get_gate_flags();
    expect(activeFlags.gate_mode).toBe("observe");

    // Set up database, ledger, and violation
    const db = openDb(":memory:");
    const ledger = createLedger(db);
    const mockAdminClient: FlagsmithAdminClient = {
      applyChanges: vi.fn().mockImplementation(async (changes) => {
        if (changes.gate_mode) {
          currentModeValue = changes.gate_mode;
        }
        return { success: true, applied: changes };
      }),
    };

    const advisor = createFlagAdvisor({ db, ledger, adminClient: mockAdminClient });

    const violation = ledger.append({
      type: "VIOLATION",
      mandate_id: "mnd_test01",
      intent_id: "int_test01",
      payload: {
        rule: "PER_PURCHASE_CAP",
        total_cents: 6000,
        flags: { gate_mode: "observe", max_spend_per_purchase: 4000, agent_enabled: true },
      },
    });

    // 1. Advisor generates a proposal to switch gate_mode to enforce
    const proposal = await advisor.proposeForViolation(violation);
    expect(proposal.status).toBe("PENDING");
    expect(proposal.changes.gate_mode).toBe("enforce");

    // 2. Verify that while the proposal is UNAPPROVED (PENDING):
    // - Admin API was NEVER called
    expect(mockAdminClient.applyChanges).not.toHaveBeenCalled();

    // - Database proposal status is strictly PENDING
    const stored = getProposal(db, proposal.id);
    expect(stored?.status).toBe("PENDING");

    // - Live Flagsmith state remains UNCHANGED ("observe")
    activeFlags = await get_gate_flags();
    expect(activeFlags.gate_mode).toBe("observe");
    expect(await get_gate_mode()).toBe("observe");

    // 3. Only when human calls approve does the change take effect:
    await advisor.approve(proposal.id);
    expect(mockAdminClient.applyChanges).toHaveBeenCalledWith({ gate_mode: "enforce" });

    // Now the active flag reflects the human-approved change
    activeFlags = await get_gate_flags();
    expect(activeFlags.gate_mode).toBe("enforce");
  });
});
