import { describe, expect, it } from "vitest";
import { approverAllowed } from "./approver";

describe("approverAllowed", () => {
  it("is open when no token is configured", () => {
    expect(approverAllowed(null, undefined)).toBe(true);
    expect(approverAllowed(null, "")).toBe(true);
  });
  it("requires the exact token when one is configured", () => {
    expect(approverAllowed(null, "s3cret")).toBe(false);
    expect(approverAllowed("wrong", "s3cret")).toBe(false);
    expect(approverAllowed("s3cret ", "s3cret")).toBe(false);
    expect(approverAllowed("s3cret", "s3cret")).toBe(true);
  });
});
