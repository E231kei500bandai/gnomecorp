/**
 * Unify-logic smoke against the local gnomepay DB, using SYNTHETIC export items
 * (no HTTP). Exercises: canonical link adoption, earliest-provenance, the two
 * conflict kinds, no-discord skip, and idempotency. Cleans up its own test rows.
 *
 *   npx tsx scripts/smoke-unify.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/db";
import { unifySite } from "@/lib/unify";
import { toMoneyString } from "@/lib/money";
import type { ExportItem } from "@/lib/sites/types";

const D1 = "test-unify-d1";
const D2 = "test-unify-d2";
const M1 = "test-unify-m1";
const M2 = "test-unify-m2";
const TEST_DISCORDS = [D1, D2];

function item(p: Partial<ExportItem> & { siteUserId: string }): ExportItem {
  return {
    discordId: null,
    mcUuid: null,
    mcName: null,
    linkStatus: null,
    walletBalance: "0.00",
    mcLinkedAt: null,
    ...p,
  };
}

async function cleanup() {
  await prisma.identityConflict.deleteMany({ where: { discordId: { in: TEST_DISCORDS } } });
  await prisma.identity.deleteMany({ where: { discordId: { in: TEST_DISCORDS } } }); // cascades SiteLinks
}

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) failures++;
}

async function main() {
  await cleanup();

  const stack: ExportItem[] = [
    item({ siteUserId: "s-u1", discordId: D1, mcUuid: M1, mcName: "Alpha", linkStatus: "ACTIVE", walletBalance: "10.00", mcLinkedAt: "2026-06-01T00:00:00Z" }),
    // same MC M1 but a DIFFERENT discord -> MC_MULTIPLE_DISCORD
    item({ siteUserId: "s-u2", discordId: D2, mcUuid: M1, mcName: "Beta", linkStatus: "ACTIVE", walletBalance: "2.00", mcLinkedAt: "2026-06-02T00:00:00Z" }),
    // no discord -> skipped
    item({ siteUserId: "s-u3", discordId: null, mcUuid: "whatever", mcName: "NoDiscord", linkStatus: "ACTIVE", walletBalance: "9.00" }),
  ];
  const fundme: ExportItem[] = [
    // consistent with canonical M1, but an EARLIER link time -> provenance moves to FUNDME
    item({ siteUserId: "f-u1", discordId: D1, mcUuid: M1, mcName: "Alpha", linkStatus: "ACTIVE", walletBalance: "5.50", mcLinkedAt: "2026-05-20T00:00:00Z" }),
  ];
  const reports = {
    stack: await unifySite("STACK", stack),
    fundme: await unifySite("FUNDME", fundme),
  };
  console.log(JSON.stringify(reports, null, 2));

  const d1 = await prisma.identity.findUnique({ where: { discordId: D1 }, include: { siteLinks: true } });
  const d2 = await prisma.identity.findUnique({ where: { discordId: D2 }, include: { siteLinks: true } });
  const conflicts = await prisma.identityConflict.findMany({ where: { discordId: { in: TEST_DISCORDS } } });

  check("d1 identity exists", !!d1);
  check("d1 canonical mcUuid = M1", d1?.mcUuid === M1);
  check("d1 linkStatus ACTIVE", d1?.linkStatus === "ACTIVE");
  check("d1 provenSite = FUNDME (earliest link)", d1?.provenSite === "FUNDME");
  check("d1 has 2 site links", (d1?.siteLinks.length ?? 0) === 2);
  const d1Stack = d1?.siteLinks.find((s) => s.site === "STACK");
  check("d1 STACK cached balance = 10.00", !!d1Stack && toMoneyString(d1Stack.cachedBalance!.toString()) === "10.00");
  check("d2 identity exists", !!d2);
  check("d2 mcUuid null (could not claim M1)", d2 != null && d2.mcUuid == null);
  check("d2 has 1 site link", (d2?.siteLinks.length ?? 0) === 1);
  check("1 conflict flagged", conflicts.length === 1);
  check("has MC_MULTIPLE_DISCORD", conflicts.some((c) => c.kind === "MC_MULTIPLE_DISCORD"));
  check("stack report skipped 1 no-discord", reports.stack.skippedNoDiscord === 1);

  // Idempotency: re-run everything, expect no new identities/conflicts.
  await unifySite("STACK", stack);
  await unifySite("FUNDME", fundme);
  const idCount = await prisma.identity.count({ where: { discordId: { in: TEST_DISCORDS } } });
  const conflictCount = await prisma.identityConflict.count({ where: { discordId: { in: TEST_DISCORDS } } });
  check("idempotent: still 2 identities after re-run", idCount === 2);
  check("idempotent: still 2 conflicts after re-run", conflictCount === 2);

  await cleanup();
  await prisma.$disconnect();
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("SMOKE ERROR:", e);
  process.exit(1);
});
