import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { getCampaignAccountId, getUserAccountId, postTransaction, InsufficientFundsError, type Tx } from "@/lib/ledger";
import { xpForContribution } from "@/lib/xp";
import { audit } from "@/lib/audit";

export class RefundError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "ALREADY",
    message: string,
  ) {
    super(message);
    this.name = "RefundError";
  }
}

/**
 * Reverse one contribution (campaign escrow -> contributor wallet) and undo the
 * campaign totals + the contributor's gamification counters, inside `tx`. Re-reads
 * the row under the transaction and rejects an already-refunded contribution, so it
 * is safe against concurrent double-submits. Throws InsufficientFundsError if the
 * escrow no longer holds the funds (already paid out). Shared by the single-refund
 * admin action and the per-campaign bulk refund.
 */
export async function refundContributionInTx(
  tx: Tx,
  contributionId: string,
  byId: string,
): Promise<{ net: Decimal; slug: string; contributorId: string }> {
  const c = await tx.contribution.findUnique({
    where: { id: contributionId },
    select: { id: true, campaignId: true, contributorId: true, gross: true, net: true, refundedAt: true, campaign: { select: { slug: true, ownerId: true } } },
  });
  if (!c) throw new RefundError("NOT_FOUND", "Contribution not found.");
  if (c.refundedAt) throw new RefundError("ALREADY", "That contribution was already refunded.");

  const net = money(c.net.toString());
  const campaignAcct = await getCampaignAccountId(c.campaignId, tx);
  const userAcct = await getUserAccountId(c.contributorId, tx);
  await postTransaction(
    {
      type: LedgerTxnType.ADJUSTMENT,
      memo: `Refund contribution ${c.id}`,
      metadata: { contributionId: c.id, campaignId: c.campaignId, by: byId },
      postings: [
        { accountId: campaignAcct, amount: net.negated() },
        { accountId: userAcct, amount: net },
      ],
    },
    tx,
  );
  await tx.contribution.update({ where: { id: c.id }, data: { refundedAt: new Date() } });

  // contributorCount tracks DISTINCT non-owner backers: contribute.ts increments it
  // only on a backer's FIRST non-refunded gift (isNewBacker), never for the owner.
  // Mirror that on the way down so repeat donors / owner self-gifts don't corrupt the
  // count: drop it only when this refund clears the donor's LAST non-refunded gift.
  // (The refundedAt above is already set, so this count excludes the current row.)
  const dropBacker =
    c.contributorId !== c.campaign.ownerId &&
    (await tx.contribution.count({ where: { campaignId: c.campaignId, contributorId: c.contributorId, refundedAt: null } })) === 0;
  await tx.campaign.update({
    where: { id: c.campaignId },
    data: {
      raisedGross: { decrement: new Decimal(c.gross.toString()) },
      raisedNet: { decrement: net },
      ...(dropBacker ? { contributorCount: { decrement: 1 } } : {}),
    },
  });
  // Reverse the contributor's gamification counters (mirrors the award in contribute.ts).
  await tx.user.update({
    where: { id: c.contributorId },
    data: {
      xp: { decrement: xpForContribution(c.net.toString()) },
      totalContributed: { decrement: net },
      contributionCount: { decrement: 1 },
    },
  });
  return { net, slug: c.campaign.slug, contributorId: c.contributorId };
}

/**
 * Refund every not-yet-refunded contribution of a campaign back to its donors'
 * wallets. Each refund runs in its own transaction, so a campaign whose escrow was
 * partially paid out still refunds what it can and skips the rest. Used to return a
 * suspended owner's campaign by making the donors whole instead of paying the owner.
 */
export async function refundCampaignContributions(
  campaignId: string,
  adminId: string,
): Promise<{ refunded: number; skipped: number; total: string }> {
  const rows = await prisma.contribution.findMany({
    where: { campaignId, refundedAt: null },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  let refunded = 0;
  let skipped = 0;
  let total = new Decimal(0);
  for (const r of rows) {
    try {
      const { net } = await prisma.$transaction((tx) => refundContributionInTx(tx, r.id, adminId));
      refunded++;
      total = total.plus(net);
    } catch (e) {
      // Escrow short (already paid out) or refunded by a concurrent click: skip it.
      if (e instanceof InsufficientFundsError || e instanceof RefundError) {
        skipped++;
        continue;
      }
      throw e;
    }
  }
  await audit({
    actorType: "ADMIN",
    actorId: adminId,
    action: "campaign.refund_all",
    targetType: "campaign",
    targetId: campaignId,
    data: { refunded, skipped, total: toMoneyString(total) },
  });
  return { refunded, skipped, total: toMoneyString(total) };
}
