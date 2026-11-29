import { describe, expect, it, vi } from "vitest";
import { createDefaultAdminClient } from "./flagsmith-admin";

describe("FlagsmithAdminClient", () => {
  it("throws if FLAGSMITH_API_TOKEN is missing", async () => {
    const client = createDefaultAdminClient({
      apiToken: undefined,
      environmentKey: "dummy_env",
    });
    await expect(client.applyChanges({ gate_mode: "enforce" })).rejects.toThrow(
      /FLAGSMITH_API_TOKEN is not configured/
    );
  });

  it("throws if FLAGSMITH_ENVIRONMENT_KEY is missing", async () => {
    const client = createDefaultAdminClient({
      apiToken: "dummy_token",
      environmentKey: undefined,
    });
    await expect(client.applyChanges({ gate_mode: "enforce" })).rejects.toThrow(
      /FLAGSMITH_ENVIRONMENT_KEY is not configured/
    );
  });

  it("applies changes via canonical endpoint when feature ID is configured", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ id: 123 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createDefaultAdminClient({
      apiToken: "test_secret_token",
      environmentKey: "test_env_key",
      featureIds: { gate_mode: "feat_123" },
      baseUrl: "https://api.flagsmith.com",
    });

    const result = await client.applyChanges({ gate_mode: "observe" });
    expect(result.success).toBe(true);
    expect(result.applied).toEqual({ gate_mode: "observe" });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.flagsmith.com/api/__future__/environments/test_env_key/features/feat_123/",
      expect.objectContaining({
        method: "PATCH",
        headers: expect.objectContaining({
          Authorization: "Api-Key test_secret_token",
        }),
      })
    );

    vi.unstubAllGlobals();
  });
});
