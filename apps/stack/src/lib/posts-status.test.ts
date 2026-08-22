import { describe, it, expect } from "vitest";
import { resolvePostTargetStatus } from "@/lib/posts";

describe("resolvePostTargetStatus", () => {
  it("non-publish actions are always a draft, regardless of rights", () => {
    expect(resolvePostTargetStatus("draft", true)).toBe("DRAFT");
    expect(resolvePostTargetStatus("draft", false)).toBe("DRAFT");
    expect(resolvePostTargetStatus("", true)).toBe("DRAFT");
  });
  it("publish + the right to publish directly → PUBLISHED", () => {
    expect(resolvePostTargetStatus("publish", true)).toBe("PUBLISHED");
  });
  it("publish without that right (an author) → PENDING_REVIEW", () => {
    expect(resolvePostTargetStatus("publish", false)).toBe("PENDING_REVIEW");
  });
});
