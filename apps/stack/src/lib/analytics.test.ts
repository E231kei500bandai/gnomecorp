import { describe, it, expect } from "vitest";
import { dailyAxis, fillSeries, sum, sumLast } from "@/lib/analytics";

describe("dailyAxis", () => {
  const NOW = Date.UTC(2026, 5, 30, 9, 0, 0); // 2026-06-30T09:00Z

  it("returns `days` oldest-first ISO dates ending today (UTC), ignoring the time-of-day", () => {
    const axis = dailyAxis(5, NOW);
    expect(axis).toEqual(["2026-06-26", "2026-06-27", "2026-06-28", "2026-06-29", "2026-06-30"]);
  });

  it("length matches the requested window", () => {
    expect(dailyAxis(30, NOW)).toHaveLength(30);
    expect(dailyAxis(1, NOW)).toEqual(["2026-06-30"]);
  });
});

describe("fillSeries", () => {
  it("aligns sparse day->value rows onto the axis, filling gaps with 0", () => {
    const axis = ["2026-06-28", "2026-06-29", "2026-06-30"];
    const rows = [{ d: "2026-06-30", v: 5 }, { d: "2026-06-28", v: 2 }];
    expect(fillSeries(axis, rows)).toEqual([2, 0, 5]);
  });

  it("ignores values whose day isn't on the axis (e.g. older than the window)", () => {
    const axis = ["2026-06-29", "2026-06-30"];
    const rows = [{ d: "2026-06-01", v: 99 }, { d: "2026-06-30", v: 3 }];
    expect(fillSeries(axis, rows)).toEqual([0, 3]);
  });

  it("an empty axis or no rows yields zeros", () => {
    expect(fillSeries([], [{ d: "2026-06-30", v: 1 }])).toEqual([]);
    expect(fillSeries(["2026-06-30"], [])).toEqual([0]);
  });
});

describe("sum / sumLast", () => {
  it("sum totals the whole series", () => {
    expect(sum([1, 2, 3, 4])).toBe(10);
    expect(sum([])).toBe(0);
  });

  it("sumLast totals only the most recent n entries (n larger than length = whole series)", () => {
    const series = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]; // oldest..newest
    expect(sumLast(series, 3)).toBe(27); // 8+9+10
    expect(sumLast(series, 100)).toBe(55);
    expect(sumLast(series, 0)).toBe(0);
  });
});
