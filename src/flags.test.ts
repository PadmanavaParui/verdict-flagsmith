import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AGENT_ENABLED,
  DEFAULT_GATE_MODE,
  DEFAULT_MAX_SPEND,
  get_gate_flags,
  get_gate_mode,
  get_max_spend,
  get_max_spend_per_purchase,
  getFlagsmithClient,
  is_agent_enabled,
  setFlagsmithClient,
} from "./flags";
import type { Flags, Flagsmith } from "@flagsmith/nodejs";

describe("flags module", () => {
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

  describe("when FLAGSMITH_ENVIRONMENT_KEY is unconfigured", () => {
    it("returns null for getFlagsmithClient", () => {
      expect(getFlagsmithClient()).toBeNull();
    });

    it("falls back to safe defaults", async () => {
      expect(await get_gate_mode()).toBe(DEFAULT_GATE_MODE);
      expect(await get_gate_mode()).toBe("enforce");

      expect(await get_max_spend()).toBe(DEFAULT_MAX_SPEND);
      expect(await get_max_spend()).toBe(4000);

      expect(await is_agent_enabled()).toBe(DEFAULT_AGENT_ENABLED);
      expect(await is_agent_enabled()).toBe(false);
    });
  });

  describe("when Flagsmith is unreachable or throws", () => {
    it("falls back to safe defaults on network/api error", async () => {
      process.env.FLAGSMITH_ENVIRONMENT_KEY = "dummy-unreachable-key";
      const mockClient = {
        getEnvironmentFlags: vi.fn().mockRejectedValue(new Error("Network connection refused")),
      } as unknown as Flagsmith;
      setFlagsmithClient(mockClient);

      expect(await get_gate_mode()).toBe("enforce");
      expect(await get_max_spend()).toBe(4000);
      expect(await is_agent_enabled()).toBe(false);
    });
  });

  describe("when Flagsmith returns evaluation results", () => {
    it("returns the configured gate mode", async () => {
      const mockFlags = {
        getFeatureValue: vi.fn((key: string) => (key === "gate_mode" ? "OBSERVE" : null)),
        isFeatureEnabled: vi.fn(() => false),
      } as unknown as Flags;

      const mockClient = {
        getEnvironmentFlags: vi.fn().mockResolvedValue(mockFlags),
      } as unknown as Flagsmith;
      setFlagsmithClient(mockClient);

      expect(await get_gate_mode()).toBe("observe");
    });

    it("returns configured max spend as a number", async () => {
      const mockFlags = {
        getFeatureValue: vi.fn((key: string) => (key === "max_spend" ? 7500 : null)),
        isFeatureEnabled: vi.fn(() => false),
      } as unknown as Flags;

      const mockClient = {
        getEnvironmentFlags: vi.fn().mockResolvedValue(mockFlags),
      } as unknown as Flagsmith;
      setFlagsmithClient(mockClient);

      expect(await get_max_spend()).toBe(7500);
      expect(await get_max_spend_per_purchase()).toBe(7500);
    });

    it("parses string max spend values into numbers", async () => {
      const mockFlags = {
        getFeatureValue: vi.fn((key: string) => (key === "max_spend" ? "5000" : null)),
        isFeatureEnabled: vi.fn(() => false),
      } as unknown as Flags;

      const mockClient = {
        getEnvironmentFlags: vi.fn().mockResolvedValue(mockFlags),
      } as unknown as Flagsmith;
      setFlagsmithClient(mockClient);

      expect(await get_max_spend()).toBe(5000);
    });

    it("returns is_agent_enabled true when enabled in Flagsmith", async () => {
      const mockFlags = {
        getFeatureValue: vi.fn(() => null),
        isFeatureEnabled: vi.fn((key: string) => key === "agent_enabled"),
      } as unknown as Flags;

      const mockClient = {
        getEnvironmentFlags: vi.fn().mockResolvedValue(mockFlags),
      } as unknown as Flagsmith;
      setFlagsmithClient(mockClient);

      expect(await is_agent_enabled()).toBe(true);
    });

    it("returns all flags together with get_gate_flags", async () => {
      const mockFlags = {
        getFeatureValue: vi.fn((key: string) => {
          if (key === "gate_mode") return "observe";
          if (key === "max_spend_per_purchase") return 6500;
          return null;
        }),
        isFeatureEnabled: vi.fn((key: string) => key === "agent_enabled"),
      } as unknown as Flags;

      const mockClient = {
        getEnvironmentFlags: vi.fn().mockResolvedValue(mockFlags),
      } as unknown as Flagsmith;
      setFlagsmithClient(mockClient);

      const flags = await get_gate_flags();
      expect(flags).toEqual({
        gate_mode: "observe",
        max_spend_per_purchase: 6500,
        agent_enabled: true,
      });
    });
  });
});
