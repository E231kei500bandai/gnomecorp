/** Read-only: the operator's GnomePay cached per-site balances + freshness. */
import { Client } from "pg";

async function main() {
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const sl = await c.query(
      `SELECT s.site, s."mcName", s."cachedBalance"::text AS bal, s."balanceUpdatedAt", s."linkedOnSite", s."siteUserId"
         FROM "SiteLink" s JOIN "Identity" i ON i.id = s."identityId"
        WHERE i."mcName" ILIKE 'GnomeWhisperer' ORDER BY s.site`,
    );
    console.log("operator GnomePay SiteLinks:");
    for (const r of sl.rows) console.log("  ", JSON.stringify(r));
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
