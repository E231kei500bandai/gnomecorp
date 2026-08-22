import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Decimal, money } from "@/lib/money";
import { fromDb } from "./money";
import { dayKeyUtc } from "./daykey";

export interface ZoneLandscape {
  /** Highest current competing maxBid targeting this zone, or null if none. */
  topBid: string | null;
  /** How many ACTIVE campaigns currently compete for this zone. */
  competitors: number;
  /** Average price impressions cleared at here over the last week, or null. */
  recentClearing: string | null;
}
export interface BidLandscape {
  byZone: Record<string, ZoneLandscape>;
}

/**
 * The current competitive picture for an advertiser choosing a bid: per zone, the top
 * competing bid to beat, how many ACTIVE campaigns compete for it, and what impressions
 * have cleared at over the last week. Fully AGGREGATED: no competitor identity or any
 * single campaign's bid is exposed, only the market top and the going rate. Read-only
 * and best-effort. excludeCampaignId drops the campaign being edited so it never counts
 * against itself.
 */
export async function getBidLandscape(
  publisherId: string,
  zoneIds: string[],
  excludeCampaignId?: string,
): Promise<BidLandscape> {
  if (zoneIds.length === 0) return { byZone: {} };
  const cutoff = dayKeyUtc(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));

  const [active, stats] = await Promise.all([
    prisma.campaign.findMany({
      where: {
        publisherId,
        status: "ACTIVE",
        ...(excludeCampaignId ? { id: { not: excludeCampaignId } } : {}),
      },
      select: { maxBid: true, zones: true },
    }),
    prisma.adStatDay.groupBy({
      by: ["zone"],
      where: { publisherId, zone: { in: zoneIds }, day: { gte: cutoff } },
      _sum: { spend: true, impressions: true },
    }),
  ]);

  const clearingByZone = new Map<string, string | null>();
  for (const s of stats) {
    const impr = s._sum.impressions ?? 0;
    const spend = s._sum.spend ? fromDb(s._sum.spend) : money(0);
    clearingByZone.set(s.zone, impr > 0 ? spend.div(impr).toFixed(2) : null);
  }

  const byZone: Record<string, ZoneLandscape> = {};
  for (const zoneId of zoneIds) {
    // A campaign competes in this zone if it targets it explicitly, or targets all
    // of its publisher's zones (empty zones list).
    const competing = active.filter((c) => c.zones.length === 0 || c.zones.includes(zoneId));
    let top: Decimal | null = null;
    for (const c of competing) {
      const b = fromDb(c.maxBid);
      if (!top || b.gt(top)) top = b;
    }
    byZone[zoneId] = {
      topBid: top ? top.toFixed(2) : null,
      competitors: competing.length,
      recentClearing: clearingByZone.get(zoneId) ?? null,
    };
  }
  return { byZone };
}
