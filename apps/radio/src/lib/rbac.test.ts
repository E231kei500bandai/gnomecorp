import { describe, expect, it } from "vitest";
import type { Role } from "@/generated/prisma/enums";
import {
  AREA_HREF,
  AREA_LABEL,
  AREA_ORDER,
  type Area,
  can,
  canSeeAnyAdmin,
  isStationAdmin,
  landingArea,
  readableAreas,
} from "@/lib/rbac";

const ROLES: Role[] = ["USER", "PRODUCER", "ADMIN", "SUPER_ADMIN"];

describe("area tables", () => {
  it("cover every area exactly once", () => {
    const areas = [...AREA_ORDER].sort();
    expect(new Set(AREA_ORDER).size).toBe(AREA_ORDER.length);
    expect(Object.keys(AREA_HREF).sort()).toEqual(areas);
    expect(Object.keys(AREA_LABEL).sort()).toEqual(areas);
  });
});

describe("USER", () => {
  it("has no studio access at all", () => {
    for (const area of AREA_ORDER) {
      expect(can("USER", area, "read")).toBe(false);
      expect(can("USER", area, "write")).toBe(false);
    }
    expect(canSeeAnyAdmin("USER")).toBe(false);
    expect(landingArea("USER")).toBeNull();
    expect(isStationAdmin("USER")).toBe(false);
  });
});

describe("PRODUCER", () => {
  // The carve-out this matrix exists for: a second voice uploads, records, scripts
  // without ever seeing operational controls or role management.
  const owned: Area[] = ["library", "programming", "review"];

  it("reads and writes its four areas", () => {
    for (const area of owned) {
      expect(can("PRODUCER", area, "read")).toBe(true);
      expect(can("PRODUCER", area, "write")).toBe(true);
    }
  });

  it("cannot see ops or access in any form", () => {
    for (const area of ["ops", "access"] as Area[]) {
      expect(can("PRODUCER", area, "read")).toBe(false);
      expect(can("PRODUCER", area, "write")).toBe(false);
    }
  });

  it("reads the log but cannot act on it", () => {
    expect(can("PRODUCER", "log", "read")).toBe(true);
    expect(can("PRODUCER", "log", "write")).toBe(false);
  });

  it("reaches the studio without being a station admin", () => {
    expect(canSeeAnyAdmin("PRODUCER")).toBe(true);
    expect(isStationAdmin("PRODUCER")).toBe(false);
  });
});

describe("ADMIN", () => {
  it("reads and writes everything except access", () => {
    for (const area of AREA_ORDER) {
      const expected = area !== "access";
      expect(can("ADMIN", area, "read")).toBe(expected);
      expect(can("ADMIN", area, "write")).toBe(expected);
    }
    expect(isStationAdmin("ADMIN")).toBe(true);
  });
});

describe("SUPER_ADMIN", () => {
  it("reads and writes every area", () => {
    for (const area of AREA_ORDER) {
      expect(can("SUPER_ADMIN", area, "read")).toBe(true);
      expect(can("SUPER_ADMIN", area, "write")).toBe(true);
    }
    expect(isStationAdmin("SUPER_ADMIN")).toBe(true);
  });
});

describe("nav filtering", () => {
  it("keeps sidebar order and never lists an unreadable area", () => {
    for (const role of ROLES) {
      const areas = readableAreas(role);
      expect(areas).toEqual(AREA_ORDER.filter((a) => areas.includes(a)));
      for (const area of areas) expect(can(role, area, "read")).toBe(true);
    }
  });

  it("lands each studio role on its first readable area", () => {
    expect(landingArea("PRODUCER")).toBe("log");
    expect(landingArea("ADMIN")).toBe("log");
    expect(landingArea("SUPER_ADMIN")).toBe("log");
  });
});

describe("write implies read", () => {
  // A role that can write an area it cannot read would render a form on a page it is
  // redirected away from.
  it("holds for every role and area", () => {
    for (const role of ROLES) {
      for (const area of AREA_ORDER) {
        if (can(role, area, "write")) expect(can(role, area, "read")).toBe(true);
      }
    }
  });
});

describe("isStationAdmin", () => {
  it("is null-safe", () => {
    expect(isStationAdmin(null)).toBe(false);
    expect(isStationAdmin(undefined)).toBe(false);
  });
});
