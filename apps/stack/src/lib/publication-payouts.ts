import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dcapi } from "@/lib/dcapi/client";
import { env } from "@/lib/env";
import { LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { SINGLETON, getPublicationAccountId, getPublicationMemberAccountId, getSingletonId, postTransaction } from "@/lib/ledger";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { assertPaymentsLive, isPaymentsPaused } from "@/lib/site-settings";
import { RECONCILE_GRACE_MS } from "@/lib/withdrawals";

/**
 * Creator payout of a publication's escrow earnings to the owner's Minecraft
 * account. Mirrors the player withdrawal flow: reserve the funds in one DB
 * transaction (PUBLICATION -> EXTERNAL, which locks the escrow and rejects an
 * overdraft), then send via the shared @gnomecorp/payments-core outbox engine.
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

/** Reserve + send a publication payout. Only the publication owner may call this. */
export async function requestPublicationPayout(
  publicationId: string,
  requestedById: string,
  amountInput: string,
): Promise<PayoutResult> {
  await assertPaymentsLive();
  const amount = parsePositiveAmount(amountInput);
  if (!gte(amount, MIN_PAYOUT)) throw new PayoutError("MIN_AMOUNT", `Minimum payout is ${toMoneyString(MIN_PAYOUT)}.`);

  const publication = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: { id: true, ownerId: true },
  });
  if (!publication) throw new PayoutError("NOT_FOUND", "Publication not found.");

  // The requester withdraws their OWN escrow: the founder from the base account, a
  // member (any status; a removed member can still drain an accrued balance) from
  // their share account. Site admins are not revenue participants.
  const isFounder = publication.ownerId === requestedById;
  if (!isFounder) {
    const member = await prisma.publicationMember.findUnique({
      where: { publicationId_userId: { publicationId, userId: requestedById } },
      select: { id: true },
    });
    if (!member) throw new PayoutError("FORBIDDEN", "You don't have earnings on this publication to withdraw.");
  }

  // Pay out to the requester's OWN linked Minecraft account.
  const requester = await prisma.user.findUnique({
    where: { id: requestedById },
    select: { minecraftLink: { select: { uuid: true, playerName: true, status: true } } },
  });
  const link = requester?.minecraftLink;
  if (!link || link.status !== "ACTIVE") {
    throw new PayoutError("NO_DESTINATION", "Link your Minecraft account before withdrawing earnings.");
  }
  const destUuid = link.uuid;
  const destName = link.playerName;

  const idempotencyKey = randomUUID();
  const payout = await prisma.$transaction(async (tx) => {
    const sourceAcct = isFounder
      ? await getPublicationAccountId(publicationId, tx)
      : await getPublicationMemberAccountId(publicationId, requestedById, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.PAYOUT,
        memo: `Publication payout reserve (${publicationId})`,
        metadata: { publicationId, requestedById, idempotencyKey },
        postings: [
          { accountId: sourceAcct, amount: amount.negated() },
          { accountId: externalId, amount },
        ],
      },
      tx,
    );
    return tx.publicationPayout.create({
      data: {
        publicationId,
        requestedById,
        amount: toMoneyString(amount),
        toUuid: destUuid,
        toName: destName,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });

  await audit({
    actorType: "USER",
    actorId: requestedById,
    action: "publication_payout.reserved",
    targetType: "publicationPayout",
    targetId: payout.id,
    data: { amount: toMoneyString(amount), publicationId, to: destName },
  });
  return sendPublicationPayout(payout.id);
}

/**
 * Look for a SETTLED publication payout on the firm account's Treasury ledger (memo
 * carries the id). Returns the txn if found, null if confirmed absent, throws if
 * the ledger cannot be read (caller keeps it reserved).
 */
async function findSettledPublicationPayoutTxn(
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

/** Reverse a reserved payout back into the publication escrow and mark it FAILED. */
async function refundPublicationPayout(id: string, reason: string): Promise<void> {
  const refunded = await prisma.$transaction(async (tx) => {
    // Lock the row FIRST so two concurrent refunds serialize; the second reads
    // FAILED and no-ops instead of posting a duplicate reversal.
    await tx.$queryRaw`SELECT id FROM "PublicationPayout" WHERE id = ${id} FOR UPDATE`;
    const p = await tx.publicationPayout.findUniqueOrThrow({ where: { id } });
    if (p.status === WithdrawalStatus.SENT || p.status === WithdrawalStatus.FAILED) return false;
    const pub = await tx.publication.findUniqueOrThrow({ where: { id: p.publicationId }, select: { ownerId: true } });
    // Refund to the ORIGINAL source: the founder's base account or the member's share account.
    const sourceAcct =
      p.requestedById === pub.ownerId
        ? await getPublicationAccountId(p.publicationId, tx)
        : await getPublicationMemberAccountId(p.publicationId, p.requestedById, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: `Publication payout refund ${p.id}: ${reason}`,
        metadata: { publicationPayoutId: p.id, reason },
        postings: [
          { accountId: externalId, amount: money(p.amount.toString()).negated() },
          { accountId: sourceAcct, amount: money(p.amount.toString()) },
        ],
      },
      tx,
    );
    await tx.publicationPayout.update({ where: { id: p.id }, data: { status: WithdrawalStatus.FAILED, error: reason } });
    return true;
  });
  if (refunded) {
    await audit({ actorType: "SYSTEM", action: "publication_payout.refunded", targetType: "publicationPayout", targetId: id, data: { reason } });
  }
}

// The shared outbox engine, bound to publication payouts (PUBLICATION escrow -> creator).
const publicationPayoutSender = createOutboxSender<Awaited<ReturnType<typeof prisma.publicationPayout.findUniqueOrThrow>>>({
  SENT: WithdrawalStatus.SENT,
  FAILED: WithdrawalStatus.FAILED,
  NEEDS_RECONCILE: WithdrawalStatus.NEEDS_RECONCILE,
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.publicationPayout.findUniqueOrThrow({ where: { id } }),
  idOf: (p) => p.id,
  amountOf: (p) => p.amount.toString(),
  statusOf: (p) => p.status,
  createdAtOf: (p) => p.createdAt,
  errorOf: (p) => p.error ?? undefined,
  isPaused: () => isPaymentsPaused(),
  treasurySend: async (p) => {
    const { data } = await dcapi.transferToPlayer(
      {
        fromAccountId: env.firmAccountId(),
        toPlayerUuid: p.toUuid,
        amount: toMoneyString(money(p.amount.toString())),
        memo: `GnomeStack payout ${p.id}`,
      },
      p.idempotencyKey,
    );
    return String(data.txnId);
  },
  findSettled: (p) => findSettledPublicationPayoutTxn(p.id, p.amount.toString(), p.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.publicationPayout.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.SENT, dcapiTxnId: BigInt(txnId), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.publicationPayout.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.NEEDS_RECONCILE, error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundPublicationPayout(id, reason),
  onSent: async (p, txnId, viaReconcile) => {
    await audit({
      actorType: "SYSTEM",
      action: viaReconcile ? "publication_payout.reconciled_sent" : "publication_payout.sent",
      targetType: "publicationPayout",
      targetId: p.id,
      data: { txnId },
    });
    await notify(p.requestedById, {
      type: "PAYOUT_SENT",
      title: `Payout sent: $${toMoneyString(money(p.amount.toString()))}`,
      body: `Paid to ${p.toName ?? "your Minecraft account"} in game.`,
      href: "/dashboard",
    });
  },
  onNeedsReconcile: async (p, err) => {
    await audit({ actorType: "SYSTEM", action: "publication_payout.needs_reconcile", targetType: "publicationPayout", targetId: p.id, data: { code: err.code } });
  },
  onFailed: async (final, _reason, kind) => {
    await notify(final.requestedById, {
      type: "PAYOUT_SENT",
      title: `Payout failed: $${toMoneyString(money(final.amount.toString()))} returned`,
      body: kind === "unsettled"
        ? "The Treasury did not complete it. The funds are back in your escrow."
        : "The Treasury rejected it. The funds are back in your escrow.",
      href: "/dashboard",
    });
  },
});

/** Send (or re-send) a reserved publication payout via the Treasury API. Idempotent. */
export async function sendPublicationPayout(id: string): Promise<PayoutResult> {
  const r = await publicationPayoutSender.send(id);
  return { id: r.id, status: r.status as WithdrawalStatus, amount: r.amount, error: r.error };
}

/** Re-attempt any reserved-but-unsent payouts (worker/admin can call). */
export async function retryStuckPayouts(): Promise<number> {
  const stuck = await prisma.publicationPayout.findMany({
    where: { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
    take: 25,
  });
  await publicationPayoutSender.retryStuck(stuck.map((p) => p.id));
  return stuck.length;
}

/**
 * System forward of one publication escrow account's full balance to its rightful recipient's
 * linked Minecraft account: the base account `PUBLICATION:<pubId>` pays the founder, a member share
 * account `PUBLICATION:<pubId>:<userId>` pays that member. Near pass-through so little sits in
 * escrow (which shrinks the weekly balance tax). A recipient with no ACTIVE link is skipped and
 * audited (their escrow waits, drainable via a manual payout once linked). The balance is read
 * INSIDE the reserve tx so it can never overdraw; the reserve zeroes the account, so a reserved
 * account is naturally not re-selected next cycle.
 */
export async function forwardPublicationEscrow(accountKey: string): Promise<PayoutResult | null> {
  if (await isPaymentsPaused()) return null;
  const parts = accountKey.split(":");
  if (parts[0] !== "PUBLICATION" || parts.length < 2 || parts.length > 3) return null;
  const publicationId = parts[1];
  const memberUserId = parts.length === 3 ? parts[2] : null;

  const publication = await prisma.publication.findUnique({ where: { id: publicationId }, select: { ownerId: true } });
  if (!publication) return null;
  const recipientId = memberUserId ?? publication.ownerId;

  const recipient = await prisma.user.findUnique({
    where: { id: recipientId },
    select: { minecraftLink: { select: { uuid: true, playerName: true, status: true } } },
  });
  const link = recipient?.minecraftLink;
  if (!link || link.status !== "ACTIVE") {
    await audit({ actorType: "SYSTEM", action: "publication_payout.skipped_no_link", targetType: "publication", targetId: publicationId, data: { recipientId } });
    return null;
  }

  const idempotencyKey = randomUUID();
  const payout = await prisma.$transaction(async (tx) => {
    const acct = await tx.ledgerAccount.findUnique({ where: { key: accountKey }, select: { id: true, balance: true } });
    const escrow = acct ? money(acct.balance.toString()) : new Decimal(0);
    if (!gte(escrow, MIN_PAYOUT)) return null;
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.PAYOUT,
        memo: `Publication auto-forward reserve (${accountKey})`,
        metadata: { publicationId, recipientId, memberUserId, autoForward: true, idempotencyKey },
        postings: [
          { accountId: acct!.id, amount: escrow.negated() },
          { accountId: externalId, amount: escrow },
        ],
      },
      tx,
    );
    return tx.publicationPayout.create({
      data: {
        publicationId,
        requestedById: recipientId,
        amount: toMoneyString(escrow),
        toUuid: link.uuid,
        toName: link.playerName,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });
  if (!payout) return null;

  await audit({ actorType: "SYSTEM", action: "publication_payout.auto_forward", targetType: "publicationPayout", targetId: payout.id, data: { publicationId, recipientId, amount: payout.amount.toString(), to: link.playerName } });
  return sendPublicationPayout(payout.id);
}

/** Forward every non-zero publication escrow account to its recipient (worker each cycle). Bounded
 *  per cycle; targets escrow accounts with a balance directly (biggest first). */
export async function autoForwardPublicationEscrows(take = 25): Promise<number> {
  const accts = await prisma.ledgerAccount.findMany({
    where: { type: "PUBLICATION", balance: { gte: MIN_PAYOUT.toString() } },
    select: { key: true },
    orderBy: { balance: "desc" },
    take,
  });
  let forwarded = 0;
  for (const a of accts) {
    if (!a.key) continue;
    try {
      const r = await forwardPublicationEscrow(a.key);
      if (r && r.status === WithdrawalStatus.SENT) forwarded++;
      else if (r && r.status === WithdrawalStatus.NEEDS_RECONCILE) break;
    } catch (err) {
      console.error("[publication-forward]", a.key, err);
      break;
    }
  }
  return forwarded;
}
