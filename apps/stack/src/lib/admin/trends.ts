import "@/lib/server-guard";
import { prisma } from "@/lib/db";

export interface Trends {
  days: string[];
  deposits: number[];
  revenue: number[];
  payouts: number[];
  fees: number[];
}

export async function getTrends(days = 30): Promise<Trends> {
  const since = new Date(Date.now() - (days - 1) * 86_400_000);
  since.setUTCHours(0, 0, 0, 0);
  type DV = { d: string; v: string };
  const [dep, charges, passes, unlocks, payout, fee] = await Promise.all([
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COALESCE(SUM(amount),0)::text v FROM "ProcessedPosting" WHERE kind IN ('DEPOSIT','VERIFICATION') AND "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COALESCE(SUM(gross),0)::text v FROM "SubscriptionCharge" WHERE status='PAID' AND "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COALESCE(SUM("amountPaid"),0)::text v FROM "Pass" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COALESCE(SUM("amountPaid"),0)::text v FROM "PostUnlock" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"updatedAt"),'YYYY-MM-DD') d, COALESCE(SUM(amount),0)::text v FROM "PublicationPayout" WHERE status='SENT' AND "updatedAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day', t."createdAt"),'YYYY-MM-DD') d, COALESCE(SUM(p.amount),0)::text v FROM "LedgerPosting" p JOIN "LedgerTxn" t ON t.id=p."txnId" JOIN "LedgerAccount" a ON a.id=p."accountId" WHERE a.type='FEE' AND p.amount > 0 AND t."createdAt" >= ${since} GROUP BY 1`,
  ]);

  const axis: string[] = [];
  for (let i = days - 1; i >= 0; i--) axis.push(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  const sumMap = (...sets: DV[][]) => {
    const m = new Map<string, number>();
    for (const set of sets) for (const r of set) m.set(r.d, (m.get(r.d) ?? 0) + Number(r.v));
    return axis.map((d) => Math.round((m.get(d) ?? 0) * 100) / 100);
  };
  return {
    days: axis,
    deposits: sumMap(dep),
    revenue: sumMap(charges, passes, unlocks),
    payouts: sumMap(payout),
    fees: sumMap(fee),
  };
}
