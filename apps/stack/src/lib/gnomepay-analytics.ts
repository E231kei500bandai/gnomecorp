import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { WithdrawalStatus } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";

/**
 * Day-bucketed read-only analytics for the GnomeWhisper dashboard on GnomePay.
 * Twin of apps/fundme/src/lib/gnomepay-analytics.ts with stack's money shape:
 * PUBLICATION escrow instead of CAMPAIGN, PublicationPayout instead of
 * CampaignPayout, and product lines from the four monetization tables
 * (SUBSCRIPTION, PASS, POST_UNLOCK, AWARD) instead of contributions.
 * Day keys are UTC (timestamps are stored UTC). Nothing here mutates.
 */

export interface AnalyticsFlowRow {
  txnType: string;
  acctType: string;
  in: string; // sum of positive postings
  out: string; // sum of negative postings (negative or "0.00")
}

export interface AnalyticsDay {
  day: string; // UTC "YYYY-MM-DD"
  flows: AnalyticsFlowRow[];
  kinds: { kind: string; in: string; out: string; count: number }[]; // ProcessedPosting by ingest kind
  products: { line: string; gross: string; fee: string; net: string; count: number; payers: number }[];
  counterparties: { uuid: string; name: string | null; in: string; out: string; count: number }[];
}

export interface AnalyticsPayload {
  site: string;
  from: string; // inclusive day
  to: string; // inclusive day
  balancesByType: Record<string, string>; // current, not as-of
  inFlight: string; // current reserved-but-unsent total
  days: AnalyticsDay[];
}

const COUNTERPARTIES_PER_DAY = 50;

function dayStart(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

interface ProductRow {
  day: string;
  gross: string;
  fee: string;
  net: string;
  count: number;
  payers: number;
}

export async function buildAnalyticsPayload(from: string, to: string): Promise<AnalyticsPayload> {
  const start = dayStart(from);
  const end = new Date(dayStart(to).getTime() + 24 * 60 * 60 * 1000); // exclusive

  const [flowRows, kindRows, cpRows, balances, inFlight, subs, passes, unlocks, awards] = await Promise.all([
    // Stack's LedgerPosting carries no timestamp (fundme added createdAt/seq
    // for its financials engine; stack never did), so flows bucket on the
    // parent txn's createdAt. Postings land in the same instant as their txn.
    prisma.$queryRaw<{ day: string; txn_type: string; acct_type: string; pos: string; neg: string }[]>(Prisma.sql`
      SELECT to_char(t."createdAt", 'YYYY-MM-DD') AS day,
             t.type::text AS txn_type, la.type::text AS acct_type,
             COALESCE(SUM(CASE WHEN p.amount >= 0 THEN p.amount END), 0)::text AS pos,
             COALESCE(SUM(CASE WHEN p.amount < 0 THEN p.amount END), 0)::text AS neg
      FROM "LedgerPosting" p
      JOIN "LedgerTxn" t ON t.id = p."txnId"
      JOIN "LedgerAccount" la ON la.id = p."accountId"
      WHERE t."createdAt" >= ${start} AND t."createdAt" < ${end}
      GROUP BY 1, 2, 3
    `),
    prisma.$queryRaw<{ day: string; kind: string; pos: string; neg: string; count: number }[]>(Prisma.sql`
      SELECT to_char(pp."createdAt", 'YYYY-MM-DD') AS day, pp.kind,
             COALESCE(SUM(CASE WHEN pp.amount >= 0 THEN pp.amount END), 0)::text AS pos,
             COALESCE(SUM(CASE WHEN pp.amount < 0 THEN pp.amount END), 0)::text AS neg,
             COUNT(*)::int AS count
      FROM "ProcessedPosting" pp
      WHERE pp."createdAt" >= ${start} AND pp."createdAt" < ${end}
      GROUP BY 1, 2
    `),
    prisma.$queryRaw<{ day: string; uuid: string; name: string | null; pos: string; neg: string; count: number }[]>(Prisma.sql`
      SELECT to_char(pp."createdAt", 'YYYY-MM-DD') AS day,
             pp."initiatorUuid" AS uuid, ml."playerName" AS name,
             COALESCE(SUM(CASE WHEN pp.amount >= 0 THEN pp.amount END), 0)::text AS pos,
             COALESCE(SUM(CASE WHEN pp.amount < 0 THEN pp.amount END), 0)::text AS neg,
             COUNT(*)::int AS count
      FROM "ProcessedPosting" pp
      LEFT JOIN "MinecraftLink" ml ON ml.uuid = pp."initiatorUuid"
      WHERE pp."initiatorUuid" IS NOT NULL
        AND pp."createdAt" >= ${start} AND pp."createdAt" < ${end}
      GROUP BY 1, 2, 3
    `),
    prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } }),
    inFlightTotal(),
    prisma.$queryRaw<ProductRow[]>(Prisma.sql`
      SELECT to_char(sc."createdAt", 'YYYY-MM-DD') AS day,
             COALESCE(SUM(sc.gross), 0)::text AS gross,
             COALESCE(SUM(sc.fee), 0)::text AS fee,
             COALESCE(SUM(sc.net), 0)::text AS net,
             COUNT(*)::int AS count,
             COUNT(DISTINCT s."subscriberId")::int AS payers
      FROM "SubscriptionCharge" sc
      JOIN "Subscription" s ON s.id = sc."subscriptionId"
      WHERE sc."createdAt" >= ${start} AND sc."createdAt" < ${end}
        AND sc.status = 'PAID' AND sc."refundedAt" IS NULL
      GROUP BY 1
    `),
    prisma.$queryRaw<ProductRow[]>(Prisma.sql`
      SELECT to_char(p."createdAt", 'YYYY-MM-DD') AS day,
             COALESCE(SUM(p."amountPaid"), 0)::text AS gross,
             COALESCE(SUM(p.fee), 0)::text AS fee,
             COALESCE(SUM(p.net), 0)::text AS net,
             COUNT(*)::int AS count,
             COUNT(DISTINCT p."holderId")::int AS payers
      FROM "Pass" p
      WHERE p."createdAt" >= ${start} AND p."createdAt" < ${end} AND p."refundedAt" IS NULL
      GROUP BY 1
    `),
    prisma.$queryRaw<ProductRow[]>(Prisma.sql`
      SELECT to_char(u."createdAt", 'YYYY-MM-DD') AS day,
             COALESCE(SUM(u."amountPaid"), 0)::text AS gross,
             COALESCE(SUM(u.fee), 0)::text AS fee,
             COALESCE(SUM(u.net), 0)::text AS net,
             COUNT(*)::int AS count,
             COUNT(DISTINCT u."userId")::int AS payers
      FROM "PostUnlock" u
      WHERE u."createdAt" >= ${start} AND u."createdAt" < ${end} AND u."refundedAt" IS NULL
      GROUP BY 1
    `),
    prisma.$queryRaw<ProductRow[]>(Prisma.sql`
      SELECT to_char(a."createdAt", 'YYYY-MM-DD') AS day,
             COALESCE(SUM(a."amountPaid"), 0)::text AS gross,
             COALESCE(SUM(a.fee), 0)::text AS fee,
             COALESCE(SUM(a.net), 0)::text AS net,
             COUNT(*)::int AS count,
             COUNT(DISTINCT a."userId")::int AS payers
      FROM "PostAward" a
      WHERE a."createdAt" >= ${start} AND a."createdAt" < ${end} AND a."refundedAt" IS NULL
      GROUP BY 1
    `),
  ]);

  const days = new Map<string, AnalyticsDay>();
  const dayOf = (key: string): AnalyticsDay => {
    let d = days.get(key);
    if (!d) {
      d = { day: key, flows: [], kinds: [], products: [], counterparties: [] };
      days.set(key, d);
    }
    return d;
  };

  for (const r of flowRows) {
    dayOf(r.day).flows.push({
      txnType: r.txn_type,
      acctType: r.acct_type,
      in: toMoneyString(money(r.pos)),
      out: toMoneyString(money(r.neg)),
    });
  }
  for (const r of kindRows) {
    dayOf(r.day).kinds.push({
      kind: r.kind,
      in: toMoneyString(money(r.pos)),
      out: toMoneyString(money(r.neg)),
      count: r.count,
    });
  }
  const productLines: [string, ProductRow[]][] = [
    ["SUBSCRIPTION", subs],
    ["PASS", passes],
    ["POST_UNLOCK", unlocks],
    ["AWARD", awards],
  ];
  for (const [line, rows] of productLines) {
    for (const r of rows) {
      dayOf(r.day).products.push({
        line,
        gross: toMoneyString(money(r.gross)),
        fee: toMoneyString(money(r.fee)),
        net: toMoneyString(money(r.net)),
        count: r.count,
        payers: r.payers,
      });
    }
  }
  for (const r of cpRows) {
    dayOf(r.day).counterparties.push({
      uuid: r.uuid,
      name: r.name,
      in: toMoneyString(money(r.pos)),
      out: toMoneyString(money(r.neg)),
      count: r.count,
    });
  }
  for (const d of days.values()) {
    d.counterparties.sort(
      (a, b) => money(b.in).abs().plus(money(b.out).abs()).comparedTo(money(a.in).abs().plus(money(a.out).abs())),
    );
    d.counterparties = d.counterparties.slice(0, COUNTERPARTIES_PER_DAY);
  }

  const balancesByType: Record<string, string> = {};
  for (const g of balances) balancesByType[g.type] = toMoneyString(money((g._sum.balance ?? 0).toString()));

  return {
    site: "STACK",
    from,
    to,
    balancesByType,
    inFlight: toMoneyString(inFlight),
    days: [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
  };
}

/** Same four reserved-but-unsent sums the reconcile invariant counts. */
async function inFlightTotal() {
  const reservedWhere = { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } };
  const [w, pp, fw, fp] = await Promise.all([
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.publicationPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.firmWithdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.firmPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
  ]);
  return money((w._sum.amount ?? 0).toString())
    .plus(money((pp._sum.amount ?? 0).toString()))
    .plus(money((fw._sum.amount ?? 0).toString()))
    .plus(money((fp._sum.amount ?? 0).toString()));
}
