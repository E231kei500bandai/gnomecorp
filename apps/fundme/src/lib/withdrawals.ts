import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dcapi } from "@/lib/dcapi/client";
import { env } from "@/lib/env";
import { LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import {
  SINGLETON,
  getSingletonId,
  getUserAccountId,
  postTransaction,
} from "@/lib/ledger";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { audit } from "@/lib/audit";
import { assertPaymentsLive, isPaymentsPaused } from "@/lib/site-settings";

export const MIN_WITHDRAWAL = new Decimal("0.01");
export const WITHDRAWAL_COOLDOWN_MS = 30 * 1000; // basic anti-spam
// How long an ambiguous (transient-failed) withdrawal may keep re-sending before we
// stop guessing and resolve it against the Treasury ledger (the source of truth).
export const RECONCILE_GRACE_MS = 8 * 60 * 1000;

export class WithdrawalError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WithdrawalError";
  }
}

export interface WithdrawalResult {
  id: string;
  status: WithdrawalStatus;
  amount: string;
  error?: string;
}

/**
 * Options for orchestrated (GnomePay) money ops. `idempotencyKey` makes the whole
 * op idempotent (a retried orchestration returns the same withdrawal, never a second
 * send); `skipCooldown` is safe because that key is the anti-double guard; `toUuid`
 * targets an arbitrary player (send-to-player) instead of the caller's own account.
 */
export interface WithdrawalOpts {
  idempotencyKey?: string;
  skipCooldown?: boolean;
  toUuid?: string;
}

/**
 * Request a withdrawal. Reserves the funds in one DB transaction (USER ->
 * EXTERNAL, which also locks the balance and rejects overdrafts), then sends
 * the real transfer via the Treasury API using a stable Idempotency-Key.
 */
export async function requestWithdrawal(
  userId: string,
  amountInput: string,
  opts: WithdrawalOpts = {},
): Promise<WithdrawalResult> {
  await assertPaymentsLive();
  const amount = parsePositiveAmount(amountInput);
  if (!gte(amount, MIN_WITHDRAWAL)) {
    throw new WithdrawalError("MIN_AMOUNT", `Minimum withdrawal is ${toMoneyString(MIN_WITHDRAWAL)}.`);
  }

  const link = await prisma.minecraftLink.findUnique({ where: { userId } });
  if (!link || link.status !== "ACTIVE") {
    throw new WithdrawalError("NOT_LINKED", "Link your Minecraft account before withdrawing.");
  }
  const toUuid = opts.toUuid ?? link.uuid;

  // Idempotent replay: if this exact op was already reserved, just (re-)send it.
  if (opts.idempotencyKey) {
    const existing = await prisma.withdrawal.findUnique({ where: { idempotencyKey: opts.idempotencyKey } });
    if (existing) return sendWithdrawal(existing.id);
  }

  if (!opts.skipCooldown) {
    const recent = await prisma.withdrawal.findFirst({
      where: { userId, createdAt: { gt: new Date(Date.now() - WITHDRAWAL_COOLDOWN_MS) } },
      orderBy: { createdAt: "desc" },
    });
    if (recent) {
      throw new WithdrawalError("COOLDOWN", "Please wait a moment before requesting another withdrawal.");
    }
  }

  const idempotencyKey = opts.idempotencyKey ?? randomUUID();

  // Reserve atomically. InsufficientFundsError bubbles up if balance too low.
  const withdrawal = await prisma.$transaction(async (tx) => {
    const userAcct = await getUserAccountId(userId, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.WITHDRAWAL,
        memo: `Withdrawal reserve for ${userId}`,
        metadata: { userId, idempotencyKey, toUuid },
        postings: [
          { accountId: userAcct, amount: amount.negated() },
          { accountId: externalId, amount },
        ],
      },
      tx,
    );
    return tx.withdrawal.create({
      data: {
        userId,
        amount: toMoneyString(amount),
        toUuid,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });

  await audit({ actorType: "USER", actorId: userId, action: "withdrawal.reserved", targetType: "withdrawal", targetId: withdrawal.id, data: { amount: toMoneyString(amount) } });

  return sendWithdrawal(withdrawal.id);
}

/**
 * Look for a SETTLED transfer for this withdrawal on the firm account's Treasury
 * ledger. The transfer memo carries the withdrawal id and replays reuse the same
 * body, so the memo is a stable, unique key. Scans newest-first and stops once it
 * pages past the reserve time (settled txns can only be at/after the reserve).
 * Returns the txn if found, null if confirmed absent. Throws if the ledger cannot
 * be read, so the caller keeps the op reserved rather than refunding on an unknown.
 */
async function findSettledWithdrawalTxn(
  withdrawalId: string,
  amount: string,
  createdAt: Date,
): Promise<{ txnId: string } | null> {
  const firm = env.firmAccountId();
  const wantDebit = money(amount).negated().toFixed(2); // firm account is debited on a payout
  const floorMs = createdAt.getTime() - 5 * 60 * 1000;
  for (let page = 1; page <= 12; page++) {
    const { data } = await dcapi.getTransactions(firm, page, 50);
    for (const it of data.items) {
      if ((it.memo ?? "").includes(withdrawalId) && money(it.amount).toFixed(2) === wantDebit) {
        return { txnId: String(it.txnId) };
      }
    }
    const last = data.items.at(-1);
    if (!last || page >= data.totalPages || new Date(last.settledAt).getTime() < floorMs) break;
  }
  return null;
}

// --- Send/reconcile/refund state machine, from the shared @gnomecorp/payments-core
// outbox engine. The reserve, ledger scan, and refund stay app-side; the engine owns
// the intricate control flow. GnomeFundMe audits but does not notify on withdrawals.
const withdrawalSender = createOutboxSender<Awaited<ReturnType<typeof prisma.withdrawal.findUniqueOrThrow>>>({
  SENT: WithdrawalStatus.SENT,
  FAILED: WithdrawalStatus.FAILED,
  NEEDS_RECONCILE: WithdrawalStatus.NEEDS_RECONCILE,
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.withdrawal.findUniqueOrThrow({ where: { id } }),
  idOf: (w) => w.id,
  amountOf: (w) => w.amount.toString(),
  statusOf: (w) => w.status,
  createdAtOf: (w) => w.createdAt,
  errorOf: (w) => w.error ?? undefined,
  isPaused: () => isPaymentsPaused(),
  treasurySend: async (w) => {
    const { data } = await dcapi.transferToPlayer(
      {
        fromAccountId: env.firmAccountId(),
        toPlayerUuid: w.toUuid,
        amount: toMoneyString(money(w.amount.toString())),
        memo: `GnomeFundMe withdrawal ${w.id}`,
      },
      w.idempotencyKey,
    );
    return String(data.txnId);
  },
  findSettled: (w) => findSettledWithdrawalTxn(w.id, w.amount.toString(), w.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.withdrawal.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.SENT, dcapiTxnId: BigInt(txnId), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.withdrawal.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.NEEDS_RECONCILE, error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundWithdrawal(id, reason),
  onSent: async (w, txnId, viaReconcile) => {
    await audit({
      actorType: "SYSTEM",
      action: viaReconcile ? "withdrawal.reconciled_sent" : "withdrawal.sent",
      targetType: "withdrawal",
      targetId: w.id,
      data: { txnId },
    });
  },
  onNeedsReconcile: async (w, err) => {
    await audit({ actorType: "SYSTEM", action: "withdrawal.needs_reconcile", targetType: "withdrawal", targetId: w.id, data: { code: err.code } });
  },
  onFailed: async () => {
    // GnomeFundMe does not notify on withdrawal failure; refundWithdrawal already audits.
  },
});

/** Send (or re-send) a reserved withdrawal via the Treasury API. Idempotent. */
export async function sendWithdrawal(withdrawalId: string): Promise<WithdrawalResult> {
  const r = await withdrawalSender.send(withdrawalId);
  return { id: r.id, status: r.status as WithdrawalStatus, amount: r.amount, error: r.error };
}

/** Reverse a reserved withdrawal back to the user and mark it FAILED. */
async function refundWithdrawal(withdrawalId: string, reason: string): Promise<void> {
  const refunded = await prisma.$transaction(async (tx) => {
    // Lock the withdrawal row FIRST so two concurrent refunds serialize; the second
    // then reads FAILED and no-ops instead of posting a duplicate reversal.
    await tx.$queryRaw`SELECT id FROM "Withdrawal" WHERE id = ${withdrawalId} FOR UPDATE`;
    const w = await tx.withdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });
    if (w.status === WithdrawalStatus.SENT || w.status === WithdrawalStatus.FAILED) return false;

    const userAcct = await getUserAccountId(w.userId, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: `Withdrawal refund ${w.id}: ${reason}`,
        metadata: { withdrawalId: w.id, reason },
        postings: [
          { accountId: externalId, amount: money(w.amount.toString()).negated() },
          { accountId: userAcct, amount: money(w.amount.toString()) },
        ],
      },
      tx,
    );
    await tx.withdrawal.update({
      where: { id: w.id },
      data: { status: WithdrawalStatus.FAILED, error: reason },
    });
    return true;
  });
  if (refunded) {
    await audit({ actorType: "SYSTEM", action: "withdrawal.refunded", targetType: "withdrawal", targetId: withdrawalId, data: { reason } });
  }
}

/**
 * Return a user's FULL wallet balance to their linked Minecraft account, reusing the reserve +
 * send + reconcile machinery. Bypasses the self-service cooldown but still requires an ACTIVE link
 * and respects the payments-paused gate. Shared by the admin disgorgement of a suspended user and
 * the automatic hourly auto-return sweep (`systemInitiated`). Returns `nothingToReturn` when the
 * wallet is empty.
 */
async function returnWalletBalance(
  userId: string,
  opts: { adminId?: string; systemInitiated?: boolean } = {},
): Promise<WithdrawalResult & { nothingToReturn?: boolean }> {
  await assertPaymentsLive();
  const link = await prisma.minecraftLink.findUnique({ where: { userId } });
  if (!link || link.status !== "ACTIVE") {
    throw new WithdrawalError("NOT_LINKED", "User has no linked Minecraft account to receive funds.");
  }

  const idempotencyKey = randomUUID();
  const withdrawal = await prisma.$transaction(async (tx) => {
    // Read the wallet balance under the same transaction that reserves it.
    const acct = await tx.ledgerAccount.findUnique({ where: { userId }, select: { id: true, balance: true } });
    const balance = acct ? money(acct.balance.toString()) : new Decimal(0);
    if (!gte(balance, MIN_WITHDRAWAL)) return null;
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.WITHDRAWAL,
        memo: opts.systemInitiated
          ? `Auto-return of unspent wallet balance for ${userId}`
          : `Admin return of wallet balance for ${userId}`,
        metadata: {
          userId,
          ...(opts.adminId ? { adminId: opts.adminId } : {}),
          idempotencyKey,
          ...(opts.systemInitiated ? { autoReturn: true } : { adminForced: true }),
        },
        postings: [
          { accountId: acct!.id, amount: balance.negated() },
          { accountId: externalId, amount: balance },
        ],
      },
      tx,
    );
    return tx.withdrawal.create({
      data: {
        userId,
        amount: toMoneyString(balance),
        toUuid: link.uuid,
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });

  if (!withdrawal) return { id: "", status: WithdrawalStatus.SENT, amount: "0.00", nothingToReturn: true };

  await audit({
    actorType: opts.systemInitiated ? "SYSTEM" : "ADMIN",
    actorId: opts.adminId,
    action: opts.systemInitiated ? "withdrawal.auto_returned" : "withdrawal.admin_returned",
    targetType: "withdrawal",
    targetId: withdrawal.id,
    data: { userId, amount: withdrawal.amount.toString() },
  });
  return sendWithdrawal(withdrawal.id);
}

/**
 * Admin-forced return of a (suspended) user's full wallet balance to their linked Minecraft
 * account. Thin wrapper over returnWalletBalance for the admin disgorgement action.
 */
export async function adminReturnWalletBalance(
  userId: string,
  adminId: string,
): Promise<WithdrawalResult & { nothingToReturn?: boolean }> {
  return returnWalletBalance(userId, { adminId });
}

/**
 * Auto-return every USER wallet that has held funds longer than WALLET_HOLD_MS to its linked
 * Minecraft account, so the site holds little custodially (which shrinks the weekly balance tax).
 * The worker calls this each cycle. Bounded per cycle so the one-time legacy drain and any burst
 * never spike the Treasury send rate. Skips (and audits) a user with no ACTIVE link. A null
 * fundsHeldSince counts as eligible - a fail-safe so a wallet whose clock was never stamped is
 * swept rather than stranded. Never routes through requestWithdrawal (its 30s cooldown).
 */
export async function sweepExpiredWallets(take = 25): Promise<number> {
  if (await isPaymentsPaused()) return 0;
  const cutoff = new Date(Date.now() - env.walletHoldMs());
  const accts = await prisma.ledgerAccount.findMany({
    where: {
      type: "USER",
      userId: { not: null },
      balance: { gte: MIN_WITHDRAWAL.toString() },
      OR: [{ fundsHeldSince: null }, { fundsHeldSince: { lte: cutoff } }],
    },
    select: { userId: true },
    orderBy: { fundsHeldSince: "asc" },
    take,
  });
  let returned = 0;
  for (const a of accts) {
    if (!a.userId) continue;
    try {
      const r = await returnWalletBalance(a.userId, { systemInitiated: true });
      if (r.status === WithdrawalStatus.SENT) returned++;
      // Treasury struggling (the send went to NEEDS_RECONCILE): stop this cycle; the retry pass
      // and the next sweep pick up the rest.
      else if (r.status === WithdrawalStatus.NEEDS_RECONCILE) break;
    } catch (err) {
      if (err instanceof WithdrawalError && err.code === "NOT_LINKED") {
        await audit({ actorType: "SYSTEM", action: "wallet.sweep_skipped_unlinked", targetType: "user", targetId: a.userId, data: {} });
        continue;
      }
      console.error("[wallet-sweep] user", a.userId, err);
      break;
    }
  }
  return returned;
}

/** Re-attempt any reserved-but-unsent withdrawals (worker/admin can call). */
export async function retryStuckWithdrawals(): Promise<number> {
  const stuck = await prisma.withdrawal.findMany({
    where: { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
    take: 25,
  });
  await withdrawalSender.retryStuck(stuck.map((w) => w.id));
  return stuck.length;
}
