/**
 * Minimal runtime smoke: confirms the Prisma client + pg adapter connect to the
 * gnomepay database and the Phase 0 tables exist. Run: npx tsx scripts/smoke-db.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/db";

async function main() {
  const ping = await prisma.$queryRaw`SELECT 1 as ok`;
  const [identities, siteLinks, conflicts, users] = await Promise.all([
    prisma.identity.count(),
    prisma.siteLink.count(),
    prisma.identityConflict.count(),
    prisma.user.count(),
  ]);
  console.log("DB OK:", JSON.stringify(ping));
  console.log(
    `counts -> identities=${identities} siteLinks=${siteLinks} conflicts=${conflicts} users=${users}`,
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("SMOKE FAILED:", e);
  process.exit(1);
});
