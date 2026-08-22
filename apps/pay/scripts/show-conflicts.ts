/** Read-only: dump IdentityConflict rows + the identities/siteLinks behind them.
 *   $env:CHECK_DB_URL=<gnomepay prod public>; npx tsx scripts/show-conflicts.ts */
import { Client } from "pg";

async function main() {
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const rows = await c.query(
      `SELECT id, kind, "discordId", "mcUuid", detail, status, note, "createdAt"
         FROM "IdentityConflict" ORDER BY "createdAt" DESC`,
    );
    console.log(`${rows.rows.length} IdentityConflict row(s) total\n`);
    for (const r of rows.rows) {
      console.log("=== conflict", r.id, "===");
      console.log("kind     :", r.kind);
      console.log("status   :", r.status);
      console.log("discordId:", r.discordId ?? "(null)");
      console.log("mcUuid   :", r.mcUuid ?? "(null)");
      console.log("detail   :", JSON.stringify(r.detail, null, 2));
      console.log("note     :", r.note ?? "(none)");
      console.log("createdAt:", r.createdAt);

      // Context: identities + site links for the conflicting key.
      if (r.discordId) {
        const idn = await c.query(
          `SELECT id, "discordId", "mcUuid", "mcName", "provenSite", "linkStatus" FROM "Identity" WHERE "discordId" = $1`,
          [r.discordId],
        );
        console.log("identity :", JSON.stringify(idn.rows));
        const sl = await c.query(
          `SELECT site, "siteUserId", "mcUuid", "mcName", "linkedOnSite" FROM "SiteLink"
             WHERE "identityId" IN (SELECT id FROM "Identity" WHERE "discordId" = $1) ORDER BY site`,
          [r.discordId],
        );
        console.log("siteLinks:", JSON.stringify(sl.rows, null, 2));
      }
      if (r.mcUuid) {
        const sl = await c.query(
          `SELECT site, "siteUserId", "mcUuid", "mcName", "linkedOnSite" FROM "SiteLink" WHERE "mcUuid" = $1 ORDER BY site`,
          [r.mcUuid],
        );
        console.log("siteLinks by mcUuid:", JSON.stringify(sl.rows, null, 2));
      }
      console.log("");
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
