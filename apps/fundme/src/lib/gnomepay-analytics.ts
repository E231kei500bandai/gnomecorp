import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { WithdrawalStatus } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";

/**
 * Day-bucketed read-only analytics for the GnomeWhisper dashboard on GnomePay.
 * Everything is derived from the ledger, ingest bookkeeping and contribution
 * rows; nothing here mutates. Day keys are UTC (timestamps are stored UTC).
 *
 * The flow rows are the same (txnType, accountType, signed sum) decomposition
 * the Financials statements use (src/lib/financials.ts), just per-day: the
 * consumer derives revenue/volume lines without this site hardcoding them.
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

export async function buildAnalyticsPayload(from: string, to: string): Promise<AnalyticsPayload> {
  const start = dayStart(from);
  const end = new Date(dayStart(to).getTime() + 24 * 60 * 60 * 1000); // exclusive

  const [flowRows, kindRows, productRows, cpRows, balances, inFlight] = await Promise.all([
    prisma.$queryRaw<{ day: string; txn_type: string; acct_type: string; pos: string; neg: string }[]>(Prisma.sql`
      SELECT to_char(p."createdAt", 'YYYY-MM-DD') AS day,
             t.type::text AS txn_type, la.type::text AS acct_type,
             COALESCE(SUM(CASE WHEN p.amount >= 0 THEN p.amount END), 0)::text AS pos,
             COALESCE(SUM(CASE WHEN p.amount < 0 THEN p.amount END), 0)::text AS neg
      FROM "LedgerPosting" p
      JOIN "LedgerTxn" t ON t.id = p."txnId"
      JOIN "LedgerAccount" la ON la.id = p."accountId"
      WHERE p."createdAt" >= ${start} AND p."createdAt" < ${end}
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
    prisma.$queryRaw<{ day: string; gross: string; net: string; count: number; payers: number }[]>(Prisma.sql`
      SELECT to_char(c."createdAt", 'YYYY-MM-DD') AS day,
             COALESCE(SUM(c.gross), 0)::text AS gross,
             COALESCE(SUM(c.net), 0)::text AS net,
             COUNT(*)::int AS count,
             COUNT(DISTINCT c."contributorId")::int AS payers
      FROM "Contribution" c
      WHERE c."createdAt" >= ${start} AND c."createdAt" < ${end} AND c."refundedAt" IS NULL
      GROUP BY 1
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
  for (const r of productRows) {
    const gross = money(r.gross);
    const net = money(r.net);
    dayOf(r.day).products.push({
      line: "CONTRIBUTION",
      gross: toMoneyString(gross),
      fee: toMoneyString(gross.minus(net)),
      net: toMoneyString(net),
      count: r.count,
      payers: r.payers,
    });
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
    site: "FUNDME",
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
  const [w, cp, fw, fp] = await Promise.all([
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.campaignPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.firmWithdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.firmPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
  ]);
  return money((w._sum.amount ?? 0).toString())
    .plus(money((cp._sum.amount ?? 0).toString()))
    .plus(money((fw._sum.amount ?? 0).toString()))
    .plus(money((fp._sum.amount ?? 0).toString()));
}
