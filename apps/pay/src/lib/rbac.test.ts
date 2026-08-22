import { describe, it, expect } from "vitest";
import { can, canSeeAnyAdmin, isSiteAdmin, readableAreas, landingArea, AREA_ORDER, type Area } from "@/lib/rbac";

describe("rbac matrix", () => {
  it("USER has no admin access at all", () => {
    expect(canSeeAnyAdmin("USER")).toBe(false);
    expect(isSiteAdmin("USER")).toBe(false);
    expect(landingArea("USER")).toBeNull();
    for (const a of AREA_ORDER) {
      expect(can("USER", a, "read")).toBe(false);
      expect(can("USER", a, "write")).toBe(false);
    }
  });

  it("ADMIN reads and writes every area except access and whisper", () => {
    expect(canSeeAnyAdmin("ADMIN")).toBe(true);
    expect(isSiteAdmin("ADMIN")).toBe(true);
    for (const a of AREA_ORDER) {
      const allowed = a !== "access" && a !== "whisper";
      expect(can("ADMIN", a, "read"), `ADMIN read ${a}`).toBe(allowed);
      expect(can("ADMIN", a, "write"), `ADMIN write ${a}`).toBe(allowed);
    }
    expect(readableAreas("ADMIN")).not.toContain("access");
    expect(readableAreas("ADMIN")).not.toContain("whisper");
  });

  it("only SUPER_ADMIN can manage access, and it is a superset of ADMIN", () => {
    expect(isSiteAdmin("SUPER_ADMIN")).toBe(true);
    expect(can("SUPER_ADMIN", "access", "read")).toBe(true);
    expect(can("SUPER_ADMIN", "access", "write")).toBe(true);
    for (const a of AREA_ORDER) {
      if (can("ADMIN", a, "read")) expect(can("SUPER_ADMIN", a, "read")).toBe(true);
      if (can("ADMIN", a, "write")) expect(can("SUPER_ADMIN", a, "write")).toBe(true);
    }
    expect(readableAreas("SUPER_ADMIN")).toEqual(AREA_ORDER);
  });

  it("readableAreas follows sidebar order and landingArea is the overview", () => {
    expect(readableAreas("ADMIN")[0]).toBe("overview");
    expect(landingArea("ADMIN")).toBe("overview");
    expect(landingArea("SUPER_ADMIN")).toBe("overview");
  });

  // requireWrite's fail-closed core: the matrix DENIES the write, so the gate throws
  // for any role that cannot write the area (the DB re-read can only narrow further).
  it("write on access is denied to every role except SUPER_ADMIN (requireWrite fail-closed input)", () => {
    for (const role of ["USER", "ADMIN"] as const) {
      expect(can(role, "access", "write")).toBe(false);
    }
  });

  it("whisper is SUPER_ADMIN only", () => {
    for (const role of ["USER", "ADMIN"] as const) {
      expect(can(role, "whisper", "read")).toBe(false);
      expect(can(role, "whisper", "write")).toBe(false);
    }
    expect(can("SUPER_ADMIN", "whisper", "read")).toBe(true);
  });

  it("isSiteAdmin is null-safe", () => {
    expect(isSiteAdmin(null)).toBe(false);
    expect(isSiteAdmin(undefined)).toBe(false);
  });
});

describe("rbac areas", () => {
  it("covers exactly the nine areas", () => {
    const want: Area[] = ["overview", "whisper", "ads", "money", "identity", "audit", "settings", "ops", "access"];
    expect([...AREA_ORDER].sort()).toEqual([...want].sort());
  });
});
