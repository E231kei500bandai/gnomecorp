import { describe, it, expect } from "vitest";
import { can, canSeeAnyAdmin, readableAreas, landingArea, AREA_ORDER, type Area } from "@/lib/rbac";

describe("rbac matrix", () => {
  it("USER has no admin access at all", () => {
    expect(canSeeAnyAdmin("USER")).toBe(false);
    for (const a of AREA_ORDER) {
      expect(can("USER", a, "read")).toBe(false);
      expect(can("USER", a, "write")).toBe(false);
    }
  });

  it("MODERATOR can read+write reports ONLY", () => {
    expect(can("MODERATOR", "reports", "read")).toBe(true);
    expect(can("MODERATOR", "reports", "write")).toBe(true);
    expect(readableAreas("MODERATOR")).toEqual(["reports"]);
    expect(landingArea("MODERATOR")).toBe("reports");
    for (const a of ["overview", "publications", "posts", "media", "treasury", "ledger", "players", "settings"] as Area[]) {
      expect(can("MODERATOR", a, "read")).toBe(false);
    }
  });

  it("post moderation lives under the posts area (ADMIN write, staff read, MODERATOR none)", () => {
    expect(can("ADMIN", "posts", "read")).toBe(true);
    expect(can("ADMIN", "posts", "write")).toBe(true);
    expect(can("SUPER_ADMIN", "posts", "write")).toBe(true);
    expect(can("NETWORK_STAFF", "posts", "read")).toBe(true);
    expect(can("NETWORK_STAFF", "posts", "write")).toBe(false);
    expect(can("LEGAL", "posts", "read")).toBe(true);
    expect(can("LEGAL", "posts", "write")).toBe(false);
    expect(can("MODERATOR", "posts", "read")).toBe(false);
    expect(can("USER", "posts", "read")).toBe(false);
  });

  it("NETWORK_STAFF and GOVERNMENT_OFFICIAL are read-only and identical", () => {
    for (const role of ["NETWORK_STAFF", "GOVERNMENT_OFFICIAL"] as const) {
      expect(can(role, "treasury", "read")).toBe(true);
      expect(can(role, "publications", "read")).toBe(true);
      expect(can(role, "refunds", "read")).toBe(true);
      expect(can(role, "audit", "read")).toBe(true);
      for (const a of AREA_ORDER) expect(can(role, a, "write")).toBe(false);
      expect(can(role, "settings", "read")).toBe(false);
      expect(can(role, "adminMgmt", "read")).toBe(false);
    }
    expect(readableAreas("NETWORK_STAFF")).toEqual(readableAreas("GOVERNMENT_OFFICIAL"));
  });

  it("LEGAL is read-only across operational areas but NOT site control or admin management", () => {
    expect(can("LEGAL", "treasury", "read")).toBe(true);
    expect(can("LEGAL", "audit", "read")).toBe(true);
    expect(can("LEGAL", "settings", "read")).toBe(false); // no kill-switch config
    expect(can("LEGAL", "adminMgmt", "read")).toBe(false);
    for (const a of AREA_ORDER) expect(can("LEGAL", a, "write")).toBe(false);
  });

  it("ADMIN writes operational areas but not admin management; ledger/audit stay read-only", () => {
    expect(can("ADMIN", "publications", "write")).toBe(true);
    expect(can("ADMIN", "media", "write")).toBe(true);
    expect(can("ADMIN", "refunds", "write")).toBe(true);
    expect(can("ADMIN", "settings", "write")).toBe(true);
    expect(can("ADMIN", "ledger", "write")).toBe(false);
    expect(can("ADMIN", "audit", "write")).toBe(false);
    expect(can("ADMIN", "adminMgmt", "read")).toBe(false);
    expect(can("ADMIN", "adminMgmt", "write")).toBe(false);
  });

  it("only SUPER_ADMIN can manage admins, and it is a superset of ADMIN", () => {
    expect(can("SUPER_ADMIN", "adminMgmt", "read")).toBe(true);
    expect(can("SUPER_ADMIN", "adminMgmt", "write")).toBe(true);
    for (const a of AREA_ORDER) {
      if (can("ADMIN", a, "read")) expect(can("SUPER_ADMIN", a, "read")).toBe(true);
      if (can("ADMIN", a, "write")) expect(can("SUPER_ADMIN", a, "write")).toBe(true);
    }
  });
});
