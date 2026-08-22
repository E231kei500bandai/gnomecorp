import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { AWARD_CATALOG, AWARD_BY_KEY, CUSTOM_TIP_MAX, CUSTOM_TIP_MIN } from "@/lib/awards/catalog";
import { resolveAward } from "@/lib/awards/resolve";
import { twemojiCodepoints } from "@/lib/emoji-codepoints";

describe("award catalog", () => {
  it("has way more than ten badges", () => {
    expect(AWARD_CATALOG.length).toBeGreaterThan(10);
  });

  it("runs from 50 to 100000", () => {
    const prices = AWARD_CATALOG.map((a) => Number(a.price));
    expect(Math.min(...prices)).toBe(50);
    expect(Math.max(...prices)).toBe(100000);
  });

  it("has unique codepoint keys", () => {
    const keys = AWARD_CATALOG.map((a) => a.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("derives each key from its glyph", () => {
    for (const a of AWARD_CATALOG) expect(a.key).toBe(twemojiCodepoints(a.emoji));
  });

  it("stores prices as two-decimal money strings", () => {
    for (const a of AWARD_CATALOG) expect(a.price).toMatch(/^\d+\.\d{2}$/);
  });

  it("has a vendored SVG for every badge", () => {
    for (const a of AWARD_CATALOG) {
      const p = join(process.cwd(), "public", "emoji", `${a.key}.svg`);
      expect(existsSync(p), `missing public/emoji/${a.key}.svg for ${a.emoji}`).toBe(true);
    }
  });
});

describe("resolveAward", () => {
  it("resolves a catalog badge to its price and glyph", () => {
    const first = AWARD_CATALOG[0];
    const r = resolveAward(first.key);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.award.amount.toFixed(2)).toBe(first.price);
      expect(r.award.emoji).toBe(first.emoji);
      expect(r.award.awardKey).toBe(first.key);
    }
  });

  it("rejects an unknown badge key", () => {
    const r = resolveAward("not-a-real-key");
    expect(r.ok).toBe(false);
  });

  it("accepts a valid custom amount, including cents", () => {
    const r = resolveAward("custom", "42.50");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.award.amount.toFixed(2)).toBe("42.50");
      expect(r.award.awardKey).toBe("custom");
    }
  });

  it("rejects a custom amount below the floor", () => {
    const r = resolveAward("custom", String(CUSTOM_TIP_MIN - 1));
    expect(r.ok).toBe(false);
  });

  it("rejects a custom amount above the ceiling", () => {
    const r = resolveAward("custom", String(CUSTOM_TIP_MAX + 1));
    expect(r.ok).toBe(false);
  });

  it("rejects a non-numeric or empty custom amount", () => {
    expect(resolveAward("custom", "abc").ok).toBe(false);
    expect(resolveAward("custom", "").ok).toBe(false);
    expect(resolveAward("custom", "10.999").ok).toBe(false);
  });

  it("keeps every catalog entry reachable by key", () => {
    for (const a of AWARD_CATALOG) expect(AWARD_BY_KEY.get(a.key)).toBe(a);
  });
});
