import { describe, it, expect } from "vitest";
import { xpForSpend, xpForLevel, levelForXp, levelProgress, MAX_LEVEL } from "@/lib/xp";

describe("xp", () => {
  it("awards ~1 XP per $1 net, min 1, 0 for non-positive", () => {
    expect(xpForSpend(100)).toBe(100);
    expect(xpForSpend("250.50")).toBe(251);
    expect(xpForSpend(0.98)).toBe(1); // rounds to 1
    expect(xpForSpend(1)).toBe(1);
    expect(xpForSpend(0)).toBe(0);
    expect(xpForSpend(-5)).toBe(0);
    expect(xpForSpend("nope")).toBe(0);
  });

  it("level thresholds are monotonic increasing", () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(100);
    expect(xpForLevel(3)).toBe(303);
    for (let l = 2; l <= MAX_LEVEL; l++) {
      expect(xpForLevel(l)).toBeGreaterThan(xpForLevel(l - 1));
    }
  });

  it("maps XP to the correct level, capped at MAX_LEVEL", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(99)).toBe(1);
    expect(levelForXp(100)).toBe(2);
    expect(levelForXp(302)).toBe(2);
    expect(levelForXp(303)).toBe(3);
    expect(levelForXp(1_000_000_000)).toBe(MAX_LEVEL);
    expect(levelForXp(-50)).toBe(1);
  });

  it("levelForXp and xpForLevel are consistent at every threshold", () => {
    for (let l = 1; l <= MAX_LEVEL; l++) {
      expect(levelForXp(xpForLevel(l))).toBe(l);
    }
  });

  it("reports progress toward the next level", () => {
    const p0 = levelProgress(0);
    expect(p0.level).toBe(1);
    expect(p0.pct).toBe(0);
    expect(p0.neededForNext).toBe(100);
    expect(p0.isMax).toBe(false);

    const p = levelProgress(150); // level 2 (100..303)
    expect(p.level).toBe(2);
    expect(p.intoLevel).toBe(50);
    expect(p.neededForNext).toBe(203);
    expect(p.pct).toBe(25);
  });

  it("caps progress at the max level", () => {
    const p = levelProgress(xpForLevel(MAX_LEVEL) + 5000);
    expect(p.level).toBe(MAX_LEVEL);
    expect(p.isMax).toBe(true);
    expect(p.pct).toBe(100);
    expect(p.neededForNext).toBe(0);
  });
});
