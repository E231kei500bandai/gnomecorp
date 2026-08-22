/** Read-only: the operator's last ledger postings, to explain a balance change. */
import { Client } from "pg";

async function main() {
  const userId = process.argv[2];
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const acct = await c.query(`SELECT id FROM "LedgerAccount" WHERE "userId" = $1`, [userId]);
    if (!acct.rows.length) {
      console.log("no ledger account for user");
      return;
    }
    const accountId = acct.rows[0].id;
    const rows = await c.query(
      `SELECT lp.amount::text AS amount, lp."balanceAfter"::text AS bal, t.type, t.memo, t."createdAt"
         FROM "LedgerPosting" lp JOIN "LedgerTxn" t ON t.id = lp."txnId"
        WHERE lp."accountId" = $1
        ORDER BY t."createdAt" DESC LIMIT 8`,
      [accountId],
    );
    for (const r of rows.rows) {
      console.log(`${r.createdAt.toISOString?.() ?? r.createdAt}  ${String(r.type).padEnd(12)} ${String(r.amount).padStart(10)}  bal=${r.bal}  ${r.memo}`);
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
