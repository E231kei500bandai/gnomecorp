import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";
import { env } from "@/lib/env";
import { InsufficientFundsError, type Tx } from "@/lib/ledger";
import { addInterval, awardSpendXp, chargeWalletToPublication, tierPrice, type Interval } from "@/lib/purchases";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";

/**
 * Recurring-subscription billing: the worker engine.
 *
 * The Treasury API can't auto-charge a player, but subscribers hold a prepaid
 * wallet, so a renewal is an INTERNAL ledger move we perform on a cadence. The
 * poller calls tickSubscriptions() every Nth cycle. Each subscription is handled
 * under a row lock and is idempotent via the `currentPeriodEnd <= now` guard, so
 * overlapping ticks can never double-charge.
 *
 * Lifecycle: ACTIVE --(renew fails)--> PAST_DUE --(grace lapses)--> EXPIRED. A
 * successful charge from any of those returns it to ACTIVE with a fresh period.
 * A canceled (autoRenew=false) subscription EXPIRES at its period end.
 *
 * Publication status gates billing: PAUSED freezes it (no charges, no expiry;
 * renewals resume when the owner resumes), and any other non-ACTIVE state
 * (ARCHIVED, SUSPENDED, PENDING_REVIEW) stops it for good: the subscriber runs
 * out the period already paid for, then the subscription expires unbilled.
 *
 * A scheduled plan change (downgrade or interval switch parked in the pending*
 * columns by subscribeAction) is applied here, at the renewal boundary, so the
 * subscriber keeps exactly what they paid for until the period turns over.
 */

const RETRY_INTERVAL_MS = 6 * 60 * 60 * 1000; // don't re-attempt a past-due charge more often than this

export interface TickResult {
  considered: number;
  renewed: number;
  pastDue: number;
  expired: number;
  recovered: number;
}

/** A lapse notification to send after the transaction commits (never inside it). */
interface LapseNotice {
  userId: string;
  type: "SUBSCRIPTION_PAST_DUE" | "SUBSCRIPTION_EXPIRED";
  title: string;
  body: string;
}

interface StepResult {
  outcome: Outcome;
  notice?: LapseNotice;
}

export async function tickSubscriptions(now: Date = new Date()): Promise<TickResult> {
  const result: TickResult = { considered: 0, renewed: 0, pastDue: 0, expired: 0, recovered: 0 };

  const due = await prisma.subscription.findMany({
    where: {
      OR: [
        { status: "ACTIVE", currentPeriodEnd: { lte: now } },
        { status: "PAST_DUE" },
      ],
    },
    select: { id: true },
    take: 500,
  });

  for (const { id } of due) {
    try {
      const { outcome, notice } = await processSubscription(id, now);
      result.considered++;
      if (outcome === "renewed") result.renewed++;
      else if (outcome === "recovered") result.recovered++;
      else if (outcome === "past_due") result.pastDue++;
      else if (outcome === "expired") result.expired++;
      // Notify outside the transaction: best-effort, and never on a rollback.
      if (notice) await notify(notice.userId, { type: notice.type, title: notice.title, body: notice.body, href: "/wallet" });
    } catch (err) {
      console.error(`[billing] subscription ${id} failed:`, err);
    }
  }
  return result;
}

type Outcome = "noop" | "renewed" | "recovered" | "past_due" | "expired";

/** Process one subscription: a successful charge commits in tx1; a failed charge
 *  falls through to tx2 which records the dunning transition. */
async function processSubscription(subId: string, now: Date): Promise<StepResult> {
  // tx1: lock, decide, and (for renewals) attempt the charge atomically.
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${subId} FOR UPDATE`;
      const sub = await tx.subscription.findUnique({
        where: { id: subId },
        select: {
          id: true,
          status: true,
          autoRenew: true,
          interval: true,
          priceAmount: true,
          currentPeriodEnd: true,
          lastChargeAt: true,
          publicationId: true,
          subscriberId: true,
          pendingTierId: true,
          pendingInterval: true,
          pendingPriceAmount: true,
          publication: { select: { title: true, status: true } },
          tier: { select: { name: true } },
        },
      });
      if (!sub) return { outcome: "noop" as const };

      const periodEnded = sub.currentPeriodEnd.getTime() <= now.getTime();

      // PAUSED publication: billing is frozen. No charge, no dunning, no expiry;
      // the next tick after the owner resumes picks the renewal back up.
      if (sub.publication.status === "PAUSED") return { outcome: "noop" as const };

      // Archived / suspended / pending-review publication: never charge again.
      // The subscriber keeps the access they paid for; once the period (or the
      // dunning state) runs out, the subscription expires unbilled.
      if (sub.publication.status !== "ACTIVE") {
        if (periodEnded || sub.status === "PAST_DUE") {
          await expire(tx, sub.id, sub.publicationId);
          await audit({ actorType: "SYSTEM", action: "subscription.expired", targetType: "subscription", targetId: sub.id, data: { reason: "publication_closed" } });
          return {
            outcome: "expired" as const,
            notice: {
              userId: sub.subscriberId,
              type: "SUBSCRIPTION_EXPIRED" as const,
              title: `Your subscription to ${sub.publication.title} ended`,
              body: "The publication closed. No further charges.",
            },
          };
        }
        return { outcome: "noop" as const };
      }

      // Canceled subscription whose period has ended -> expire.
      if (sub.status === "ACTIVE" && !sub.autoRenew && periodEnded) {
        await expire(tx, sub.id, sub.publicationId);
        return { outcome: "expired" as const };
      }
      // Active but not yet due (shouldn't be in the candidate set, but guard anyway).
      if (sub.status === "ACTIVE" && !periodEnded) return { outcome: "noop" as const };

      // Past-due throttle: only re-attempt every RETRY_INTERVAL_MS.
      if (sub.status === "PAST_DUE" && sub.lastChargeAt && now.getTime() - sub.lastChargeAt.getTime() < RETRY_INTERVAL_MS) {
        return { outcome: "noop" as const };
      }

      // Apply a scheduled plan change at the renewal boundary. The tier is
      // re-validated: if it was deactivated or deleted since the change was
      // requested, the pending change is dropped and the current plan continues.
      let interval = sub.interval as Interval;
      let price = money(sub.priceAmount.toString());
      let tierName = sub.tier.name;
      let planUpdate: { tierId: string; interval: Interval; priceAmount: string } | null = null;
      if (sub.pendingTierId) {
        const next = await tx.subscriptionTier.findUnique({
          where: { id: sub.pendingTierId },
          select: { id: true, name: true, active: true, monthlyPrice: true, weeklyPrice: true },
        });
        const nextInterval = (sub.pendingInterval ?? sub.interval) as Interval;
        const nextPrice = next?.active
          ? sub.pendingPriceAmount != null
            ? money(sub.pendingPriceAmount.toString())
            : tierPrice(next, nextInterval)
          : null;
        if (next && next.active && nextPrice) {
          interval = nextInterval;
          price = nextPrice;
          tierName = next.name;
          planUpdate = { tierId: next.id, interval: nextInterval, priceAmount: toMoneyString(nextPrice) };
        }
      }

      // Attempt the renewal charge (throws InsufficientFundsError -> tx2 below).
      const charge = await chargeWalletToPublication(tx, {
        userId: sub.subscriberId,
        publicationId: sub.publicationId,
        gross: price,
        txnType: LedgerTxnType.SUBSCRIPTION,
        memo: `Renewal: ${sub.publication.title} (${tierName}, ${interval.toLowerCase()})`,
        metadata: { publicationId: sub.publicationId, subscriptionId: sub.id, renewal: true },
      });

      const newStart = now;
      const newEnd = addInterval(now, interval);
      const wasPastDue = sub.status === "PAST_DUE";
      await tx.subscription.update({
        where: { id: sub.id },
        data: {
          status: "ACTIVE",
          currentPeriodStart: newStart,
          currentPeriodEnd: newEnd,
          failedAttempts: 0,
          lastChargeAt: now,
          ...(planUpdate ?? {}),
          pendingTierId: null,
          pendingInterval: null,
          pendingPriceAmount: null,
        },
      });
      await tx.subscriptionCharge.create({
        data: {
          subscriptionId: sub.id,
          gross: toMoneyString(charge.gross),
          fee: toMoneyString(charge.fee),
          net: toMoneyString(charge.net),
          periodStart: newStart,
          periodEnd: newEnd,
          status: "PAID",
          ledgerTxnId: charge.ledgerTxnId,
        },
      });
      await awardSpendXp(tx, sub.subscriberId, charge.net);
      await audit({ actorType: "SYSTEM", action: "subscription.renewed", targetType: "subscription", targetId: sub.id, data: { gross: toMoneyString(charge.gross), ...(planUpdate ? { planChange: tierName } : {}) } });
      return { outcome: (wasPastDue ? "recovered" : "renewed") as Outcome };
    });
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return await markDunning(subId, now);
    }
    throw err;
  }
}

/** tx2: the charge failed for lack of funds: record the failed attempt and either
 *  move ACTIVE->PAST_DUE or expire a past-due subscription past its grace window.
 *  Expiry is governed ONLY by the grace window (SUBSCRIPTION_GRACE_DAYS), the same
 *  window the access layer honors: attempts are counted for observability but
 *  never cut the grace short. */
async function markDunning(subId: string, now: Date): Promise<StepResult> {
  return await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${subId} FOR UPDATE`;
    const sub = await tx.subscription.findUnique({
      where: { id: subId },
      select: {
        id: true,
        status: true,
        interval: true,
        priceAmount: true,
        currentPeriodEnd: true,
        failedAttempts: true,
        publicationId: true,
        subscriberId: true,
        publication: { select: { title: true } },
      },
    });
    if (!sub) return { outcome: "noop" as const };

    const graceMs = env.subscriptionGraceDays() * 24 * 60 * 60 * 1000;
    const graceEnd = new Date(sub.currentPeriodEnd.getTime() + graceMs);
    const beyondGrace = now.getTime() > graceEnd.getTime();
    const attempts = sub.failedAttempts + 1;

    await tx.subscriptionCharge.create({
      data: {
        subscriptionId: sub.id,
        gross: toMoneyString(money(sub.priceAmount.toString())),
        fee: "0.00",
        net: "0.00",
        periodStart: sub.currentPeriodEnd,
        periodEnd: addInterval(sub.currentPeriodEnd, sub.interval as Interval),
        status: "FAILED",
        error: "INSUFFICIENT_FUNDS",
      },
    });

    if (sub.status === "PAST_DUE" && beyondGrace) {
      await expire(tx, sub.id, sub.publicationId, attempts);
      await audit({ actorType: "SYSTEM", action: "subscription.expired", targetType: "subscription", targetId: sub.id, data: { reason: "grace_lapsed", attempts } });
      return {
        outcome: "expired" as const,
        notice: {
          userId: sub.subscriberId,
          type: "SUBSCRIPTION_EXPIRED" as const,
          title: `Your subscription to ${sub.publication.title} ended`,
          body: "It couldn't renew from your wallet within the grace window.",
        },
      };
    }

    const firstFailure = sub.status === "ACTIVE";
    await tx.subscription.update({
      where: { id: sub.id },
      data: { status: "PAST_DUE", failedAttempts: attempts, lastChargeAt: now },
    });
    await audit({ actorType: "SYSTEM", action: "subscription.past_due", targetType: "subscription", targetId: sub.id, data: { attempts } });
    return {
      outcome: "past_due" as const,
      // Tell the reader once, when the first renewal fails; the 6-hour retries stay quiet.
      notice: firstFailure
        ? {
            userId: sub.subscriberId,
            type: "SUBSCRIPTION_PAST_DUE" as const,
            title: `Your subscription to ${sub.publication.title} couldn't renew`,
            body: `Add funds to your wallet by ${graceEnd.toLocaleDateString()} to keep access.`,
          }
        : undefined,
    };
  });
}

/**
 * Notify pass holders whose pass just lapsed. Passes don't renew, so this is
 * the only touchpoint: without it content silently re-locks. At-most-once per
 * pass via lapseNotifiedAt (marked BEFORE the notify, so a notify failure can
 * never double-send). Passes that expired more than the backfill window ago
 * (feature rollout, long worker outage) are marked silently, not spammed.
 */
export async function notifyExpiredPasses(now: Date = new Date()): Promise<number> {
  const backfillCutoff = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  await prisma.pass.updateMany({
    where: { expiresAt: { lte: backfillCutoff }, lapseNotifiedAt: null },
    data: { lapseNotifiedAt: now },
  });

  const lapsed = await prisma.pass.findMany({
    where: { expiresAt: { lte: now, gt: backfillCutoff }, lapseNotifiedAt: null },
    select: { id: true, holderId: true, publicationId: true, refundedAt: true, publication: { select: { title: true, slug: true } } },
    take: 200,
  });
  let sent = 0;
  for (const p of lapsed) {
    const claimed = await prisma.pass.updateMany({
      where: { id: p.id, lapseNotifiedAt: null },
      data: { lapseNotifiedAt: now },
    });
    if (claimed.count === 0) continue;
    // A refund-with-revoke clamps expiresAt to the refund time; that's an admin
    // action, not a natural lapse - "your pass expired" would mislabel it.
    if (p.refundedAt) continue;
    // Early renewals STACK: a new pass starts at the old one's expiry. The old
    // row lapsing while its sibling is active means nothing locked - stay quiet.
    const sibling = await prisma.pass.findFirst({
      where: { publicationId: p.publicationId, holderId: p.holderId, expiresAt: { gt: now } },
      select: { id: true },
    });
    if (sibling) continue;
    await notify(p.holderId, {
      type: "PASS_EXPIRED",
      title: `Your ${p.publication.title} pass expired`,
      body: "Paid posts there are locked again.",
      href: `/p/${p.publication.slug}`,
    });
    sent++;
  }
  return sent;
}

/** Mark a subscription EXPIRED and drop it from the publication's active count. */
async function expire(tx: Tx, subId: string, publicationId: string, failedAttempts?: number): Promise<void> {
  await tx.subscription.update({
    where: { id: subId },
    data: { status: "EXPIRED", autoRenew: false, ...(failedAttempts != null ? { failedAttempts } : {}) },
  });
  // Was counted while ACTIVE/PAST_DUE; remove from the active subscriber count (floor at 0).
  await tx.publication.updateMany({
    where: { id: publicationId, subscriberCount: { gt: 0 } },
    data: { subscriberCount: { decrement: 1 } },
  });
}
