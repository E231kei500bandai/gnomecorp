import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { WithdrawalStatus } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";
import { levelForXp, levelProgress, type LevelProgress } from "@/lib/xp";
import { resolveColor, resolveEffect } from "@/lib/cosmetics";
import { badgesFor, type Badge, type BadgeContext } from "@/lib/badges";
import { getUserRank } from "@/lib/leaderboard";
import type { NameCosmetics } from "@/lib/campaigns";

/** A user's personal crowdfunding stats (wallet + giving + creating). */
export interface MyStats {
  deposited: string;
  withdrawn: string;
  contributed: string; // Σ gross contributions made
  contributionsCount: number;
  campaignsCreated: number;
  raisedNet: string; // Σ net raised across the user's own campaigns
}

export async function getMyStats(userId: string): Promise<MyStats> {
  const [depAgg, wdAgg, contribAgg, campCount, raisedAgg] = await Promise.all([
    prisma.ledgerPosting.aggregate({
      _sum: { amount: true },
      where: { amount: { gt: 0 }, txn: { type: "DEPOSIT" }, account: { userId } },
    }),
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: { userId, status: WithdrawalStatus.SENT } }),
    prisma.contribution.aggregate({ _sum: { gross: true }, _count: { _all: true }, where: { contributorId: userId } }),
    prisma.campaign.count({ where: { ownerId: userId } }),
    prisma.campaign.aggregate({ _sum: { raisedNet: true }, where: { ownerId: userId } }),
  ]);

  return {
    deposited: toMoneyString(money((depAgg._sum.amount ?? 0).toString())),
    withdrawn: toMoneyString(money((wdAgg._sum.amount ?? 0).toString())),
    contributed: toMoneyString(money((contribAgg._sum.gross ?? 0).toString())),
    contributionsCount: contribAgg._count._all,
    campaignsCreated: campCount,
    raisedNet: toMoneyString(money((raisedAgg._sum.raisedNet ?? 0).toString())),
  };
}

/** Platform-wide momentum numbers for the home page (public, lean). */
export interface PlatformStats {
  // Σ gross raised across every legitimately-launched campaign (ACTIVE + PAUSED +
  // CLOSED). This is a cumulative lifetime total, so it does NOT drop when a
  // campaign is paused or closed; it excludes SUSPENDED (moderated) and
  // DRAFT/PENDING_REVIEW (never launched). Kept consistent with `backers`, which
  // is also lifetime.
  raised: string;
  campaigns: number; // currently live (ACTIVE) campaigns
  backers: number; // distinct contributors (non-refunded)
}

export async function getPlatformStats(): Promise<PlatformStats> {
  const [raisedAgg, liveCount, backerGroups] = await Promise.all([
    prisma.campaign.aggregate({
      where: { status: { in: ["ACTIVE", "PAUSED", "CLOSED"] } },
      _sum: { raisedGross: true },
    }),
    prisma.campaign.count({ where: { status: "ACTIVE" } }),
    prisma.contribution.groupBy({ by: ["contributorId"], where: { refundedAt: null } }),
  ]);
  return {
    raised: toMoneyString(money((raisedAgg._sum.raisedGross ?? 0).toString())),
    campaigns: liveCount,
    backers: backerGroups.length,
  };
}

/** A contributor's gamification profile: level/XP, rank, totals, earned badges,
 *  and resolved cosmetics. Powers the My Contributions hub and the settings page. */
export interface ContributorProfile {
  userId: string;
  name: string; // the player's Minecraft username (fallbacks for unlinked accounts)
  bio: string | null;
  uuid: string | null;
  xp: number;
  level: number;
  progress: LevelProgress;
  totalContributed: string; // canonical 2dp; format at display
  totalContributedNum: number;
  contributionCount: number;
  campaignsBacked: number; // distinct campaigns
  rank: number | null; // all-time leaderboard rank
  hideFromLeaderboard: boolean;
  equipped: { nameColor: string | null; nameEffect: string | null; featuredBadge: string | null };
  cosmetics: NameCosmetics; // resolved, spread into <ContributorName>
  badges: Badge[]; // currently earned
}

export async function getContributorProfile(userId: string): Promise<ContributorProfile> {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      bio: true,
      name: true,
      xp: true,
      totalContributed: true,
      contributionCount: true,
      nameColor: true,
      nameEffect: true,
      featuredBadge: true,
      hideFromLeaderboard: true,
      minecraftLink: { select: { playerName: true, uuid: true } },
    },
  });
  const [campaignsBacked, rank] = await Promise.all([
    prisma.contribution
      .findMany({ where: { contributorId: userId, refundedAt: null }, distinct: ["campaignId"], select: { campaignId: true } })
      .then((r) => r.length),
    getUserRank(userId),
  ]);
  const level = levelForXp(u.xp);
  const totalNum = Number(u.totalContributed);
  const ctx: BadgeContext = { level, totalContributed: totalNum, contributionCount: u.contributionCount, campaignsBacked, rank };
  return {
    userId,
    name: u.minecraftLink?.playerName || u.name?.trim() || "A gnome",
    bio: u.bio,
    uuid: u.minecraftLink?.uuid ?? null,
    xp: u.xp,
    level,
    progress: levelProgress(u.xp),
    totalContributed: toMoneyString(money(u.totalContributed.toString())),
    totalContributedNum: totalNum,
    contributionCount: u.contributionCount,
    campaignsBacked,
    rank,
    hideFromLeaderboard: u.hideFromLeaderboard,
    equipped: { nameColor: u.nameColor, nameEffect: u.nameEffect, featuredBadge: u.featuredBadge },
    cosmetics: { level, color: resolveColor(u.nameColor, level), effect: resolveEffect(u.nameEffect, level), featuredBadgeId: u.featuredBadge },
    badges: badgesFor(ctx),
  };
}
