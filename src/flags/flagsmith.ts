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

export type FlagsmithClient = {
  kind: "flagsmith" | "fake";
  environments(): string[];
  listFlags(environment: string): Promise<FlagState[]>;
  /** Sets the environment default for one flag and returns the state Flagsmith reports back. */
  setFlag(environment: string, feature: string, change: { enabled: boolean; value?: FlagValue; description?: string }): Promise<FlagState>;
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

export function createFlagsmithRestClient(opts: { apiKey: string; projectId: string; environments: Record<string, string>; apiUrl?: string; fetch?: typeof fetch }): FlagsmithClient {
  const base = (opts.apiUrl ?? "https://api.flagsmith.com/api/v1").replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Api-Key ${opts.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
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

  return {
    kind: "flagsmith",
    environments: () => Object.keys(opts.environments),
    async listFlags(environment) {
      const { features, defaults } = await load(environment);
      return features
        .filter((f) => defaults.has(f.id))
        .map((f) => {
          const s = defaults.get(f.id)!;
          return { feature: f.name, description: f.description ?? null, enabled: s.enabled, value: asValue(s.feature_state_value) };
        })
        .sort((a, b) => a.feature.localeCompare(b.feature));
    },
    async setFlag(environment, feature, change) {
      const { key, features, defaults } = await load(environment);
      const f = features.find((x) => x.name === feature);
      const state = f && defaults.get(f.id);
      if (!f || !state) throw new FlagsmithError(`Flag "${feature}" does not exist in ${environment}.`);
      const env = (await call("GET", `/environments/${key}/`)) as { id: number; use_v2_feature_versioning?: boolean };
      if (env.use_v2_feature_versioning) {
        // Feature versioning v2: a change is a new version of the feature's environment state, published at once.
        // (A direct PATCH on the feature state is refused with 400 in these environments.)
        const value = change.value !== undefined ? change.value : asValue(state.feature_state_value);
        await call("POST", `/environments/${env.id}/features/${f.id}/versions/`, {
          publish_immediately: true,
          ...(change.description && { description: change.description.slice(0, 500) }),
          feature_states_to_update: [{ feature_segment: null, enabled: change.enabled, feature_state_value: { type: "unicode", string_value: value } }],
        });
        const live = (await load(environment)).defaults.get(f.id);
        return { feature, description: f.description ?? null, enabled: live?.enabled ?? change.enabled, value: live ? asValue(live.feature_state_value) : value };
      }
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
  };
}

const SEED: Omit<FlagState, "enabled">[] = [
  { feature: "new_checkout", description: "The redesigned one-page checkout", value: null },
  { feature: "pricing_banner", description: "Banner text on the pricing page", value: "Launch week: 20% off" },
  { feature: "dark_mode", description: "Dark theme toggle in settings", value: null },
  { feature: "kill_switch_payments", description: "Turns all payments off. Incident use only", value: null },
];

/** An in-memory Flagsmith with two environments, for tests and for running the demo without an account. */
export function createFakeFlagsmith(environments = ["development", "production"]): FlagsmithClient {
  const store = new Map<string, Map<string, FlagState>>();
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
      return { ...next };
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
