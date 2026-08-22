/**
 * Read-only verification: identity + per-site SiteLink counts. Run with the prod
 * DATABASE_URL to confirm the backfill populated all sites.
 *   npx tsx scripts/verify-counts.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/db";

async function main() {
  const identities = await prisma.identity.count();
  const linked = await prisma.identity.count({ where: { mcUuid: { not: null } } });
  const openConflicts = await prisma.identityConflict.count({ where: { status: "OPEN" } });
  const bySite = await prisma.siteLink.groupBy({ by: ["site"], _count: { _all: true } });
  const multi = await prisma.siteLink.groupBy({ by: ["identityId"], _count: { _all: true } });
  const onMultipleSites = multi.filter((m) => m._count._all > 1).length;

  console.log(`identities=${identities}  linked(MC)=${linked}  openConflicts=${openConflicts}`);
  console.log(`identities on >1 site=${onMultipleSites}`);
  for (const s of bySite.sort((a, b) => a.site.localeCompare(b.site))) {
    console.log(`  ${s.site}: ${s._count._all} site links`);
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
