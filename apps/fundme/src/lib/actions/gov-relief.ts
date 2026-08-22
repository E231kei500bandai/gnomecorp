"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { Decimal, MoneyError, formatMoney, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { xpForContribution } from "@/lib/xp";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { InsufficientFundsError, getCampaignAccountId, getUserAccountId, postTransaction } from "@/lib/ledger";
import { audit } from "@/lib/audit";
import { GOV_RELIEF_SLUG_PREFIX } from "@/lib/gov-relief";

const MIN_CONTRIBUTION = new Decimal("1.00");

export interface ContributeState {
  error?: string;
  ok?: boolean;
  message?: string;
  needsFunds?: boolean; // wallet too low -> prompt the user to add funds
}

/**
 * Contribute to the Government Relief drive from the combined home card. `target`
 * is "split" (divide evenly across every active department, each share its own
 * contribution) or a single department campaign slug. Internal ledger move only
 * (USER wallet -> CAMPAIGN escrow), atomic and overdraft-guarded; the worker then
 * auto-forwards each share to the department's Treasury account.
 */
export async function contributeGovReliefAction(_prev: ContributeState, formData: FormData): Promise<ContributeState> {
  const user = await requireUser();
  if (!rateLimit(`gov-relief-contribute:${user.id}`, 20, 60_000).ok) {
    return { error: "Too many requests. Please wait a moment." };
  }

  const target = String(formData.get("target") ?? "").trim();
  const anonymous = formData.get("anonymous") === "on" || formData.get("anonymous") === "true";

  let amount: Decimal;
  try {
    amount = parsePositiveAmount(String(formData.get("amount") ?? ""));
  } catch (e) {
    return { error: e instanceof MoneyError ? e.message : "Invalid amount." };
  }
  if (!gte(amount, MIN_CONTRIBUTION)) {
    return { error: `Minimum contribution is ${formatMoney(MIN_CONTRIBUTION)}.` };
  }

  const campaigns = await prisma.campaign.findMany({
    where: { status: "ACTIVE", beneficiaryType: "ACCOUNT", slug: { startsWith: GOV_RELIEF_SLUG_PREFIX } },
    select: { id: true, slug: true, title: true, ownerId: true },
    orderBy: { slug: "asc" },
  });
  if (campaigns.length === 0) return { error: "The Government Relief drive isn't active right now." };

  // Resolve per-campaign shares. "split" divides as evenly as possible, giving the
  // leftover cents to the first campaigns so the shares sum EXACTLY to the amount and
  // each is at least the minimum. A single target gets the whole gift.
  let shares: { campaign: (typeof campaigns)[number]; share: Decimal }[];
  if (target === "split") {
    const n = campaigns.length;
    if (amount.lt(money(String(n)))) {
      return { error: `To split across all ${n} departments, give at least ${formatMoney(money(String(n)))}.` };
    }
    const totalCents = Math.round(amount.times(100).toNumber());
    const base = Math.floor(totalCents / n);
    const extra = totalCents - base * n;
    shares = campaigns.map((campaign, i) => ({ campaign, share: money(((base + (i < extra ? 1 : 0)) / 100).toFixed(2)) }));
  } else {
    const campaign = campaigns.find((c) => c.slug === target);
    if (!campaign) return { error: "Pick a department, or split across all." };
    shares = [{ campaign, share: amount }];
  }

  try {
    await prisma.$transaction(async (tx) => {
      const userAcct = await getUserAccountId(user.id, tx);
      for (const { campaign, share } of shares) {
        const campaignAcct = await getCampaignAccountId(campaign.id, tx);
        const { ledgerTxnId } = await postTransaction(
          {
            type: LedgerTxnType.CONTRIBUTION,
            memo: `Contribution to ${campaign.title}`,
            metadata: { campaignId: campaign.id, userId: user.id, gross: toMoneyString(share) },
            postings: [
              { accountId: userAcct, amount: share.negated() },
              { accountId: campaignAcct, amount: share },
            ],
          },
          tx,
        );
        const isNewBacker =
          user.id !== campaign.ownerId &&
          (await tx.contribution.count({ where: { campaignId: campaign.id, contributorId: user.id, refundedAt: null } })) === 0;
        await tx.contribution.create({
          data: {
            campaignId: campaign.id,
            contributorId: user.id,
            gross: toMoneyString(share),
            net: toMoneyString(share),
            anonymous,
            ledgerTxnId,
          },
        });
        await tx.campaign.update({
          where: { id: campaign.id },
          data: {
            raisedGross: { increment: new Prisma.Decimal(toMoneyString(share)) },
            raisedNet: { increment: new Prisma.Decimal(toMoneyString(share)) },
            ...(isNewBacker ? { contributorCount: { increment: 1 } } : {}),
          },
        });
      }
      await tx.user.update({
        where: { id: user.id },
        data: {
          xp: { increment: xpForContribution(toMoneyString(amount)) },
          totalContributed: { increment: new Prisma.Decimal(toMoneyString(amount)) },
          contributionCount: { increment: shares.length },
        },
      });
    });
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      return {
        error: `Your wallet balance is too low. You need ${formatMoney(amount)}. Add funds on your wallet page, then try again.`,
        needsFunds: true,
      };
    }
    throw e;
  }

  await audit({ actorType: "USER", actorId: user.id, action: "gov_relief.contributed", data: { gross: toMoneyString(amount), target, campaigns: shares.length } });
  revalidatePath("/");
  revalidatePath("/wallet");

  const where = target === "split" ? "across all departments" : `to the ${shares[0].campaign.title.replace("Government Relief: ", "")}`;
  return { ok: true, message: `Thank you. You contributed ${formatMoney(amount)} ${where}. It forwards to the government within seconds.` };
}
