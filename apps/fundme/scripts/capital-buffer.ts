import "dotenv/config";
import { prisma } from "@/lib/db";
import { postTransaction, SINGLETON, getSingletonId } from "@/lib/ledger";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";

/**
 * One-off maintenance: capitalize the firm by reclassifying part of the owner's
 * USER wallet into OPERATING (firm capital). Pure internal claims move
 * (USER -> OPERATING), zero-sum, so the reconcile invariant is untouched and no
 * real money needs to move (the funds already sit in the firm custodial account).
 *
 * Context: ingest is poison-pilled on posting 6017385 (a -$4,000 DC-staff
 * alt-deposit clawback classified FIRM_OUTFLOW) because OPERATING ($1,011) can't
 * absorb the debit. Topping OPERATING up lets the wedged worker's next poll apply
 * 6017385 and drain the backlog; the buffer also prevents the next small clawback
 * from re-poisoning.
 *
 *   npx tsx scripts/capital-buffer.ts            # DRY RUN (default) - prints plan, writes nothing
 *   npx tsx scripts/capital-buffer.ts --execute  # actually post the transaction
 *
 * Idempotent: refuses to run twice (guards on a unique MEMO marker).
 */

const OWNER_MC_NAME = "GnomeWhisperer"; // owner's linked Minecraft account
const AMOUNT = "100000.00";
const MEMO = "Owner capital buffer: GnomeWhisperer USER -> OPERATING (incident 6017385)";

async function main(): Promise<void> {
  const execute = process.argv.slice(2).includes("--execute");

  // --- resolve the owner's USER ledger account from the linked MC name ---
  const links = await prisma.minecraftLink.findMany({
    where: { playerName: OWNER_MC_NAME },
    select: { userId: true, playerName: true, status: true, user: { select: { name: true } } },
  });
  if (links.length !== 1) {
    throw new Error(`Expected exactly 1 MinecraftLink for '${OWNER_MC_NAME}', found ${links.length}. Aborting.`);
  }
  const { userId } = links[0];

  const userAcct = await prisma.ledgerAccount.findUnique({
    where: { userId },
    select: { id: true, balance: true },
  });
  if (!userAcct) throw new Error(`No USER ledger account for user ${userId} (${OWNER_MC_NAME}).`);

  const operatingId = await getSingletonId(SINGLETON.OPERATING);
  const operating = await prisma.ledgerAccount.findUniqueOrThrow({
    where: { id: operatingId },
    select: { balance: true },
  });

  // --- idempotency guard ---
  const already = await prisma.ledgerTxn.findFirst({ where: { memo: MEMO }, select: { id: true, createdAt: true } });

  const amt = money(AMOUNT);
  const userBefore = money(userAcct.balance.toString());
  const opBefore = money(operating.balance.toString());

  console.log("=== Capital buffer: USER -> OPERATING ===");
  console.log(`owner           : ${links[0].user?.name ?? userId} (MC ${OWNER_MC_NAME}, link ${links[0].status})`);
  console.log(`owner USER acct : ${userAcct.id}`);
  console.log(`amount          : ${toMoneyString(amt)}`);
  console.log("");
  console.log(`owner USER balance : ${toMoneyString(userBefore)}  ->  ${toMoneyString(userBefore.minus(amt))}`);
  console.log(`OPERATING balance  : ${toMoneyString(opBefore)}  ->  ${toMoneyString(opBefore.plus(amt))}`);
  console.log("");

  if (already) {
    console.log(`ALREADY APPLIED: a LedgerTxn with this memo exists (${already.id}, ${already.createdAt.toISOString()}). Nothing to do.`);
    return;
  }
  if (userBefore.lt(amt)) {
    throw new Error(`Owner USER wallet (${toMoneyString(userBefore)}) is below the requested amount (${toMoneyString(amt)}). Aborting.`);
  }

  if (!execute) {
    console.log("DRY RUN - no changes written. Re-run with --execute to apply.");
    return;
  }

  const { ledgerTxnId } = await postTransaction({
    type: LedgerTxnType.ADJUSTMENT,
    memo: MEMO,
    metadata: { incident: "6017385", reason: "owner capital injection to clear FIRM_OUTFLOW poison + buffer", ownerUserId: userId, amount: toMoneyString(amt) },
    postings: [
      { accountId: userAcct.id, amount: amt.negated() },
      { accountId: operatingId, amount: amt },
    ],
  });

  const opAfter = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: operatingId }, select: { balance: true } });
  const userAfter = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: userAcct.id }, select: { balance: true } });
  console.log(`POSTED ledgerTxnId : ${ledgerTxnId}`);
  console.log(`owner USER balance : ${userAfter.balance.toString()}`);
  console.log(`OPERATING balance  : ${opAfter.balance.toString()}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
