import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { WithdrawalStatus } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";
import { levelForXp, levelProgress, type LevelProgress } from "@/lib/xp";
import { resolveColor, resolveEffect } from "@/lib/cosmetics";
import { badgesFor, type Badge, type BadgeContext } from "@/lib/badges";
import { getUserRank } from "@/lib/leaderboard";
import type { NameCosmetics } from "@/lib/name-style";

/** A user's personal stats (wallet + supporting + publishing). */
export interface MyStats {
  deposited: string;
  withdrawn: string;
  supported: string; // Σ net spent supporting publications
  purchaseCount: number;
  publicationsCreated: number;
  totalSubscribers: number; // Σ active subscribers across owned publications
}

export async function getMyStats(userId: string): Promise<MyStats> {
  const [depAgg, wdAgg, pubCount, subAgg, me] = await Promise.all([
    prisma.ledgerPosting.aggregate({
      _sum: { amount: true },
      where: { amount: { gt: 0 }, txn: { type: "DEPOSIT" }, account: { userId } },
    }),
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: { userId, status: WithdrawalStatus.SENT } }),
    prisma.publication.count({ where: { ownerId: userId } }),
    prisma.publication.aggregate({ _sum: { subscriberCount: true }, where: { ownerId: userId } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { totalSupported: true, purchaseCount: true } }),
  ]);

  return {
    deposited: toMoneyString(money((depAgg._sum.amount ?? 0).toString())),
    withdrawn: toMoneyString(money((wdAgg._sum.amount ?? 0).toString())),
    supported: toMoneyString(money(me.totalSupported.toString())),
    purchaseCount: me.purchaseCount,
    publicationsCreated: pubCount,
    totalSubscribers: subAgg._sum.subscriberCount ?? 0,
  };
}

/** A user's gamification profile: level/XP, rank, totals, earned badges, cosmetics. */
export interface SupporterProfile {
  userId: string;
  name: string;
  displayName: string | null;
  handle: string | null;
  bio: string | null;
  uuid: string | null;
  xp: number;
  level: number;
  progress: LevelProgress;
  totalSupported: string;
  totalSupportedNum: number;
  purchaseCount: number;
  publicationsSubscribed: number;
  rank: number | null;
  hideFromLeaderboard: boolean;
  equipped: { nameColor: string | null; nameEffect: string | null; featuredBadge: string | null };
  cosmetics: NameCosmetics;
  badges: Badge[];
}

export async function getSupporterProfile(userId: string): Promise<SupporterProfile> {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      displayName: true,
      handle: true,
      bio: true,
      name: true,
      xp: true,
      totalSupported: true,
      purchaseCount: true,
      nameColor: true,
      nameEffect: true,
      featuredBadge: true,
      hideFromLeaderboard: true,
      minecraftLink: { select: { playerName: true, uuid: true } },
    },
  });

  const [subPubs, passPubs, publicationsCreated, postsPublished, pubAgg, postAgg, rank] = await Promise.all([
    prisma.subscription.findMany({ where: { subscriberId: userId }, distinct: ["publicationId"], select: { publicationId: true } }),
    prisma.pass.findMany({ where: { holderId: userId }, distinct: ["publicationId"], select: { publicationId: true } }),
    prisma.publication.count({ where: { ownerId: userId } }),
    prisma.post.count({ where: { status: "PUBLISHED", publication: { ownerId: userId } } }),
    prisma.publication.aggregate({ _sum: { subscriberCount: true, followerCount: true }, where: { ownerId: userId } }),
    prisma.post.aggregate({ _sum: { viewCount: true, likeCount: true }, where: { status: "PUBLISHED", publication: { ownerId: userId } } }),
    getUserRank(userId),
  ]);
  const publicationsSubscribed = new Set([...subPubs.map((s) => s.publicationId), ...passPubs.map((p) => p.publicationId)]).size;

  const level = levelForXp(u.xp);
  const totalNum = Number(u.totalSupported);
  const ctx: BadgeContext = {
    level,
    totalSupported: totalNum,
    purchaseCount: u.purchaseCount,
    publicationsSubscribed,
    publicationsCreated,
    postsPublished,
    subscriberCount: pubAgg._sum.subscriberCount ?? 0,
    followerCount: pubAgg._sum.followerCount ?? 0,
    totalViews: postAgg._sum.viewCount ?? 0,
    totalLikes: postAgg._sum.likeCount ?? 0,
    rank,
  };
  return {
    userId,
    name: u.displayName?.trim() || u.minecraftLink?.playerName || u.name?.trim() || "A gnome",
    displayName: u.displayName,
    handle: u.handle,
    bio: u.bio,
    uuid: u.minecraftLink?.uuid ?? null,
    xp: u.xp,
    level,
    progress: levelProgress(u.xp),
    totalSupported: toMoneyString(money(u.totalSupported.toString())),
    totalSupportedNum: totalNum,
    purchaseCount: u.purchaseCount,
    publicationsSubscribed,
    rank,
    hideFromLeaderboard: u.hideFromLeaderboard,
    equipped: { nameColor: u.nameColor, nameEffect: u.nameEffect, featuredBadge: u.featuredBadge },
    cosmetics: { level, color: resolveColor(u.nameColor, level), effect: resolveEffect(u.nameEffect, level), featuredBadgeId: u.featuredBadge },
    badges: badgesFor(ctx),
  };
}
