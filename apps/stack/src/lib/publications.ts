import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { parseCoverPos, type CoverPos } from "@/lib/cover";
import { NameCosmetics, toCosmetics, userCosmeticSelect, displayNameOf } from "@/lib/name-style";
import { VISIBLE_OWNER } from "@/lib/moderation";
import { CANDIDATE_CAP, TRENDING_WINDOW_MS, momentumByPublication } from "@/lib/hotness";
import type { Prisma } from "@/generated/prisma/client";
import type { ModerationStatus } from "@/generated/prisma/enums";

/**
 * Read helpers + view models for publications. All read-only; write paths live in
 * src/lib/actions/publications.ts. Entitlement/paywall checks live in
 * src/lib/access.ts and post reads in src/lib/posts.ts.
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
  return base || "publication";
}

export type PublicationSort = "trending" | "newest" | "most-subscribers";

export interface PublicationCard {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  coverImageUrl: string | null;
  coverPos: CoverPos;
  logoUrl: string | null;
  subscriberCount: number;
  followerCount: number;
  postCount: number;
  featured: boolean;
  aiFlagged: boolean; // admin "AI slop" moderation flag
  status: string;
  ownerName: string;
  ownerId: string;
  ownerHandle: string | null;
  ownerCosmetics: NameCosmetics;
  priceFrom: string | null; // cheapest monthly tier price (null = no paid subscription tier)
  hasPaidOptions: boolean; // any tier / pass / per-post pricing offered
}

const cardOwnerSelect = {
  id: true,
  handle: true,
  displayName: true,
  name: true,
  ...userCosmeticSelect,
  minecraftLink: { select: { playerName: true } },
} satisfies Prisma.UserSelect;

const cardTierSelect = { monthlyPrice: true } satisfies Prisma.SubscriptionTierSelect;

const cardSelect = {
  id: true,
  slug: true,
  title: true,
  description: true,
  category: true,
  coverImageUrl: true,
  coverPos: true,
  logoUrl: true,
  subscriberCount: true,
  followerCount: true,
  postCount: true,
  featured: true,
  aiFlaggedAt: true,
  status: true,
  subscriptionsEnabled: true,
  passesEnabled: true,
  perPostEnabled: true,
  owner: { select: cardOwnerSelect },
  tiers: { where: { active: true }, select: cardTierSelect },
} satisfies Prisma.PublicationSelect;

type CardRow = Prisma.PublicationGetPayload<{ select: typeof cardSelect }>;

function lowestMonthly(tiers: { monthlyPrice: Prisma.Decimal | null }[]): Decimal | null {
  let min: Decimal | null = null;
  for (const t of tiers) {
    if (t.monthlyPrice == null) continue;
    const m = money(t.monthlyPrice.toString());
    if (min == null || m.lt(min)) min = m;
  }
  return min;
}

function toCard(c: CardRow): PublicationCard {
  const priceFrom = lowestMonthly(c.tiers);
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    description: c.description,
    category: c.category,
    coverImageUrl: c.coverImageUrl,
    coverPos: parseCoverPos(c.coverPos),
    logoUrl: c.logoUrl,
    subscriberCount: c.subscriberCount,
    followerCount: c.followerCount,
    postCount: c.postCount,
    featured: c.featured,
    aiFlagged: c.aiFlaggedAt != null,
    status: c.status,
    ownerName: displayNameOf(c.owner),
    ownerId: c.owner.id,
    ownerHandle: c.owner.handle,
    ownerCosmetics: toCosmetics(c.owner),
    priceFrom: priceFrom ? toMoneyString(priceFrom) : null,
    hasPaidOptions: c.subscriptionsEnabled || c.passesEnabled || c.perPostEnabled,
  };
}

/** Browse/search public (ACTIVE) publications. */
export async function listPublications(
  opts: { category?: string; q?: string; sort?: PublicationSort; take?: number; hideAiSlop?: boolean; requirePosts?: boolean } = {},
): Promise<PublicationCard[]> {
  const { category, q, sort = "trending", take = 48 } = opts;
  const where: Prisma.PublicationWhereInput = { status: "ACTIVE", owner: VISIBLE_OWNER };
  if (opts.hideAiSlop) where.aiFlaggedAt = null;
  if (opts.requirePosts) where.postCount = { gt: 0 }; // discovery rails skip empty shells
  if (category) where.category = category;
  if (q && q.trim()) {
    where.OR = [
      { title: { contains: q.trim(), mode: "insensitive" } },
      { description: { contains: q.trim(), mode: "insensitive" } },
    ];
  }
  const orderBy: Prisma.PublicationOrderByWithRelationInput[] =
    sort === "newest"
      ? [{ createdAt: "desc" }]
      : sort === "most-subscribers"
        ? [{ subscriberCount: "desc" }]
        : [{ featured: "desc" }, { subscriberCount: "desc" }, { postCount: "desc" }];

  const rows = await prisma.publication.findMany({ where, orderBy, take, select: cardSelect });
  return rows.map(toCard);
}

/** Admin-featured publications for the landing page (featured = true). */
export async function featuredPublications(take = 6, hideAiSlop = false): Promise<PublicationCard[]> {
  const rows = await prisma.publication.findMany({
    where: { status: "ACTIVE", owner: VISIBLE_OWNER, featured: true, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
    orderBy: [{ subscriberCount: "desc" }, { postCount: "desc" }],
    take,
    select: cardSelect,
  });
  return rows.map(toCard);
}

/**
 * Publications with the most MOMENTUM right now: each active publication scored
 * by the summed hotness of its recent posts (src/lib/hotness.ts), newest-first
 * within the trending window. Drives the home "Featured writer" fallback so it
 * tracks who's hot instead of defaulting to the static all-time most-subscribed
 * publication. Two bounded, index-backed queries (recent posts, then the winning
 * cards by id); empty when nothing has been published in the window.
 */
export async function trendingPublications(take = 6, hideAiSlop = false): Promise<PublicationCard[]> {
  const posts = await prisma.post.findMany({
    where: {
      status: "PUBLISHED",
      moderation: "NONE",
      author: VISIBLE_OWNER,
      publishedAt: { gte: new Date(Date.now() - TRENDING_WINDOW_MS) },
      publication: { status: "ACTIVE", owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
      ...(hideAiSlop ? { aiFlaggedAt: null } : {}),
    },
    orderBy: { publishedAt: "desc" },
    take: CANDIDATE_CAP,
    select: { publicationId: true, publishedAt: true, viewCount: true, likeCount: true, commentCount: true, awardCount: true },
  });
  const topIds = momentumByPublication(posts, Date.now())
    .slice(0, take)
    .map((r) => r.publicationId);
  if (topIds.length === 0) return [];

  // Hydrate the winning publications and restore the momentum order (findMany
  // doesn't honor the `in` order). The status/owner filter is redundant with the
  // post filter above but kept so a stale id can never leak a hidden publication.
  const rows = await prisma.publication.findMany({
    where: { id: { in: topIds }, status: "ACTIVE", owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
    select: cardSelect,
  });
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  return topIds.map((id) => byId.get(id)).filter((r): r is CardRow => r != null).map(toCard);
}

/** Active-publication counts per category, for the browse-by-category nav. */
export async function categoryCounts(): Promise<Record<string, number>> {
  const rows = await prisma.publication.groupBy({ by: ["category"], where: { status: "ACTIVE", owner: VISIBLE_OWNER }, _count: true });
  return Object.fromEntries(rows.map((r) => [r.category, r._count]));
}

// --- Monetization view models ---

export interface TierView {
  id: string;
  name: string;
  description: string;
  monthlyPrice: string | null;
  weeklyPrice: string | null;
  benefits: string | null;
  level: number;
}

export interface PassOptionView {
  id: string;
  name: string;
  durationDays: number;
  price: string;
}

function toTierView(t: {
  id: string;
  name: string;
  description: string;
  monthlyPrice: Prisma.Decimal | null;
  weeklyPrice: Prisma.Decimal | null;
  benefits: string | null;
  level: number;
}): TierView {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    monthlyPrice: t.monthlyPrice ? toMoneyString(money(t.monthlyPrice.toString())) : null,
    weeklyPrice: t.weeklyPrice ? toMoneyString(money(t.weeklyPrice.toString())) : null,
    benefits: t.benefits,
    level: t.level,
  };
}

function toPassView(p: { id: string; name: string; durationDays: number; price: Prisma.Decimal }): PassOptionView {
  return { id: p.id, name: p.name, durationDays: p.durationDays, price: toMoneyString(money(p.price.toString())) };
}

export interface PostListItem {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  coverImageUrl: string | null;
  visibility: string;
  publishedAt: string | null;
  likeCount: number;
  commentCount: number;
  viewCount: number;
  awardCount: number;
  freeAfter: string | null; // ISO; set once a paid post will auto-free for everyone
  tags: string[];
  aiFlagged: boolean;
}

export interface PublicationDetail extends PublicationCard {
  about: string;
  createdAt: string;
  ownerUuid: string | null;
  ownerModeration: ModerationStatus; // the founder's account moderation (hides the whole publication)
  moderationReason: string | null; // admin reason when the publication is suspended/banned
  subscriptionsEnabled: boolean;
  passesEnabled: boolean;
  perPostEnabled: boolean;
  pinnedPostId: string | null;
  tiers: TierView[];
  passOptions: PassOptionView[];
  posts: PostListItem[];
  postsPage: number;
  hasMorePosts: boolean;
  /** Active collaborators (founder excluded; the card already carries ownerName). */
  team: { role: string; name: string }[];
}

export const PUB_POSTS_PAGE_SIZE = 50;

/** Full publication view by slug, including monetization options + one page of
 *  published posts (a weekly newsletter outgrows a flat 50 inside a year). */
export async function getPublicationBySlug(
  slug: string,
  hideAiSlopPosts = false,
  tag?: string,
  page = 1,
): Promise<PublicationDetail | null> {
  const skip = (Math.max(1, page) - 1) * PUB_POSTS_PAGE_SIZE;
  const c = await prisma.publication.findUnique({
    where: { slug },
    select: {
      ...cardSelect,
      about: true,
      createdAt: true,
      pinnedPostId: true,
      moderationReason: true,
      owner: { select: { ...cardOwnerSelect, moderation: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
      members: {
        where: { status: "ACTIVE" },
        orderBy: { createdAt: "asc" },
        select: { role: true, user: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } } },
      },
      tiers: {
        where: { active: true },
        orderBy: [{ level: "asc" }, { sortOrder: "asc" }],
        select: { id: true, name: true, description: true, monthlyPrice: true, weeklyPrice: true, benefits: true, level: true },
      },
      passOptions: {
        where: { active: true },
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, durationDays: true, price: true },
      },
      posts: {
        where: { status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER, ...(hideAiSlopPosts ? { aiFlaggedAt: null } : {}), ...(tag ? { tags: { has: tag } } : {}) },
        orderBy: { publishedAt: "desc" },
        skip,
        take: PUB_POSTS_PAGE_SIZE + 1, // one extra row = an older page exists
        select: { id: true, slug: true, title: true, subtitle: true, coverImageUrl: true, visibility: true, publishedAt: true, likeCount: true, commentCount: true, viewCount: true, awardCount: true, freeAfter: true, tags: true, aiFlaggedAt: true },
      },
    },
  });
  if (!c) return null;
  const hasMorePosts = c.posts.length > PUB_POSTS_PAGE_SIZE;
  c.posts = c.posts.slice(0, PUB_POSTS_PAGE_SIZE);

  // The pin must work for posts OLDER than the newest-50 window too (the
  // canonical pin is an evergreen "start here" post): fetch it explicitly and
  // prepend on the unfiltered first page.
  if (c.pinnedPostId && page === 1 && !tag && !c.posts.some((p) => p.id === c.pinnedPostId)) {
    const pinned = await prisma.post.findFirst({
      where: { id: c.pinnedPostId, publicationId: c.id, status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER, ...(hideAiSlopPosts ? { aiFlaggedAt: null } : {}) },
      select: { id: true, slug: true, title: true, subtitle: true, coverImageUrl: true, visibility: true, publishedAt: true, likeCount: true, commentCount: true, viewCount: true, awardCount: true, freeAfter: true, tags: true, aiFlaggedAt: true },
    });
    if (pinned) c.posts = [pinned, ...c.posts.slice(0, PUB_POSTS_PAGE_SIZE - 1)];
  }

  const card = toCard(c);
  return {
    ...card,
    about: c.about,
    createdAt: c.createdAt.toISOString(),
    ownerUuid: c.owner.minecraftLink?.uuid ?? null,
    ownerModeration: c.owner.moderation,
    moderationReason: c.moderationReason,
    subscriptionsEnabled: c.subscriptionsEnabled,
    passesEnabled: c.passesEnabled,
    perPostEnabled: c.perPostEnabled,
    pinnedPostId: c.pinnedPostId,
    postsPage: Math.max(1, page),
    hasMorePosts,
    team: c.members.map((m) => ({
      role: m.role,
      name: m.user.displayName?.trim() || m.user.minecraftLink?.playerName || m.user.name?.trim() || "A gnome",
    })),
    tiers: c.tiers.map(toTierView),
    passOptions: c.passOptions.map(toPassView),
    posts: c.posts.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      subtitle: p.subtitle,
      coverImageUrl: p.coverImageUrl,
      visibility: p.visibility,
      publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
      likeCount: p.likeCount,
      commentCount: p.commentCount,
      viewCount: p.viewCount,
      awardCount: p.awardCount,
      freeAfter: p.freeAfter ? p.freeAfter.toISOString() : null,
      tags: p.tags,
      aiFlagged: p.aiFlaggedAt != null,
    })),
  };
}

export interface PublicationEditData {
  id: string;
  slug: string;
  title: string;
  description: string;
  about: string;
  category: string;
  coverImageUrl: string | null;
  coverPos: CoverPos;
  logoUrl: string | null;
  status: string;
  subscriptionsEnabled: boolean;
  passesEnabled: boolean;
  perPostEnabled: boolean;
  discordWebhookUrl: string | null;
  paidCommentsOnly: boolean;
  pinnedPostId: string | null;
}

/** Editable fields for a manageable publication. Returns null unless the viewer is the founder or an active co-owner. */
export async function getPublicationForEdit(slug: string, userId: string): Promise<PublicationEditData | null> {
  const c = await prisma.publication.findUnique({
    where: { slug },
    select: {
      members: { where: { userId, status: "ACTIVE" }, select: { role: true } },
      id: true,
      slug: true,
      ownerId: true,
      title: true,
      description: true,
      about: true,
      category: true,
      coverImageUrl: true,
      coverPos: true,
      logoUrl: true,
      status: true,
      subscriptionsEnabled: true,
      passesEnabled: true,
      perPostEnabled: true,
      discordWebhookUrl: true,
      paidCommentsOnly: true,
      pinnedPostId: true,
    },
  });
  if (!c) return null;
  const canManage = c.ownerId === userId || c.members.some((m) => m.role === "CO_OWNER");
  if (!canManage) return null;
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    description: c.description,
    about: c.about,
    category: c.category,
    coverImageUrl: c.coverImageUrl,
    coverPos: parseCoverPos(c.coverPos),
    logoUrl: c.logoUrl,
    status: c.status,
    subscriptionsEnabled: c.subscriptionsEnabled,
    passesEnabled: c.passesEnabled,
    perPostEnabled: c.perPostEnabled,
    discordWebhookUrl: c.discordWebhookUrl,
    paidCommentsOnly: c.paidCommentsOnly,
    pinnedPostId: c.pinnedPostId,
  };
}

export interface PublicationForWrite {
  id: string;
  slug: string;
  title: string;
  perPostEnabled: boolean;
  canPublishDirectly: boolean; // founder/co-owner publish directly; authors submit for review
  /** Active tiers (name + level) so TIER gating is a pick, not a remembered number. */
  tierOptions: { name: string; level: number }[];
}

/** Publication basics for the post editor. Returns null unless the viewer may write here (founder/co-owner/author). */
export async function getPublicationForWrite(slug: string, userId: string): Promise<PublicationForWrite | null> {
  const c = await prisma.publication.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      title: true,
      perPostEnabled: true,
      ownerId: true,
      members: { where: { userId, status: "ACTIVE" }, select: { role: true } },
      tiers: { where: { active: true }, orderBy: [{ level: "asc" }, { sortOrder: "asc" }], select: { name: true, level: true } },
    },
  });
  if (!c) return null;
  const role = c.ownerId === userId ? "OWNER" : (c.members[0]?.role ?? null);
  if (role !== "OWNER" && role !== "CO_OWNER" && role !== "AUTHOR") return null;
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    perPostEnabled: c.perPostEnabled,
    canPublishDirectly: role === "OWNER" || role === "CO_OWNER",
    tierOptions: c.tiers,
  };
}

export interface MyPublication extends PublicationCard {
  escrow: string; // withdrawable PUBLICATION escrow balance
  draftCount: number;
  tiers: TierView[];
  passOptions: PassOptionView[];
  monthlyRevenue: string; // estimated MRR from active subscriptions
}

/** Publications owned by a user, with live escrow + counts, for the creator dashboard. */
export async function getMyPublications(userId: string): Promise<MyPublication[]> {
  const rows = await prisma.publication.findMany({
    where: { OR: [{ ownerId: userId }, { members: { some: { userId, status: "ACTIVE", role: "CO_OWNER" } } }] },
    orderBy: { createdAt: "desc" },
    select: {
      ...cardSelect,
      ownerId: true,
      tiers: {
        where: { active: true },
        orderBy: [{ level: "asc" }, { sortOrder: "asc" }],
        select: { id: true, name: true, description: true, monthlyPrice: true, weeklyPrice: true, benefits: true, level: true },
      },
      passOptions: { where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, durationDays: true, price: true } },
    },
  });
  if (rows.length === 0) return [];

  // The VIEWER's own withdrawable escrow per publication: the founder draws from the
  // base PUBLICATION:<id> account; a co-owner from their PUBLICATION:<id>:<userId> share.
  const escrowKeyFor = (ownerId: string, pubId: string) =>
    ownerId === userId ? `PUBLICATION:${pubId}` : `PUBLICATION:${pubId}:${userId}`;
  const keys = rows.map((r) => escrowKeyFor(r.ownerId, r.id));
  const accts = await prisma.ledgerAccount.findMany({ where: { key: { in: keys } }, select: { key: true, balance: true } });
  const escrowByKey = new Map(accts.map((a) => [a.key!, money(a.balance.toString())]));

  // Draft post counts + MRR per publication.
  const [draftGroups, subs] = await Promise.all([
    prisma.post.groupBy({ by: ["publicationId"], where: { publicationId: { in: rows.map((r) => r.id) }, status: "DRAFT" }, _count: { _all: true } }),
    prisma.subscription.findMany({
      where: { publicationId: { in: rows.map((r) => r.id) }, status: { in: ["ACTIVE", "PAST_DUE"] } },
      select: { publicationId: true, interval: true, priceAmount: true },
    }),
  ]);
  const draftByPub = new Map(draftGroups.map((g) => [g.publicationId, g._count._all]));
  const mrrByPub = new Map<string, Decimal>();
  for (const s of subs) {
    const monthly = s.interval === "WEEKLY" ? money(s.priceAmount.toString()).times(52).div(12) : money(s.priceAmount.toString());
    mrrByPub.set(s.publicationId, (mrrByPub.get(s.publicationId) ?? new Decimal(0)).plus(monthly));
  }

  return rows.map((r) => ({
    ...toCard(r),
    escrow: toMoneyString(escrowByKey.get(escrowKeyFor(r.ownerId, r.id)) ?? new Decimal(0)),
    draftCount: draftByPub.get(r.id) ?? 0,
    tiers: r.tiers.map(toTierView),
    passOptions: r.passOptions.map(toPassView),
    monthlyRevenue: toMoneyString(mrrByPub.get(r.id) ?? new Decimal(0)),
  }));
}

/** The withdrawable escrow balance of a publication (its PUBLICATION ledger account). */
export async function getPublicationEscrow(publicationId: string): Promise<Decimal> {
  const acct = await prisma.ledgerAccount.findUnique({ where: { key: `PUBLICATION:${publicationId}` }, select: { balance: true } });
  return acct ? money(acct.balance.toString()) : new Decimal(0);
}

// --- Collaboration (members + revenue share) ---

const memberUserSelect = {
  id: true,
  displayName: true,
  name: true,
  minecraftLink: { select: { playerName: true, uuid: true } },
} satisfies Prisma.UserSelect;

export interface MemberView {
  memberId: string | null; // null for the synthesized founder row
  userId: string;
  name: string;
  uuid: string | null;
  role: "OWNER" | "CO_OWNER" | "AUTHOR";
  revenueSharePct: string; // "30.00"
  status: "OWNER" | "ACTIVE" | "INVITED" | "REMOVED";
  isFounder: boolean;
}

/**
 * The publication's team: the founder (synthesized, role OWNER, share = the
 * residual 100 − Σ active member %) followed by its ACTIVE + INVITED members.
 * Used by the manage page's member editor.
 */
export async function getPublicationMembers(publicationId: string): Promise<MemberView[]> {
  const pub = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: {
      owner: { select: memberUserSelect },
      members: {
        where: { status: { in: ["ACTIVE", "INVITED"] } },
        orderBy: [{ status: "asc" }, { createdAt: "asc" }],
        select: { id: true, role: true, revenueSharePct: true, status: true, user: { select: memberUserSelect } },
      },
    },
  });
  if (!pub) return [];

  const activePctSum = pub.members
    .filter((m) => m.status === "ACTIVE")
    .reduce((acc, m) => acc + Number(m.revenueSharePct), 0);
  const founderPct = Math.max(0, 100 - activePctSum);

  const founder: MemberView = {
    memberId: null,
    userId: pub.owner.id,
    name: displayNameOf(pub.owner),
    uuid: pub.owner.minecraftLink?.uuid ?? null,
    role: "OWNER",
    revenueSharePct: founderPct.toFixed(2),
    status: "OWNER",
    isFounder: true,
  };
  const members: MemberView[] = pub.members.map((m) => ({
    memberId: m.id,
    userId: m.user.id,
    name: displayNameOf(m.user),
    uuid: m.user.minecraftLink?.uuid ?? null,
    role: m.role as "CO_OWNER" | "AUTHOR",
    revenueSharePct: Number(m.revenueSharePct).toFixed(2),
    status: m.status as "ACTIVE" | "INVITED",
    isFounder: false,
  }));
  return [founder, ...members];
}

export interface PendingInvitation {
  memberId: string;
  publicationSlug: string;
  publicationTitle: string;
  publicationLogoUrl: string | null;
  role: "CO_OWNER" | "AUTHOR";
  revenueSharePct: string;
  invitedByName: string | null;
}

/** Open invitations awaiting this user's accept/decline (shown in their studio). */
export async function getPendingInvitations(userId: string): Promise<PendingInvitation[]> {
  const rows = await prisma.publicationMember.findMany({
    where: { userId, status: "INVITED" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      role: true,
      revenueSharePct: true,
      publication: { select: { slug: true, title: true, logoUrl: true } },
      invitedBy: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });
  return rows.map((r) => ({
    memberId: r.id,
    publicationSlug: r.publication.slug,
    publicationTitle: r.publication.title,
    publicationLogoUrl: r.publication.logoUrl,
    role: r.role as "CO_OWNER" | "AUTHOR",
    revenueSharePct: Number(r.revenueSharePct).toFixed(2),
    invitedByName: r.invitedBy ? displayNameOf(r.invitedBy) : null,
  }));
}

/** Sum of ACTIVE + INVITED non-founder revenue shares (for Σ ≤ 100 enforcement), excluding one member. */
export async function sumMemberShares(publicationId: string, excludeMemberId?: string, tx = prisma): Promise<number> {
  const rows = await tx.publicationMember.findMany({
    where: { publicationId, status: { in: ["ACTIVE", "INVITED"] }, ...(excludeMemberId ? { id: { not: excludeMemberId } } : {}) },
    select: { revenueSharePct: true },
  });
  return rows.reduce((acc, r) => acc + Number(r.revenueSharePct), 0);
}

export interface AuthorMembership {
  publicationId: string;
  publicationSlug: string;
  publicationTitle: string;
  escrow: string; // the author's own withdrawable share balance
  /** Removed from the team but still holding accrued earnings to withdraw. */
  removed: boolean;
}

/** Publications where the user is an active AUTHOR (not founder/co-owner), with
 *  their earned share, for the studio's collaborations section. REMOVED members
 *  of any role stay listed while their share balance is positive: the payout
 *  backend lets them withdraw what they accrued, so the UI must too. */
export async function getMyAuthorMemberships(userId: string): Promise<AuthorMembership[]> {
  const rows = await prisma.publicationMember.findMany({
    where: { userId, OR: [{ status: "ACTIVE", role: "AUTHOR" }, { status: "REMOVED" }] },
    orderBy: { createdAt: "desc" },
    select: { status: true, publication: { select: { id: true, slug: true, title: true } } },
  });
  if (rows.length === 0) return [];
  const keys = rows.map((r) => `PUBLICATION:${r.publication.id}:${userId}`);
  const accts = await prisma.ledgerAccount.findMany({ where: { key: { in: keys } }, select: { key: true, balance: true } });
  const byKey = new Map(accts.map((a) => [a.key!, money(a.balance.toString())]));
  return rows
    .map((r) => ({
      publicationId: r.publication.id,
      publicationSlug: r.publication.slug,
      publicationTitle: r.publication.title,
      escrow: toMoneyString(byKey.get(`PUBLICATION:${r.publication.id}:${userId}`) ?? new Decimal(0)),
      removed: r.status === "REMOVED",
    }))
    .filter((r) => !r.removed || money(r.escrow).gt(0));
}

/** Active members of a post's publication + their existing per-post override % (for the override editor). */
export async function getPostOverrideMembers(postId: string, publicationId: string): Promise<{ userId: string; name: string; pct: string }[]> {
  const [members, overrides] = await Promise.all([
    prisma.publicationMember.findMany({
      where: { publicationId, status: "ACTIVE" },
      orderBy: { createdAt: "asc" },
      select: { userId: true, user: { select: memberUserSelect } },
    }),
    prisma.postRevenueShare.findMany({ where: { postId }, select: { userId: true, pct: true } }),
  ]);
  const pctByUser = new Map(overrides.map((o) => [o.userId, Number(o.pct).toFixed(2)]));
  return members.map((m) => ({ userId: m.userId, name: displayNameOf(m.user), pct: pctByUser.get(m.userId) ?? "" }));
}

// --- Author public profiles ---

export interface AuthorProfile {
  id: string;
  handle: string | null;
  name: string;
  uuid: string | null;
  bio: string | null;
  moderation: ModerationStatus; // the page 404s this profile for the public when moderated
  cosmetics: NameCosmetics;
  publications: {
    slug: string;
    title: string;
    description: string;
    logoUrl: string | null;
    subscriberCount: number;
    role: "Founder" | "Co-owner" | "Author";
  }[];
  posts: { pubSlug: string; publicationTitle: string; slug: string; title: string; publishedAt: string | null }[];
}

/** A public author page: who they are, the publications they run or write for,
 *  and their recent published posts. `idOrHandle` accepts a user id (legacy
 *  /u/<cuid> links keep working) or a unique @handle. */
export async function getAuthorProfile(idOrHandle: string): Promise<AuthorProfile | null> {
  const u = await prisma.user.findFirst({
    where: { OR: [{ id: idOrHandle }, { handle: idOrHandle.toLowerCase() }] },
    select: {
      id: true,
      handle: true,
      displayName: true,
      name: true,
      bio: true,
      moderation: true,
      ...userCosmeticSelect,
      minecraftLink: { select: { playerName: true, uuid: true } },
      publications: {
        where: { status: "ACTIVE" },
        orderBy: { subscriberCount: "desc" },
        select: { slug: true, title: true, description: true, logoUrl: true, subscriberCount: true },
      },
      publicationMemberships: {
        // Co-run publications: hide any whose founder is moderated (the whole publication is down).
        where: { status: "ACTIVE", publication: { status: "ACTIVE", owner: VISIBLE_OWNER } },
        select: {
          role: true,
          publication: { select: { slug: true, title: true, description: true, logoUrl: true, subscriberCount: true } },
        },
      },
      posts: {
        // Exclude individually-moderated posts and posts whose publication owner is moderated.
        where: { status: "PUBLISHED", moderation: "NONE", publication: { status: "ACTIVE", owner: VISIBLE_OWNER } },
        orderBy: { publishedAt: "desc" },
        take: 24,
        select: { slug: true, title: true, publishedAt: true, publication: { select: { slug: true, title: true } } },
      },
    },
  });
  if (!u) return null;
  const owned = new Set(u.publications.map((p) => p.slug));
  return {
    id: u.id,
    handle: u.handle,
    name: displayNameOf(u),
    uuid: u.minecraftLink?.uuid ?? null,
    bio: u.bio,
    moderation: u.moderation,
    cosmetics: toCosmetics(u),
    publications: [
      ...u.publications.map((p) => ({
        slug: p.slug,
        title: p.title,
        description: p.description,
        logoUrl: p.logoUrl,
        subscriberCount: p.subscriberCount,
        role: "Founder" as const,
      })),
      // Co-run publications: a writer's work doesn't only live where they founded.
      ...u.publicationMemberships
        .filter((m) => !owned.has(m.publication.slug))
        .map((m) => ({
          slug: m.publication.slug,
          title: m.publication.title,
          description: m.publication.description,
          logoUrl: m.publication.logoUrl,
          subscriberCount: m.publication.subscriberCount,
          role: (m.role === "CO_OWNER" ? "Co-owner" : "Author") as "Co-owner" | "Author",
        })),
    ],
    posts: u.posts.map((p) => ({
      pubSlug: p.publication.slug,
      publicationTitle: p.publication.title,
      slug: p.slug,
      title: p.title,
      publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
    })),
  };
}
