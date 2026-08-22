import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { mintPublisherToken, parseBearer, sha256Hex, hashEquals } from "./token";
import { DEFAULT_PLACEMENTS, zoneId } from "./placements";
import { PARTNER_PAYOUT_DELAY_HOURS } from "./constants";

/**
 * Publisher registry helpers + the decide-path token authenticator. A publisher
 * presents `Authorization: Bearer <id>.<secret>`; we look up the token row by its
 * public id and timing-safe compare sha-256(secret). Multiple ACTIVE tokens per
 * publisher enable zero-downtime rotation; revoking is a status flip.
 */

export interface AuthedPublisher {
  id: string;
  slug: string;
  tokenId: string;
}

export async function authenticatePublisher(req: Request): Promise<AuthedPublisher | null> {
  const parsed = parseBearer(req.headers.get("authorization"));
  if (!parsed) return null;
  const token = await prisma.publisherToken.findUnique({
    where: { id: parsed.id },
    include: { publisher: true },
  });
  if (!token || token.status !== "ACTIVE") return null;
  if (token.publisher.status !== "ACTIVE") return null;
  if (!hashEquals(token.tokenHash, sha256Hex(parsed.secret))) return null;

  // Best-effort last-used stamp (don't block the hot path on it).
  void prisma.publisherToken.update({ where: { id: token.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return { id: token.publisher.id, slug: token.publisher.slug, tokenId: token.id };
}

/** Create a publisher and its first token; returns the one-time plaintext token. */
export async function createPublisherWithToken(data: {
  slug: string;
  name: string;
  kind: "FIRST_PARTY" | "PARTNER";
  status: "PENDING" | "ACTIVE" | "PAUSED";
  payoutKind: "PLAYER" | "FIRM";
  payoutAccountId: number;
  payoutRef: string;
  payoutDelayHours?: number;
  baseUrl?: string | null;
}): Promise<{ publisherId: string; token: string }> {
  const minted = mintPublisherToken();
  const publisher = await prisma.publisher.create({
    data: {
      slug: data.slug,
      name: data.name,
      kind: data.kind,
      status: data.status,
      payoutKind: data.payoutKind,
      payoutAccountId: data.payoutAccountId,
      payoutRef: data.payoutRef,
      payoutDelayHours: data.payoutDelayHours ?? 0,
      baseUrl: data.baseUrl ?? null,
      tokens: { create: { id: minted.id, tokenHash: minted.tokenHash, label: "initial" } },
    },
  });
  return { publisherId: publisher.id, token: `${minted.id}.${minted.secret}` };
}

/** Rotate: mint a new active token for a publisher; returns the plaintext. */
export async function addPublisherToken(publisherId: string, label?: string): Promise<string> {
  const minted = mintPublisherToken();
  await prisma.publisherToken.create({
    data: { id: minted.id, publisherId, tokenHash: minted.tokenHash, label: label ?? null },
  });
  return `${minted.id}.${minted.secret}`;
}

// --- Self-serve partner onboarding ---

/** Slugs a self-serve applicant may never take (first-party sites, routes, brand). */
const RESERVED_SLUGS = new Set([
  "stats", "stack", "gnomepay", "gnomebeacon", "gnomecorp", "gnomestats", "gnomestack",
  "gnomefundme", "gnomestakes", "vintagegnome", "admin", "api", "ads", "unit", "www",
  "app", "assets", "static", "new", "edit", "publishers", "publisher",
]);

/** Normalize a site name into a candidate slug (lowercase, a-z0-9, single hyphens). */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** A free, non-reserved slug derived from a base, appending -2, -3, ... on collision. */
async function uniqueSlug(base: string): Promise<string> {
  const root = slugify(base) || "site";
  for (let n = 0; n < 100; n++) {
    const candidate = n === 0 ? root : `${root}-${n + 1}`.slice(0, 40);
    if (RESERVED_SLUGS.has(candidate)) continue;
    const taken = await prisma.publisher.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!taken) return candidate;
  }
  // Practically unreachable; fall back to a random suffix.
  return `${root}-${Math.abs(hashString(base + root)) % 100000}`.slice(0, 40);
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

export interface PartnerApplication {
  ownerIdentityId: string;
  name: string;
  baseUrl: string;
  payoutRef: string; // display label of the default destination (the applicant's linked player name)
  pendingPayoutFirm?: string | null; // set if they requested a firm destination (admin verifies at approval)
  contactNote?: string | null;
}

/**
 * Create a PENDING partner publisher owned by the applicant, plus its four standard
 * ad units. It does not serve until an admin verifies the site + payout account and
 * activates it. Flat 50/50 (revShareBps default) like every publisher.
 */
export async function createPartnerApplication(app: PartnerApplication, now: Date = new Date()) {
  const slug = await uniqueSlug(app.name);
  const publisher = await prisma.publisher.create({
    data: {
      slug,
      name: app.name,
      kind: "PARTNER",
      status: "PENDING",
      payoutKind: "PLAYER",
      payoutAccountId: 0, // resolved + verified by an admin at approval
      payoutRef: app.payoutRef,
      pendingPayoutFirm: app.pendingPayoutFirm ?? null,
      payoutDelayHours: PARTNER_PAYOUT_DELAY_HOURS, // hold partner earnings before paying
      baseUrl: app.baseUrl,
      ownerIdentityId: app.ownerIdentityId,
      contactNote: app.contactNote ?? null,
      appliedAt: now,
    },
  });
  await prisma.zone.createMany({
    data: DEFAULT_PLACEMENTS.map((p) => ({
      id: zoneId(slug, p.key),
      publisherId: publisher.id,
      name: p.name,
      placement: p.enum,
      width: p.width,
      height: p.height,
    })),
  });
  return publisher;
}

/**
 * Admin approval: set the VERIFIED payout account (with its resolved display label)
 * and go ACTIVE (starts serving). Clears any pending firm request, since the
 * destination is now decided. Only ever called with an account id that a resolver
 * in payout-destination.ts confirmed.
 */
export async function activatePartner(
  publisherId: string,
  payoutAccountId: number,
  payoutKind: "PLAYER" | "FIRM",
  payoutRef?: string,
) {
  // Belt-and-suspenders: a row must never reach ACTIVE with an unresolved account.
  // Callers only pass a resolver-verified id, but refuse a bad one rather than serve
  // and then attempt a transfer to account 0.
  if (!Number.isInteger(payoutAccountId) || payoutAccountId <= 0) {
    throw new Error(`activatePartner: refusing to activate ${publisherId} with a non-positive payout account id (${payoutAccountId}).`);
  }
  return prisma.publisher.update({
    where: { id: publisherId },
    // Ensure the partner hold is set even on rows created before it was introduced.
    data: {
      status: "ACTIVE",
      payoutAccountId,
      payoutKind,
      payoutDelayHours: PARTNER_PAYOUT_DELAY_HOURS,
      reviewNote: null,
      pendingPayoutFirm: null,
      ...(payoutRef ? { payoutRef } : {}),
    },
  });
}
