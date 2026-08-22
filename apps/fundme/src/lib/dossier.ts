import "@/lib/server-guard";
import { prisma } from "@/lib/db";

/**
 * Full per-subject evidence dossiers for audits / legal investigations. Unlike
 * the operator summaries in reports.ts (which cap at 20 rows for display), these
 * pull the COMPLETE history for one user or campaign: every ledger posting on the
 * subject's account, every contribution / withdrawal / payout, and every audit
 * entry naming the subject (as actor or target). Returned as JSON-safe objects.
 *
 * Caveat: a deleted user/campaign takes its Contribution/Withdrawal/CampaignUpdate
 * rows with it (FK cascade), so a dossier for a deleted subject is reconstructable
 * only from AuditLog + ProcessedPosting + the self-contained FirmPayout table. The
 * routes flag when the subject no longer exists.
 */

function auditRows(rows: { id: string; actorType: string; actorId: string | null; action: string; targetType: string | null; targetId: string | null; data: unknown; createdAt: Date }[]) {
  return rows.map((a) => ({
    id: a.id,
    at: a.createdAt.toISOString(),
    actorType: a.actorType,
    actorId: a.actorId,
    action: a.action,
    targetType: a.targetType,
    targetId: a.targetId,
    data: a.data ?? null,
  }));
}

export async function getPlayerDossier(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { minecraftLink: true, ledgerAccount: true },
  });
  if (!user) return null;

  const acctId = user.ledgerAccount?.id;
  const [postings, contributions, withdrawals, firmPayouts, campaigns, audits] = await Promise.all([
    acctId
      ? prisma.ledgerPosting.findMany({ where: { accountId: acctId }, include: { txn: { select: { type: true, memo: true } } }, orderBy: { seq: "asc" } })
      : Promise.resolve([]),
    prisma.contribution.findMany({ where: { contributorId: userId }, include: { campaign: { select: { title: true, slug: true } } }, orderBy: { createdAt: "asc" } }),
    prisma.withdrawal.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.firmPayout.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.campaign.findMany({ where: { ownerId: userId }, orderBy: { createdAt: "asc" }, select: { id: true, slug: true, title: true, status: true, raisedGross: true, raisedNet: true } }),
    prisma.auditLog.findMany({ where: { OR: [{ actorId: userId }, { targetId: userId }] }, orderBy: { createdAt: "asc" }, take: 5000 }),
  ]);

  return {
    generated: "on-demand",
    subject: {
      type: "user",
      id: user.id,
      name: user.name,
      discordId: user.discordId,
      role: user.role,
      createdAt: user.createdAt.toISOString(),
      suspendedAt: user.suspendedAt?.toISOString() ?? null,
      suspendedReason: user.suspendedReason,
      minecraft: user.minecraftLink
        ? { uuid: user.minecraftLink.uuid, playerName: user.minecraftLink.playerName, status: user.minecraftLink.status, linkedAt: user.minecraftLink.linkedAt.toISOString() }
        : null,
      walletBalance: user.ledgerAccount ? user.ledgerAccount.balance.toString() : "0.00",
    },
    ledgerPostings: postings.map((p) => ({
      at: p.createdAt.toISOString(),
      seq: p.seq.toString(),
      txnId: p.txnId,
      txnType: p.txn.type,
      memo: p.txn.memo,
      amount: p.amount.toString(),
      balanceAfter: p.balanceAfter.toString(),
    })),
    contributions: contributions.map((c) => ({
      id: c.id,
      at: c.createdAt.toISOString(),
      campaign: c.campaign.title,
      slug: c.campaign.slug,
      gross: c.gross.toString(),
      net: c.net.toString(),
      anonymous: c.anonymous,
      refundedAt: c.refundedAt?.toISOString() ?? null,
    })),
    withdrawals: withdrawals.map((w) => ({ id: w.id, at: w.createdAt.toISOString(), amount: w.amount.toString(), status: w.status, toUuid: w.toUuid, dcapiTxnId: w.dcapiTxnId?.toString() ?? null })),
    firmPayouts: firmPayouts.map((p) => ({ id: p.id, at: p.createdAt.toISOString(), amount: p.amount.toString(), status: p.status, toFirm: p.toFirm, dcapiTxnId: p.dcapiTxnId?.toString() ?? null })),
    campaigns: campaigns.map((c) => ({ id: c.id, slug: c.slug, title: c.title, status: c.status, raisedGross: c.raisedGross.toString(), raisedNet: c.raisedNet.toString() })),
    auditTrail: auditRows(audits),
  };
}

export async function getCampaignDossier(campaignId: string) {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: { owner: { include: { minecraftLink: true } } },
  });
  if (!campaign) return null;

  const escrowAcct = await prisma.ledgerAccount.findUnique({ where: { key: `CAMPAIGN:${campaignId}` }, select: { id: true, balance: true } });
  const [postings, contributions, payouts, updates, audits] = await Promise.all([
    escrowAcct
      ? prisma.ledgerPosting.findMany({ where: { accountId: escrowAcct.id }, include: { txn: { select: { type: true, memo: true } } }, orderBy: { seq: "asc" } })
      : Promise.resolve([]),
    prisma.contribution.findMany({ where: { campaignId }, include: { contributor: { include: { minecraftLink: true } } }, orderBy: { createdAt: "asc" } }),
    prisma.campaignPayout.findMany({ where: { campaignId }, orderBy: { createdAt: "asc" } }),
    prisma.campaignUpdate.findMany({ where: { campaignId }, orderBy: { createdAt: "asc" }, select: { id: true, title: true, createdAt: true } }),
    prisma.auditLog.findMany({ where: { targetId: campaignId }, orderBy: { createdAt: "asc" }, take: 5000 }),
  ]);

  return {
    generated: "on-demand",
    subject: {
      type: "campaign",
      id: campaign.id,
      slug: campaign.slug,
      title: campaign.title,
      status: campaign.status,
      category: campaign.category,
      createdAt: campaign.createdAt.toISOString(),
      owner: { id: campaign.owner.id, name: campaign.owner.minecraftLink?.playerName ?? campaign.owner.name, uuid: campaign.owner.minecraftLink?.uuid ?? null },
      raisedGross: campaign.raisedGross.toString(),
      raisedNet: campaign.raisedNet.toString(),
      escrowBalance: escrowAcct ? escrowAcct.balance.toString() : "0.00",
    },
    ledgerPostings: postings.map((p) => ({
      at: p.createdAt.toISOString(),
      seq: p.seq.toString(),
      txnId: p.txnId,
      txnType: p.txn.type,
      memo: p.txn.memo,
      amount: p.amount.toString(),
      balanceAfter: p.balanceAfter.toString(),
    })),
    contributions: contributions.map((c) => ({
      id: c.id,
      at: c.createdAt.toISOString(),
      contributor: c.anonymous ? "(anonymous)" : c.contributor.minecraftLink?.playerName ?? c.contributor.name,
      contributorId: c.contributorId,
      uuid: c.anonymous ? null : c.contributor.minecraftLink?.uuid ?? null,
      gross: c.gross.toString(),
      net: c.net.toString(),
      refundedAt: c.refundedAt?.toISOString() ?? null,
    })),
    payouts: payouts.map((p) => ({ id: p.id, at: p.createdAt.toISOString(), amount: p.amount.toString(), status: p.status, toName: p.toName, toUuid: p.toUuid, dcapiTxnId: p.dcapiTxnId?.toString() ?? null })),
    updates: updates.map((u) => ({ id: u.id, at: u.createdAt.toISOString(), title: u.title })),
    auditTrail: auditRows(audits),
  };
}
