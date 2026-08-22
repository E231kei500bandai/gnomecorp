import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { Decimal, money } from "@/lib/money";
import { fromDb } from "./money";
import { DECISION_TTL_MS } from "./constants";
import { runAuction, type AuctionRequest, type CandidateCampaign } from "./auction";
import { resolveGeo } from "./geo";
import { localHourIn } from "./daypart";
import { dayKeyInTz, dayKeyUtc, utcDayStart } from "./daykey";
import { signEvent } from "./token";

/**
 * The decide service: given an ad unit (publisher + placement, which fixes the
 * banner size), run the auction and persist the winning AdDecision. Returns null
 * for "no-fill" (ads off, no eligible campaign, no size-matched creative, or the
 * winner can't afford its clearing price). Called by the iframe unit route.
 *
 * Budget/balance safety uses RESERVATION: outstanding unconfirmed decisions count
 * as spend so a nearly-exhausted campaign can't overshoot in the 10-minute window;
 * confirm-time re-checks authoritatively.
 */

export interface DecideInput {
  publisherSlug: string;
  zoneId: string;
  viewerHash: string | null;
  ip: string | null;
  tz: string | null;
  now?: Date;
  tieBreak?: number;
}

export interface DecideResult {
  decisionId: string;
  imageUrl: string; // /api/ads/asset/<creativeId>
  clickUrl: string; // /api/ads/v1/click/<decisionId>
  eventToken: string;
  width: number;
  height: number;
  expiresAt: string;
}

export async function decide(input: DecideInput): Promise<DecideResult | null> {
  if (!env.adsEnabled()) return null;
  const now = input.now ?? new Date();
  const tieBreak = input.tieBreak ?? Math.random();

  const publisher = await prisma.publisher.findUnique({ where: { slug: input.publisherSlug } });
  if (!publisher || publisher.status !== "ACTIVE") return null;

  const zone = await prisma.zone.findUnique({ where: { id: input.zoneId } });
  if (!zone || zone.publisherId !== publisher.id || zone.status !== "ACTIVE") return null;

  const geo = await resolveGeo(input.ip, input.tz, now);
  const localHour = geo.timezone ? localHourIn(geo.timezone, now) : null;

  const candidates = await prisma.campaign.findMany({
    where: {
      status: "ACTIVE",
      publisherId: publisher.id,
      account: { status: "ACTIVE" },
      AND: [
        { OR: [{ zones: { isEmpty: true } }, { zones: { has: zone.id } }] },
        { OR: [{ startAt: null }, { startAt: { lte: now } }] },
        { OR: [{ endAt: null }, { endAt: { gte: now } }] },
      ],
    },
    include: {
      account: true,
      // Only a creative matching THIS unit's size can serve here.
      creatives: {
        where: { status: "APPROVED", width: zone.width, height: zone.height },
        take: 1,
        select: { id: true },
      },
    },
  });

  const rows = candidates.filter((c) => c.creatives.length > 0);
  if (rows.length === 0) return null;

  const ids = rows.map((c) => c.id);
  const minPrice = money(env.adsMinPrice());
  const todayKey = dayKeyInTz(env.adsDayTz(), now);

  const reservedRows = await prisma.adDecision.groupBy({
    by: ["campaignId"],
    where: { campaignId: { in: ids }, impressionAt: null, expiresAt: { gt: now } },
    _sum: { price: true },
  });
  const reserved = new Map<string, Decimal>();
  for (const r of reservedRows) reserved.set(r.campaignId, r._sum.price ? fromDb(r._sum.price) : money(0));

  const freq = new Map<string, number>();
  if (input.viewerHash) {
    const rows2 = await prisma.adDecision.groupBy({
      by: ["campaignId"],
      where: { campaignId: { in: ids }, viewerHash: input.viewerHash, impressionAt: { gte: utcDayStart(now) } },
      _count: { _all: true },
    });
    for (const r of rows2) freq.set(r.campaignId, r._count._all);
  }

  const remainingTotalFor = (c: (typeof rows)[number]) =>
    fromDb(c.totalBudget).minus(fromDb(c.spentTotal)).minus(reserved.get(c.id) ?? money(0));
  const remainingDayFor = (c: (typeof rows)[number]) => {
    if (c.dailyBudget === null) return null;
    const spentDay = c.dayKey === todayKey ? fromDb(c.spentDay) : money(0);
    return fromDb(c.dailyBudget).minus(spentDay).minus(reserved.get(c.id) ?? money(0));
  };
  const usableBalanceFor = (c: (typeof rows)[number]) =>
    fromDb(c.account.balance).minus(fromDb(c.account.unflushedSpend));

  const eligible = rows.filter((c) => {
    if (remainingTotalFor(c).lt(minPrice)) return false;
    const day = remainingDayFor(c);
    if (day !== null && day.lt(minPrice)) return false;
    if (usableBalanceFor(c).lt(minPrice)) return false;
    if (input.viewerHash && (freq.get(c.id) ?? 0) >= c.freqCapDaily) return false;
    return true;
  });
  if (eligible.length === 0) return null;

  const req: AuctionRequest = {
    publisherSlug: publisher.slug,
    zoneId: zone.id,
    country: geo.country,
    viewerTz: geo.timezone,
    now,
  };
  const byId = new Map(eligible.map((c) => [c.id, c]));
  let pool: CandidateCampaign[] = eligible.map((c) => ({
    id: c.id,
    maxBid: fromDb(c.maxBid),
    zones: c.zones,
    countries: c.countries,
    daypartStart: c.daypartStart,
    daypartEnd: c.daypartEnd,
    fixedStart: c.fixedStart,
    fixedEnd: c.fixedEnd,
    fixedTz: c.fixedTz,
  }));

  while (pool.length > 0) {
    const result = runAuction(pool, req, minPrice, tieBreak);
    if (!result) return null;
    const winner = byId.get(result.campaignId)!;
    const day = remainingDayFor(winner);
    const affordable =
      remainingTotalFor(winner).gte(result.price) &&
      (day === null || day.gte(result.price)) &&
      usableBalanceFor(winner).gte(result.price);
    if (affordable) {
      const creativeId = winner.creatives[0].id;
      const expiresAt = new Date(now.getTime() + DECISION_TTL_MS);
      const decision = await prisma.adDecision.create({
        data: {
          campaignId: winner.id,
          creativeId,
          publisherId: publisher.id,
          zone: zone.id,
          price: result.price.toFixed(2),
          viewerHash: input.viewerHash,
          country: geo.country,
          localHour,
          expiresAt,
        },
        select: { id: true },
      });
      // Auction-outcome stat, fire-and-forget: the decisions column feeds fill-rate
      // reporting only and must never delay or fail a serve.
      const country = geo.country ?? "";
      const utcDay = dayKeyUtc(now);
      void prisma.adStatDay
        .upsert({
          where: {
            campaignId_publisherId_zone_country_day: {
              campaignId: winner.id,
              publisherId: publisher.id,
              zone: zone.id,
              country,
              day: utcDay,
            },
          },
          create: {
            campaignId: winner.id,
            publisherId: publisher.id,
            zone: zone.id,
            country,
            day: utcDay,
            decisions: 1,
          },
          update: { decisions: { increment: 1 } },
        })
        .catch(() => {});
      return {
        decisionId: decision.id,
        imageUrl: `/api/ads/asset/${creativeId}`,
        clickUrl: `/api/ads/v1/click/${decision.id}`,
        eventToken: signEvent(decision.id),
        width: zone.width,
        height: zone.height,
        expiresAt: expiresAt.toISOString(),
      };
    }
    pool = pool.filter((c) => c.id !== result.campaignId);
  }
  return null;
}
