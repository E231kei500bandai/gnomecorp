import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dcapi, DcapiError } from "@/lib/dcapi/client";
import { env } from "@/lib/env";
import { LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { SINGLETON, getSingletonId, postTransaction, type Tx } from "@/lib/ledger";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { audit } from "@/lib/audit";
import { assertWrite } from "@/lib/roles";
import { assertPaymentsLive, isPaymentsPaused } from "@/lib/site-settings";
import { RECONCILE_GRACE_MS } from "@/lib/withdrawals";

/**
 * Operator withdrawal of FIRM funds - the fee revenue (FEE) first, then
 * OPERATING capital - to any Minecraft player. Mirrors the player withdrawal
 * flow: reserve internally in one transaction, then send via the shared
 * @gnomecorp/payments-core outbox engine.
 *
 * Only FEE + OPERATING are the firm's own money. USER wallets and CAMPAIGN
 * escrow are owed to players / campaigns and are NEVER withdrawable here; the
 * ledger's non-negative guard on FEE/OPERATING enforces the cap.
 */

export const MIN_FIRM_WITHDRAWAL = new Decimal("0.01");

export class FirmWithdrawalError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "FirmWithdrawalError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Resolve a recipient (UUID or MC name) to a canonical { uuid, name } via the Treasury API. */
export async function resolveRecipient(input: string): Promise<{ uuid: string; name: string }> {
  const s = input.trim();
  if (!s) throw new FirmWithdrawalError("NO_RECIPIENT", "Enter a recipient (MC name or UUID).");
  try {
    const { data } = await dcapi.getAccountByPlayer(UUID_RE.test(s) ? { uuid: s } : { name: s });
    return { uuid: data.playerUuid, name: data.playerName };
  } catch (e) {
    if (e instanceof DcapiError) throw new FirmWithdrawalError("NOT_FOUND", `No Treasury account found for "${s}".`);
    throw e;
  }
}

async function feeAndOperating(tx: Tx): Promise<{ fee: Decimal; operating: Decimal }> {
  const f = await tx.ledgerAccount.findUnique({ where: { key: SINGLETON.FEE.key }, select: { balance: true } });
  const o = await tx.ledgerAccount.findUnique({ where: { key: SINGLETON.OPERATING.key }, select: { balance: true } });
  return { fee: money((f?.balance ?? 0).toString()), operating: money((o?.balance ?? 0).toString()) };
}

/** Max the operator can withdraw right now = all FEE revenue + all OPERATING capital. */
export async function getFirmWithdrawable(): Promise<{ fee: string; operating: string; max: string }> {
  const { fee, operating } = await feeAndOperating(prisma);
  return { fee: toMoneyString(fee), operating: toMoneyString(operating), max: toMoneyString(fee.plus(operating)) };
}

export interface FirmWithdrawalResult {
  id: string;
  status: WithdrawalStatus;
  amount: string;
  recipient: string;
  dcapiTxnId?: string;
  error?: string;
}

/** Reserve + send a firm withdrawal (FEE revenue first, then OPERATING capital). */
export async function withdrawFirm(adminId: string, recipientInput: string, amountInput: string): Promise<FirmWithdrawalResult> {
  await assertWrite(adminId, "treasury"); // defense-in-depth: re-verify role before any firm money moves
  await assertPaymentsLive();
  const amount = parsePositiveAmount(amountInput);
  if (!gte(amount, MIN_FIRM_WITHDRAWAL)) {
    throw new FirmWithdrawalError("MIN", `Minimum is ${toMoneyString(MIN_FIRM_WITHDRAWAL)}.`);
  }
  const recip = await resolveRecipient(recipientInput);
  const idempotencyKey = randomUUID();

  const fw = await prisma.$transaction(async (tx) => {
    const { fee, operating } = await feeAndOperating(tx);
    const max = fee.plus(operating);
    if (amount.gt(max)) {
      throw new FirmWithdrawalError(
        "TOO_MUCH",
        `Only ${toMoneyString(max)} is withdrawable right now (fee revenue + operating capital).`,
      );
    }
    const fromFee = Decimal.min(amount, fee);
    const fromOperating = amount.minus(fromFee);

    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const feeId = await getSingletonId(SINGLETON.FEE, tx);
    const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
    const postings: { accountId: string; amount: Decimal }[] = [{ accountId: externalId, amount }];
    if (fromFee.gt(0)) postings.push({ accountId: feeId, amount: fromFee.negated() });
    if (fromOperating.gt(0)) postings.push({ accountId: operatingId, amount: fromOperating.negated() });
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.WITHDRAWAL,
        memo: `Firm withdrawal to ${recip.name}`,
        metadata: { adminId, targetUuid: recip.uuid, idempotencyKey },
        postings,
      },
      tx,
    );
    return tx.firmWithdrawal.create({
      data: {
        adminId,
        targetUuid: recip.uuid,
        targetName: recip.name,
        amount: toMoneyString(amount),
        fromFee: toMoneyString(fromFee),
        fromOperating: toMoneyString(fromOperating),
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });

  await audit({
    actorType: "ADMIN",
    actorId: adminId,
    action: "firm.withdraw.reserved",
    targetType: "firmWithdrawal",
    targetId: fw.id,
    data: { amount: toMoneyString(amount), to: recip.name, uuid: recip.uuid },
  });
  return sendFirmWithdrawal(fw.id);
}

/**
 * Look for a SETTLED firm withdrawal on the firm account's Treasury ledger (memo
 * carries the id). Returns the txn if found, null if confirmed absent, throws if
 * the ledger cannot be read (caller keeps it reserved).
 */
async function findSettledFirmWithdrawalTxn(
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

/** Reverse a reserved firm withdrawal back to FEE/OPERATING and mark it FAILED. */
async function refundFirmWithdrawal(id: string, reason: string): Promise<void> {
  const refunded = await prisma.$transaction(async (tx) => {
    // Lock the row FIRST so two concurrent refunds serialize; the second reads
    // FAILED and no-ops instead of posting a duplicate reversal.
    await tx.$queryRaw`SELECT id FROM "FirmWithdrawal" WHERE id = ${id} FOR UPDATE`;
    const w = await tx.firmWithdrawal.findUniqueOrThrow({ where: { id } });
    if (w.status === WithdrawalStatus.SENT || w.status === WithdrawalStatus.FAILED) return false;
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const feeId = await getSingletonId(SINGLETON.FEE, tx);
    const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
    const fromFee = money(w.fromFee.toString());
    const fromOperating = money(w.fromOperating.toString());
    const postings: { accountId: string; amount: Decimal }[] = [
      { accountId: externalId, amount: money(w.amount.toString()).negated() },
    ];
    if (fromFee.gt(0)) postings.push({ accountId: feeId, amount: fromFee });
    if (fromOperating.gt(0)) postings.push({ accountId: operatingId, amount: fromOperating });
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: `Firm withdrawal refund ${w.id}: ${reason}`,
        metadata: { firmWithdrawalId: w.id, reason },
        postings,
      },
      tx,
    );
    await tx.firmWithdrawal.update({ where: { id: w.id }, data: { status: WithdrawalStatus.FAILED, error: reason } });
    return true;
  });
  if (refunded) {
    await audit({ actorType: "SYSTEM", action: "firm.withdraw.refunded", targetType: "firmWithdrawal", targetId: id, data: { reason } });
  }
}

// The shared outbox engine, bound to firm withdrawals (FEE/OPERATING -> a player).
const firmWithdrawalSender = createOutboxSender<Awaited<ReturnType<typeof prisma.firmWithdrawal.findUniqueOrThrow>>>({
  SENT: WithdrawalStatus.SENT,
  FAILED: WithdrawalStatus.FAILED,
  NEEDS_RECONCILE: WithdrawalStatus.NEEDS_RECONCILE,
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.firmWithdrawal.findUniqueOrThrow({ where: { id } }),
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
        toPlayerUuid: w.targetUuid,
        amount: toMoneyString(money(w.amount.toString())),
        memo: `GnomeFundMe firm withdrawal ${w.id}`,
      },
      w.idempotencyKey,
    );
    return String(data.txnId);
  },
  findSettled: (w) => findSettledFirmWithdrawalTxn(w.id, w.amount.toString(), w.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.firmWithdrawal.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.SENT, dcapiTxnId: BigInt(txnId), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.firmWithdrawal.updateMany({
      where: { id, status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
      data: { status: WithdrawalStatus.NEEDS_RECONCILE, error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundFirmWithdrawal(id, reason),
  onSent: async (w, txnId, viaReconcile) => {
    await audit({
      actorType: "ADMIN",
      actorId: w.adminId,
      action: viaReconcile ? "firm.withdraw.reconciled_sent" : "firm.withdraw.sent",
      targetType: "firmWithdrawal",
      targetId: w.id,
      data: { txnId, to: w.targetName, amount: w.amount.toString() },
    });
  },
  onNeedsReconcile: async (w, err) => {
    await audit({ actorType: "SYSTEM", action: "firm.withdraw.needs_reconcile", targetType: "firmWithdrawal", targetId: w.id, data: { code: err.code } });
  },
  onFailed: async () => {
    // Firm withdrawals do not notify; refundFirmWithdrawal already audits.
  },
});

/** Send (or re-send) a reserved firm withdrawal. Idempotent. */
export async function sendFirmWithdrawal(id: string): Promise<FirmWithdrawalResult> {
  const r = await firmWithdrawalSender.send(id);
  const w = await prisma.firmWithdrawal.findUniqueOrThrow({
    where: { id: r.id },
    select: { targetName: true, targetUuid: true, dcapiTxnId: true },
  });
  return {
    id: r.id,
    status: r.status as WithdrawalStatus,
    amount: r.amount,
    recipient: w.targetName ?? w.targetUuid,
    dcapiTxnId: w.dcapiTxnId?.toString(),
    error: r.error,
  };
}

/** Re-attempt any reserved-but-unsent firm withdrawals (worker/admin can call). */
export async function retryStuckFirmWithdrawals(): Promise<number> {
  const stuck = await prisma.firmWithdrawal.findMany({
    where: { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
    take: 25,
  });
  await firmWithdrawalSender.retryStuck(stuck.map((w) => w.id));
  return stuck.length;
}

/**
 * Automatic drawdown of the firm's own float (FEE revenue first, then OPERATING capital) down to
 * FIRM_SWEEP_BUFFER, sent to the owner's linked Minecraft account, so the taxable firm balance
 * stays near the buffer and the weekly balance tax on firm-own money is minimal. Gated behind
 * FIRM_SWEEP_ENABLED; skipped when payments are paused, the owner has no ACTIVE link, an earlier
 * sweep is still in flight, or the withdrawable amount is below FIRM_SWEEP_MIN. Self-limiting: the
 * reserve drops FEE/OPERATING to the buffer, so the next cycle finds nothing. Never draws below
 * zero (the buffer/amount keep FEE + OPERATING non-negative), so no allowNegative here.
 */
export async function sweepFirmToOwner(): Promise<FirmWithdrawalResult | null> {
  if (!env.firmSweepEnabled()) return null;
  if (await isPaymentsPaused()) return null;

  // Never stack sweeps: an in-flight reserve already dropped the balance, so wait for it to resolve.
  const inflight = await prisma.firmWithdrawal.findFirst({
    where: { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } },
    select: { id: true },
  });
  if (inflight) return null;

  // Resolve the owner destination ONCE from the SUPER_ADMIN allowlist (no per-cycle Treasury call,
  // no throw on a missing link).
  const ownerUuids = env.superAdminMcUuids();
  if (ownerUuids.length === 0) return null;
  const ownerLink = await prisma.minecraftLink.findFirst({
    where: { uuid: { in: ownerUuids }, status: "ACTIVE" },
    select: { uuid: true, playerName: true, userId: true },
  });
  if (!ownerLink) {
    await audit({ actorType: "SYSTEM", action: "firm.sweep_skipped_no_owner_link", data: { ownerUuids } });
    return null;
  }

  const buffer = money(env.firmSweepBuffer());
  const minSweep = money(env.firmSweepMin());
  const idempotencyKey = randomUUID();

  const fw = await prisma.$transaction(async (tx) => {
    const { fee, operating } = await feeAndOperating(tx);
    const amount = fee.plus(operating).minus(buffer);
    if (amount.lte(0) || amount.lt(minSweep)) return null;
    // Draw FEE first, then OPERATING. amount <= fee+operating-buffer, so neither goes below zero.
    const fromFee = Decimal.min(amount, fee);
    const fromOperating = amount.minus(fromFee);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const feeId = await getSingletonId(SINGLETON.FEE, tx);
    const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
    const postings: { accountId: string; amount: Decimal }[] = [{ accountId: externalId, amount }];
    if (fromFee.gt(0)) postings.push({ accountId: feeId, amount: fromFee.negated() });
    if (fromOperating.gt(0)) postings.push({ accountId: operatingId, amount: fromOperating.negated() });
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.WITHDRAWAL,
        memo: `Firm float sweep to ${ownerLink.playerName}`,
        metadata: { autoSweep: true, targetUuid: ownerLink.uuid, ownerUserId: ownerLink.userId, idempotencyKey },
        postings,
      },
      tx,
    );
    return tx.firmWithdrawal.create({
      data: {
        adminId: ownerLink.userId,
        targetUuid: ownerLink.uuid,
        targetName: ownerLink.playerName,
        amount: toMoneyString(amount),
        fromFee: toMoneyString(fromFee),
        fromOperating: toMoneyString(fromOperating),
        status: WithdrawalStatus.PENDING,
        idempotencyKey,
        ledgerTxnId,
      },
    });
  });
  if (!fw) return null;

  await audit({
    actorType: "SYSTEM",
    action: "firm.sweep.reserved",
    targetType: "firmWithdrawal",
    targetId: fw.id,
    data: { amount: fw.amount.toString(), to: ownerLink.playerName, buffer: toMoneyString(buffer) },
  });
  return sendFirmWithdrawal(fw.id);
}
