import "@/lib/server-guard";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/**
 * Two secrets guard the ad serving surface:
 *  - PUBLISHER TOKENS authenticate a serving platform's decide calls. Presented
 *    as `Authorization: Bearer <id>.<secret>`, matched against PublisherToken
 *    rows by a timing-safe compare of sha-256(secret). Multiple active tokens per
 *    publisher allow zero-downtime rotation; revocation is a row flip.
 *  - EVENT TOKENS are an HMAC over a decisionId so the PUBLIC beacon/click
 *    endpoints can't be forged for a decision that was never served. (Idempotency,
 *    not the HMAC, is what stops replay of a beacon that WAS served.)
 */

export function sha256Hex(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** Mint a publisher token: a public id prefix plus a high-entropy secret. */
export function mintPublisherToken(): { id: string; secret: string; tokenHash: string } {
  const id = "pk_" + randomBytes(6).toString("hex");
  const secret = randomBytes(24).toString("base64url");
  return { id, secret, tokenHash: sha256Hex(secret) };
}

/** Parse an `Authorization: Bearer <id>.<secret>` header into its parts. */
export function parseBearer(header: string | null): { id: string; secret: string } | null {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? "");
  const raw = m?.[1]?.trim();
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return null;
  return { id: raw.slice(0, dot), secret: raw.slice(dot + 1) };
}

/** Timing-safe compare of two hex digests of equal length. */
export function hashEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** HMAC-SHA256 (hex) of a decisionId under the event secret. */
export function signEvent(decisionId: string): string {
  return createHmac("sha256", env.adsEventSecret()).update(decisionId).digest("hex");
}

/** Constant-time verify of an event token for a decisionId. */
export function verifyEvent(decisionId: string, token: string): boolean {
  const expected = signEvent(decisionId);
  return hashEquals(expected, token);
}

/** Salted, non-reversible hash of a viewer cookie value (no raw cookie stored). */
export function hashViewer(rawViewerId: string): string {
  return createHash("sha256")
    .update(env.adsViewerSalt())
    .update(":")
    .update(rawViewerId)
    .digest("hex")
    .slice(0, 32);
}
