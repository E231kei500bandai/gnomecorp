import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { LedgerAccountType, LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";
import { likeContains } from "@/lib/user-search";

export const LEDGER_TXN_TYPES = Object.values(LedgerTxnType) as string[];
export const LEDGER_ACCOUNT_TYPES = Object.values(LedgerAccountType) as string[];
export const WITHDRAWAL_STATUSES = Object.values(WithdrawalStatus) as string[];

function accountLabel(a: { key: string | null; userId: string | null; user?: { name: string | null; minecraftLink: { playerName: string } | null } | null }): string {
  return a.key ?? a.user?.minecraftLink?.playerName ?? a.user?.name ?? (a.userId ? a.userId.slice(0, 8) : "?");
}

// ---- Top-bar status ----------------------------------------------------------

export interface AdminStatusData {
  workerStale: boolean;
  lastPolledAt: string | null;
  cursor: string | null;
  withdrawalsToAction: number;
  pendingVerifs: number;
  unattributed: number;
}

export async function getAdminStatus(): Promise<AdminStatusData> {
  const reserved = { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } };
  const [cursor, wAction, pAction, fwAction, verifs, unatt] = await Promise.all([
    prisma.ingestCursor.findUnique({ where: { id: 1 } }),
    prisma.withdrawal.count({ where: reserved }),
    prisma.campaignPayout.count({ where: reserved }),
    prisma.firmWithdrawal.count({ where: reserved }),
    prisma.linkVerification.count({ where: { status: "PENDING", expiresAt: { gt: new Date() } } }),
    prisma.processedPosting.count({ where: { kind: "UNATTRIBUTED", resolvedAt: null } }),
  ]);
  const lastPolledAt = cursor?.lastPolledAt ?? null;
  return {
    workerStale: !lastPolledAt || Date.now() - lastPolledAt.getTime() > 60_000,
    lastPolledAt: lastPolledAt?.toISOString() ?? null,
    cursor: cursor?.lastPostingId?.toString() ?? null,
    withdrawalsToAction: wAction + pAction + fwAction,
    pendingVerifs: verifs,
    unattributed: unatt,
  };
}

// ---- Ledger explorer ---------------------------------------------------------

export const LEDGER_PAGE_SIZE = 60;

export const LEDGER_SORTS = ["time", "amount", "balance"] as const;
export type LedgerSort = (typeof LEDGER_SORTS)[number];

export interface LedgerRow {
  id: string;
  txnId: string;
  time: string;
  type: string;
  memo: string;
  account: string;
  accountType: string;
  amount: string;
  balanceAfter: string;
}

export async function getLedgerPage(opts: { type?: string; account?: string; sign?: string; q?: string; page?: number; sort?: LedgerSort; dir?: SortDir }): Promise<{
  rows: LedgerRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sort: LedgerSort;
  dir: SortDir;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const sort: LedgerSort = (LEDGER_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as LedgerSort) : "time";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const and: Prisma.LedgerPostingWhereInput[] = [];
  if (opts.type && LEDGER_TXN_TYPES.includes(opts.type)) and.push({ txn: { type: opts.type as LedgerTxnType } });
  if (opts.account && LEDGER_ACCOUNT_TYPES.includes(opts.account)) and.push({ account: { type: opts.account as LedgerAccountType } });
  if (opts.sign === "pos") and.push({ amount: { gt: 0 } });
  else if (opts.sign === "neg") and.push({ amount: { lt: 0 } });
  if (opts.q?.trim()) and.push({ txn: { memo: { contains: opts.q.trim(), mode: "insensitive" } } });
  const where: Prisma.LedgerPostingWhereInput = and.length ? { AND: and } : {};

  // id is the stable tiebreak so OFFSET pages don't drift when sort values tie.
  const orderBy: Prisma.LedgerPostingOrderByWithRelationInput[] =
    sort === "amount"
      ? [{ amount: dir }, { id: "desc" }]
      : sort === "balance"
        ? [{ balanceAfter: dir }, { id: "desc" }]
        : [{ txn: { createdAt: dir } }, { id: "desc" }];

  const [rows, total] = await Promise.all([
    prisma.ledgerPosting.findMany({
      where,
      include: { txn: true, account: { include: { user: { include: { minecraftLink: true } } } } },
      orderBy,
      skip: (page - 1) * LEDGER_PAGE_SIZE,
      take: LEDGER_PAGE_SIZE,
    }),
    prisma.ledgerPosting.count({ where }),
  ]);

  return {
    page,
    pageSize: LEDGER_PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / LEDGER_PAGE_SIZE)),
    sort,
    dir,
    rows: rows.map((p) => ({
      id: p.id,
      txnId: p.txnId,
      time: p.txn.createdAt.toISOString(),
      type: p.txn.type,
      memo: p.txn.memo ?? "",
      account: accountLabel(p.account),
      accountType: p.account.type,
      amount: p.amount.toString(),
      balanceAfter: p.balanceAfter.toString(),
    })),
  };
}

export async function getTxnDetail(txnId: string) {
  const txn = await prisma.ledgerTxn.findUnique({
    where: { id: txnId },
    include: { postings: { include: { account: { include: { user: { include: { minecraftLink: true } } } } } } },
  });
  if (!txn) return null;
  return {
    id: txn.id,
    type: txn.type,
    memo: txn.memo ?? "",
    createdAt: txn.createdAt.toISOString(),
    metadata: txn.metadata ? JSON.stringify(txn.metadata) : null,
    postings: txn.postings.map((p) => ({
      account: accountLabel(p.account),
      type: p.account.type,
      amount: p.amount.toString(),
      balanceAfter: p.balanceAfter.toString(),
    })),
  };
}

// ---- Outflows queue (wallet withdrawals + campaign payouts + firm withdrawals) ----

export interface WithdrawalRow {
  id: string;
  kind: "player" | "payout" | "firm";
  createdAt: string;
  amount: string;
  status: string;
  target: string;
  targetUuid: string;
  campaign: string | null;
  dcapiTxnId: string | null;
  error: string | null;
}

export const WITHDRAWAL_SORTS = ["time", "amount", "status"] as const;
export type WithdrawalSort = (typeof WITHDRAWAL_SORTS)[number];

export async function getWithdrawalsPage(opts: { status?: string; kind?: string; page?: number; sort?: WithdrawalSort; dir?: SortDir }): Promise<{
  rows: WithdrawalRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sort: WithdrawalSort;
  dir: SortDir;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const sort: WithdrawalSort = (WITHDRAWAL_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as WithdrawalSort) : "time";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const statusFilter = opts.status && WITHDRAWAL_STATUSES.includes(opts.status) ? { status: opts.status as WithdrawalStatus } : {};
  const wantPlayer = !opts.kind || opts.kind === "player";
  const wantPayout = !opts.kind || opts.kind === "payout";
  const wantFirm = !opts.kind || opts.kind === "firm";

  const [players, payouts, firms] = await Promise.all([
    wantPlayer
      ? prisma.withdrawal.findMany({ where: statusFilter, orderBy: { createdAt: "desc" }, take: 1000, include: { user: { include: { minecraftLink: true } } } })
      : Promise.resolve([]),
    wantPayout
      ? prisma.campaignPayout.findMany({ where: statusFilter, orderBy: { createdAt: "desc" }, take: 1000, include: { campaign: { select: { title: true } } } })
      : Promise.resolve([]),
    wantFirm ? prisma.firmWithdrawal.findMany({ where: statusFilter, orderBy: { createdAt: "desc" }, take: 1000 }) : Promise.resolve([]),
  ]);

  const merged: WithdrawalRow[] = [
    ...players.map((w) => ({
      id: w.id,
      kind: "player" as const,
      createdAt: w.createdAt.toISOString(),
      amount: w.amount.toString(),
      status: w.status,
      target: w.user.minecraftLink?.playerName ?? w.toUuid,
      targetUuid: w.toUuid,
      campaign: null,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      error: w.error,
    })),
    ...payouts.map((w) => ({
      id: w.id,
      kind: "payout" as const,
      createdAt: w.createdAt.toISOString(),
      amount: w.amount.toString(),
      status: w.status,
      target: w.toName ?? w.toUuid ?? (w.toAccountId != null ? `account #${w.toAccountId}` : "-"),
      targetUuid: w.toUuid ?? "",
      campaign: w.campaign.title,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      error: w.error,
    })),
    ...firms.map((w) => ({
      id: w.id,
      kind: "firm" as const,
      createdAt: w.createdAt.toISOString(),
      amount: w.amount.toString(),
      status: w.status,
      target: w.targetName ?? w.targetUuid,
      targetUuid: w.targetUuid,
      campaign: null,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      error: w.error,
    })),
  ];

  const factor = dir === "asc" ? 1 : -1;
  merged.sort((a, b) => {
    const primary =
      sort === "amount"
        ? money(a.amount).comparedTo(money(b.amount))
        : sort === "status"
          ? a.status.localeCompare(b.status)
          : a.createdAt.localeCompare(b.createdAt);
    if (primary !== 0) return primary * factor;
    return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id); // stable: newest, then id
  });

  const pageSize = 50;
  const total = merged.length;
  const rows = merged.slice((page - 1) * pageSize, page * pageSize);
  return { rows, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)), sort, dir };
}

// ---- Campaign admin list -----------------------------------------------------

export const CAMPAIGN_STATUSES = ["DRAFT", "PENDING_REVIEW", "ACTIVE", "PAUSED", "SUSPENDED", "CLOSED"];

export const CAMPAIGN_SORTS = ["created", "title", "owner", "status", "raised", "escrow", "backers"] as const;
export type CampaignSort = (typeof CAMPAIGN_SORTS)[number];
export type SortDir = "asc" | "desc";

// Whitelisted ORDER BY expressions (never interpolate user input as SQL).
// `escrow` reads the per-campaign ledger account joined below.
const CAMPAIGN_ORDER: Record<CampaignSort, Prisma.Sql> = {
  created: Prisma.raw('c."createdAt"'),
  title: Prisma.raw("lower(c.title)"),
  owner: Prisma.raw("lower(coalesce(ml.\"playerName\", o.name, ''))"),
  status: Prisma.raw('c."status"::text'),
  raised: Prisma.raw('c."raisedGross"'),
  escrow: Prisma.raw("coalesce(la.balance, 0)"),
  backers: Prisma.raw('c."contributorCount"'),
};

export interface CampaignAdminRow {
  id: string;
  slug: string;
  title: string;
  category: string;
  status: string;
  featured: boolean;
  ownerName: string;
  ownerUuid: string | null;
  raisedGross: string;
  raisedNet: string;
  escrow: string;
  contributorCount: number;
  createdAt: string;
}

export async function getCampaignAdminList(
  opts: { status?: string; q?: string; page?: number; sort?: CampaignSort; dir?: SortDir } = {},
): Promise<{
  rows: CampaignAdminRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sort: CampaignSort;
  dir: SortDir;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 40;
  const sort: CampaignSort = (CAMPAIGN_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as CampaignSort) : "created";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";

  // Filters as a composable SQL fragment, shared by the page and count queries.
  const conds: Prisma.Sql[] = [];
  if (opts.status && CAMPAIGN_STATUSES.includes(opts.status)) conds.push(Prisma.sql`c."status" = ${opts.status}::"CampaignStatus"`);
  const q = opts.q?.trim();
  if (q) {
    const like = likeContains(q);
    conds.push(Prisma.sql`(c.title ILIKE ${like} OR c.slug ILIKE ${like})`);
  }
  const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;

  const orderExpr = CAMPAIGN_ORDER[sort];
  const dirSql = dir === "asc" ? Prisma.raw("ASC") : Prisma.raw("DESC");

  // Sort + paginate the whole filtered set in SQL (escrow lives in a separate
  // ledger account keyed CAMPAIGN:<id>), then hydrate the page's rows via Prisma
  // so Decimal/Date parsing stays consistent. id is the final, stable tiebreak.
  const [idRows, countRows] = await Promise.all([
    prisma.$queryRaw<{ id: string; escrow: string }[]>(Prisma.sql`
      SELECT c.id, coalesce(la.balance, 0)::text AS escrow
      FROM "Campaign" c
      LEFT JOIN "User" o ON o.id = c."ownerId"
      LEFT JOIN "MinecraftLink" ml ON ml."userId" = o.id
      LEFT JOIN "LedgerAccount" la ON la.key = 'CAMPAIGN:' || c.id
      ${where}
      ORDER BY ${orderExpr} ${dirSql}, c."createdAt" DESC, c.id DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `),
    prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM "Campaign" c ${where}`),
  ]);

  const ids = idRows.map((r) => r.id);
  const escrowById = new Map(idRows.map((r) => [r.id, r.escrow]));
  const hydrated = ids.length
    ? await prisma.campaign.findMany({ where: { id: { in: ids } }, include: { owner: { include: { minecraftLink: true } } } })
    : [];
  const byId = new Map(hydrated.map((c) => [c.id, c]));
  const total = Number(countRows[0]?.n ?? 0);

  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    sort,
    dir,
    rows: ids.map((id) => byId.get(id)!).map((c) => ({
      id: c.id,
      slug: c.slug,
      title: c.title,
      category: c.category,
      status: c.status,
      featured: c.featured,
      ownerName: c.owner.minecraftLink?.playerName ?? c.owner.name ?? "?",
      ownerUuid: c.owner.minecraftLink?.uuid ?? null,
      raisedGross: toMoneyString(money(c.raisedGross.toString())),
      raisedNet: toMoneyString(money(c.raisedNet.toString())),
      escrow: toMoneyString(money(escrowById.get(c.id) ?? "0")),
      contributorCount: c.contributorCount,
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

// ---- Ingestion / deposits ----------------------------------------------------

export const INGEST_KINDS = [
  "DEPOSIT",
  "VERIFICATION",
  "FIRM_REVENUE",
  "UNATTRIBUTED",
  "WITHDRAWAL_CONFIRM",
  "CAMPAIGN_PAYOUT_CONFIRM",
  "FIRM_WITHDRAWAL_CONFIRM",
  "FIRM_OUTFLOW",
  "IGNORED",
];

export const INGEST_SORTS = ["posting", "amount", "time"] as const;
export type IngestSort = (typeof INGEST_SORTS)[number];

export async function getIngestionStream(opts: { kind?: string; page?: number; sort?: IngestSort; dir?: SortDir }) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 60;
  const sort: IngestSort = (INGEST_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as IngestSort) : "posting";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const where = opts.kind && INGEST_KINDS.includes(opts.kind) ? { kind: opts.kind } : {};

  // postingId is the unique stable tiebreak; amount is nullable so nulls sort last.
  const orderBy: Prisma.ProcessedPostingOrderByWithRelationInput[] =
    sort === "amount"
      ? [{ amount: { sort: dir, nulls: "last" } }, { postingId: "desc" }]
      : sort === "time"
        ? [{ createdAt: dir }, { postingId: "desc" }]
        : [{ postingId: dir }];

  const [rows, total] = await Promise.all([
    prisma.processedPosting.findMany({ where, orderBy, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.processedPosting.count({ where }),
  ]);
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    sort,
    dir,
    rows: rows.map((p) => ({
      postingId: p.postingId.toString(),
      txnId: p.txnId?.toString() ?? null,
      kind: p.kind,
      amount: p.amount?.toString() ?? null,
      initiatorUuid: p.initiatorUuid,
      resolved: p.resolvedAt != null,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}

export async function getUnattributed() {
  const rows = await prisma.processedPosting.findMany({ where: { kind: "UNATTRIBUTED", resolvedAt: null }, orderBy: { postingId: "desc" }, take: 50 });
  return rows.map((p) => ({
    postingId: p.postingId.toString(),
    amount: p.amount?.toString() ?? "0.00",
    initiatorUuid: p.initiatorUuid,
    createdAt: p.createdAt.toISOString(),
  }));
}

export interface UnattributedRow {
  postingId: string;
  amount: string;
  initiatorUuid: string | null;
  createdAt: string;
  suggestion: { userId: string; label: string; basis: string } | null;
  ambiguous: boolean;
}

/**
 * Parked UNATTRIBUTED deposits, each with a best-guess owner: the payer's existing
 * link, else the single user whose lapsed verification reserved this exact (unique)
 * amount. If an amount matches challenges from >1 user it's flagged `ambiguous`
 * (no suggestion) so the admin chooses explicitly.
 */
export async function getUnattributedWithSuggestions(): Promise<UnattributedRow[]> {
  const rows = await prisma.processedPosting.findMany({
    where: { kind: "UNATTRIBUTED", resolvedAt: null },
    orderBy: { postingId: "desc" },
    take: 50,
  });

  const out: UnattributedRow[] = [];
  for (const p of rows) {
    const row: UnattributedRow = {
      postingId: p.postingId.toString(),
      amount: p.amount?.toString() ?? "0.00",
      initiatorUuid: p.initiatorUuid,
      createdAt: p.createdAt.toISOString(),
      suggestion: null,
      ambiguous: false,
    };

    if (p.initiatorUuid) {
      const link = await prisma.minecraftLink.findUnique({
        where: { uuid: p.initiatorUuid },
        select: { userId: true, status: true, playerName: true, user: { select: { name: true } } },
      });
      if (link && link.status === "ACTIVE") {
        row.suggestion = {
          userId: link.userId,
          label: link.playerName ?? link.user?.name ?? link.userId.slice(0, 8),
          basis: "payer already linked",
        };
      }
    }

    if (!row.suggestion && p.amount) {
      const vs = await prisma.linkVerification.findMany({
        where: { amount: p.amount, status: { in: ["PENDING", "EXPIRED"] } },
        select: { userId: true, user: { select: { name: true, minecraftLink: { select: { playerName: true } } } } },
        orderBy: { createdAt: "desc" },
      });
      const distinct = [...new Set(vs.map((v) => v.userId))];
      if (distinct.length === 1) {
        const v = vs[0];
        row.suggestion = {
          userId: v.userId,
          label: v.user?.minecraftLink?.playerName ?? v.user?.name ?? v.userId.slice(0, 8),
          basis: `lapsed $${row.amount} challenge`,
        };
      } else if (distinct.length > 1) {
        row.ambiguous = true;
      }
    }

    out.push(row);
  }
  return out;
}

// ---- Trends (daily time-series) ---------------------------------------------

export interface Trends {
  days: string[];
  deposits: number[];
  contributions: number[];
  payouts: number[];
}

export async function getTrends(days = 30): Promise<Trends> {
  const since = new Date(Date.now() - (days - 1) * 86_400_000);
  since.setUTCHours(0, 0, 0, 0);
  type DV = { d: string; v: string };
  const [dep, contrib, payout] = await Promise.all([
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COALESCE(SUM(amount),0)::text v FROM "ProcessedPosting" WHERE kind IN ('DEPOSIT','VERIFICATION') AND "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COALESCE(SUM(gross),0)::text v FROM "Contribution" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"updatedAt"),'YYYY-MM-DD') d, COALESCE(SUM(amount),0)::text v FROM "CampaignPayout" WHERE status='SENT' AND "updatedAt" >= ${since} GROUP BY 1`,
  ]);

  const axis: string[] = [];
  for (let i = days - 1; i >= 0; i--) axis.push(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  const sumMap = (set: DV[]) => {
    const m = new Map<string, number>();
    for (const r of set) m.set(r.d, (m.get(r.d) ?? 0) + Number(r.v));
    return axis.map((d) => Math.round((m.get(d) ?? 0) * 100) / 100);
  };
  return { days: axis, deposits: sumMap(dep), contributions: sumMap(contrib), payouts: sumMap(payout) };
}

// ---- Community activity (daily counts, not money) ---------------------------

export interface ActivityTrends {
  days: string[];
  signups: number[];
  campaigns: number[];
  contributions: number[];
}

/** Daily counts of new users, new campaigns and new contributions over the window. */
export async function getActivityTrends(days = 30): Promise<ActivityTrends> {
  const since = new Date(Date.now() - (days - 1) * 86_400_000);
  since.setUTCHours(0, 0, 0, 0);
  type DV = { d: string; v: string };
  const [signup, camp, contrib] = await Promise.all([
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COUNT(*)::text v FROM "User" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COUNT(*)::text v FROM "Campaign" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COUNT(*)::text v FROM "Contribution" WHERE "createdAt" >= ${since} GROUP BY 1`,
  ]);

  const axis: string[] = [];
  for (let i = days - 1; i >= 0; i--) axis.push(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  const countMap = (set: DV[]) => {
    const m = new Map<string, number>();
    for (const r of set) m.set(r.d, (m.get(r.d) ?? 0) + Number(r.v));
    return axis.map((d) => m.get(d) ?? 0);
  };
  return { days: axis, signups: countMap(signup), campaigns: countMap(camp), contributions: countMap(contrib) };
}

// ---- Admin campaign detail (everything about one campaign) -------------------

function personName(u: { name: string | null; minecraftLink: { playerName: string } | null }): string {
  return u.minecraftLink?.playerName || u.name?.trim() || "unknown";
}

export interface AdminCampaignContribution {
  id: string;
  contributorId: string;
  name: string;
  uuid: string | null;
  gross: string;
  net: string;
  message: string | null;
  anonymous: boolean;
  rewardTitle: string | null;
  refunded: boolean;
  createdAt: string;
}

export interface AdminCampaignDetail {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  status: string;
  suspendedReason: string | null;
  featured: boolean;
  goalAmount: string | null;
  raisedGross: string;
  raisedNet: string;
  escrow: string;
  backerCount: number;
  contributionCount: number;
  createdAt: string;
  deadline: string | null;
  beneficiaryType: string;
  payoutName: string | null;
  owner: { id: string; name: string; uuid: string | null; discordId: string | null };
  contributions: AdminCampaignContribution[];
  rewardTiers: { id: string; title: string; minAmount: string; limit: number | null; claimed: number }[];
  payouts: { id: string; amount: string; status: string; toName: string | null; createdAt: string }[];
  updateCount: number;
}

/** Full operator view of one campaign: creator, contributors, rewards, payouts. */
export async function getAdminCampaignDetail(campaignId: string): Promise<AdminCampaignDetail | null> {
  const c = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: {
      owner: { include: { minecraftLink: true } },
      rewardTiers: { orderBy: [{ minAmount: "asc" }, { sortOrder: "asc" }] },
      contributions: {
        orderBy: { createdAt: "desc" },
        take: 500,
        include: { contributor: { include: { minecraftLink: true } }, rewardTier: { select: { title: true } } },
      },
      payouts: { orderBy: { createdAt: "desc" }, take: 20 },
      _count: { select: { updates: true } },
    },
  });
  if (!c) return null;

  const acct = await prisma.ledgerAccount.findUnique({ where: { key: `CAMPAIGN:${c.id}` }, select: { balance: true } });
  const contributions: AdminCampaignContribution[] = c.contributions.map((ct) => ({
    id: ct.id,
    contributorId: ct.contributorId,
    name: personName(ct.contributor),
    uuid: ct.contributor.minecraftLink?.uuid ?? null,
    gross: toMoneyString(money(ct.gross.toString())),
    net: toMoneyString(money(ct.net.toString())),
    message: ct.message,
    anonymous: ct.anonymous,
    rewardTitle: ct.rewardTier?.title ?? null,
    refunded: ct.refundedAt != null,
    createdAt: ct.createdAt.toISOString(),
  }));
  const active = contributions.filter((x) => !x.refunded);

  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    summary: c.summary,
    category: c.category,
    status: c.status,
    suspendedReason: c.suspendedReason,
    featured: c.featured,
    goalAmount: c.goalAmount ? toMoneyString(money(c.goalAmount.toString())) : null,
    raisedGross: toMoneyString(money(c.raisedGross.toString())),
    raisedNet: toMoneyString(money(c.raisedNet.toString())),
    escrow: toMoneyString(money((acct?.balance ?? 0).toString())),
    backerCount: new Set(active.map((x) => x.contributorId)).size,
    contributionCount: active.length,
    createdAt: c.createdAt.toISOString(),
    deadline: c.deadline ? c.deadline.toISOString() : null,
    beneficiaryType: c.beneficiaryType,
    payoutName: c.payoutName,
    owner: {
      id: c.owner.id,
      name: personName(c.owner),
      uuid: c.owner.minecraftLink?.uuid ?? null,
      discordId: c.owner.discordId,
    },
    contributions,
    rewardTiers: c.rewardTiers.map((t) => ({
      id: t.id,
      title: t.title,
      minAmount: toMoneyString(money(t.minAmount.toString())),
      limit: t.limit,
      claimed: t.claimed,
    })),
    payouts: c.payouts.map((p) => ({
      id: p.id,
      amount: toMoneyString(money(p.amount.toString())),
      status: p.status,
      toName: p.toName,
      createdAt: p.createdAt.toISOString(),
    })),
    updateCount: c._count.updates,
  };
}
