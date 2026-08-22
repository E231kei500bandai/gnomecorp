/**
 * Smoke for the unified-view data layer (getUnifiedBalancesForUser) against the
 * local gnomepay DB. Creates a synthetic User + Identity + SiteLinks, asserts the
 * aggregated result, checks the no-identity empty case, then cleans up.
 *
 *   npx tsx scripts/smoke-view.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/db";
import { getUnifiedBalancesForUser } from "@/lib/identity";

const DID = "test-view-d1";
const DID_NONE = "test-view-d-none";

async function cleanup() {
  await prisma.identity.deleteMany({ where: { discordId: { in: [DID, DID_NONE] } } });
  await prisma.user.deleteMany({ where: { discordId: { in: [DID, DID_NONE] } } });
}

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) failures++;
}

async function main() {
  await cleanup();

  const user = await prisma.user.create({ data: { discordId: DID, name: "Tester" } });
  await prisma.identity.create({
    data: {
      discordId: DID,
      mcUuid: "test-view-m1",
      mcName: "Viewer",
      linkStatus: "ACTIVE",
      siteLinks: {
        create: [
          { site: "FUNDME", siteUserId: "k1", linkedOnSite: true, cachedBalance: "12.50", balanceUpdatedAt: new Date() },
          { site: "STACK", siteUserId: "s1", linkedOnSite: true, cachedBalance: "7.25", balanceUpdatedAt: new Date() },
        ],
      },
    },
  });

  const data = await getUnifiedBalancesForUser(user.id);
  check("linked = true", data.linked === true);
  check("mcName = Viewer", data.mcName === "Viewer");
  check("2 site balances", data.sites.length === 2);
  check("total = 19.75", data.total === "19.75");

  const userNone = await prisma.user.create({ data: { discordId: DID_NONE, name: "NoIdentity" } });
  const dataNone = await getUnifiedBalancesForUser(userNone.id);
  check("no-identity user empty", dataNone.linked === false && dataNone.sites.length === 0 && dataNone.total === "0.00");

  await cleanup();
  await prisma.$disconnect();
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("SMOKE ERROR:", e);
  process.exit(1);
});
