import { DefaultFlag, Flags, Flagsmith } from "@flagsmith/nodejs";

export const DEFAULT_GATE_MODE = "enforce";
export const DEFAULT_AGENT_ENABLED = false;
/** Current hardcoded per-purchase spend limit in cents ($40.00), matching the seed mandate. */
export const DEFAULT_MAX_SPEND = 4000;

export type GateFlags = {
  gate_mode: "enforce" | "observe";
  max_spend_per_purchase: number;
  agent_enabled: boolean;
};

export function createFlagsmithInstance(environmentKey: string): Flagsmith {
  return new Flagsmith({
    environmentKey,
    requestTimeoutSeconds: 3,
    retries: 1,
    defaultFlagHandler: (featureName: string) => {
      if (featureName === "gate_mode") return new DefaultFlag(DEFAULT_GATE_MODE, true);
      if (featureName === "max_spend_per_purchase" || featureName === "max_spend" || featureName === "spend_limit") {
        return new DefaultFlag(DEFAULT_MAX_SPEND, true);
      }
      if (featureName === "agent_enabled" || featureName === "is_agent_enabled") return new DefaultFlag(null, DEFAULT_AGENT_ENABLED);
      return new DefaultFlag(null, false);
    },
  });
}

let instance: Flagsmith | null = null;
let currentKey: string | undefined = undefined;

/** Returns the active Flagsmith client instance, or null if FLAGSMITH_ENVIRONMENT_KEY is not configured. */
export function getFlagsmithClient(): Flagsmith | null {
  if (instance !== null) {
    return instance;
  }
  const envKey = process.env.FLAGSMITH_ENVIRONMENT_KEY;
  if (!envKey) {
    return null;
  }
  if (!instance || currentKey !== envKey) {
    currentKey = envKey;
    instance = createFlagsmithInstance(envKey);
  }
  return instance;
}

/** Allows overriding or resetting the Flagsmith instance (useful for testing). */
export function setFlagsmithClient(client: Flagsmith | null): void {
  instance = client;
  currentKey = client ? (process.env.FLAGSMITH_ENVIRONMENT_KEY ?? "custom") : undefined;
}

async function getEnvironmentFlags(): Promise<Flags | null> {
  const client = getFlagsmithClient();
  if (!client) return null;
  try {
    return await client.getEnvironmentFlags();
  } catch {
    return null;
  }
}

/**
 * Returns the current gate mode ("enforce" or "observe").
 * Falls back to "enforce" if Flagsmith is unreachable or unconfigured.
 */
export async function get_gate_mode(): Promise<string> {
  const flags = await getEnvironmentFlags();
  if (!flags) return DEFAULT_GATE_MODE;
  try {
    const val = flags.getFeatureValue("gate_mode");
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim().toLowerCase();
    }
    return DEFAULT_GATE_MODE;
  } catch {
    return DEFAULT_GATE_MODE;
  }
}

/**
 * Returns the max spend limit in cents.
 * Falls back to the hardcoded limit (4000 cents = $40.00) if Flagsmith is unreachable or unconfigured.
 */
export async function get_max_spend(): Promise<number> {
  const flags = await getEnvironmentFlags();
  if (!flags) return DEFAULT_MAX_SPEND;
  try {
    const val =
      flags.getFeatureValue("max_spend_per_purchase") ??
      flags.getFeatureValue("max_spend") ??
      flags.getFeatureValue("spend_limit");
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === "string") {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
    }
    return DEFAULT_MAX_SPEND;
  } catch {
    return DEFAULT_MAX_SPEND;
  }
}

export const get_max_spend_per_purchase = get_max_spend;

/**
 * Returns whether the AI shopping agent is enabled.
 * Falls back to false if Flagsmith is unreachable or unconfigured.
 */
export async function is_agent_enabled(): Promise<boolean> {
  const flags = await getEnvironmentFlags();
  if (!flags) return DEFAULT_AGENT_ENABLED;
  try {
    return (
      Boolean(flags.isFeatureEnabled("agent_enabled")) ||
      Boolean(flags.isFeatureEnabled("is_agent_enabled"))
    );
  } catch {
    return DEFAULT_AGENT_ENABLED;
  }
}

// Aliases
export const getGateMode = get_gate_mode;
export const getMaxSpend = get_max_spend;
export const getMaxSpendPerPurchase = get_max_spend_per_purchase;
export const isAgentEnabled = is_agent_enabled;

/** Reads all three flags in one environment call at request time. */
export async function get_gate_flags(): Promise<GateFlags> {
  const flags = await getEnvironmentFlags();
  if (!flags) {
    return {
      gate_mode: DEFAULT_GATE_MODE as "enforce",
      max_spend_per_purchase: DEFAULT_MAX_SPEND,
      agent_enabled: DEFAULT_AGENT_ENABLED,
    };
  }
  try {
    const rawMode = flags.getFeatureValue("gate_mode");
    const gate_mode: "enforce" | "observe" =
      typeof rawMode === "string" && rawMode.trim().toLowerCase() === "observe" ? "observe" : "enforce";

    const rawSpend =
      flags.getFeatureValue("max_spend_per_purchase") ??
      flags.getFeatureValue("max_spend") ??
      flags.getFeatureValue("spend_limit");
    let max_spend = DEFAULT_MAX_SPEND;
    if (typeof rawSpend === "number" && Number.isFinite(rawSpend)) {
      max_spend = rawSpend;
    } else if (typeof rawSpend === "string") {
      const parsed = Number(rawSpend);
      if (Number.isFinite(parsed)) max_spend = parsed;
    }

    const agent_enabled = Boolean(
      flags.isFeatureEnabled("agent_enabled") || flags.isFeatureEnabled("is_agent_enabled")
    );

    return {
      gate_mode,
      max_spend_per_purchase: max_spend,
      agent_enabled,
    };
  } catch {
    return {
      gate_mode: DEFAULT_GATE_MODE as "enforce",
      max_spend_per_purchase: DEFAULT_MAX_SPEND,
      agent_enabled: DEFAULT_AGENT_ENABLED,
    };
  }
}
