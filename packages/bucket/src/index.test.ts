import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalBucket, assertSafeKey, verifyLocalSignature } from "./local";
import { needsRemint, presignExpiry, snapToUtcMidnight } from "./window";

const SECRET = "test-secret";

describe("assertSafeKey", () => {
  it("accepts the key shapes the estate actually uses", () => {
    for (const k of ["air/abc123/1.opus", "master/deadbeef.flac", "manifest/gnomeradio/2026-08-03T14.json"]) {
      expect(() => assertSafeKey(k)).not.toThrow();
    }
  });

  it("rejects traversal, absolute paths, and empty segments", () => {
    for (const k of ["../secrets", "air/../../etc/passwd", "/air/x.opus", "air//x.opus", ""]) {
      expect(() => assertSafeKey(k)).toThrow();
    }
  });

  it("rejects keys carrying characters that would need URL escaping", () => {
    for (const k of ["air/x y.opus", "air/x?y.opus", "air/x#y.opus", "air/x%2e%2e"]) {
      expect(() => assertSafeKey(k)).toThrow();
    }
  });
});

describe("presign windows", () => {
  it("snaps to UTC midnight so every listener gets one cache key per day", () => {
    const a = presignExpiry(new Date("2026-08-03T00:00:01.000Z"), 48);
    const b = presignExpiry(new Date("2026-08-03T23:59:59.000Z"), 48);
    expect(a.toISOString()).toBe(b.toISOString());
    expect(snapToUtcMidnight(new Date("2026-08-03T13:37:00Z")).toISOString()).toBe("2026-08-03T00:00:00.000Z");
  });

  it("outlives the longest plausible asset by a wide margin", () => {
    const at = new Date("2026-08-03T23:59:00Z");
    const expiry = presignExpiry(at, 48);
    // Worst case a URL is minted a second before midnight and must still cover a
    // 12 minute track started immediately.
    expect(expiry.getTime() - at.getTime()).toBeGreaterThan(12 * 60 * 1000);
  });

  it("re-mints before a URL is close to expiring", () => {
    const now = new Date("2026-08-03T12:00:00Z");
    expect(needsRemint(new Date("2026-08-03T20:00:00Z"), now, 12)).toBe(true);
    expect(needsRemint(new Date("2026-08-05T00:00:00Z"), now, 12)).toBe(false);
    expect(needsRemint(null, now, 12)).toBe(true);
  });
});

describe("local presigned URLs", () => {
  let root: string;
  let bucket: LocalBucket;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "gnomebucket-"));
    bucket = new LocalBucket({
      driver: "local",
      localRoot: root,
      publicBase: "http://localhost:3000",
      signingSecret: SECRET,
      presignHours: 48,
    });
  });

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("round-trips an object and reports its size", async () => {
    const head = await bucket.put("air/t1/1.opus", new Uint8Array([1, 2, 3, 4]), "audio/ogg");
    expect(head.bytes).toBe(4);
    expect(head.contentType).toBe("audio/ogg");
    expect(await bucket.head("air/t1/1.opus")).not.toBeNull();
    expect(await bucket.head("air/t1/missing.opus")).toBeNull();
  });

  it("mints a URL whose signature verifies", async () => {
    await bucket.put("air/t2/1.opus", "x", "audio/ogg");
    const url = new URL(await bucket.presignGet("air/t2/1.opus"));
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") ?? "";
    expect(verifyLocalSignature(SECRET, "air/t2/1.opus", exp, sig)).toBe(true);
  });

  it("rejects a tampered key, a tampered expiry, and a wrong secret", async () => {
    const url = new URL(await bucket.presignGet("air/t2/1.opus"));
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") ?? "";
    expect(verifyLocalSignature(SECRET, "air/other/1.opus", exp, sig)).toBe(false);
    expect(verifyLocalSignature(SECRET, "air/t2/1.opus", exp + 1, sig)).toBe(false);
    expect(verifyLocalSignature("wrong-secret", "air/t2/1.opus", exp, sig)).toBe(false);
  });

  it("rejects an expired URL", async () => {
    const url = new URL(await bucket.presignGet("air/t2/1.opus"));
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") ?? "";
    const wayLater = new Date((exp + 3600) * 1000);
    expect(verifyLocalSignature(SECRET, "air/t2/1.opus", exp, sig, wayLater)).toBe(false);
  });

  it("gives two callers on the same day the identical URL", async () => {
    const day = new Date("2026-08-03T04:00:00Z");
    const later = new Date("2026-08-03T19:00:00Z");
    const a = await bucket.presignGet("air/t2/1.opus", { windowStart: day });
    const b = await bucket.presignGet("air/t2/1.opus", { windowStart: later });
    expect(a).toBe(b);
  });

  it("refuses to resolve a key that would escape the root", async () => {
    await expect(bucket.put("../escape.txt", "x", "text/plain")).rejects.toThrow();
  });

  it("lists keys under a prefix without leaking the content-type sidecars", async () => {
    await bucket.put("peaks/t3/1.dat", "x", "application/octet-stream");
    const keys = await bucket.list("peaks");
    expect(keys).toContain("peaks/t3/1.dat");
    expect(keys.some((k) => k.endsWith(".type"))).toBe(false);
  });
});
