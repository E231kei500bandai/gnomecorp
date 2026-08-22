import { describe, it, expect } from "vitest";
import { xpForContribution, xpForLevel, levelForXp, levelProgress, MAX_LEVEL } from "@/lib/xp";

describe("xp", () => {
  it("awards ~1 XP per $1 net, min 1, 0 for non-positive", () => {
    expect(xpForContribution(100)).toBe(100);
    expect(xpForContribution("250.50")).toBe(251);
    expect(xpForContribution(0.98)).toBe(1); // rounds to 1
    expect(xpForContribution(1)).toBe(1);
    expect(xpForContribution(0)).toBe(0);
    expect(xpForContribution(-5)).toBe(0);
    expect(xpForContribution("nope")).toBe(0);
  });

  it("level thresholds are monotonic; the max level needs exactly 1,000,000 XP", () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(10);
    expect(xpForLevel(3)).toBe(58);
    expect(MAX_LEVEL).toBe(100);
    expect(xpForLevel(MAX_LEVEL)).toBe(1_000_000); // $1,000,000 net contributed
    for (let l = 2; l <= MAX_LEVEL; l++) {
      expect(xpForLevel(l)).toBeGreaterThan(xpForLevel(l - 1));
    }
  });

  it("maps XP to the correct level, capped at MAX_LEVEL", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(9)).toBe(1);
    expect(levelForXp(10)).toBe(2);
    expect(levelForXp(57)).toBe(2);
    expect(levelForXp(58)).toBe(3);
    expect(levelForXp(999_999)).toBe(99);
    expect(levelForXp(1_000_000)).toBe(MAX_LEVEL);
    expect(levelForXp(5_000_000)).toBe(MAX_LEVEL);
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
    expect(p0.neededForNext).toBe(10); // xpForLevel(2)
    expect(p0.isMax).toBe(false);

    const p = levelProgress(2868); // mid of level 10 (2492..3243)
    expect(p.level).toBe(10);
    expect(p.intoLevel).toBe(376);
    expect(p.neededForNext).toBe(751);
    expect(p.pct).toBe(50);
  });

  it("caps progress at the max level", () => {
    const p = levelProgress(xpForLevel(MAX_LEVEL) + 5000);
    expect(p.level).toBe(MAX_LEVEL);
    expect(p.isMax).toBe(true);
    expect(p.pct).toBe(100);
    expect(p.neededForNext).toBe(0);
  });
});
