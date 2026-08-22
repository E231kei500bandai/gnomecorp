import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { fromDb } from "@/lib/ads/money";
import { formatMoney } from "@/lib/money";
import { dayKeyUtc } from "@/lib/ads/daykey";

/** Data behind the /admin overview page (one pass, beyond getAdminStatus). */

export interface OverviewSnapshot {
  at: string; // ISO
  ageMs: number;
  solvent: boolean;
  driftCount: number;
  float: string;
  advertiserCredit: string;
  publisherLiability: string;
  pendingWithdrawals: string;
  pendingPayouts: string;
  surplus: string;
}

export interface OverviewToday {
  requests: number;
  paidFills: number;
  houseFills: number;
  noFills: number;
  beaconRejects: number;
  impressions: number;
  clicks: number;
  spend: string;
}

export interface OverviewAuditRow {
  id: string;
  at: string; // ISO
  actor: string | null;
  action: string;
  detail: string | null; // JSON-stringified, for the compact list
}

export interface OverviewData {
  snapshot: OverviewSnapshot | null;
  today: OverviewToday;
  spendTrend: { label: string; value: number; title: string }[]; // 14 UTC days, oldest first
  recentAudit: OverviewAuditRow[];
}

/** The last `n` UTC day keys (oldest first, ending today). */
export function lastUtcDays(n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(dayKeyUtc(new Date(Date.now() - i * 86_400_000)));
  return out;
}

export async function getOverviewData(): Promise<OverviewData> {
  const today = dayKeyUtc(new Date());
  const trendDays = lastUtcDays(14);

  const [snap, serve, stat, trendRows, auditRows] = await Promise.all([
    prisma.adReconcileSnapshot.findFirst({ orderBy: { at: "desc" } }),
    prisma.adServeDay.aggregate({
      where: { day: today },
      _sum: { requests: true, paidFills: true, houseFills: true, noFills: true, beaconRejects: true },
    }),
    prisma.adStatDay.aggregate({ where: { day: today }, _sum: { impressions: true, clicks: true, spend: true } }),
    prisma.adStatDay.groupBy({ by: ["day"], where: { day: { gte: trendDays[0] } }, _sum: { spend: true } }),
    prisma.auditLog.findMany({ orderBy: { at: "desc" }, take: 10 }),
  ]);

  const spendByDay = new Map(trendRows.map((r) => [r.day, fromDb(r._sum.spend ?? 0)]));
  const spendTrend = trendDays.map((day) => {
    const spend = spendByDay.get(day);
    const s = spend ? spend.toFixed(2) : "0.00";
    return { label: day, value: Number(s), title: `${day}: $${formatMoney(s)}` };
  });

  return {
    snapshot: snap
      ? {
          at: snap.at.toISOString(),
          ageMs: Date.now() - snap.at.getTime(),
          solvent: snap.solvent,
          driftCount: snap.driftCount,
          float: fromDb(snap.float).toFixed(2),
          advertiserCredit: fromDb(snap.advertiserCredit).toFixed(2),
          publisherLiability: fromDb(snap.publisherLiability).toFixed(3),
          pendingWithdrawals: fromDb(snap.pendingWithdrawals).toFixed(2),
          pendingPayouts: fromDb(snap.pendingPayouts).toFixed(3),
          surplus: fromDb(snap.surplus).toFixed(2),
        }
      : null,
    today: {
      requests: serve._sum.requests ?? 0,
      paidFills: serve._sum.paidFills ?? 0,
      houseFills: serve._sum.houseFills ?? 0,
      noFills: serve._sum.noFills ?? 0,
      beaconRejects: serve._sum.beaconRejects ?? 0,
      impressions: stat._sum.impressions ?? 0,
      clicks: stat._sum.clicks ?? 0,
      spend: fromDb(stat._sum.spend ?? 0).toFixed(2),
    },
    spendTrend,
    recentAudit: auditRows.map((a) => ({
      id: a.id,
      at: a.at.toISOString(),
      actor: a.actor,
      action: a.action,
      detail: a.detail == null ? null : JSON.stringify(a.detail),
    })),
  };
}
