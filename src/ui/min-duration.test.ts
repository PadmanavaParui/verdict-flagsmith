import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIN_LOADING_MS, atLeast } from "./min-duration";

describe("atLeast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("holds a fast result until the minimum has passed", async () => {
    let done = false;
    const p = atLeast(Promise.resolve("ok")).then((v) => ((done = true), v));
    await vi.advanceTimersByTimeAsync(MIN_LOADING_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe("ok");
  });

  it("adds nothing to a slow result", async () => {
    const slow = new Promise((r) => setTimeout(() => r("slow"), 1000));
    let done = false;
    const p = atLeast(slow).then((v) => ((done = true), v));
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe("slow");
  });

  it("passes errors through, also after the minimum", async () => {
    const p = atLeast(Promise.reject(new Error("nope")));
    const check = expect(p).rejects.toThrow("nope");
    await vi.advanceTimersByTimeAsync(MIN_LOADING_MS);
    await check;
  });
});
