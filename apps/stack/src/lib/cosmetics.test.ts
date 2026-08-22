import { describe, it, expect } from "vitest";
import {
  resolveColor,
  resolveEffect,
  colorClass,
  effectClass,
  isUnlocked,
  findColor,
} from "@/lib/cosmetics";

describe("cosmetics", () => {
  it("resolves a color only when unlocked at the level", () => {
    expect(resolveColor("gold", 2)).toBeNull(); // gold unlocks at 3
    expect(resolveColor("gold", 3)).toBe("gold");
    expect(resolveColor("rainbow", 69)).toBeNull(); // unlocks at 70
    expect(resolveColor("rainbow", 70)).toBe("rainbow");
  });

  it("treats default / unknown / null as plain (no class)", () => {
    expect(resolveColor("default", 50)).toBeNull();
    expect(resolveColor(null, 50)).toBeNull();
    expect(resolveColor("does-not-exist", 50)).toBeNull();
  });

  it("resolves effects with the same unlock rule", () => {
    expect(resolveEffect("glow", 7)).toBeNull(); // unlocks at 8
    expect(resolveEffect("glow", 8)).toBe("glow");
    expect(resolveEffect("none", 50)).toBeNull();
    expect(resolveEffect("ember", 30)).toBe("ember");
  });

  it("maps resolved ids to CSS classes", () => {
    expect(colorClass("gold")).toBe("gf-name-gold");
    expect(colorClass(null)).toBe("");
    expect(effectClass("glow")).toBe("gf-fx-glow");
    expect(effectClass(null)).toBe("");
  });

  it("isUnlocked checks the level requirement", () => {
    expect(isUnlocked(findColor("gold"), 3)).toBe(true);
    expect(isUnlocked(findColor("gold"), 2)).toBe(false);
    expect(isUnlocked(undefined, 50)).toBe(false);
  });
});
