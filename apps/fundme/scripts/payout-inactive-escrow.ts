import "dotenv/config";
import { prisma } from "@/lib/db";
import { adminPayoutEscrowToOwner } from "@/lib/campaign-payouts";

/**
 * One-off: pay out leftover escrow of NON-ACTIVE campaigns (CLOSED / PAUSED) to their owners,
 * so the firm holds little custodially. The worker's auto-forward only pays ACTIVE campaigns, so
 * these sit. SUSPENDED campaigns (moderation) and campaigns with a broken/placeholder payout
 * destination (all-zero uuid) are SKIPPED. Reuses adminPayoutEscrowToOwner (reserve + send, pays
 * the owner's linked MC account); the escrow-zeroing on reserve makes a retry idempotent.
 *
 *   npx tsx scripts/payout-inactive-escrow.ts            # DRY RUN
 *   npx tsx scripts/payout-inactive-escrow.ts --execute  # apply
 */

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const TARGET_STATUSES = ["CLOSED", "PAUSED"];

async function main(): Promise<void> {
  const execute = process.argv.slice(2).includes("--execute");

  const admin = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN" }, select: { id: true } });
  if (!admin) throw new Error("No SUPER_ADMIN user found for the admin actor.");

  const accts = await prisma.ledgerAccount.findMany({ where: { type: "CAMPAIGN", balance: { gt: 0 } }, select: { key: true, balance: true } });
  const targets: { id: string; bal: string; status: string; to: string | null }[] = [];
  let skipped = 0;
  for (const a of accts) {
    if (!a.key?.startsWith("CAMPAIGN:")) continue;
    const id = a.key.slice("CAMPAIGN:".length);
    const camp = await prisma.campaign.findUnique({ where: { id }, select: { status: true, payoutUuid: true, payoutName: true } });
    if (!camp) continue;
    if (!TARGET_STATUSES.includes(camp.status)) { skipped++; continue; } // ACTIVE (auto-forwarded) / SUSPENDED
    if (!camp.payoutUuid || camp.payoutUuid.startsWith("00000000")) { skipped++; continue; } // broken/placeholder destination (all-zero-prefixed uuid)
    targets.push({ id, bal: a.balance.toString(), status: camp.status, to: camp.payoutName });
  }

  let total = 0;
  console.log(`=== inactive-campaign escrow payout (${targets.length} targets, ${skipped} skipped) ===`);
  for (const t of targets) { total += Number(t.bal); console.log(`  ${t.id}  ${t.status.padEnd(8)}  $${Number(t.bal).toLocaleString(undefined, { minimumFractionDigits: 2 })}  -> ${t.to ?? "(owner link)"}`); }
  console.log(`total to forward: $${total.toLocaleString(undefined, { minimumFractionDigits: 2 })}`);

  if (!execute) { console.log("DRY RUN - no changes written. Re-run with --execute."); return; }

  let sent = 0;
  for (const t of targets) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const r = await adminPayoutEscrowToOwner(t.id, admin.id);
        console.log(`  ${t.id}: ${r.status} $${r.amount}${r.nothingToReturn ? " (nothing to return)" : ""}${r.error ? " err=" + r.error : ""}`);
        if (r.status === "SENT") sent++;
        break;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (attempt < 3 && msg.includes("expired transaction")) { console.log(`  ${t.id}: retry ${attempt} (tx timeout)`); continue; }
        console.log(`  ${t.id}: ERROR ${msg}`);
        break;
      }
    }
  }
  console.log(`sent ${sent}/${targets.length}`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
