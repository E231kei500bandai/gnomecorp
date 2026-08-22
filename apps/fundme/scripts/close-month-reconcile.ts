import "dotenv/config";
import { persistReconciliation } from "@/lib/reconcile";

/**
 * Capture a persisted reconciliation snapshot at month-end close. A past
 * reconciliation cannot be recomputed later (it reads the live Treasury balance
 * and current in-flight outflows), so this must run near each month boundary to
 * build an unbroken "reconciled at each close" series. Drift is recorded honestly
 * (ok=false) - never doctor the series.
 *
 *   npx tsx scripts/close-month-reconcile.ts
 *   npx tsx scripts/close-month-reconcile.ts "June 2026 month-end close"
 */
async function main(): Promise<void> {
  const note = process.argv.slice(2).join(" ").trim() || `Month-end close ${new Date().toISOString().slice(0, 7)}`;
  const r = await persistReconciliation(note);
  console.log(`Reconciliation snapshot ${r.id} @ ${r.checkedAt}`);
  console.log(`  Treasury ${r.realFirmBalance} · claims ${r.internalClaims} · in-flight ${r.inFlightWithdrawals} · drift ${r.drift}`);
  if (!r.ok) console.warn("  ⚠ DRIFT recorded (ok=false). Investigate before filing - the snapshot is intentionally honest.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
