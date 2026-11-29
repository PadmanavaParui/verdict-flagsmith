import { describe, expect, it } from "vitest";
import { validateProposalChanges } from "./schema";

describe("validateProposalChanges", () => {
  it("accepts valid gate_mode changes", () => {
    expect(validateProposalChanges({ gate_mode: "enforce" })).toEqual({
      ok: true,
      validatedChanges: { gate_mode: "enforce" },
    });
    expect(validateProposalChanges({ gate_mode: "OBSERVE" })).toEqual({
      ok: true,
      validatedChanges: { gate_mode: "observe" },
    });
  });

  it("accepts valid max_spend_per_purchase integer cents", () => {
    expect(validateProposalChanges({ max_spend_per_purchase: 2500 })).toEqual({
      ok: true,
      validatedChanges: { max_spend_per_purchase: 2500 },
    });
  });

  it("accepts valid agent_enabled booleans", () => {
    expect(validateProposalChanges({ agent_enabled: false })).toEqual({
      ok: true,
      validatedChanges: { agent_enabled: false },
    });
    expect(validateProposalChanges({ agent_enabled: true })).toEqual({
      ok: true,
      validatedChanges: { agent_enabled: true },
    });
  });

  it("accepts multiple valid changes together", () => {
    expect(
      validateProposalChanges({
        gate_mode: "enforce",
        max_spend_per_purchase: 3000,
        agent_enabled: false,
      })
    ).toEqual({
      ok: true,
      validatedChanges: {
        gate_mode: "enforce",
        max_spend_per_purchase: 3000,
        agent_enabled: false,
      },
    });
  });

  it("rejects unknown or disallowed flags", () => {
    const result = validateProposalChanges({ gate_mode: "enforce", bypass_gate: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Disallowed flag 'bypass_gate'/);
    }
  });

  it("rejects invalid gate_mode values", () => {
    const result = validateProposalChanges({ gate_mode: "invalid_mode" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/gate_mode must be either 'enforce' or 'observe'/);
    }
  });

  it("rejects non-integer or out-of-range spend caps", () => {
    expect(validateProposalChanges({ max_spend_per_purchase: 25.5 }).ok).toBe(false);
    expect(validateProposalChanges({ max_spend_per_purchase: 0 }).ok).toBe(false);
    expect(validateProposalChanges({ max_spend_per_purchase: -100 }).ok).toBe(false);
    expect(validateProposalChanges({ max_spend_per_purchase: 999_999_999_99 }).ok).toBe(false);
  });

  it("rejects non-boolean agent_enabled", () => {
    expect(validateProposalChanges({ agent_enabled: "true" }).ok).toBe(false);
  });

  it("rejects empty objects or non-objects", () => {
    expect(validateProposalChanges({}).ok).toBe(false);
    expect(validateProposalChanges(null).ok).toBe(false);
    expect(validateProposalChanges([]).ok).toBe(false);
  });
});
