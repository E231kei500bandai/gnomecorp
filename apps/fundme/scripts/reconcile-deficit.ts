import "dotenv/config";
import { prisma } from "@/lib/db";
import { postTransaction, SINGLETON, getSingletonId } from "@/lib/ledger";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";

/**
 * One-off reconciliation: settle the ledger deficit created when the weekly Corporate
 * Balance Tax debit (DCAPI posting 9805124, -$55,906.27) was QUARANTINED by the old ingest
 * (OPERATING couldn't absorb it), so the real firm balance dropped but claims did not.
 *
 * The owner (GnomeWhisperer) absorbs it rather than apportioning it across users (the tax
 * predates the ToS clause, so users had no notice). Two internal postings, atomically:
 *   1. FUND:  owner USER -> OPERATING (the owner's full wallet balance; the capital-buffer pattern)
 *   2. TAX:   OPERATING -> EXTERNAL (recognize the tax as a firm expense; reduces claims to
 *             match the already-reduced real firm balance -> reconciled)
 * and mark the quarantined ProcessedPosting resolved. OPERATING's existing float absorbs the
 * shortfall between the owner's wallet and the tax.
 *
 *   npx tsx scripts/reconcile-deficit.ts            # DRY RUN (default) - prints the plan, writes nothing
 *   npx tsx scripts/reconcile-deficit.ts --execute  # apply
 * Idempotent: refuses to run once the quarantine is resolved or the memo markers exist.
 */

const OWNER_MC_NAME = "GnomeWhisperer";
const TAX_POSTING_ID = 9805124n;
const FUND_MEMO = "Deficit funding: GnomeWhisperer USER -> OPERATING (balance-tax posting 9805124)";
const TAX_MEMO = "Balance-tax posting 9805124 absorbed as firm expense (owner-funded; not apportioned)";

async function main(): Promise<void> {
  const execute = process.argv.slice(2).includes("--execute");

  const links = await prisma.minecraftLink.findMany({ where: { playerName: OWNER_MC_NAME }, select: { userId: true, status: true } });
  if (links.length !== 1) throw new Error(`Expected exactly 1 MinecraftLink for '${OWNER_MC_NAME}', found ${links.length}.`);
  const ownerUserId = links[0].userId;
  const ownerAcct = await prisma.ledgerAccount.findUnique({ where: { userId: ownerUserId }, select: { id: true, balance: true } });
  if (!ownerAcct) throw new Error(`No owner USER ledger account for ${OWNER_MC_NAME}.`);

  const operatingId = await getSingletonId(SINGLETON.OPERATING);
  const externalId = await getSingletonId(SINGLETON.EXTERNAL);
  const operating = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: operatingId }, select: { balance: true } });

  const qp = await prisma.processedPosting.findUnique({ where: { postingId: TAX_POSTING_ID } });
  if (!qp) throw new Error(`ProcessedPosting ${TAX_POSTING_ID} not found.`);
  if (qp.resolvedAt) { console.log(`ALREADY RESOLVED: posting ${TAX_POSTING_ID} resolvedAt=${qp.resolvedAt.toISOString()}. Nothing to do.`); return; }

  const tax = money((qp.amount ?? 0).toString()).abs();
  const fund = money(ownerAcct.balance.toString()); // owner funds their full wallet
  const opBefore = money(operating.balance.toString());
  const opAfterFund = opBefore.plus(fund);
  const opAfterTax = opAfterFund.minus(tax);

  console.log("=== Reconcile deficit (owner-funded) ===");
  console.log(`owner USER (${OWNER_MC_NAME}, link ${links[0].status}): ${toMoneyString(fund)} -> $0.00  (into OPERATING)`);
  console.log(`quarantined tax (posting ${TAX_POSTING_ID}): ${toMoneyString(tax)}`);
  console.log(`OPERATING: ${toMoneyString(opBefore)} -> ${toMoneyString(opAfterFund)} (after fund) -> ${toMoneyString(opAfterTax)} (after tax)`);
  console.log(`claims reduce by ${toMoneyString(tax)} to match the already-reduced real firm balance`);

  if (fund.lte(0)) throw new Error("Owner wallet is empty; nothing to fund.");
  if (opAfterTax.isNegative()) throw new Error(`OPERATING would go negative (${toMoneyString(opAfterTax)}); owner wallet + float insufficient.`);

  const dupe = await prisma.ledgerTxn.findFirst({ where: { memo: { in: [FUND_MEMO, TAX_MEMO] } }, select: { id: true } });
  if (dupe) { console.log(`ALREADY APPLIED (memo txn ${dupe.id} exists). Nothing to do.`); return; }

  if (!execute) { console.log("DRY RUN - no changes written. Re-run with --execute to apply."); return; }

  await prisma.$transaction(async (tx) => {
    const { ledgerTxnId: fundTxn } = await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: FUND_MEMO,
        metadata: { reconcile: true, taxPostingId: TAX_POSTING_ID.toString(), ownerUserId, amount: toMoneyString(fund) },
        postings: [{ accountId: ownerAcct.id, amount: fund.negated() }, { accountId: operatingId, amount: fund }],
      },
      tx,
    );
    const { ledgerTxnId: taxTxn } = await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: TAX_MEMO,
        metadata: { reconcile: true, taxPostingId: TAX_POSTING_ID.toString(), tax: toMoneyString(tax), firmExpense: true },
        postings: [{ accountId: operatingId, amount: tax.negated() }, { accountId: externalId, amount: tax }],
      },
      tx,
    );
    await tx.processedPosting.update({ where: { postingId: TAX_POSTING_ID }, data: { resolvedAt: new Date(), ledgerTxnId: taxTxn } });
    console.log(`POSTED fund=${fundTxn} tax=${taxTxn}; quarantine ${TAX_POSTING_ID} marked resolved.`);
  }, { timeout: 60_000, maxWait: 20_000 }); // generous timeout: FOR UPDATE locks over a remote proxy connection

  const opFinal = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: operatingId }, select: { balance: true } });
  const ownerFinal = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: ownerAcct.id }, select: { balance: true } });
  console.log(`FINAL: owner USER=${ownerFinal.balance.toString()}  OPERATING=${opFinal.balance.toString()}`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
