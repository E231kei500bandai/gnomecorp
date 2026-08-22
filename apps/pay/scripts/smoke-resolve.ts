/**
 * Smoke for the Phase 1 publish/resolve flow: unify a single link (as the publish
 * endpoint does) then resolve the canonical link. Cleans up its test rows.
 *
 *   npx tsx scripts/smoke-resolve.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/db";
import { unifySite } from "@/lib/unify";
import { resolveCanonicalLink } from "@/lib/identity";
import type { ExportItem } from "@/lib/sites/types";

const DID = "test-resolve-d1";

async function cleanup() {
  await prisma.identity.deleteMany({ where: { discordId: DID } });
}

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) failures++;
}

async function main() {
  await cleanup();

  const before = await resolveCanonicalLink(DID);
  check("unknown discord -> not found", before.found === false && before.sites.length === 0);

  const item: ExportItem = {
    siteUserId: "u1",
    discordId: DID,
    mcUuid: "test-resolve-m1",
    mcName: "Resolver",
    linkStatus: "ACTIVE",
    walletBalance: "3.00",
    mcLinkedAt: null,
  };
  await unifySite("STACK", [item]);

  const after = await resolveCanonicalLink(DID);
  check("after publish -> found", after.found === true);
  check("canonical mcUuid = m1", after.mcUuid === "test-resolve-m1");
  check("canonical mcName = Resolver", after.mcName === "Resolver");
  check("1 site (STACK, linked)", after.sites.length === 1 && after.sites[0].site === "STACK" && after.sites[0].linkedOnSite === true);

  await cleanup();
  await prisma.$disconnect();
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("SMOKE ERROR:", e);
  process.exit(1);
});
