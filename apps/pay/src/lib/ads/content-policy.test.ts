import { describe, expect, it } from "vitest";
import { checkContent } from "./content-policy";

const URL_OK = "https://example.com/shop";

describe("content policy: keyword matching", () => {
  it("blocks a banned word at word start and names it", () => {
    const res = checkContent({ name: "Casino Royale grand opening", landingUrl: URL_OK });
    expect(res.ok).toBe(false);
    expect(res.field).toBe("name");
    expect(res.term).toBe("casino");
    expect(res.reason).toContain('"casino"');
  });

  it("stems catch variants and report the full word", () => {
    const res = checkContent({ name: "responsible gambling hub", landingUrl: URL_OK });
    expect(res.ok).toBe(false);
    expect(res.term).toBe("gambling");
  });

  it("banking is caught via the bank stem", () => {
    const res = checkContent({ name: "Banking made easy", landingUrl: URL_OK });
    expect(res.ok).toBe(false);
    expect(res.term).toBe("banking");
  });

  it("does not false-positive on embedded matches", () => {
    expect(checkContent({ name: "Burbank Furniture", landingUrl: URL_OK }).ok).toBe(true);
    expect(checkContent({ name: "Riverbank Cafe", landingUrl: URL_OK }).ok).toBe(true);
    expect(checkContent({ name: "Sloan Consulting", landingUrl: URL_OK }).ok).toBe(true);
  });

  it("multi-word terms match across space, hyphen, or underscore", () => {
    expect(checkContent({ name: "slot machines for rent", landingUrl: URL_OK }).ok).toBe(false);
    expect(checkContent({ name: "payday-loans today", landingUrl: URL_OK }).ok).toBe(false);
  });

  it("flags the landing URL separately from the name", () => {
    const res = checkContent({ name: "Fine goods", landingUrl: "https://example.com/casino-night" });
    expect(res.ok).toBe(false);
    expect(res.field).toBe("landingUrl");
    expect(res.reason).toContain("landing URL");
  });

  it("path segments count as word starts", () => {
    expect(checkContent({ name: "Fine goods", landingUrl: "https://example.com/betting" }).ok).toBe(false);
  });

  it("rejects an unparseable landing URL", () => {
    const res = checkContent({ name: "Fine goods", landingUrl: "not a url" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("Enter a valid landing URL.");
  });

  it("passes a clean campaign", () => {
    expect(checkContent({ name: "Spring mall promo", landingUrl: URL_OK }).ok).toBe(true);
  });
});
