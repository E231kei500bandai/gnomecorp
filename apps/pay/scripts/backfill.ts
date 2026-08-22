/**
 * One-time / re-runnable identity unify backfill. Reads each configured site's
 * read-only export and folds it into the canonical Identity store. Idempotent.
 *
 *   npx tsx scripts/backfill.ts
 *
 * A site is "configured" when both <SITE>_BASE_URL and <SITE>_SERVICE_TOKEN are
 * set; unconfigured sites are skipped (fail-open).
 */
import "dotenv/config";
import { env } from "@/lib/env";
import { fetchAllSiteExport } from "@/lib/sites/export-client";
import { unifySite } from "@/lib/unify";

async function main() {
  const sites = env.configuredSites();
  if (sites.length === 0) {
    console.log(
      "No sites configured. Set <SITE>_BASE_URL + <SITE>_SERVICE_TOKEN for FUNDME/STACK.",
    );
    return;
  }

  console.log(`Backfilling from: ${sites.join(", ")}`);
  for (const site of sites) {
    process.stdout.write(`  ${site}: fetching export... `);
    const items = await fetchAllSiteExport(site);
    process.stdout.write(`${items.length} items, unifying... `);
    const report = await unifySite(site, items);
    console.log("done");
    console.log(`    ${JSON.stringify(report)}`);
  }
  console.log("Backfill complete.");
}

main().catch((e) => {
  console.error("BACKFILL FAILED:", e);
  process.exit(1);
});
