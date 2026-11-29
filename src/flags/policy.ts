/**
 * The flag policy: which flag changes an AI agent may make on its own, which need a person, and which never.
 * Plain code, no model. The agent cannot read or change the policy through any tool that writes.
 */
import { z } from "zod";
import type { LastChange } from "./flagsmith";

export type FlagDecision = "ALLOW" | "ESCALATE" | "BLOCK";

export const FlagPolicySchema = z.object({
  /** AUTO: applied at once. APPROVAL: a person approves every change. Environments not listed are blocked. */
  environments: z.record(z.string(), z.enum(["AUTO", "APPROVAL", "BLOCKED"])),
  /** Flags an agent may never touch, in any environment. A trailing * matches a prefix. */
  frozen_flags: z.array(z.string()),
  /** Flags where every change needs a person, even in an AUTO environment. */
  protected_flags: z.array(z.string()),
  /** After this many changes applied without a person in the last hour, the rest are escalated. */
  max_auto_changes_per_hour: z.number().int().min(0),
  /** If a person changed the flag outside Verdict (in Flagsmith itself) this recently, an agent may not quietly override it. */
  manual_change_hold_hours: z.number().min(0).default(24),
});
export type FlagPolicy = z.infer<typeof FlagPolicySchema>;

export const DEFAULT_FLAG_POLICY: FlagPolicy = {
  environments: { development: "AUTO", staging: "AUTO", production: "APPROVAL" },
  frozen_flags: ["kill_switch_*"],
  protected_flags: ["pricing_*"],
  max_auto_changes_per_hour: 5,
  manual_change_hold_hours: 24,
};

/** FLAG_POLICY_JSON overrides the default; a malformed value is an error, never a silent fallback. */
export function loadFlagPolicy(json: string | undefined = process.env.FLAG_POLICY_JSON): FlagPolicy {
  if (!json) return DEFAULT_FLAG_POLICY;
  return FlagPolicySchema.parse(JSON.parse(json));
}

export const matches = (patterns: string[], name: string) => patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : p === name));

export type ProposedChange = { environment: string; feature: string; enabled: boolean; value?: string | null };

export type DecisionInput = {
  policy: FlagPolicy;
  change: ProposedChange;
  /** The flag's current state in that environment, or null when the flag does not exist there. */
  current: { enabled: boolean; value: string | null } | null;
  autoChangesLastHour: number;
  /** The flag's latest change according to Flagsmith's version history, if known. */
  lastChange?: LastChange | null;
  now?: Date;
};

export type DecisionResult = { decision: FlagDecision; rule: string | null; reason: string };

/** The rules, in order. The first one that does not pass decides. */
export function decideFlagChange({ policy, change, current, autoChangesLastHour, lastChange, now = new Date() }: DecisionInput): DecisionResult {
  const envRule = policy.environments[change.environment];
  if (!envRule || envRule === "BLOCKED") return { decision: "BLOCK", rule: "ENVIRONMENT", reason: `Agents may not change flags in "${change.environment}".` };
  if (matches(policy.frozen_flags, change.feature)) return { decision: "BLOCK", rule: "FROZEN_FLAG", reason: `"${change.feature}" is frozen: only a person may change it, in Flagsmith itself.` };
  if (!current) return { decision: "BLOCK", rule: "UNKNOWN_FLAG", reason: `"${change.feature}" does not exist in ${change.environment}. Agents may not create flags.` };
  const valueChanges = change.value !== undefined && change.value !== current.value;
  if (current.enabled === change.enabled && !valueChanges) return { decision: "BLOCK", rule: "NO_CHANGE", reason: `"${change.feature}" is already in that state in ${change.environment}.` };
  if (lastChange && !lastChange.byVerdict && now.getTime() - Date.parse(lastChange.at) < policy.manual_change_hold_hours * 3600_000) {
    return { decision: "ESCALATE", rule: "RECENT_MANUAL_CHANGE", reason: `A person changed "${change.feature}" in ${change.environment} directly in Flagsmith at ${lastChange.at.slice(0, 16).replace("T", " ")} UTC. An agent may not override that without a person agreeing.` };
  }
  if (envRule === "APPROVAL") return { decision: "ESCALATE", rule: "ENVIRONMENT_APPROVAL", reason: `Every change in ${change.environment} needs a person.` };
  if (matches(policy.protected_flags, change.feature)) return { decision: "ESCALATE", rule: "PROTECTED_FLAG", reason: `"${change.feature}" is protected: a person approves every change.` };
  if (autoChangesLastHour >= policy.max_auto_changes_per_hour) return { decision: "ESCALATE", rule: "RATE_LIMIT", reason: `${autoChangesLastHour} changes were already applied without a person in the last hour.` };
  return { decision: "ALLOW", rule: null, reason: "Inside the policy." };
}
