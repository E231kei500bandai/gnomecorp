"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { formatMoney, toMoneyString } from "@/lib/money";
import { InsufficientFundsError, getUserBalance } from "@/lib/ledger";
import { awardSpendXp, chargeAwardToAuthor } from "@/lib/purchases";
import { resolveAward } from "@/lib/awards/resolve";
import { areAwardsEnabled } from "@/lib/site-settings";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";

export interface AwardState {
  error?: string;
  ok?: boolean;
  message?: string;
  needsFunds?: boolean; // wallet too low -> prompt the user to add funds
}

const MESSAGE_MAX = 280;

/**
 * Send a paid award (tip) on a post. The money leaves the reader's wallet and is
 * credited to the post author's escrow (100% to the author; there is no platform
 * fee). The wallet is overdraft-guarded by the ledger. Self-awarding is blocked so
 * the supporter leaderboard cannot be self-inflated.
 */
export async function sendAwardAction(_prev: AwardState, formData: FormData): Promise<AwardState> {
  const user = await requireActiveUser();
  if (!rateLimit(`award:${user.id}`, 30, 60_000).ok) return { error: "Too many requests. Please wait a moment." };

  if (!(await areAwardsEnabled())) return { error: "Awards are turned off right now." };

  const awardKey = String(formData.get("awardKey") ?? "");
  const customAmount = formData.get("amount");
  const resolved = resolveAward(awardKey, typeof customAmount === "string" ? customAmount : null);
  if (!resolved.ok) return { error: resolved.error };
  const { amount, emoji, awardKey: key } = resolved.award;

  const message = String(formData.get("message") ?? "").trim().slice(0, MESSAGE_MAX) || null;
  const isPrivate = formData.get("private") === "on" || formData.get("private") === "true";

  const postId = String(formData.get("postId") ?? "");
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      authorId: true,
      publication: { select: { id: true, slug: true, ownerId: true, status: true } },
    },
  });
  if (!post) return { error: "Post not found." };
  const pub = post.publication;
  if (post.status !== "PUBLISHED") return { error: "This post is not published." };
  // A tip is a one-time gift to the author (the escrow and payout work regardless of
  // whether the publication still sells), so allow any publication that still serves
  // its posts. Suspended and draft publications are not public, so they are excluded.
  if (!["ACTIVE", "PAUSED", "ARCHIVED"].includes(pub.status)) {
    return { error: "This publication is not accepting awards right now." };
  }
  if (post.authorId === user.id) return { error: "You cannot award your own post." };

  // The credited escrow must be withdrawable: the author is the founder or an
  // active member. Every author is one or the other in practice; this guards
  // against ever stranding money in a sub-account nobody can withdraw.
  if (post.authorId !== pub.ownerId) {
    const member = await prisma.publicationMember.findUnique({
      where: { publicationId_userId: { publicationId: pub.id, userId: post.authorId } },
      select: { status: true },
    });
    if (!member || member.status !== "ACTIVE") return { error: "This post's author cannot receive awards right now." };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const charge = await chargeAwardToAuthor(tx, {
        tipperId: user.id,
        publicationId: pub.id,
        authorId: post.authorId,
        founderId: pub.ownerId,
        gross: amount,
        memo: `Award on "${post.title}"`,
        metadata: { postId: post.id, awardKey: key, authorId: post.authorId, tipperId: user.id },
      });
      await tx.postAward.create({
        data: {
          postId: post.id,
          userId: user.id,
          authorId: post.authorId,
          awardKey: key,
          amountPaid: toMoneyString(charge.gross),
          fee: toMoneyString(charge.fee),
          net: toMoneyString(charge.net),
          message,
          isPrivate,
          ledgerTxnId: charge.ledgerTxnId,
        },
      });
      await tx.post.update({
        where: { id: post.id },
        // Wrap the decimal.js value as a Prisma.Decimal at the boundary (see money.ts):
        // mixing the two Decimal instances on a write can mis-coerce.
        data: { awardCount: { increment: 1 }, awardNetTotal: { increment: new Prisma.Decimal(toMoneyString(charge.net)) } },
      });
      await awardSpendXp(tx, user.id, charge.net);
    });
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      const balance = await getUserBalance(user.id);
      const short = amount.minus(balance);
      return {
        error: `Your wallet is $${formatMoney(short)} short: this costs $${formatMoney(amount)} and you have $${formatMoney(balance)}.`,
        needsFunds: true,
      };
    }
    throw e;
  }

  await audit({ actorType: "USER", actorId: user.id, action: "post.awarded", targetType: "post", targetId: post.id, data: { awardKey: key, gross: toMoneyString(amount) } });
  await notify(post.authorId, {
    type: "NEW_AWARD",
    title: `New award on "${post.title}"`,
    body: `$${formatMoney(amount)}`,
    href: `/p/${pub.slug}/${post.slug}`,
  });
  revalidatePath(`/p/${pub.slug}/${post.slug}`);
  revalidatePath("/wallet");
  return { ok: true, message: `You sent a ${emoji} award. $${formatMoney(amount)} went to the author.` };
}
