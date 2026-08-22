import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";
import { likeContains } from "@/lib/user-search";

const EXPORT_CAP = 50000;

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
  contributed: string; // gross given
  campaigns: number;
  raised: string; // net raised across own campaigns
  escrow: string; // funds held in escrow across own campaigns (undistributed)
}

export const PLAYER_SORTS = ["recent", "name", "balance", "deposited", "contributed", "campaigns", "raised", "escrow"] as const;
export const PLAYER_FILTERS = ["all", "linked", "unlinked", "admin", "creators"] as const;
export type PlayerSort = (typeof PLAYER_SORTS)[number];
export type PlayerFilter = (typeof PLAYER_FILTERS)[number];
export type SortDir = "asc" | "desc";

// Whitelisted ORDER BY expressions, keyed to the inner-query aliases below.
// Never interpolate user input as SQL.
const PLAYER_ORDER: Record<PlayerSort, Prisma.Sql> = {
  recent: Prisma.raw("s.created"),
  name: Prisma.raw("s.name_key"),
  balance: Prisma.raw("s.balance_n"),
  deposited: Prisma.raw("s.deposited_n"),
  contributed: Prisma.raw("s.contributed_n"),
  campaigns: Prisma.raw("s.campaigns"),
  raised: Prisma.raw("s.raised_n"),
  escrow: Prisma.raw("s.escrow_n"),
};

interface RawPlayerRow {
  id: string;
  name: string;
  uuid: string | null;
  discordId: string | null;
  role: string;
  linked: boolean;
  balance: string;
  deposited: string;
  withdrawn: string;
  contributed: string;
  campaigns: number;
  raised: string;
  escrow: string;
}

export interface PlayerRoster {
  rows: DirectoryRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sort: PlayerSort;
  dir: SortDir;
}

/**
 * Operator roster: every user's wallet + lifetime financials, sorted and
 * paginated entirely in SQL so any column orders the WHOLE set (not just a
 * prefetched window). Money is summed as exact NUMERIC and returned as 2dp
 * strings. Aggregates use correlated subqueries (no join fan-out):
 *  - deposited: positive DEPOSIT postings on the user's wallet
 *  - withdrawn: SENT wallet withdrawals
 *  - contributed: Σ gross of contributions made
 *  - raised: Σ net across owned campaigns
 *  - escrow: Σ balances of the owned campaigns' escrow accounts (undistributed)
 */
export async function queryPlayerRoster(
  opts: { query?: string; sort?: PlayerSort; dir?: SortDir; filter?: PlayerFilter; page?: number; pageSize?: number } = {},
): Promise<PlayerRoster> {
  const q = opts.query?.trim();
  const sort: PlayerSort = (PLAYER_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as PlayerSort) : "recent";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const filter: PlayerFilter = (PLAYER_FILTERS as readonly string[]).includes(opts.filter ?? "") ? (opts.filter as PlayerFilter) : "all";
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = opts.pageSize ?? 50;

  // Filters mirror userSearchWhere (id / name / discord / MC name / uuid) and the
  // roster filter chips, as a SQL fragment shared by the page + count queries.
  const conds: Prisma.Sql[] = [];
  if (q) {
    const like = likeContains(q);
    conds.push(
      Prisma.sql`(u.id = ${q} OR u.name ILIKE ${like} OR u."discordId" ILIKE ${like} OR ml."playerName" ILIKE ${like} OR ml.uuid ILIKE ${like})`,
    );
  }
  if (filter === "linked") conds.push(Prisma.sql`ml.status = 'ACTIVE'`);
  else if (filter === "unlinked") conds.push(Prisma.sql`(ml.id IS NULL OR ml.status <> 'ACTIVE')`);
  else if (filter === "admin") conds.push(Prisma.sql`u.role = 'ADMIN'`);
  else if (filter === "creators") conds.push(Prisma.sql`EXISTS (SELECT 1 FROM "Campaign" c WHERE c."ownerId" = u.id)`);
  const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;

  const base = Prisma.sql`
    FROM "User" u
    LEFT JOIN "MinecraftLink" ml ON ml."userId" = u.id
    LEFT JOIN "LedgerAccount" la ON la."userId" = u.id
    ${where}
  `;

  const orderExpr = PLAYER_ORDER[sort];
  const dirSql = dir === "asc" ? Prisma.raw("ASC") : Prisma.raw("DESC");

  const [rows, countRows] = await Promise.all([
    prisma.$queryRaw<RawPlayerRow[]>(Prisma.sql`
      SELECT s.id, s.name, s.uuid, s."discordId", s.role, s.linked,
             s.balance_n::text     AS balance,
             s.deposited_n::text   AS deposited,
             s.withdrawn_n::text   AS withdrawn,
             s.contributed_n::text AS contributed,
             s.campaigns,
             s.raised_n::text      AS raised,
             s.escrow_n::text      AS escrow
      FROM (
        SELECT
          u.id,
          coalesce(ml."playerName", u.name, 'Player') AS name,
          ml.uuid AS uuid,
          u."discordId" AS "discordId",
          u.role::text AS role,
          coalesce(ml.status = 'ACTIVE', false) AS linked,
          lower(coalesce(ml."playerName", u.name, '')) AS name_key,
          u."createdAt" AS created,
          coalesce(la.balance, 0) AS balance_n,
          coalesce((SELECT sum(p.amount) FROM "LedgerPosting" p JOIN "LedgerTxn" t ON t.id = p."txnId"
                    WHERE p."accountId" = la.id AND p.amount > 0 AND t.type = 'DEPOSIT'), 0) AS deposited_n,
          coalesce((SELECT sum(w.amount) FROM "Withdrawal" w
                    WHERE w."userId" = u.id AND w.status = 'SENT'), 0) AS withdrawn_n,
          coalesce((SELECT sum(ct.gross) FROM "Contribution" ct
                    WHERE ct."contributorId" = u.id), 0) AS contributed_n,
          (SELECT count(*) FROM "Campaign" c WHERE c."ownerId" = u.id)::int AS campaigns,
          coalesce((SELECT sum(c."raisedNet") FROM "Campaign" c WHERE c."ownerId" = u.id), 0) AS raised_n,
          coalesce((SELECT sum(la2.balance) FROM "Campaign" c
                    JOIN "LedgerAccount" la2 ON la2.key = 'CAMPAIGN:' || c.id
                    WHERE c."ownerId" = u.id), 0) AS escrow_n
        ${base}
      ) s
      ORDER BY ${orderExpr} ${dirSql}, s.created DESC, s.id DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `),
    prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n ${base}`),
  ]);

  const total = Number(countRows[0]?.n ?? 0);
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    sort,
    dir,
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      uuid: r.uuid,
      discordId: r.discordId,
      role: r.role,
      linked: !!r.linked,
      balance: toMoneyString(money(r.balance)),
      deposited: toMoneyString(money(r.deposited)),
      withdrawn: toMoneyString(money(r.withdrawn)),
      contributed: toMoneyString(money(r.contributed)),
      campaigns: Number(r.campaigns),
      raised: toMoneyString(money(r.raised)),
      escrow: toMoneyString(money(r.escrow)),
    })),
  };
}

/**
 * Array-returning roster used by the treasury dashboard's top-N lists. Sorts the
 * whole set desc by the requested metric; callers slice the head.
 */
export async function getPlayerDirectory(
  opts: { query?: string; sort?: PlayerSort; filter?: PlayerFilter } = {},
): Promise<DirectoryRow[]> {
  const { rows } = await queryPlayerRoster({ ...opts, dir: "desc", pageSize: 100 });
  return rows;
}

// ---- Paginated audit log ----------------------------------------------------

export const AUDIT_SORTS = ["time", "action", "actor"] as const;
export type AuditSort = (typeof AUDIT_SORTS)[number];

// Filters for the audit trail (date range, actor, action, target) - used by the
// paginated view AND the complete CSV export, so an investigation/subpoena window
// can be pulled exactly. The AuditLog indexes on action, actorId, createdAt and
// (targetType, targetId) back these.
export interface AuditFilters {
  from?: string; // ISO date; createdAt >= start of this day
  to?: string; // ISO date; createdAt <= end of this day (inclusive)
  actorId?: string;
  action?: string; // substring, case-insensitive
  targetType?: string;
  targetId?: string;
}

function auditWhere(f: AuditFilters): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (f.actorId?.trim()) and.push({ actorId: f.actorId.trim() });
  if (f.action?.trim()) and.push({ action: { contains: f.action.trim(), mode: "insensitive" } });
  if (f.targetType?.trim()) and.push({ targetType: f.targetType.trim() });
  if (f.targetId?.trim()) and.push({ targetId: f.targetId.trim() });
  const created: Prisma.DateTimeFilter = {};
  if (f.from && !Number.isNaN(Date.parse(f.from))) created.gte = new Date(Date.parse(f.from));
  if (f.to && !Number.isNaN(Date.parse(f.to))) created.lt = new Date(Date.parse(f.to) + 86_400_000); // inclusive of the `to` day
  if (created.gte || created.lt) and.push({ createdAt: created });
  return and.length ? { AND: and } : {};
}

export async function getAuditPage(opts: { page?: number; sort?: AuditSort; dir?: SortDir; pageSize?: number; filters?: AuditFilters } = {}) {
  const pageSize = opts.pageSize ?? 50;
  const safePage = Math.max(1, opts.page ?? 1);
  const sort: AuditSort = (AUDIT_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as AuditSort) : "time";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const where = auditWhere(opts.filters ?? {});

  // id is the stable tiebreak for deterministic OFFSET pagination.
  const orderBy: Prisma.AuditLogOrderByWithRelationInput[] =
    sort === "action"
      ? [{ action: dir }, { createdAt: "desc" }, { id: "desc" }]
      : sort === "actor"
        ? [{ actorType: dir }, { createdAt: "desc" }, { id: "desc" }]
        : [{ createdAt: dir }, { id: "desc" }];

  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy, skip: (safePage - 1) * pageSize, take: pageSize }),
    prisma.auditLog.count({ where }),
  ]);
  return { rows, total, page: safePage, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), sort, dir };
}

/**
 * Complete audit-trail CSV for a filter window - NO row cap (a truncated audit
 * export is an evidence-integrity failure). Chronological by default (asc), the
 * order an investigator expects. Streamed in batches.
 */
export async function buildAuditCsv(filters: AuditFilters, order: "asc" | "desc" = "asc"): Promise<string> {
  const where = auditWhere(filters);
  const BATCH = 5000;
  const rows: unknown[][] = [];
  for (let skip = 0; ; skip += BATCH) {
    const page = await prisma.auditLog.findMany({ where, orderBy: [{ createdAt: order }, { id: order }], skip, take: BATCH });
    if (page.length === 0) break;
    for (const r of page) rows.push([r.createdAt.toISOString(), r.actorType, r.actorId, r.action, r.targetType, r.targetId, r.data]);
    if (page.length < BATCH) break;
  }
  return toCsv(["createdAt", "actorType", "actorId", "action", "targetType", "targetId", "data"], rows);
}

// ---- Operator overview KPIs -------------------------------------------------

export interface AdminOverview {
  players: { total: number; linked: number; newWeek: number; creators: number; contributors: number; suspended: number };
  campaigns: { total: number; active: number; pendingReview: number };
  pendingVerifications: number;
  withdrawals: { pending: number; pendingAmount: string; needsReconcile: number; failed: number };
  last24h: { deposits: string; contributions: string; payouts: string };
  ingest: { cursor: string | null; lastPolledAt: string | null; stale: boolean };
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const weekCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const reserved = { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } };
  const [
    totalPlayers,
    linkedPlayers,
    newPlayers,
    creators,
    contributors,
    suspendedPlayers,
    totalCampaigns,
    activeCampaigns,
    pendingReview,
    pendingVerifications,
    wStatus,
    payoutReserved,
    failedCount,
    depAgg,
    contribAgg,
    payoutAgg,
    cursor,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.minecraftLink.count({ where: { status: "ACTIVE" } }),
    prisma.user.count({ where: { createdAt: { gte: weekCutoff } } }),
    prisma.user.count({ where: { campaigns: { some: {} } } }),
    prisma.user.count({ where: { contributions: { some: {} } } }),
    prisma.user.count({ where: { suspendedAt: { not: null } } }),
    prisma.campaign.count(),
    prisma.campaign.count({ where: { status: "ACTIVE" } }),
    prisma.campaign.count({ where: { status: "PENDING_REVIEW" } }),
    prisma.linkVerification.count({ where: { status: "PENDING", expiresAt: { gt: new Date() } } }),
    prisma.withdrawal.groupBy({ by: ["status"], _count: { _all: true }, _sum: { amount: true } }),
    prisma.campaignPayout.count({ where: reserved }),
    prisma.withdrawal.count({ where: { status: WithdrawalStatus.FAILED } }),
    prisma.processedPosting.aggregate({ _sum: { amount: true }, where: { kind: { in: ["DEPOSIT", "VERIFICATION"] }, createdAt: { gte: cutoff } } }),
    prisma.contribution.aggregate({ _sum: { gross: true }, where: { createdAt: { gte: cutoff } } }),
    prisma.campaignPayout.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT, updatedAt: { gte: cutoff } } }),
    prisma.ingestCursor.findUnique({ where: { id: 1 } }),
  ]);

  const byStatus = (s: WithdrawalStatus) => wStatus.find((r) => r.status === s);
  const pend = byStatus(WithdrawalStatus.PENDING);
  const needs = byStatus(WithdrawalStatus.NEEDS_RECONCILE);

  return {
    players: { total: totalPlayers, linked: linkedPlayers, newWeek: newPlayers, creators, contributors, suspended: suspendedPlayers },
    campaigns: { total: totalCampaigns, active: activeCampaigns, pendingReview },
    pendingVerifications,
    withdrawals: {
      pending: (pend?._count._all ?? 0) + payoutReserved,
      pendingAmount: toMoneyString(money((pend?._sum.amount ?? 0).toString())),
      needsReconcile: needs?._count._all ?? 0,
      failed: failedCount,
    },
    last24h: {
      deposits: toMoneyString(money((depAgg._sum.amount ?? 0).toString())),
      contributions: toMoneyString(money((contribAgg._sum.gross ?? 0).toString())),
      payouts: toMoneyString(money((payoutAgg._sum.amount ?? 0).toString())),
    },
    ingest: {
      cursor: cursor?.lastPostingId?.toString() ?? null,
      lastPolledAt: cursor?.lastPolledAt?.toISOString() ?? null,
      stale: !cursor?.lastPolledAt || Date.now() - cursor.lastPolledAt.getTime() > 60_000,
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
  const [depAgg, wdAgg, contribAgg, withdrawals, campaigns, recentContributions] = await Promise.all([
    accountId
      ? prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { accountId, amount: { gt: 0 }, txn: { type: LedgerTxnType.DEPOSIT } } })
      : Promise.resolve({ _sum: { amount: null } }),
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: { userId: user.id, status: WithdrawalStatus.SENT } }),
    prisma.contribution.aggregate({ _sum: { gross: true }, _count: { _all: true }, where: { contributorId: user.id } }),
    prisma.withdrawal.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.campaign.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: "desc" }, select: { id: true, slug: true, title: true, status: true, raisedNet: true, raisedGross: true } }),
    prisma.contribution.findMany({ where: { contributorId: user.id }, orderBy: { createdAt: "desc" }, take: 20, include: { campaign: { select: { title: true, slug: true } } } }),
  ]);

  // Per-campaign escrow (the withdrawable balance held in each CAMPAIGN ledger account).
  const escrowByKey = new Map<string, string>();
  if (campaigns.length) {
    const accts = await prisma.ledgerAccount.findMany({
      where: { key: { in: campaigns.map((c) => `CAMPAIGN:${c.id}`) } },
      select: { key: true, balance: true },
    });
    for (const a of accts) escrowByKey.set(a.key!, toMoneyString(money(a.balance.toString())));
  }

  return {
    user: {
      id: user.id,
      name: user.name,
      discordId: user.discordId,
      role: user.role,
      createdAt: user.createdAt.toISOString(),
      suspendedAt: user.suspendedAt?.toISOString() ?? null,
      suspendedReason: user.suspendedReason,
    },
    link: user.minecraftLink
      ? { uuid: user.minecraftLink.uuid, playerName: user.minecraftLink.playerName, status: user.minecraftLink.status, linkedAt: user.minecraftLink.linkedAt.toISOString() }
      : null,
    balance: user.ledgerAccount ? toMoneyString(money(user.ledgerAccount.balance.toString())) : "0.00",
    totalDeposited: toMoneyString(money((depAgg._sum.amount ?? 0).toString())),
    totalWithdrawn: toMoneyString(money((wdAgg._sum.amount ?? 0).toString())),
    totalContributed: toMoneyString(money((contribAgg._sum.gross ?? 0).toString())),
    contributionCount: contribAgg._count._all,
    campaigns: campaigns.map((c) => ({
      id: c.id,
      slug: c.slug,
      title: c.title,
      status: c.status,
      raisedNet: toMoneyString(money(c.raisedNet.toString())),
      raisedGross: toMoneyString(money(c.raisedGross.toString())),
      escrow: escrowByKey.get(`CAMPAIGN:${c.id}`) ?? "0.00",
    })),
    withdrawals: withdrawals.map((w) => ({
      id: w.id,
      amount: w.amount.toString(),
      status: w.status,
      toUuid: w.toUuid,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      createdAt: w.createdAt.toISOString(),
    })),
    recentContributions: recentContributions.map((c) => ({
      id: c.id,
      campaign: c.campaign.title,
      slug: c.campaign.slug,
      gross: c.gross.toString(),
      net: c.net.toString(),
      at: c.createdAt.toISOString(),
    })),
  };
}

// ---- CSV exports ------------------------------------------------------------

export function cell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}
export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n");
}

export const EXPORT_TYPES = ["audit", "transactions", "withdrawals", "payouts", "contributions", "campaigns"] as const;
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
      const rows = await prisma.campaignPayout.findMany({
        include: { campaign: { select: { title: true, slug: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "campaign", "slug", "amount", "status", "toName", "toUuid", "dcapiTxnId"],
        rows.map((p) => [p.createdAt.toISOString(), p.campaign.title, p.campaign.slug, p.amount.toString(), p.status, p.toName, p.toUuid, p.dcapiTxnId?.toString()]),
      );
    }
    case "contributions": {
      const rows = await prisma.contribution.findMany({
        include: { campaign: { select: { title: true, slug: true } }, contributor: { include: { minecraftLink: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "campaign", "slug", "contributor", "uuid", "gross", "net", "anonymous"],
        rows.map((c) => [
          c.createdAt.toISOString(),
          c.campaign.title,
          c.campaign.slug,
          c.anonymous ? "(anonymous)" : c.contributor.minecraftLink?.playerName ?? c.contributor.name,
          c.anonymous ? "" : c.contributor.minecraftLink?.uuid,
          c.gross.toString(),
          c.net.toString(),
          c.anonymous,
        ]),
      );
    }
    case "campaigns": {
      const rows = await prisma.campaign.findMany({
        include: { owner: { include: { minecraftLink: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return toCsv(
        ["createdAt", "slug", "title", "category", "status", "owner", "ownerUuid", "goal", "raisedGross", "raisedNet", "backers", "payoutName"],
        rows.map((c) => [
          c.createdAt.toISOString(),
          c.slug,
          c.title,
          c.category,
          c.status,
          c.owner.minecraftLink?.playerName ?? c.owner.name,
          c.owner.minecraftLink?.uuid,
          c.goalAmount?.toString() ?? "",
          c.raisedGross.toString(),
          c.raisedNet.toString(),
          c.contributorCount,
          c.payoutName,
        ]),
      );
    }
    default:
      return null;
  }
}
