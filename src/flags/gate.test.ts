import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../db";
import { createLedger, type Ledger } from "../ledger/ledger";
import { createFakeFlagsmith, createFlagsmithRestClient, parseEnvironments, type FlagsmithClient } from "./flagsmith";
import { createFlagGate, FlagGateError, mapLimited } from "./gate";
import { decideFlagChange, DEFAULT_FLAG_POLICY, loadFlagPolicy } from "./policy";

const on = { enabled: true, value: null };
const off = { enabled: false, value: null };

describe("decideFlagChange", () => {
  const decide = (change: Parameters<typeof decideFlagChange>[0]["change"], current: { enabled: boolean; value: string | null } | null = off, autoChangesLastHour = 0) =>
    decideFlagChange({ policy: DEFAULT_FLAG_POLICY, change, current, autoChangesLastHour });

  it("allows an ordinary change in an AUTO environment", () => {
    expect(decide({ environment: "development", feature: "new_checkout", enabled: true })).toMatchObject({ decision: "ALLOW", rule: null });
  });
  it("blocks environments the policy does not list", () => {
    expect(decide({ environment: "qa", feature: "new_checkout", enabled: true })).toMatchObject({ decision: "BLOCK", rule: "ENVIRONMENT" });
  });
  it("blocks frozen flags everywhere, before anything else", () => {
    expect(decide({ environment: "production", feature: "kill_switch_payments", enabled: true })).toMatchObject({ decision: "BLOCK", rule: "FROZEN_FLAG" });
    expect(decide({ environment: "development", feature: "kill_switch_payments", enabled: true })).toMatchObject({ decision: "BLOCK", rule: "FROZEN_FLAG" });
  });
  it("blocks flags that do not exist: agents cannot create flags", () => {
    expect(decide({ environment: "development", feature: "brand_new", enabled: true }, null)).toMatchObject({ decision: "BLOCK", rule: "UNKNOWN_FLAG" });
  });
  it("blocks a change that changes nothing", () => {
    expect(decide({ environment: "development", feature: "new_checkout", enabled: true }, on)).toMatchObject({ decision: "BLOCK", rule: "NO_CHANGE" });
    expect(decide({ environment: "development", feature: "dark_mode", enabled: true, value: "x" }, on)).toMatchObject({ decision: "ALLOW" });
  });
  it("escalates every production change", () => {
    expect(decide({ environment: "production", feature: "new_checkout", enabled: true })).toMatchObject({ decision: "ESCALATE", rule: "ENVIRONMENT_APPROVAL" });
  });
  it("escalates protected flags even in an AUTO environment", () => {
    expect(decide({ environment: "development", feature: "pricing_banner", enabled: true })).toMatchObject({ decision: "ESCALATE", rule: "PROTECTED_FLAG" });
  });
  it("escalates once the hourly limit of unattended changes is used", () => {
    expect(decide({ environment: "development", feature: "new_checkout", enabled: true }, off, 5)).toMatchObject({ decision: "ESCALATE", rule: "RATE_LIMIT" });
  });
  it("escalates over a recent change a person made outside Verdict, but not over Verdict's own or an old one", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const d = (lastChange: { at: string; byVerdict: boolean; note: null }) =>
      decideFlagChange({ policy: DEFAULT_FLAG_POLICY, change: { environment: "development", feature: "dark_mode", enabled: true }, current: off, autoChangesLastHour: 0, lastChange, now });
    expect(d({ at: "2026-11-29T11:00:00Z", byVerdict: false, note: null })).toMatchObject({ decision: "ESCALATE", rule: "RECENT_MANUAL_CHANGE" });
    expect(d({ at: "2026-11-29T11:00:00Z", byVerdict: true, note: null })).toMatchObject({ decision: "ALLOW" });
    expect(d({ at: "2026-11-27T11:00:00Z", byVerdict: false, note: null })).toMatchObject({ decision: "ALLOW" });
  });

  it("loads a policy from JSON and rejects a malformed one", () => {
    expect(loadFlagPolicy(undefined)).toBe(DEFAULT_FLAG_POLICY);
    expect(loadFlagPolicy(JSON.stringify({ ...DEFAULT_FLAG_POLICY, max_auto_changes_per_hour: 1 })).max_auto_changes_per_hour).toBe(1);
    const { manual_change_hold_hours: _omit, ...older } = DEFAULT_FLAG_POLICY;
    void _omit;
    expect(loadFlagPolicy(JSON.stringify(older)).manual_change_hold_hours).toBe(24); // older policy files keep working
    expect(() => loadFlagPolicy(JSON.stringify({ environments: { production: "YOLO" } }))).toThrow();
  });
});

describe("flag gate", () => {
  let db: Db;
  let ledger: Ledger;
  let flagsmith: ReturnType<typeof createFakeFlagsmith>;
  let gate: ReturnType<typeof createFlagGate>;
  const types = () => ledger.export().entries.map((e) => e.type);

  beforeEach(() => {
    db = openDb(":memory:");
    ledger = createLedger(db);
    flagsmith = createFakeFlagsmith();
    gate = createFlagGate({ db, ledger, flagsmith, policy: DEFAULT_FLAG_POLICY });
  });

  it("applies an allowed change to Flagsmith and records every step", async () => {
    const r = await gate.propose({ environment: "Development", feature: "dark_mode", enabled: false, reason: "test", source: "mcp" });
    expect(r.change).toMatchObject({ status: "APPLIED", decision: "ALLOW", environment: "development", before: { enabled: true } });
    expect((await flagsmith.listFlags("development")).find((f) => f.feature === "dark_mode")?.enabled).toBe(false);
    expect(types()).toEqual(["FLAG_PROPOSED", "FLAG_DECISION", "FLAG_APPLIED"]);
    expect(ledger.verifyChain().ok).toBe(true);
  });

  it("blocks an environment the policy allows but Flagsmith is not connected for, and says so", async () => {
    const r = await gate.propose({ environment: "staging", feature: "new_checkout", enabled: true, reason: "x", source: "mcp" });
    expect(r.change).toMatchObject({ status: "BLOCKED", rule: "ENVIRONMENT" });
    expect(r.message).toMatch(/not connected/);
    expect(Object.keys(gate.effectivePolicy().environments)).toEqual(["development", "production"]);
  });

  it("holds a change over a flag a person just set in Flagsmith, then lets Verdict's own changes through", async () => {
    flagsmith.changeOutsideVerdict("development", "dark_mode", false);
    const r = await gate.propose({ environment: "development", feature: "dark_mode", enabled: true, reason: "x", source: "mcp" });
    expect(r.change).toMatchObject({ status: "AWAITING_APPROVAL", rule: "RECENT_MANUAL_CHANGE" });
    expect(ledger.export().entries[0].payload.last_change).toMatchObject({ byVerdict: false });
    await gate.approve(r.change.id);
    expect((await flagsmith.lastChange("development", "dark_mode"))?.byVerdict).toBe(true);
    expect((await gate.propose({ environment: "development", feature: "dark_mode", enabled: false, reason: "y", source: "mcp" })).change.status).toBe("APPLIED");
  });

  it("checks history fresh for every proposal, never from a cache", async () => {
    const asked: (boolean | undefined)[] = [];
    const spy: FlagsmithClient = { ...flagsmith, lastChange: (e, f, o) => (asked.push(o?.fresh), flagsmith.lastChange(e, f, o)) };
    gate = createFlagGate({ db, ledger, flagsmith: spy, policy: DEFAULT_FLAG_POLICY });
    await gate.propose({ environment: "development", feature: "dark_mode", enabled: false, reason: "x", source: "mcp" });
    expect(asked).toEqual([true]);
  });

  it("an allowed change is never shown as waiting for approval, even mid-write", async () => {
    let seen: string | undefined;
    const slow: FlagsmithClient = { ...flagsmith, setFlag: async (env, f, c) => ((seen = gate.list()[0]?.status), flagsmith.setFlag(env, f, c)) };
    gate = createFlagGate({ db, ledger, flagsmith: slow, policy: DEFAULT_FLAG_POLICY });
    await gate.propose({ environment: "development", feature: "dark_mode", enabled: false, reason: "x", source: "mcp" });
    expect(seen).toBe("APPLYING");
  });

  it("never touches Flagsmith for a blocked change", async () => {
    const r = await gate.propose({ environment: "production", feature: "kill_switch_payments", enabled: true, reason: "agent says so", source: "mcp" });
    expect(r.change.status).toBe("BLOCKED");
    expect((await flagsmith.listFlags("production")).find((f) => f.feature === "kill_switch_payments")?.enabled).toBe(false);
    expect(types()).toEqual(["FLAG_PROPOSED", "FLAG_DECISION"]);
  });

  it("holds a production change until a person approves it", async () => {
    const r = await gate.propose({ environment: "production", feature: "new_checkout", enabled: true, reason: "ship it", source: "mcp" });
    expect(r.change.status).toBe("AWAITING_APPROVAL");
    expect((await flagsmith.listFlags("production")).find((f) => f.feature === "new_checkout")?.enabled).toBe(false);
    const approved = await gate.approve(r.change.id);
    expect(approved.change.status).toBe("APPLIED");
    expect((await flagsmith.listFlags("production")).find((f) => f.feature === "new_checkout")?.enabled).toBe(true);
    expect(types()).toEqual(["FLAG_PROPOSED", "FLAG_DECISION", "FLAG_APPROVED", "FLAG_APPLIED"]);
    await expect(gate.approve(r.change.id)).rejects.toBeInstanceOf(FlagGateError);
  });

  it("a rejected change is never applied", async () => {
    const r = await gate.propose({ environment: "production", feature: "new_checkout", enabled: true, reason: "ship it", source: "mcp" });
    expect(gate.reject(r.change.id).status).toBe("REJECTED");
    await expect(gate.approve(r.change.id)).rejects.toThrow(/REJECTED/);
    expect((await flagsmith.listFlags("production")).find((f) => f.feature === "new_checkout")?.enabled).toBe(false);
  });

  it("escalates after the hourly limit of unattended changes", async () => {
    const policy = { ...DEFAULT_FLAG_POLICY, max_auto_changes_per_hour: 1 };
    gate = createFlagGate({ db, ledger, flagsmith, policy });
    expect((await gate.propose({ environment: "development", feature: "dark_mode", enabled: false, reason: "1", source: "mcp" })).change.status).toBe("APPLIED");
    expect((await gate.propose({ environment: "development", feature: "new_checkout", enabled: false, reason: "2", source: "mcp" })).change).toMatchObject({ status: "AWAITING_APPROVAL", rule: "RATE_LIMIT" });
  });

  it("tells Flagsmith why: the reason and the approver go into the change's description", async () => {
    const seen: (string | undefined)[] = [];
    const spy: FlagsmithClient = { ...flagsmith, setFlag: (env, f, c) => (seen.push(c.description), flagsmith.setFlag(env, f, c)) };
    gate = createFlagGate({ db, ledger, flagsmith: spy, policy: DEFAULT_FLAG_POLICY });
    await gate.propose({ environment: "development", feature: "dark_mode", enabled: false, reason: "bug 42", source: "mcp" });
    const held = await gate.propose({ environment: "production", feature: "new_checkout", enabled: true, reason: "ship it", source: "mcp" });
    await gate.approve(held.change.id, "ana");
    expect(seen[0]).toMatch(/bug 42 \(allowed by policy, proposed via mcp\)$/);
    expect(seen[1]).toMatch(/ship it \(approved by ana\)$/);
  });

  it("a person can undo an applied change, which restores the state before it", async () => {
    const held = await gate.propose({ environment: "production", feature: "new_checkout", enabled: true, reason: "ship it", source: "mcp" });
    await gate.approve(held.change.id);
    const undo = await gate.revert(held.change.id);
    expect(undo.change).toMatchObject({ status: "APPLIED", enabled: false, rule: "PERSON", source: "web-app user" });
    expect(gate.get(held.change.id)?.status).toBe("REVERTED");
    expect((await flagsmith.listFlags("production")).find((f) => f.feature === "new_checkout")?.enabled).toBe(false);
    expect(types().slice(-3)).toEqual(["FLAG_PROPOSED", "FLAG_APPROVED", "FLAG_APPLIED"]);
    await expect(gate.revert(held.change.id)).rejects.toThrow(/REVERTED/);
    const blocked = await gate.propose({ environment: "qa", feature: "x", enabled: true, reason: "x", source: "mcp" });
    await expect(gate.revert(blocked.change.id)).rejects.toBeInstanceOf(FlagGateError);
    expect(ledger.verifyChain().ok).toBe(true);
  });

  it("records Flagsmith's refusal instead of claiming success", async () => {
    const failing: FlagsmithClient = { ...flagsmith, setFlag: async () => Promise.reject(new Error("403 forbidden")) };
    gate = createFlagGate({ db, ledger, flagsmith: failing, policy: DEFAULT_FLAG_POLICY });
    const r = await gate.propose({ environment: "development", feature: "dark_mode", enabled: false, reason: "x", source: "mcp" });
    expect(r.change).toMatchObject({ status: "FAILED", error: "403 forbidden" });
    expect(types().at(-1)).toBe("FLAG_FAILED");
  });
});

describe("mapLimited", () => {
  it("keeps order and never runs more than the limit at once", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimited([5, 1, 4, 2, 3], 2, async (n) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, n));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
  });
});

describe("Flagsmith REST client", () => {
  it("retries a rate-limited read once, but never a write", async () => {
    let gets = 0;
    let posts = 0;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      if (init.method === "POST") return (posts++, new Response("slow down", { status: 429 }));
      if (url.endsWith("/environments/ENVKEY/")) return new Response(JSON.stringify({ id: 99, use_v2_feature_versioning: true }));
      if (url.includes("/features/?")) return ++gets === 1 ? new Response("slow down", { status: 429 }) : new Response(JSON.stringify({ results: [{ id: 7, name: "x" }] }));
      if (url.endsWith("/flags/")) return new Response(JSON.stringify([{ feature: { id: 7, name: "x" }, enabled: false, feature_state_value: null }]));
      return new Response(JSON.stringify({ results: [] }));
    }) as unknown as typeof fetch;
    const client = createFlagsmithRestClient({ apiKey: "k", projectId: "12", environments: { development: "ENVKEY" }, fetch: fakeFetch });
    await expect(client.setFlag("development", "x", { enabled: true })).rejects.toThrow(/429/);
    expect(gets).toBe(2);
    expect(posts).toBe(1);
  });

  it("reads environment defaults and PATCHes the feature state with the Api-Key header", async () => {
    const calls: { method: string; url: string; auth: string | null; body?: string }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method!, url, auth: new Headers(init.headers).get("Authorization"), body: init.body as string | undefined });
      const reply = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.includes("/features/")) return reply({ results: [{ id: 7, name: "new_checkout", description: "d" }] });
      if (url === "https://edge.api.flagsmith.com/api/v1/flags/") return reply([{ feature: { id: 7, name: "new_checkout" }, enabled: false, feature_state_value: null }]);
      if (init.method === "PATCH") return reply({ id: 70, feature: 7, enabled: true, feature_state_value: null });
      if (url.endsWith("/environments/ENVKEY/")) return reply({ id: 99, use_v2_feature_versioning: false });
      return reply({ results: [{ id: 70, feature: 7, enabled: false, feature_state_value: null, identity: null, feature_segment: null }, { id: 71, feature: 7, enabled: true, feature_state_value: null, identity: 5 }] });
    }) as unknown as typeof fetch;
    const client = createFlagsmithRestClient({ apiKey: "k", projectId: "12", environments: parseEnvironments("Production=ENVKEY"), fetch: fakeFetch });
    expect(await client.listFlags("production")).toEqual([{ feature: "new_checkout", description: "d", enabled: false, value: null }]);
    expect(await client.setFlag("production", "new_checkout", { enabled: true })).toMatchObject({ enabled: true });
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("https://api.flagsmith.com/api/v1/environments/ENVKEY/featurestates/70/");
    expect(patch.auth).toBe("Api-Key k");
    expect(JSON.parse(patch.body!)).toEqual({ enabled: true });
  });

  it("reads the latest live version from Flagsmith's history and tells Verdict's changes from a person's", async () => {
    let calls = 0;
    const fakeFetch = (async (url: string) => {
      calls++;
      const reply = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.includes("/features/?")) return reply({ results: [{ id: 7, name: "dark_mode" }] });
      if (url.endsWith("/environments/ENVKEY-H/")) return reply({ id: 99, use_v2_feature_versioning: true });
      if (url.endsWith("/environments/99/features/7/versions/"))
        return reply({ results: [
          { is_live: true, live_from: "2026-11-29T10:00:00Z", description: "Verdict fc_1: older" },
          { is_live: true, live_from: "2026-11-29T11:00:00Z", description: null },
          { is_live: false, live_from: null, description: "draft" },
        ] });
      return reply({ results: [] });
    }) as unknown as typeof fetch;
    const client = createFlagsmithRestClient({ apiKey: "k", projectId: "12", environments: { development: "ENVKEY-H" }, fetch: fakeFetch });
    expect(await client.lastChange("development", "dark_mode")).toEqual({ at: "2026-11-29T11:00:00Z", byVerdict: false, note: null });
    expect(await client.lastChange("development", "nope")).toBeNull();
    // A cached answer is reused, unless the caller needs a fresh one.
    const before = calls;
    await client.lastChange("development", "dark_mode");
    expect(calls).toBe(before);
    await client.lastChange("development", "dark_mode", { fresh: true });
    expect(calls).toBeGreaterThan(before);
  });

  it("publishes a new feature version in environments that use feature versioning v2", async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    let live = { id: 70, feature: 7, enabled: false, feature_state_value: "old", identity: null, feature_segment: null };
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method!, url, body: init.body as string | undefined });
      const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.includes("/features/?")) return reply({ results: [{ id: 7, name: "pricing_banner", description: null }] });
      if (url.endsWith("/environments/ENVKEY/")) return reply({ id: 99, use_v2_feature_versioning: true });
      if (url.endsWith("/flags/")) return reply([{ feature: { id: 7, name: "pricing_banner" }, enabled: live.enabled, feature_state_value: live.feature_state_value }]);
      if (init.method === "POST") {
        const fs = JSON.parse(init.body as string).feature_states_to_update[0];
        live = { ...live, id: 71, enabled: fs.enabled, feature_state_value: fs.feature_state_value.string_value };
        return reply({ uuid: "v", published: true }, 201);
      }
      return reply({ results: [live] });
    }) as unknown as typeof fetch;
    const client = createFlagsmithRestClient({ apiKey: "k", projectId: "12", environments: { production: "ENVKEY" }, fetch: fakeFetch });
    expect(await client.setFlag("production", "pricing_banner", { enabled: true, value: "new" })).toEqual({ feature: "pricing_banner", description: null, enabled: true, value: "new" });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("https://api.flagsmith.com/api/v1/environments/99/features/7/versions/");
    expect(JSON.parse(post.body!)).toMatchObject({ publish_immediately: true, feature_states_to_update: [{ feature_segment: null, enabled: true, feature_state_value: { type: "unicode", string_value: "new" } }] });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    // Turning a flag on without a value keeps its current value.
    await client.setFlag("production", "pricing_banner", { enabled: false });
    expect(JSON.parse(calls.filter((c) => c.method === "POST")[1].body!).feature_states_to_update[0].feature_state_value.string_value).toBe("new");
  });
});
