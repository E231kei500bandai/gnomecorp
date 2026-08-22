import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { Decimal, money } from "@/lib/money";
import { fromDb, splitShare } from "./money";
import { dayKeyInTz, dayKeyUtc } from "./daykey";

/**
 * Whether an impression may bill: it must fit the campaign's remaining total budget
 * and (if set) daily budget AND the advertiser account's usable, unreserved balance.
 * Pure so it can be reasoned about and tested in isolation; the caller supplies the
 * values read under a row lock.
 */
export function withinLimits(args: {
  price: Decimal;
  spentTotal: Decimal;
  totalBudget: Decimal;
  spentDayEffective: Decimal;
  dailyBudget: Decimal | null;
  usableBalance: Decimal;
}): boolean {
  if (args.spentTotal.plus(args.price).gt(args.totalBudget)) return false;
  if (args.dailyBudget !== null && args.spentDayEffective.plus(args.price).gt(args.dailyBudget)) return false;
  if (args.usableBalance.lt(args.price)) return false;
  return true;
}

/**
 * Impression billing. Two guards, both required:
 *  - IDEMPOTENCY: a single atomic UPDATE sets impressionAt only where it was NULL and
 *    unexpired, so a replayed beacon (the (decisionId, eventToken) pair is visible in
 *    any browser) or a double-fired client effect hits an already-confirmed row and
 *    does nothing.
 *  - FUNDING: after the claim, the campaign + account rows are locked FOR UPDATE and
 *    re-read; the impression bills the full whole-cent price ONLY if it stays within
 *    totalBudget, dailyBudget, and the account's usable balance. impressionAt is
 *    claimed INSIDE that transaction under the lock, so an underfunded / over-budget
 *    impression is neither billed nor marked; it stays retryable and out of the
 *    stats + fraud counters. The decide-time reservation is best-effort, so THIS
 *    confirm-time re-check is the authoritative overspend + idempotency gate.
 */
export async function confirmImpression(
  decisionId: string,
  now: Date = new Date(),
): Promise<{ billed: boolean }> {
  const d = await prisma.adDecision.findUnique({ where: { id: decisionId } });
  // Cheap early-out for the common replay; the authoritative, race-safe claim is the
  // updateMany INSIDE the transaction below, under the campaign lock.
  if (!d || d.impressionAt !== null || d.expiresAt <= now) return { billed: false };

  const price = fromDb(d.price);
  const priceStr = price.toFixed(2);
  const { publisher: publisherShare } = splitShare(price); // platform share is the retained remainder
  const todayKey = dayKeyInTz(env.adsDayTz(), now);
  const utcDay = dayKeyUtc(now);

  let billed = false;
  await prisma.$transaction(async (tx) => {
    // Serialize concurrent confirms of this campaign + account: lock both rows so the
    // budget/balance re-read below observes every other in-flight confirm's writes.
    // Global lock order is Campaign -> AdAccount -> AdDecision/PublisherEarning:
    // dispatchPayouts takes the Campaign lock before touching PublisherEarning and
    // flushSpend touches only the account, so no ABBA cycle can form.
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${d.campaignId} FOR UPDATE`;
    const camp = await tx.campaign.findUnique({
      where: { id: d.campaignId },
      select: {
        dayKey: true,
        accountId: true,
        spentTotal: true,
        spentDay: true,
        totalBudget: true,
        dailyBudget: true,
      },
    });
    if (!camp) return;
    await tx.$queryRaw`SELECT id FROM "AdAccount" WHERE id = ${camp.accountId} FOR UPDATE`;
    const acct = await tx.adAccount.findUnique({
      where: { id: camp.accountId },
      select: { balance: true, unflushedSpend: true },
    });
    if (!acct) return;

    const rollDay = camp.dayKey !== todayKey;
    // Authoritative overspend gate. An underfunded / over-budget impression is shown
    // but NOT claimed below, so it bills nothing, stays out of the stats + fraud
    // counters, and keeps its decide-time reservation until it simply expires.
    if (
      !withinLimits({
        price,
        spentTotal: fromDb(camp.spentTotal),
        totalBudget: fromDb(camp.totalBudget),
        spentDayEffective: rollDay ? money(0) : fromDb(camp.spentDay),
        dailyBudget: camp.dailyBudget === null ? null : fromDb(camp.dailyBudget),
        usableBalance: fromDb(acct.balance).minus(fromDb(acct.unflushedSpend)),
      })
    ) {
      return;
    }

    // Idempotent claim, INSIDE the tx and under the campaign lock: only the first
    // confirm that flips impressionAt bills; a concurrent or replayed confirm of the
    // same decision sees it set and no-ops. Claiming here (not before the tx) means a
    // decline or a rolled-back tx leaves the decision retryable, never shown-but-lost.
    const claim = await tx.adDecision.updateMany({
      where: { id: decisionId, impressionAt: null, expiresAt: { gt: now } },
      data: { impressionAt: now },
    });
    if (claim.count === 0) return; // already billed or expired

    // Atomic increments avoid lost updates when two decisions of one campaign
    // confirm concurrently (rows are locked above).
    await tx.campaign.update({
      where: { id: d.campaignId },
      data: {
        spentTotal: { increment: priceStr },
        spentDay: rollDay ? priceStr : { increment: priceStr },
        dayKey: todayKey,
      },
    });
    await tx.adAccount.update({
      where: { id: camp.accountId },
      data: { unflushedSpend: { increment: priceStr } },
    });
    await tx.publisherEarning.upsert({
      where: {
        publisherId_campaignId_dayKey: { publisherId: d.publisherId, campaignId: d.campaignId, dayKey: utcDay },
      },
      create: {
        publisherId: d.publisherId,
        campaignId: d.campaignId,
        dayKey: utcDay,
        accrued: publisherShare.toFixed(3),
        impressions: 1,
      },
      update: { accrued: { increment: publisherShare.toFixed(3) }, impressions: { increment: 1 } },
    });
    await tx.adStatDay.upsert({
      where: {
        campaignId_publisherId_zone_country_day: {
          campaignId: d.campaignId,
          publisherId: d.publisherId,
          zone: d.zone,
          country: d.country ?? "",
          day: utcDay,
        },
      },
      create: {
        campaignId: d.campaignId,
        publisherId: d.publisherId,
        zone: d.zone,
        country: d.country ?? "",
        day: utcDay,
        impressions: 1,
        spend: priceStr,
      },
      update: { impressions: { increment: 1 }, spend: { increment: priceStr } },
    });
    if (d.localHour !== null) {
      await tx.adStatHourLocal.upsert({
        where: { campaignId_day_localHour: { campaignId: d.campaignId, day: utcDay, localHour: d.localHour } },
        create: {
          campaignId: d.campaignId,
          day: utcDay,
          localHour: d.localHour,
          impressions: 1,
          spend: priceStr,
        },
        update: { impressions: { increment: 1 }, spend: { increment: priceStr } },
      });
    }
    billed = true;
  });

  return { billed };
}

/**
 * Record a click and return the creative's landing URL for the 302. Clicks count
 * at most once per decision. Returns null if the decision/creative is unknown.
 */
export async function recordClick(
  decisionId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const d = await prisma.adDecision.findUnique({ where: { id: decisionId } });
  if (!d) return null;
  const campaign = await prisma.campaign.findUnique({
    where: { id: d.campaignId },
    select: { landingUrl: true },
  });
  if (!campaign) return null;

  const claim = await prisma.adDecision.updateMany({
    where: { id: decisionId, clickAt: null },
    data: { clickAt: now },
  });
  if (claim.count === 1) {
    // A click can land BEFORE the impression beacon confirms (the viewer clicks
    // straight away), so the rollup row may not exist yet: upsert, never a bare
    // update that matches zero rows and silently drops the click.
    const utcDay = dayKeyUtc(d.impressionAt ?? d.servedAt);
    await prisma.adStatDay.upsert({
      where: {
        campaignId_publisherId_zone_country_day: {
          campaignId: d.campaignId,
          publisherId: d.publisherId,
          zone: d.zone,
          country: d.country ?? "",
          day: utcDay,
        },
      },
      create: {
        campaignId: d.campaignId,
        publisherId: d.publisherId,
        zone: d.zone,
        country: d.country ?? "",
        day: utcDay,
        clicks: 1,
      },
      update: { clicks: { increment: 1 } },
    });
    if (d.localHour !== null) {
      await prisma.adStatHourLocal.upsert({
        where: { campaignId_day_localHour: { campaignId: d.campaignId, day: utcDay, localHour: d.localHour } },
        create: { campaignId: d.campaignId, day: utcDay, localHour: d.localHour, clicks: 1 },
        update: { clicks: { increment: 1 } },
      });
    }
  }
  return campaign.landingUrl;
}
