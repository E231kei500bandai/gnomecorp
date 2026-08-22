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
    expect(resolveColor("gold", 3)).toBeNull(); // Honey unlocks at 4
    expect(resolveColor("gold", 4)).toBe("gold");
    expect(resolveColor("rainbow", 65)).toBeNull(); // Aurora unlocks at 66
    expect(resolveColor("rainbow", 66)).toBe("rainbow");
    expect(resolveColor("goldvein", 83)).toBeNull(); // top tier unlocks at 84
    expect(resolveColor("goldvein", 84)).toBe("goldvein");
  });

  it("treats default / unknown / null as plain (no class)", () => {
    expect(resolveColor("default", 50)).toBeNull();
    expect(resolveColor(null, 50)).toBeNull();
    expect(resolveColor("does-not-exist", 50)).toBeNull();
  });

  it("resolves effects with the same unlock rule", () => {
    expect(resolveEffect("glow", 5)).toBeNull(); // Foxfire unlocks at 6
    expect(resolveEffect("glow", 6)).toBe("glow");
    expect(resolveEffect("none", 50)).toBeNull();
    expect(resolveEffect("ember", 36)).toBe("ember");
    expect(resolveEffect("glitch", 61)).toBeNull(); // Glitch unlocks at 62
    expect(resolveEffect("glitch", 62)).toBe("glitch");
    expect(resolveEffect("prism", 72)).toBe("prism"); // top effect
  });

  it("maps resolved ids to CSS classes", () => {
    expect(colorClass("gold")).toBe("gf-name-gold");
    expect(colorClass(null)).toBe("");
    expect(effectClass("glow")).toBe("gf-fx-glow");
    expect(effectClass(null)).toBe("");
  });

  it("isUnlocked checks the level requirement", () => {
    expect(isUnlocked(findColor("gold"), 4)).toBe(true);
    expect(isUnlocked(findColor("gold"), 3)).toBe(false);
    expect(isUnlocked(undefined, 50)).toBe(false);
  });
});
