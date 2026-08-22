import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dcapi } from "@/lib/dcapi/client";
import { env } from "@/lib/env";
import { BeneficiaryType, LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { SINGLETON, getCampaignAccountId, getSingletonId, postTransaction } from "@/lib/ledger";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { audit } from "@/lib/audit";
import { assertPaymentsLive, isPaymentsPaused } from "@/lib/site-settings";
import { RECONCILE_GRACE_MS } from "@/lib/withdrawals";

/**
 * Creator payout of a campaign's escrow to a Minecraft player. Mirrors the
 * player withdrawal flow (src/lib/withdrawals.ts): reserve the funds in one DB
 * transaction (CAMPAIGN -> EXTERNAL, which locks the escrow and rejects an
 * overdraft), then send the real Treasury transfer with a stable Idempotency-Key.
 */

export const MIN_PAYOUT = new Decimal("0.01");

export class PayoutError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PayoutError";
  }
}

export interface PayoutResult {
  id: string;
  status: WithdrawalStatus;
  amount: string;
  error?: string;
}

interface PayoutCampaign {
  beneficiaryType: BeneficiaryType;
  payoutUuid: string | null;
  payoutName: string | null;
  payoutAccountId: bigint | null;
  owner: { minecraftLink: { uuid: string; playerName: string; status: string } | null };
}

/** Where a campaign's funds go: a raw Treasury account (ACCOUNT beneficiary, e.g. a
 *  government department) or a player (the campaign's explicit target, else the
 *  owner's linked Minecraft account). Exactly one of toUuid / toAccountId is set. */
function resolvePayoutDestination(c: PayoutCampaign): { toUuid: string | null; toAccountId: bigint | null; toName: string | null } {
  if (c.beneficiaryType === "ACCOUNT") {
    if (c.payoutAccountId == null) throw new PayoutError("NO_DESTINATION", "This campaign has no payout account.");
    return { toUuid: null, toAccountId: c.payoutAccountId, toName: c.payoutName };
  }
  let toUuid = c.payoutUuid ?? null;
  let toName = c.payoutName ?? null;
  if (!toUuid) {
    const link = c.owner.minecraftLink;
    if (link && link.status === "ACTIVE") {
      toUuid = link.uuid;
      toName = link.playerName;
    }
  }
  if (!toUuid) throw new PayoutError("NO_DESTINATION", "No payout destination. Link your Minecraft account or set a beneficiary first.");
  return { toUuid, toAccountId: null, toName };
}

/** The withdrawable escrow balance of a campaign (its CAMPAIGN ledger account). */
export async function getCampaignEscrow(campaignId: string): Promise<Decimal> {
  const acct = await prisma.ledgerAccount.findUnique({
    where: { key: `CAMPAIGN:${campaignId}` },
    select: { balance: true },
  });
  return acct ? money(acct.balance.toString()) : new Decimal(0);
}

/** Reserve + send a campaign payout. Only the campaign owner may call this. */
export async function requestCampaignPayout(
  campaignId: string,
  requestedById: string,
  amountInput: string,
): Promise<PayoutResult> {
  await assertPaymentsLive();
  const amount = parsePositiveAmount(amountInput);
  if (!gte(amount, MIN_PAYOUT)) throw new PayoutError("MIN_AMOUNT", `Minimum payout is ${toMoneyString(MIN_PAYOUT)}.`);

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      id: true,
      ownerId: true,
      beneficiaryType: true,
      autoForward: true,
      payoutUuid: true,
      payoutName: true,
      payoutAccountId: true,
      owner: { select: { minecraftLink: { select: { uuid: true, playerName: true, status: true } } } },
    },
  });
  if (!campaign) throw new PayoutError("NOT_FOUND", "Campaign not found.");
  if (campaign.ownerId !== requestedById) {
    throw new PayoutError("FORBIDDEN", "Only the campaign owner can withdraw its funds.");
  }
  if (campaign.autoForward) {
    throw new PayoutError("AUTO_FORWARD", "This campaign forwards its donations to the recipient automatically, so there is nothing to pay out by hand.");
  }

  const dest = resolvePayoutDestination(campaign);

  const idempotencyKey = randomUUID();
  const payout = await prisma.$transaction(async (tx) => {
    const campaignAcct = await getCampaignAccountId(campaignId, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.PAYOUT,
        memo: `Campaign payout reserve (${campaignId})`,
        metadata: { campaignId, requestedById, idempotencyKey },
        postings: [
          { accountId: campaignAcct, amount: amount.negated() },
          { accountId: externalId, amount },
        ],
      },
      tx,
    );
    return tx.campaignPayout.create({
      data: {
        campaignId,
        requestedById,
        amount: toMoneyString(amount),
        toUuid: dest.toUuid,
        toAccountId: dest.toAccountId,
        toName: dest.toName,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });
  const toName = dest.toName;

  await audit({
    actorType: "USER",
    actorId: requestedById,
    action: "payout.reserved",
    targetType: "campaignPayout",
    targetId: payout.id,
    data: { amount: toMoneyString(amount), campaignId, to: toName },
  });
  return sendCampaignPayout(payout.id);
}

/**
 * Look for a SETTLED campaign payout on the firm account's Treasury ledger (memo
 * carries the id). Returns the txn if found, null if confirmed absent, throws if
 * the ledger cannot be read (caller keeps it reserved).
 */
async function findSettledCampaignPayoutTxn(
  id: string,
  amount: string,
  createdAt: Date,
): Promise<{ txnId: string } | null> {
  const firm = env.firmAccountId();
  const wantDebit = money(amount).negated().toFixed(2);
  const floorMs = createdAt.getTime() - 5 * 60 * 1000;
  for (let page = 1; page <= 12; page++) {
    const { data } = await dcapi.getTransactions(firm, page, 50);
    for (const it of data.items) {
      if ((it.memo ?? "").includes(id) && money(it.amount).toFixed(2) === wantDebit) {
        return { txnId: String(it.txnId) };
      }
    }
    const last = data.items.at(-1);
    if (!last || page >= data.totalPages || new Date(last.settledAt).getTime() < floorMs) break;
  }
  return null;
}

// The shared outbox engine, bound to campaign payouts (CAMPAIGN escrow -> a player
// OR a raw institutional account). Campaign payouts do not notify.
const campaignPayoutSender = createOutboxSender<Awaited<ReturnType<typeof prisma.campaignPayout.findUniqueOrThrow>>>({
  SENT: WithdrawalStatus.SENT,
  FAILED: WithdrawalStatus.FAILED,
  NEEDS_RECONCILE: WithdrawalStatus.NEEDS_RECONCILE,
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.campaignPayout.findUniqueOrThrow({ where: { id } }),
  idOf: (p) => p.id,
  amountOf: (p) => p.amount.toString(),
  statusOf: (p) => p.status,
  createdAtOf: (p) => p.createdAt,
  errorOf: (p) => p.error ?? undefined,
  isPaused: () => isPaymentsPaused(),
  treasurySend: async (p) => {
    const amountStr = toMoneyString(money(p.amount.toString()));
    const memo = `GnomeFundMe payout ${p.id}`;
    const fromAccountId = env.firmAccountId();
    if (p.toAccountId != null) {
      // Raw account-to-account: targets a specific institutional account.
      const { data } = await dcapi.transfer({ fromAccountId, toAccountId: Number(p.toAccountId), amount: amountStr, memo }, p.idempotencyKey);
      return String(data.txnId);
    }
    if (p.toUuid) {
      const { data } = await dcapi.transferToPlayer({ fromAccountId, toPlayerUuid: p.toUuid, amount: amountStr, memo }, p.idempotencyKey);
      return String(data.txnId);
    }
    // A destination-less payout is a deterministic failure -> the engine refunds.
    throw new PayoutError("NO_DESTINATION", "Payout has no destination.");
  },
  findSettled: (p) => findSettledCampaignPayoutTxn(p.id, p.amount.toString(), p.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.campaignPayout.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.SENT, dcapiTxnId: BigInt(txnId), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.campaignPayout.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.NEEDS_RECONCILE, error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundCampaignPayout(id, reason),
  onSent: async (p, txnId, viaReconcile) => {
    await audit({
      actorType: "SYSTEM",
      action: viaReconcile ? "payout.reconciled_sent" : "payout.sent",
      targetType: "campaignPayout",
      targetId: p.id,
      data: { txnId },
    });
  },
  onNeedsReconcile: async (p, err) => {
    await audit({ actorType: "SYSTEM", action: "payout.needs_reconcile", targetType: "campaignPayout", targetId: p.id, data: { code: err.code } });
  },
  onFailed: async () => {
    // Campaign payouts do not notify; refundCampaignPayout already audits.
  },
});

/** Send (or re-send) a reserved campaign payout via the Treasury API. Idempotent. */
export async function sendCampaignPayout(id: string): Promise<PayoutResult> {
  const r = await campaignPayoutSender.send(id);
  return { id: r.id, status: r.status as WithdrawalStatus, amount: r.amount, error: r.error };
}

/** Reverse a reserved payout back into the campaign escrow and mark it FAILED. */
async function refundCampaignPayout(id: string, reason: string): Promise<void> {
  const refunded = await prisma.$transaction(async (tx) => {
    // Lock the row FIRST so two concurrent refunds serialize; the second reads
    // FAILED and no-ops instead of posting a duplicate reversal.
    await tx.$queryRaw`SELECT id FROM "CampaignPayout" WHERE id = ${id} FOR UPDATE`;
    const p = await tx.campaignPayout.findUniqueOrThrow({ where: { id } });
    if (p.status === WithdrawalStatus.SENT || p.status === WithdrawalStatus.FAILED) return false;
    const campaignAcct = await getCampaignAccountId(p.campaignId, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: `Campaign payout refund ${p.id}: ${reason}`,
        metadata: { campaignPayoutId: p.id, reason },
        postings: [
          { accountId: externalId, amount: money(p.amount.toString()).negated() },
          { accountId: campaignAcct, amount: money(p.amount.toString()) },
        ],
      },
      tx,
    );
    await tx.campaignPayout.update({ where: { id: p.id }, data: { status: WithdrawalStatus.FAILED, error: reason } });
    return true;
  });
  if (refunded) {
    await audit({ actorType: "SYSTEM", action: "payout.refunded", targetType: "campaignPayout", targetId: id, data: { reason } });
  }
}

/**
 * System-initiated auto-forward of a campaign's escrow to its ACCOUNT beneficiary
 * (e.g. a government department). The worker calls this each cycle for campaigns
 * with autoForward on: it reserves the full current escrow and sends it, so a
 * donation reaches the destination within a cycle and little is held custodially.
 * On a deterministic rejection it turns autoForward OFF so a bad destination can
 * never loop; an admin re-enables it after investigating.
 */
export async function forwardCampaignEscrow(campaignId: string): Promise<PayoutResult | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      id: true,
      ownerId: true,
      status: true,
      autoForward: true,
      beneficiaryType: true,
      payoutUuid: true,
      payoutName: true,
      payoutAccountId: true,
      owner: { select: { minecraftLink: { select: { uuid: true, playerName: true, status: true } } } },
    },
  });
  if (!campaign || campaign.status !== "ACTIVE" || !campaign.autoForward) return null;

  // Resolve the destination up front. A broken destination (e.g. the owner's Minecraft link was
  // revoked and no explicit beneficiary is set) DISABLES auto-forward for THIS campaign - its
  // escrow then waits, drainable via a manual payout / admin escheat once fixed - instead of
  // throwing up into autoForwardCampaigns and starving every other campaign that cycle.
  let dest: { toUuid: string | null; toAccountId: bigint | null; toName: string | null };
  try {
    dest = resolvePayoutDestination(campaign);
  } catch (err) {
    if (err instanceof PayoutError) {
      await prisma.campaign.update({ where: { id: campaignId }, data: { autoForward: false } });
      await audit({ actorType: "SYSTEM", action: "campaign.autoforward_disabled", targetType: "campaign", targetId: campaignId, data: { reason: err.message } });
      return null;
    }
    throw err;
  }

  // A payout is already in flight for this campaign: let retryStuckPayouts finish it.
  // Any newly arrived escrow forwards on a later cycle once that one resolves.
  const inflight = await prisma.campaignPayout.findFirst({
    where: { campaignId, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
  });
  if (inflight) return null;
  if (await isPaymentsPaused()) return null;

  const idempotencyKey = randomUUID();
  const payout = await prisma.$transaction(async (tx) => {
    // Read the escrow balance INSIDE the reserve tx (locked) so a concurrent refund/escheat can
    // never make this reserve overdraw the escrow.
    const acct = await tx.ledgerAccount.findUnique({ where: { key: `CAMPAIGN:${campaignId}` }, select: { id: true, balance: true } });
    const escrow = acct ? money(acct.balance.toString()) : new Decimal(0);
    if (!gte(escrow, MIN_PAYOUT)) return null;
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.PAYOUT,
        memo: `Auto-forward reserve (${campaignId})`,
        metadata: { campaignId, autoForward: true, idempotencyKey },
        postings: [
          { accountId: acct!.id, amount: escrow.negated() },
          { accountId: externalId, amount: escrow },
        ],
      },
      tx,
    );
    return tx.campaignPayout.create({
      data: {
        campaignId,
        requestedById: campaign.ownerId,
        amount: toMoneyString(escrow),
        toUuid: dest.toUuid,
        toAccountId: dest.toAccountId,
        toName: dest.toName,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });
  if (!payout) return null; // escrow drained between the read above and the reserve

  await audit({ actorType: "SYSTEM", action: "payout.auto_forward", targetType: "campaignPayout", targetId: payout.id, data: { campaignId, amount: payout.amount.toString(), to: dest.toName } });

  const result = await sendCampaignPayout(payout.id);
  if (result.status === WithdrawalStatus.FAILED) {
    await prisma.campaign.update({ where: { id: campaignId }, data: { autoForward: false } });
    await audit({ actorType: "SYSTEM", action: "campaign.autoforward_disabled", targetType: "campaign", targetId: campaignId, data: { reason: result.error } });
  }
  return result;
}

/**
 * Forward escrow for every ACTIVE auto-forward campaign that holds funds (worker each cycle).
 * Targets CAMPAIGN ledger accounts with a non-zero balance directly (biggest first) and bounds
 * the per-cycle fan-out, so the near-immediate forward keeps the taxable escrow near zero without
 * spiking the Treasury send rate. forwardCampaignEscrow re-checks ACTIVE + autoForward per campaign.
 */
export async function autoForwardCampaigns(): Promise<number> {
  const accts = await prisma.ledgerAccount.findMany({
    where: { type: "CAMPAIGN", balance: { gte: MIN_PAYOUT.toString() } },
    select: { key: true },
    orderBy: { balance: "desc" },
    take: 25,
  });
  let forwarded = 0;
  for (const a of accts) {
    const campaignId = a.key?.startsWith("CAMPAIGN:") ? a.key.slice("CAMPAIGN:".length) : null;
    if (!campaignId) continue;
    try {
      const r = await forwardCampaignEscrow(campaignId);
      if (r && r.status === WithdrawalStatus.SENT) forwarded++;
      // The Treasury is erroring or rate-limiting (the send went to NEEDS_RECONCILE).
      // Stop forwarding the rest this cycle so we don't hammer it; the worker's
      // retry pass (and the next sweep) picks up the remaining campaigns.
      else if (r && r.status === WithdrawalStatus.NEEDS_RECONCILE) break;
    } catch (err) {
      console.error("[auto-forward] campaign", campaignId, err);
      break;
    }
  }
  return forwarded;
}

/**
 * Admin-forced return of a campaign's FULL escrow to its owner's linked Minecraft
 * account. Used to disgorge a suspended owner's held funds. Bypasses the owner-only
 * and auto-forward guards of requestCampaignPayout and forces the destination to the
 * owner (ignoring the campaign's normal beneficiary), but reuses the same
 * reserve + send + reconcile machinery. Returns `nothingToReturn` when escrow is empty.
 */
export async function adminPayoutEscrowToOwner(
  campaignId: string,
  adminId: string,
): Promise<PayoutResult & { nothingToReturn?: boolean }> {
  await assertPaymentsLive();
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, ownerId: true, owner: { select: { minecraftLink: { select: { uuid: true, playerName: true, status: true } } } } },
  });
  if (!campaign) throw new PayoutError("NOT_FOUND", "Campaign not found.");
  const link = campaign.owner.minecraftLink;
  if (!link || link.status !== "ACTIVE") {
    throw new PayoutError("NO_DESTINATION", "The owner has no linked Minecraft account to receive funds.");
  }

  const idempotencyKey = randomUUID();
  const payout = await prisma.$transaction(async (tx) => {
    // Read the escrow balance under the same transaction that reserves it.
    const acct = await tx.ledgerAccount.findUnique({ where: { key: `CAMPAIGN:${campaignId}` }, select: { id: true, balance: true } });
    const escrow = acct ? money(acct.balance.toString()) : new Decimal(0);
    if (!gte(escrow, MIN_PAYOUT)) return null;
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.PAYOUT,
        memo: `Admin return of escrow to owner (${campaignId})`,
        metadata: { campaignId, ownerId: campaign.ownerId, adminId, idempotencyKey, adminForced: true },
        postings: [
          { accountId: acct!.id, amount: escrow.negated() },
          { accountId: externalId, amount: escrow },
        ],
      },
      tx,
    );
    return tx.campaignPayout.create({
      data: {
        campaignId,
        requestedById: campaign.ownerId,
        amount: toMoneyString(escrow),
        toUuid: link.uuid,
        toName: link.playerName,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });

  if (!payout) return { id: "", status: WithdrawalStatus.SENT, amount: "0.00", nothingToReturn: true };

  await audit({
    actorType: "ADMIN",
    actorId: adminId,
    action: "payout.admin_returned",
    targetType: "campaignPayout",
    targetId: payout.id,
    data: { campaignId, amount: payout.amount.toString(), to: link.playerName },
  });
  return sendCampaignPayout(payout.id);
}

/** Re-attempt any reserved-but-unsent payouts (worker/admin can call). */
export async function retryStuckPayouts(): Promise<number> {
  const stuck = await prisma.campaignPayout.findMany({
    where: { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
    take: 25,
  });
  await campaignPayoutSender.retryStuck(stuck.map((p) => p.id));
  return stuck.length;
}
