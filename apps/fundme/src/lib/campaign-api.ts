import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { rateLimit, sweepRateLimits } from "@/lib/ratelimit";
import { money, toMoneyString } from "@/lib/money";
import {
  hashEquals,
  isDiscordId,
  mintCampaignApiKey,
  normalizeMcUuid,
  parseBearer,
  sha256Hex,
} from "@/lib/api-token";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Campaign API (/api/v1): owner-issued, campaign-scoped keys that expose the
 * manage-page view of a campaign's backers over HTTP so creators can recognize
 * backers from plugins/bots (by Minecraft UUID or Discord ID) and automate
 * reward delivery.
 *
 * Scope rules (load-bearing):
 *  - A key acts AS the campaign owner, for its one campaign only. Owners see
 *    real backer identity even for anonymous gifts (established manage-page
 *    behavior); the `anonymous` flag is surfaced so integrators don't
 *    republish it.
 *  - Responses NEVER contain a backer's Discord ID. Discord IDs are accepted
 *    as lookup input only; no owner-facing surface discloses them.
 *  - Unknown identity and known-user-but-not-a-backer are the same 404, so the
 *    API is not a site-membership oracle.
 *  - MC identity (uuid/name) is exposed from ACTIVE MinecraftLinks only, and
 *    lookups resolve ACTIVE links only.
 */

// --- Key auth -----------------------------------------------------------------

export interface ApiKeyContext {
  keyId: string;
  tokenId: string;
  campaign: { id: string; slug: string; ownerId: string; status: string };
}

export type ApiKeyAuth = { ok: true; ctx: ApiKeyContext } | { ok: false; status: number; error: string };

const RATE_LIMIT_PER_MIN = 120;
// Pre-auth gate. Keyed on IP, NOT the caller-asserted tokenId: charging the
// per-key bucket before the secret proves out would let anyone who knows a
// (designed-public) tokenId lock its owner out with garbage secrets, and
// rotating tokenIds would dodge the limiter entirely. Generous ceiling so one
// host running several integrations never trips it before its per-key budgets.
const PRE_AUTH_LIMIT_PER_MIN = 600;
const LAST_USED_STAMP_MS = 60_000;
const SWEEP_INTERVAL_MS = 300_000;

let lastSweep = 0;

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

export async function authenticateApiKey(req: Request): Promise<ApiKeyAuth> {
  // Unauthenticated input mints rate-limit keys here, so evict expired windows
  // periodically or the map grows unbounded (no other caller sweeps).
  const now = Date.now();
  if (now - lastSweep > SWEEP_INTERVAL_MS) {
    lastSweep = now;
    sweepRateLimits();
  }
  const parsed = parseBearer(req.headers.get("authorization"));
  if (!parsed) return { ok: false, status: 401, error: "UNAUTHORIZED" };
  if (!rateLimit(`apiv1:ip:${clientIp(req)}`, PRE_AUTH_LIMIT_PER_MIN, 60_000).ok) {
    return { ok: false, status: 429, error: "RATE_LIMITED" };
  }
  const key = await prisma.campaignApiKey.findUnique({
    where: { tokenId: parsed.tokenId },
    select: {
      id: true,
      tokenId: true,
      tokenHash: true,
      status: true,
      lastUsedAt: true,
      campaign: {
        select: { id: true, slug: true, ownerId: true, status: true, owner: { select: { suspendedAt: true } } },
      },
    },
  });
  if (!key || key.status !== "ACTIVE" || !hashEquals(key.tokenHash, sha256Hex(parsed.secret))) {
    return { ok: false, status: 401, error: "UNAUTHORIZED" };
  }
  // Per-key budget only after the secret proves out (see PRE_AUTH note).
  if (!rateLimit(`apiv1:${key.tokenId}`, RATE_LIMIT_PER_MIN, 60_000).ok) {
    return { ok: false, status: 429, error: "RATE_LIMITED" };
  }
  const site = await prisma.siteSettings.findUnique({ where: { id: 1 }, select: { shutdown: true } });
  if (site?.shutdown) return { ok: false, status: 503, error: "SITE_LOCKED" };
  // A suspended user is locked out of the whole site; their keys stop too
  // (campaign takedown alone misses DRAFT/CLOSED campaigns).
  if (key.campaign.owner.suspendedAt) return { ok: false, status: 403, error: "OWNER_SUSPENDED" };
  if (key.campaign.status === "SUSPENDED") return { ok: false, status: 403, error: "CAMPAIGN_SUSPENDED" };
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > LAST_USED_STAMP_MS) {
    void prisma.campaignApiKey
      .update({ where: { id: key.id }, data: { lastUsedAt: new Date() } })
      .catch(() => {});
  }
  return { ok: true, ctx: { keyId: key.id, tokenId: key.tokenId, campaign: key.campaign } };
}

// --- Issuance / revocation / listing (callers enforce campaign ownership) ------

const MAX_ACTIVE_KEYS = 5;

export async function createCampaignApiKey(
  campaignId: string,
  createdById: string,
  label: string | null,
): Promise<{ ok: true; tokenId: string; plaintext: string } | { ok: false; error: string }> {
  const active = await prisma.campaignApiKey.count({ where: { campaignId, status: "ACTIVE" } });
  if (active >= MAX_ACTIVE_KEYS) {
    return { ok: false, error: `This campaign already has ${MAX_ACTIVE_KEYS} active keys. Revoke one first.` };
  }
  const minted = mintCampaignApiKey();
  await prisma.campaignApiKey.create({
    data: { campaignId, tokenId: minted.tokenId, tokenHash: minted.tokenHash, label, createdById },
  });
  return { ok: true, tokenId: minted.tokenId, plaintext: `${minted.tokenId}.${minted.secret}` };
}

/** Flip an ACTIVE key to REVOKED. Returns false when it was already revoked. */
export async function revokeCampaignApiKey(keyId: string): Promise<boolean> {
  const r = await prisma.campaignApiKey.updateMany({
    where: { id: keyId, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt: new Date() },
  });
  return r.count > 0;
}

export interface ApiKeyRow {
  id: string;
  tokenId: string;
  label: string | null;
  status: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listCampaignApiKeys(campaignId: string): Promise<ApiKeyRow[]> {
  const rows = await prisma.campaignApiKey.findMany({
    where: { campaignId },
    orderBy: { createdAt: "desc" },
    select: { id: true, tokenId: true, label: true, status: true, createdAt: true, lastUsedAt: true },
  });
  return rows.map((k) => ({
    id: k.id,
    tokenId: k.tokenId,
    label: k.label,
    status: k.status,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
  }));
}

// --- Identity resolution --------------------------------------------------------

export type IdentityResolution =
  | { kind: "invalid" }
  | { kind: "none" }
  | { kind: "notFound" }
  | { kind: "found"; userId: string };

/** Resolve exactly one of mc_uuid / discord_id to a site user. Stored MC UUIDs
 *  are matched case-insensitively in dashed or undashed form (DCAPI casing is
 *  not guaranteed; see roles.ts). */
export async function resolveBackerIdentity(
  mcUuidRaw: string | null,
  discordIdRaw: string | null,
): Promise<IdentityResolution> {
  if (mcUuidRaw != null && discordIdRaw != null) return { kind: "invalid" };
  if (mcUuidRaw != null) {
    const dashed = normalizeMcUuid(mcUuidRaw);
    if (!dashed) return { kind: "invalid" };
    const undashed = dashed.replace(/-/g, "");
    const link = await prisma.minecraftLink.findFirst({
      where: {
        status: "ACTIVE",
        OR: [
          { uuid: { equals: dashed, mode: "insensitive" } },
          { uuid: { equals: undashed, mode: "insensitive" } },
        ],
      },
      select: { userId: true },
    });
    return link ? { kind: "found", userId: link.userId } : { kind: "notFound" };
  }
  if (discordIdRaw != null) {
    if (!isDiscordId(discordIdRaw)) return { kind: "invalid" };
    const user = await prisma.user.findUnique({ where: { discordId: discordIdRaw.trim() }, select: { id: true } });
    return user ? { kind: "found", userId: user.id } : { kind: "notFound" };
  }
  return { kind: "none" };
}

// --- Serialization ---------------------------------------------------------------

export const apiContributionSelect = {
  id: true,
  gross: true,
  net: true,
  message: true,
  anonymous: true,
  refundedAt: true,
  fulfilledAt: true,
  createdAt: true,
  rewardTier: { select: { id: true, title: true } },
  contributor: {
    select: { id: true, name: true, minecraftLink: { select: { uuid: true, playerName: true, status: true } } },
  },
} satisfies Prisma.ContributionSelect;

type ApiContributionRow = Prisma.ContributionGetPayload<{ select: typeof apiContributionSelect }>;

export interface ApiBackerIdentity {
  name: string;
  mcUuid: string | null;
  mcName: string | null;
}

function identityOf(contributor: ApiContributionRow["contributor"]): ApiBackerIdentity {
  const link = contributor.minecraftLink?.status === "ACTIVE" ? contributor.minecraftLink : null;
  return {
    name: link?.playerName || contributor.name?.trim() || "A gnome",
    mcUuid: link?.uuid ?? null,
    mcName: link?.playerName ?? null,
  };
}

export interface ApiContribution {
  id: string;
  createdAt: string;
  gross: string;
  net: string;
  message: string | null;
  anonymous: boolean;
  refunded: boolean;
  refundedAt: string | null;
  reward: { tierId: string; title: string; delivered: boolean; deliveredAt: string | null } | null;
  backer?: ApiBackerIdentity;
}

export function serializeContribution(ct: ApiContributionRow, opts?: { includeBacker?: boolean }): ApiContribution {
  const out: ApiContribution = {
    id: ct.id,
    createdAt: ct.createdAt.toISOString(),
    gross: toMoneyString(money(ct.gross.toString())),
    net: toMoneyString(money(ct.net.toString())),
    message: ct.message,
    anonymous: ct.anonymous,
    refunded: ct.refundedAt != null,
    refundedAt: ct.refundedAt?.toISOString() ?? null,
    reward: ct.rewardTier
      ? {
          tierId: ct.rewardTier.id,
          title: ct.rewardTier.title,
          delivered: ct.fulfilledAt != null,
          deliveredAt: ct.fulfilledAt?.toISOString() ?? null,
        }
      : null,
  };
  if (opts?.includeBacker) out.backer = identityOf(ct.contributor);
  return out;
}

// --- Backer aggregation ------------------------------------------------------------

export interface ApiBackerReward {
  contributionId: string;
  tierId: string;
  title: string;
  claimedAt: string;
  delivered: boolean;
  deliveredAt: string | null;
  refunded: boolean;
}

export interface ApiBackerSummary extends ApiBackerIdentity {
  // True when EVERY gift from this backer was anonymous: they never appear on
  // the public page, so integrators must not recognize them publicly either.
  anonymous: boolean;
  totalGross: string;
  totalNet: string;
  contributionCount: number; // non-refunded
  firstContributedAt: string | null;
  lastContributedAt: string | null;
  rewards: ApiBackerReward[];
}

const backerIdentitySelect = {
  id: true,
  name: true,
  minecraftLink: { select: { uuid: true, playerName: true, status: true } },
} satisfies Prisma.UserSelect;

type BackerIdentityRow = Prisma.UserGetPayload<{ select: typeof backerIdentitySelect }>;

const rewardClaimSelect = {
  id: true,
  contributorId: true,
  createdAt: true,
  fulfilledAt: true,
  refundedAt: true,
  rewardTier: { select: { id: true, title: true } },
} satisfies Prisma.ContributionSelect;

type RewardClaimRow = Prisma.ContributionGetPayload<{ select: typeof rewardClaimSelect }>;

function toBackerReward(ct: RewardClaimRow): ApiBackerReward {
  return {
    contributionId: ct.id,
    tierId: ct.rewardTier!.id,
    title: ct.rewardTier!.title,
    claimedAt: ct.createdAt.toISOString(),
    delivered: ct.fulfilledAt != null,
    deliveredAt: ct.fulfilledAt?.toISOString() ?? null,
    refunded: ct.refundedAt != null,
  };
}

export interface ApiBackersPage {
  items: ApiBackerSummary[];
  nextCursor: string | null;
}

/** Distinct backers (non-refunded) of a campaign, keyset-paginated by an opaque
 *  cursor. Backers whose every contribution was refunded are excluded. */
export async function listBackersPage(
  campaignId: string,
  cursor: string | null,
  limit: number,
): Promise<ApiBackersPage> {
  const take = clampLimit(limit);
  const groups = await prisma.contribution.groupBy({
    by: ["contributorId"],
    where: { campaignId, refundedAt: null, ...(cursor ? { contributorId: { gt: cursor } } : {}) },
    _sum: { gross: true, net: true },
    _count: { _all: true },
    _min: { createdAt: true },
    _max: { createdAt: true },
    orderBy: { contributorId: "asc" },
    take: take + 1,
  });
  const hasMore = groups.length > take;
  const page = hasMore ? groups.slice(0, take) : groups;
  const ids = page.map((g) => g.contributorId);
  const [users, claims, publicGroups] = ids.length
    ? await Promise.all([
        prisma.user.findMany({ where: { id: { in: ids } }, select: backerIdentitySelect }),
        prisma.contribution.findMany({
          where: { campaignId, contributorId: { in: ids }, rewardTierId: { not: null } },
          orderBy: { createdAt: "asc" },
          select: rewardClaimSelect,
        }),
        // Backers with at least one NON-anonymous gift are publicly associated
        // with the campaign; everyone else gets anonymous: true on the summary.
        prisma.contribution.groupBy({
          by: ["contributorId"],
          where: { campaignId, contributorId: { in: ids }, anonymous: false },
        }),
      ])
    : [[] as BackerIdentityRow[], [] as RewardClaimRow[], [] as { contributorId: string }[]];
  const publiclyKnown = new Set(publicGroups.map((g) => g.contributorId));
  const userById = new Map(users.map((u) => [u.id, u]));
  const claimsByUser = new Map<string, ApiBackerReward[]>();
  for (const ct of claims) {
    const list = claimsByUser.get(ct.contributorId) ?? [];
    list.push(toBackerReward(ct));
    claimsByUser.set(ct.contributorId, list);
  }
  const items: ApiBackerSummary[] = page.map((g) => {
    const u = userById.get(g.contributorId);
    const identity: ApiBackerIdentity = u
      ? identityOf(u)
      : { name: "A gnome", mcUuid: null, mcName: null };
    return {
      ...identity,
      anonymous: !publiclyKnown.has(g.contributorId),
      totalGross: toMoneyString(money(g._sum.gross?.toString() ?? "0")),
      totalNet: toMoneyString(money(g._sum.net?.toString() ?? "0")),
      contributionCount: g._count._all,
      firstContributedAt: g._min.createdAt?.toISOString() ?? null,
      lastContributedAt: g._max.createdAt?.toISOString() ?? null,
      rewards: claimsByUser.get(g.contributorId) ?? [],
    };
  });
  return { items, nextCursor: hasMore && page.length > 0 ? page[page.length - 1].contributorId : null };
}

export interface ApiBackerLookup {
  backer: ApiBackerSummary;
  contributions: ApiContribution[];
}

/** Everything the campaign knows about one backer, or null if they never
 *  contributed to it. Totals exclude refunded gifts; the contribution list
 *  includes them, flagged. */
export async function lookupBacker(campaignId: string, userId: string): Promise<ApiBackerLookup | null> {
  const rows = await prisma.contribution.findMany({
    where: { campaignId, contributorId: userId },
    orderBy: { createdAt: "asc" },
    select: apiContributionSelect,
  });
  if (rows.length === 0) return null;
  const active = rows.filter((ct) => ct.refundedAt == null);
  const totalGross = active.reduce((acc, ct) => acc.plus(money(ct.gross.toString())), money("0"));
  const totalNet = active.reduce((acc, ct) => acc.plus(money(ct.net.toString())), money("0"));
  const rewards: ApiBackerReward[] = rows
    .filter((ct) => ct.rewardTier)
    .map((ct) => ({
      contributionId: ct.id,
      tierId: ct.rewardTier!.id,
      title: ct.rewardTier!.title,
      claimedAt: ct.createdAt.toISOString(),
      delivered: ct.fulfilledAt != null,
      deliveredAt: ct.fulfilledAt?.toISOString() ?? null,
      refunded: ct.refundedAt != null,
    }));
  return {
    backer: {
      ...identityOf(rows[0].contributor),
      anonymous: rows.every((ct) => ct.anonymous),
      totalGross: toMoneyString(totalGross),
      totalNet: toMoneyString(totalNet),
      contributionCount: active.length,
      firstContributedAt: active[0]?.createdAt.toISOString() ?? null,
      lastContributedAt: active[active.length - 1]?.createdAt.toISOString() ?? null,
      rewards,
    },
    contributions: rows.map((ct) => serializeContribution(ct)),
  };
}

// --- Shared route plumbing -----------------------------------------------------------

export const API_MAX_PAGE = 200;
export const API_DEFAULT_PAGE = 100;

export function clampLimit(raw: number): number {
  const n = Math.trunc(raw);
  if (!Number.isFinite(n) || n < 1) return API_DEFAULT_PAGE;
  return Math.min(n, API_MAX_PAGE);
}
