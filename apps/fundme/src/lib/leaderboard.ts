import "@/lib/server-guard";
import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/db";
import { money, formatMoney } from "@/lib/money";
import { levelForXp } from "@/lib/xp";
import { resolveColor, resolveEffect } from "@/lib/cosmetics";
import { findBadge } from "@/lib/badges";
import type { Prisma } from "@/generated/prisma/client";

/**
 * All-time contributor leaderboard, ranked by net $ contributed (the denormalized
 * User.totalContributed counter). Also exposes the top-3 ids for the site-wide
 * markers shown wherever a contributor name renders.
 */

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  uuid: string | null;
  level: number;
  totalContributed: string; // formatted, e.g. "12,500.00"
  contributionCount: number;
  nameColor: string | null; // resolved cosmetic id (unlock-honored) or null
  nameEffect: string | null;
  featuredBadge: { id: string; name: string; icon: string } | null;
}

const leaderUserSelect = {
  id: true,
  name: true,
  xp: true,
  totalContributed: true,
  contributionCount: true,
  nameColor: true,
  nameEffect: true,
  featuredBadge: true,
  minecraftLink: { select: { playerName: true, uuid: true } },
} satisfies Prisma.UserSelect;

const leaderOrder: Prisma.UserOrderByWithRelationInput[] = [
  { totalContributed: "desc" },
  { contributionCount: "desc" },
  { createdAt: "asc" },
];

function displayName(u: { name: string | null; minecraftLink: { playerName: string } | null }): string {
  return u.minecraftLink?.playerName || u.name?.trim() || "A gnome";
}

export async function getLeaderboard(limit = 100): Promise<LeaderboardEntry[]> {
  const rows = await prisma.user.findMany({
    where: { hideFromLeaderboard: false, suspendedAt: null, totalContributed: { gt: 0 } },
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
      totalContributed: formatMoney(money(u.totalContributed.toString())),
      contributionCount: u.contributionCount,
      nameColor: resolveColor(u.nameColor, level),
      nameEffect: resolveEffect(u.nameEffect, level),
      featuredBadge: badge ? { id: badge.id, name: badge.name, icon: badge.icon } : null,
    };
  });
}

/**
 * Map of the top-3 contributors' userId -> rank (1..3) for site-wide markers.
 * Cached briefly so the many pages that render names don't each hit the DB.
 */
export const getTopContributorIds = unstable_cache(
  async (): Promise<Record<string, number>> => {
    const rows = await prisma.user.findMany({
      where: { hideFromLeaderboard: false, suspendedAt: null, totalContributed: { gt: 0 } },
      orderBy: leaderOrder,
      take: 3,
      select: { id: true },
    });
    const map: Record<string, number> = {};
    rows.forEach((r, i) => (map[r.id] = i + 1));
    return map;
  },
  ["gf-top-contributors"],
  { revalidate: 60 },
);

/** A user's current all-time rank (1-based) by total contributed, or null if unranked. */
export async function getUserRank(userId: string): Promise<number | null> {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { totalContributed: true, hideFromLeaderboard: true, suspendedAt: true } });
  if (!me || me.hideFromLeaderboard || me.suspendedAt || me.totalContributed.lte(0)) return null;
  const ahead = await prisma.user.count({
    where: { hideFromLeaderboard: false, suspendedAt: null, totalContributed: { gt: me.totalContributed } },
  });
  return ahead + 1;
}
