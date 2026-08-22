/** Read-only: confirm the conflict_review migration applied on prod. */
import { Client } from "pg";

async function main() {
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const m = await c.query(
      `SELECT migration_name, finished_at FROM "_prisma_migrations" WHERE migration_name LIKE '%conflict_review%'`,
    );
    const cols = await c.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name='IdentityConflict' AND column_name IN ('reviewedBy','reviewedAt')`,
    );
    const enums = await c.query(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='ConflictStatus' ORDER BY e.enumsortorder`,
    );
    console.log("migration   :", m.rows.length ? `${m.rows[0].migration_name} @ ${m.rows[0].finished_at}` : "(NOT applied)");
    console.log("new columns :", cols.rows.map((r) => r.column_name).join(", ") || "(none)");
    console.log("ConflictStatus values:", enums.rows.map((r) => r.enumlabel).join(", "));
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
