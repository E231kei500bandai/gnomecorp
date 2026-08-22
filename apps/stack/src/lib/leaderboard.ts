import "@/lib/server-guard";
import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/db";
import { money, formatMoney } from "@/lib/money";
import { levelForXp } from "@/lib/xp";
import { resolveColor, resolveEffect } from "@/lib/cosmetics";
import { findBadge } from "@/lib/badges";
import { NameCosmetics, toCosmetics, userCosmeticSelect, displayNameOf } from "@/lib/name-style";
import { VISIBLE_OWNER } from "@/lib/moderation";
import type { Prisma } from "@/generated/prisma/client";

/**
 * All-time supporter leaderboard, ranked by net $ spent supporting publications
 * (the denormalized User.totalSupported counter). Also exposes the top-3 ids for
 * the site-wide markers shown wherever a supporter name renders.
 */

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  uuid: string | null;
  level: number;
  totalSupported: string; // formatted, e.g. "12,500.00"
  purchaseCount: number;
  nameColor: string | null; // resolved cosmetic id (unlock-honored) or null
  nameEffect: string | null;
  featuredBadge: { id: string; name: string; icon: string } | null;
}

const leaderUserSelect = {
  id: true,
  displayName: true,
  name: true,
  xp: true,
  totalSupported: true,
  purchaseCount: true,
  nameColor: true,
  nameEffect: true,
  featuredBadge: true,
  minecraftLink: { select: { playerName: true, uuid: true } },
} satisfies Prisma.UserSelect;

const leaderOrder: Prisma.UserOrderByWithRelationInput[] = [
  { totalSupported: "desc" },
  { purchaseCount: "desc" },
  { createdAt: "asc" },
];

function displayName(u: { displayName: string | null; name: string | null; minecraftLink: { playerName: string } | null }): string {
  return u.displayName?.trim() || u.minecraftLink?.playerName || u.name?.trim() || "A gnome";
}

export async function getLeaderboard(limit = 100): Promise<LeaderboardEntry[]> {
  const rows = await prisma.user.findMany({
    where: { hideFromLeaderboard: false, totalSupported: { gt: 0 }, moderation: "NONE" },
    orderBy: leaderOrder,
    take: limit,
    select: leaderUserSelect,
  });
  return rows.map((u, i) => {
    const level = levelForXp(u.xp);
    const badge = findBadge(u.featuredBadge);
    return {
      rank: i + 1,
      userId: u.id,
      name: displayName(u),
      uuid: u.minecraftLink?.uuid ?? null,
      level,
      totalSupported: formatMoney(money(u.totalSupported.toString())),
      purchaseCount: u.purchaseCount,
      nameColor: resolveColor(u.nameColor, level),
      nameEffect: resolveEffect(u.nameEffect, level),
      featuredBadge: badge ? { id: badge.id, name: badge.name, icon: badge.icon } : null,
    };
  });
}

/**
 * Map of the top-3 supporters' userId -> rank (1..3) for site-wide markers.
 * Cached briefly so the many pages that render names don't each hit the DB.
 */
export const getTopSupporterIds = unstable_cache(
  async (): Promise<Record<string, number>> => {
    const rows = await prisma.user.findMany({
      where: { hideFromLeaderboard: false, totalSupported: { gt: 0 }, moderation: "NONE" },
      orderBy: leaderOrder,
      take: 3,
      select: { id: true },
    });
    const map: Record<string, number> = {};
    rows.forEach((r, i) => (map[r.id] = i + 1));
    return map;
  },
  ["gs-top-supporters"],
  { revalidate: 60 },
);

/** A user's current all-time rank (1-based) by total supported, or null if unranked. */
export async function getUserRank(userId: string): Promise<number | null> {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { totalSupported: true, hideFromLeaderboard: true, moderation: true } });
  if (!me || me.hideFromLeaderboard || me.moderation !== "NONE" || me.totalSupported.lte(0)) return null;
  const ahead = await prisma.user.count({
    where: { hideFromLeaderboard: false, totalSupported: { gt: me.totalSupported }, moderation: "NONE" },
  });
  return ahead + 1;
}

/* ---------------------------------------------------------------------------- */
/* Publisher leaderboard: rank ACTIVE publications by an engagement metric.      */
/* ---------------------------------------------------------------------------- */

export type PubLeaderMetric = "views" | "likes" | "comments" | "posts";

export const PUB_LEADER_METRICS: { key: PubLeaderMetric; label: string; noun: string }[] = [
  { key: "views", label: "Views", noun: "views" },
  { key: "likes", label: "Likes", noun: "likes" },
  { key: "comments", label: "Comments", noun: "comments" },
  { key: "posts", label: "Posts", noun: "posts" },
];

export interface PubLeaderEntry {
  rank: number;
  slug: string;
  title: string;
  logoUrl: string | null;
  ownerName: string;
  ownerUuid: string | null;
  ownerCosmetics: NameCosmetics;
  value: number; // the selected metric
  views: number;
  likes: number;
  comments: number;
  posts: number;
}

/** Top ACTIVE publications by an engagement metric, aggregated over published posts. */
export async function getPublicationLeaderboard(metric: PubLeaderMetric, limit = 50): Promise<PubLeaderEntry[]> {
  const grouped = await prisma.post.groupBy({
    by: ["publicationId"],
    where: { status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER, publication: { status: "ACTIVE", owner: VISIBLE_OWNER } },
    _sum: { viewCount: true, likeCount: true, commentCount: true },
    _count: { _all: true },
  });

  const agg = grouped.map((g) => ({
    pubId: g.publicationId,
    views: g._sum.viewCount ?? 0,
    likes: g._sum.likeCount ?? 0,
    comments: g._sum.commentCount ?? 0,
    posts: g._count._all,
  }));
  const valueOf = (r: (typeof agg)[number]) => r[metric];
  const ranked = agg.filter((r) => valueOf(r) > 0).sort((a, b) => valueOf(b) - valueOf(a)).slice(0, limit);
  if (ranked.length === 0) return [];

  const pubs = await prisma.publication.findMany({
    where: { id: { in: ranked.map((r) => r.pubId) } },
    select: {
      id: true,
      slug: true,
      title: true,
      logoUrl: true,
      owner: { select: { displayName: true, name: true, ...userCosmeticSelect, minecraftLink: { select: { playerName: true, uuid: true } } } },
    },
  });
  const byId = new Map(pubs.map((p) => [p.id, p]));

  return ranked
    .map((r, i) => {
      const p = byId.get(r.pubId);
      if (!p) return null;
      return {
        rank: i + 1,
        slug: p.slug,
        title: p.title,
        logoUrl: p.logoUrl,
        ownerName: displayNameOf(p.owner),
        ownerUuid: p.owner.minecraftLink?.uuid ?? null,
        ownerCosmetics: toCosmetics(p.owner),
        value: valueOf(r),
        views: r.views,
        likes: r.likes,
        comments: r.comments,
        posts: r.posts,
      };
    })
    .filter((x): x is PubLeaderEntry => x !== null);
}
