import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money } from "@/lib/money";
import { fromDb } from "./money";
import { notify, notifyOnce } from "./discord";
import { checkContent } from "./content-policy";

/**
 * Periodic worker jobs (all idempotent, safe to re-run). Rollups into
 * AdStatDay/AdStatHourLocal are maintained live at impression-confirm time, so
 * the "rollup" job here is just retention pruning of the ephemeral AdDecision
 * rows. See docs/gnomeads.md.
 */

/** Batch each account's unflushed whole-cent spend into one SPEND ledger entry. */
export async function flushSpend(): Promise<number> {
  const accounts = await prisma.adAccount.findMany({ where: { unflushedSpend: { gte: "0.01" } } });
  let n = 0;
  for (const a of accounts) {
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.adAccount.findUnique({ where: { id: a.id } });
      if (!fresh) return;
      const spend = fromDb(fresh.unflushedSpend);
      if (spend.lt("0.01")) return;
      const balanceAfter = fromDb(fresh.balance).minus(spend);
      // Decrement (not set-to-zero) so a concurrent confirm's increment isn't lost.
      await tx.adAccount.update({
        where: { id: a.id },
        data: { balance: { decrement: spend.toFixed(2) }, unflushedSpend: { decrement: spend.toFixed(2) } },
      });
      await tx.adLedgerEntry.create({
        data: {
          accountId: a.id,
          kind: "SPEND",
          amount: spend.negated().toFixed(2),
          balanceAfter: balanceAfter.toFixed(2),
          ref: "flush",
        },
      });
    });
    n++;
  }
  return n;
}

/**
 * Complete campaigns that hit their total budget or end date; pause (not complete)
 * campaigns whose account ran dry. PAUSED is a funded state (accounts.ts), so the
 * broke campaign's remaining budget stays escrowed and the advertiser can top up
 * and resume instead of rebuilding it; COMPLETED stays terminal.
 */
export async function transitionCampaigns(now: Date = new Date()): Promise<number> {
  const minPrice = money(env.adsMinPrice());
  const active = await prisma.campaign.findMany({ where: { status: "ACTIVE" }, include: { account: true } });
  let n = 0;
  for (const c of active) {
    const remaining = fromDb(c.totalBudget).minus(fromDb(c.spentTotal));
    const usable = fromDb(c.account.balance).minus(fromDb(c.account.unflushedSpend));
    const budgetDone = remaining.lt(minPrice);
    const ended = c.endAt !== null && c.endAt.getTime() <= now.getTime();
    if (budgetDone || ended) {
      await prisma.campaign.update({ where: { id: c.id }, data: { status: "COMPLETED" } });
      const reason = ended ? "end date" : "total budget reached";
      await notify(`✅ Campaign "${c.name}" completed (${reason}). Final payout sweep next hour.`);
      n++;
      continue;
    }
    if (usable.lt(minPrice)) {
      await prisma.campaign.update({
        where: { id: c.id },
        data: { status: "PAUSED", holdReason: "Out of funds. Top up and resume." },
      });
      await notify(`⏸️ Campaign "${c.name}" paused: account balance exhausted.`);
      n++;
    }
  }
  return n;
}

/** Retention: drop AdDecision rows older than `days` (stats already rolled up). */
export async function pruneDecisions(now: Date = new Date(), days = 30): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const res = await prisma.adDecision.deleteMany({ where: { servedAt: { lt: cutoff } } });
  return res.count;
}

/**
 * Alert on ACTIVE campaigns that can't deliver: structurally undeliverable
 * (remaining budget < maxBid, so no auction clears the floor) or targeting only
 * retired/missing zones.
 */
export async function inventoryHealth(): Promise<number> {
  const active = await prisma.campaign.findMany({ where: { status: "ACTIVE" } });
  const liveZones = new Set(
    (await prisma.zone.findMany({ where: { status: "ACTIVE" }, select: { id: true } })).map((z) => z.id),
  );
  let flagged = 0;
  for (const c of active) {
    const remaining = fromDb(c.totalBudget).minus(fromDb(c.spentTotal));
    const tooSmall = remaining.lt(fromDb(c.maxBid));
    const zonesDead =
      c.zones.length > 0 && !c.zones.some((z) => liveZones.has(z));
    if (tooSmall || zonesDead) {
      flagged++;
      const why = tooSmall ? "remaining budget is below the max bid" : "all targeted zones are retired";
      // The condition persists between daily runs; cool down so the channel is not
      // re-told the same thing every 24h.
      await notifyOnce(
        `inventory:${c.id}:${tooSmall ? "budget" : "zones"}`,
        `⚠️ Campaign "${c.name}" is ACTIVE but not delivering: ${why}.`,
        72 * 3_600_000,
      );
    }
  }
  return flagged;
}

/**
 * Re-verify open-web landing pages of ACTIVE campaigns: a content-policy violation
 * (banned keyword / blocked or off-allowlist domain, which catches a post-approval swap
 * or a policy-config change) auto-pauses immediately; an unreachable destination only
 * pauses after failing TWO consecutive runs, so a host hiccup, a bot challenge, or a
 * timeout does not yank a paying campaign out of delivery.
 */
const LANDING_TIMEOUT_MS = 10_000;
const LANDING_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

// Consecutive failed-run counter per campaign. In-memory on purpose: the worker is
// single-instance and long-lived, and a restart merely grants one extra grace run.
const landingStrikes = new Map<string, number>();

export async function recheckLandings(): Promise<number> {
  const campaigns = await prisma.campaign.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, name: true, landingUrl: true },
  });
  let paused = 0;
  const seen = new Set<string>();
  for (const c of campaigns) {
    seen.add(c.id);
    const policy = checkContent({ name: c.name, landingUrl: c.landingUrl });
    if (!policy.ok) {
      landingStrikes.delete(c.id);
      await prisma.campaign.update({
        where: { id: c.id },
        data: { status: "PENDING_REVIEW", reviewNote: `Auto-paused: content policy (${policy.reason}).` },
      });
      await notify(`⛔ Campaign "${c.name}" auto-paused: content policy.`);
      paused++;
      continue;
    }
    let ok = false;
    try {
      const res = await fetch(c.landingUrl, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(LANDING_TIMEOUT_MS),
        headers: { "user-agent": LANDING_UA, accept: "text/html,application/xhtml+xml,*/*" },
      });
      ok = res.ok;
    } catch {
      ok = false;
    }
    if (ok) {
      landingStrikes.delete(c.id);
      continue;
    }
    const strikes = (landingStrikes.get(c.id) ?? 0) + 1;
    if (strikes < 2) {
      landingStrikes.set(c.id, strikes);
      continue;
    }
    landingStrikes.delete(c.id);
    await prisma.campaign.update({
      where: { id: c.id },
      data: {
        status: "PENDING_REVIEW",
        reviewNote: `Auto-paused: landing URL unreachable on two consecutive checks (${c.landingUrl}).`,
        holdReason: "We could not reach your landing page twice in a row. Fix the link and resubmit.",
      },
    });
    await notify(`⛔ Campaign "${c.name}" auto-paused: landing URL unreachable twice.`);
    paused++;
  }
  // Drop counters for campaigns no longer ACTIVE so the map cannot grow unbounded.
  for (const id of landingStrikes.keys()) if (!seen.has(id)) landingStrikes.delete(id);
  return paused;
}

/**
 * Minimal first-party fraud/velocity check: an ACTIVE campaign whose last-hour
 * impressions are high AND concentrated on few unique viewers is auto-paused for
 * review. The per-viewer threshold scales to each campaign's own freqCapDaily
 * (floor MAX_PER_VIEWER): the auction already enforces that cap per viewer hash
 * per UTC day, so a per-viewer hourly rate at or past it means enforcement is
 * being evaded (missing or spoofed viewer hashes), not heavy configured delivery.
 * A flat threshold here false-alarmed on a high-cap campaign serving valid views.
 */
export async function fraudMonitor(now: Date = new Date()): Promise<number> {
  const HOUR_MS = 3_600_000;
  const MIN_IMPRESSIONS = 20;
  const MAX_PER_VIEWER = 5;
  const since = new Date(now.getTime() - HOUR_MS);
  const active = await prisma.campaign.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, name: true, freqCapDaily: true },
  });
  let paused = 0;
  for (const c of active) {
    const total = await prisma.adDecision.count({
      where: { campaignId: c.id, impressionAt: { gte: since } },
    });
    if (total < MIN_IMPRESSIONS) continue;
    const viewers = await prisma.adDecision.findMany({
      where: { campaignId: c.id, impressionAt: { gte: since } },
      distinct: ["viewerHash"],
      select: { viewerHash: true },
    });
    const uniques = Math.max(1, viewers.length);
    const perViewerLimit = Math.max(MAX_PER_VIEWER, c.freqCapDaily);
    if (total / uniques >= perViewerLimit) {
      // adminHold blocks the owner's resume until an admin releases; heldFromStatus
      // ACTIVE lets release put a wrongly held campaign straight back live. holdReason
      // is what the advertiser sees, reviewNote keeps the heuristics for the admin.
      // Guarded on status so an owner pause in the scan window is never recorded
      // as ACTIVE and resurrected by a later release.
      const held = await prisma.campaign.updateMany({
        where: { id: c.id, status: "ACTIVE" },
        data: {
          status: "PAUSED",
          adminHold: true,
          holdReason: "Paused pending a delivery review.",
          reviewNote: `Auto-paused by fraud monitor: ${total} impressions / ${uniques} viewers in 1h (limit ${perViewerLimit}/viewer/h, freq cap ${c.freqCapDaily}/day).`,
          heldFromStatus: "ACTIVE",
        },
      });
      if (held.count === 0) continue;
      await notify(`🚨 Campaign "${c.name}" auto-paused: ${total} impressions from only ${uniques} viewers in the last hour (allowed ${perViewerLimit}/viewer).`);
      paused++;
    }
  }

  // Publisher-level: a publisher whose whole inventory shows many impressions from few
  // unique viewers is likely self-minting, so halt payouts by pausing the PUBLISHER
  // (every campaign stops serving). Only auto-pause external PARTNERS (ownerIdentityId
  // set); a first-party publisher is alerted, never auto-killed, to avoid nuking estate
  // revenue on a traffic spike.
  const PUB_MIN_IMPRESSIONS = 50;
  const pubs = await prisma.publisher.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, slug: true, ownerIdentityId: true },
  });
  for (const p of pubs) {
    const total = await prisma.adDecision.count({ where: { publisherId: p.id, impressionAt: { gte: since } } });
    if (total < PUB_MIN_IMPRESSIONS) continue;
    const viewers = await prisma.adDecision.findMany({
      where: { publisherId: p.id, impressionAt: { gte: since } },
      distinct: ["viewerHash"],
      select: { viewerHash: true },
    });
    const uniques = Math.max(1, viewers.length);
    if (total / uniques < MAX_PER_VIEWER) continue;
    if (p.ownerIdentityId) {
      await prisma.publisher.update({
        where: { id: p.id },
        data: { status: "PAUSED", reviewNote: "Serving is paused while we review unusual traffic." },
      });
      await notify(`🚨 Publisher "${p.slug}" auto-paused: ${total} impressions from only ${uniques} viewers in 1h. Payouts halted pending review.`);
      paused++;
    } else {
      // Alert-only, and the anomaly persists between 15-minute runs: cool down.
      await notifyOnce(
        `fraud-firstparty:${p.slug}`,
        `⚠️ First-party publisher "${p.slug}" shows ${total} impressions from only ${uniques} viewers in 1h (not auto-paused; check for a bot or bug).`,
        6 * 3_600_000,
      );
    }
  }
  return paused;
}
