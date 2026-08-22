import { describe, expect, it } from "vitest";
import { bucketPayableAt } from "./payouts";

describe("bucketPayableAt: partner buckets age from the END of their UTC day", () => {
  it("a 24h delay pays a bucket 24h after its day ends", () => {
    const at = bucketPayableAt("2026-07-01", 24);
    expect(at.toISOString()).toBe("2026-07-03T00:00:00.000Z");
  });

  it("delay 0 is payable the moment the day ends", () => {
    const at = bucketPayableAt("2026-07-01", 0);
    expect(at.toISOString()).toBe("2026-07-02T00:00:00.000Z");
  });

  it("keeps a true minimum window: the youngest impression waits at least the delay", () => {
    const delay = 24;
    const payable = bucketPayableAt("2026-07-01", delay).getTime();
    // The last possible accrual into the bucket is 23:59:59 on its day.
    const youngest = Date.parse("2026-07-01T23:59:59.999Z");
    expect(payable - youngest).toBeGreaterThanOrEqual(delay * 3_600_000);
  });

  it("does not move as new accruals land on later days (no reset-forever)", () => {
    const a = bucketPayableAt("2026-07-01", 24);
    const b = bucketPayableAt("2026-07-01", 24);
    expect(a.getTime()).toBe(b.getTime());
    expect(bucketPayableAt("2026-07-02", 24).getTime()).toBeGreaterThan(a.getTime());
  });
});
