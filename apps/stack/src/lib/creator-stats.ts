import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";
import { displayNameOf } from "@/lib/name-style";

/**
 * Owner-facing insight reads for the manage page. All numbers are NET (after the
 * platform fee, currently 0) - what the publication actually earned. Callers must gate
 * access to founders/co-owners (the manage page does via getPublicationForEdit).
 */

export interface PublicationRevenue {
  subscriptions: string; // all-time net from paid subscription charges
  passes: string; // all-time net from prepaid passes
  unlocks: string; // all-time net from per-post unlocks
  total: string;
}

/** All-time net revenue for a publication, split by source. */
export async function getPublicationRevenue(publicationId: string): Promise<PublicationRevenue> {
  const [subAgg, passAgg, unlockAgg] = await Promise.all([
    prisma.subscriptionCharge.aggregate({ _sum: { net: true }, where: { status: "PAID", subscription: { publicationId } } }),
    prisma.pass.aggregate({ _sum: { net: true }, where: { publicationId } }),
    prisma.postUnlock.aggregate({ _sum: { net: true }, where: { post: { publicationId } } }),
  ]);
  const subs = money(subAgg._sum.net?.toString() ?? "0");
  const passes = money(passAgg._sum.net?.toString() ?? "0");
  const unlocks = money(unlockAgg._sum.net?.toString() ?? "0");
  return {
    subscriptions: toMoneyString(subs),
    passes: toMoneyString(passes),
    unlocks: toMoneyString(unlocks),
    total: toMoneyString(subs.plus(passes).plus(unlocks)),
  };
}

/** Net unlock revenue + buyer count per post (postId -> {net, count}), for a publication. */
export async function getPostUnlockRevenue(publicationId: string): Promise<Map<string, { net: string; count: number }>> {
  const groups = await prisma.postUnlock.groupBy({
    by: ["postId"],
    where: { post: { publicationId } },
    _sum: { net: true },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.postId, { net: toMoneyString(money(g._sum.net?.toString() ?? "0")), count: g._count._all }]));
}

export interface SubscriberRow {
  name: string;
  uuid: string | null;
  tierName: string;
  interval: string; // MONTHLY | WEEKLY
  price: string;
  status: string; // ACTIVE | PAST_DUE
  since: string; // ISO date the subscription began
}

/** Current (active + past-due) subscribers of a publication, newest first. */
export async function getPublicationSubscribers(publicationId: string, take = 200): Promise<SubscriberRow[]> {
  const rows = await prisma.subscription.findMany({
    where: { publicationId, status: { in: ["ACTIVE", "PAST_DUE"] } },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      interval: true,
      priceAmount: true,
      status: true,
      createdAt: true,
      tier: { select: { name: true } },
      subscriber: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
    },
  });
  return rows.map((s) => ({
    name: displayNameOf(s.subscriber),
    uuid: s.subscriber.minecraftLink?.uuid ?? null,
    tierName: s.tier.name,
    interval: s.interval,
    price: toMoneyString(money(s.priceAmount.toString())),
    status: s.status,
    since: s.createdAt.toISOString(),
  }));
}

export interface PayoutRow {
  amount: string;
  toName: string | null;
  status: string;
  createdAt: string;
}

/** Past payout requests for a publication, newest first. */
export async function getPublicationPayoutHistory(publicationId: string, take = 50): Promise<PayoutRow[]> {
  const rows = await prisma.publicationPayout.findMany({
    where: { publicationId },
    orderBy: { createdAt: "desc" },
    take,
    select: { amount: true, toName: true, status: true, createdAt: true },
  });
  return rows.map((r) => ({
    amount: toMoneyString(money(r.amount.toString())),
    toName: r.toName,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Distinct logged-in readers per post (postId -> count), for a publication. */
export async function getPostUniqueReads(publicationId: string): Promise<Map<string, number>> {
  const groups = await prisma.postView.groupBy({
    by: ["postId"],
    where: { post: { publicationId } },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.postId, g._count._all]));
}

export interface Last30 {
  revenue: string; // net, all sources
  views: number; // total views (anonymous + logged-in) in the window, from PostViewDaily
  readers: number; // distinct logged-in reads recorded in the window (a subset of views)
  newSubs: number;
  endedSubs: number;
}

/** The "how is it going this week" strip: the last 30 days, where every other
 *  number on the dashboard is all-time. */
export async function getLast30(publicationId: string): Promise<Last30> {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [subAgg, passAgg, unlockAgg, viewAgg, readers, newSubs, endedSubs] = await Promise.all([
    prisma.subscriptionCharge.aggregate({
      _sum: { net: true },
      where: { status: "PAID", refundedAt: null, createdAt: { gte: since }, subscription: { publicationId } },
    }),
    prisma.pass.aggregate({ _sum: { net: true }, where: { publicationId, createdAt: { gte: since }, refundedAt: null } }),
    prisma.postUnlock.aggregate({ _sum: { net: true }, where: { post: { publicationId }, createdAt: { gte: since }, refundedAt: null } }),
    // Total views (every counted hit), from the per-day buckets - the lifetime
    // viewCount has no time dimension. Distinct from `readers` below.
    prisma.postViewDaily.aggregate({ _sum: { count: true }, where: { day: { gte: since }, post: { publicationId } } }),
    prisma.postView.count({ where: { post: { publicationId }, createdAt: { gte: since } } }),
    prisma.subscription.count({ where: { publicationId, createdAt: { gte: since } } }),
    // EXPIRED rows are only ever touched by the expiry itself, so updatedAt ~ ended-at.
    prisma.subscription.count({ where: { publicationId, status: "EXPIRED", updatedAt: { gte: since } } }),
  ]);
  const revenue = money(subAgg._sum.net?.toString() ?? "0")
    .plus(money(passAgg._sum.net?.toString() ?? "0"))
    .plus(money(unlockAgg._sum.net?.toString() ?? "0"));
  return { revenue: toMoneyString(revenue), views: viewAgg._sum.count ?? 0, readers, newSubs, endedSubs };
}

export interface SaleRow {
  kind: "subscription" | "pass" | "unlock";
  buyer: string;
  detail: string; // tier / pass option / post title
  net: string;
  at: string;
}

/** The creator's bank statement: who bought what for how much, newest first. */
export async function getRecentSales(publicationId: string, take = 15): Promise<SaleRow[]> {
  const buyerSelect = { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } };
  const [charges, passes, unlocks] = await Promise.all([
    prisma.subscriptionCharge.findMany({
      where: { status: "PAID", refundedAt: null, subscription: { publicationId } },
      orderBy: { createdAt: "desc" },
      take,
      select: { net: true, createdAt: true, subscription: { select: { subscriber: buyerSelect, tier: { select: { name: true } } } } },
    }),
    // net > 0 keeps $0 comp passes (access grants, not sales) out of the feed.
    prisma.pass.findMany({
      where: { publicationId, refundedAt: null, net: { gt: 0 } },
      orderBy: { createdAt: "desc" },
      take,
      select: { net: true, createdAt: true, holder: buyerSelect, passOption: { select: { name: true } } },
    }),
    prisma.postUnlock.findMany({
      where: { post: { publicationId }, refundedAt: null, net: { gt: 0 } },
      orderBy: { createdAt: "desc" },
      take,
      select: { net: true, createdAt: true, user: buyerSelect, post: { select: { title: true } } },
    }),
  ]);
  return [
    ...charges.map((c) => ({
      kind: "subscription" as const,
      buyer: displayNameOf(c.subscription.subscriber),
      detail: c.subscription.tier.name,
      net: toMoneyString(money(c.net.toString())),
      at: c.createdAt.toISOString(),
    })),
    ...passes.map((p) => ({
      kind: "pass" as const,
      buyer: displayNameOf(p.holder),
      detail: p.passOption?.name ?? "Pass",
      net: toMoneyString(money(p.net.toString())),
      at: p.createdAt.toISOString(),
    })),
    ...unlocks.map((u) => ({
      kind: "unlock" as const,
      buyer: displayNameOf(u.user),
      detail: u.post.title,
      net: toMoneyString(money(u.net.toString())),
      at: u.createdAt.toISOString(),
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, take);
}

export interface ChurnRow {
  name: string;
  tierName: string;
  endedAt: string;
}

/** Recently-ended subscriptions (the growth chart counts joins but not losses,
 *  so a shrinking publication can chart as growth without this). */
export async function getEndedSubscriptions(publicationId: string, take = 10): Promise<ChurnRow[]> {
  const rows = await prisma.subscription.findMany({
    where: { publicationId, status: "EXPIRED" },
    orderBy: { updatedAt: "desc" },
    take,
    select: {
      updatedAt: true,
      tier: { select: { name: true } },
      subscriber: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });
  return rows.map((r) => ({ name: displayNameOf(r.subscriber), tierName: r.tier.name, endedAt: r.updatedAt.toISOString() }));
}

export interface PostStatsDetail {
  daily: { day: string; reads: number }[]; // last 30 days of first-reads, oldest first
  uniqueReads: number;
  unlockCount: number;
  unlockNet: string;
  unlockBuyers: { buyer: string; net: string; at: string }[];
  conversionPct: number | null; // unlocks / unique reads, paid posts only
}

/** Per-post deep stats: readers over time + who bought the unlock. */
export async function getPostStatsDetail(postId: string, paid: boolean): Promise<PostStatsDetail> {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [recentViews, uniqueReads, unlockAgg, unlockRows] = await Promise.all([
    prisma.postView.findMany({ where: { postId, createdAt: { gte: since } }, select: { createdAt: true } }),
    prisma.postView.count({ where: { postId } }),
    prisma.postUnlock.aggregate({ _sum: { net: true }, _count: { _all: true }, where: { postId } }),
    prisma.postUnlock.findMany({
      where: { postId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { net: true, createdAt: true, user: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } } },
    }),
  ]);

  const byDay = new Map<string, number>();
  for (const v of recentViews) {
    const day = v.createdAt.toISOString().slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const daily: { day: string; reads: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    daily.push({ day, reads: byDay.get(day) ?? 0 });
  }

  const unlockCount = unlockAgg._count._all;
  return {
    daily,
    uniqueReads,
    unlockCount,
    unlockNet: toMoneyString(money(unlockAgg._sum.net?.toString() ?? "0")),
    unlockBuyers: unlockRows.map((u) => ({
      buyer: displayNameOf(u.user),
      net: toMoneyString(money(u.net.toString())),
      at: u.createdAt.toISOString(),
    })),
    conversionPct: paid && uniqueReads > 0 ? Math.round((unlockCount / uniqueReads) * 100) : null,
  };
}

export interface AudienceAnalytics {
  weekly: { weeksAgo: number; subscribers: number }[]; // new paid subscribers per week, oldest first
  newSubs12w: number;
  topPosts: { slug: string; title: string; views: number; uniqueReads: number }[];
}

/** Subscriber growth over the last 12 weeks + the publication's most-viewed posts. */
export async function getAudienceAnalytics(publicationId: string): Promise<AudienceAnalytics> {
  const weeks = 12;
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const since = new Date(now - weeks * weekMs);

  const [subs, topPosts] = await Promise.all([
    prisma.subscription.findMany({ where: { publicationId, createdAt: { gte: since } }, select: { createdAt: true } }),
    prisma.post.findMany({
      where: { publicationId, status: "PUBLISHED" },
      orderBy: { viewCount: "desc" },
      take: 5,
      select: { slug: true, title: true, viewCount: true, _count: { select: { views: true } } },
    }),
  ]);

  const buckets = new Array(weeks).fill(0) as number[];
  for (const s of subs) {
    const idx = Math.floor((now - s.createdAt.getTime()) / weekMs); // 0 = current week
    if (idx >= 0 && idx < weeks) buckets[weeks - 1 - idx]++; // oldest week first
  }
  const weekly = buckets.map((count, i) => ({ weeksAgo: weeks - i, subscribers: count }));

  return {
    weekly,
    newSubs12w: subs.length,
    topPosts: topPosts.map((p) => ({ slug: p.slug, title: p.title, views: p.viewCount, uniqueReads: p._count.views })),
  };
}
