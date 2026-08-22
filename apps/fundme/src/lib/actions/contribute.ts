"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { contributeSchema } from "@/lib/validation";
import { Decimal, MoneyError, formatMoney, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { xpForContribution, levelForXp } from "@/lib/xp";
import { LedgerTxnType } from "@/generated/prisma/enums";
import {
  InsufficientFundsError,
  getCampaignAccountId,
  getUserAccountId,
  postTransaction,
} from "@/lib/ledger";
import { audit } from "@/lib/audit";

// NOTE: a "use server" file may only export async functions, so these stay unexported.
const MIN_CONTRIBUTION = new Decimal("1.00");
class RewardSoldOutError extends Error {}

export interface ContributeState {
  error?: string;
  ok?: boolean;
  message?: string;
  needsFunds?: boolean; // wallet too low -> prompt the user to add funds
}

/**
 * Contribute to a campaign from your wallet. This is an INTERNAL ledger move
 * (no Treasury call): USER wallet -> CAMPAIGN escrow, atomic and overdraft-guarded.
 * There is no platform fee, so the campaign nets the full gift.
 */
export async function contributeAction(_prev: ContributeState, formData: FormData): Promise<ContributeState> {
  const user = await requireUser();
  if (!rateLimit(`contribute:${user.id}`, 20, 60_000).ok) {
    return { error: "Too many requests. Please wait a moment." };
  }

  const campaignId = String(formData.get("campaignId") ?? "");
  const parsed = contributeSchema.safeParse({
    amount: formData.get("amount"),
    message: formData.get("message") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid contribution." };

  const anonymous = formData.get("anonymous") === "on" || formData.get("anonymous") === "true";

  let amount: Decimal;
  try {
    amount = parsePositiveAmount(parsed.data.amount);
  } catch (e) {
    return { error: e instanceof MoneyError ? e.message : "Invalid amount." };
  }
  if (!gte(amount, MIN_CONTRIBUTION)) {
    return { error: `Minimum contribution is ${formatMoney(MIN_CONTRIBUTION)}.` };
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, slug: true, status: true, title: true, deadline: true, ownerId: true },
  });
  if (!campaign) return { error: "Campaign not found." };
  // No self-dealing: a creator can't fund their own campaign. This was the main
  // leaderboard-gaming vector (XP + totalContributed both counted self gifts even
  // though the backer count already excluded the owner). Block it outright.
  if (campaign.ownerId === user.id) {
    return { error: "You can't contribute to your own campaign." };
  }
  if (campaign.status !== "ACTIVE") {
    return { error: "This campaign isn't accepting contributions right now." };
  }
  if (campaign.deadline && campaign.deadline.getTime() < Date.now()) {
    return { error: "This campaign has ended and is no longer accepting contributions." };
  }

  // Reward tier resolution. The form sends one of:
  //   "<id>"  -> an explicit pick (validate it),
  //   "none"  -> the contributor explicitly opted out of any reward,
  //   ""      -> nothing chosen, so AUTO-APPLY the best tier the amount earns.
  const rawTier = String(formData.get("rewardTierId") ?? "").trim();
  const explicitlyChose = rawTier !== "" && rawTier !== "none";
  let rewardTierId: string | null = null;

  if (explicitlyChose) {
    const t = await prisma.rewardTier.findUnique({
      where: { id: rawTier },
      select: { campaignId: true, minAmount: true, limit: true, claimed: true },
    });
    if (!t || t.campaignId !== campaign.id) return { error: "That reward is no longer available." };
    if (t.limit != null && t.claimed >= t.limit) return { error: "That reward is sold out." };
    if (amount.lt(money(t.minAmount.toString()))) {
      return { error: `That reward needs a contribution of at least ${formatMoney(t.minAmount.toString())}.` };
    }
    rewardTierId = rawTier;
  } else if (rawTier !== "none") {
    // Auto-apply: the highest non-sold-out tier whose minimum the amount meets.
    const tiers = await prisma.rewardTier.findMany({
      where: { campaignId: campaign.id },
      select: { id: true, minAmount: true, limit: true, claimed: true },
      orderBy: { minAmount: "desc" },
    });
    const earned = tiers.find(
      (t) => !amount.lt(money(t.minAmount.toString())) && (t.limit == null || t.claimed < t.limit),
    );
    rewardTierId = earned?.id ?? null;
  }

  // No platform fee: the campaign nets the full gift, and that full amount is what
  // leaves the contributor's wallet.
  const net = amount;
  const awardedXp = xpForContribution(toMoneyString(net));

  let appliedTierId: string | null = null;
  let leveledUpTo: number | null = null;
  try {
    const txOut = await prisma.$transaction(async (tx) => {
      const userAcct = await getUserAccountId(user.id, tx);
      const campaignAcct = await getCampaignAccountId(campaign.id, tx);

      const { ledgerTxnId } = await postTransaction(
        {
          type: LedgerTxnType.CONTRIBUTION,
          memo: `Contribution to ${campaign.title}`,
          metadata: {
            campaignId: campaign.id,
            userId: user.id,
            gross: toMoneyString(amount),
          },
          postings: [
            { accountId: userAcct, amount: amount.negated() },
            { accountId: campaignAcct, amount: net },
          ],
        },
        tx,
      );

      // Claim a reward slot if one applies. An EXPLICIT pick that loses a
      // sold-out race rolls the whole contribution back; an AUTO-applied tier is
      // a bonus, so we just drop the reward and let the gift go through.
      let finalTierId = rewardTierId;
      if (rewardTierId) {
        const t = await tx.rewardTier.findUniqueOrThrow({ where: { id: rewardTierId }, select: { limit: true } });
        const res = await tx.rewardTier.updateMany({
          where: t.limit != null ? { id: rewardTierId, claimed: { lt: t.limit } } : { id: rewardTierId },
          data: { claimed: { increment: 1 } },
        });
        if (res.count === 0) {
          if (explicitlyChose) throw new RewardSoldOutError();
          finalTierId = null;
        }
      }

      // A "backer" is a distinct non-owner contributor: count this gift toward the
      // backer total only on the contributor's first non-refunded gift, and never
      // when the owner funds their own campaign. Keeps the count honest against
      // repeated and self gifts (the same anti-gaming rule trending uses).
      const isNewBacker =
        user.id !== campaign.ownerId &&
        (await tx.contribution.count({ where: { campaignId: campaign.id, contributorId: user.id, refundedAt: null } })) === 0;

      await tx.contribution.create({
        data: {
          campaignId: campaign.id,
          contributorId: user.id,
          gross: toMoneyString(amount),
          net: toMoneyString(net),
          message: parsed.data.message?.trim() || null,
          anonymous,
          rewardTierId: finalTierId,
          ledgerTxnId,
        },
      });

      await tx.campaign.update({
        where: { id: campaign.id },
        data: {
          raisedGross: { increment: new Prisma.Decimal(toMoneyString(amount)) },
          raisedNet: { increment: new Prisma.Decimal(toMoneyString(net)) },
          ...(isNewBacker ? { contributorCount: { increment: 1 } } : {}),
        },
      });

      // Award gamification XP + leaderboard totals to the contributor.
      const updated = await tx.user.update({
        where: { id: user.id },
        data: {
          xp: { increment: awardedXp },
          totalContributed: { increment: new Prisma.Decimal(toMoneyString(net)) },
          contributionCount: { increment: 1 },
        },
        select: { xp: true },
      });

      return { finalTierId, newXp: updated.xp };
    });
    appliedTierId = txOut.finalTierId;
    if (levelForXp(txOut.newXp) > levelForXp(txOut.newXp - awardedXp)) {
      leveledUpTo = levelForXp(txOut.newXp);
    }
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      return {
        error: `Your wallet balance is too low. You need ${formatMoney(amount)}. Add funds on your wallet page, then try again.`,
        needsFunds: true,
      };
    }
    if (e instanceof RewardSoldOutError) {
      return { error: "That reward just sold out. Pick another, or contribute without a reward." };
    }
    throw e;
  }

  await audit({
    actorType: "USER",
    actorId: user.id,
    action: "contribution.created",
    targetType: "campaign",
    targetId: campaign.id,
    data: { gross: toMoneyString(amount), net: toMoneyString(net) },
  });

  const rewardName = appliedTierId
    ? (await prisma.rewardTier.findUnique({ where: { id: appliedTierId }, select: { title: true } }))?.title ?? null
    : null;

  revalidatePath(`/c/${campaign.slug}`);
  revalidatePath("/wallet");
  revalidatePath("/dashboard");
  return {
    ok: true,
    message: `Thank you! You contributed ${formatMoney(net)} to "${campaign.title}".${rewardName ? ` You unlocked: ${rewardName}.` : ""}${leveledUpTo ? ` You reached level ${leveledUpTo}!` : ""}`,
  };
}
