"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { formatMoney, money, toMoneyString } from "@/lib/money";
import { levelForXp, xpForSpend, AUTHOR_XP } from "@/lib/xp";
import { InsufficientFundsError, getUserBalance } from "@/lib/ledger";
import type { Decimal } from "@/lib/money";
import { addInterval, awardSpendXp, awardXp, chargeWalletToPublication, ensureFollow, prorateUpgradeCharge, tierPrice, type Interval } from "@/lib/purchases";
import { getPostAccess } from "@/lib/access";
import { subscribeSchema, buyPassSchema } from "@/lib/validation";
import { audit } from "@/lib/audit";
import { notifyMany, getPublicationManagerIds } from "@/lib/notifications";

export interface PurchaseState {
  error?: string;
  ok?: boolean;
  message?: string;
  needsFunds?: boolean; // wallet too low -> prompt the user to add funds
}

function levelUpSuffix(newXp: number, awardedXp: number): string {
  const to = levelForXp(newXp);
  return to > levelForXp(newXp - awardedXp) ? ` You reached level ${to}!` : "";
}

/** The exact gap between a price and the wallet, for actionable shortfall errors. */
async function shortfallError(userId: string, price: Decimal): Promise<string> {
  const balance = await getUserBalance(userId);
  const short = price.minus(balance);
  return `Your wallet is $${formatMoney(short)} short: this costs $${formatMoney(price)} and you have $${formatMoney(balance)}.`;
}

function isP2002(e: unknown): boolean {
  return typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2002";
}

/**
 * Subscribe to (or change your tier on) a publication. The first period is charged
 * immediately from your wallet; the worker renews it each period (src/lib/billing.ts).
 */
export async function subscribeAction(_prev: PurchaseState, formData: FormData): Promise<PurchaseState> {
  const user = await requireActiveUser();
  if (!rateLimit(`subscribe:${user.id}`, 20, 60_000).ok) return { error: "Too many requests - please wait a moment." };

  const parsed = subscribeSchema.safeParse({ tierId: formData.get("tierId"), interval: formData.get("interval") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid subscription." };
  const interval = parsed.data.interval as Interval;

  const tier = await prisma.subscriptionTier.findUnique({
    where: { id: parsed.data.tierId },
    select: {
      id: true,
      name: true,
      level: true,
      active: true,
      monthlyPrice: true,
      weeklyPrice: true,
      publication: { select: { id: true, ownerId: true, slug: true, title: true, status: true, subscriptionsEnabled: true } },
    },
  });
  if (!tier || !tier.active) return { error: "That tier is no longer available." };
  const pub = tier.publication;
  if (pub.status !== "ACTIVE" || !pub.subscriptionsEnabled) return { error: "This publication isn't accepting subscriptions right now." };

  const price = tierPrice(tier, interval);
  if (!price) return { error: `That tier has no ${interval === "WEEKLY" ? "weekly" : "monthly"} option.` };

  const existing = await prisma.subscription.findUnique({
    where: { publicationId_subscriberId: { publicationId: pub.id, subscriberId: user.id } },
    select: {
      id: true,
      status: true,
      interval: true,
      priceAmount: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
      pendingTierId: true,
      tier: { select: { id: true, name: true, level: true } },
    },
  });

  // Already subscribed (active or in grace): a plan change. The subscriber paid for
  // the current period at the current tier, so:
  //   - An upgrade (higher level, same interval) takes effect NOW: they pay the
  //     prorated price gap for the rest of the period, and the full new price from
  //     the next renewal.
  //   - Anything else (downgrade, interval switch, or while past due) is scheduled:
  //     billing applies it at the next renewal, and they keep the current plan,
  //     and the current price, until then.
  // Auto-renew is never touched by a plan change; cancel/resume are the only
  // controls that set it.
  if (existing && (existing.status === "ACTIVE" || existing.status === "PAST_DUE")) {
    const intervalLabel = interval === "WEEKLY" ? "wk" : "mo";

    if (existing.tier.id === tier.id && existing.interval === interval) {
      if (existing.pendingTierId) {
        await prisma.subscription.update({
          where: { id: existing.id },
          data: { pendingTierId: null, pendingInterval: null, pendingPriceAmount: null },
        });
        await audit({ actorType: "USER", actorId: user.id, action: "subscription.change_canceled", targetType: "publication", targetId: pub.id });
        revalidatePath(`/p/${pub.slug}`);
        revalidatePath("/library");
        return { ok: true, message: `Kept your current plan: ${tier.name} (${interval.toLowerCase()}).` };
      }
      return { ok: true, message: `You're already on ${tier.name} (${interval.toLowerCase()}).` };
    }

    const isUpgrade = existing.status === "ACTIVE" && tier.level > existing.tier.level && interval === existing.interval;
    if (isUpgrade) {
      const prorated = prorateUpgradeCharge(
        money(existing.priceAmount.toString()),
        price,
        existing.currentPeriodStart,
        existing.currentPeriodEnd,
      );
      try {
        await prisma.$transaction(async (tx) => {
          if (prorated.gt(0)) {
            const charge = await chargeWalletToPublication(tx, {
              userId: user.id,
              publicationId: pub.id,
              gross: prorated,
              txnType: LedgerTxnType.SUBSCRIPTION,
              memo: `Upgrade to ${tier.name} on ${pub.title} (prorated, ${interval.toLowerCase()})`,
              metadata: { publicationId: pub.id, tierId: tier.id, interval, upgrade: true },
            });
            await tx.subscriptionCharge.create({
              data: {
                subscriptionId: existing.id,
                gross: toMoneyString(charge.gross),
                fee: toMoneyString(charge.fee),
                net: toMoneyString(charge.net),
                periodStart: new Date(),
                periodEnd: existing.currentPeriodEnd,
                status: "PAID",
                ledgerTxnId: charge.ledgerTxnId,
              },
            });
            await awardSpendXp(tx, user.id, charge.net);
          }
          await tx.subscription.update({
            where: { id: existing.id },
            data: {
              tierId: tier.id,
              priceAmount: toMoneyString(price),
              pendingTierId: null,
              pendingInterval: null,
              pendingPriceAmount: null,
            },
          });
        });
      } catch (e) {
        if (e instanceof InsufficientFundsError) {
          return {
            error: `Upgrading now costs $${formatMoney(prorated)} for the rest of your period, and your wallet is short. Add funds, then try again.`,
            needsFunds: true,
          };
        }
        throw e;
      }
      await audit({ actorType: "USER", actorId: user.id, action: "subscription.changed", targetType: "publication", targetId: pub.id, data: { tier: tier.name, interval, mode: "prorated_upgrade", prorated: toMoneyString(prorated) } });
      revalidatePath(`/p/${pub.slug}`);
      revalidatePath("/wallet");
      revalidatePath("/library");
      return {
        ok: true,
        message: prorated.gt(0)
          ? `Upgraded to ${tier.name}. You paid $${formatMoney(prorated)} for the rest of this period; $${formatMoney(price)}/${intervalLabel} applies from your next renewal.`
          : `Switched to ${tier.name}. The new price applies from your next renewal.`,
      };
    }

    await prisma.subscription.update({
      where: { id: existing.id },
      data: { pendingTierId: tier.id, pendingInterval: interval, pendingPriceAmount: toMoneyString(price) },
    });
    await audit({ actorType: "USER", actorId: user.id, action: "subscription.change_scheduled", targetType: "publication", targetId: pub.id, data: { tier: tier.name, interval } });
    revalidatePath(`/p/${pub.slug}`);
    revalidatePath("/library");
    return {
      ok: true,
      // No date in the message: a server-formatted date is the server's zone, and
      // the library shows the renewal date viewer-locally.
      message: `Your plan switches to ${tier.name} ($${formatMoney(price)}/${intervalLabel}) at your next renewal. You keep ${existing.tier.name} until then.`,
    };
  }

  try {
    const txOut = await prisma.$transaction(async (tx) => {
      const charge = await chargeWalletToPublication(tx, {
        userId: user.id,
        publicationId: pub.id,
        gross: price,
        txnType: LedgerTxnType.SUBSCRIPTION,
        memo: `Subscription to ${pub.title} (${tier.name}, ${interval.toLowerCase()})`,
        metadata: { publicationId: pub.id, tierId: tier.id, interval, renewal: false },
      });
      const now = new Date();
      const periodEnd = addInterval(now, interval);

      const sub = existing
        ? await tx.subscription.update({
            where: { id: existing.id },
            data: {
              tierId: tier.id,
              interval,
              priceAmount: toMoneyString(price),
              status: "ACTIVE",
              autoRenew: true,
              currentPeriodStart: now,
              currentPeriodEnd: periodEnd,
              failedAttempts: 0,
              lastChargeAt: now,
              canceledAt: null,
            },
            select: { id: true },
          })
        : await tx.subscription.create({
            data: {
              publicationId: pub.id,
              subscriberId: user.id,
              tierId: tier.id,
              interval,
              priceAmount: toMoneyString(price),
              status: "ACTIVE",
              autoRenew: true,
              currentPeriodStart: now,
              currentPeriodEnd: periodEnd,
              lastChargeAt: now,
            },
            select: { id: true },
          });

      await tx.subscriptionCharge.create({
        data: {
          subscriptionId: sub.id,
          gross: toMoneyString(charge.gross),
          fee: toMoneyString(charge.fee),
          net: toMoneyString(charge.net),
          periodStart: now,
          periodEnd,
          status: "PAID",
          ledgerTxnId: charge.ledgerTxnId,
        },
      });
      // Newly-counted subscriber (brand-new row, or reactivated a non-counted one).
      await tx.publication.update({ where: { id: pub.id }, data: { subscriberCount: { increment: 1 } } });
      // Author XP for gaining a paid subscriber (never for subscribing to yourself).
      if (pub.ownerId !== user.id) await awardXp(tx, pub.ownerId, AUTHOR_XP.subscriberGained);
      // A paid subscriber implicitly follows (feed membership).
      await ensureFollow(tx, pub.id, user.id);
      const newXp = await awardSpendXp(tx, user.id, charge.net);
      return { newXp, awardedXp: xpForSpend(toMoneyString(charge.net)) };
    });

    await audit({ actorType: "USER", actorId: user.id, action: "subscription.created", targetType: "publication", targetId: pub.id, data: { tier: tier.name, interval, gross: toMoneyString(price) } });
    // Money news goes to everyone who manages the publication, not just the founder.
    const managers = (await getPublicationManagerIds(pub.id)).filter((id) => id !== user.id);
    await notifyMany(managers, { type: "NEW_SUBSCRIBER", title: `New subscriber to ${pub.title}`, body: `${tier.name} · $${formatMoney(price)}/${interval === "WEEKLY" ? "wk" : "mo"}`, href: `/dashboard/${pub.slug}` });
    revalidatePath(`/p/${pub.slug}`);
    revalidatePath("/wallet");
    revalidatePath("/library");
    return { ok: true, message: `You're subscribed to ${pub.title} (${tier.name})!${levelUpSuffix(txOut.newXp, txOut.awardedXp)}` };
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      return { error: await shortfallError(user.id, price), needsFunds: true };
    }
    // A concurrent duplicate subscribe: the other request won and charged once.
    if (isP2002(e)) return { ok: true, message: `You're subscribed to ${pub.title}!` };
    throw e;
  }
}

/** Buy a prepaid access pass (a fixed window, no auto-renew). */
export async function buyPassAction(_prev: PurchaseState, formData: FormData): Promise<PurchaseState> {
  const user = await requireActiveUser();
  if (!rateLimit(`pass:${user.id}`, 20, 60_000).ok) return { error: "Too many requests - please wait a moment." };

  const parsed = buyPassSchema.safeParse({ passOptionId: formData.get("passOptionId") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid pass." };

  const opt = await prisma.passOption.findUnique({
    where: { id: parsed.data.passOptionId },
    select: {
      id: true,
      name: true,
      active: true,
      durationDays: true,
      price: true,
      publication: { select: { id: true, slug: true, title: true, status: true, passesEnabled: true } },
    },
  });
  if (!opt || !opt.active) return { error: "That pass is no longer available." };
  const pub = opt.publication;
  if (pub.status !== "ACTIVE" || !pub.passesEnabled) return { error: "This publication isn't selling passes right now." };

  const price = money(opt.price.toString());

  try {
    const txOut = await prisma.$transaction(async (tx) => {
      const charge = await chargeWalletToPublication(tx, {
        userId: user.id,
        publicationId: pub.id,
        gross: price,
        txnType: LedgerTxnType.PASS,
        memo: `${opt.name} pass for ${pub.title} (${opt.durationDays}d)`,
        metadata: { publicationId: pub.id, passOptionId: opt.id, durationDays: opt.durationDays },
      });
      const now = new Date();
      // If the holder still has an unexpired pass, extend from that expiry so days aren't lost.
      const existing = await tx.pass.findFirst({
        where: { publicationId: pub.id, holderId: user.id, expiresAt: { gt: now } },
        orderBy: { expiresAt: "desc" },
        select: { expiresAt: true },
      });
      const start = existing && existing.expiresAt > now ? existing.expiresAt : now;
      const expiresAt = new Date(start.getTime() + opt.durationDays * 24 * 60 * 60 * 1000);
      await tx.pass.create({
        data: {
          publicationId: pub.id,
          holderId: user.id,
          passOptionId: opt.id,
          amountPaid: toMoneyString(charge.gross),
          fee: toMoneyString(charge.fee),
          net: toMoneyString(charge.net),
          startedAt: now,
          expiresAt,
          ledgerTxnId: charge.ledgerTxnId,
        },
      });
      await ensureFollow(tx, pub.id, user.id);
      const newXp = await awardSpendXp(tx, user.id, charge.net);
      return { newXp, awardedXp: xpForSpend(toMoneyString(charge.net)), expiresAt };
    });

    await audit({ actorType: "USER", actorId: user.id, action: "pass.bought", targetType: "publication", targetId: pub.id, data: { pass: opt.name, gross: toMoneyString(price) } });
    const managers = (await getPublicationManagerIds(pub.id)).filter((id) => id !== user.id);
    await notifyMany(managers, { type: "NEW_SALE", title: `Pass sold: ${pub.title}`, body: `${opt.name} · $${formatMoney(price)}`, href: `/dashboard/${pub.slug}` });
    revalidatePath(`/p/${pub.slug}`);
    revalidatePath("/wallet");
    revalidatePath("/library");
    return { ok: true, message: `You bought a ${opt.name} pass for ${pub.title} - ${opt.durationDays} day${opt.durationDays === 1 ? "" : "s"} of full access.${levelUpSuffix(txOut.newXp, txOut.awardedXp)}` };
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      return { error: await shortfallError(user.id, price), needsFunds: true };
    }
    throw e;
  }
}

/** Unlock a single paid post forever (à la carte purchase). */
export async function unlockPostAction(_prev: PurchaseState, formData: FormData): Promise<PurchaseState> {
  const user = await requireActiveUser();
  if (!rateLimit(`unlock:${user.id}`, 30, 60_000).ok) return { error: "Too many requests - please wait a moment." };

  const postId = String(formData.get("postId") ?? "");
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: {
      id: true,
      slug: true,
      title: true,
      visibility: true,
      minTierLevel: true,
      status: true,
      unlockPrice: true,
      freeAfter: true,
      publication: { select: { id: true, slug: true, ownerId: true, status: true, subscriptionsEnabled: true, passesEnabled: true, perPostEnabled: true } },
    },
  });
  if (!post) return { error: "Post not found." };
  const pub = post.publication;
  if (post.status !== "PUBLISHED" || post.visibility === "FREE") return { error: "This post isn't for sale." };
  if (pub.status !== "ACTIVE") return { error: "This publication isn't selling right now." };
  if (!pub.perPostEnabled || post.unlockPrice == null) return { error: "This post can't be unlocked individually." };

  // Already have access (owner, sub, pass, or a prior unlock)? Don't double-charge.
  const access = await getPostAccess({ id: user.id, role: user.role }, post, pub);
  if (access.canRead) return { ok: true, message: "You already have access to this post." };

  const price = money(post.unlockPrice.toString());

  try {
    const txOut = await prisma.$transaction(async (tx) => {
      const charge = await chargeWalletToPublication(tx, {
        userId: user.id,
        publicationId: pub.id,
        gross: price,
        txnType: LedgerTxnType.POST_UNLOCK,
        memo: `Unlock "${post.title}"`,
        metadata: { publicationId: pub.id, postId: post.id },
      });
      await tx.postUnlock.create({
        data: {
          postId: post.id,
          userId: user.id,
          amountPaid: toMoneyString(charge.gross),
          fee: toMoneyString(charge.fee),
          net: toMoneyString(charge.net),
          ledgerTxnId: charge.ledgerTxnId,
        },
      });
      const newXp = await awardSpendXp(tx, user.id, charge.net);
      return { newXp, awardedXp: xpForSpend(toMoneyString(charge.net)) };
    });

    await audit({ actorType: "USER", actorId: user.id, action: "post.unlocked", targetType: "post", targetId: post.id, data: { gross: toMoneyString(price) } });
    const managers = (await getPublicationManagerIds(pub.id)).filter((id) => id !== user.id);
    await notifyMany(managers, { type: "NEW_SALE", title: `Post unlocked: "${post.title}"`, body: `$${formatMoney(price)}`, href: `/dashboard/${pub.slug}` });
    revalidatePath(`/p/${pub.slug}/${post.slug}`);
    revalidatePath("/wallet");
    return { ok: true, message: `Unlocked "${post.title}"!${levelUpSuffix(txOut.newXp, txOut.awardedXp)}` };
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      return { error: await shortfallError(user.id, price), needsFunds: true };
    }
    // Unique violation = a concurrent unlock already succeeded.
    if (isP2002(e)) return { ok: true, message: "You already unlocked this post." };
    throw e;
  }
}
