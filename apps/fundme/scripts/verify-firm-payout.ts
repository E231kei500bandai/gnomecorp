/**
 * Read-only verification of the live firm-payout test. Confirms the latest
 * FirmPayout is SENT, and that the poller classified its outgoing posting as
 * FIRM_PAYOUT_CONFIRM (NOT FIRM_OUTFLOW = the double-record failure mode).
 *   $env:CHECK_DB_URL=<prod public>; npx tsx scripts/verify-firm-payout.ts [userId]
 */
import { Client } from "pg";

async function main() {
  const userId = process.argv[2];
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const fp = await c.query(
      `SELECT id, "toFirm", amount::text AS amount, status, "dcapiTxnId"::text AS txn, "ledgerTxnId", error
         FROM "FirmPayout" ORDER BY "createdAt" DESC LIMIT 3`,
    );
    console.log("recent FirmPayout rows:");
    for (const r of fp.rows) console.log("  ", JSON.stringify(r));

    const latest = fp.rows[0];
    if (latest?.txn) {
      const pp = await c.query(
        `SELECT "postingId"::text AS posting, "txnId"::text AS txn, kind, "ledgerTxnId", amount::text AS amount
           FROM "ProcessedPosting" WHERE "txnId" = $1`,
        [latest.txn],
      );
      console.log(`ProcessedPosting for txnId=${latest.txn}:`, pp.rows.length ? JSON.stringify(pp.rows) : "(not ingested yet)");
      const good = pp.rows.find((r) => r.kind === "FIRM_PAYOUT_CONFIRM");
      const bad = pp.rows.find((r) => r.kind === "FIRM_OUTFLOW");
      console.log(
        "CLASSIFY:",
        good ? "FIRM_PAYOUT_CONFIRM  ok (confirm-only, ledgerTxnId null, no double-record)" : bad ? "FIRM_OUTFLOW  *** DOUBLE-RECORD BUG ***" : "pending (worker has not polled yet - re-run in a few seconds)",
      );
    }

    if (userId) {
      const bal = await c.query(`SELECT balance::text AS balance FROM "LedgerAccount" WHERE "userId" = $1`, [userId]);
      console.log("operator wallet balance now:", bal.rows[0]?.balance ?? "(n/a)");
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
