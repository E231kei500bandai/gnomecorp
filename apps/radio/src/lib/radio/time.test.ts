import { describe, expect, it } from "vitest";

import {
  addHours,
  hourInWindow,
  hourIndex,
  hourKeyOf,
  hourKeyStart,
  isValidTimeZone,
  seqFor,
  seqParts,
  stationDowHour,
} from "./time";

describe("hour keys", () => {
  it("keys in UTC regardless of the host timezone", () => {
    expect(hourKeyOf(new Date("2026-08-03T14:37:12.500Z"))).toBe("2026-08-03T14");
    expect(hourKeyOf(new Date("2026-01-01T00:00:00.000Z"))).toBe("2026-01-01T00");
  });

  it("round-trips a key through its start instant", () => {
    const k = "2026-08-03T14";
    expect(hourKeyOf(hourKeyStart(k))).toBe(k);
    expect(hourKeyStart(k).toISOString()).toBe("2026-08-03T14:00:00.000Z");
  });

  it("rejects a malformed key instead of guessing", () => {
    for (const bad of ["2026-08-03", "2026-08-03T14:00", "not-a-key", "", "2026-13-01T14"]) {
      expect(() => hourKeyStart(bad)).toThrow();
    }
  });

  it("walks hours across day, month and year boundaries", () => {
    expect(addHours("2026-08-03T23", 1)).toBe("2026-08-04T00");
    expect(addHours("2026-08-01T00", -1)).toBe("2026-07-31T23");
    expect(addHours("2026-12-31T23", 1)).toBe("2027-01-01T00");
    expect(addHours("2026-08-03T14", 6)).toBe("2026-08-03T20");
  });
});

describe("seq", () => {
  it("is a pure function of hour and ordinal", () => {
    expect(seqFor("2026-08-03T14", 3)).toBe(seqFor("2026-08-03T14", 3));
    expect(seqFor("2026-08-03T14", 3)).not.toBe(seqFor("2026-08-03T14", 4));
    expect(seqFor("2026-08-03T14", 3)).not.toBe(seqFor("2026-08-03T15", 3));
  });

  it("does not renumber when an hour recompiles to a different length", () => {
    // The whole point: hour 14 growing from 12 items to 20 must leave hour 15's
    // numbering untouched, because Spin rows and fill requests reference seq.
    const before = [0, 1, 2].map((o) => seqFor("2026-08-03T14", o));
    const nextHour = seqFor("2026-08-03T15", 0);
    const after = [0, 1, 2].map((o) => seqFor("2026-08-03T14", o));
    expect(after).toEqual(before);
    expect(seqFor("2026-08-03T15", 0)).toBe(nextHour);
  });

  it("cannot collide with the next hour even at the last usable ordinal", () => {
    expect(seqFor("2026-08-03T14", 999)).toBeLessThan(seqFor("2026-08-03T15", 0));
  });

  it("increases monotonically with time", () => {
    let prev = seqFor("2026-08-03T00", 0);
    for (let h = 1; h < 48; h++) {
      const cur = seqFor(addHours("2026-08-03T00", h), 0);
      expect(cur).toBeGreaterThan(prev);
      prev = cur;
    }
  });

  it("round-trips through seqParts", () => {
    for (const [k, o] of [
      ["2026-08-03T14", 0],
      ["2026-08-03T14", 17],
      ["2027-01-01T00", 999],
    ] as const) {
      expect(seqParts(seqFor(k, o))).toEqual({ hourKey: k, ordinal: o });
    }
  });

  it("refuses an ordinal that would overflow into the next hour", () => {
    expect(() => seqFor("2026-08-03T14", 1000)).toThrow(/stride/);
    expect(() => seqFor("2026-08-03T14", -1)).toThrow();
    expect(() => seqFor("2026-08-03T14", 1.5)).toThrow();
  });

  it("agrees with hourIndex", () => {
    expect(seqFor("2026-08-03T14", 0)).toBe(BigInt(hourIndex("2026-08-03T14")) * 1000n);
  });
});

describe("station-local grid lookup", () => {
  it("reads dow and hour in the station timezone, not the host's", () => {
    // 2026-08-03T14:00Z is Monday. In Brisbane (UTC+10, no DST) that is Tuesday 00:00.
    expect(stationDowHour("UTC", new Date("2026-08-03T14:00:00Z"))).toEqual({ dow: 1, hour: 14 });
    expect(stationDowHour("Australia/Brisbane", new Date("2026-08-03T14:00:00Z"))).toEqual({ dow: 2, hour: 0 });
  });

  it("returns hour 0 at local midnight rather than 24", () => {
    expect(stationDowHour("UTC", new Date("2026-08-03T00:00:00Z")).hour).toBe(0);
    expect(stationDowHour("Australia/Brisbane", new Date("2026-08-02T14:00:00Z")).hour).toBe(0);
  });

  it("survives a DST transition without producing an impossible hour", () => {
    // Europe/London springs forward 2026-03-29 01:00 UTC. The hour 01:00 local does
    // not exist. The recommendation is a non-DST station zone, but the compiler still
    // has to produce a legal grid coordinate rather than throwing.
    for (let h = 0; h < 4; h++) {
      const at = new Date(Date.UTC(2026, 2, 29, h, 30));
      const { dow, hour } = stationDowHour("Europe/London", at);
      expect(dow).toBeGreaterThanOrEqual(0);
      expect(dow).toBeLessThanOrEqual(6);
      expect(hour).toBeGreaterThanOrEqual(0);
      expect(hour).toBeLessThanOrEqual(23);
    }
  });

  it("rejects an unknown timezone rather than silently using UTC", () => {
    expect(isValidTimeZone("Australia/Brisbane")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(() => stationDowHour("Mars/Olympus", new Date())).toThrow();
  });
});

describe("daypart windows", () => {
  it("handles a plain window", () => {
    expect(hourInWindow(7, 6, 10)).toBe(true);
    expect(hourInWindow(10, 6, 10)).toBe(false);
    expect(hourInWindow(5, 6, 10)).toBe(false);
  });

  it("handles a window that wraps past midnight", () => {
    expect(hourInWindow(23, 20, 2)).toBe(true);
    expect(hourInWindow(1, 20, 2)).toBe(true);
    expect(hourInWindow(2, 20, 2)).toBe(false);
    expect(hourInWindow(12, 20, 2)).toBe(false);
  });

  it("treats an empty window as never matching", () => {
    for (let h = 0; h < 24; h++) expect(hourInWindow(h, 8, 8)).toBe(false);
  });
});
