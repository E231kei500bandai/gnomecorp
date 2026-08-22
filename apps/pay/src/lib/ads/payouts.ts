import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money } from "@/lib/money";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { dcapi } from "@/lib/dcapi/client";
import { ceilToCent, floorToCent, fromDb } from "./money";
import { formatPayoutMemo } from "./memo";
import { MEMO_MAX } from "./constants";
import { dayKeyUtc, hourKeyUtc } from "./daykey";
import { notify } from "./discord";
import { isMoneyOutPaused } from "@/lib/settings";

/**
 * Hourly publisher payout dispatcher. An OUTBOX built on the shared
 * @gnomecorp/payments-core engine (the same one GnomeStack/GnomeFundMe use), so
 * money movement is crash-safe, idempotent, and terminal-safe:
 *   1. Snapshot+reserve atomically (app-side): decrement PublisherEarning.accrued and
 *      write a PublisherPayout(QUEUED) whose amount+memo+idemKey are FROZEN on the row.
 *   2. Send via the engine, keyed to the row's idemKey. Same key+body -> DCAPI returns
 *      the cached txn (SENT). A transient failure stays reserved (NEEDS_RECONCILE) and
 *      is retried with the identical body; past a grace window it is resolved against
 *      the GnomeBeacon ledger (settled -> SENT, confirmed-absent -> refund) rather than
 *      blindly refunded, closing the double-pay window the old hand-rolled loop had.
 *   3. Refund = credit the frozen amount back to accrued so it re-batches.
 * A completed campaign's final payout rounds UP (platform absorbs < $0.01).
 */

const RECONCILE_GRACE_MS = 8 * 60 * 1000;

export interface PayoutRunResult {
  sent: number;
  failed: number;
  retried: number;
  created: number;
}

/**
 * When a partner's earning bucket becomes payable: the END of its UTC accrual day
 * plus the publisher's delay window. Gating on the bucket's day (not updatedAt,
 * which every accrual bumps, so a steadily-earning partner was never paid) keeps a
 * true minimum fraud window: a 24h delay means the youngest impression in a bucket
 * waits at least 24h and the oldest at most 48h. Delay 0 (first-party) never waits.
 */
export function bucketPayableAt(dayKey: string, payoutDelayHours: number): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00.000Z`) + (24 + payoutDelayHours) * 3_600_000);
}

/**
 * The memo sent with the transfer. Always preserves the payout id (truncating the
 * human part if needed) so findSettled can locate a settled transfer on the ledger.
 */
function sendMemo(base: string, id: string): string {
  const tag = ` [${id}]`;
  const room = Math.max(0, MEMO_MAX - tag.length);
  const head = base.length > room ? base.slice(0, room).trimEnd() : base;
  return head + tag;
}

/**
 * Scan the GnomeBeacon account ledger for a SETTLED debit matching this payout (its
 * memo carries the id). Returns the txn, null if confirmed absent, throws if the
 * ledger cannot be read (so the engine stays reserved rather than refunding blindly).
 */
async function findSettledPayoutTxn(id: string, amount: string, createdAt: Date): Promise<{ txnId: string } | null> {
  const acct = env.adsDepositAccountId();
  const token = env.adsDcapiToken();
  const wantDebit = money(amount).negated().toFixed(2); // the GnomeBeacon account is debited on a payout
  const floorMs = createdAt.getTime() - 5 * 60 * 1000;
  for (let page = 1; page <= 12; page++) {
    const { data } = await dcapi.getTransactions(acct, page, 50, token);
    for (const it of data.items) {
      if ((it.memo ?? "").includes(id) && money(it.amount).toFixed(2) === wantDebit) {
        return { txnId: String(it.txnId) };
      }
    }
    const last = data.items.at(-1);
    // Reached the end of history, or scanned back past the target's time window ->
    // the transfer is genuinely absent.
    if (!last || page >= data.totalPages) return null;
    if (new Date(last.settledAt).getTime() < floorMs) return null;
    // Otherwise this page is still newer than the window floor; keep scanning.
  }
  // Hit the 12-page cap while still inside the window: on a busy shared float the
  // target may lie beyond what we scanned, so absence is UNPROVEN. Fail closed (throw)
  // so the engine stays reserved and retries rather than refunding a transfer that may
  // have already settled: a double-pay out of the float.
  throw new Error("findSettled inconclusive after 12 pages; staying reserved.");
}

const publisherPayoutSender = createOutboxSender<Awaited<ReturnType<typeof prisma.publisherPayout.findUniqueOrThrow>>>({
  SENT: "SENT",
  FAILED: "FAILED",
  NEEDS_RECONCILE: "NEEDS_RECONCILE",
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.publisherPayout.findUniqueOrThrow({ where: { id } }),
  idOf: (p) => p.id,
  amountOf: (p) => fromDb(p.amount).toFixed(2),
  statusOf: (p) => p.status,
  createdAtOf: (p) => p.createdAt,
  errorOf: (p) => p.error ?? undefined,
  // Ads have no separate pause switch; the dispatcher gates on adsEnabled + token
  // before calling, so this only guards a direct send when ads are disabled.
  isPaused: async () => !env.adsEnabled(),
  treasurySend: async (p) => {
    const pub = await prisma.publisher.findUnique({ where: { id: p.publisherId }, select: { payoutAccountId: true } });
    if (!pub || pub.payoutAccountId <= 0) {
      // Deterministic: no valid destination -> the engine refunds (credit back to accrued).
      throw new Error("Publisher has no valid payout account.");
    }
    const { data } = await dcapi.transferToAccount({
      fromAccountId: env.adsDepositAccountId(),
      toAccountId: pub.payoutAccountId,
      amount: fromDb(p.amount).toFixed(2),
      memo: sendMemo(p.memo, p.id),
      idempotencyKey: p.idemKey,
      token: env.adsDcapiToken(),
    });
    return String(data.txnId);
  },
  findSettled: (p) => findSettledPayoutTxn(p.id, fromDb(p.amount).toFixed(2), p.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.publisherPayout.updateMany({
      where: { id, status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
      data: { status: "SENT", dcapiTxnId: BigInt(txnId), sentAt: new Date(), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.publisherPayout.updateMany({
      where: { id, status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
      data: { status: "NEEDS_RECONCILE", error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundPublisherPayout(id, reason),
  onSent: async () => {},
  onNeedsReconcile: async () => {},
  onFailed: async (p, reason) => {
    await notify(`GnomeBeacon publisher payout ${p.id} failed; $${fromDb(p.amount).toFixed(2)} credited back to the publisher (${reason.slice(0, 160)}).`);
  },
});

/** Reverse a reserved payout back to accrued and mark it FAILED. Row-locked + terminal-safe. */
async function refundPublisherPayout(id: string, reason: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const pre = await tx.publisherPayout.findUnique({ where: { id }, select: { campaignId: true } });
    if (!pre) return;
    // Campaign lock FIRST (global order Campaign -> PublisherEarning) to avoid an ABBA
    // deadlock with confirmImpression; it also serializes concurrent refunds of the
    // same payout so the terminal-safe status re-check below is reliable.
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${pre.campaignId} FOR UPDATE`;
    const p = await tx.publisherPayout.findUnique({ where: { id } });
    if (!p || p.status === "SENT" || p.status === "FAILED") return;
    await tx.publisherPayout.update({ where: { id }, data: { status: "FAILED", error: reason } });
    // Earnings are bucketed per UTC day: credit the refund back into TODAY's bucket
    // (upsert; the original bucket may already be swept or on an earlier day).
    const refundDay = dayKeyUtc(new Date());
    await tx.publisherEarning.upsert({
      where: { publisherId_campaignId_dayKey: { publisherId: p.publisherId, campaignId: p.campaignId, dayKey: refundDay } },
      create: {
        publisherId: p.publisherId,
        campaignId: p.campaignId,
        dayKey: refundDay,
        accrued: fromDb(p.amount).toFixed(3),
        impressions: 0,
      },
      update: { accrued: { increment: fromDb(p.amount).toFixed(3) } },
    });
    // Clearing sweptAt un-strands a failed FINAL sweep of a completed campaign (null-op
    // for active campaigns, whose sweptAt is already null).
    await tx.campaign.update({ where: { id: p.campaignId }, data: { sweptAt: null } });
  });
}

/** One send try: bump the attempt counter (non-terminal rows only), then drive the engine. */
async function attemptSend(id: string) {
  await prisma.publisherPayout.updateMany({
    where: { id, status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
    data: { attempts: { increment: 1 } },
  });
  return publisherPayoutSender.send(id);
}

/** Re-drive one reserved payout (admin retry); the same idempotent engine the worker uses. */
export async function retryPublisherPayout(id: string) {
  return attemptSend(id);
}

async function runSend(id: string, result: PayoutRunResult): Promise<void> {
  const r = await attemptSend(id);
  if (r.status === "SENT") result.sent++;
  else if (r.status === "FAILED") result.failed++;
}

export async function dispatchPayouts(now: Date = new Date()): Promise<PayoutRunResult> {
  const result: PayoutRunResult = { sent: 0, failed: 0, retried: 0, created: 0 };
  if (!env.adsEnabled()) return result;
  if (await isMoneyOutPaused()) return result;
  // Payouts move real money FROM the GnomeBeacon account using its token; without
  // both configured there is nowhere to pay from, so hold (earnings keep accruing).
  if (!env.adsDepositAccountId() || env.adsDepositAccountId() <= 0 || !env.adsDcapiToken()) return result;
  const hourKey = hourKeyUtc(now);

  // Phase A: drive reserved-but-unsent payouts from a prior run (frozen body + key).
  const pending = await prisma.publisherPayout.findMany({
    where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
    select: { id: true },
  });
  for (const p of pending) {
    result.retried++;
    await runSend(p.id, result);
  }

  // Phase B: snapshot new earnings and send.
  const earnings = await prisma.publisherEarning.findMany({ where: { accrued: { gt: 0 } } });
  if (earnings.length === 0) return result;

  const campIds = [...new Set(earnings.map((e) => e.campaignId))];
  const camps = await prisma.campaign.findMany({
    where: { id: { in: campIds } },
    select: { id: true, name: true, status: true, sweptAt: true, adminHold: true },
  });
  const campById = new Map(camps.map((c) => [c.id, c]));

  const pubIds = [...new Set(earnings.map((e) => e.publisherId))];
  const pubs = await prisma.publisher.findMany({ where: { id: { in: pubIds } } });
  const pubById = new Map(pubs.map((p) => [p.id, p]));

  for (const e of earnings) {
    const camp = campById.get(e.campaignId);
    const pub = pubById.get(e.publisherId);
    if (!camp || !pub) continue;
    if (pub.status !== "ACTIVE") continue; // fraud/pause gate: no money for a non-active publisher
    if (pub.payoutAccountId <= 0) continue; // never snapshot a payout for an unresolved account

    const completed = camp.status === "COMPLETED";
    if (completed && camp.sweptAt) continue; // already swept
    // A held campaign is under fraud review; its final sweep (which bypasses the
    // delay gate below) waits for an admin release, however it reached COMPLETED.
    if (completed && camp.adminHold) continue;

    // Delay gate: a partner's bucket pays only once its UTC day has ended plus the
    // configured window, so fraud-monitor cycles run before money moves. The
    // completed-campaign sweep bypasses this on purpose (pays remaining accrued).
    if (!completed && pub.payoutDelayHours > 0) {
      if (now.getTime() < bucketPayableAt(e.dayKey, pub.payoutDelayHours).getTime()) continue;
    }

    const accrued = fromDb(e.accrued);
    const amount = completed ? ceilToCent(accrued) : floorToCent(accrued);
    if (amount.lt("0.01")) continue; // nothing payable yet (active sub-cent carry waits)

    const idemKey = `payout:${randomUUID()}`;
    const memo = formatPayoutMemo({
      campaignName: camp.name,
      campaignId: e.campaignId,
      impressions: e.impressions,
      hourKey,
      amount,
    });

    // Snapshot atomically: decrement accrued (carry remainder, or zero on sweep),
    // reset impression counter, and freeze the payout row.
    const payoutId = await prisma.$transaction(async (tx) => {
      // Lock the campaign FIRST (global order Campaign -> PublisherEarning) so this
      // snapshot can't ABBA-deadlock with a concurrent confirmImpression.
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${e.campaignId} FOR UPDATE`;
      const fresh = await tx.publisherEarning.findUnique({ where: { id: e.id } });
      if (!fresh) return null;
      const freshAccrued = fromDb(fresh.accrued);
      const amt = completed ? ceilToCent(freshAccrued) : floorToCent(freshAccrued);
      if (amt.lt("0.01")) return null;
      const newAccrued = completed ? money(0) : freshAccrued.minus(amt);
      await tx.publisherEarning.update({
        where: { id: e.id },
        data: { accrued: newAccrued.toFixed(3), impressions: 0 },
      });
      const created = await tx.publisherPayout.create({
        data: {
          publisherId: e.publisherId,
          campaignId: e.campaignId,
          hourKey,
          impressions: fresh.impressions,
          amount: amt.toFixed(2),
          memo,
          idemKey,
          status: "QUEUED",
        },
        select: { id: true },
      });
      if (completed) await tx.campaign.update({ where: { id: e.campaignId }, data: { sweptAt: now } });
      return created.id;
    });

    if (!payoutId) continue;
    result.created++;
    await runSend(payoutId, result);
  }

  return result;
}
