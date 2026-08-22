import "dotenv/config";
import { prisma } from "@/lib/db";
import { postTransaction, SINGLETON, getSingletonId } from "@/lib/ledger";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { money, toMoneyString } from "@/lib/money";
import { audit } from "@/lib/audit";

/**
 * One-off repair: back out FIRM_OUTFLOW mirrors that ingest booked for outflows we had
 * already reserved.
 *
 * `classify` matched an outgoing posting to its money-out record by Treasury txn id, but the
 * outbox writes that id back only AFTER the send returns, so a poll landing inside that
 * window (about a second) found nothing and treated the posting as a manual firm spend. The
 * outflow was then recorded twice - once by the reserve (USER/CAMPAIGN -> EXTERNAL) and once
 * by the mirror (OPERATING -> EXTERNAL) - so claims fell by twice the real debit. On
 * GnomeFundMe that was posting 9819047 (0.73) and 9821713 (2.01), giving drift 2.74 from
 * 2026-07-20. The race itself is fixed in src/server/ingest.ts (memo-id fallback match).
 *
 * A phantom is identified structurally: a FIRM_OUTFLOW ProcessedPosting whose txnId is
 * recorded as the dcapiTxnId of a withdrawal, campaign payout, firm withdrawal, or firm
 * payout. Each one is reversed with OPERATING +amount / EXTERNAL -amount and its posting
 * marked resolved.
 *
 *   npx tsx scripts/reverse-phantom-firm-outflow.ts            # DRY RUN - prints the plan
 *   npx tsx scripts/reverse-phantom-firm-outflow.ts --execute  # apply
 * Idempotent: a resolved posting is skipped.
 */

const memoFor = (postingId: bigint, owner: string) =>
  `Reverse phantom firm outflow (posting ${postingId}): already reserved by ${owner}`;

async function ownerOf(txnId: bigint): Promise<string | null> {
  const w = await prisma.withdrawal.findFirst({ where: { dcapiTxnId: txnId }, select: { id: true } });
  if (w) return `withdrawal ${w.id}`;
  const cp = await prisma.campaignPayout.findFirst({ where: { dcapiTxnId: txnId }, select: { id: true } });
  if (cp) return `campaign payout ${cp.id}`;
  const fw = await prisma.firmWithdrawal.findFirst({ where: { dcapiTxnId: txnId }, select: { id: true } });
  if (fw) return `firm withdrawal ${fw.id}`;
  const fp = await prisma.firmPayout.findFirst({ where: { dcapiTxnId: txnId }, select: { id: true } });
  if (fp) return `firm payout ${fp.id}`;
  return null;
}

async function main(): Promise<void> {
  const execute = process.argv.slice(2).includes("--execute");

  const candidates = await prisma.processedPosting.findMany({
    where: { kind: "FIRM_OUTFLOW", resolvedAt: null },
    orderBy: { postingId: "asc" },
  });

  const phantoms: { postingId: bigint; amount: ReturnType<typeof money>; owner: string }[] = [];
  for (const p of candidates) {
    if (p.txnId === null) continue;
    const owner = await ownerOf(p.txnId);
    if (owner) phantoms.push({ postingId: p.postingId, amount: money((p.amount ?? 0).toString()).abs(), owner });
  }

  console.log("=== Reverse phantom firm outflows ===");
  if (phantoms.length === 0) {
    console.log("No unresolved FIRM_OUTFLOW posting matches a reserved money-out record. Nothing to do.");
    return;
  }

  const operatingId = await getSingletonId(SINGLETON.OPERATING);
  const externalId = await getSingletonId(SINGLETON.EXTERNAL);
  const opBefore = money(
    (await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: operatingId }, select: { balance: true } })).balance.toString(),
  );

  let total = money(0);
  for (const p of phantoms) {
    console.log(`posting ${p.postingId}: ${toMoneyString(p.amount)} double-booked against ${p.owner}`);
    total = total.plus(p.amount);
  }
  console.log(`OPERATING: ${toMoneyString(opBefore)} -> ${toMoneyString(opBefore.plus(total))}`);
  console.log(`claims rise by ${toMoneyString(total)}, closing the drift against the real firm balance`);

  if (!execute) {
    console.log("DRY RUN. No changes written. Re-run with --execute to apply.");
    return;
  }

  for (const p of phantoms) {
    const memo = memoFor(p.postingId, p.owner);
    const dupe = await prisma.ledgerTxn.findFirst({ where: { memo }, select: { id: true } });
    if (dupe) {
      console.log(`SKIP posting ${p.postingId}: reversal txn ${dupe.id} already exists.`);
      continue;
    }
    await prisma.$transaction(
      async (tx) => {
        const { ledgerTxnId } = await postTransaction(
          {
            type: LedgerTxnType.ADJUSTMENT,
            memo,
            metadata: { repair: true, postingId: p.postingId.toString(), amount: toMoneyString(p.amount) },
            postings: [
              { accountId: externalId, amount: p.amount.negated() },
              { accountId: operatingId, amount: p.amount },
            ],
          },
          tx,
        );
        await tx.processedPosting.update({ where: { postingId: p.postingId }, data: { resolvedAt: new Date() } });
        console.log(`POSTED ${ledgerTxnId} for posting ${p.postingId} (${toMoneyString(p.amount)}).`);
      },
      { timeout: 60_000, maxWait: 20_000 },
    );
    await audit({
      actorType: "SYSTEM",
      action: "ingest.phantom_firm_outflow_reversed",
      targetType: "posting",
      targetId: p.postingId.toString(),
      data: { amount: toMoneyString(p.amount), owner: p.owner },
    });
  }

  const opFinal = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: operatingId }, select: { balance: true } });
  console.log(`FINAL: OPERATING=${opFinal.balance.toString()}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
