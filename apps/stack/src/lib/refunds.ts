import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { assertAdmin } from "@/lib/authz";
import { Prisma } from "@/generated/prisma/client";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { SINGLETON, getSingletonId, postTransaction, type PostingInput, type Tx } from "@/lib/ledger";
import { audit } from "@/lib/audit";

/**
 * Admin discretionary refunds (the Terms promise them; this is the mechanism).
 *
 * A refund reverses the purchase's original ledger transaction:
 *   - the buyer is credited back IN FULL,
 *   - each recipient (founder escrow, member shares, FEE) is debited back, but
 *     only up to its current balance - a recipient may have already paid out -
 *   - OPERATING absorbs whatever could not be clawed back, so the postings
 *     still sum to zero and no balance goes negative.
 *
 * Revoking is separate from refunding: an unlock refund may keep or remove the
 * reader's access; a pass refund may keep or end the remaining window; a
 * subscription-charge refund never touches the subscription itself.
 */

export type RefundKind = "unlock" | "pass" | "charge";

export interface RefundOutcome {
  ok: boolean;
  message?: string;
  error?: string;
}

interface ReversalResult {
  ledgerTxnId: string;
  refunded: Decimal;
  absorbed: Decimal; // portion OPERATING ate because recipients were short
}

/** Reverse one purchase txn (see module doc). Runs inside the caller's tx. */
async function reversePurchaseTxn(
  tx: Tx,
  originalTxnId: string,
  memo: string,
  metadata: Prisma.InputJsonValue,
): Promise<ReversalResult> {
  const postings = await tx.ledgerPosting.findMany({
    where: { txnId: originalTxnId },
    select: { accountId: true, amount: true },
  });
  if (postings.length < 2) throw new Error("Original ledger transaction not found or malformed.");

  const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
  const ids = [...new Set([...postings.map((p) => p.accountId), operatingId])].sort();
  await tx.$queryRaw`SELECT id FROM "LedgerAccount" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const accounts = await tx.ledgerAccount.findMany({
    where: { id: { in: ids } },
    select: { id: true, balance: true },
  });
  const balance = new Map(accounts.map((a) => [a.id, money(a.balance.toString())]));

  let refunded = new Decimal(0);
  let absorbed = new Decimal(0);
  const reversal: PostingInput[] = [];
  for (const p of postings) {
    const amt = money(p.amount.toString());
    if (amt.isNegative()) {
      // The buyer's original debit: credit the full amount back.
      refunded = refunded.plus(amt.negated());
      reversal.push({ accountId: p.accountId, amount: amt.negated() });
    } else if (amt.gt(0)) {
      // A recipient's original credit: claw back what its balance still covers.
      const avail = Decimal.max(balance.get(p.accountId) ?? new Decimal(0), new Decimal(0));
      const take = Decimal.min(amt, avail);
      if (take.gt(0)) {
        reversal.push({ accountId: p.accountId, amount: take.negated() });
        balance.set(p.accountId, avail.minus(take));
      }
      const short = amt.minus(take);
      if (short.gt(0)) absorbed = absorbed.plus(short);
    }
  }
  if (absorbed.gt(0)) reversal.push({ accountId: operatingId, amount: absorbed.negated() });

  const { ledgerTxnId } = await postTransaction(
    { type: LedgerTxnType.ADJUSTMENT, memo, metadata, postings: reversal },
    tx,
  );
  return { ledgerTxnId, refunded, absorbed };
}

/** Refund (and optionally revoke) one purchase. Admin-only; caller must have checked. */
export async function refundPurchase(opts: {
  kind: RefundKind;
  id: string;
  revoke: boolean;
  adminId: string;
}): Promise<RefundOutcome> {
  await assertAdmin(opts.adminId);
  const now = new Date();
  try {
    const summary = await prisma.$transaction(async (tx) => {
      if (opts.kind === "unlock") {
        const row = await tx.postUnlock.findUnique({
          where: { id: opts.id },
          select: {
            id: true,
            userId: true,
            amountPaid: true,
            ledgerTxnId: true,
            refundedAt: true,
            post: { select: { id: true, title: true, publicationId: true } },
          },
        });
        if (!row) throw new RefundError("Unlock not found.");
        if (row.refundedAt) throw new RefundError("Already refunded.");
        if (!row.ledgerTxnId || money(row.amountPaid.toString()).lte(0)) throw new RefundError("Nothing to refund (comped or zero-amount).");
        const rev = await reversePurchaseTxn(tx, row.ledgerTxnId, `Refund unlock "${row.post.title}"`, {
          refund: true, kind: "unlock", unlockId: row.id, postId: row.post.id, adminId: opts.adminId,
        });
        if (opts.revoke) {
          await tx.postUnlock.delete({ where: { id: row.id } });
        } else {
          await tx.postUnlock.update({ where: { id: row.id }, data: { refundedAt: now, refundLedgerTxnId: rev.ledgerTxnId } });
        }
        return { rev, userId: row.userId, what: `unlock of "${row.post.title}"`, revoked: opts.revoke };
      }

      if (opts.kind === "pass") {
        const row = await tx.pass.findUnique({
          where: { id: opts.id },
          select: {
            id: true,
            holderId: true,
            amountPaid: true,
            expiresAt: true,
            ledgerTxnId: true,
            refundedAt: true,
            publication: { select: { id: true, title: true } },
          },
        });
        if (!row) throw new RefundError("Pass not found.");
        if (row.refundedAt) throw new RefundError("Already refunded.");
        if (!row.ledgerTxnId || money(row.amountPaid.toString()).lte(0)) throw new RefundError("Nothing to refund (comped or zero-amount).");
        const rev = await reversePurchaseTxn(tx, row.ledgerTxnId, `Refund pass for ${row.publication.title}`, {
          refund: true, kind: "pass", passId: row.id, publicationId: row.publication.id, adminId: opts.adminId,
        });
        await tx.pass.update({
          where: { id: row.id },
          data: {
            refundedAt: now,
            refundLedgerTxnId: rev.ledgerTxnId,
            ...(opts.revoke && row.expiresAt > now ? { expiresAt: now } : {}),
          },
        });
        return { rev, userId: row.holderId, what: `pass for ${row.publication.title}`, revoked: opts.revoke };
      }

      const row = await tx.subscriptionCharge.findUnique({
        where: { id: opts.id },
        select: {
          id: true,
          gross: true,
          status: true,
          ledgerTxnId: true,
          refundedAt: true,
          subscription: { select: { subscriberId: true, publication: { select: { id: true, title: true } } } },
        },
      });
      if (!row) throw new RefundError("Charge not found.");
      if (row.refundedAt) throw new RefundError("Already refunded.");
      if (row.status !== "PAID" || !row.ledgerTxnId || money(row.gross.toString()).lte(0)) throw new RefundError("Only paid charges can be refunded.");
      const rev = await reversePurchaseTxn(tx, row.ledgerTxnId, `Refund subscription charge (${row.subscription.publication.title})`, {
        refund: true, kind: "subscription_charge", chargeId: row.id, publicationId: row.subscription.publication.id, adminId: opts.adminId,
      });
      await tx.subscriptionCharge.update({ where: { id: row.id }, data: { refundedAt: now, refundLedgerTxnId: rev.ledgerTxnId } });
      return { rev, userId: row.subscription.subscriberId, what: `subscription charge for ${row.subscription.publication.title}`, revoked: false };
    });

    await audit({
      actorType: "ADMIN",
      actorId: opts.adminId,
      action: "admin.refund",
      targetType: "user",
      targetId: summary.userId,
      data: {
        kind: opts.kind,
        id: opts.id,
        refunded: toMoneyString(summary.rev.refunded),
        absorbedByOperating: toMoneyString(summary.rev.absorbed),
        revoked: summary.revoked,
        ledgerTxnId: summary.rev.ledgerTxnId,
      },
    });
    const absorbedNote = summary.rev.absorbed.gt(0)
      ? ` ($${toMoneyString(summary.rev.absorbed)} came from OPERATING; the creator side had already paid out)`
      : "";
    return {
      ok: true,
      message: `Refunded $${toMoneyString(summary.rev.refunded)} for the ${summary.what}${summary.revoked ? ", access revoked" : ", access kept"}.${absorbedNote}`,
    };
  } catch (e) {
    if (e instanceof RefundError) return { ok: false, error: e.message };
    throw e;
  }
}

export class RefundError extends Error {}

// ---------------------------------------------------------------------------
// Reads for the admin refunds page.

export interface PurchaseRow {
  id: string;
  kind: RefundKind;
  label: string;
  detail: string;
  amount: string;
  createdAt: string;
  refundedAt: string | null;
  refundable: boolean;
  canRevoke: boolean;
}

export async function listUserPurchases(userId: string): Promise<PurchaseRow[]> {
  const [unlocks, passes, charges] = await Promise.all([
    prisma.postUnlock.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true, amountPaid: true, ledgerTxnId: true, refundedAt: true, createdAt: true,
        post: { select: { title: true, publication: { select: { title: true } } } },
      },
    }),
    prisma.pass.findMany({
      where: { holderId: userId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true, amountPaid: true, ledgerTxnId: true, refundedAt: true, createdAt: true, expiresAt: true,
        publication: { select: { title: true } },
      },
    }),
    prisma.subscriptionCharge.findMany({
      where: { subscription: { subscriberId: userId }, status: "PAID" },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true, gross: true, ledgerTxnId: true, refundedAt: true, createdAt: true, periodStart: true, periodEnd: true,
        subscription: { select: { publication: { select: { title: true } }, tier: { select: { name: true } } } },
      },
    }),
  ]);

  const rows: PurchaseRow[] = [
    ...unlocks.map((u) => ({
      id: u.id,
      kind: "unlock" as const,
      label: `Unlock · ${u.post.title}`,
      detail: u.post.publication.title,
      amount: toMoneyString(money(u.amountPaid.toString())),
      createdAt: u.createdAt.toISOString(),
      refundedAt: u.refundedAt ? u.refundedAt.toISOString() : null,
      refundable: !u.refundedAt && !!u.ledgerTxnId && money(u.amountPaid.toString()).gt(0),
      canRevoke: true,
    })),
    ...passes.map((p) => ({
      id: p.id,
      kind: "pass" as const,
      label: `Pass · ${p.publication.title}`,
      detail: `until ${p.expiresAt.toISOString().slice(0, 10)}`,
      amount: toMoneyString(money(p.amountPaid.toString())),
      createdAt: p.createdAt.toISOString(),
      refundedAt: p.refundedAt ? p.refundedAt.toISOString() : null,
      refundable: !p.refundedAt && !!p.ledgerTxnId && money(p.amountPaid.toString()).gt(0),
      canRevoke: p.expiresAt > new Date(),
    })),
    ...charges.map((c) => ({
      id: c.id,
      kind: "charge" as const,
      label: `Subscription · ${c.subscription.publication.title} (${c.subscription.tier.name})`,
      detail: `period ${c.periodStart.toISOString().slice(0, 10)} to ${c.periodEnd.toISOString().slice(0, 10)}`,
      amount: toMoneyString(money(c.gross.toString())),
      createdAt: c.createdAt.toISOString(),
      refundedAt: c.refundedAt ? c.refundedAt.toISOString() : null,
      refundable: !c.refundedAt && !!c.ledgerTxnId && money(c.gross.toString()).gt(0),
      canRevoke: false,
    })),
  ];
  return rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** Comp a reader a free unlock of one post (no money moves; no ledger txn). */
export async function compUnlock(opts: { adminId: string; userId: string; postId: string }): Promise<RefundOutcome> {
  await assertAdmin(opts.adminId);
  const post = await prisma.post.findUnique({ where: { id: opts.postId }, select: { id: true, title: true } });
  if (!post) return { ok: false, error: "Post not found." };
  try {
    await prisma.postUnlock.create({
      data: { postId: post.id, userId: opts.userId, amountPaid: "0.00", fee: "0.00", net: "0.00" },
    });
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2002") {
      return { ok: false, error: "They already have an unlock for that post." };
    }
    throw e;
  }
  await audit({ actorType: "ADMIN", actorId: opts.adminId, action: "admin.comp_unlock", targetType: "user", targetId: opts.userId, data: { postId: post.id } });
  return { ok: true, message: `Comped an unlock of "${post.title}".` };
}
