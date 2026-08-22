import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { parseCoverPos, type CoverPos } from "@/lib/cover";
import { levelForXp } from "@/lib/xp";
import { resolveColor, resolveEffect } from "@/lib/cosmetics";
import { Prisma } from "@/generated/prisma/client";
import { rankCampaigns, MOMENTUM_WINDOW_DAYS, type CampaignSort, type RankSignals } from "@/lib/discovery";

/**
 * Read helpers + view models for campaigns. All read-only; write paths live in
 * src/lib/actions/campaigns.ts and src/lib/actions/contribute.ts.
 */

/** URL-safe slug base from a title (uniqueness is ensured by the create action). */
export function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return base || "campaign";
}

export type { CampaignSort } from "@/lib/discovery";

export interface CampaignCard {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  coverImageUrl: string | null;
  coverPos: CoverPos; // cover-image framing (focal point + zoom); defaults to centered
  goalAmount: string | null;
  raisedGross: string;
  contributorCount: number;
  featured: boolean;
  status: string;
  ownerName: string;
  ownerId: string;
  ownerCosmetics: NameCosmetics;
  pct: number | null; // funded percent (capped 100), null if open-ended
  createdAt: string; // ISO; drives the "New" badge
  deadline: string | null; // ISO; drives "days left" (campaigns rarely set one)
}

/** Equipped + unlock-resolved name styling for a user. */
export interface NameCosmetics {
  level: number;
  color: string | null; // resolved cosmetic id or null (plain)
  effect: string | null;
  featuredBadgeId: string | null;
}

function ownerDisplay(owner: { name: string | null; minecraftLink: { playerName: string } | null }): string {
  return owner.minecraftLink?.playerName || owner.name?.trim() || "A gnome";
}

const userCosmeticSelect = {
  xp: true,
  nameColor: true,
  nameEffect: true,
  featuredBadge: true,
} satisfies Prisma.UserSelect;

function toCosmetics(u: { xp: number; nameColor: string | null; nameEffect: string | null; featuredBadge: string | null }): NameCosmetics {
  const level = levelForXp(u.xp);
  return {
    level,
    color: resolveColor(u.nameColor, level),
    effect: resolveEffect(u.nameEffect, level),
    featuredBadgeId: u.featuredBadge,
  };
}

function pctOf(raisedGross: Decimal, goal: Decimal | null): number | null {
  if (!goal || goal.lte(0)) return null;
  return Math.min(100, Math.round(raisedGross.div(goal).times(100).toNumber()));
}

const cardOwnerSelect = {
  id: true,
  name: true,
  ...userCosmeticSelect,
  minecraftLink: { select: { playerName: true } },
} satisfies Prisma.UserSelect;

function toCard(c: {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  coverImageUrl: string | null;
  coverPos: string | null;
  goalAmount: Prisma.Decimal | null;
  raisedGross: Prisma.Decimal;
  contributorCount: number;
  featured: boolean;
  status: string;
  createdAt: Date;
  deadline: Date | null;
  owner: {
    id: string;
    name: string | null;
    xp: number;
    nameColor: string | null;
    nameEffect: string | null;
    featuredBadge: string | null;
    minecraftLink: { playerName: string } | null;
  };
}): CampaignCard {
  const raised = money(c.raisedGross.toString());
  const goal = c.goalAmount ? money(c.goalAmount.toString()) : null;
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    summary: c.summary,
    category: c.category,
    coverImageUrl: c.coverImageUrl,
    coverPos: parseCoverPos(c.coverPos),
    goalAmount: goal ? toMoneyString(goal) : null,
    raisedGross: toMoneyString(raised),
    contributorCount: c.contributorCount,
    featured: c.featured,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    deadline: c.deadline ? c.deadline.toISOString() : null,
    ownerName: ownerDisplay(c.owner),
    ownerId: c.owner.id,
    ownerCosmetics: toCosmetics(c.owner),
    pct: pctOf(raised, goal),
  };
}

const cardSelect = {
  id: true,
  slug: true,
  title: true,
  summary: true,
  category: true,
  coverImageUrl: true,
  coverPos: true,
  goalAmount: true,
  raisedGross: true,
  contributorCount: true,
  featured: true,
  status: true,
  createdAt: true,
  deadline: true,
  owner: { select: cardOwnerSelect },
} satisfies Prisma.CampaignSelect;

/** A bounded candidate pool to rank in-process. At GnomeFundMe's scale this
 *  comfortably covers every active campaign; beyond it the pool is capped. */
const RANK_CANDIDATE_CAP = 600;

/** Browse/search public (ACTIVE) campaigns, ranked for discovery. */
export async function listCampaigns(opts: {
  category?: string;
  q?: string;
  sort?: CampaignSort;
  take?: number;
} = {}): Promise<CampaignCard[]> {
  const { category, q, sort = "trending", take = 48 } = opts;
  // Exclude ACCOUNT campaigns (the Government Relief drive): they are shown only via
  // the combined home-page card, never as individual cards in the discovery rails.
  const where: Prisma.CampaignWhereInput = { status: "ACTIVE", beneficiaryType: { not: "ACCOUNT" } };
  if (category) where.category = category;
  if (q && q.trim()) {
    where.OR = [
      { title: { contains: q.trim(), mode: "insensitive" } },
      { summary: { contains: q.trim(), mode: "insensitive" } },
    ];
  }

  // "newest" is strictly chronological - no scoring, no cover bonus.
  if (sort === "newest") {
    const rows = await prisma.campaign.findMany({ where, orderBy: [{ createdAt: "desc" }], take, select: cardSelect });
    return rows.map(toCard);
  }

  // "trending" / "most-raised" are scored in-process so we can fold in recent
  // contribution momentum (trending) and the hidden cover-image bonus. Pull a
  // bounded candidate pool ordered by the cheapest relevant key, then rank.
  const candidates = await prisma.campaign.findMany({
    where,
    orderBy: sort === "most-raised" ? [{ raisedGross: "desc" }] : [{ createdAt: "desc" }],
    take: Math.max(take, RANK_CANDIDATE_CAP),
    select: { ...cardSelect, createdAt: true },
  });
  if (candidates.length === 0) return [];

  // Per-candidate backer signals from the Contribution table, counted as DISTINCT
  // contributors and EXCLUDING the owner's own gifts. This is what makes trending
  // resist gaming: one account's repeated small gifts (or an owner self-funding)
  // count as a single backer, not many. Two windows: lifetime and recent.
  const ids = candidates.map((c) => c.id);
  const cutoff = new Date(Date.now() - MOMENTUM_WINDOW_DAYS * 86_400_000);
  const [lifetimeRows, recentRows] = await Promise.all([
    prisma.$queryRaw<{ id: string; backers: number }[]>`
      SELECT c."campaignId" AS id, COUNT(DISTINCT c."contributorId")::int AS backers
      FROM "Contribution" c JOIN "Campaign" camp ON camp.id = c."campaignId"
      WHERE c."campaignId" IN (${Prisma.join(ids)}) AND c."refundedAt" IS NULL AND c."contributorId" <> camp."ownerId"
      GROUP BY c."campaignId"`,
    prisma.$queryRaw<{ id: string; backers: number; gross: number }[]>`
      SELECT c."campaignId" AS id, COUNT(DISTINCT c."contributorId")::int AS backers, COALESCE(SUM(c.gross), 0)::float AS gross
      FROM "Contribution" c JOIN "Campaign" camp ON camp.id = c."campaignId"
      WHERE c."campaignId" IN (${Prisma.join(ids)}) AND c."refundedAt" IS NULL AND c."contributorId" <> camp."ownerId" AND c."createdAt" >= ${cutoff}
      GROUP BY c."campaignId"`,
  ]);
  const backersById = new Map(lifetimeRows.map((r) => [r.id, r.backers]));
  const recentById = new Map(recentRows.map((r) => [r.id, { backers: r.backers, gross: r.gross }]));

  const nowMs = Date.now();
  const signals: RankSignals[] = candidates.map((c) => ({
    id: c.id,
    raisedGross: Number(c.raisedGross.toString()),
    backers: backersById.get(c.id) ?? 0,
    coverImageUrl: c.coverImageUrl,
    featured: c.featured,
    createdAtMs: c.createdAt.getTime(),
    recentGross: recentById.get(c.id)?.gross ?? 0,
    recentBackers: recentById.get(c.id)?.backers ?? 0,
  }));
  const byId = new Map(candidates.map((c) => [c.id, c]));
  return rankCampaigns(signals, sort, nowMs)
    .slice(0, take)
    .map((s) => toCard(byId.get(s.id)!));
}

/** Featured / trending campaigns for the landing page. */
export async function featuredCampaigns(take = 6): Promise<CampaignCard[]> {
  const rows = await prisma.campaign.findMany({
    where: { status: "ACTIVE", featured: true, beneficiaryType: { not: "ACCOUNT" } },
    orderBy: [{ raisedGross: "desc" }, { createdAt: "desc" }],
    take,
    select: cardSelect,
  });
  return rows.map(toCard);
}

/** Recent contribution activity across active campaigns, for the home feed.
 *  Respects per-contribution anonymity. */
export interface ActivityItem {
  campaignSlug: string;
  campaignTitle: string;
  backer: string; // "Someone" when the contribution is anonymous
  amount: string;
  at: string; // ISO timestamp
}

export async function recentActivity(take = 8): Promise<ActivityItem[]> {
  const rows = await prisma.contribution.findMany({
    // Exclude the Government Relief drive: it lives in its own combined card, so its
    // gifts don't surface as separate items in the global activity feed.
    where: { refundedAt: null, campaign: { status: "ACTIVE", beneficiaryType: { not: "ACCOUNT" } } },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      gross: true,
      anonymous: true,
      createdAt: true,
      campaign: { select: { slug: true, title: true } },
      contributor: { select: { name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });
  return rows.map((r) => ({
    campaignSlug: r.campaign.slug,
    campaignTitle: r.campaign.title,
    backer: r.anonymous ? "Someone" : ownerDisplay(r.contributor),
    amount: toMoneyString(money(r.gross.toString())),
    at: r.createdAt.toISOString(),
  }));
}

/** Active-campaign counts per category, for the browse-by-category nav. */
export async function categoryCounts(): Promise<Record<string, number>> {
  const rows = await prisma.campaign.groupBy({ by: ["category"], where: { status: "ACTIVE", beneficiaryType: { not: "ACCOUNT" } }, _count: true });
  return Object.fromEntries(rows.map((r) => [r.category, r._count]));
}

export interface RewardTierView {
  id: string;
  title: string;
  description: string;
  minAmount: string;
  limit: number | null;
  claimed: number;
  soldOut: boolean;
}

function toTierView(t: {
  id: string;
  title: string;
  description: string;
  minAmount: Prisma.Decimal;
  limit: number | null;
  claimed: number;
}): RewardTierView {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    minAmount: toMoneyString(money(t.minAmount.toString())),
    limit: t.limit,
    claimed: t.claimed,
    soldOut: t.limit != null && t.claimed >= t.limit,
  };
}

export interface CampaignDetail extends CampaignCard {
  ended: boolean;
  rewardTiers: RewardTierView[];
  story: string;
  raisedNet: string;
  beneficiaryType: string;
  payoutName: string | null;
  deadline: string | null;
  createdAt: string;
  ownerId: string;
  ownerUuid: string | null;
  suspendedReason: string | null; // shown to the owner when status is SUSPENDED
  updates: { id: string; title: string | null; body: string; createdAt: string }[];
  contributions: {
    id: string;
    name: string;
    uuid: string | null;
    gross: string;
    message: string | null;
    anonymous: boolean;
    createdAt: string;
    contributorId: string | null; // null when anonymous (used for top-3 rank lookup)
    cosmetics: NameCosmetics | null; // null when anonymous
  }[];
}

/** Full campaign view by slug, including updates + recent contributions. */
export async function getCampaignBySlug(slug: string): Promise<CampaignDetail | null> {
  const c = await prisma.campaign.findUnique({
    where: { slug },
    select: {
      ...cardSelect,
      story: true,
      raisedNet: true,
      beneficiaryType: true,
      payoutName: true,
      deadline: true,
      createdAt: true,
      ownerId: true,
      suspendedReason: true,
      owner: { select: { ...cardOwnerSelect, minecraftLink: { select: { playerName: true, uuid: true } } } },
      rewardTiers: { orderBy: [{ minAmount: "asc" }, { sortOrder: "asc" }], select: { id: true, title: true, description: true, minAmount: true, limit: true, claimed: true } },
      updates: { orderBy: { createdAt: "desc" }, take: 30, select: { id: true, title: true, body: true, createdAt: true } },
      contributions: {
        orderBy: { createdAt: "desc" },
        take: 40,
        select: {
          id: true,
          gross: true,
          message: true,
          anonymous: true,
          createdAt: true,
          contributor: { select: { id: true, name: true, ...userCosmeticSelect, minecraftLink: { select: { playerName: true, uuid: true } } } },
        },
      },
    },
  });
  if (!c) return null;

  const card = toCard(c);
  return {
    ...card,
    ended: c.deadline ? c.deadline.getTime() < Date.now() : false,
    rewardTiers: c.rewardTiers.map(toTierView),
    story: c.story,
    raisedNet: toMoneyString(money(c.raisedNet.toString())),
    beneficiaryType: c.beneficiaryType,
    payoutName: c.payoutName,
    deadline: c.deadline ? c.deadline.toISOString() : null,
    createdAt: c.createdAt.toISOString(),
    ownerId: c.ownerId,
    ownerUuid: c.owner.minecraftLink?.uuid ?? null,
    suspendedReason: c.suspendedReason,
    updates: c.updates.map((u) => ({ id: u.id, title: u.title, body: u.body, createdAt: u.createdAt.toISOString() })),
    contributions: c.contributions.map((ct) => {
      const anon = ct.anonymous;
      const name = anon
        ? "Anonymous"
        : ct.contributor.minecraftLink?.playerName || ct.contributor.name?.trim() || "A gnome";
      return {
        id: ct.id,
        name,
        uuid: anon ? null : ct.contributor.minecraftLink?.uuid ?? null,
        gross: toMoneyString(money(ct.gross.toString())),
        message: ct.message,
        anonymous: anon,
        createdAt: ct.createdAt.toISOString(),
        contributorId: anon ? null : ct.contributor.id,
        cosmetics: anon ? null : toCosmetics(ct.contributor),
      };
    }),
  };
}

export interface CampaignEditData {
  id: string;
  slug: string;
  title: string;
  summary: string;
  story: string;
  category: string;
  coverImageUrl: string | null;
  coverPos: CoverPos;
  goalAmount: string | null;
  deadline: string | null; // "YYYY-MM-DD" for <input type="date">
  status: string;
}

/** Editable fields for an owner's campaign. Returns null if missing or not owned. */
export async function getCampaignForEdit(slug: string, userId: string): Promise<CampaignEditData | null> {
  const c = await prisma.campaign.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      ownerId: true,
      title: true,
      summary: true,
      story: true,
      category: true,
      coverImageUrl: true,
      coverPos: true,
      goalAmount: true,
      deadline: true,
      status: true,
    },
  });
  if (!c || c.ownerId !== userId) return null;
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    summary: c.summary,
    story: c.story,
    category: c.category,
    coverImageUrl: c.coverImageUrl,
    coverPos: parseCoverPos(c.coverPos),
    goalAmount: c.goalAmount ? toMoneyString(money(c.goalAmount.toString())) : null,
    // Stored as end-of-day UTC; slice the UTC date back to the YYYY-MM-DD the owner entered.
    deadline: c.deadline ? c.deadline.toISOString().slice(0, 10) : null,
    status: c.status,
  };
}

/** Campaigns owned by a user, with live escrow balance, for the creator dashboard. */
export async function getMyCampaigns(userId: string): Promise<
  (CampaignCard & { escrow: string; raisedNet: string; rewardTiers: RewardTierView[] })[]
> {
  const rows = await prisma.campaign.findMany({
    where: { ownerId: userId },
    orderBy: { createdAt: "desc" },
    select: {
      ...cardSelect,
      raisedNet: true,
      rewardTiers: { orderBy: [{ minAmount: "asc" }, { sortOrder: "asc" }], select: { id: true, title: true, description: true, minAmount: true, limit: true, claimed: true } },
    },
  });
  if (rows.length === 0) return [];

  // Live escrow balances (CAMPAIGN ledger accounts) in one query.
  const keys = rows.map((r) => `CAMPAIGN:${r.id}`);
  const accts = await prisma.ledgerAccount.findMany({
    where: { key: { in: keys } },
    select: { key: true, balance: true },
  });
  const escrowByKey = new Map(accts.map((a) => [a.key!, money(a.balance.toString())]));

  return rows.map((r) => ({
    ...toCard(r),
    raisedNet: toMoneyString(money(r.raisedNet.toString())),
    escrow: toMoneyString(escrowByKey.get(`CAMPAIGN:${r.id}`) ?? new Decimal(0)),
    rewardTiers: r.rewardTiers.map(toTierView),
  }));
}

/** Contributions a user has made, for their My Contributions dashboard. */
export interface MyContribution {
  id: string;
  campaignTitle: string;
  campaignSlug: string;
  gross: string;
  net: string;
  rewardTitle: string | null;
  refunded: boolean;
  createdAt: string;
}

export async function getMyContributions(userId: string): Promise<MyContribution[]> {
  const rows = await prisma.contribution.findMany({
    where: { contributorId: userId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      gross: true,
      net: true,
      refundedAt: true,
      createdAt: true,
      campaign: { select: { title: true, slug: true } },
      rewardTier: { select: { title: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    campaignTitle: r.campaign.title,
    campaignSlug: r.campaign.slug,
    gross: toMoneyString(money(r.gross.toString())),
    net: toMoneyString(money(r.net.toString())),
    rewardTitle: r.rewardTier?.title ?? null,
    refunded: r.refundedAt != null,
    createdAt: r.createdAt.toISOString(),
  }));
}

// --- Owner management view (who donated + reward fulfillment) ---

/** A single donation as seen by the campaign owner. Unlike the public view, the
 *  owner sees the real backer even when they gave anonymously (the `anonymous`
 *  flag is surfaced so the UI can note it). They need it to deliver rewards. */
export interface ManageBacker {
  id: string; // contribution id
  contributorId: string;
  name: string; // real display name (owner sees through anonymity)
  uuid: string | null; // linked Minecraft account, for reward delivery
  anonymous: boolean; // backer asked to be hidden on the public page
  gross: string;
  net: string;
  message: string | null;
  rewardTierId: string | null;
  rewardTitle: string | null;
  refunded: boolean;
  fulfilledAt: string | null; // ISO when the reward was delivered; null = pending / no reward
  createdAt: string;
  cosmetics: NameCosmetics;
}

/** A reward tier with the (non-refunded) backers who claimed it. */
export interface ManageTier extends RewardTierView {
  backers: ManageBacker[];
  activeClaims: number; // non-refunded claims
  deliveredCount: number; // of those, how many are marked delivered
}

export interface CampaignManageData {
  id: string;
  slug: string;
  title: string;
  status: string;
  suspendedReason: string | null; // why an admin took the campaign down (when SUSPENDED)
  goalAmount: string | null;
  raisedGross: string;
  raisedNet: string;
  escrow: string; // live CAMPAIGN ledger balance available to withdraw
  pct: number | null;
  payoutName: string | null;
  backerCount: number; // distinct non-refunded contributors
  contributionCount: number; // non-refunded contributions
  rewardClaims: number; // non-refunded contributions tied to a reward
  rewardsDelivered: number; // of those, marked delivered
  backers: ManageBacker[]; // every contribution, newest first (refunded included, flagged)
  tiers: ManageTier[];
  hasRewards: boolean;
}

// A campaign at GnomeFundMe's scale has at most a few hundred contributions; this
// cap keeps the owner view a single bounded read while comfortably covering them.
const MANAGE_CONTRIBUTION_CAP = 2000;

function toManageBacker(ct: {
  id: string;
  gross: Prisma.Decimal;
  net: Prisma.Decimal;
  message: string | null;
  anonymous: boolean;
  refundedAt: Date | null;
  fulfilledAt: Date | null;
  rewardTierId: string | null;
  createdAt: Date;
  contributor: {
    id: string;
    name: string | null;
    xp: number;
    nameColor: string | null;
    nameEffect: string | null;
    featuredBadge: string | null;
    minecraftLink: { playerName: string; uuid: string } | null;
  };
  rewardTier: { title: string } | null;
}): ManageBacker {
  return {
    id: ct.id,
    contributorId: ct.contributor.id,
    name: ct.contributor.minecraftLink?.playerName || ct.contributor.name?.trim() || "A gnome",
    uuid: ct.contributor.minecraftLink?.uuid ?? null,
    anonymous: ct.anonymous,
    gross: toMoneyString(money(ct.gross.toString())),
    net: toMoneyString(money(ct.net.toString())),
    message: ct.message,
    rewardTierId: ct.rewardTierId,
    rewardTitle: ct.rewardTier?.title ?? null,
    refunded: ct.refundedAt != null,
    fulfilledAt: ct.fulfilledAt ? ct.fulfilledAt.toISOString() : null,
    createdAt: ct.createdAt.toISOString(),
    cosmetics: toCosmetics(ct.contributor),
  };
}

/** Owner-only management view of a campaign: who donated, what they claimed, and
 *  reward-delivery state. Returns null if the campaign is missing or not owned by
 *  `userId` (callers should 404). */
export async function getCampaignManageData(slug: string, userId: string): Promise<CampaignManageData | null> {
  const c = await prisma.campaign.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      ownerId: true,
      title: true,
      status: true,
      suspendedReason: true,
      goalAmount: true,
      raisedGross: true,
      raisedNet: true,
      payoutName: true,
      rewardTiers: {
        orderBy: [{ minAmount: "asc" }, { sortOrder: "asc" }],
        select: { id: true, title: true, description: true, minAmount: true, limit: true, claimed: true },
      },
      contributions: {
        orderBy: { createdAt: "desc" },
        take: MANAGE_CONTRIBUTION_CAP,
        select: {
          id: true,
          gross: true,
          net: true,
          message: true,
          anonymous: true,
          refundedAt: true,
          fulfilledAt: true,
          rewardTierId: true,
          createdAt: true,
          contributor: {
            select: { id: true, name: true, ...userCosmeticSelect, minecraftLink: { select: { playerName: true, uuid: true } } },
          },
          rewardTier: { select: { title: true } },
        },
      },
    },
  });
  if (!c || c.ownerId !== userId) return null;

  const escrowAcct = await prisma.ledgerAccount.findUnique({
    where: { key: `CAMPAIGN:${c.id}` },
    select: { balance: true },
  });
  const escrow = escrowAcct ? money(escrowAcct.balance.toString()) : new Decimal(0);

  const backers = c.contributions.map(toManageBacker);
  const active = backers.filter((b) => !b.refunded);
  const rewardClaims = active.filter((b) => b.rewardTierId);
  const goal = c.goalAmount ? money(c.goalAmount.toString()) : null;

  const tiers: ManageTier[] = c.rewardTiers.map((t) => {
    const claims = active.filter((b) => b.rewardTierId === t.id);
    return {
      ...toTierView(t),
      backers: claims,
      activeClaims: claims.length,
      deliveredCount: claims.filter((b) => b.fulfilledAt).length,
    };
  });

  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    status: c.status,
    suspendedReason: c.suspendedReason,
    goalAmount: goal ? toMoneyString(goal) : null,
    raisedGross: toMoneyString(money(c.raisedGross.toString())),
    raisedNet: toMoneyString(money(c.raisedNet.toString())),
    escrow: toMoneyString(escrow),
    pct: pctOf(money(c.raisedGross.toString()), goal),
    payoutName: c.payoutName,
    backerCount: new Set(active.map((b) => b.contributorId)).size,
    contributionCount: active.length,
    rewardClaims: rewardClaims.length,
    rewardsDelivered: rewardClaims.filter((b) => b.fulfilledAt).length,
    backers,
    tiers,
    hasRewards: c.rewardTiers.length > 0,
  };
}

/** Quote a CSV cell and neutralize spreadsheet formula injection (=, +, -, @). */
function csvCell(value: string): string {
  const s = value ?? "";
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Build a backers/rewards CSV for an owner to export, or null if not their
 *  campaign. One row per donation, including identity and delivery state. */
export async function buildCampaignBackersCsv(
  slug: string,
  userId: string,
): Promise<{ filename: string; csv: string } | null> {
  const data = await getCampaignManageData(slug, userId);
  if (!data) return null;

  const header = [
    "Date",
    "Backer",
    "Minecraft UUID",
    "Anonymous",
    "Gross",
    "Net",
    "Reward",
    "Delivered",
    "Refunded",
    "Message",
  ];
  const rows = data.backers.map((b) => [
    b.createdAt,
    b.name,
    b.uuid ?? "",
    b.anonymous ? "yes" : "no",
    b.gross,
    b.net,
    b.rewardTitle ?? "",
    b.rewardTitle ? (b.fulfilledAt ? "yes" : "no") : "",
    b.refunded ? "yes" : "no",
    b.message ?? "",
  ]);
  const csv = [header, ...rows].map((r) => r.map((cell) => csvCell(String(cell))).join(",")).join("\r\n");
  const stamp = new Date().toISOString().slice(0, 10);
  return { filename: `${slug}-backers-${stamp}.csv`, csv };
}
