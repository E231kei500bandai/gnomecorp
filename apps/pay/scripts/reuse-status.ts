/** Read-only: what GnomePay's canonical identity store knows + how recent it is. */
import { Client } from "pg";

async function main() {
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const tot = (await c.query(`SELECT count(*)::int n FROM "Identity"`)).rows[0].n;
    const linked = (await c.query(`SELECT count(*)::int n FROM "Identity" WHERE "mcUuid" IS NOT NULL`)).rows[0].n;
    const perSite = (
      await c.query(
        `SELECT site, count(*)::int total, count(*) FILTER (WHERE "linkedOnSite")::int linked
           FROM "SiteLink" GROUP BY site ORDER BY site`,
      )
    ).rows;
    const recent = (
      await c.query(`SELECT max("linkedAt") AS latest_linked_at, max("firstSeenAt") AS latest_first_seen FROM "Identity"`)
    ).rows[0];
    console.log("identities total      :", tot);
    console.log("identities with mcUuid:", linked);
    console.log("siteLinks per site    :", JSON.stringify(perSite));
    console.log("latest linkedAt       :", recent.latest_linked_at);
    console.log("latest firstSeenAt    :", recent.latest_first_seen);
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
