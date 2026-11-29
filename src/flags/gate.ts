/**
 * The flag gate: every flag change an agent proposes goes through here, and only here does Verdict write to
 * Flagsmith. Each step is appended to the hash-chained ledger: proposed, decided, approved or rejected by a
 * person, applied or refused by Flagsmith.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../db";
import type { Ledger } from "../ledger/ledger";
import type { FlagsmithClient, FlagState, LastChange } from "./flagsmith";
import { decideFlagChange, type FlagDecision, type FlagPolicy, type ProposedChange } from "./policy";

export type FlagChangeStatus = "BLOCKED" | "AWAITING_APPROVAL" | "APPLYING" | "APPLIED" | "FAILED" | "REJECTED" | "REVERTED";

export type FlagChange = {
  id: string;
  environment: string;
  feature: string;
  enabled: boolean;
  value: string | null;
  reason: string;
  source: string;
  decision: FlagDecision;
  rule: string | null;
  status: FlagChangeStatus;
  before: { enabled: boolean; value: string | null } | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type ProposeInput = ProposedChange & { reason: string; source: string };
export type ProposeResult = { change: FlagChange; message: string; after?: FlagState };

type Row = Omit<FlagChange, "enabled" | "before"> & { enabled: number; before_json: string | null };

export class FlagGateError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "NOT_WAITING" | "NOT_REVERTIBLE",
    message: string,
  ) {
    super(message);
  }
}

const toChange = ({ before_json, enabled, ...r }: Row): FlagChange => ({ ...r, enabled: enabled === 1, before: before_json ? JSON.parse(before_json) : null });

export type FlagGate = ReturnType<typeof createFlagGate>;

/** Like Promise.all over items, with at most `limit` running at once (Flagsmith rate-limits bursts of calls). */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export function createFlagGate(deps: { db: Db; ledger: Ledger; flagsmith: FlagsmithClient; policy: FlagPolicy; now?: () => Date }) {
  const { db, ledger, flagsmith, policy } = deps;
  const now = deps.now ?? (() => new Date());

  const get = (id: string) => {
    const row = db.prepare("SELECT * FROM flag_changes WHERE id = ?").get(id) as Row | undefined;
    return row ? toChange(row) : null;
  };
  const setStatus = (id: string, status: FlagChangeStatus, error: string | null = null) =>
    db.prepare("UPDATE flag_changes SET status = ?, error = ?, updated_at = ? WHERE id = ?").run(status, error, now().toISOString(), id);

  const base = (c: Pick<FlagChange, "environment" | "feature" | "enabled" | "value">) => ({ environment: c.environment, feature: c.feature, enabled: c.enabled, value: c.value });

  async function apply(change: FlagChange, approvedBy: string | null = null): Promise<ProposeResult> {
    // The reason and who allowed it go into Flagsmith's own version history too, not only into Verdict's ledger.
    const description = `Verdict ${change.id}: ${change.reason} (${approvedBy ? `approved by ${approvedBy}` : `allowed by policy, proposed via ${change.source}`})`;
    try {
      const after = await flagsmith.setFlag(change.environment, change.feature, { enabled: change.enabled, ...(change.value !== null && { value: change.value }), description });
      ledger.append({ type: "FLAG_APPLIED", intent_id: change.id, payload: { ...base(change), enabled: after.enabled, value: after.value, before: change.before } });
      setStatus(change.id, "APPLIED");
      return { change: get(change.id)!, after, message: `Applied: Flagsmith now has ${change.feature} ${after.enabled ? "on" : "off"} in ${change.environment}.` };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      ledger.append({ type: "FLAG_FAILED", intent_id: change.id, payload: { ...base(change), error } });
      setStatus(change.id, "FAILED", error);
      return { change: get(change.id)!, message: `Flagsmith refused the change: ${error}` };
    }
  }

  function autoChangesLastHour(): number {
    const since = new Date(now().getTime() - 3600_000).toISOString();
    const row = db.prepare("SELECT COUNT(*) AS n FROM flag_changes WHERE decision = 'ALLOW' AND rule IS NULL AND status IN ('APPLIED', 'REVERTED') AND created_at >= ?").get(since) as { n: number };
    return row.n;
  }

  async function propose(input: ProposeInput): Promise<ProposeResult> {
    const environment = input.environment.trim().toLowerCase();
    const change: ProposedChange = { environment, feature: input.feature.trim(), enabled: input.enabled, ...(input.value !== undefined && { value: input.value }) };

    // Read the flag's state only for an environment Verdict knows; an unknown one is blocked by the policy.
    let current: { enabled: boolean; value: string | null } | null = null;
    let readError: string | null = null;
    let lastChange: LastChange | null = null;
    if (flagsmith.environments().includes(environment)) {
      try {
        const flag = (await flagsmith.listFlags(environment)).find((f) => f.feature === change.feature);
        current = flag ? { enabled: flag.enabled, value: flag.value } : null;
      } catch (err) {
        readError = err instanceof Error ? err.message : String(err);
      }
      // Flagsmith's own history says whether a person changed this flag outside Verdict. If it cannot be read,
      // the other rules still apply.
      // Always a fresh read: a cached answer could miss a change a person made seconds ago.
      if (current) lastChange = await flagsmith.lastChange(environment, change.feature, { fresh: true }).catch(() => null);
    }

    const id = `fc_${randomUUID()}`;
    const ts = now().toISOString();
    const value = change.value ?? null;
    ledger.append({ type: "FLAG_PROPOSED", intent_id: id, payload: { ...change, value, reason: input.reason, source: input.source, before: current, ...(lastChange && { last_change: lastChange }) } });

    const connected = flagsmith.environments().includes(environment);
    const result = !connected
      ? { decision: "BLOCK" as const, rule: "ENVIRONMENT", reason: `"${environment}" is not connected to Flagsmith in Verdict. Connected: ${flagsmith.environments().join(", ")}.` }
      : readError
      ? { decision: "BLOCK" as const, rule: "FLAGSMITH_UNREACHABLE", reason: `Could not read the flag from Flagsmith: ${readError}` }
      : decideFlagChange({ policy, change, current, autoChangesLastHour: autoChangesLastHour(), lastChange, now: now() });
    ledger.append({ type: "FLAG_DECISION", intent_id: id, payload: { environment, feature: change.feature, decision: result.decision, rule: result.rule, reason: result.reason } });

    const status: FlagChangeStatus = result.decision === "BLOCK" ? "BLOCKED" : result.decision === "ESCALATE" ? "AWAITING_APPROVAL" : "APPLIED";
    db.prepare(
      `INSERT INTO flag_changes (id, environment, feature, enabled, value, reason, source, decision, rule, status, before_json, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(id, environment, change.feature, change.enabled ? 1 : 0, value, input.reason, input.source, result.decision, result.rule, status === "APPLIED" ? "APPLYING" : status, current ? JSON.stringify(current) : null, ts, ts);

    if (result.decision === "BLOCK") return { change: get(id)!, message: `Blocked (${result.rule}): ${result.reason} Nothing was changed. Do not try to get around the gate.` };
    if (result.decision === "ESCALATE") return { change: get(id)!, message: `Escalated (${result.rule}): ${result.reason} Nothing has changed yet. Only a person can approve it, on the Flags page.` };
    return apply(get(id)!);
  }

  /** A person approved: the flag is re-read, so a change that is no longer needed is not applied twice. */
  async function approve(id: string, by = "web-app user"): Promise<ProposeResult> {
    const change = get(id);
    if (!change) throw new FlagGateError("NOT_FOUND", "No such flag change.");
    if (change.status !== "AWAITING_APPROVAL") throw new FlagGateError("NOT_WAITING", `This change is ${change.status}, not waiting for approval.`);
    ledger.append({ type: "FLAG_APPROVED", intent_id: id, payload: { ...base(change), by } });
    setStatus(id, "APPLYING");
    return apply(get(id)!, by);
  }

  /**
   * A person undoes an applied change: the flag goes back to the state recorded before it. This is a new change
   * of its own (proposed, approved and applied by the person, all in the ledger); the original is marked REVERTED.
   */
  async function revert(id: string, by = "web-app user"): Promise<ProposeResult> {
    const original = get(id);
    if (!original) throw new FlagGateError("NOT_FOUND", "No such flag change.");
    if (original.status !== "APPLIED" || !original.before) throw new FlagGateError("NOT_REVERTIBLE", `This change is ${original.status} and cannot be undone.`);
    const undoId = `fc_${randomUUID()}`;
    const ts = now().toISOString();
    const reason = `Undo of ${id} (${original.feature} back to ${original.before.enabled ? "on" : "off"})`;
    const undo = { environment: original.environment, feature: original.feature, enabled: original.before.enabled, value: original.before.value };
    ledger.append({ type: "FLAG_PROPOSED", intent_id: undoId, payload: { ...undo, reason, source: by, before: { enabled: original.enabled, value: original.value }, undoes: id } });
    ledger.append({ type: "FLAG_APPROVED", intent_id: undoId, payload: { ...undo, by } });
    db.prepare(
      `INSERT INTO flag_changes (id, environment, feature, enabled, value, reason, source, decision, rule, status, before_json, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ALLOW', 'PERSON', 'APPLYING', ?, NULL, ?, ?)`,
    ).run(undoId, undo.environment, undo.feature, undo.enabled ? 1 : 0, undo.value, reason, by, JSON.stringify({ enabled: original.enabled, value: original.value }), ts, ts);
    const result = await apply(get(undoId)!, by);
    if (result.change.status === "APPLIED") setStatus(id, "REVERTED");
    return result;
  }

  function reject(id: string, by = "web-app user"): FlagChange {
    const change = get(id);
    if (!change) throw new FlagGateError("NOT_FOUND", "No such flag change.");
    if (change.status !== "AWAITING_APPROVAL") throw new FlagGateError("NOT_WAITING", `This change is ${change.status}, not waiting for approval.`);
    ledger.append({ type: "FLAG_REJECTED", intent_id: id, payload: { ...base(change), by } });
    setStatus(id, "REJECTED");
    return get(id)!;
  }

  function list(limit = 50): FlagChange[] {
    return (db.prepare("SELECT * FROM flag_changes ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as Row[]).map(toChange);
  }

  /** The policy as it applies here: only environments that are connected to Flagsmith. */
  function effectivePolicy(): FlagPolicy {
    const envs = flagsmith.environments();
    return { ...policy, environments: Object.fromEntries(Object.entries(policy.environments).filter(([name]) => envs.includes(name))) };
  }

  /**
   * Every connected environment's flags in one read, for agents (fewer round trips, fewer model steps).
   * With history, each flag also says who last changed it according to Flagsmith (one more call per flag, so
   * the Flags page asks for it only now and then; the gate always checks it for the flag being changed).
   */
  async function snapshot({ history = false } = {}) {
    const environments = await Promise.all(
      flagsmith.environments().map(async (name) => {
        const flags = await flagsmith.listFlags(name);
        const withHistory = history ? await mapLimited(flags, 3, async (f) => ({ ...f, last_change: await flagsmith.lastChange(name, f.feature).catch(() => null) })) : flags;
        return { name, rule: policy.environments[name] ?? "BLOCKED", flags: withHistory };
      }),
    );
    return { policy: effectivePolicy(), environments };
  }

  return { propose, approve, reject, revert, list, get, policy, effectivePolicy, snapshot, flagsmith };
}
