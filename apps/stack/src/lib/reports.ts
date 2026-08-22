import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { userSearchWhere } from "@/lib/user-search";
import { ChargeStatus, LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { reservedOutflow, pendingVerificationsWhere, isWorkerStale } from "@/lib/admin/metrics";

const EXPORT_CAP = 50000;

// ---- Net-revenue-by-publication helper --------------------------------------

/**
 * Lifetime net earnings (what reached creators) per publication, summed across
 * paid subscription charges, passes, and post unlocks. Returns a map keyed by
 * publicationId. Empty input -> empty map (skips all queries).
 */
async function netRaisedByPublication(publicationIds: string[]): Promise<Map<string, Decimal>> {
  const out = new Map<string, Decimal>();
  if (publicationIds.length === 0) return out;
  const add = (pubId: string, v: Decimal) => out.set(pubId, (out.get(pubId) ?? new Decimal(0)).plus(v));

  const [charges, passes, unlocks] = await Promise.all([
    // Subscriptions have no publicationId column on the charge; go via subscription.
    prisma.subscriptionCharge.findMany({
      where: { status: ChargeStatus.PAID, subscription: { publicationId: { in: publicationIds } } },
      select: { net: true, subscription: { select: { publicationId: true } } },
    }),
    prisma.pass.groupBy({ by: ["publicationId"], where: { publicationId: { in: publicationIds } }, _sum: { net: true } }),
    // PostUnlock has no publicationId; go via post.
    prisma.postUnlock.findMany({
      where: { post: { publicationId: { in: publicationIds } } },
      select: { net: true, post: { select: { publicationId: true } } },
    }),
  ]);

  for (const c of charges) add(c.subscription.publicationId, money(c.net.toString()));
  for (const p of passes) add(p.publicationId, money((p._sum.net ?? 0).toString()));
  for (const u of unlocks) add(u.post.publicationId, money(u.net.toString()));
  return out;
}

// ---- Player / user directory ------------------------------------------------

export interface DirectoryRow {
  id: string;
  name: string;
  uuid: string | null;
  discordId: string | null;
  role: string;
  linked: boolean;
  balance: string;
  deposited: string;
  withdrawn: string;
  supported: string; // gross net spent supporting publications (leaderboard total)
  publications: number;
  raised: string; // net raised across own publications
}

export const PLAYER_SORTS = ["recent", "name", "balance", "supported", "raised"] as const;
export const PLAYER_FILTERS = ["all", "linked", "unlinked", "admin", "creators"] as const;
export type PlayerSort = (typeof PLAYER_SORTS)[number];
export type PlayerFilter = (typeof PLAYER_FILTERS)[number];

export async function getPlayerDirectory(
  opts: { query?: string; sort?: PlayerSort; filter?: PlayerFilter } = {},
): Promise<DirectoryRow[]> {
  const q = opts.query?.trim();
  const sort: PlayerSort = opts.sort ?? "recent";
  const filter: PlayerFilter = opts.filter ?? "all";

  const and: Prisma.UserWhereInput[] = [];
  if (q) and.push(userSearchWhere(q));
  if (filter === "linked") and.push({ minecraftLink: { status: "ACTIVE" } });
  else if (filter === "unlinked")
    and.push({ OR: [{ minecraftLink: { is: null } }, { minecraftLink: { status: { not: "ACTIVE" } } }] });
  else if (filter === "admin") and.push({ role: "ADMIN" });
  else if (filter === "creators") and.push({ publications: { some: {} } });
  const where: Prisma.UserWhereInput = and.length ? { AND: and } : {};

  const users = await prisma.user.findMany({
    where,
    include: {
      minecraftLink: true,
      ledgerAccount: { select: { id: true, balance: true } },
      _count: { select: { publications: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  const ids = users.map((u) => u.id);
  const acctIds = users.map((u) => u.ledgerAccount?.id).filter((x): x is string => !!x);
  const acctToUser = new Map(users.filter((u) => u.ledgerAccount).map((u) => [u.ledgerAccount!.id, u.id]));

  // Publications owned by these users (for the net-raised rollup).
  const ownedPubs = await prisma.publication.findMany({ where: { ownerId: { in: ids } }, select: { id: true, ownerId: true } });
  const pubOwner = new Map(ownedPubs.map((p) => [p.id, p.ownerId]));

  const [depByAcct, wdByUser, netByPub] = await Promise.all([
    acctIds.length
      ? prisma.ledgerPosting.groupBy({
          by: ["accountId"],
          where: { accountId: { in: acctIds }, amount: { gt: 0 }, txn: { type: LedgerTxnType.DEPOSIT } },
          _sum: { amount: true },
        })
      : Promise.resolve([]),
    prisma.withdrawal.groupBy({ by: ["userId"], where: { userId: { in: ids }, status: WithdrawalStatus.SENT }, _sum: { amount: true } }),
    netRaisedByPublication(ownedPubs.map((p) => p.id)),
  ]);

  const depMap = new Map<string, Decimal>();
  for (const r of depByAcct) {
    const uid = acctToUser.get(r.accountId);
    if (uid) depMap.set(uid, money((r._sum.amount ?? 0).toString()));
  }
  const wdMap = new Map(wdByUser.map((r) => [r.userId, money((r._sum.amount ?? 0).toString())]));

  // Roll publication net-raised up to its owner.
  const raisedByUser = new Map<string, Decimal>();
  for (const [pubId, net] of netByPub) {
    const owner = pubOwner.get(pubId);
    if (owner) raisedByUser.set(owner, (raisedByUser.get(owner) ?? new Decimal(0)).plus(net));
  }

  const rows: DirectoryRow[] = users.map((u) => ({
    id: u.id,
    name: u.minecraftLink?.playerName ?? u.name ?? "Player",
    uuid: u.minecraftLink?.uuid ?? null,
    discordId: u.discordId ?? null,
    role: u.role,
    linked: u.minecraftLink?.status === "ACTIVE",
    balance: toMoneyString(u.ledgerAccount ? money(u.ledgerAccount.balance.toString()) : new Decimal(0)),
    deposited: toMoneyString(depMap.get(u.id) ?? new Decimal(0)),
    withdrawn: toMoneyString(wdMap.get(u.id) ?? new Decimal(0)),
    supported: toMoneyString(money(u.totalSupported.toString())),
    publications: u._count.publications,
    raised: toMoneyString(raisedByUser.get(u.id) ?? new Decimal(0)),
  }));

  if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === "balance") rows.sort((a, b) => money(b.balance).comparedTo(money(a.balance)));
  else if (sort === "supported") rows.sort((a, b) => money(b.supported).comparedTo(money(a.supported)));
  else if (sort === "raised") rows.sort((a, b) => money(b.raised).comparedTo(money(a.raised)));

  return rows;
}

// ---- Paginated audit log ----------------------------------------------------

export async function getAuditPage(page: number, pageSize = 50) {
  const safePage = Math.max(1, page || 1);
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, skip: (safePage - 1) * pageSize, take: pageSize }),
    prisma.auditLog.count(),
  ]);
  return { rows, total, page: safePage, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

// ---- Operator overview KPIs -------------------------------------------------

export interface AdminOverview {
  players: { total: number; linked: number };
  publications: { total: number; active: number; pendingReview: number };
  subscriptions: { active: number; pastDue: number };
  pendingVerifications: number;
  withdrawals: { pending: number; pendingAmount: string; needsReconcile: number; failed: number };
  last24h: { deposits: string; revenue: string; payouts: string; fees: string };
  ingest: { cursor: string | null; lastPolledAt: string | null; stale: boolean };
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [
    totalPlayers,
    linkedPlayers,
    totalPublications,
    activePublications,
    pendingReview,
    activeSubs,
    pastDueSubs,
    pendingVerifications,
    wStatus,
    payoutReserved,
    failedCount,
    depAgg,
    chargeAgg,
    passAgg,
    unlockAgg,
    payoutAgg,
    feeAgg,
    cursor,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.minecraftLink.count({ where: { status: "ACTIVE" } }),
    prisma.publication.count(),
    prisma.publication.count({ where: { status: "ACTIVE" } }),
    prisma.publication.count({ where: { status: "PENDING_REVIEW" } }),
    prisma.subscription.count({ where: { status: "ACTIVE" } }),
    prisma.subscription.count({ where: { status: "PAST_DUE" } }),
    prisma.linkVerification.count({ where: pendingVerificationsWhere() }),
    prisma.withdrawal.groupBy({ by: ["status"], _count: { _all: true }, _sum: { amount: true } }),
    prisma.publicationPayout.count({ where: reservedOutflow() }),
    prisma.withdrawal.count({ where: { status: WithdrawalStatus.FAILED } }),
    prisma.processedPosting.aggregate({ _sum: { amount: true }, where: { kind: { in: ["DEPOSIT", "VERIFICATION"] }, createdAt: { gte: cutoff } } }),
    prisma.subscriptionCharge.aggregate({ _sum: { gross: true }, where: { status: ChargeStatus.PAID, createdAt: { gte: cutoff } } }),
    prisma.pass.aggregate({ _sum: { amountPaid: true }, where: { createdAt: { gte: cutoff } } }),
    prisma.postUnlock.aggregate({ _sum: { amountPaid: true }, where: { createdAt: { gte: cutoff } } }),
    prisma.publicationPayout.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT, updatedAt: { gte: cutoff } } }),
    prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, account: { type: "FEE" }, txn: { createdAt: { gte: cutoff } } } }),
    prisma.ingestCursor.findUnique({ where: { id: 1 } }),
  ]);

  const byStatus = (s: WithdrawalStatus) => wStatus.find((r) => r.status === s);
  const pend = byStatus(WithdrawalStatus.PENDING);
  const needs = byStatus(WithdrawalStatus.NEEDS_RECONCILE);
  const revenue24h = money((chargeAgg._sum.gross ?? 0).toString())
    .plus(money((passAgg._sum.amountPaid ?? 0).toString()))
    .plus(money((unlockAgg._sum.amountPaid ?? 0).toString()));

  return {
    players: { total: totalPlayers, linked: linkedPlayers },
    publications: { total: totalPublications, active: activePublications, pendingReview },
    subscriptions: { active: activeSubs, pastDue: pastDueSubs },
    pendingVerifications,
    withdrawals: {
      pending: (pend?._count._all ?? 0) + payoutReserved,
      pendingAmount: toMoneyString(money((pend?._sum.amount ?? 0).toString())),
      needsReconcile: needs?._count._all ?? 0,
      failed: failedCount,
    },
    last24h: {
      deposits: toMoneyString(money((depAgg._sum.amount ?? 0).toString())),
      revenue: toMoneyString(revenue24h),
      payouts: toMoneyString(money((payoutAgg._sum.amount ?? 0).toString())),
      fees: toMoneyString(money((feeAgg._sum.amount ?? 0).toString())),
    },
    ingest: {
      cursor: cursor?.lastPostingId?.toString() ?? null,
      lastPolledAt: cursor?.lastPolledAt?.toISOString() ?? null,
      stale: isWorkerStale(cursor?.lastPolledAt),
    },
  };
}

// ---- Per-user report (for gov-data requests) --------------------------------

export async function getPlayerReport(identifier: string) {
  const id = identifier.trim();
  if (!id) return null;

  const ci = (s: string) => ({ equals: s, mode: "insensitive" as const });
  const link = await prisma.minecraftLink.findFirst({ where: { OR: [{ uuid: ci(id) }, { playerName: ci(id) }] } });
  const user = await prisma.user.findFirst({
    where: { OR: [...(link ? [{ id: link.userId }] : []), { id }, { name: ci(id) }, { discordId: ci(id) }, { email: ci(id) }] },
    include: { minecraftLink: true, ledgerAccount: true },
  });
  if (!user) return null;

  const accountId = user.ledgerAccount?.id;
  const [depAgg, wdAgg, withdrawals, publications, recentCharges, recentPasses, recentUnlocks] = await Promise.all([
    accountId
      ? prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { accountId, amount: { gt: 0 }, txn: { type: LedgerTxnType.DEPOSIT } } })
      : Promise.resolve({ _sum: { amount: null } }),
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: { userId: user.id, status: WithdrawalStatus.SENT } }),
    prisma.withdrawal.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.publication.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: "desc" }, select: { id: true, slug: true, title: true, status: true, subscriberCount: true, postCount: true } }),
    prisma.subscriptionCharge.findMany({
      where: { status: ChargeStatus.PAID, subscription: { subscriberId: user.id } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, gross: true, net: true, createdAt: true, subscription: { select: { publication: { select: { title: true, slug: true } } } } },
    }),
    prisma.pass.findMany({
      where: { holderId: user.id },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, amountPaid: true, net: true, createdAt: true, publication: { select: { title: true, slug: true } } },
    }),
    prisma.postUnlock.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, amountPaid: true, net: true, createdAt: true, post: { select: { title: true, slug: true, publication: { select: { title: true, slug: true } } } } },
    }),
  ]);

  const raisedByPub = await netRaisedByPublication(publications.map((p) => p.id));

  type PurchaseRow = { id: string; kind: "subscription" | "pass" | "unlock"; publication: string; slug: string; gross: string; net: string; at: string };
  const recentPurchases: PurchaseRow[] = [
    ...recentCharges.map((c) => ({
      id: c.id,
      kind: "subscription" as const,
      publication: c.subscription.publication.title,
      slug: c.subscription.publication.slug,
      gross: c.gross.toString(),
      net: c.net.toString(),
      at: c.createdAt.toISOString(),
    })),
    ...recentPasses.map((p) => ({
      id: p.id,
      kind: "pass" as const,
      publication: p.publication.title,
      slug: p.publication.slug,
      gross: p.amountPaid.toString(),
      net: p.net.toString(),
      at: p.createdAt.toISOString(),
    })),
    ...recentUnlocks.map((u) => ({
      id: u.id,
      kind: "unlock" as const,
      publication: u.post.publication.title,
      slug: u.post.publication.slug,
      gross: u.amountPaid.toString(),
      net: u.net.toString(),
      at: u.createdAt.toISOString(),
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 20);

  return {
    user: {
      id: user.id,
      name: user.name,
      discordId: user.discordId,
      role: user.role,
      moderation: user.moderation,
      moderationReason: user.moderationReason,
      moderatedAt: user.moderatedAt ? user.moderatedAt.toISOString() : null,
      createdAt: user.createdAt.toISOString(),
    },
    link: user.minecraftLink
      ? { uuid: user.minecraftLink.uuid, playerName: user.minecraftLink.playerName, status: user.minecraftLink.status, linkedAt: user.minecraftLink.linkedAt.toISOString() }
      : null,
    balance: user.ledgerAccount ? toMoneyString(money(user.ledgerAccount.balance.toString())) : "0.00",
    totalDeposited: toMoneyString(money((depAgg._sum.amount ?? 0).toString())),
    totalWithdrawn: toMoneyString(money((wdAgg._sum.amount ?? 0).toString())),
    totalSupported: toMoneyString(money(user.totalSupported.toString())),
    purchaseCount: user.purchaseCount,
    publications: publications.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      subscriberCount: p.subscriberCount,
      postCount: p.postCount,
      raisedNet: toMoneyString(raisedByPub.get(p.id) ?? new Decimal(0)),
    })),
    withdrawals: withdrawals.map((w) => ({
      id: w.id,
      amount: w.amount.toString(),
      status: w.status,
      toUuid: w.toUuid,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      createdAt: w.createdAt.toISOString(),
    })),
    recentPurchases,
  };
}

// ---- CSV exports ------------------------------------------------------------

function cell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}
function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n");
}

export const EXPORT_TYPES = ["audit", "transactions", "withdrawals", "payouts", "subscriptions", "passes", "unlocks", "publications"] as const;
export type ExportType = (typeof EXPORT_TYPES)[number];

export async function buildExportCsv(type: string): Promise<string | null> {
  switch (type) {
    case "audit": {
      const rows = await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: EXPORT_CAP });
      return toCsv(
        ["createdAt", "actorType", "actorId", "action", "targetType", "targetId", "data"],
        rows.map((r) => [r.createdAt.toISOString(), r.actorType, r.actorId, r.action, r.targetType, r.targetId, r.data]),
      );
    }
    case "transactions": {
      const rows = await prisma.ledgerPosting.findMany({
        include: { txn: true, account: { include: { user: { include: { minecraftLink: true } } } } },
        orderBy: { txn: { createdAt: "desc" } },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "txnId", "txnType", "memo", "account", "amount", "balanceAfter"],
        rows.map((p) => {
          const acct = p.account.key ?? p.account.user?.minecraftLink?.playerName ?? p.account.user?.name ?? p.account.userId ?? p.accountId;
          return [p.txn.createdAt.toISOString(), p.txnId, p.txn.type, p.txn.memo, acct, p.amount.toString(), p.balanceAfter.toString()];
        }),
      );
    }
    case "withdrawals": {
      const rows = await prisma.withdrawal.findMany({
        include: { user: { include: { minecraftLink: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "player", "uuid", "amount", "status", "toUuid", "dcapiTxnId"],
        rows.map((w) => [w.createdAt.toISOString(), w.user.minecraftLink?.playerName ?? w.user.name, w.user.minecraftLink?.uuid, w.amount.toString(), w.status, w.toUuid, w.dcapiTxnId?.toString()]),
      );
    }
    case "payouts": {
      const rows = await prisma.publicationPayout.findMany({
        include: { publication: { select: { title: true, slug: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "publication", "slug", "amount", "status", "toName", "toUuid", "dcapiTxnId"],
        rows.map((p) => [p.createdAt.toISOString(), p.publication.title, p.publication.slug, p.amount.toString(), p.status, p.toName, p.toUuid, p.dcapiTxnId?.toString()]),
      );
    }
    case "subscriptions": {
      const rows = await prisma.subscriptionCharge.findMany({
        include: {
          subscription: {
            select: {
              interval: true,
              publication: { select: { title: true, slug: true } },
              subscriber: { include: { minecraftLink: true } },
              tier: { select: { name: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "publication", "slug", "subscriber", "uuid", "tier", "interval", "gross", "fee", "net", "status", "periodStart", "periodEnd"],
        rows.map((c) => [
          c.createdAt.toISOString(),
          c.subscription.publication.title,
          c.subscription.publication.slug,
          c.subscription.subscriber.minecraftLink?.playerName ?? c.subscription.subscriber.name,
          c.subscription.subscriber.minecraftLink?.uuid,
          c.subscription.tier.name,
          c.subscription.interval,
          c.gross.toString(),
          c.fee.toString(),
          c.net.toString(),
          c.status,
          c.periodStart.toISOString(),
          c.periodEnd.toISOString(),
        ]),
      );
    }
    case "passes": {
      const rows = await prisma.pass.findMany({
        include: { publication: { select: { title: true, slug: true } }, holder: { include: { minecraftLink: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "publication", "slug", "holder", "uuid", "amountPaid", "fee", "net", "startedAt", "expiresAt"],
        rows.map((p) => [
          p.createdAt.toISOString(),
          p.publication.title,
          p.publication.slug,
          p.holder.minecraftLink?.playerName ?? p.holder.name,
          p.holder.minecraftLink?.uuid,
          p.amountPaid.toString(),
          p.fee.toString(),
          p.net.toString(),
          p.startedAt.toISOString(),
          p.expiresAt.toISOString(),
        ]),
      );
    }
    case "unlocks": {
      const rows = await prisma.postUnlock.findMany({
        include: { post: { select: { title: true, slug: true, publication: { select: { title: true, slug: true } } } }, user: { include: { minecraftLink: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "publication", "post", "postSlug", "user", "uuid", "amountPaid", "fee", "net"],
        rows.map((u) => [
          u.createdAt.toISOString(),
          u.post.publication.title,
          u.post.title,
          u.post.slug,
          u.user.minecraftLink?.playerName ?? u.user.name,
          u.user.minecraftLink?.uuid,
          u.amountPaid.toString(),
          u.fee.toString(),
          u.net.toString(),
        ]),
      );
    }
    case "publications": {
      const rows = await prisma.publication.findMany({
        include: { owner: { include: { minecraftLink: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      const raisedByPub = await netRaisedByPublication(rows.map((r) => r.id));
      return toCsv(
        ["createdAt", "slug", "title", "category", "status", "owner", "ownerUuid", "subscribers", "followers", "posts", "raisedNet", "featured"],
        rows.map((c) => [
          c.createdAt.toISOString(),
          c.slug,
          c.title,
          c.category,
          c.status,
          c.owner.minecraftLink?.playerName ?? c.owner.name,
          c.owner.minecraftLink?.uuid,
          c.subscriberCount,
          c.followerCount,
          c.postCount,
          toMoneyString(raisedByPub.get(c.id) ?? new Decimal(0)),
          c.featured,
        ]),
      );
    }
    default:
      return null;
  }
}
