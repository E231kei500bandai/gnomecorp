import { describe, expect, it } from "vitest";
import {
  hashEquals,
  isDiscordId,
  mintCampaignApiKey,
  normalizeMcUuid,
  parseBearer,
  sha256Hex,
} from "./api-token";

describe("mintCampaignApiKey", () => {
  it("mints a gfm_ token id, a base64url secret, and the secret's sha256", () => {
    const k = mintCampaignApiKey();
    expect(k.tokenId).toMatch(/^gfm_[0-9a-f]{12}$/);
    expect(k.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(k.tokenHash).toBe(sha256Hex(k.secret));
  });

  it("mints distinct keys", () => {
    const a = mintCampaignApiKey();
    const b = mintCampaignApiKey();
    expect(a.tokenId).not.toBe(b.tokenId);
    expect(a.secret).not.toBe(b.secret);
  });
});

describe("parseBearer", () => {
  it("splits Bearer <id>.<secret> on the first dot", () => {
    expect(parseBearer("Bearer gfm_abc.s.e.cret")).toEqual({ tokenId: "gfm_abc", secret: "s.e.cret" });
  });

  it("is case-insensitive on the scheme and trims", () => {
    expect(parseBearer("bearer  gfm_abc.xyz ")).toEqual({ tokenId: "gfm_abc", secret: "xyz" });
  });

  it("rejects missing header, wrong scheme, and malformed credentials", () => {
    expect(parseBearer(null)).toBeNull();
    expect(parseBearer("")).toBeNull();
    expect(parseBearer("Basic Zm9v")).toBeNull();
    expect(parseBearer("Bearer nodot")).toBeNull();
    expect(parseBearer("Bearer .leadingdot")).toBeNull();
    expect(parseBearer("Bearer trailingdot.")).toBeNull();
  });
});

describe("hashEquals", () => {
  it("matches equal digests and rejects different or different-length ones", () => {
    const h = sha256Hex("s3cret");
    expect(hashEquals(h, sha256Hex("s3cret"))).toBe(true);
    expect(hashEquals(h, sha256Hex("other"))).toBe(false);
    expect(hashEquals(h, h.slice(1))).toBe(false);
  });
});

describe("normalizeMcUuid", () => {
  const dashed = "069a79f4-44e9-4726-a5be-fca90e38aaf5";

  it("canonicalizes dashed, undashed, and uppercase input", () => {
    expect(normalizeMcUuid(dashed)).toBe(dashed);
    expect(normalizeMcUuid(dashed.replace(/-/g, ""))).toBe(dashed);
    expect(normalizeMcUuid(dashed.toUpperCase())).toBe(dashed);
    expect(normalizeMcUuid(`  ${dashed}  `)).toBe(dashed);
  });

  it("rejects malformed input", () => {
    expect(normalizeMcUuid("")).toBeNull();
    expect(normalizeMcUuid("notauuid")).toBeNull();
    expect(normalizeMcUuid(dashed.slice(1))).toBeNull();
    expect(normalizeMcUuid(dashed + "0")).toBeNull();
    expect(normalizeMcUuid(dashed.replace("0", "g"))).toBeNull();
  });
});

describe("isDiscordId", () => {
  it("accepts numeric snowflakes and rejects everything else", () => {
    expect(isDiscordId("80351110224678912")).toBe(true);
    expect(isDiscordId(" 80351110224678912 ")).toBe(true);
    expect(isDiscordId("12345")).toBe(true);
    expect(isDiscordId("1234")).toBe(false);
    expect(isDiscordId("abc123")).toBe(false);
    expect(isDiscordId("")).toBe(false);
  });
});
