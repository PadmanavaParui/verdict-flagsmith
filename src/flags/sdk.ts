/**
 * Flagsmith's server-side SDK, for flags that change what Verdict itself shows.
 * (Agents' flag changes go through the flag gate and the Admin API in flagsmith.ts; this file only reads.)
 *
 * FLAGSMITH_ENVIRONMENT_KEY is the environment's SDK key. Without it, or if Flagsmith cannot be reached,
 * every flag reads as off, so the page never breaks because of a flag.
 */
import { DefaultFlag, Flagsmith } from "@flagsmith/nodejs";

const holder = globalThis as { __flagsmithSdk?: Flagsmith | null };

function client(): Flagsmith | null {
  if (holder.__flagsmithSdk !== undefined) return holder.__flagsmithSdk;
  const environmentKey = process.env.FLAGSMITH_ENVIRONMENT_KEY;
  holder.__flagsmithSdk = environmentKey
    ? new Flagsmith({
        environmentKey,
        ...(process.env.FLAGSMITH_SDK_API_URL && { apiUrl: process.env.FLAGSMITH_SDK_API_URL }),
        requestTimeoutSeconds: 3,
        defaultFlagHandler: () => new DefaultFlag(undefined, false),
      })
    : null;
  return holder.__flagsmithSdk;
}

export type FlagRead = { enabled: boolean; fromFlagsmith: boolean };

/** Reads one flag for the whole environment. fromFlagsmith is false when the default was used instead. */
export async function readFlag(feature: string): Promise<FlagRead> {
  const sdk = client();
  if (!sdk) return { enabled: false, fromFlagsmith: false };
  try {
    const flag = (await sdk.getEnvironmentFlags()).getFlag(feature);
    return { enabled: flag.enabled, fromFlagsmith: !flag.isDefault };
  } catch (err) {
    console.error(`Flagsmith: could not read ${feature}:`, err instanceof Error ? err.message : err);
    return { enabled: false, fromFlagsmith: false };
  }
}
