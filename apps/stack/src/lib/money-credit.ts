import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { money } from "@/lib/money";
import { SINGLETON, getSingletonId, getUserAccountId, postTransaction } from "@/lib/ledger";
import { creditUserBalance as coreCreditUserBalance, type EstateCreditResult } from "@gnomecorp/payments-core";
import { audit } from "@/lib/audit";

export type CreditResult = EstateCreditResult;

/**
 * Credit a user's wallet for an inbound estate transfer (the destination leg of a
 * cross-site move: another Gnome firm has already sent the money into this firm's
 * account). The idempotency + unique-violation-race handling lives in
 * @gnomecorp/payments-core; this file supplies the actual EXTERNAL -> USER DEPOSIT +
 * MoneyCredit record. Same posting the deposit ingest uses.
 */
export async function creditUserBalance(
  userId: string,
  amountInput: string,
  idempotencyKey: string,
  ref: string,
): Promise<CreditResult> {
  return coreCreditUserBalance({
    idempotencyKey,
    amountInput,
    findExisting: async (key) => {
      const e = await prisma.moneyCredit.findUnique({ where: { idempotencyKey: key } });
      return e ? { amount: e.amount.toString() } : null;
    },
    apply: async (amount) => {
      await prisma.$transaction(async (tx) => {
        const userAcct = await getUserAccountId(userId, tx);
        const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
        const { ledgerTxnId } = await postTransaction(
          {
            type: LedgerTxnType.DEPOSIT,
            memo: `Estate transfer in: ${ref}`,
            metadata: { idempotencyKey, ref, kind: "cross_site_in" },
            postings: [
              { accountId: externalId, amount: money(amount).negated() },
              { accountId: userAcct, amount: money(amount) },
            ],
          },
          tx,
        );
        await tx.moneyCredit.create({
          data: { userId, amount, idempotencyKey, ledgerTxnId, ref },
        });
      });
    },
    onCredited: async (amount) => {
      await audit({
        actorType: "SYSTEM",
        action: "credit.estate_in",
        targetType: "moneyCredit",
        targetId: idempotencyKey,
        data: { userId, amount, ref },
      });
    },
  });
}
