/**
 * Loading indicators (the thinking orbs and skeletons) stay up for at least this long, even when the answer is
 * already there, so a fast response reads as a calm transition instead of a flicker.
 */
export const MIN_LOADING_MS = 400;

/** Resolves (or rejects) with `work`'s outcome, but never sooner than `ms` after it was called. */
export async function atLeast<T>(work: Promise<T>, ms: number = MIN_LOADING_MS): Promise<T> {
  const [outcome] = await Promise.allSettled([work, new Promise((resolve) => setTimeout(resolve, ms))]);
  if (outcome.status === "rejected") throw outcome.reason;
  return outcome.value as T;
}
