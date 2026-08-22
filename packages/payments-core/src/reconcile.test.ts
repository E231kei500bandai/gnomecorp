import { describe, it, expect } from "vitest";
import { buildReconcileReport } from "./reconcile";

const AT = "2026-07-05T00:00:00.000Z";
const CLAIM_TYPES = ["USER", "FEE", "OPERATING", "UNATTRIBUTED", "PUBLICATION"];

describe("buildReconcileReport", () => {
  it("balances: firm == claims + inFlight -> drift 0.00, ok", () => {
    const r = buildReconcileReport({
      realFirmBalance: "1000.00",
      claimsByType: [
        { type: "USER", balance: "700.00" },
        { type: "OPERATING", balance: "250.00" },
        { type: "EXTERNAL", balance: "-1000.00" }, // excluded from claims
      ],
      inFlightTotal: "50.00",
      claimTypes: CLAIM_TYPES,
      checkedAt: AT,
    });
    expect(r.internalClaims).toBe("950.00");
    expect(r.inFlightWithdrawals).toBe("50.00");
    expect(r.expected).toBe("1000.00");
    expect(r.drift).toBe("0.00");
    expect(r.ok).toBe(true);
    expect(r.byType.EXTERNAL).toBe("-1000.00"); // reported but not counted
  });

  it("flags a shortfall (firm < expected) as negative drift, not ok", () => {
    const r = buildReconcileReport({
      realFirmBalance: "999.00",
      claimsByType: [{ type: "USER", balance: "1000.00" }],
      inFlightTotal: "0.00",
      claimTypes: CLAIM_TYPES,
      checkedAt: AT,
    });
    expect(r.drift).toBe("-1.00");
    expect(r.ok).toBe(false);
  });

  it("excludes non-claim account types from internalClaims", () => {
    const r = buildReconcileReport({
      realFirmBalance: "100.00",
      claimsByType: [
        { type: "USER", balance: "100.00" },
        { type: "SOMETHING_ELSE", balance: "500.00" }, // not in claimTypes
      ],
      inFlightTotal: "0.00",
      claimTypes: CLAIM_TYPES,
      checkedAt: AT,
    });
    expect(r.internalClaims).toBe("100.00");
    expect(r.drift).toBe("0.00");
    expect(r.ok).toBe(true);
  });

  it("treats sub-tenth-of-a-cent noise as ok, real cents as drift", () => {
    expect(
      buildReconcileReport({ realFirmBalance: "100.0009", claimsByType: [{ type: "USER", balance: "100.00" }], inFlightTotal: "0", claimTypes: CLAIM_TYPES, checkedAt: AT }).ok,
    ).toBe(true);
    expect(
      buildReconcileReport({ realFirmBalance: "100.01", claimsByType: [{ type: "USER", balance: "100.00" }], inFlightTotal: "0", claimTypes: CLAIM_TYPES, checkedAt: AT }).ok,
    ).toBe(false);
  });
});
