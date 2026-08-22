import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, gte, money, parsePositiveAmount, toMoneyString } from "@/lib/money";
import { getUserAccountId, postTransaction } from "@/lib/ledger";
import { audit } from "@/lib/audit";

/**
 * Escheat of a campaign's escrow to the owner's OWN GnomeFundMe wallet. Built for
 * escrow stranded by a permanently deported campaign owner who can no longer
 * withdraw it: the funds are reclassified from the campaign's CAMPAIGN escrow
 * account to the acting owner's USER wallet in a single append-only ledger txn.
 *
 * It is a PURELY INTERNAL move - no Treasury send. Both CAMPAIGN and USER are
 * custodial claim accounts, so the reconcile invariant (realFirmBalance == Σ claim
 * types + inFlight) is untouched and drift stays 0.00. Nothing leaves the firm, so
 * a mistaken escheat is reversible by a later admin ledger adjustment (unlike a
 * real payout).
 *
 * `legalBasis` is required and recorded on the immutable ledger txn metadata and
 * the audit log. Restricted to the SUPER_ADMIN owner; the destination is that
 * owner's wallet. The operator identifies which campaign to act on.
 */

export const MIN_ESCHEAT = new Decimal("0.01");

export class EscheatError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "EscheatError";
  }
}

export interface EscheatResult {
  amount: string;
  beneficiaryUserId: string;
  ledgerTxnId: string | null;
  nothingToClaim?: boolean;
}

export async function escheatCampaignEscrow(
  campaignId: string,
  adminId: string,
  opts: { amountInput?: string; legalBasis: string; reason?: string | null },
): Promise<EscheatResult> {
  // Defense in depth: re-verify from the DB (not the request session) that the actor
  // is still the owner, right before funds move. The action is the primary gate.
  const actor = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (!actor || actor.role !== "SUPER_ADMIN") {
    throw new EscheatError("FORBIDDEN", "Only the owner can escheat campaign escrow.");
  }

  const legalBasis = opts.legalBasis.trim();
  if (legalBasis.length < 3) throw new EscheatError("NO_BASIS", "A legal basis is required to escheat escrow.");
  const reason = opts.reason?.trim() || null;

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, title: true, ownerId: true },
  });
  if (!campaign) throw new EscheatError("NOT_FOUND", "Campaign not found.");

  const requested = opts.amountInput && opts.amountInput.trim() ? parsePositiveAmount(opts.amountInput) : null;
  if (requested && !gte(requested, MIN_ESCHEAT)) {
    throw new EscheatError("MIN", `Minimum escheat is ${toMoneyString(MIN_ESCHEAT)}.`);
  }

  const moved = await prisma.$transaction(async (tx) => {
    // Read the escrow balance under the same transaction that debits it.
    const acct = await tx.ledgerAccount.findUnique({
      where: { key: `CAMPAIGN:${campaignId}` },
      select: { id: true, balance: true },
    });
    const escrow = acct ? money(acct.balance.toString()) : new Decimal(0);
    if (!gte(escrow, MIN_ESCHEAT)) return null;
    // Never move more than the escrow holds; an omitted amount claims the full escrow.
    const amount = requested ? Decimal.min(requested, escrow) : escrow;

    const walletAcctId = await getUserAccountId(adminId, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.ESCHEAT,
        memo: `Escrow escheat (${campaignId}) to owner wallet: ${legalBasis}`,
        metadata: {
          escheat: true,
          campaignId,
          ownerId: campaign.ownerId,
          beneficiaryUserId: adminId,
          adminId,
          legalBasis,
          ...(reason ? { reason } : {}),
        },
        postings: [
          { accountId: acct!.id, amount: amount.negated() },
          { accountId: walletAcctId, amount },
        ],
      },
      tx,
    );
    return { amount: toMoneyString(amount), ledgerTxnId };
  });

  if (!moved) {
    return { amount: "0.00", beneficiaryUserId: adminId, ledgerTxnId: null, nothingToClaim: true };
  }

  await audit({
    actorType: "ADMIN",
    actorId: adminId,
    action: "escrow.escheated",
    targetType: "campaign",
    targetId: campaignId,
    data: {
      amount: moved.amount,
      beneficiaryUserId: adminId,
      legalBasis,
      ledgerTxnId: moved.ledgerTxnId,
      ...(reason ? { reason } : {}),
    },
  });

  return { amount: moved.amount, beneficiaryUserId: adminId, ledgerTxnId: moved.ledgerTxnId };
}

/**
 * Escheat a user's wallet balance to the owner's OWN GnomeFundMe wallet. The wallet
 * analogue of escheatCampaignEscrow, for a balance stranded by a permanently
 * deported user who can no longer withdraw it: the funds are reclassified from the
 * user's USER wallet to the acting owner's USER wallet in one append-only ledger txn.
 *
 * Both sides are USER claim accounts, so this is claims-neutral in every respect
 * (the total USER liability is unchanged) and the reconcile invariant is untouched.
 * No Treasury send, so it is reversible by a later admin ledger adjustment. The
 * required `legalBasis` is recorded on the ledger txn metadata + the audit log.
 * Owner-only; you cannot escheat your own wallet to yourself.
 */
export async function escheatUserWallet(
  fromUserId: string,
  adminId: string,
  opts: { amountInput?: string; legalBasis: string; reason?: string | null },
): Promise<EscheatResult> {
  const actor = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (!actor || actor.role !== "SUPER_ADMIN") {
    throw new EscheatError("FORBIDDEN", "Only the owner can escheat wallet funds.");
  }
  if (fromUserId === adminId) {
    throw new EscheatError("SELF", "You can't escheat your own wallet to yourself.");
  }

  const legalBasis = opts.legalBasis.trim();
  if (legalBasis.length < 3) throw new EscheatError("NO_BASIS", "A legal basis is required to escheat wallet funds.");
  const reason = opts.reason?.trim() || null;

  const target = await prisma.user.findUnique({ where: { id: fromUserId }, select: { id: true } });
  if (!target) throw new EscheatError("NOT_FOUND", "User not found.");

  const requested = opts.amountInput && opts.amountInput.trim() ? parsePositiveAmount(opts.amountInput) : null;
  if (requested && !gte(requested, MIN_ESCHEAT)) {
    throw new EscheatError("MIN", `Minimum escheat is ${toMoneyString(MIN_ESCHEAT)}.`);
  }

  const moved = await prisma.$transaction(async (tx) => {
    // Read the wallet balance under the same transaction that debits it.
    const acct = await tx.ledgerAccount.findUnique({
      where: { userId: fromUserId },
      select: { id: true, balance: true },
    });
    const balance = acct ? money(acct.balance.toString()) : new Decimal(0);
    if (!gte(balance, MIN_ESCHEAT)) return null;
    // Never move more than the wallet holds; an omitted amount claims the full balance.
    const amount = requested ? Decimal.min(requested, balance) : balance;

    const ownerWalletId = await getUserAccountId(adminId, tx);
    const { ledgerTxnId } = await postTransaction(
      {
        type: LedgerTxnType.ESCHEAT,
        memo: `Wallet escheat (${fromUserId}) to owner wallet: ${legalBasis}`,
        metadata: {
          escheat: true,
          fromUserId,
          beneficiaryUserId: adminId,
          adminId,
          legalBasis,
          ...(reason ? { reason } : {}),
        },
        postings: [
          { accountId: acct!.id, amount: amount.negated() },
          { accountId: ownerWalletId, amount },
        ],
      },
      tx,
    );
    return { amount: toMoneyString(amount), ledgerTxnId };
  });

  if (!moved) {
    return { amount: "0.00", beneficiaryUserId: adminId, ledgerTxnId: null, nothingToClaim: true };
  }

  await audit({
    actorType: "ADMIN",
    actorId: adminId,
    action: "wallet.escheated",
    targetType: "user",
    targetId: fromUserId,
    data: {
      amount: moved.amount,
      beneficiaryUserId: adminId,
      legalBasis,
      ledgerTxnId: moved.ledgerTxnId,
      ...(reason ? { reason } : {}),
    },
  });

  return { amount: moved.amount, beneficiaryUserId: adminId, ledgerTxnId: moved.ledgerTxnId };
}
