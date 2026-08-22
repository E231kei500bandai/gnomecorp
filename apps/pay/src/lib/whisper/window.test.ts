import { describe, it, expect } from "vitest";
import { deltaPct, priorWindow, resolveWindow } from "@/lib/whisper/window";

const INCEPTION = new Date("2026-05-30T21:06:04Z");
const NOW = new Date("2026-07-27T09:00:00Z");
const day = (d: Date) => d.toISOString().slice(0, 10);

describe("resolveWindow selectors", () => {
  it("resolves a calendar month half-open", () => {
    const w = resolveWindow("2026-06", INCEPTION, NOW);
    expect(day(w.start)).toBe("2026-06-01");
    expect(day(w.end)).toBe("2026-07-01");
    expect(w.lengthDays).toBe(30);
    expect(w.partial).toBe(false);
    expect(w.days).toHaveLength(30);
  });

  it("resolves quarters and years, which had no comparison at all before", () => {
    const q = resolveWindow("2026-Q3", INCEPTION, NOW);
    expect(day(q.start)).toBe("2026-07-01");
    expect(day(q.end)).toBe("2026-10-01");
    const y = resolveWindow("2026", INCEPTION, NOW);
    expect(day(y.start)).toBe("2026-01-01");
    expect(day(y.end)).toBe("2027-01-01");
  });

  it("resolves rolling windows ending today", () => {
    const w = resolveWindow("last7", INCEPTION, NOW);
    expect(day(w.end)).toBe("2026-07-28"); // exclusive, so today is included
    expect(day(w.start)).toBe("2026-07-21");
    expect(w.lengthDays).toBe(7);
  });

  it("resolves period-to-date selectors", () => {
    expect(day(resolveWindow("mtd", INCEPTION, NOW).start)).toBe("2026-07-01");
    expect(day(resolveWindow("qtd", INCEPTION, NOW).start)).toBe("2026-07-01");
    expect(day(resolveWindow("ytd", INCEPTION, NOW).start)).toBe("2026-01-01");
  });

  it("resolves an arbitrary range inclusive of its last day", () => {
    const w = resolveWindow("2026-06-10..2026-06-12", INCEPTION, NOW);
    expect(day(w.start)).toBe("2026-06-10");
    expect(day(w.end)).toBe("2026-06-13");
    expect(w.days).toEqual(["2026-06-10", "2026-06-11", "2026-06-12"]);
  });

  it("falls back to all time on anything unparseable, never to a rolling window", () => {
    for (const bad of ["garbage", "2026-13", "last", "2026-06-10..2026-06-01", "'; DROP TABLE"]) {
      const w = resolveWindow(bad, INCEPTION, NOW);
      expect(day(w.start)).toBe(day(INCEPTION));
    }
  });

  it("buckets a long axis instead of truncating it", () => {
    // Grain follows the AXIS span, which is clamped to the corpus, so a long
    // selector against a short corpus still renders daily. Bucketing needs a
    // genuinely long axis, which is what a multi-year mirror would produce.
    const early = new Date("2019-01-01T00:00:00Z");
    const w = resolveWindow("2020-01-01..2026-07-27", early, NOW);
    expect(w.grain).not.toBe("day");
    // The old implementation stopped emitting at 400 points mid-corpus.
    expect(w.days.length).toBeLessThan(400);
    expect(w.days[w.days.length - 1]).toContain("2026-07");
  });

  it("marks an open period partial and counts only elapsed days", () => {
    const w = resolveWindow("2026-07", INCEPTION, NOW);
    expect(w.partial).toBe(true);
    expect(w.lengthDays).toBe(31);
    expect(w.elapsedDays).toBe(27); // 2026-07-01 to the 27th
  });
});

describe("priorWindow", () => {
  it("compares a closed month against the whole prior month", () => {
    const w = resolveWindow("2026-07", INCEPTION, NOW);
    const p = priorWindow(w, INCEPTION, "aligned", NOW)!;
    expect(day(p.start)).toBe("2026-05-31");
    expect(day(p.end)).toBe("2026-07-01");
  });

  it("truncates the prior to the elapsed length while the period is open", () => {
    // The defect this fixes: a 27-day July read against a full 30-day June
    // understates every delta by construction.
    const w = resolveWindow("2026-07", INCEPTION, NOW);
    const p = priorWindow(w, INCEPTION, "elapsed", NOW)!;
    expect(p.lengthDays).toBe(w.elapsedDays);
    expect(p.end.getTime()).toBeLessThan(w.start.getTime());
  });

  it("works for kinds that previously had no prior at all", () => {
    // priorPeriod only shifted a month key, so all of these rendered with no
    // comparison whatsoever.
    for (const key of ["2026-Q3", "last30", "2026-07-01..2026-07-10", "mtd"]) {
      const w = resolveWindow(key, INCEPTION, NOW);
      expect(priorWindow(w, INCEPTION, "aligned", NOW)).not.toBeNull();
    }
  });

  it("refuses a prior where none honestly exists", () => {
    expect(priorWindow(resolveWindow("all", INCEPTION, NOW), INCEPTION, "aligned", NOW)).toBeNull();
    // Entirely before the first posting.
    const early = resolveWindow("2026-01", INCEPTION, NOW);
    expect(priorWindow(early, INCEPTION, "aligned", NOW)).toBeNull();
  });
});

describe("deltaPct", () => {
  it("computes a signed percentage", () => {
    expect(deltaPct("110", "100")).toBe("+10%");
    expect(deltaPct("90", "100")).toBe("-10%");
  });

  it("returns null rather than infinity on a zero base", () => {
    expect(deltaPct("100", "0")).toBeNull();
    expect(deltaPct("abc", "100")).toBeNull();
  });

  it("keeps direction meaningful on a negative base", () => {
    // Dividing by the MAGNITUDE means the sign tracks the direction of the figure
    // itself, so a profit falling from -100 to -150 reads -50% (worse) rather than
    // the +50% a signed denominator would produce. Spend reaches the KPIs as a
    // positive magnitude, so the ambiguous case does not arise there.
    expect(deltaPct("-150", "-100")).toBe("-50%");
    expect(deltaPct("-50", "-100")).toBe("+50%");
  });
});
