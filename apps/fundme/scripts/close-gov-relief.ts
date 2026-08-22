import "dotenv/config";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

/**
 * Teardown for the temporary "Government Relief" drive: sets the six
 * gov-relief department campaigns to CLOSED, mirroring the owner-initiated
 * `campaignStatusAction` CLOSE (status -> CLOSED, audited `campaign.close`).
 * Once they leave ACTIVE, `getGovReliefSummary().active` is false, so the
 * home-page banner disappears with no redeploy.
 *
 * Safety: only touches slugs starting `gov-relief-` that are ACTIVE + ACCOUNT,
 * and REFUSES to close any campaign that still holds escrow or has a payout in
 * flight (so no donor funds are stranded). Dry-run by default; pass --commit to
 * write.
 *
 *   npx tsx scripts/close-gov-relief.ts            # dry-run, no writes
 *   npx tsx scripts/close-gov-relief.ts --commit   # apply
 */

const SLUG_PREFIX = "gov-relief-";
const COMMIT = process.argv.includes("--commit");

async function main(): Promise<void> {
  const campaigns = await prisma.campaign.findMany({
    where: { slug: { startsWith: SLUG_PREFIX } },
    select: { id: true, slug: true, status: true, beneficiaryType: true, ownerId: true, raisedGross: true },
    orderBy: { slug: "asc" },
  });

  if (campaigns.length === 0) {
    console.error("No gov-relief campaigns found - wrong database? Aborting without changes.");
    process.exit(1);
  }

  console.log(`Mode: ${COMMIT ? "COMMIT" : "DRY-RUN"} - found ${campaigns.length} gov-relief campaign(s)\n`);

  const rows: { id: string; slug: string; status: string; type: string; ownerId: string; raised: string; escrow: number; inflight: number }[] = [];
  for (const c of campaigns) {
    const acct = await prisma.ledgerAccount.findUnique({ where: { key: `CAMPAIGN:${c.id}` }, select: { balance: true } });
    const escrow = acct ? Number(acct.balance) : 0;
    const inflight = await prisma.campaignPayout.count({
      where: { campaignId: c.id, status: { in: ["PENDING", "NEEDS_RECONCILE"] } },
    });
    rows.push({ id: c.id, slug: c.slug, status: c.status, type: c.beneficiaryType, ownerId: c.ownerId, raised: c.raisedGross.toString(), escrow, inflight });
    console.log(`  ${c.slug.padEnd(28)} status=${c.status.padEnd(9)} raised=${c.raisedGross.toString().padStart(12)} escrow=${escrow.toFixed(2).padStart(10)} inflight=${inflight}`);
  }

  // Never strand donor money: refuse if anything is unsettled.
  const unsettled = rows.filter((r) => Math.abs(r.escrow) > 0.0001 || r.inflight > 0);
  if (unsettled.length) {
    console.error("\nABORT - funds not fully settled, refusing to close:");
    unsettled.forEach((r) => console.error(`  ${r.slug}: escrow=${r.escrow.toFixed(2)} inflight=${r.inflight}`));
    process.exit(2);
  }

  const toClose = rows.filter((r) => r.status === "ACTIVE" && r.type === "ACCOUNT");
  rows.filter((r) => !(r.status === "ACTIVE" && r.type === "ACCOUNT")).forEach((r) => console.log(`  (skip ${r.slug}: status=${r.status}, type=${r.type})`));

  console.log(`\n${COMMIT ? "Closing" : "Would close"} ${toClose.length} campaign(s).`);
  if (!COMMIT) {
    console.log("DRY-RUN - no changes written. Re-run with --commit to apply.");
    return;
  }

  for (const r of toClose) {
    await prisma.campaign.update({ where: { id: r.id }, data: { status: "CLOSED" } });
    await audit({
      actorType: "USER",
      actorId: r.ownerId,
      action: "campaign.close",
      targetType: "campaign",
      targetId: r.id,
      data: { slug: r.slug, via: "close-gov-relief teardown script", raisedGross: r.raised },
    });
    console.log(`  CLOSED ${r.slug}`);
  }
  console.log(`\nDone - closed ${toClose.length} gov-relief campaign(s).`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
