import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Pure primitives for campaign API keys (no Prisma, no env), mirroring the
 * GnomePay publisher-token scheme: the bearer credential is `<tokenId>.<secret>`
 * where tokenId is a public row locator and only sha-256(secret) is stored.
 */

export function sha256Hex(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** Mint a campaign API key: a public id prefix plus a high-entropy secret. */
export function mintCampaignApiKey(): { tokenId: string; secret: string; tokenHash: string } {
  const tokenId = "gfm_" + randomBytes(6).toString("hex");
  const secret = randomBytes(24).toString("base64url");
  return { tokenId, secret, tokenHash: sha256Hex(secret) };
}

/** Parse an `Authorization: Bearer <tokenId>.<secret>` header into its parts. */
export function parseBearer(header: string | null): { tokenId: string; secret: string } | null {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? "");
  const raw = m?.[1]?.trim();
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return null;
  return { tokenId: raw.slice(0, dot), secret: raw.slice(dot + 1) };
}

/** Timing-safe compare of two hex digests of equal length. */
export function hashEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Canonical dashed-lowercase form of a Minecraft UUID, or null if malformed.
 *  Accepts dashed or undashed input in any case. */
export function normalizeMcUuid(raw: string): string | null {
  const hex = raw.trim().toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A Discord snowflake: numeric, 5 to 25 digits. */
export function isDiscordId(raw: string): boolean {
  return /^[0-9]{5,25}$/.test(raw.trim());
}
