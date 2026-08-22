/**
 * Read-only prod check: does the FirmPayout table + its migration exist?
 * Connection string passed via CHECK_DB_URL (never hard-coded). No writes.
 *   $env:CHECK_DB_URL=<public db url>; npx tsx scripts/check-prod-firmpayout.ts
 */
import { Client } from "pg";

async function main() {
  const url = process.env.CHECK_DB_URL;
  if (!url) throw new Error("set CHECK_DB_URL");
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const t = await c.query(`SELECT to_regclass('public."FirmPayout"') AS t`);
    const m = await c.query(
      `SELECT migration_name, finished_at FROM "_prisma_migrations" WHERE migration_name LIKE '%add_firm_payout%' ORDER BY started_at DESC`,
    );
    const cnt = t.rows[0].t ? await c.query(`SELECT count(*)::int AS n FROM "FirmPayout"`) : null;
    console.log("FirmPayout table   :", t.rows[0].t ?? "(missing)");
    console.log("migration applied  :", m.rows.length ? `${m.rows[0].migration_name} @ ${m.rows[0].finished_at}` : "(none)");
    console.log("existing rows      :", cnt ? cnt.rows[0].n : "n/a");
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
