import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money } from "@/lib/money";
import { createOutboxSender } from "@gnomecorp/payments-core";
import { dcapi } from "@/lib/dcapi/client";
import { fromDb } from "./money";
import { MEMO_MAX } from "./constants";
import { getOrCreateAdAccount, FUNDED_STATES } from "./accounts";
import { notify } from "./discord";
import { isMoneyOutPaused } from "@/lib/settings";

/**
 * Advertiser ad-credit withdrawal: pull the uncommitted (available) balance back out
 * of GnomeBeacon to the advertiser's linked in-game account. Same OUTBOX shape as the
 * publisher payout, built on the shared @gnomecorp/payments-core engine:
 *   1. RESERVE (web): under a FOR UPDATE lock on the ad account, re-check the amount is
 *      within available, decrement the balance, write an ADJUST ledger row, and create
 *      an AdWithdrawal(QUEUED) with the destination + idemKey frozen.
 *   2. SEND (worker): via the engine, keyed to the row's idemKey. A transient failure
 *      stays reserved (NEEDS_RECONCILE) and is retried with the identical body; past a
 *      grace window it is resolved against the GnomeBeacon ledger (settled -> SENT,
 *      confirmed-absent -> refund) rather than blindly refunded.
 *   3. Refund = credit the amount back to the ad account so it re-enters available.
 */

const RECONCILE_GRACE_MS = 8 * 60 * 1000;

export type WithdrawResult = { ok: true; amount: string } | { ok: false; error: string };

/** Reserve a withdrawal of `amountInput` from the identity's ad credit. Web-side. */
export async function requestAdWithdrawal(identityId: string, amountInput: string): Promise<WithdrawResult> {
  const raw = (amountInput ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, error: "Enter an amount in whole cents, e.g. 5.00." };
  const amount = money(raw);
  if (amount.lte(0)) return { ok: false, error: "Enter an amount above zero." };

  const identity = await prisma.identity.findUnique({ where: { id: identityId }, select: { mcUuid: true } });
  if (!identity?.mcUuid) return { ok: false, error: "Link a Minecraft account first." };

  // Freeze the destination account (resolved from the proven-linked mcUuid) on the row.
  let toAccountId: number;
  try {
    const { data } = await dcapi.getAccountByPlayer({ uuid: identity.mcUuid });
    toAccountId = data.accountId;
  } catch {
    return { ok: false, error: "Could not resolve your in-game account just now. Try again shortly." };
  }
  if (!Number.isInteger(toAccountId) || toAccountId <= 0) {
    return { ok: false, error: "Could not resolve a valid in-game account for your link." };
  }

  const account = await getOrCreateAdAccount(identityId);

  return prisma.$transaction(async (tx): Promise<WithdrawResult> => {
    // Serialize with other withdrawals + flushSpend (both lock only the ad account).
    await tx.$queryRaw`SELECT id FROM "AdAccount" WHERE id = ${account.id} FOR UPDATE`;
    const acct = await tx.adAccount.findUnique({
      where: { id: account.id },
      select: { status: true, balance: true, unflushedSpend: true },
    });
    if (!acct) return { ok: false, error: "No ad account found." };
    // A freeze must stop money OUT, not just spend; re-checked under the lock so an
    // admin freeze racing this request cannot slip a withdrawal through.
    if (acct.status === "FROZEN") return { ok: false, error: "This account is frozen. Contact the operator." };

    const funded = await tx.campaign.findMany({
      where: { accountId: account.id, status: { in: [...FUNDED_STATES] } },
      select: { totalBudget: true, spentTotal: true },
    });
    let locked = money(0);
    for (const c of funded) {
      const remaining = fromDb(c.totalBudget).minus(fromDb(c.spentTotal));
      if (remaining.gt(0)) locked = locked.plus(remaining);
    }
    const balance = fromDb(acct.balance);
    const available = balance.minus(fromDb(acct.unflushedSpend)).minus(locked);
    if (amount.gt(available)) {
      return { ok: false, error: `You have $${available.toFixed(2)} available to withdraw (the rest is committed to campaigns).` };
    }

    const balanceAfter = balance.minus(amount);
    await tx.adAccount.update({ where: { id: account.id }, data: { balance: { decrement: amount.toFixed(2) } } });
    await tx.adLedgerEntry.create({
      data: {
        accountId: account.id,
        kind: "ADJUST",
        amount: amount.negated().toFixed(2),
        balanceAfter: balanceAfter.toFixed(2),
        ref: "withdrawal",
      },
    });
    await tx.adWithdrawal.create({
      data: {
        accountId: account.id,
        identityId,
        toAccountId,
        amount: amount.toFixed(2),
        memo: `GnomeBeacon ad credit withdrawal $${amount.toFixed(2)}`,
        idemKey: `adwd:${randomUUID()}`,
      },
    });
    return { ok: true, amount: amount.toFixed(2) };
  });
}

/** The sent memo, always preserving the withdrawal id so findSettled can locate it. */
function sendMemo(base: string, id: string): string {
  const tag = ` [${id}]`;
  const room = Math.max(0, MEMO_MAX - tag.length);
  const head = base.length > room ? base.slice(0, room).trimEnd() : base;
  return head + tag;
}

/** Scan the GnomeBeacon account ledger for a SETTLED debit matching this withdrawal. */
async function findSettledWithdrawalTxn(id: string, amount: string, createdAt: Date): Promise<{ txnId: string } | null> {
  const acct = env.adsDepositAccountId();
  const token = env.adsDcapiToken();
  const wantDebit = money(amount).negated().toFixed(2);
  const floorMs = createdAt.getTime() - 5 * 60 * 1000;
  for (let page = 1; page <= 12; page++) {
    const { data } = await dcapi.getTransactions(acct, page, 50, token);
    for (const it of data.items) {
      if ((it.memo ?? "").includes(id) && money(it.amount).toFixed(2) === wantDebit) {
        return { txnId: String(it.txnId) };
      }
    }
    const last = data.items.at(-1);
    // Reached the end of history, or scanned back past the target's time window ->
    // the transfer is genuinely absent.
    if (!last || page >= data.totalPages) return null;
    if (new Date(last.settledAt).getTime() < floorMs) return null;
    // Otherwise this page is still newer than the window floor; keep scanning.
  }
  // Hit the 12-page cap while still inside the window: on a busy shared float the
  // target may lie beyond what we scanned, so absence is UNPROVEN. Fail closed (throw)
  // so the engine stays reserved and retries rather than refunding a transfer that may
  // have already settled: a double-pay out of the float.
  throw new Error("findSettled inconclusive after 12 pages; staying reserved.");
}

const adWithdrawalSender = createOutboxSender<Awaited<ReturnType<typeof prisma.adWithdrawal.findUniqueOrThrow>>>({
  SENT: "SENT",
  FAILED: "FAILED",
  NEEDS_RECONCILE: "NEEDS_RECONCILE",
  graceMs: RECONCILE_GRACE_MS,
  load: (id) => prisma.adWithdrawal.findUniqueOrThrow({ where: { id } }),
  idOf: (w) => w.id,
  amountOf: (w) => fromDb(w.amount).toFixed(2),
  statusOf: (w) => w.status,
  createdAtOf: (w) => w.createdAt,
  errorOf: (w) => w.error ?? undefined,
  isPaused: async () => !env.adsEnabled(),
  treasurySend: async (w) => {
    const { data } = await dcapi.transferToAccount({
      fromAccountId: env.adsDepositAccountId(),
      toAccountId: w.toAccountId,
      amount: fromDb(w.amount).toFixed(2),
      memo: sendMemo(w.memo, w.id),
      idempotencyKey: w.idemKey,
      token: env.adsDcapiToken(),
    });
    return String(data.txnId);
  },
  findSettled: (w) => findSettledWithdrawalTxn(w.id, fromDb(w.amount).toFixed(2), w.createdAt),
  markSent: async (id, txnId) => {
    const applied = await prisma.adWithdrawal.updateMany({
      where: { id, status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
      data: { status: "SENT", dcapiTxnId: BigInt(txnId), sentAt: new Date(), error: null },
    });
    return applied.count > 0;
  },
  markNeedsReconcile: async (id, error) => {
    const applied = await prisma.adWithdrawal.updateMany({
      where: { id, status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
      data: { status: "NEEDS_RECONCILE", error },
    });
    return applied.count > 0;
  },
  refund: (id, reason) => refundAdWithdrawal(id, reason),
  onSent: async () => {},
  onNeedsReconcile: async () => {},
  onFailed: async (w, reason) => {
    await notify(`GnomeBeacon withdrawal ${w.id} failed; $${fromDb(w.amount).toFixed(2)} credited back to the advertiser (${reason.slice(0, 160)}).`);
  },
});

/** Reverse a reserved withdrawal back to the ad account and mark it FAILED. Row-locked + terminal-safe. */
async function refundAdWithdrawal(id: string, reason: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const pre = await tx.adWithdrawal.findUnique({ where: { id }, select: { accountId: true } });
    if (!pre) return;
    // Lock the ad account so concurrent refunds serialize; the second reads FAILED and
    // no-ops instead of double-crediting.
    await tx.$queryRaw`SELECT id FROM "AdAccount" WHERE id = ${pre.accountId} FOR UPDATE`;
    const w = await tx.adWithdrawal.findUnique({ where: { id } });
    if (!w || w.status === "SENT" || w.status === "FAILED") return;
    const amount = fromDb(w.amount);
    const acct = await tx.adAccount.findUnique({ where: { id: w.accountId }, select: { balance: true } });
    if (acct) {
      const balanceAfter = fromDb(acct.balance).plus(amount);
      await tx.adAccount.update({ where: { id: w.accountId }, data: { balance: { increment: amount.toFixed(2) } } });
      await tx.adLedgerEntry.create({
        data: {
          accountId: w.accountId,
          kind: "REFUND",
          amount: amount.toFixed(2),
          balanceAfter: balanceAfter.toFixed(2),
          ref: "withdrawal-refund",
        },
      });
    }
    await tx.adWithdrawal.update({ where: { id }, data: { status: "FAILED", error: reason } });
  });
}

export interface WithdrawRunResult {
  sent: number;
  failed: number;
  retried: number;
}

/** Worker: send every reserved-but-unsent ad-credit withdrawal from the GnomeBeacon account. */
export async function dispatchAdWithdrawals(): Promise<WithdrawRunResult> {
  const result: WithdrawRunResult = { sent: 0, failed: 0, retried: 0 };
  if (!env.adsEnabled()) return result;
  if (await isMoneyOutPaused()) return result;
  if (!env.adsDepositAccountId() || env.adsDepositAccountId() <= 0 || !env.adsDcapiToken()) return result;

  const pending = await prisma.adWithdrawal.findMany({
    where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
    select: { id: true, account: { select: { status: true } } },
  });
  for (const w of pending) {
    // A frozen account's reserved withdrawal is held, not failed: it stays QUEUED
    // (balance already decremented) and sends or refunds once an admin decides.
    if (w.account.status === "FROZEN") continue;
    result.retried++;
    await prisma.adWithdrawal.updateMany({
      where: { id: w.id, status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
      data: { attempts: { increment: 1 } },
    });
    const r = await adWithdrawalSender.send(w.id);
    if (r.status === "SENT") result.sent++;
    else if (r.status === "FAILED") result.failed++;
  }
  return result;
}
