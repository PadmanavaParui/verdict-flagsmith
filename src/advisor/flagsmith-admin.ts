import type { ProposalChanges } from "./schema";

export type FlagsmithAdminConfig = {
  apiToken?: string;
  environmentKey?: string;
  projectId?: string;
  baseUrl?: string;
  featureIds?: {
    gate_mode?: string | number;
    max_spend_per_purchase?: string | number;
    agent_enabled?: string | number;
  };
};

export type FlagsmithAdminClient = {
  applyChanges(changes: ProposalChanges): Promise<{ success: boolean; applied: Record<string, unknown> }>;
};

function getAdminConfig(): FlagsmithAdminConfig {
  return {
    apiToken: process.env.FLAGSMITH_API_TOKEN,
    environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
    projectId: process.env.FLAGSMITH_PROJECT_ID,
    baseUrl: process.env.FLAGSMITH_CUSTOM_API_URL || "https://api.flagsmith.com",
    featureIds: {
      gate_mode: process.env.FLAGSMITH_FEATURE_ID_GATE_MODE ?? process.env.FLAGSMITH_FEATURE_GATE_MODE_ID,
      max_spend_per_purchase: process.env.FLAGSMITH_FEATURE_ID_MAX_SPEND ?? process.env.FLAGSMITH_FEATURE_MAX_SPEND_ID,
      agent_enabled: process.env.FLAGSMITH_FEATURE_ID_AGENT_ENABLED ?? process.env.FLAGSMITH_FEATURE_AGENT_ENABLED_ID,
    },
  };
}

let customAdminClient: FlagsmithAdminClient | null = null;

export function setFlagsmithAdminClient(client: FlagsmithAdminClient | null): void {
  customAdminClient = client;
}

export function getFlagsmithAdminClient(): FlagsmithAdminClient {
  if (customAdminClient) {
    return customAdminClient;
  }
  return createDefaultAdminClient();
}

async function safeFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    throw new Error(`Flagsmith Admin API unreachable at ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Creates the production Flagsmith Admin API client.
 * Calls the official Flagsmith Management API using FLAGSMITH_API_TOKEN.
 */
export function createDefaultAdminClient(config: FlagsmithAdminConfig = getAdminConfig()): FlagsmithAdminClient {
  return {
    async applyChanges(changes: ProposalChanges) {
      const token = config.apiToken;
      const envKey = config.environmentKey;
      if (!token) {
        throw new Error("FLAGSMITH_API_TOKEN is not configured.");
      }
      if (!envKey) {
        throw new Error("FLAGSMITH_ENVIRONMENT_KEY is not configured.");
      }

      const headers = {
        "Authorization": `Api-Key ${token}`,
        "Content-Type": "application/json",
      };

      const base = config.baseUrl?.replace(/\/+$/, "") || "https://api.flagsmith.com";
      const applied: Record<string, unknown> = {};

      for (const [flag, val] of Object.entries(changes)) {
        if (val === undefined) continue;

        const featureId = config.featureIds?.[flag as keyof typeof config.featureIds];

        if (featureId) {
          // Attempt using the canonical /__future__/ endpoint
          const url = `${base}/api/__future__/environments/${envKey}/features/${featureId}/`;
          const valType = typeof val === "number" ? "integer" : typeof val === "boolean" ? "boolean" : "string";
          const res = await safeFetch(url, {
            method: "PATCH",
            headers,
            body: JSON.stringify({
              environment_default: {
                enabled: flag === "agent_enabled" ? Boolean(val) : true,
                value: {
                  type: valType,
                  value: String(val),
                },
              },
            }),
          });

          if (!res.ok) {
            // Fallback to legacy featurestates endpoint if __future__ endpoint isn't supported
            const legacyUrl = `${base}/api/v1/environments/${envKey}/featurestates/?feature=${featureId}`;
            const listRes = await safeFetch(legacyUrl, { headers });
            if (listRes.ok) {
              const data = await listRes.json().catch(() => ({}));
              const results = Array.isArray(data) ? data : data.results ?? [];
              const fsId = results[0]?.id;
              if (fsId) {
                const patchRes = await safeFetch(`${base}/api/v1/environments/${envKey}/featurestates/${fsId}/`, {
                  method: "PATCH",
                  headers,
                  body: JSON.stringify({
                    enabled: flag === "agent_enabled" ? Boolean(val) : true,
                    feature_state_value: val,
                  }),
                });
                if (!patchRes.ok) {
                  throw new Error(`Flagsmith Admin API error for flag ${flag}: HTTP ${patchRes.status}`);
                }
              } else {
                throw new Error(`Flagsmith Admin API could not find feature state for flag ${flag}`);
              }
            } else {
              throw new Error(`Flagsmith Admin API error for flag ${flag}: HTTP ${res.status}`);
            }
          }
        } else {
          // Discover feature state by listing environment feature states
          const listUrl = `${base}/api/v1/environments/${envKey}/featurestates/`;
          const listRes = await safeFetch(listUrl, { headers });
          if (!listRes.ok) {
            throw new Error(`Flagsmith Admin API list featurestates failed: HTTP ${listRes.status}`);
          }
          const listData = await listRes.json().catch(() => ({}));
          const states: Array<{ id: number; feature: number | { name: string }; feature_state_value: unknown }> =
            Array.isArray(listData) ? listData : listData.results ?? [];

          const match = states.find((s) => {
            if (typeof s.feature === "object" && s.feature !== null && "name" in s.feature) {
              return s.feature.name === flag;
            }
            return false;
          });

          if (match) {
            const patchRes = await safeFetch(`${base}/api/v1/environments/${envKey}/featurestates/${match.id}/`, {
              method: "PATCH",
              headers,
              body: JSON.stringify({
                enabled: flag === "agent_enabled" ? Boolean(val) : true,
                feature_state_value: val,
              }),
            });
            if (!patchRes.ok) {
              throw new Error(`Flagsmith Admin API error updating flag ${flag}: HTTP ${patchRes.status}`);
            }
          } else {
            throw new Error(
              `Feature '${flag}' not found in environment. Please set FLAGSMITH_FEATURE_ID_${flag.toUpperCase()} or create the feature in Flagsmith.`,
            );
          }
        }

        applied[flag] = val;
      }

      return { success: true, applied };
    },
  };
}
