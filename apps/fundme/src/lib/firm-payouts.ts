import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dcapi } from "@/lib/dcapi/client";
import { env } from "@/lib/env";
import { LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { SINGLETON, getSingletonId, getUserAccountId, postTransaction } from "@/lib/ledger";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { audit } from "@/lib/audit";
import { assertPaymentsLive, isPaymentsPaused } from "@/lib/site-settings";
import { RECONCILE_GRACE_MS } from "@/lib/withdrawals";

export const MIN_FIRM_PAYOUT = new Decimal("0.01");
export const FIRM_PAYOUT_COOLDOWN_MS = 30 * 1000; // basic anti-spam

/**
 * Memo tag applied to the firm-to-firm settlement leg of a CROSS-SITE transfer so
 * the DESTINATION site's deposit-ingest can recognise it and NOT credit the user a
 * second time (the user is credited by creditUserBalance on the destination). The
 * settlement leg is the only firm payout whose idempotency key ends in `-out` (the
 * GnomePay orchestrator sets `<opKey>-out`); a random UUID can never end that way,
 * so the key is a reliable, retry-stable signal. Kept in sync with the ingest.
 */
export const ESTATE_SETTLEMENT_TAG = "[estate-settlement]";
export const isEstateSettlementKey = (key: string): boolean => key.endsWith("-out");

export class FirmPayoutError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "FirmPayoutError";
  }
}

export interface FirmPayoutResult {
  id: string;
  status: WithdrawalStatus;
  amount: string;
  toFirm: string;
  error?: string;
}

/**
 * Existence check for a firm by name WITHOUT moving money (the to-firm 0-amount
 * oracle). Used by the UI to validate the typed firm before the user confirms.
 * Returns false for blank input; rethrows transport errors so the caller can
 * tell "does not exist" apart from "could not check right now".
 */
export async function firmExists(firmNameInput: string): Promise<boolean> {
  const firmName = firmNameInput.trim();
  if (!firmName) return false;
  return dcapi.firmExists(firmName);
}

/**
 * Request a payout of the user's OWN wallet balance to any firm by name.
 *
 * Guardrails (all enforced here, surfaced in the UI):
 *  1. The firm must resolve via the existence oracle before we reserve anything.
 *  2. We cannot prove who OWNS the firm - the UI states this; we only confirm
 *     the name resolves.
 *  3. The caller must explicitly acknowledge the payout is final + unrefundable.
 *
 * Reserves the funds in one DB transaction (USER -> EXTERNAL, which locks the
 * balance and rejects overdrafts), then sends the real to-firm transfer with a
 * stable Idempotency-Key. Identical money-safety to a wallet withdrawal.
 */
export interface FirmPayoutOpts {
  idempotencyKey?: string;
  skipCooldown?: boolean;
}

export async function requestFirmPayout(
  userId: string,
  firmNameInput: string,
  amountInput: string,
  ackIrreversible: boolean,
  opts: FirmPayoutOpts = {},
): Promise<FirmPayoutResult> {
  await assertPaymentsLive();
  if (!ackIrreversible) {
    throw new FirmPayoutError(
      "NOT_ACKNOWLEDGED",
      "You must confirm you understand firm payouts are final and cannot be refunded.",
    );
  }

  const firmName = firmNameInput.trim();
  if (!firmName) {
    throw new FirmPayoutError("NO_FIRM", "Enter the exact firm name to pay.");
  }

  const amount = parsePositiveAmount(amountInput);
  if (!gte(amount, MIN_FIRM_PAYOUT)) {
    throw new FirmPayoutError("MIN_AMOUNT", `Minimum payout is ${toMoneyString(MIN_FIRM_PAYOUT)}.`);
  }

  // Idempotent replay: if this exact op was already reserved, just (re-)send it.
  if (opts.idempotencyKey) {
    const existing = await prisma.firmPayout.findUnique({ where: { idempotencyKey: opts.idempotencyKey } });
    if (existing) return sendFirmPayout(existing.id);
  }

  if (!opts.skipCooldown) {
    const recent = await prisma.firmPayout.findFirst({
      where: { userId, createdAt: { gt: new Date(Date.now() - FIRM_PAYOUT_COOLDOWN_MS) } },
      orderBy: { createdAt: "desc" },
    });
    if (recent) {
      throw new FirmPayoutError("COOLDOWN", "Please wait a moment before sending another payout.");
    }
  }

  // Guardrail 1: confirm the firm resolves before reserving anything.
  let exists: boolean;
  try {
    exists = await dcapi.firmExists(firmName);
  } catch {
    throw new FirmPayoutError(
      "ORACLE_UNAVAILABLE",
      "Could not verify that firm right now. Please try again in a moment.",
    );
  }
  if (!exists) {
    throw new FirmPayoutError("FIRM_NOT_FOUND", `No firm named "${firmName}" exists. Check the exact spelling.`);
  }

  const idempotencyKey = opts.idempotencyKey ?? randomUUID();

  // Reserve atomically. InsufficientFundsError bubbles up if the balance is short.
  const payout = await prisma.$transaction(async (tx) => {
    const userAcct = await getUserAccountId(userId, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.WITHDRAWAL,
        memo: `Firm payout reserve for ${userId} -> ${firmName}`,
        metadata: { userId, idempotencyKey, toFirm: firmName },
        postings: [
          { accountId: userAcct, amount: amount.negated() },
          { accountId: externalId, amount },
        ],
      },
      tx,
    );
    return tx.firmPayout.create({
      data: {
        userId,
        amount: toMoneyString(amount),
        toFirm: firmName,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });

  await audit({
    actorType: "USER",
    actorId: userId,
    action: "firm_payout.reserved",
    targetType: "firmPayout",
    targetId: payout.id,
    data: { amount: toMoneyString(amount), toFirm: firmName },
  });

  return sendFirmPayout(payout.id);
}

/**
 * Look for a SETTLED to-firm payout for this record on the firm account's Treasury
 * ledger (memo carries the payout id; replays reuse the same body). Scans newest
 * first, stopping once past the reserve time. Returns the txn if found, null if
 * confirmed absent. Throws if the ledger cannot be read (caller keeps it reserved).
 */
async function findSettledFirmPayoutTxn(
  payoutId: string,
  amount: string,
  createdAt: Date,
): Promise<{ txnId: string } | null> {
  const firm = env.firmAccountId();
  const wantDebit = money(amount).negated().toFixed(2); // firm account is debited on a payout
  const floorMs = createdAt.getTime() - 5 * 60 * 1000;
  for (let page = 1; page <= 12; page++) {
    const { data } = await dcapi.getTransactions(firm, page, 50);
    for (const it of data.items) {
      if ((it.memo ?? "").includes(payoutId) && money(it.amount).toFixed(2) === wantDebit) {
        return { txnId: String(it.txnId) };
      }
    }
    const last = data.items.at(-1);
    if (!last || page >= data.totalPages || new Date(last.settledAt).getTime() < floorMs) break;
  }
  return null;
}

// --- Send/reconcile/refund state machine, from the shared @gnomecorp/payments-core
// outbox engine. The reserve, ledger scan, and refund stay app-side. Firm payouts
// audit but do not notify. The cross-site settlement leg (idempotency key ends `-out`)
// carries the [estate-settlement] memo tag so the destination ingest skips it.
const firmPayoutSender = createOutboxSender<Awaited<ReturnType<typeof prisma.firmPayout.findUniqueOrThrow>>>({
  SENT: WithdrawalStatus.SENT,
  FAILED: WithdrawalStatus.FAILED,
  NEEDS_RECONCILE: WithdrawalStatus.NEEDS_RECONCILE,
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.firmPayout.findUniqueOrThrow({ where: { id } }),
  idOf: (p) => p.id,
  amountOf: (p) => p.amount.toString(),
  statusOf: (p) => p.status,
  createdAtOf: (p) => p.createdAt,
  errorOf: (p) => p.error ?? undefined,
  isPaused: () => isPaymentsPaused(),
  treasurySend: async (p) => {
    const { data } = await dcapi.transferToFirm(
      {
        fromAccountId: env.firmAccountId(),
        toFirm: p.toFirm,
        amount: toMoneyString(money(p.amount.toString())),
        memo: `GnomeFundMe payout ${p.id}${isEstateSettlementKey(p.idempotencyKey) ? ` ${ESTATE_SETTLEMENT_TAG}` : ""}`,
      },
      p.idempotencyKey,
    );
    return String(data.txnId);
  },
  findSettled: (p) => findSettledFirmPayoutTxn(p.id, p.amount.toString(), p.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.firmPayout.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.SENT, dcapiTxnId: BigInt(txnId), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.firmPayout.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.NEEDS_RECONCILE, error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundFirmPayout(id, reason),
  onSent: async (p, txnId, viaReconcile) => {
    await audit({
      actorType: "SYSTEM",
      action: viaReconcile ? "firm_payout.reconciled_sent" : "firm_payout.sent",
      targetType: "firmPayout",
      targetId: p.id,
      data: { txnId, toFirm: p.toFirm },
    });
  },
  onNeedsReconcile: async (p, err) => {
    await audit({ actorType: "SYSTEM", action: "firm_payout.needs_reconcile", targetType: "firmPayout", targetId: p.id, data: { code: err.code } });
  },
  onFailed: async () => {
    // Firm payouts do not notify on failure; refundFirmPayout already audits.
  },
});

/** Send (or re-send) a reserved firm payout via the Treasury API. Idempotent. */
export async function sendFirmPayout(payoutId: string): Promise<FirmPayoutResult> {
  const r = await firmPayoutSender.send(payoutId);
  const p = await prisma.firmPayout.findUniqueOrThrow({ where: { id: r.id }, select: { toFirm: true } });
  return { id: r.id, status: r.status as WithdrawalStatus, amount: r.amount, toFirm: p.toFirm, error: r.error };
}

/** Reverse a reserved payout back to the user and mark it FAILED. */
async function refundFirmPayout(payoutId: string, reason: string): Promise<void> {
  const refunded = await prisma.$transaction(async (tx) => {
    // Lock the payout row FIRST so two concurrent refunds serialize; the second
    // then reads FAILED and no-ops instead of posting a duplicate reversal.
    await tx.$queryRaw`SELECT id FROM "FirmPayout" WHERE id = ${payoutId} FOR UPDATE`;
    const p = await tx.firmPayout.findUniqueOrThrow({ where: { id: payoutId } });
    if (p.status === WithdrawalStatus.SENT || p.status === WithdrawalStatus.FAILED) return false;

    const userAcct = await getUserAccountId(p.userId, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: `Firm payout refund ${p.id}: ${reason}`,
        metadata: { firmPayoutId: p.id, reason },
        postings: [
          { accountId: externalId, amount: money(p.amount.toString()).negated() },
          { accountId: userAcct, amount: money(p.amount.toString()) },
        ],
      },
      tx,
    );
    await tx.firmPayout.update({
      where: { id: p.id },
      data: { status: WithdrawalStatus.FAILED, error: reason },
    });
    return true;
  });
  if (refunded) {
    await audit({
      actorType: "SYSTEM",
      action: "firm_payout.refunded",
      targetType: "firmPayout",
      targetId: payoutId,
      data: { reason },
    });
  }
}

/** Re-attempt any reserved-but-unsent payouts (worker/admin can call). */
export async function retryStuckFirmPayouts(): Promise<number> {
  const stuck = await prisma.firmPayout.findMany({
    where: { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
    take: 25,
  });
  await firmPayoutSender.retryStuck(stuck.map((p) => p.id));
  return stuck.length;
}
