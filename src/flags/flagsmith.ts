/**
 * Flagsmith, through its Admin (management) REST API.
 *
 * Only this file talks to Flagsmith. The agent never gets the API key: it proposes a change, the flag gate
 * decides, and only then does the gate call setFlag here.
 *
 * Config (all server-side):
 *   FLAGSMITH_API_KEY       Organisation API key (Organisation Settings > API Access), sent as "Api-Key <key>"
 *   FLAGSMITH_PROJECT_ID    numeric project id (in the dashboard URL: /project/<id>/...)
 *   FLAGSMITH_ENVIRONMENTS  name=key pairs, e.g. "development=AbC123,production=XyZ789" (each environment's key)
 *   FLAGSMITH_API_URL       optional, default https://api.flagsmith.com/api/v1 (self-hosted: http://localhost:8000/api/v1)
 * With no API key the app uses an in-memory fake so the demo and the tests run without an account.
 */

export type FlagValue = string | null;

export type FlagState = { feature: string; description: string | null; enabled: boolean; value: FlagValue };

/** Who made a flag's current state: Verdict (its version description starts with VERDICT_TAG) or someone else. */
export type LastChange = { at: string; byVerdict: boolean; note: string | null };

/** Every Flagsmith version Verdict publishes has a description starting with this, so its changes can be told apart. */
export const VERDICT_TAG = "Verdict fc_";

export type FlagsmithClient = {
  kind: "flagsmith" | "fake";
  environments(): string[];
  listFlags(environment: string): Promise<FlagState[]>;
  /** Sets the environment default for one flag and returns the state Flagsmith reports back. */
  setFlag(environment: string, feature: string, change: { enabled: boolean; value?: FlagValue; description?: string }): Promise<FlagState>;
  /**
   * The latest published change to one flag's environment default, from Flagsmith's own version history, or null
   * when Flagsmith keeps no history for it (environments without feature versioning v2).
   */
  lastChange(environment: string, feature: string, opts?: { fresh?: boolean }): Promise<LastChange | null>;
};

export class FlagsmithError extends Error {}

type Feature = { id: number; name: string; description?: string | null };
type FeatureState = { id: number; feature: number | { id: number }; enabled: boolean; feature_state_value: unknown; identity?: unknown; feature_segment?: unknown };

const results = <T>(body: unknown): T[] => (Array.isArray(body) ? body : ((body as { results?: T[] })?.results ?? []));
const asValue = (v: unknown): FlagValue => (v === null || v === undefined || v === "" ? null : String(v));
const featureId = (fs: FeatureState) => (typeof fs.feature === "number" ? fs.feature : fs.feature.id);

export function parseEnvironments(spec: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (spec ?? "").split(",")) {
    const [name, key] = pair.split("=").map((s) => s.trim());
    if (name && key) out[name.toLowerCase()] = key;
  }
  return out;
}

/** Flag history reads, cached briefly: the Flags page refreshes every few seconds. Cleared when Verdict changes a flag. */
const HISTORY_TTL_MS = 20_000;
const historyCache = new Map<string, { t: number; value: LastChange | null }>();

export function createFlagsmithRestClient(opts: { apiKey: string; projectId: string; environments: Record<string, string>; apiUrl?: string; fetch?: typeof fetch }): FlagsmithClient {
  const base = (opts.apiUrl ?? "https://api.flagsmith.com/api/v1").replace(/\/+$/, "");
  // Reads go to the flags endpoint the SDKs use (Flagsmith Cloud's edge API, about 0.1 s); the Admin API's
  // feature-state listing takes several seconds. Self-hosted serves both from the same API URL.
  const edgeBase = opts.apiUrl ? base : "https://edge.api.flagsmith.com/api/v1";
  const doFetch = opts.fetch ?? fetch;

  type EdgeFlag = { feature: { id: number; name: string }; enabled: boolean; feature_state_value: unknown };
  async function edgeFlags(key: string): Promise<EdgeFlag[]> {
    const res = await doFetch(`${edgeBase}/flags/`, { headers: { "X-Environment-Key": key, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    if (!res.ok) throw new FlagsmithError(`Flagsmith GET /flags/ answered ${res.status}: ${text.slice(0, 300)}`);
    return results<EdgeFlag>(JSON.parse(text));
  }

  async function call(method: string, path: string, body?: unknown, attempt = 1): Promise<unknown> {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Api-Key ${opts.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    // Rate limited: reads are retried once after a short wait. Writes are not, so a change is never sent twice.
    if (res.status === 429 && method === "GET" && attempt === 1) {
      await new Promise((r) => setTimeout(r, 1000));
      return call(method, path, body, 2);
    }
    const text = await res.text();
    if (!res.ok) throw new FlagsmithError(`Flagsmith ${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  function envKey(environment: string): string {
    const key = opts.environments[environment];
    if (!key) throw new FlagsmithError(`Environment "${environment}" is not configured in FLAGSMITH_ENVIRONMENTS.`);
    return key;
  }

  async function load(environment: string) {
    const key = envKey(environment);
    const [features, states] = await Promise.all([
      call("GET", `/projects/${opts.projectId}/features/?page_size=999`).then((b) => results<Feature>(b)),
      call("GET", `/environments/${key}/featurestates/?page_size=999`).then((b) => results<FeatureState>(b)),
    ]);
    // Environment defaults only: identity overrides and segment overrides are out of scope.
    const defaults = new Map(states.filter((s) => !s.identity && !s.feature_segment).map((s) => [featureId(s), s]));
    return { key, features, defaults };
  }

  // One feature-list read per client (a client lives for one request), shared by every history read.
  let featuresMemo: Promise<Feature[]> | null = null;
  const projectFeatures = () => (featuresMemo ??= call("GET", `/projects/${opts.projectId}/features/?page_size=999`).then((b) => results<Feature>(b)));

  // One environment lookup per key per client, shared by concurrent callers.
  const envIds = new Map<string, Promise<{ id: number; v2: boolean }>>();
  function envInfo(key: string) {
    let info = envIds.get(key);
    if (!info) {
      info = (call("GET", `/environments/${key}/`) as Promise<{ id: number; use_v2_feature_versioning?: boolean }>).then((env) => ({ id: env.id, v2: Boolean(env.use_v2_feature_versioning) }));
      envIds.set(key, info);
    }
    return info;
  }

  return {
    kind: "flagsmith",
    environments: () => Object.keys(opts.environments),
    async listFlags(environment) {
      const [features, flags] = await Promise.all([projectFeatures(), edgeFlags(envKey(environment))]);
      const descriptions = new Map(features.map((f) => [f.id, f.description ?? null]));
      return flags
        .map((s) => ({ feature: s.feature.name, description: descriptions.get(s.feature.id) ?? null, enabled: s.enabled, value: asValue(s.feature_state_value) }))
        .sort((a, b) => a.feature.localeCompare(b.feature));
    },
    async setFlag(environment, feature, change) {
      const key = envKey(environment);
      historyCache.delete(`${key}/${feature}`);
      const env = await envInfo(key);
      if (env.v2) {
        // Feature versioning v2: a change is a new version of the feature's environment state, published at once.
        // (A direct PATCH on the feature state is refused with 400 in these environments.)
        const [features, flags] = await Promise.all([projectFeatures(), edgeFlags(key)]);
        const f = features.find((x) => x.name === feature);
        const current = f && flags.find((x) => x.feature.id === f.id);
        if (!f || !current) throw new FlagsmithError(`Flag "${feature}" does not exist in ${environment}.`);
        const value = change.value !== undefined ? change.value : asValue(current.feature_state_value);
        await call("POST", `/environments/${env.id}/features/${f.id}/versions/`, {
          publish_immediately: true,
          ...(change.description && { description: change.description.slice(0, 500) }),
          feature_states_to_update: [{ feature_segment: null, enabled: change.enabled, feature_state_value: { type: "unicode", string_value: value } }],
        });
        // Flagsmith answered 201 with the version published; this is the state it now serves.
        return { feature, description: f.description ?? null, enabled: change.enabled, value };
      }
      const { features, defaults } = await load(environment);
      const f = features.find((x) => x.name === feature);
      const state = f && defaults.get(f.id);
      if (!f || !state) throw new FlagsmithError(`Flag "${feature}" does not exist in ${environment}.`);
      const body: Record<string, unknown> = { enabled: change.enabled };
      if (change.value !== undefined) body.feature_state_value = change.value;
      const updated = (await call("PATCH", `/environments/${key}/featurestates/${state.id}/`, body)) as FeatureState | null;
      return {
        feature,
        description: f.description ?? null,
        enabled: updated?.enabled ?? change.enabled,
        value: updated ? asValue(updated.feature_state_value) : (change.value ?? asValue(state.feature_state_value)),
      };
    },
    async lastChange(environment, feature, readOpts) {
      const key = envKey(environment);
      const cacheKey = `${key}/${feature}`;
      const hit = historyCache.get(cacheKey);
      if (!readOpts?.fresh && hit && Date.now() - hit.t < HISTORY_TTL_MS) return hit.value;
      const value = await readLastChange(key, feature);
      historyCache.set(cacheKey, { t: Date.now(), value });
      return value;
    },
  };

  // Declared after the return above; function declarations are hoisted, so lastChange can call it.
  async function readLastChange(key: string, feature: string): Promise<LastChange | null> {
    const [env, features] = await Promise.all([envInfo(key), projectFeatures()]);
    const f = features.find((x) => x.name === feature);
    if (!env.v2 || !f) return null;
    const versions = results<{ is_live?: boolean; live_from?: string | null; description?: string | null }>(await call("GET", `/environments/${env.id}/features/${f.id}/versions/`));
    const latest = versions.filter((v) => v.is_live && v.live_from).sort((a, b) => b.live_from!.localeCompare(a.live_from!))[0];
    if (!latest) return null;
    return { at: latest.live_from!, byVerdict: (latest.description ?? "").startsWith(VERDICT_TAG), note: latest.description ?? null };
  }
}

const SEED: Omit<FlagState, "enabled">[] = [
  { feature: "new_checkout", description: "The redesigned one-page checkout", value: null },
  { feature: "pricing_banner", description: "Banner text on the pricing page", value: "Launch week: 20% off" },
  { feature: "dark_mode", description: "Dark theme toggle in settings", value: null },
  { feature: "kill_switch_payments", description: "Turns all payments off. Incident use only", value: null },
];

/** An in-memory Flagsmith with two environments, for tests and for running the demo without an account. */
export function createFakeFlagsmith(environments = ["development", "production"]): FlagsmithClient & { changeOutsideVerdict(environment: string, feature: string, enabled: boolean, at?: Date): void } {
  const store = new Map<string, Map<string, FlagState>>();
  const history = new Map<string, LastChange>();
  for (const env of environments) store.set(env, new Map(SEED.map((s) => [s.feature, { ...s, enabled: env !== "production" && s.feature !== "kill_switch_payments" }])));
  const envMap = (environment: string) => {
    const m = store.get(environment);
    if (!m) throw new FlagsmithError(`Environment "${environment}" is not configured.`);
    return m;
  };
  return {
    kind: "fake",
    environments: () => [...environments],
    async listFlags(environment) {
      return [...envMap(environment).values()].map((f) => ({ ...f })).sort((a, b) => a.feature.localeCompare(b.feature));
    },
    async setFlag(environment, feature, change) {
      const current = envMap(environment).get(feature);
      if (!current) throw new FlagsmithError(`Flag "${feature}" does not exist in ${environment}.`);
      const next = { ...current, enabled: change.enabled, value: change.value !== undefined ? change.value : current.value };
      envMap(environment).set(feature, next);
      history.set(`${environment}/${feature}`, { at: new Date().toISOString(), byVerdict: (change.description ?? "").startsWith(VERDICT_TAG), note: change.description ?? null });
      return { ...next };
    },
    async lastChange(environment, feature) {
      envMap(environment);
      return history.get(`${environment}/${feature}`) ?? null;
    },
    /** Test and demo helper: a person changes a flag directly in Flagsmith, bypassing Verdict. */
    changeOutsideVerdict(environment, feature, enabled, at = new Date()) {
      const current = envMap(environment).get(feature);
      if (!current) throw new FlagsmithError(`Flag "${feature}" does not exist in ${environment}.`);
      envMap(environment).set(feature, { ...current, enabled });
      history.set(`${environment}/${feature}`, { at: at.toISOString(), byVerdict: false, note: "changed in the Flagsmith dashboard" });
    },
  };
}

const holder = globalThis as { __fakeFlagsmith?: FlagsmithClient };

/** The real Flagsmith when FLAGSMITH_API_KEY is set, otherwise one shared in-memory fake. */
export function getFlagsmithClient(env: NodeJS.ProcessEnv = process.env): FlagsmithClient {
  if (!env.FLAGSMITH_API_KEY) return (holder.__fakeFlagsmith ??= createFakeFlagsmith());
  if (!env.FLAGSMITH_PROJECT_ID) throw new FlagsmithError("FLAGSMITH_PROJECT_ID must be set when FLAGSMITH_API_KEY is.");
  return createFlagsmithRestClient({
    apiKey: env.FLAGSMITH_API_KEY,
    projectId: env.FLAGSMITH_PROJECT_ID,
    environments: parseEnvironments(env.FLAGSMITH_ENVIRONMENTS),
    apiUrl: env.FLAGSMITH_API_URL || undefined,
  });
}
